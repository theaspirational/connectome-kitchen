/** A package contains plain files and directories only. Its contents are never executed; a package with python/venv.json gets a venv built from its wheels by the machine's Python and pip (python-venv.ts). */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { crc32, createGzip, createGunzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { atomicRename, SYSTEM_BUN } from './atomic.js';
import { ensureVenv, VENV_STORE } from './python-venv.js';

const STORE = '/opt/connectome/store/sha256';
const SYSTEM_BUNS = [SYSTEM_BUN, '/usr/bin/bun'];
const MAGIC = Buffer.from('connectome.kitchen-package/v1\n');
const MAX_ARCHIVE = 2 ** 30;
const line = (record: unknown) => Buffer.from(JSON.stringify(record) + '\n');
function requirePackage(ok: unknown, detail: string): asserts ok {
  if (!ok) throw new Error(detail);
}

class Limits {
  count = 1;
  names = 0;
  bytes = 0;
  add(name: string, size: number) {
    const bytes = Buffer.byteLength(name);
    requirePackage(bytes <= 3072 && Buffer.from(name).toString() === name && !/[\x00-\x1f\x7f]/u.test(name), 'invalid package path');
    const parts = name.split('/');
    requirePackage(parts.length <= 128 && parts.every(p => p && p !== '.' && p !== '..' && Buffer.byteLength(p) <= 255
      && !/(?:\.pth|\._pth|\.egg-link)$/u.test(p) && !p.startsWith('__editable__')), 'unsupported package path');
    this.names += bytes;
    this.bytes += Math.max(0, size);
    requirePackage(++this.count <= 250000 && this.names <= 32 * 2 ** 20 && this.bytes <= 2 ** 32, 'package exceeds limits');
  }
}

class Manifest {
  rows: { key: Buffer; data: Buffer }[] = [];
  limits = new Limits();
  digest() {
    const hash = createHash('sha256').update('connectome.kitchen-runtime/v1\n');
    this.rows.sort((a, b) => Buffer.compare(a.key, b.key));
    for (const row of this.rows) hash.update(row.data);
    return hash.digest('hex');
  }
  *walk(root: string, packing: boolean, name = ''): Generator<Buffer> {
    const file = path.join(root, name);
    const info = fs.lstatSync(file), directory = info.isDirectory();
    requirePackage(directory || (name && info.isFile()), 'expected directory or plain file');
    const mode = directory || (info.mode & 0o111) ? 0o755 : 0o644;
    if (!packing) requirePackage(info.uid === process.geteuid!() && (info.mode & 0o7777) === mode &&
      (directory || info.nlink === 1), 'unexpected ownership, link or permissions');
    if (name) {
      this.limits.add(name, directory ? -1 : info.size);
      if (packing) yield line([name, mode, directory ? -1 : info.size]);
    }
    const key = Buffer.from(name);
    if (directory) {
      this.rows.push({key, data: line({p: name, t: 'd', m: mode})});
      for (const raw of fs.readdirSync(file, {encoding: 'buffer'}).sort(Buffer.compare)) {
        const leaf = raw.toString();
        requirePackage(Buffer.from(leaf).equals(raw), 'invalid filename encoding');
        yield* this.walk(root, packing, name ? name + '/' + leaf : leaf);
      }
      return;
    }
    const hash = createHash('sha256');
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const current = fs.fstatSync(fd);
      requirePackage(current.isFile() && current.dev === info.dev && current.ino === info.ino, 'file changed while reading');
      let left = info.size;
      while (left) {
        const buffer = Buffer.allocUnsafe(Math.min(left, 1 << 18));
        const count = fs.readSync(fd, buffer);
        requirePackage(count, 'short file');
        const chunk = buffer.subarray(0, count);
        hash.update(chunk);
        if (packing) yield chunk;
        left -= count;
      }
      requirePackage(!fs.readSync(fd, Buffer.alloc(1)) && fs.fstatSync(fd).ctimeMs === info.ctimeMs, 'file changed while reading');
    } finally { fs.closeSync(fd); }
    this.rows.push({key, data: line({p: name, t: 'f', m: mode, s: String(info.size), h: hash.digest('hex')})});
  }
}

export function treeDigest(root: string) {
  const tree = new Manifest();
  for (const _chunk of tree.walk(root, false)) throw new Error('unexpected archive output');
  return tree.digest();
}

