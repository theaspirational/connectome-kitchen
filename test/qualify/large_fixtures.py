"""Build compressed inputs for the Kitchen archive tests."""
import json, struct, sys, tarfile, zlib
from pathlib import Path

METADATA_LIMIT = 2 ** 28
MANIFEST = json.dumps({'name': 'example-package', 'version': '1.0.0'}).encode()


def write_archive(path, mib):
    """A gzip member holding `package/package.json` and `package/blob.bin` of `mib` MiB of zeros. Returns the tar length."""
    crc, length = 0, 0
    packer = zlib.compressobj(9, zlib.DEFLATED, -15)
    with open(path, 'wb') as out:
        out.write(b'\x1f\x8b\x08\x00\x00\x00\x00\x00\x00\xff')

        def put(data):
            nonlocal crc, length
            crc = zlib.crc32(data, crc)
            length += len(data)
            out.write(packer.compress(data))
        info = tarfile.TarInfo('package/package.json')
        info.size = len(MANIFEST)
        put(info.tobuf(format=tarfile.USTAR_FORMAT))
        put(MANIFEST + b'\0' * (-len(MANIFEST) % 512))
        info = tarfile.TarInfo('package/blob.bin')
        info.size = mib << 20
        put(info.tobuf(format=tarfile.GNU_FORMAT))
        block = b'\0' * (1 << 20)
        for _ in range(mib):
            put(block)
        put(b'\0' * 1024)
        out.write(packer.flush())
        out.write(struct.pack('<II', crc, length & 0xffffffff))
    return length


def gzip_writer(path):
    """(put, close) for one gzip member written piece by piece."""
    state = {'crc': 0, 'length': 0}
    packer = zlib.compressobj(6, zlib.DEFLATED, -15)
    out = open(path, 'wb')
    out.write(b'\x1f\x8b\x08\x00\x00\x00\x00\x00\x00\xff')

    def put(data):
        state['crc'] = zlib.crc32(data, state['crc'])
        state['length'] += len(data)
        out.write(packer.compress(data))

    def close():
        out.write(packer.flush())
        out.write(struct.pack('<II', state['crc'], state['length'] & 0xffffffff))
        out.close()
    return put, close


def header(name, size, kind=tarfile.REGTYPE):
    info = tarfile.TarInfo(name)
    info.size, info.type = size, kind
    return info.tobuf(format=tarfile.GNU_FORMAT)


def write_metadata_archive(path, kind, stated, cut=False):
    """A manifest, then a header of `kind` that states `stated` bytes with blocks that hold them, then the member it describes."""
    put, close = gzip_writer(path)
    put(header('package/package.json', len(MANIFEST)))
    put(MANIFEST + b'\0' * (-len(MANIFEST) % 512))
    if kind == 'longname':
        put(header('././@LongLink', stated, tarfile.GNUTYPE_LONGNAME))
        fill, tail = stated - 1, b'\0'  # the name and its terminator
        lead = b''
    else:
        put(header('PaxHeader', stated, tarfile.XHDTYPE))
        lead = b'%d path=' % stated  # one record whose length is the whole block
        fill, tail = stated - len(lead) - 1, b'\n'
    if not cut:
        put(lead)
        block = b'a' * (1 << 20)
        for _ in range(fill >> 20):
            put(block)
        put(b'a' * (fill & 0xfffff))
        put(tail + b'\0' * (-stated % 512))
        put(header('package/index.js', 0))
        put(b'\0' * 1024)
    close()


def cases(mib):
    """(id, writer(path), a file to damage or None)."""
    def large(path):
        return write_archive(path, mib)
    plan = [('large.valid', large, None), ('large.crc-trailer', None, 'large.valid')]
    for kind in ('longname', 'pax'):
        plan.append(('metadata.%s.at-limit' % kind, lambda path, kind=kind: write_metadata_archive(path, kind, METADATA_LIMIT), None))
        plan.append(('metadata.%s.above-limit' % kind, lambda path, kind=kind: write_metadata_archive(path, kind, METADATA_LIMIT + 1), None))
    plan.append(('metadata.longname.above-limit.cut', lambda path: write_metadata_archive(path, 'longname', METADATA_LIMIT + 1, cut=True), None))
    return plan


directory = Path(sys.argv[1])
for ident, writer, damaged in cases(4096):
    file = directory / (ident + '.tgz')
    if writer:
        length = writer(file)
        if ident == 'large.valid' and length < 2 ** 32:
            raise ValueError('fixture must reach 4 GiB')
    else:
        data = bytearray((directory / (damaged + '.tgz')).read_bytes())
        data[-8] ^= 1
        file.write_bytes(data)
