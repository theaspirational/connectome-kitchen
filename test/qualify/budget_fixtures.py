"""Build compressed inputs for the Kitchen archive tests."""
import json, struct, sys, tarfile, zlib
from pathlib import Path

MANIFEST = json.dumps({"name": "example-package", "version": "1.0.0"}).encode()
BUDGETS = {"metadataBytes": 2 ** 24, "paxRecords": 2 ** 21, "sparseNumbers": 2 ** 16, "members": 2 ** 17}
WIDE_MAP, WIDE_DIGITS = 15, 4300


def header(name=b'package/file.js', size=0, kind=b'0', link=b'', prefix=b'', patch=()):
    block = bytearray(512)
    block[0:len(name)] = name
    block[100:108], block[108:116], block[116:124] = b'0000644\0', b'0000000\0', b'0000000\0'
    block[124:136] = b'%011o\0' % size
    block[136:148] = b'00000000000\0'
    block[156:157] = kind
    block[157:157 + len(link)] = link
    block[257:265] = b'ustar\x0000'
    block[345:345 + len(prefix)] = prefix
    for start, value in patch:
        block[start:start + len(value)] = value
    block[148:156] = b' ' * 8
    block[148:156] = b'%06o\0 ' % sum(block)
    return bytes(block)


def pad(length):
    return b'\0' * (-length % 512)


def record(key, value):
    body = b' ' + key + b'=' + value + b'\n'
    length = len(body) + 1
    while len(str(length)) + len(body) != length:
        length = len(str(length)) + len(body)
    return str(length).encode() + body


