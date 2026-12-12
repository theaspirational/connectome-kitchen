"""Run the generated module inputs and compare each function's ordered results to the migration baseline."""
import argparse, base64, hashlib, json, os, shutil, subprocess, sys
from pathlib import Path
from record import canonical

ROOT = Path(__file__).resolve().parents[2]
SCRATCH = ROOT / '.cache/ts-port'
FIXTURE = SCRATCH / 'lock-files-v1'
TREES = SCRATCH / 'trees'
GOLDEN = ROOT / 'test/vectors/generated.golden'


def materialize(root, tree):
    """Same contract as `materialize` in ts_invoke.mjs."""
    remove(root)
    root.mkdir(parents=True, mode=0o755)
    later = []
    for relative, spec in tree.items():
        target = root / relative
        target.parent.mkdir(parents=True, exist_ok=True, mode=0o755)
        if 'link' in spec:
            os.symlink(spec['link'].replace('${ROOT}', str(root)), target)
        elif 'dir' in spec:
            target.mkdir(parents=True, exist_ok=True)
            later.append((target, spec['dir']))
        else:
            binary = spec.get('file', spec.get('$bytes'))
            target.write_bytes(base64.b64decode(binary) if binary is not None else spec['text'].replace('${ROOT}', str(root)).encode())
            later.append((target, spec.get('mode', 0o644)))
    for target, mode in sorted(later, key=lambda item: -len(str(item[0]))):
        os.chmod(target, mode)


def remove(root):
    if root.is_symlink() or root.is_file():
        root.unlink()
        return
    if root.is_dir():
        os.chmod(root, 0o700)
        for directory, names, _files in os.walk(root):
            for name in names:  # before the walk descends: a 0000 directory cannot be listed
                child = os.path.join(directory, name)
                if not os.path.islink(child):
                    os.chmod(child, 0o700)
        shutil.rmtree(root)


def fixture():
    """The explicit lock-file fixture of guard_vectors.py (`lock-files-v1`), at this harness's own root."""
    materialize(FIXTURE, {'run.sh': {'text': '#!/bin/sh\nexit 0\n'},
                          'example.service': {'text': '[Service]\nExecStart=/bin/true\n'},
                          'cook-recipe.json': {'text': '{}'}})
    return FIXTURE


def bind(value, old, new):
    if isinstance(value, str):
        return value.replace(old, new)
    if isinstance(value, list):
        return [bind(item, old, new) for item in value]
    if isinstance(value, dict):
        return {bind(key, old, new): bind(item, old, new) for key, item in value.items()}
    return value


def generated(spec, root):
    """Deterministic large inputs that would bloat a vector file: `{"$generate": kind, ...}`."""
    kind = spec['$generate']
    if kind == 'nested-lock':  # a lock file whose `components` is `depth` lists around `leaf`
        text = spec['prefix'] + '[' * spec['depth'] + spec['leaf'] + ']' * spec['depth'] + spec['suffix']
        return {'text': text.replace('${ROOT}', str(root))}
    if kind == 'nested':  # depth x open, leaf, depth x close, as bytes
        return {'$bytes': base64.b64encode((spec['open'] * spec['depth'] + spec['leaf'] + spec['close'] * spec['depth']).encode()).decode()}
    if kind == 'repeat':  # prefix + unit * count + suffix, as bytes
        return {'$bytes': base64.b64encode((spec.get('prefix', '') + spec['unit'] * spec['count'] + spec.get('suffix', '')).encode('latin-1')).decode()}
    if kind == 'tgz':  # a gzip container (stored blocks) around a ustar archive; byte-identical in ts_corpus.mjs
        return {'$bytes': base64.b64encode(tgz(spec['members'])).decode()}
    raise ValueError('unknown generator')


def content(spec):
    if isinstance(spec, str):
        return spec.encode()
    return (spec.get('prefix', '') + spec['unit'] * spec['count'] + spec.get('suffix', '')).encode()


