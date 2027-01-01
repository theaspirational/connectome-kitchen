/**
 * Reads the one commit of a template out of a Git bundle, without Git: a machine that has none, as most Macs and many a Linux
 * desktop, can use a template that comes as a file. Every object is known by its own hash, from the commit that the caller
 * pins down to the blob, so what is read is what the pin names, whoever made the file.
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';

const BUNDLE_LIMIT = 256 << 20, OBJECT_LIMIT = 256 << 20;
const TYPES: Record<number, string> = { 1: 'commit', 2: 'tree', 3: 'blob', 4: 'tag' };
interface GitObject { type: string; data: Buffer }
const wrong = () => new Error('not a complete Git bundle');

/** A stream that ends somewhere in `pack`: its content and how much of `pack` it took. */
function inflate(pack: Buffer, from: number, size: number): { data: Buffer; next: number } {
  const { buffer, engine } = zlib.inflateSync(pack.subarray(from), { info: true, maxOutputLength: Math.max(size, 1) } as zlib.ZlibOptions) as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
  if (buffer.length !== size) throw wrong();
  return { data: buffer, next: from + engine.bytesWritten };
}

function applyDelta(base: Buffer, delta: Buffer): Buffer {
  let at = 0;
  const size = () => { let value = 0, factor = 1; for (;;) { const byte = delta[at++]; if (byte === undefined || factor > 2 ** 42) throw wrong(); value += (byte & 127) * factor; factor *= 128; if (byte < 128) return value; } };
  if (size() !== base.length) throw wrong();
  const length = size();
  if (length > OBJECT_LIMIT) throw wrong();
  const out = Buffer.alloc(length);
  let to = 0;
  while (at < delta.length) {
    const op = delta[at++]!;
    if (op & 128) {
      let from = 0, count = 0;
      for (let i = 0; i < 4; i++) if (op & (1 << i)) from += delta[at++]! * 2 ** (8 * i);
      for (let i = 0; i < 3; i++) if (op & (16 << i)) count += delta[at++]! * 2 ** (8 * i);
      count ||= 0x10000;
      if (!(from + count <= base.length) || !(to + count <= length)) throw wrong();
      base.copy(out, to, from, from + count); to += count;
    } else {
      if (!op || at + op > delta.length || to + op > length) throw wrong();
      delta.copy(out, to, at, at + op); at += op; to += op;
    }
  }
  if (to !== length) throw wrong();
  return out;
}

export interface BundleReader {
  /** The commit that each ref of the bundle names, by the ref's full name. */
  refs: ReadonlyMap<string, string>;
  has(commit: string): boolean;
  /** A regular file of that commit; undefined where there is none. */
  file(commit: string, path: string): { oid: string; data: Buffer } | undefined;
}

