/** Read-only access to the content-addressed store. Its index and staging area are never consulted. */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { Declaration, InputPin, TemplateReference } from './decl.js';
import { CLI_NAMES, isGitHost, isSystemEngine } from './decl.js';
import { CLI_ARCHIVE_LIMIT, cliInput } from './cli-pins.js';
import { KitchenError } from './errors.js';

type Store = Pick<Declaration, 'inputs'>;
export const inputPath = (decl: Store, pin: InputPin): string =>
  path.join(decl.inputs.dir, 'objects', pin.sha256, path.basename(pin.input));

export interface Pin extends InputPin { key: string; executable?: boolean; url?: string }
export interface InputRow extends Pin { path: string; ok: boolean; why?: 'E_INPUT_MISSING' | 'E_INPUT_DIGEST' }

export function pinnedInputs(decl: Declaration): Pin[] {
  return [
    // A system Bun (pins.bun: {min_version}) is no input: the machine provides it (src/kitchen/system-tools.ts).
    ...(isSystemEngine(decl.pins.bun) ? [] : [{ key: 'pins.bun', ...decl.pins.bun, executable: true }]),
    ...(decl.pins.cook ? [{ key: 'pins.cook', ...decl.pins.cook }] : []),
    // The Git form is no object of this store: Kitchen fetches it into a private repository (host-git.ts).
    ...(isGitHost(decl.pins.host) ? [] : [{ key: 'pins.host', ...decl.pins.host }]),
    ...(decl.pins.connectors ? [{ key: 'pins.connectors', ...decl.pins.connectors }] : []),
    ...Object.entries(decl.pins.packages ?? {}).map(([key, pin]) => ({ key: 'pins.packages.' + key, ...pin })),
    { key: 'agent.recipe', ...decl.agent.recipe },
    ...Object.entries(decl.state ?? {}).flatMap(([key, entry]) => entry.kind === 'git' ? [{ key: 'state.' + key + '.seed', ...entry.seed }] : []),
    ...CLI_NAMES.flatMap(name => {
      const pin = decl.agent_clis?.[name]?.pin;
      return pin && !('track' in pin) ? [cliInput(name, pin)] : [];
    }),
    ...(decl.plugin ? [{ key: 'plugin', ...decl.plugin }] : []),
  ];
}

export function digestFd(fd: number, limit = Infinity): string {
  const hash = createHash('sha256'), buffer = Buffer.alloc(1 << 16);
  for (let read, offset = 0; (read = fs.readSync(fd, buffer, 0, buffer.length, offset)) > 0; offset += read) {
    if (offset + read > limit) throw new Error('object exceeds the size limit');
    hash.update(buffer.subarray(0, read));
  }
  return hash.digest('hex');
}

export function openObject(decl: Store, pin: Pin, uid: number): number {
  const file = inputPath(decl, pin);
  // O_NOFOLLOW only protects the leaf. Walk from the root down, refusing aliases and parents other
  // accounts could replace. Only the store components themselves must belong to the agent account.
  const parents: string[] = [];
  for (let dir = path.dirname(file); dir !== path.dirname(dir); dir = path.dirname(dir)) parents.unshift(dir);
  for (const dir of parents) {
    const info = fs.lstatSync(dir);
    const inStore = dir === decl.inputs.dir || dir.startsWith(decl.inputs.dir + '/');
    if (!info.isDirectory() || (info.uid !== uid && (inStore || info.uid !== 0)) || (info.mode & 0o022) !== 0)
      throw new Error('object parent is not a safe real directory');
  }
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const info = fs.fstatSync(fd), mode = info.mode & 0o7777;
    if (!info.isFile() || info.uid !== uid || info.nlink !== 1 || (pin.executable ? mode !== 0o500 : mode !== 0o400 && mode !== 0o500))
      throw new Error('object is not a private immutable regular file');
    return fd;
  } catch (error) { fs.closeSync(fd); throw error; }
}

