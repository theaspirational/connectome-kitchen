/**
 * A package that is put together on the machine that uses it, from a list of parts that the template pins, instead of being
 * downloaded whole from the template's author: programs that others publish then reach a person from those others alone.
 *
 * `connectome.kitchen-assembly/v1`: `parts`, each a .tgz as npm and GitHub serve them, unpacked without its first folder at
 * `path` of the tree ('' is the tree itself), and `files`, small texts of the template's own. An npm part is known by the
 * registry's `sha512`; GitHub makes its archives anew at each request, so such a part is known by the digest of its tree.
 * `only` keeps the named files and folders of a part. Nothing is run. The result is a kitchen package in the stored form
 * (store.ts), the same bytes on every system, and the template pins those too.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { download, type Transport } from './download.js';
import { KitchenError } from './errors.js';
import { storedPackage, treeDigest } from './store.js';
import { isObj } from './recipe.js';
import { parseJson, type Json } from './yaml.js';

export const ASSEMBLY_SCHEMA = 'connectome.kitchen-assembly/v1';
export const ASSEMBLY_LIMIT = 4 << 20;
const PART_LIMIT = 256 << 20, UNPACKED_LIMIT = 1 << 30, AT_ONCE = 6;
export interface Part { path: string; url: string; sha512?: string; tree_sha256?: string; only?: string[] }
export interface Assembly { parts: Part[]; files: { path: string; text: string }[] }

const refuse = (why: string): never => { throw new KitchenError('E_TEMPLATE', 'assembly: ' + why); };
const keys = (value: Json | undefined, required: string[], optional: string[], at: string): Record<string, Json> => {
  if (!isObj(value) || !required.every(key => Object.hasOwn(value, key)) || !Object.keys(value).every(key => required.includes(key) || optional.includes(key)))
    return refuse(at + ' has other fields than it should');
  return value;
};
const inside = (value: Json | undefined, at: string): string => {
  if (typeof value !== 'string' || !value || value.length > 1024 || /[\x00-\x1f\x7f\\]/u.test(value) || value.split('/').some(part => !part || part === '.' || part === '..'))
    return refuse(at + ' is not a path inside the tree');
  return value;
};
const list = (value: Json | undefined, at: string): Json[] => Array.isArray(value) ? value : refuse(at + ' is not a list');

export function readAssembly(bytes: Buffer): Assembly {
  let data: Json;
  try { data = parseJson(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { return refuse('not strict JSON'); }
  const top = keys(data, ['schema', 'parts', 'files'], [], 'the list');
  if (top.schema !== ASSEMBLY_SCHEMA) refuse('schema must be ' + ASSEMBLY_SCHEMA);
  const parts = list(top.parts, 'parts').map((entry, i): Part => {
    const at = 'parts.' + i, part = keys(entry, ['path', 'url'], ['sha512', 'tree_sha256', 'only'], at);
    const { url, sha512, tree_sha256: tree } = part;
    if (typeof url !== 'string' || !/^https:\/\/[a-z0-9.-]+\/[A-Za-z0-9._~@/%+-]+$/u.test(url)) return refuse(at + '.url is not a plain https address');
    if (sha512 !== undefined && (typeof sha512 !== 'string' || !/^[A-Za-z0-9+/]{86}==$/u.test(sha512))) return refuse(at + '.sha512 is not a digest');
    if (tree !== undefined && (typeof tree !== 'string' || !/^[0-9a-f]{64}$/u.test(tree))) return refuse(at + '.tree_sha256 is not a digest');
    if (sha512 === undefined && tree === undefined) return refuse(at + ' has no digest');
    return { path: part.path === '' ? '' : inside(part.path, at + '.path'), url, ...(sha512 !== undefined && { sha512 }), ...(tree !== undefined && { tree_sha256: tree }),
      ...(part.only !== undefined && { only: list(part.only, at + '.only').map(each => inside(each, at + '.only')) }) };
  });
  if (!parts.length || parts.length > 1000) refuse('it takes 1 to 1000 parts');
  const files = list(top.files, 'files').map((entry, i) => {
    const at = 'files.' + i, file = keys(entry, ['path', 'text'], [], at);
    if (typeof file.text !== 'string') return refuse(at + '.text is not a text');
    return { path: inside(file.path, at + '.path'), text: file.text };
  });
  return { parts, files };
}

interface Entry { name: string; executable: boolean; bytes: Buffer }
const text = (block: Buffer, from: number, length: number) => {
  const field = block.subarray(from, from + length), end = field.indexOf(0);
  return new TextDecoder('utf-8', { fatal: true }).decode(end < 0 ? field : field.subarray(0, end));
};
const octal = (block: Buffer, from: number, length: number) => {
  const digits = text(block, from, length).trim();
  if (!/^[0-7]+$/u.test(digits)) throw new Error('bad number in a tar header');
  return parseInt(digits, 8);
};
/** The files of a .tgz, by their names below its one first folder. Folders are left out, and a link is refused where `wanted` takes it. */
export function* tarFiles(tgz: Buffer, wanted: (name: string) => boolean): Generator<Entry> {
  const tar = gunzipSync(tgz, { maxOutputLength: UNPACKED_LIMIT });
  let at = 0, long: string | undefined;
  while (at + 512 <= tar.length) {
    const head = tar.subarray(at, at + 512);
    if (head.every(byte => byte === 0)) return;
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : head[i]!;
    if (sum !== octal(head, 148, 8)) throw new Error('bad tar header');
    const size = octal(head, 124, 12), type = String.fromCharCode(head[156] || 48), body = tar.subarray(at + 512, at + 512 + size);
    if (body.length !== size) throw new Error('short tar file');
    at += 512 + Math.ceil(size / 512) * 512;
    if (type === 'x') {
      // length SP key=value LF, each: of those only a long name matters here.
      for (let i = 0; i < body.length;) {
        const space = body.indexOf(32, i), length = Number(body.subarray(i, space).toString());
        if (space < 0 || !Number.isSafeInteger(length) || length < 5 || i + length > body.length) throw new Error('bad pax header');
        const record = body.subarray(space + 1, i + length - 1).toString();
        if (record.startsWith('path=')) long = record.slice(5);
        else if (record.startsWith('size=')) throw new Error('a file too large for its header');
        i += length;
      }
      continue;
    }
    if (type === 'g') continue;
    if (type === 'L') { long = text(body, 0, size); continue; }
    const prefix = text(head, 257, 5) === 'ustar' ? text(head, 345, 155) : '';
    const full = long ?? (prefix ? prefix + '/' : '') + text(head, 0, 100);
    long = undefined;
    if (type === '5') continue;
    const name = full.replace(/^\.\//u, '').split('/').slice(1).join('/');
    if (!wanted(name)) continue;
    if (type !== '0') throw new Error('not a plain file: ' + name);
    yield { name: inside(name, 'a file of an archive'), executable: (octal(head, 100, 8) & 0o111) !== 0, bytes: body };
  }
}

async function fetched(part: Part, label: string, transport: Transport): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of download(part.url, label, transport)) {
    if ((size += chunk.byteLength) > PART_LIMIT) throw new KitchenError('E_FETCH', label + ': larger than a part may be');
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  if (part.sha512 !== undefined && createHash('sha512').update(bytes).digest('base64') !== part.sha512)
    throw new KitchenError('E_INPUT_DIGEST', label + ': not the bytes that the template pins');
  return bytes;
}