export function readBundle(file: string): BundleReader {
  if (fs.statSync(file).size > BUNDLE_LIMIT) throw wrong();
  const bytes = fs.readFileSync(file), refs = new Map<string, string>();
  let at = 0, algorithm = 'sha1';
  const line = () => { const end = bytes.indexOf(10, at); if (end < 0 || end - at > 4096) throw wrong(); const text = bytes.toString('utf8', at, end); at = end + 1; return text; };
  const signature = line();
  if (signature !== '# v2 git bundle' && signature !== '# v3 git bundle') throw wrong();
  for (let text; (text = line()) !== '';) {
    if (text.startsWith('@')) {
      const format = /^@object-format=(sha1|sha256)$/u.exec(text);
      if (!format || signature !== '# v3 git bundle') throw wrong(); // a filter leaves objects out
      algorithm = format[1]!;
      continue;
    }
    // `-<commit>` would be a part of history that the reader has to have already.
    const ref = /^([0-9a-f]{40}|[0-9a-f]{64}) (\S+)$/u.exec(text);
    if (!ref || refs.size > 1024) throw wrong();
    refs.set(ref[2]!, ref[1]!);
  }
  const width = algorithm === 'sha1' ? 20 : 32, pack = bytes.subarray(at), end = pack.length - width;
  if (end < 12 || pack.toString('latin1', 0, 4) !== 'PACK' || ![2, 3].includes(pack.readUInt32BE(4)) ||
      !createHash(algorithm).update(pack.subarray(0, end)).digest().equals(pack.subarray(end))) throw wrong();
  const objects = new Map<string, GitObject>(), byOffset = new Map<number, GitObject>();
  const keep = (offset: number, type: string, data: Buffer) => {
    const object = { type, data };
    byOffset.set(offset, object);
    objects.set(createHash(algorithm).update(type + ' ' + data.length + '\0').update(data).digest('hex'), object);
  };
  let waiting: { offset: number; base: number | string; delta: Buffer }[] = [], next = 12, total = 0;
  for (let left = pack.readUInt32BE(8); left > 0; left--) {
    const offset = next;
    let byte = pack[next++]!, size = byte & 15, factor = 16;
    const kind = (byte >> 4) & 7;
    while (byte & 128) { byte = pack[next++]!; size += (byte & 127) * factor; factor *= 128; if (factor > 2 ** 42) throw wrong(); }
    let base: number | string | undefined;
    if (kind === 6) {
      byte = pack[next++]!;
      let back = byte & 127;
      while (byte & 128) { byte = pack[next++]!; back = (back + 1) * 128 + (byte & 127); if (back > BUNDLE_LIMIT) throw wrong(); }
      base = offset - back;
    } else if (kind === 7) { base = pack.toString('hex', next, next + width); next += width; }
    else if (!TYPES[kind]) throw wrong();
    if (next >= end || (total += size) > OBJECT_LIMIT) throw wrong();
    const { data, next: after } = inflate(pack.subarray(0, end), next, size);
    next = after;
    if (base === undefined) keep(offset, TYPES[kind]!, data); else waiting.push({ offset, base, delta: data });
  }
  if (next !== end) throw wrong();
  while (waiting.length) {
    const still = waiting.filter(({ offset, base, delta }) => {
      const from = typeof base === 'number' ? byOffset.get(base) : objects.get(base);
      if (!from) return true;
      const data = applyDelta(from.data, delta);
      if ((total += data.length) > OBJECT_LIMIT) throw wrong();
      keep(offset, from.type, data);
      return false;
    });
    if (still.length === waiting.length) throw wrong(); // built on something that is not in the file
    waiting = still;
  }
  const get = (oid: string, type: string) => { const object = objects.get(oid); return object?.type === type ? object.data : undefined; };
  function* tree(oid: string) {
    const data = get(oid, 'tree');
    if (!data) throw wrong();
    for (let from = 0; from < data.length;) {
      const space = data.indexOf(32, from), zero = data.indexOf(0, space);
      if (space < 0 || zero < 0 || zero + 1 + width > data.length) throw wrong();
      yield { mode: data.toString('latin1', from, space), name: data.toString('utf8', space + 1, zero), oid: data.toString('hex', zero + 1, zero + 1 + width) };
      from = zero + 1 + width;
    }
  }
  return { refs, has: commit => get(commit, 'commit') !== undefined, file(commit, path) {
    let oid = /^tree ([0-9a-f]+)\n/u.exec(get(commit, 'commit')?.toString('latin1') ?? '')?.[1];
    if (!oid) throw wrong();
    const names = path.split('/'), last = names.pop();
    for (const name of names) if (!(oid = [...tree(oid!)].find(entry => entry.name === name && entry.mode === '40000')?.oid)) return undefined;
    const found = [...tree(oid!)].find(entry => entry.name === last);
    if (!found || !/^100(?:644|755)$/u.test(found.mode)) return undefined;
    const data = get(found.oid, 'blob');
    if (!data) throw wrong();
    return { oid: found.oid, data };
  } };
}