def tgz(members):
    """`[[name, content or None for a directory], ...]` -> bytes. No clock, no compressor: reproducible anywhere."""
    tar = b''
    for name, spec in members:
        data = b'' if spec is None else content(spec)
        head = bytearray(512)
        head[0:len(name)] = name.encode()
        head[100:108], head[108:116], head[116:124] = b'0000644\0', b'0000000\0', b'0000000\0'
        head[124:136] = b'%011o\0' % len(data)
        head[136:148] = b'00000000000\0'
        head[148:156] = b' ' * 8
        head[156:157] = b'5' if spec is None else b'0'
        head[257:265] = b'ustar\x0000'
        head[329:337], head[337:345] = b'0000000\0', b'0000000\0'
        head[148:156] = b'%06o\0 ' % sum(head)
        tar += bytes(head) + data + b'\0' * (-len(data) % 512)
    return stored_gzip(tar + b'\0' * 1024)


def stored_gzip(tar):
    """These bytes as one gzip member of stored blocks."""
    out = bytearray(b'\x1f\x8b\x08\x00\x00\x00\x00\x00\x00\xff')
    for start in range(0, len(tar), 65535):
        chunk = tar[start:start + 65535]
        out += bytes([int(start + 65535 >= len(tar))]) + len(chunk).to_bytes(2, 'little') + (len(chunk) ^ 0xffff).to_bytes(2, 'little') + chunk
    import zlib
    return bytes(out) + zlib.crc32(tar).to_bytes(4, 'little') + (len(tar) & 0xffffffff).to_bytes(4, 'little')


def packed_gzip(tar):
    """These bytes as one gzip member, deflated here: fixed Huffman codes, and matches against the byte or the two bytes before.

    For streams that are long runs (a sparse map of a million numbers, zero blocks). No compressor of the host takes part, so
    the bytes are the same anywhere, as with `stored_gzip`; zlib is asked only to read the result back.
    """
    import zlib
    from array import array
    size = len(tar)
    # run[d][i]: for how many bytes from i on each byte equals the one d before it.
    runs = {}
    for distance in (1, 2):
        run = array('I', bytes(4 * (size + 1)))
        for index in range(size - 1, distance - 1, -1):
            if tar[index] == tar[index - distance]:
                run[index] = run[index + 1] + 1
        runs[distance] = run
    bits, count, out = 0, 0, bytearray(b'\x1f\x8b\x08\x00\x00\x00\x00\x00\x00\xff')

    def put(value, width):
        nonlocal bits, count
        bits |= value << count
        count += width
        while count >= 8:
            out.append(bits & 0xff)
            bits >>= 8
            count -= 8

    def code(value, width):  # a Huffman code goes out most significant bit first
        put(int(format(value, '0%db' % width)[::-1], 2), width)
    put(1, 1)  # the last block
    put(1, 2)  # fixed codes
    index = 0
    while index < size:
        distance = 1 if runs[1][index] >= runs[2][index] else 2
        length = min(runs[distance][index], 258)
        if length >= 3:
            length = 258 if length == 258 else min(length, 10)  # the lengths whose codes take no extra bits
            code(0xc5, 8) if length == 258 else code(length - 2, 7)
            code(distance - 1, 5)
            index += length
        else:
            byte = tar[index]
            code(0x30 + byte, 8) if byte < 144 else code(0x190 + byte - 144, 9)
            index += 1
    code(0, 7)  # end of block
    if count:
        put(0, 8 - count)
    packed = bytes(out) + zlib.crc32(tar).to_bytes(4, 'little') + (size & 0xffffffff).to_bytes(4, 'little')
    if zlib.decompress(packed, 31) != tar:
        raise ValueError('the deflate writer of the harness wrote a stream zlib reads otherwise')
    return packed


def expand(value, root):
    """`$generate` and `$join` (a string written in pieces so that no committed file holds it whole)."""
    if isinstance(value, list):
        return [expand(item, root) for item in value]
    if isinstance(value, dict):
        if '$generate' in value:
            return generated(value, root)
        if '$join' in value:
            return ''.join(value['$join'])
        return {key: expand(item, root) for key, item in value.items()}
    return value


def sha256_arg(value):
    """`{"$sha256-of": <bytes>}` -> hex digest, `{"$sha512-integrity-of": <bytes>}` -> `sha512-<base64>`, so a record can name generated content."""
    if isinstance(value, list):
        return [sha256_arg(item) for item in value]
    if isinstance(value, dict):
        if '$sha256-of' in value:
            return hashlib.sha256(base64.b64decode(sha256_arg(value['$sha256-of'])['$bytes'])).hexdigest()
        if '$sha512-integrity-of' in value:
            return 'sha512-' + base64.b64encode(hashlib.sha512(base64.b64decode(sha256_arg(value['$sha512-integrity-of'])['$bytes'])).digest()).decode()
        return {key: sha256_arg(item) for key, item in value.items()}
    return value