/** Puts the parts and files into the empty directory `tree`. Every name is taken once, also where a system does not tell large and small letters apart. */
export async function assemble(assembly: Assembly, tree: string, transport: Transport): Promise<void> {
  const taken = new Map<string, string>();
  const directory = (name: string) => {
    if (!name) return;
    const known = taken.get(name.toLowerCase());
    if (known === name + '/') return;
    if (known !== undefined) refuse(name + ' and ' + known + ' have one name');
    const above = path.posix.dirname(name);
    directory(above === '.' ? '' : above);
    taken.set(name.toLowerCase(), name + '/');
    fs.mkdirSync(path.join(tree, name));
    fs.chmodSync(path.join(tree, name), 0o755);
  };
  const write = (name: string, bytes: Uint8Array | string, executable: boolean) => {
    const above = path.posix.dirname(name), known = taken.get(name.toLowerCase());
    if (known !== undefined) refuse(name + ' and ' + known + ' have one name');
    directory(above === '.' ? '' : above);
    taken.set(name.toLowerCase(), name);
    const file = path.join(tree, name);
    fs.writeFileSync(file, bytes, { flag: 'wx' });
    fs.chmodSync(file, executable ? 0o755 : 0o644);
  };
  fs.chmodSync(tree, 0o755);
  const label = (part: Part) => part.path || path.posix.basename(part.url);
  // A few at a time, and in the tree in their order: a part of a part (its node_modules) comes after it.
  const waiting: Promise<Buffer>[] = [];
  try {
    for (const [i, part] of assembly.parts.entries()) {
      while (waiting.length < assembly.parts.length && waiting.length < i + AT_ONCE) {
        const next = assembly.parts[waiting.length]!, bytes = fetched(next, label(next), transport);
        bytes.catch(() => { /* told where it is waited for */ });
        waiting.push(bytes);
      }
      const bytes = await waiting[i]!, { only } = part;
      waiting[i] = Promise.resolve(Buffer.alloc(0));
      const wanted = (name: string) => name !== '' && (!only || only.some(each => name === each || name.startsWith(each + '/')));
      // Its own folder first, so that its digest is of it alone and not of parts that are there already.
      const apart = part.tree_sha256 === undefined ? undefined : fs.mkdtempSync(tree + '.part-');
      try {
        let count = 0;
        for (const entry of tarFiles(bytes, wanted)) {
          write((part.path ? part.path + '/' : '') + entry.name, entry.bytes, entry.executable);
          if (apart) {
            for (let above = path.posix.dirname(entry.name), rest = [] as string[]; ; above = path.posix.dirname(above)) {
              if (above !== '.') { rest.unshift(above); continue; }
              for (const each of rest) if (!fs.existsSync(path.join(apart, each))) { fs.mkdirSync(path.join(apart, each)); fs.chmodSync(path.join(apart, each), 0o755); }
              break;
            }
            fs.writeFileSync(path.join(apart, entry.name), entry.bytes, { flag: 'wx' });
            fs.chmodSync(path.join(apart, entry.name), entry.executable ? 0o755 : 0o644);
          }
          count++;
        }
        if (!count) refuse(label(part) + ' has nothing of what is wanted');
        if (apart) {
          fs.chmodSync(apart, 0o755);
          if (treeDigest(apart) !== part.tree_sha256) throw new KitchenError('E_INPUT_DIGEST', label(part) + ': not the files that the template pins');
        }
      } catch (error) {
        if (error instanceof KitchenError) throw error;
        throw new KitchenError('E_INPUT_DIGEST', label(part) + ': not a usable archive (' + (error as Error).message + ')');
      } finally { if (apart) fs.rmSync(apart, { recursive: true, force: true }); }
    }
  } finally { await Promise.allSettled(waiting); }
  for (const file of assembly.files) write(file.path, file.text, false);
}

/** Assembles in a folder beside `scratch`, hands the package's bytes to `write`, and returns the tree's digest. */
export async function assemblePackage(bytes: Buffer, scratch: string, transport: Transport, write: (chunk: Buffer) => void): Promise<string> {
  const assembly = readAssembly(bytes), tree = scratch + '.tree';
  fs.mkdirSync(tree, { mode: 0o755 });
  try {
    await assemble(assembly, tree, transport);
    const stored = storedPackage(tree);
    for (;;) {
      const next = stored.next();
      if (next.done) return next.value;
      write(next.value);
    }
  } finally { fs.rmSync(tree, { recursive: true, force: true }); }
}