export async function pack(root: string, output: string) {
  const parent = fs.realpathSync(path.dirname(output));
  const relative = path.relative(fs.realpathSync(root), parent);
  requirePackage(relative === '..' || relative.startsWith('../'), 'write archive outside source tree');
  const tree = new Manifest(), digest = createHash('sha256');
  let length = 0;
  function* archive() {
    yield MAGIC;
    yield* tree.walk(root, true);
  }
  const fd = fs.openSync(output, 'wx', 0o644);
  try {
    await pipeline(archive(), createGzip({level: 9}), async function* (chunks) {
      for await (const chunk of chunks) {
        // The v1 packer wrote a platform-independent gzip OS byte.
        if (length <= 9 && length + chunk.length > 9) chunk[9 - length] = 255;
        length += chunk.length;
        requirePackage(length <= MAX_ARCHIVE, 'archive exceeds 1 GiB');
        digest.update(chunk);
        yield chunk;
      }
    }, fs.createWriteStream(output, {fd, autoClose: false}));
    return {input: path.basename(output), sha256: digest.digest('hex'), tree_sha256: tree.digest()};
  } catch (error) {
    fs.unlinkSync(output);
    throw error;
  } finally { fs.closeSync(fd); }
}

/**
 * The package of `root` as gzip that compresses nothing: compressors differ between versions and processors, and these bytes
 * are the same wherever the tree is. Returns the tree's digest.
 */
export function* storedPackage(root: string): Generator<Buffer, string> {
  const tree = new Manifest(), BLOCK = 0xffff;
  let crc = 0, length = 0, held: Buffer[] = [], size = 0;
  const block = (data: Buffer, last: boolean) => {
    const head = Buffer.alloc(5);
    head[0] = last ? 1 : 0; head.writeUInt16LE(data.length, 1); head.writeUInt16LE(data.length ^ 0xffff, 3);
    return Buffer.concat([head, data]);
  };
  function* chunks() { yield MAGIC; yield* tree.walk(root, true); }
  yield Buffer.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 255]);
  for (const chunk of chunks()) {
    crc = crc32(chunk, crc); length += chunk.length;
    requirePackage(length <= MAX_ARCHIVE, 'archive exceeds 1 GiB');
    held.push(chunk); size += chunk.length;
    if (size < BLOCK) continue;
    let data = Buffer.concat(held);
    for (; data.length >= BLOCK; data = data.subarray(BLOCK)) yield block(data.subarray(0, BLOCK), false);
    held = [data]; size = data.length;
  }
  yield block(Buffer.concat(held), true);
  const tail = Buffer.alloc(8);
  tail.writeUInt32LE(crc >>> 0, 0); tail.writeUInt32LE(length >>> 0, 4);
  yield tail;
  return tree.digest();
}

function writeAll(fd: number, data: Buffer) {
  while (data.length) {
    const wrote = fs.writeSync(fd, data);
    requirePackage(wrote, 'short write');
    data = data.subarray(wrote);
  }
}

export async function unpack(archive: string, root: string) {
  const limits = new Limits();
  let first = true, header = Buffer.alloc(0), left = 0, fd: number | undefined;
  try {
    await pipeline(fs.createReadStream(archive), createGunzip(), async chunks => {
      for await (const input of chunks) {
        let data = input as Buffer;
        while (data.length) {
          if (fd !== undefined) {
            const count = Math.min(left, data.length);
            writeAll(fd, data.subarray(0, count));
            data = data.subarray(count);
            left -= count;
            if (!left) { fs.closeSync(fd); fd = undefined; }
            continue;
          }
          const end = data.indexOf(10);
          const take = end < 0 ? data.length : end + 1;
          requirePackage(header.length + take <= 8192, 'oversized package header');
          header = Buffer.concat([header, data.subarray(0, take)]);
          data = data.subarray(take);
          if (end < 0) continue;
          if (first) {
            requirePackage(header.equals(MAGIC), 'wrong package format');
            first = false;
          } else {
            const record: unknown = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(header));
            requirePackage(Array.isArray(record) && record.length === 3 && line(record).equals(header), 'bad entry');
            const [name, mode, size] = record;
            requirePackage(typeof name === 'string' && (mode === 0o644 || mode === 0o755) && Number.isSafeInteger(size)
              && (size >= 0 || (size === -1 && mode === 0o755)), 'bad entry mode or size');
            limits.add(name, size);
            const file = path.join(root, name);
            if (size === -1) {
              fs.mkdirSync(file, {mode});
              fs.chmodSync(file, mode);
            } else {
              fd = fs.openSync(file, 'wx', mode);
              fs.fchmodSync(fd, mode);
              left = size;
              if (!left) { fs.closeSync(fd); fd = undefined; }
            }
          }
          header = Buffer.alloc(0);
        }
      }
    });
    requirePackage(!first && !header.length && !left, 'truncated package');
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}

