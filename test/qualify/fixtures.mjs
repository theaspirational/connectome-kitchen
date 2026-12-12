// Stream bounded chunks through one gzip member even for the 4 GiB case.
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import { header, member, pad } from '../tar-fixtures.mjs';
const [kind, dir] = process.argv.slice(2);
const file = (name) => path.join(dir, name + '.tgz');
const MiB = 2 ** 20,
  metadata = 16 * MiB,
  records = 2 ** 21,
  sparse = 2 ** 16,
  members = 2 ** 17;
const counts = {};
function record(key, value) {
  const body = ' ' + key + '=' + value + '\n';
  let n = body.length + 1;
  while (n !== body.length + String(n).length) n = body.length + String(n).length;
  return n + body;
}
class Archive {
  chunks = [member('package/package.json', '{"name": "example-package", "version": "1.0.0"}')];
  counts = { metadataBytes: 0, paxRecords: 0, sparseNumbers: 0, members: 1 };
  repeat(data, n) {
    const each = Math.max(1, Math.floor(MiB / data.length));
    if (n >= each) {
      const chunk = Buffer.alloc(each * data.length).fill(data);
      while (n >= each) {
        this.chunks.push(chunk);
        n -= each;
      }
    }
    if (n) this.chunks.push(Buffer.alloc(n * data.length).fill(data));
  }
  regular(n, block = header()) {
    this.repeat(block, n);
    this.counts.members += n;
  }
  empty(n) {
    const data = Buffer.from(record('x', '')),
      size = data.length * n;
    this.chunks.push(header('PaxHeader', size, 'x'));
    this.repeat(data, n);
    this.chunks.push(pad(size), header());
    this.counts.metadataBytes += size;
    this.counts.paxRecords += n;
    this.counts.members++;
  }
  name(size, pax = false, byte = 97, cut = false) {
    const lead = pax ? size + ' path=' : '';
    this.chunks.push(header(pax ? 'PaxHeader' : '././@LongLink', size, pax ? 'x' : 'L'));
    if (cut) return;
    this.chunks.push(Buffer.from(lead));
    this.repeat(Buffer.from([byte]), size - lead.length - 1);
    this.chunks.push(Buffer.from([pax ? 10 : 0]), pad(size), header());
    this.counts.metadataBytes += size;
    this.counts.paxRecords += Number(pax);
    this.counts.members++;
  }
  pax(data, n = 1, kind = 'x') {
    this.chunks.push(member('PaxHeader', data, kind));
    this.counts.metadataBytes += data.length;
    this.counts.paxRecords += n;
  }
  map(n, kind = 'x', digits = 1) {
    this.pax(record('GNU.sparse.map', Array(n).fill('7'.repeat(digits)).join(',')), 1, kind);
    this.counts.sparseNumbers += n;
  }
  expand(count, n, block = header()) {
    const data = record('comment', 'x');
    this.regular(count, Buffer.concat([member('PaxHeader', data, 'x'), block]));
    this.counts.metadataBytes += data.length * count;
    this.counts.paxRecords += count;
    this.counts.sparseNumbers += n * count;
  }
  async write(name, cut = false) {
    if (!cut) this.chunks.push(Buffer.alloc(1024));
    await pipeline(this.chunks, createGzip(), fs.createWriteStream(file(name)));
    counts[name] = this.counts;
  }
}
async function budgets() {
  for (const [side, d] of [
    ['below', -1],
    ['at', 0],
    ['above', 1],
  ]) {
    let a = new Archive();
    a.regular(members + d - 1);
    await a.write('members.' + side);
    a = new Archive();
    a.empty(records + d);
    await a.write('records.' + side);
    a = new Archive();
    for (let i = 0; i < 16; i++) a.name(MiB + (i === 15 ? d : 0));
    await a.write('names.' + side);
    a = new Archive();
    a.map(1024, 'g');
    a.regular(1);
    a.expand(62, 1024);
    a.map(1024 + d);
    a.regular(1);
    await a.write('sparse-global.' + side);
    if (d < 0) continue;
    const n = sparse + d,
      regions = sparse / 2 + d;
    a = new Archive();
    a.map(n);
    a.regular(1);
    await a.write('sparse-0.1.' + side);
    a = new Archive();
    const offset = record('GNU.sparse.offset', '7');
    a.pax(
      record('GNU.sparse.size', '0') +
        (offset + record('GNU.sparse.numbytes', '7')).repeat(n >> 1) +
        offset.repeat(n % 2),
      1 + n,
    );
    a.regular(1);
    a.counts.sparseNumbers = n;
    await a.write('sparse-0.0.' + side);
    a = new Archive();
    a.pax(record('GNU.sparse.major', '1') + record('GNU.sparse.minor', '0'), 2);
    const data = Buffer.from(regions + '\n' + '7\n'.repeat(2 * regions)),
      size = data.length + pad(data.length).length;
    a.chunks.push(header('package/sparse.bin', size), data, pad(data.length));
    a.counts.metadataBytes += size;
    a.counts.members++;
    a.counts.sparseNumbers = 2 * regions;
    await a.write('sparse-1.0.' + side);
    a = new Archive();
    a.regular(
      1,
      header('package/old.bin', 0, 'S', [
        [482, [1]],
        [483, '00000000000\0'],
      ]),
    );
    for (let left = regions - 4; left > 0; left -= 21) {
      const block = Buffer.alloc(512);
      block.write('00000000007\0'.repeat(2 * Math.min(left, 21)));
      block[504] = Number(left > 21);
      a.chunks.push(block);
      a.counts.metadataBytes += 512;
    }
    a.counts.sparseNumbers = 2 * regions;
    await a.write('sparse-old.' + side);
  }
  for (const wide of [false, true]) {
    const a = new Archive(),
      n = wide ? 15 : 255,
      extra = wide ? 1 : 2;
    const block = wide
      ? header(Buffer.alloc(100, 255), 0, '2', [
          [157, Buffer.alloc(100, 255)],
          [345, Buffer.alloc(155, 255)],
        ])
      : header();
    a.map(n, 'g', wide ? 4300 : 1);
    a.regular(1, block);
    a.expand((sparse - 1) / n - 1 - extra, n, block);
    a.counts.sparseNumbers += extra * n;
    a.regular(members - 1 - a.counts.members - extra, block);
    if (!wide) a.empty(records - 2 - a.counts.paxRecords);
    a.name(metadata - 1 - a.counts.metadataBytes, true, 255);
    await a.write(wide ? 'combined.heap-worst' : 'combined.all-below');
  }
  console.log(JSON.stringify(counts));
}
async function large() {
  const a = new Archive();
  a.chunks.push(header('package/blob.bin', 2 ** 32));
  a.repeat(Buffer.alloc(MiB), 4096);
  await a.write('large.valid');
  const bytes = fs.readFileSync(file('large.valid'));
  bytes[bytes.length - 8] ^= 1;
  fs.writeFileSync(file('large.crc-trailer'), bytes);
  for (const type of ['longname', 'pax'])
    for (const delta of [0, 1]) {
      const b = new Archive();
      b.name(2 ** 28 + delta, type === 'pax');
      await b.write('metadata.' + type + (delta ? '.above-limit' : '.at-limit'));
    }
  const b = new Archive();
  b.name(2 ** 28 + 1, false, 97, true);
  await b.write('metadata.longname.above-limit.cut', true);
}
if (kind === 'budget') await budgets();
else if (kind === 'large') await large();
else throw Error('unknown fixture type');