const failure = (error: unknown): NonNullable<InputRow['why']> =>
  (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'E_INPUT_MISSING' : 'E_INPUT_DIGEST';

export function checkInputs(decl: Declaration, uid = process.geteuid!(), plugin?: InputRow): InputRow[] {
  return pinnedInputs(decl).map(pin => {
    if (pin.key === 'plugin' && plugin !== undefined) return plugin;
    const row: InputRow = { key: pin.key, input: pin.input, sha256: pin.sha256, path: inputPath(decl, pin), ok: false };
    try {
      const fd = openObject(decl, pin, uid);
      try {
        const limit = pin.key.startsWith('agent_clis.') ? CLI_ARCHIVE_LIMIT : Infinity;
        return fs.fstatSync(fd).size <= limit && digestFd(fd, limit) === pin.sha256
          ? { ...row, ok: true } : { ...row, why: 'E_INPUT_DIGEST' };
      } finally { fs.closeSync(fd); }
    } catch (error) { return { ...row, why: failure(error) }; }
  });
}

export const inputView = (row: InputRow) => ({ key: row.key, input: row.input, sha256: row.sha256, ok: row.ok, ...(row.why ? { error_code: row.why } : {}) });
export function requireInputs(decl: Declaration, uid: number, plugin?: InputRow): InputRow[] {
  const rows = checkInputs(decl, uid, plugin);
  const bad = rows.find(row => !row.ok && (row.key !== 'plugin' || plugin === undefined));
  if (bad) throw new KitchenError(bad.why!, bad.key + ' (' + bad.input + ') ' +
    (bad.why === 'E_INPUT_MISSING' ? 'is missing from the object store' : 'has the wrong bytes or object form'), { inputs: rows.map(inputView) });
  return rows;
}

/** Read only what the opened descriptor bounds, detecting a short read or growth. */
function readObject(decl: Store, pin: Pin, uid: number, limit: number): Buffer {
  const fd = openObject(decl, pin, uid);
  try { return readBoundedFd(fd, limit); } finally { fs.closeSync(fd); }
}

export function readBoundedFd(fd: number, limit: number): Buffer {
  const size = fs.fstatSync(fd).size;
  if (size > limit) throw new Error('object too large');
  const bytes = Buffer.alloc(size);
  for (let offset = 0; offset < size;) {
    const count = fs.readSync(fd, bytes, offset, size - offset, offset);
    if (count === 0) throw new Error('object shrank');
    offset += count;
  }
  if (fs.readSync(fd, Buffer.alloc(1), 0, 1, size) !== 0) throw new Error('object grew');
  return bytes;
}

export const TEMPLATE_LIMIT = 1 << 20;
export interface TemplateView extends TemplateReference {
  bytes_verified: boolean;
  commit_observed: string;
  reobserved?: boolean;
}
export const templateView = (pin: TemplateReference, bytes_verified = true): TemplateView =>
  ({ ...pin, bytes_verified, commit_observed: 'not observed' });
export type VerifiedTemplate = { pin: TemplateReference; bytes: Buffer };

/** Offline resolution checks the same bytes it hands to the declaration reader. The source is provenance only. */
export function readTemplateObject(store: Store, pin: TemplateReference, uid: number): VerifiedTemplate {
  let bytes: Buffer;
  try {
    bytes = readObject(store, { key: 'extends', input: 'template.yaml', sha256: pin.sha256 }, uid, TEMPLATE_LIMIT);
  } catch (error) {
    const code = failure(error);
    throw new KitchenError(code, 'extends: template.yaml ' +
      (code === 'E_INPUT_MISSING' ? 'is missing from the object store' : 'is not a usable object'), { template: templateView(pin, false) });
  }
  if (createHash('sha256').update(bytes).digest('hex') !== pin.sha256)
    throw new KitchenError('E_INPUT_DIGEST', 'extends: template.yaml has the wrong bytes', { template: templateView(pin, false) });
  return { pin, bytes };
}

/** The recipe is parsed from opened bytes after checking their digest in the recipe reader. */
export function readRecipeObject(decl: Declaration, limit: number): Buffer {
  try { return readObject(decl, { key: 'agent.recipe', ...decl.agent.recipe }, process.geteuid!(), limit); }
  catch (error) { throw new KitchenError(failure(error), 'agent.recipe is missing or not a usable object'); }
}

export function readPluginObject(decl: Declaration, uid: number, limit: number): { row: InputRow; bytes: Buffer | null } | undefined {
  if (!decl.plugin) return undefined;
  const { input, sha256 } = decl.plugin;
  const pin = { key: 'plugin', input, sha256 };
  const row: InputRow = { ...pin, path: inputPath(decl, pin), ok: false };
  try {
    const bytes = readObject(decl, pin, uid, limit);
    if (createHash('sha256').update(bytes).digest('hex') === sha256) return { row: { ...row, ok: true }, bytes };
    return { row: { ...row, why: 'E_INPUT_DIGEST' }, bytes: null };
  } catch (error) { return { row: { ...row, why: failure(error) }, bytes: null }; }
}