function prepareStore(store = STORE) {
  let directory = '/';
  for (const part of store.split('/')) {
    directory = path.join(directory, part);
    try { fs.mkdirSync(directory, 0o755); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    const info = fs.lstatSync(directory);
    requirePackage(info.isDirectory() && info.uid === 0 && !(info.mode & 0o022), 'unsafe store directory');
  }
}

/** The CLI fixes the store, input descriptor and system Bun. Tests use a private directory. */
export async function installOne(spec: string, store: string, input: number, bun: string) {
  const match = /^([1-9][0-9]{0,9}),([a-f0-9]{64}),([a-f0-9]{64})$/u.exec(spec);
  requirePackage(match && Number(match[1]) <= MAX_ARCHIVE, 'expected SIZE,ARCHIVE_SHA256,TREE_SHA256');
  const temp = fs.mkdtempSync(store + '/.install-');
  try {
    const archive = path.join(temp, 'archive'), stage = path.join(temp, 'tree'), dest = path.join(store, match[3]!);
    const fd = fs.openSync(archive, 'wx', 0o600), hash = createHash('sha256');
    try {
      const buffer = Buffer.allocUnsafe(1 << 18);
      for (let left = Number(match[1]); left > 0;) {
        const n = fs.readSync(input, buffer, 0, Math.min(buffer.length, left), null);
        requirePackage(n, 'short package input');
        hash.update(buffer.subarray(0, n));
        writeAll(fd, buffer.subarray(0, n));
        left -= n;
      }
    } finally { fs.closeSync(fd); }
    requirePackage(hash.digest('hex') === match[2], 'archive digest mismatch');
    fs.mkdirSync(stage, 0o755);
    await unpack(archive, stage);
    requirePackage(treeDigest(stage) === match[3], 'tree digest mismatch');
    const result = atomicRename(bun, stage, dest, 'publish');
    if (result === 'exists') {
      requirePackage(treeDigest(dest) === match[3], 'existing tree differs, refusing replacement');
      return 'reused ' + dest;
    } else {
      requirePackage(result === 'renamed', 'atomic publication unavailable or unconfirmed');
      return 'installed ' + dest;
    }
  } finally { fs.rmSync(temp, {recursive: true, force: true}); }
}

/**
 * A package with python/venv.json gets its venv from the machine's Python (src/kitchen/python-venv.ts): `python` is
 * the administrator's `--python`, which must be root-controlled, else the first system Python at the fixed paths.
 */
export function installVenv(tree: string, venvStore: string, python: string | undefined, bun: string) {
  return ensureVenv(tree, venvStore, python, (from, to) => {
    const result = atomicRename(bun, from, to, 'publish');
    requirePackage(result === 'renamed' || result === 'exists', 'atomic publication unavailable or unconfirmed');
    return result;
  });
}

export async function runStore(args: string[]) {
  const [action, ...inputs] = args;
  if (action === 'pack' && inputs.length === 2) {
    requirePackage(process.geteuid!() !== 0, 'pack as a normal user');
    console.log(JSON.stringify(await pack(inputs[0]!, inputs[1]!)));
  } else if (action === 'install' && inputs.length) {
    requirePackage(process.geteuid!() === 0, 'install requires root');
    let python: string | undefined;
    if (inputs[0] === '--python') {
      python = inputs[1];
      requirePackage(python !== undefined && path.isAbsolute(python), '--python needs an absolute path');
      inputs.splice(0, 2);
    }
    requirePackage(inputs.length > 0, 'no package');
    process.umask(0o022);
    prepareStore();
    // The administrator's launcher (scripts/kitchen-store) names one of the fixed system Bun paths; nothing else is taken.
    const named = process.env['KITCHEN_STORE_BUN'];
    const bun = named !== undefined && SYSTEM_BUNS.includes(named) ? named : SYSTEM_BUN;
    const trees: string[] = [];
    for (const spec of inputs) {
      console.log(await installOne(spec, STORE, 0, bun));
      trees.push(path.join(STORE, spec.split(',')[2]!));
    }
    requirePackage(fs.readSync(0, Buffer.alloc(1)) === 0, 'unexpected trailing input');
    for (const tree of trees) {
      if (!fs.existsSync(path.join(tree, 'python', 'venv.json'))) continue;
      prepareStore(VENV_STORE);
      console.log(installVenv(tree, VENV_STORE, python, bun));
    }
  } else throw new Error('usage: kitchen-store pack SOURCE OUTPUT | install [--python PYTHON] SIZE,ARCHIVE_SHA256,TREE_SHA256 ...');
}