class Writer:
    """One gzip member written piece by piece."""

    def __init__(self, path):
        self.out = open(path, 'wb')
        self.out.write(b'\x1f\x8b\x08\x00\x00\x00\x00\x00\x00\xff')
        self.packer = zlib.compressobj(6, zlib.DEFLATED, -15)
        self.crc, self.length = 0, 0

    def put(self, data):
        self.crc = zlib.crc32(data, self.crc)
        self.length += len(data)
        self.out.write(self.packer.compress(data))

    def repeat(self, data, count):
        chunk = data * max(1, (1 << 20) // len(data))
        each = len(chunk) // len(data)
        while count >= each:
            self.put(chunk)
            count -= each
        self.put(data * count)

    def fill(self, pattern, size):
        chunk = pattern * ((1 << 20) // len(pattern))
        while size >= len(chunk):
            self.put(chunk)
            size -= len(chunk)
        self.put(chunk[:size])

    def close(self):
        self.put(b'\0' * 1024)
        self.out.write(self.packer.flush())
        self.out.write(struct.pack('<II', self.crc, self.length & 0xffffffff))
        self.out.close()

    # Parts of an archive. Each returns what it adds to the four counts: (metadata bytes, pax records, sparse numbers, members).
    def manifest(self):
        self.put(header(b'package/package.json', len(MANIFEST)) + MANIFEST + pad(len(MANIFEST)))
        return 0, 0, 0, 1

    def members(self, count, block=None):
        self.repeat(block or header(), count)
        return 0, 0, 0, count

    def pax(self, records, kind=b'x'):
        data = b''.join(records)
        self.put(header(b'PaxHeader', len(data), kind) + data + pad(len(data)))
        return len(data), len(records), 0, 0

    def empty_records(self, count):
        """An extended header of `count` records `x=`, and the member it describes."""
        one = record(b'x', b'')
        self.put(header(b'PaxHeader', len(one) * count, b'x'))
        self.repeat(one, count)
        self.put(pad(len(one) * count) + header())
        return len(one) * count, count, 0, 1

    def long_name(self, size, fill=b'a'):
        """A GNU long name that states `size` bytes, and the member it names."""
        self.put(header(b'././@LongLink', size, b'L'))
        self.fill(fill, size - 1)
        self.put(b'\0' + pad(size) + header())
        return size, 0, 0, 1

    def path(self, size, fill=b'a'):
        """An extended header that is one `path` record of `size` bytes in all, and the member it names."""
        lead = b'%d path=' % size
        self.put(header(b'PaxHeader', size, b'x') + lead)
        self.fill(fill, size - len(lead) - 1)
        self.put(b'\n' + pad(size) + header())
        return size, 1, 0, 1

    def map_01(self, numbers, kind=b'x', digits=1):
        """A pax header that holds a GNU.sparse.map of `numbers` numbers of `digits` digits each. tarfile expands the map for the member after the header, a global one included."""
        size, records, _, _ = self.pax([record(b'GNU.sparse.map', b','.join([b'7' * digits] * numbers))], kind)
        return size, records, numbers, 0

    def expansions(self, count, numbers, block=None):
        """`count` members, each behind an extended header of one record: each expands the map of `numbers` numbers a global header holds."""
        data = record(b'comment', b'x')
        self.repeat(header(b'PaxHeader', len(data), b'x') + data + pad(len(data)) + (block or header()), count)
        return len(data) * count, count, numbers * count, count

    def sparse_00(self, numbers):
        data = record(b'GNU.sparse.size', b'0') + (record(b'GNU.sparse.offset', b'7') + record(b'GNU.sparse.numbytes', b'7')) * (numbers // 2) + record(b'GNU.sparse.offset', b'7') * (numbers % 2)
        self.put(header(b'PaxHeader', len(data), b'x') + data + pad(len(data)) + header())
        return len(data), 1 + numbers, numbers, 1

    def sparse_10(self, regions, extra=0):
        """The map of form 1.0 states `regions` regions; `extra` more numbers follow it in the data and are not read."""
        head = record(b'GNU.sparse.major', b'1') + record(b'GNU.sparse.minor', b'0')
        data = b'%d\n' % regions + b'7\n' * (2 * regions + extra)
        self.put(header(b'PaxHeader', len(head), b'x') + head + pad(len(head)) + header(b'package/sparse.bin', len(data) + len(pad(len(data)))) + data + pad(len(data)))
        # The reader takes the map block by block and stops when it has the numbers it was told to expect.
        consumed = len(b'%d\n' % regions) + 4 * regions
        return len(head) + 512 * -(-consumed // 512), 2, 2 * regions, 1

    def sparse_old(self, structs):
        """An old GNU sparse header (four structs, zero here) with extension blocks that hold `structs` structs."""
        pair = b'%011o\0' % 7 * 2
        blocks = -(-structs // 21)
        self.put(header(b'package/old.bin', 0, b'S', patch=[(482, b'\1' if blocks else b'\0'), (483, b'%011o\0' % 0)]))
        for index in range(blocks):
            count = min(21, structs - 21 * index)
            self.put(pair * count + b'\0' * (504 - 24 * count) + (b'\1' if index + 1 < blocks else b'\0') + b'\0' * 7)
        return 512 * blocks, 0, 8 + 2 * structs, 1


def plan():
    """(id, builder(writer) -> expected counts). Counts describe the generated input."""
    B = BUDGETS
    cases = []
    NAMES, TIMES = B['metadataBytes'] >> 20, B['sparseNumbers'] >> 10
    # The sparse budget less one, as a map expanded so many times: 255 numbers 257 times, or 15 numbers 4,369 times.
    ROOT_OF_SPARSE = 1 << (B['sparseNumbers'].bit_length() - 1) // 2
    assert NAMES >= 2 and TIMES >= 3 and (ROOT_OF_SPARSE - 1) * (ROOT_OF_SPARSE + 1) == B['sparseNumbers'] - 1 and (B['sparseNumbers'] - 1) % WIDE_MAP == 0

    def case(ident, build):
        def run(path):
            writer, total = Writer(path), [0, 0, 0, 0]

            def add(counts):
                for index, value in enumerate(counts):
                    total[index] += value
            build(writer, add)
            writer.close()
            return dict(zip(('metadataBytes', 'paxRecords', 'sparseNumbers', 'members'), total))
        cases.append((ident, run))

    for side, delta in (('below', -1), ('at', 0), ('above', 1)):
        case('members.' + side, lambda w, add, delta=delta: (add(w.manifest()), add(w.members(B['members'] + delta - 1))))
        case('records.' + side, lambda w, add, delta=delta: (add(w.manifest()), add(w.empty_records(B['paxRecords'] + delta))))
        # 16 long names: 15 of 1 MiB and one that brings the sum to the budget, give or take one byte.
        case('names.' + side, lambda w, add, delta=delta: (add(w.manifest()), [add(w.long_name(1 << 20)) for _ in range(NAMES - 1)], add(w.long_name(B['metadataBytes'] - (NAMES - 1) * (1 << 20) + delta))))
        # A global map of 1,024 numbers: expanded for the member after it and for 62 extended headers, 63 times in all.
        # The last extended header holds a map of its own, which brings the sum to the budget, give or take one number.
        case('sparse-global.' + side, lambda w, add, delta=delta: (add(w.manifest()), add(w.map_01(1024, b'g')), add(w.members(1)), add(w.expansions(TIMES - 2, 1024)), add(w.map_01(1024 + delta)), add(w.members(1))))
    regions = B['sparseNumbers'] // 2
    for side, delta in (('at', 0), ('above', 1)):
        case('sparse-0.1.' + side, lambda w, add, delta=delta: (add(w.manifest()), add(w.map_01(2 * regions + delta)), add(w.members(1))))
        case('sparse-0.0.' + side, lambda w, add, delta=delta: (add(w.manifest()), add(w.sparse_00(2 * regions + delta))))
        case('sparse-1.0.' + side, lambda w, add, delta=delta: (add(w.manifest()), add(w.sparse_10(regions + delta))))
        case('sparse-old.' + side, lambda w, add, delta=delta: (add(w.manifest()), add(w.sparse_old(regions + delta - 4))))

    worst = header(b'\xff' * 100, link=b'\xff' * 100, prefix=b'\xff' * 155, kind=b'2')

    def counted(add):
        total = [0, 0, 0, 0]

        def both(counts):
            add(counts)
            for index, value in enumerate(counts):
                total[index] += value
        return total, both

    def all_below(w, add):
        total, both = counted(add)
        both(w.manifest())
        # A global map of 255 numbers is expanded 257 times: for the member after it, for 254 extended headers here,
        # and for the two extended headers at the end, the one of the records and the one of the path.
        small = ROOT_OF_SPARSE - 1
        both(w.map_01(small, b'g'))
        both(w.members(1))
        both(w.expansions(small - 1, small))
        both((0, 0, 2 * small, 0))
        both(w.members(B['members'] - 1 - total[3] - 2))
        both(w.empty_records(B['paxRecords'] - 1 - total[1] - 1))
        both(w.path(B['metadataBytes'] - 1 - total[0], b'\xff'))

    def heap_worst(w, add):
        total, both = counted(add)
        both(w.manifest())
        # A global map of 15 numbers of 4,300 digits, the longest `int` reads, is expanded 4,369 times: for the member after
        # it, for 4,367 extended headers here, and for the extended header of the path. Every expansion makes its numbers
        # anew, about 1.8 kB each, and only their count is charged: the digits are charged once, with the global header.
        times = (B['sparseNumbers'] - 1) // WIDE_MAP
        both(w.map_01(WIDE_MAP, b'g', WIDE_DIGITS))
        both(w.members(1, worst))
        both(w.expansions(times - 2, WIDE_MAP, worst))
        both((0, 0, WIDE_MAP, 0))
        both(w.members(B['members'] - 1 - total[3] - 1, worst))
        both(w.path(B['metadataBytes'] - 1 - total[0], b'\xff'))
    case('combined.all-below', all_below)
    case('combined.heap-worst', heap_worst)
    return cases


directory = Path(sys.argv[1])
print(json.dumps({name: write(directory / (name + '.tgz')) for name, write in plan()}))