class Vector:
    made = set()

    def __init__(self, source, ident, row):
        self.source, self.id, self.row = source, ident, row
        self.function = row['function']
        self.recorded = row.get('outcome')
        self.root = None

    def prepare(self):
        """Bind placeholders and create files. Returns tagged (args, kwargs) as both engines get them."""
        args, kwargs = self.row['args'], self.row['kwargs']
        if self.row.get('profile') == 'lock-files-v1':
            self.root = FIXTURE
            return bind(args, '@BUILD@', str(FIXTURE)), bind(kwargs, '@BUILD@', str(FIXTURE))
        if 'tree' in self.row:
            # Nothing under test writes, so vectors with the same tree share one directory.
            self.root = TREES / hashlib.sha256(canonical(self.row['tree']).encode()).hexdigest()[:16]
            if self.root not in Vector.made:
                tree = {key: dict(expand(spec, self.root), **({'mode': spec['mode']} if 'mode' in spec else {})) if '$generate' in spec else spec
                        for key, spec in self.row['tree'].items()}
                materialize(self.root, tree)
                Vector.made.add(self.root)
        root = str(self.root) if self.root else str(TREES / 'none')
        return bind(sha256_arg(expand(args, self.root)), '${ROOT}', root), bind(sha256_arg(expand(kwargs, self.root)), '${ROOT}', root)

    def unbind(self, line):
        if self.root is None:
            return line
        return line.replace(json.dumps(str(self.root))[1:-1], '@BUILD@' if self.root == FIXTURE else '${ROOT}')

    def cleanup(self):
        if self.root is not None and self.root != FIXTURE:
            remove(self.root)
            Vector.made.discard(self.root)


def generated_vectors():
    import port_seeds
    return [Vector('generated', row['id'], row) for row in port_seeds.generated()]


def node_outcomes(jobs, node):
    SCRATCH.mkdir(parents=True, exist_ok=True)
    job_file = SCRATCH / ('jobs-%d.jsonl' % os.getpid())
    out_file = SCRATCH / ('outcomes-%d.jsonl' % os.getpid())
    job_file.write_text(''.join(json.dumps(job) + '\n' for job in jobs))
    try:
        done = subprocess.run([node, str(ROOT / 'test/differential/ts_runner.mjs'), str(job_file), str(out_file)],
                              cwd=ROOT, capture_output=True, text=True, timeout=3600)
        if done.returncode:
            raise RuntimeError('TS runner failed: ' + done.stderr[-2000:])
        return out_file.read_text().splitlines()
    finally:
        job_file.unlink(missing_ok=True)
        out_file.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('command', choices=['run'])
    parser.add_argument('--node', default='node')
    parser.add_argument('--report')
    args = parser.parse_args()
    expected = json.loads(GOLDEN.read_text())
    vectors = generated_vectors()
    groups = {}
    try:
        fixture()
        remove(TREES)
        jobs = []
        for vector in vectors:
            values, kwargs = vector.prepare()
            jobs.append(dict(id=vector.id, function=vector.function, args=values, kwargs=kwargs))
        lines = node_outcomes(jobs, args.node)
        if len(lines) != len(jobs):
            raise RuntimeError('missing module outcomes')
        for vector, line in zip(vectors, lines):
            digest = groups.setdefault(vector.function, hashlib.sha256())
            digest.update((vector.id + ' ' + vector.unbind(line) + '\n').encode())
    finally:
        remove(TREES)
        remove(FIXTURE)
    actual = {name: digest.hexdigest() for name, digest in groups.items()}
    changed = sorted(name for name in set(actual) | set(expected) if actual.get(name) != expected.get(name))
    report = json.dumps(dict(cases=len(vectors), functions=len(groups), changed=changed))
    if args.report:
        Path(args.report).write_text(report + '\n')
    print(report)
    return int(bool(changed))


if __name__ == '__main__':
    sys.exit(main())
