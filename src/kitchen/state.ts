import { atomicRename } from './atomic.js';
/** Generic kitchen-owned state and filesystem helpers. */
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { check_ancestors } from '../deploy.js';
import { realHost, type Host } from '../io/host.js';
import { credential_shaped, repository } from '../lock.js';
import { resourcePath } from './decl.js';
import type { Declaration } from './decl.js';
import { digestFd, inputPath } from './inputs.js';
import { BUN_INSTALL, bunVersion, KITCHEN_BUN, versionAtLeast } from './system-tools.js';
import { KitchenError } from './errors.js';
import { markerInitValid, mintInScratch, recordedUid, type MarkerInit } from './okfy-init.js';
import { ownMemory } from './session-memory.js';

export interface Check { name: string; ok: boolean; detail: string; code?: string; }

/** Kitchen's own Git calls: no global or system configuration, no prompt, no hooks. */
export function ownGitEnv(): Record<string, string> {
  return { PATH: '/usr/bin:/bin', HOME: '/nonexistent', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };
}

export interface GitResult { status: number | null; stdout: string; stderr: string; }
export function git(gitPath: string, args: readonly string[], env: Record<string, string> = ownGitEnv(), cwd?: string): GitResult {
  const done = spawnSync(gitPath, ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], { env, encoding: 'utf8', cwd: cwd ?? '/', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 << 20 });
  return { status: done.error ? null : done.status, stdout: done.stdout ?? '', stderr: done.stderr ?? '' };
}

/** No credential in the pack's own Git configuration: no credential helper, extra header, or credential-shaped value or URL. */
export function checkGitConfigClean(gitPath: string, pack: string): Check {
  const name = 'git_config_credentials';
  // --includes: what an included file sets counts, for the external process too; an include itself is refused.
  const done = git(gitPath, ['-C', pack, 'config', '--local', '--includes', '--list', '-z']);
  if (done.status !== 0) return { name, ok: false, detail: 'the resource\'s .git/config cannot be read' };
  for (const entry of done.stdout.split('\0').filter(Boolean)) {
    const cut = entry.indexOf('\n');
    const key = (cut < 0 ? entry : entry.slice(0, cut)).toLowerCase(), value = cut < 0 ? '' : entry.slice(cut + 1);
    if (key.startsWith('credential.') || /^http\..*extraheader$/u.test(key) || key.endsWith('.insteadof') || key.endsWith('.pushinsteadof')
      || key.startsWith('include.') || key.startsWith('includeif.') || key === 'core.sshcommand' || key === 'core.askpass')
      return { name, ok: false, detail: 'the resource\'s .git/config sets a credential helper, an extra header, a URL rewrite, an include, an SSH command or an askpass, which is not allowed in a state resource' };
    if (credential_shaped(value) || credential_shaped(key)) return { name, ok: false, detail: 'the resource\'s .git/config holds a credential-shaped value' };
    if (/^remote\..*\.(?:push)?url$/u.test(key) && !repository(value)) return { name, ok: false, detail: 'the resource\'s .git/config has a remote URL with a credential or of an unsafe form' };
  }
  return { name, ok: true, detail: 'no credential helper, extra header or credential-shaped value' };
}

/** Whether something is at `file`, a dangling link or an empty directory included. */
export function occupied(file: string): boolean {
  try { fs.lstatSync(file); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}


/** Makes `directory` and its missing parents 0700. Returns what it made, outermost first. */
function mkdirOwned(directory: string, made: string[] = []): string[] {
  if (occupied(directory)) {
    const info = fs.lstatSync(directory);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new KitchenError('E_STATE_SEED', 'a parent of the path is not a real directory');
    return made;
  }
  mkdirOwned(path.dirname(directory), made);
  fs.mkdirSync(directory, { mode: 0o700 });
  fs.chmodSync(directory, 0o700);
  made.push(directory);
  return made;
}

// Even an empty directory or a dangling link must win the race at the destination.
export function renameNoReplace(bun: string, from: string, to: string): 'renamed' | 'exists' {
  const result = atomicRename(bun, from, to, 'publish');
  if (result === 'renamed' || result === 'exists') return result;
  // Name the Bun when it is what failed: a missing executable, or one that is no Bun this Kitchen is qualified on.
  const version = bunVersion(bun);
  const which = version === undefined ? bun + ' does not run as Bun' : versionAtLeast(version, KITCHEN_BUN) ? '' : bun + ' is Bun ' + version;
  const tool = which ? '; ' + which + ': connectome-kitchen needs Bun ' + KITCHEN_BUN + ' or newer (install it from ' + BUN_INSTALL + ', or set tools.bun)' : '';
  throw new KitchenError('E_HOST_PREREQ', (result === 'unknown'
    ? 'atomic publication could not be confirmed, inspect the destination before retrying'
    : 'atomic publication requires Bun with bun:ffi and Linux renameat2 RENAME_NOREPLACE') + tool);
}

/**
 * Kitchen's temporary directories, journaled (`<root>/kitchen/scratch/<nonce>.json`). The journal entry, with a fresh
 * random nonce, is written BEFORE `mkdtemp`; the directory gets the nonce in `.kitchen-scratch` right after it is made,
 * and the clone is made inside it (`<scratch>/pack`), so the nonce file is never part of what is published. A crash
 * leaves at most: an entry and no directory, or a directory with or without its nonce file.
 */
const SCRATCH_SCHEMA = 'connectome.kitchen-scratch/v1';
const SCRATCH_NONCE = '.kitchen-scratch';
interface ScratchEntry { schema: typeof SCRATCH_SCHEMA; nonce: string; parent: string; prefix: string; purpose: string; created_at: string; }
export const scratchJournal = (decl: Declaration): string => path.join(decl.paths.root, 'kitchen', 'scratch');

export interface Scratch { dir: string; release(): void; }
export function journaledScratch(decl: Declaration, parent: string, prefix: string, purpose: string): Scratch {
  const nonce = randomBytes(16).toString('hex');
  const entry = path.join(scratchJournal(decl), nonce + '.json');
  const record: ScratchEntry = { schema: SCRATCH_SCHEMA, nonce, parent, prefix, purpose, created_at: new Date().toISOString() };
  writePrivate(entry, JSON.stringify(record) + '\n', 'wx');
  let dir: string;
  try { dir = fs.mkdtempSync(path.join(parent, prefix)); } catch (error) { fs.rmSync(entry, { force: true }); throw error; }
  fs.chmodSync(dir, 0o700);
  fs.writeFileSync(path.join(dir, SCRATCH_NONCE), nonce + '\n', { mode: 0o600, flag: 'wx' });
  // Made by this process a moment ago, and holding only what this process put there.
  return { dir, release: (): void => { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(entry, { force: true }); } };
}

export interface Recovery { recovered: number; uncertain: number; }
/**
 * Crash recovery, under the kitchen lock: a temporary directory is removed only where this root's journal recorded it
 * and the directory proves it (a real directory of this account under the reserved prefix, holding a single-link regular
 * file `.kitchen-scratch` of this account with the journal entry's nonce). Anything else under the prefix (no entry, no
 * nonce or another one, a link, another account's) is uncertain: it is left alone and counted for
 * the operator, its name in the private log only. A name is never reason enough to delete. Journal entries for this
 * parent and prefix are then dropped: theirs is recovered, never made, or is uncertain from now on.
 */
export function recoverScratch(decl: Declaration, parent: string, prefix: string, uid: number, log: (line: Record<string, unknown>) => void = () => {}): Recovery {
  const journal = scratchJournal(decl);
  const entries = new Map<string, string>();
  let leaves: string[] = [];
  try { leaves = fs.readdirSync(journal); } catch { /* no journal */ }
  for (const leaf of leaves) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(journal, leaf), 'utf8')) as ScratchEntry;
      if (data.schema === SCRATCH_SCHEMA && data.parent === parent && data.prefix === prefix && /^[0-9a-f]{32}$/u.test(data.nonce) && leaf === data.nonce + '.json') entries.set(data.nonce, path.join(journal, leaf));
    } catch { /* not an entry */ }
  }
  const result: Recovery = { recovered: 0, uncertain: 0 };
  if (!occupied(parent)) { for (const file of entries.values()) fs.rmSync(file, { force: true }); return result; }
  for (const leaf of fs.readdirSync(parent)) {
    if (!leaf.startsWith(prefix)) continue;
    const full = path.join(parent, leaf);
    let nonce: string | null = null;
    try {
      const info = fs.lstatSync(full);
      if (info.isDirectory() && info.uid === uid) {
        const marker = fs.lstatSync(path.join(full, SCRATCH_NONCE));
        if (marker.isFile() && marker.uid === uid && marker.nlink === 1) nonce = fs.readFileSync(path.join(full, SCRATCH_NONCE), 'utf8').trim();
      }
    } catch { nonce = null; }
    if (nonce !== null && entries.has(nonce)) {
      fs.rmSync(full, { recursive: true, force: true });
      result.recovered++;
      log({ scratch: 'recovered', path: full });
    } else {
      result.uncertain++;
      log({ scratch: 'uncertain, left for the operator', path: full });
    }
  }
  for (const file of entries.values()) fs.rmSync(file, { force: true });
  return result;
}

/** Writes a file atomically with mode 0600, creating its directory 0700. */
export function writePrivate(file: string, content: string, flag: 'w' | 'wx' = 'w'): void {
  mkdirOwned(path.dirname(file));
  if (flag === 'wx') { fs.writeFileSync(file, content, { mode: 0o600, flag: 'wx' }); return; }
  const temporary = path.join(path.dirname(file), '.' + path.basename(file) + '.' + randomBytes(4).toString('hex'));
  try {
    fs.writeFileSync(temporary, content, { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, file);
  } finally {
    if (occupied(temporary)) fs.rmSync(temporary, { force: true });
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The store: the Host's DATA_DIR, which is the engine's state_dir (cook's host layout, `layout.state`)

export function checkStore(store: string, uid: number, mustExist: boolean): Check {
  const name = 'memory.store';
  let info: fs.Stats;
  try { info = fs.lstatSync(store); } catch {
    return mustExist ? { name, ok: false, detail: 'the store (DATA_DIR) is not there: run prepare' } : { name, ok: true, detail: 'absent; prepare creates it 0700' };
  }
  if (!info.isDirectory() || info.isSymbolicLink()) return { name, ok: false, detail: 'the store path is not a real directory' };
  if (info.uid !== uid || (info.mode & 0o7777) !== 0o700) return { name, ok: false, detail: 'the store must be a directory of this account with mode 0700; not repaired' };
  return { name, ok: true, detail: 'a 0700 directory of this account (DATA_DIR)' };
}

const MARKER_SCHEMA = 'connectome.kitchen-state/v1';
const JOURNAL_SCHEMA = 'connectome.kitchen-state-prepare/v1';
const ORIGIN = '.kitchen-origin';
const SHA = /^[0-9a-f]{64}$/u, NONCE = /^[0-9a-f]{32}$/u, COMMIT = /^[0-9a-f]{40}$/u;
const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const inode = (info: fs.BigIntStats) => ({ dev: String(info.dev), ino: String(info.ino) });
const sameInode = (a: { dev: string; ino: string }, b: { dev: string; ino: string }): boolean => a.dev === b.dev && a.ino === b.ino;

type Resource = NonNullable<Declaration['state']>[string];
export interface Target {
  key: string;
  path: string;
  kind: Resource['kind'] | 'data_dir';
  seed?: Extract<Resource, { kind: 'git' }>['seed'];
  /** The declared state init: run only for a fresh target, in its scratch (see prepareState). */
  init?: NonNullable<Extract<Resource, { kind: 'git' }>['init']>;
  /** The file a fresh target gets after its init: where, and its text with the setting in it. */
  firstNote?: { path: string; text: string };
  frozen: string[];
}

export function stateTargets(decl: Declaration): Target[] {
  return [
    ...Object.entries(decl.state ?? {}).map(([key, entry]) => ({ key, path: resourcePath(decl, key),
      kind: entry.kind, ...(entry.kind === 'git' ? { seed: entry.seed, ...(entry.init ? { init: entry.init } : {}),
        ...(entry.first_note ? { firstNote: { path: entry.first_note.path, text: entry.first_note.lines.map(line => line.replaceAll('{}', () =>
          decl.settings?.[entry.first_note!.parameter] ?? decl.parameters?.[entry.first_note!.parameter]?.default ?? '') + '\n').join('') } } : {}) } : {}),
      frozen: [...(entry.frozen ?? [])].sort() })),
    { key: 'data_dir', path: decl.paths.data_dir, kind: 'data_dir', frozen: [] },
  ];
}

/** Where the resource in use lies: the target itself, or the memory of its own that the conversation in use has. */
export const inUse = (decl: Declaration, t: Pick<Target, 'path' | 'kind'>): string => (t.kind === 'git' ? ownMemory(decl, t.path) : null) ?? t.path;
/** Said where it is not the target: a person looks for the memory in the folder that was installed. */
const inUseCheck = (t: Target, at: string): Check[] => at === t.path ? [] : [{ name: 'state.' + t.key + '.in_use', ok: true,
  detail: 'the conversation in use has a memory of its own, made by /session new: ' + at + '. ' + t.path + ' stays with the older conversation' }];

interface Marker {
  schema: typeof MARKER_SCHEMA;
  key: string;
  kind: Target['kind'];
  path: string;
  dev: string;
  ino: string;
  nonce: string;
  seed_sha256: string | null;
  seed_commit: string | null;
  frozen: { paths: string[]; list_sha256: string; sha256: string };
  /** Only on a pack whose first prepare ran its state init: the UID minted and the commit that added it. Absent otherwise. */
  init?: MarkerInit;
}
interface Pending {
  schema: typeof JOURNAL_SCHEMA;
  key: string;
  path: string;
  nonce: string;
  publication?: { marker: Marker; inventory: string };
}
interface StateEntry {
  target: Target;
  marker: Marker | null;
  pending: Pending | null;
  present: boolean;
}

const stateRecords = (decl: Declaration): string => path.join(decl.paths.root, 'kitchen', 'state');
const markerPath = (decl: Declaration, t: Target): string => path.join(stateRecords(decl), t.key + '.json');
const pendingPath = (decl: Declaration, t: Target): string => path.join(stateRecords(decl), t.key + '.pending');
const originPath = (t: Target, root: string): string => t.kind === 'git' ? path.join(root, '.git', 'kitchen-origin') : path.join(root, ORIGIN);
const scratchPath = (t: Target, nonce: string): string => path.join(path.dirname(t.path), '.' + t.key + '.kitchen-new-' + nonce);

function privateText(file: string, uid: number, mode: number, limit = 1 << 16): string {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.uid !== uid || info.nlink !== 1 || (info.mode & 0o7777) !== mode || info.size > limit)
      throw new Error('not a private record');
    return fs.readFileSync(fd, 'utf8');
  } finally { fs.closeSync(fd); }
}

function markerValid(value: Marker, t: Target): boolean {
  return value.schema === MARKER_SCHEMA && value.key === t.key && value.kind === t.kind && value.path === t.path
    && typeof value.dev === 'string' && /^[0-9]+$/u.test(value.dev) && typeof value.ino === 'string' && /^[0-9]+$/u.test(value.ino)
    && typeof value.nonce === 'string' && NONCE.test(value.nonce)
    && (t.kind === 'git' ? typeof value.seed_sha256 === 'string' && SHA.test(value.seed_sha256)
      && typeof value.seed_commit === 'string' && COMMIT.test(value.seed_commit) : value.seed_sha256 === null && value.seed_commit === null)
    && Array.isArray(value.frozen.paths) && value.frozen.paths.every(entry => typeof entry === 'string')
    && value.frozen.list_sha256 === hash(value.frozen.paths) && typeof value.frozen.sha256 === 'string' && SHA.test(value.frozen.sha256)
    // Whatever the declaration says now: init ran (or not) at the first prepare, and a later declaration does not change that.
    && (value.init === undefined || (t.kind === 'git' && markerInitValid(value.init)));
}

function readMarker(decl: Declaration, t: Target, uid: number): Marker | null {
  try {
    const marker = JSON.parse(privateText(markerPath(decl, t), uid, 0o400)) as Marker;
    return markerValid(marker, t) ? marker : null;
  } catch { return null; }
}
function readPending(decl: Declaration, t: Target, uid: number): Pending | null {
  try {
    const pending = JSON.parse(privateText(pendingPath(decl, t), uid, 0o600)) as Pending;
    if (pending.schema !== JOURNAL_SCHEMA || pending.key !== t.key || pending.path !== t.path
      || typeof pending.nonce !== 'string' || !NONCE.test(pending.nonce)) return null;
    const pub = pending.publication;
    if (pub !== undefined && (!markerValid(pub.marker, t) || pub.marker.nonce !== pending.nonce
      || typeof pub.inventory !== 'string' || !SHA.test(pub.inventory))) return null;
    return pending;
  } catch { return null; }
}
const matchesPending = (marker: Marker, pending: Pending | null): boolean =>
  pending?.publication !== undefined && hash(marker) === hash(pending.publication.marker);

const isResource = (t: Target, uid: number): boolean => {
  const info = fs.lstatSync(t.path);
  return info.isDirectory() && info.uid === uid;
};

function matchesOrigin(t: Target, root: string, marker: Marker, uid: number): boolean {
  return (t.kind !== 'git' || fs.lstatSync(path.join(root, '.git')).isDirectory())
    && privateText(originPath(t, root), uid, 0o400, 64) === marker.nonce + '\n';
}

/**
 * The recorded path and the nonce inside prove the resource. The marker's device and inode do not count: they are
 * new when the directory is put back from a backup, and can be when a disk is moved or the machine starts again.
 */
function owns(t: Target, marker: Marker, uid: number): boolean {
  try { return isResource(t, uid) && matchesOrigin(t, t.path, marker, uid); }
  catch { return false; }
}

/** check_ancestors also applies its own engine semantics. Here a missing parent is OK, but an alias never is. */
export function requireAncestors(file: string, uid: number, host: Host): void {
  try {
    check_ancestors(file, host);
    const parents: string[] = [];
    for (let parent = path.dirname(file); parent !== path.dirname(parent); parent = path.dirname(parent)) parents.unshift(parent);
    for (const dir of parents) {
      if (!occupied(dir)) break;
      const info = fs.lstatSync(dir);
      if (!info.isDirectory() || (info.uid !== 0 && info.uid !== uid) || (info.mode & 0o022) !== 0) throw new Error('unsafe parent');
    }
  } catch {
    throw new KitchenError('E_HOST_PREREQ', 'ancestors must be real directories of this account or root, not group/other-writable: ' + file);
  }
}

export function statePreflight(decl: Declaration, uid: number, host: Host): StateEntry[] {
  requireAncestors(path.join(stateRecords(decl), '.path-check'), uid, host);
  return stateTargets(decl).map(target => {
    requireAncestors(target.path, uid, host);
    const present = occupied(target.path), marker = readMarker(decl, target, uid), pending = readPending(decl, target, uid);
    const markerThere = occupied(markerPath(decl, target)), pendingThere = occupied(pendingPath(decl, target));
    if ((present && (marker === null || !owns(target, marker, uid))) ||
      (!present && markerThere && (marker === null || !matchesPending(marker, pending))) ||
      (pendingThere && (pending === null || (present && (!marker || !matchesPending(marker, pending))))))
      throw new KitchenError('E_STATE_EXISTS', 'state.' + target.key + ': target or ownership record is foreign; kitchen never adopts or replaces it');
    return { target, present, marker, pending };
  });
}

function regularDigest(full: string, before: fs.BigIntStats, uid: number, dev: bigint): string {
  const fd = fs.openSync(full, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const info = fs.fstatSync(fd, { bigint: true });
    if (!info.isFile() || info.uid !== BigInt(uid) || info.dev !== dev || info.nlink !== 1n || info.ino !== before.ino
      || info.mode !== before.mode || info.size !== before.size || info.mtimeNs !== before.mtimeNs || info.ctimeNs !== before.ctimeNs)
      throw new Error('not a stable single-link regular file');
    const digest = digestFd(fd);
    const after = fs.fstatSync(fd, { bigint: true });
    if (after.ctimeNs !== info.ctimeNs || after.mtimeNs !== info.mtimeNs || after.size !== info.size || after.mode !== info.mode)
      throw new Error('file changed while being read');
    return digest;
  } finally { fs.closeSync(fd); }
}

interface InventoryEntry {
  path: string;
  type: 'directory' | 'file' | 'link';
  mode: number;
  size: string;
  device: string;
  inode: string;
  sha256?: string;
}

/** Value-free walk. Full scratch comparisons bind the inode, including that of the directory being published.
 * Links outside frozen paths are inventoried as links; a link's target text is hashed, never traversed.
 */
function scan(root: string, uid: number, frozen?: string[]): InventoryEntry[] {
  const rootInfo = fs.lstatSync(root, { bigint: true }), rows: InventoryEntry[] = [];
  const isOurDirectory = (info: fs.BigIntStats): boolean =>
    info.isDirectory() && info.dev === rootInfo.dev && info.uid === BigInt(uid);
  const walk = (relative: string): void => {
    const full = path.join(root, relative), info = fs.lstatSync(full, { bigint: true });
    if (info.dev !== rootInfo.dev || info.uid !== BigInt(uid)) throw new Error('foreign entry');
    const entry = { path: relative, mode: Number(info.mode & 0o777n), size: String(info.size),
      device: String(info.dev), inode: String(info.ino) };
    if (info.isDirectory()) {
      rows.push({ ...entry, type: 'directory' });
      for (const leaf of fs.readdirSync(full).sort()) walk(relative ? relative + '/' + leaf : leaf);
    } else if (info.isFile()) {
      rows.push({ ...entry, type: 'file', sha256: regularDigest(full, info, uid, rootInfo.dev) });
      return;
    } else if (info.isSymbolicLink() && frozen === undefined) {
      rows.push({ ...entry, type: 'link', sha256: createHash('sha256').update(fs.readlinkSync(full, { encoding: 'buffer' })).digest('hex') });
    } else throw new Error('link or special file');
    const after = fs.lstatSync(full, { bigint: true });
    if (after.dev !== info.dev || after.ino !== info.ino || after.mode !== info.mode || after.ctimeNs !== info.ctimeNs || after.mtimeNs !== info.mtimeNs)
      throw new Error('entry changed while being read');
  };
  if (!isOurDirectory(rootInfo)) throw new Error('not a state directory');
  if (frozen === undefined) walk('');
  else for (const entry of frozen) {
    const bare = entry.endsWith('/') ? entry.slice(0, -1) : entry;
    let ancestor = root;
    for (const component of bare.split('/').slice(0, -1)) {
      ancestor = path.join(ancestor, component);
      if (!isOurDirectory(fs.lstatSync(ancestor, { bigint: true }))) throw new Error('invalid frozen ancestor');
    }
    walk(bare);
  }
  return rows;
}

/** Derive the marker's frozen binding from the same inventory I0 used for publication, not a second set of bytes. */
function frozenManifest(rows: InventoryEntry[], paths: string[]): string {
  const byPath = new Map(rows.map(entry => [entry.path, entry]));
  for (const selected of paths) {
    const directory = selected.endsWith('/');
    const entry = byPath.get(directory ? selected.slice(0, -1) : selected);
    if (entry?.type !== (directory ? 'directory' : 'file')) throw new Error('missing or invalid frozen entry');
  }
  const files = rows.filter(entry => paths.some(selected => selected.endsWith('/') ? entry.path.startsWith(selected) : entry.path === selected))
    .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
    .flatMap(({ path, type, mode, size, sha256 }) => {
      if (type === 'link') throw new Error('link in frozen path');
      return type === 'file' ? [{ path, mode, size, sha256 }] : [];
    });
  return hash({ domain: 'connectome.kitchen-frozen/v1', paths, files });
}

function genericChecks(decl: Declaration, t: Target, root: string, uid: number): Check[] {
  const name = 'state.' + t.key, check = checkStore(root, uid, true);
  if (t.kind === 'data_dir') return [{ ...check, name: name + '.present' }];
  const checks = [{ ...check, name: name + '.present', detail: check.ok ? 'a real 0700 directory of this account' : 'require a real 0700 directory of this account' }];
  if (!check.ok || t.kind !== 'git') return checks;
  const run = (...args: string[]) => git(decl.tools.git, ['-C', root, ...args]);
  const top = run('rev-parse', '--show-toplevel'), head = run('rev-parse', '--verify', 'HEAD^{commit}');
  checks.push({ name: name + '.git', ok: head.status === 0 && COMMIT.test(head.stdout.trim()) && top.status === 0 && top.stdout.trim() === root,
    detail: head.status === 0 && COMMIT.test(head.stdout.trim()) ? 'work tree HEAD ' + head.stdout.trim() : 'no Git HEAD commit at the work tree root' });
  const clean = checkGitConfigClean(decl.tools.git, root);
  checks.push({ ...clean, name: name + '.git_config_credentials' });
  const identity = decl.git!;
  const configured = (key: string, expected: string): boolean => {
    const got = run('config', '--local', '--no-includes', '--get-all', key);
    return got.status === 0 && got.stdout === expected + '\n';
  };
  checks.push({ name: name + '.git_identity', ok: configured('user.name', identity.name) && configured('user.email', identity.email),
    detail: 'the local Git configuration must hold the declared identity' });
  return checks;
}

/** A template that names nothing as frozen says so of what it makes. A resource that an earlier one made keeps the list of then. */
const frozenOf = (t: Target, marker: Marker): string[] => t.frozen.length ? t.frozen : marker.frozen.paths;

function frozenCheck(decl: Declaration, t: Target, root: string, uid: number, marker: Marker, seedDigest?: string): Check {
  const name = 'state.' + t.key + '.frozen', frozen = frozenOf(t, marker);
  let found: string;
  try { found = seedDigest ?? frozenManifest(scan(root, uid, frozen), frozen); } catch {
    return { name, ok: false, detail: 'a frozen entry is missing, linked, has the wrong type or could not be read safely' };
  }
  const agreement = decl.agreed?.[t.key];
  if (agreement === undefined && hash(frozen) !== marker.frozen.list_sha256)
    return { name, ok: false, detail: 'frozen list changed from ' + JSON.stringify(marker.frozen.paths) + ' to ' +
      JSON.stringify(frozen) + '; current digest ' + found + '; agree by setting `agreed.' + t.key + '`' };
  const expected = agreement ?? marker.frozen.sha256;
  return { name, ok: found === expected, detail: found === expected ? 'agreed frozen digest ' + found :
    'frozen digest mismatch: disk ' + found + ', agreed ' + expected + '; agree by setting `agreed.' + t.key + '` before first start, or explicitly while stopped after launch' };
}

const contentCheck = (t: Target): Check => ({ name: 'state.' + t.key + '.content', ok: false,
  detail: 'changed during prepare or publication was interrupted; inspect the published resource before proceeding' });

export function stateChecks(decl: Declaration, uid: number, host: Host): Check[] {
  return stateTargets(decl).flatMap(t => {
    const name = 'state.' + t.key + '.origin', content: Check[] = [];
    try {
      requireAncestors(t.path, uid, host);
      requireAncestors(path.join(stateRecords(decl), '.path-check'), uid, host);
      if (occupied(t.path) && occupied(pendingPath(decl, t))) content.push(contentCheck(t));
      const marker = readMarker(decl, t, uid);
      if (marker !== null && owns(t, marker, uid)) {
        const minted = recordedUid(marker);
        const at = inUse(decl, t);
        return [{ name, ok: true, detail: 'path and nonce prove ownership' + (minted === null ? '' : '; bundle_uid ' + minted + ' minted by the state init at the first prepare') }, ...content,
          ...inUseCheck(t, at), ...genericChecks(decl, t, at, uid), frozenCheck(decl, t, at, uid, marker)];
      }
    } catch { /* bad path or inaccessible proof */ }
    return [{ name, ok: false, detail: 'resource absent or not proved to belong to this kitchen; not adopted' }, ...content];
  });
}

/** Readback may read the ownership records, but opens no live resource file for origin or frozen checks. */
export function readbackResources(decl: Declaration, uid: number, host: Host) {
  return stateTargets(decl).map(target => {
    const key = target.key, name = 'state.' + key, at = inUse(decl, target);
    let marker: Marker | null = null;
    try {
      requireAncestors(target.path, uid, host);
      requireAncestors(path.join(stateRecords(decl), '.path-check'), uid, host);
      const record = readMarker(decl, target, uid);
      if (record !== null && !occupied(pendingPath(decl, target)) && isResource(target, uid)
        && checkStore(target.path, uid, true).ok && checkStore(at, uid, true).ok) marker = record;
    } catch { /* unavailable proof */ }
    const check: Check = { name: name + '.marker', ok: marker !== null, detail: marker === null
      ? 'no matching ownership record and private resource directory' : 'marker matches resource path; its nonce is checked on a copy' };
    const verifyCopy = (copy: string): Check[] => {
      if (marker === null) return [];
      // The Host made it, so it has no nonce of Kitchen's: the conversation's entry names it.
      if (at !== target.path) return [frozenCheck(decl, target, copy, uid, marker)];
      let ok = false;
      try { ok = matchesOrigin(target, copy, marker, uid); } catch { /* no copy origin */ }
      return [{ name: name + '.origin', ok, detail: ok ? 'the copy contains the recorded origin nonce' : 'the copy does not prove the recorded origin' },
        frozenCheck(decl, target, copy, uid, marker)];
    };
    return { key, target, at, checks: [check, ...inUseCheck(target, at)], check, verifyCopy };
  });
}

function initialize(decl: Declaration, t: Target, root: string, nonce: string): void {
  if (t.kind === 'git') {
    const seed = t.seed!, bundle = inputPath(decl, seed);
    const env = { ...ownGitEnv(), GIT_ALLOW_PROTOCOL: 'file' };
    const run = (args: string[], detail: string): string => {
      const done = git(decl.tools.git, args, env);
      if (done.status !== 0) throw new KitchenError('E_STATE_SEED', 'state.' + t.key + ': ' + detail);
      return done.stdout.trim();
    };
    const inRoot = (args: string[], detail: string) => run(['-C', root, ...args], detail);
    run(['init', '--quiet', '--initial-branch=main', root], 'git init failed');
    inRoot(['bundle', 'verify', '--quiet', bundle], 'the seed bundle does not verify');
    const namespace = 'refs/kitchen-seed-' + nonce;
    inRoot(['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', bundle, '+refs/*:' + namespace + '/*'], 'the seed bundle cannot be fetched');
    inRoot(['cat-file', '-e', seed.commit + '^{commit}'], 'the bundle does not contain the seed commit');
    inRoot(['checkout', '--quiet', '-B', 'main', seed.commit], 'checkout of the seed commit failed');
    for (const ref of inRoot(['for-each-ref', '--format=%(refname)', namespace], 'seed refs cannot be listed').split('\n').filter(Boolean))
      inRoot(['update-ref', '-d', ref], 'a seed ref cannot be removed');
    inRoot(['gc', '--quiet', '--prune=now'], 'the new work tree cannot be compacted');
    if (inRoot(['rev-parse', 'HEAD'], 'the work tree has no HEAD') !== seed.commit)
      throw new KitchenError('E_STATE_SEED', 'state.' + t.key + ': HEAD is not the pinned seed commit');
    inRoot(['config', '--local', 'user.name', decl.git!.name], 'the declared identity cannot be set');
    inRoot(['config', '--local', 'user.email', decl.git!.email], 'the declared identity cannot be set');
    // Git tidies up after a commit before it ends, and not behind the back of whoever copies the memory next.
    for (const key of ['maintenance.autoDetach', 'gc.autoDetach']) inRoot(['config', '--local', key, 'false'], 'the work tree cannot be set up');
  }
  fs.writeFileSync(originPath(t, root), nonce + '\n', { flag: 'wx', mode: 0o400 });
}

type Moment = 'journal' | 'scratch-created' | 'scratch' | 'initialized' | 'state-init' | 'inventory' | 'after-check' | 'before-marker' | 'marker' | 'after-rename' | 'before-journal-clear' | 'published';
interface PrepareView { phase: 'prepare'; paths: Readonly<Record<string, string>>; fresh: readonly string[] }
export interface StateSeams {
  step?(moment: Moment, target: Target, scratch: string): void;
  /** Called inside the transitional check, not between the check's return and the next inventory. */
  duringCheck?(view: PrepareView): Check[] | void;
}
interface StateNotes {
  note(change: string): void;
  log(entry: Record<string, unknown>): void;
  seams?: StateSeams;
  /** Who owns a path, for the state init's runtime pin (`Host.lstat`). */
  host?: Host;
}
interface Staged {
  target: Target;
  journal: Pending;
  wrapper: string;
  wrapperIdentity?: ReturnType<typeof inode>;
  root: string;
  markerIdentity?: ReturnType<typeof inode>;
  renamed: boolean;
}

function removeScratch(directory: string, identity: ReturnType<typeof inode>): void {
  if (occupied(directory)) {
    const info = fs.lstatSync(directory, { bigint: true });
    if (info.isDirectory() && sameInode(identity, inode(info))) fs.rmSync(directory, { recursive: true, force: true });
  }
}

function recoverState(decl: Declaration, entry: StateEntry, uid: number, notes: StateNotes): Recovery {
  const { target: t, present, pending, marker } = entry;
  const parent = path.dirname(t.path), prefix = '.' + t.key + '.kitchen-new-';
  const result = { recovered: 0, uncertain: occupied(parent) ? fs.readdirSync(parent).filter(leaf => leaf.startsWith(prefix)).length : 0 };
  if (!pending) return result;
  if (present && pending.publication) {
    let matches: boolean;
    try { matches = hash(scan(t.path, uid)) === pending.publication.inventory; } catch { matches = false; }
    if (!matches) throw new KitchenError('E_STATE_CHECK', 'state.' + t.key + ': changed during prepare', { checks: [contentCheck(t)] });
  }
  const wrapper = scratchPath(t, pending.nonce);
  if (occupied(wrapper)) {
    let info: fs.BigIntStats | undefined;
    try {
      const found = fs.lstatSync(wrapper, { bigint: true });
      if (found.isDirectory() && found.uid === BigInt(uid)
        && privateText(path.join(wrapper, '.kitchen-scratch'), uid, 0o400, 64) === pending.nonce + '\n') info = found;
    } catch { /* a private scratch could not be proved */ }
    if (info !== undefined) {
      removeScratch(wrapper, inode(info));
      result.uncertain--;
      result.recovered++;
      notes.note('removed 1 temporary clone of an interrupted prepare for state.' + t.key);
      notes.log({ state: t.key, scratch: 'recovered' });
    } else notes.log({ state: t.key, scratch: 'uncertain, left for the operator', path: wrapper });
  }
  if (!present && marker !== null) fs.unlinkSync(markerPath(decl, t));
  fs.unlinkSync(pendingPath(decl, t));
  return result;
}

export function prepareState(
  decl: Declaration, uid: number, entries: StateEntry[],
  check: (view: PrepareView) => Check[], notes: StateNotes,
): { checks: Check[]; resources: { key: string; path: string; kind: Target['kind']; created: boolean; recovery: Recovery; bundle_uid?: string }[] } {
  const staged: Staged[] = [], checks: Check[] = [];
  const paths: Record<string, string> = Object.create(null), fresh: string[] = [];
  const madeParents: string[] = [];
  const checkFailure = (all: Check[]): void => {
    const red = all.find(result => !result.ok);
    if (red) throw new KitchenError('E_STATE_CHECK', red.name + (red.code === undefined ? '' : ' (' + red.code + ')') + ': ' + red.detail, { checks: all });
  };
  const step = (moment: Moment, { target, root }: Staged): void => notes.seams?.step?.(moment, target, root);
  const boundInventory = ({ target, root }: Staged, at = root): InventoryEntry[] => {
    try { return scan(at, uid); } catch {
      throw new KitchenError('E_STATE_CHECK', 'state.' + target.key + ': could not inventory state safely', { checks: [contentCheck(target)] });
    }
  };
  const unchanged = (s: Staged, published = false): void => {
    if (hash(boundInventory(s, published ? s.target.path : s.root)) !== s.journal.publication!.inventory)
      throw new KitchenError('E_STATE_CHECK', 'state.' + s.target.key + ': changed during prepare', { checks: [contentCheck(s.target)] });
  };
  const recoveries = new Map<string, Recovery>();
  const uids = new Map<string, string>();
  for (const { target, marker } of entries) { const uid = recordedUid(marker); if (uid !== null) uids.set(target.key, uid); }
  try {
    for (const entry of entries) recoveries.set(entry.target.key, recoverState(decl, entry, uid, notes));
    for (const { target: t, present, marker } of entries) {
      if (present) {
        const at = paths[t.key] = inUse(decl, t);
        const existing = [...genericChecks(decl, t, at, uid), frozenCheck(decl, t, at, uid, marker!)];
        checks.push(...existing);
        checkFailure(checks);
        continue;
      }
      const nonce = randomBytes(16).toString('hex'), wrapper = scratchPath(t, nonce), root = path.join(wrapper, 'resource');
      const journal: Pending = { schema: JOURNAL_SCHEMA, key: t.key, path: t.path, nonce };
      writePrivate(pendingPath(decl, t), JSON.stringify(journal) + '\n', 'wx');
      const s: Staged = { target: t, journal, wrapper, root, renamed: false };
      staged.push(s);
      step('journal', s);
      mkdirOwned(path.dirname(t.path), madeParents);
      fs.mkdirSync(wrapper, { mode: 0o700 });
      s.wrapperIdentity = inode(fs.lstatSync(wrapper, { bigint: true }));
      step('scratch-created', s);
      fs.writeFileSync(path.join(wrapper, '.kitchen-scratch'), nonce + '\n', { flag: 'wx', mode: 0o400 });
      fs.mkdirSync(root, { mode: 0o700 });
      step('scratch', s);
      initialize(decl, t, root, nonce);
      step('initialized', s);
      let minted: MarkerInit | undefined;
      if (t.init !== undefined) {
        // OKFy mints the bundle_uid (state.<key>.init.okfy, src/kitchen/okfy-init.ts): a fresh target only, inside this
        // scratch, before inventory, check, marker and publication. One call per scratch: any failure throws, and the
        // finally below discards the scratch through the journal.
        minted = mintInScratch(t.key, t.init, root, t.seed!.commit, args => git(decl.tools.git, ['-C', root, ...args]), notes.host ?? realHost, notes.log);
        uids.set(t.key, recordedUid({ init: minted })!);
        step('state-init', s);
      }
      if (t.firstNote !== undefined) {
        const file = path.join(root, t.firstNote.path);
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o755 });
        fs.writeFileSync(file, t.firstNote.text, { flag: 'wx', mode: 0o644 });
        for (const args of [['add', '--', t.firstNote.path], ['commit', '--quiet', '--no-verify', '-m', 'Add ' + t.firstNote.path + ' from the installation\'s answers']])
          if (git(decl.tools.git, ['-C', root, '-c', 'core.hooksPath=/dev/null', ...args]).status !== 0)
            throw new KitchenError('E_STATE_SEED', 'state.' + t.key + ': the first note could not be committed');
      }
      checks.push(...genericChecks(decl, t, root, uid));
      checkFailure(checks);
      const i0 = boundInventory(s);
      let frozen: string;
      try { frozen = frozenManifest(i0, t.frozen); } catch {
        const red = { name: 'state.' + t.key + '.frozen', ok: false, detail: 'a seed frozen entry is missing, linked or unreadable' };
        throw new KitchenError('E_STATE_CHECK', red.detail, { checks: [red] });
      }
      const m: Marker = { schema: MARKER_SCHEMA, key: t.key, kind: t.kind, path: t.path, ...inode(fs.lstatSync(root, { bigint: true })), nonce,
        seed_sha256: t.seed?.sha256 ?? null, seed_commit: t.seed?.commit ?? null,
        frozen: { paths: t.frozen, list_sha256: hash(t.frozen), sha256: frozen }, ...(minted ? { init: minted } : {}) };
      journal.publication = { marker: m, inventory: hash(i0) };
      checks.push(frozenCheck(decl, t, root, uid, m, frozen));
      checkFailure(checks);
      step('inventory', s);
      paths[t.key] = root;
      fresh.push(t.key);
    }

    const hook = check({ phase: 'prepare', paths: Object.freeze(paths), fresh: Object.freeze(fresh) });
    // Deliberately the first thing after the hook returns. The seam is not part of the hook.
    for (const s of staged) step('after-check', s);
    for (const s of staged) unchanged(s);
    checks.push(...hook);
    checkFailure(checks);

    for (const s of staged) {
      const { target: t, journal } = s, file = markerPath(decl, t);
      writePrivate(pendingPath(decl, t), JSON.stringify(journal) + '\n');
      step('before-marker', s);
      unchanged(s);
      try {
        const fd = fs.openSync(file, 'wx', 0o400);
        try {
          s.markerIdentity = inode(fs.fstatSync(fd, { bigint: true }));
          fs.writeFileSync(fd, JSON.stringify(journal.publication!.marker) + '\n');
        } finally { fs.closeSync(fd); }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST')
          throw new KitchenError('E_STATE_EXISTS', 'state.' + t.key + ': a marker appeared during prepare; not replaced');
        throw error;
      }
      step('marker', s);
      const published = (): void => {
        s.renamed = true;
        notes.note('state.' + t.key + ' ' + t.path);
      };
      try {
        if (renameNoReplace(decl.tools.bun, s.root, t.path) === 'exists')
          throw new KitchenError('E_STATE_EXISTS', 'state.' + t.key + ': something arrived at the target; not replaced');
        published();
      } catch (error) {
        // The helper can die after the kernel committed the rename. Do not discard the only ownership proof.
        if (occupied(t.path) && sameInode(journal.publication!.marker, inode(fs.lstatSync(t.path, { bigint: true })))) published();
        throw error;
      }
      step('after-rename', s);
      unchanged(s, true); // this also proves the target's device and inode equal the scratch's
      if (s.wrapperIdentity) removeScratch(s.wrapper, s.wrapperIdentity);
      step('before-journal-clear', s);
      fs.unlinkSync(pendingPath(decl, t));
      step('published', s);
    }
    return { checks, resources: entries.map(({ target: t, present }) => ({ key: t.key, path: t.path, kind: t.kind, created: !present, recovery: recoveries.get(t.key)!,
      ...(uids.has(t.key) ? { bundle_uid: uids.get(t.key)! } : {}) })) };
  } finally {
    for (const s of staged) {
      // A destination is never removed, even on content failure. Keep its pending check red until recovery/operator action.
      if (!s.renamed) {
        const file = markerPath(decl, s.target);
        if (s.markerIdentity && occupied(file) && sameInode(s.markerIdentity, inode(fs.lstatSync(file, { bigint: true })))) fs.unlinkSync(file);
      }
      if (s.wrapperIdentity) removeScratch(s.wrapper, s.wrapperIdentity);
      if (!s.renamed) fs.unlinkSync(pendingPath(decl, s.target));
    }
    for (const parent of madeParents.reverse()) {
      try { fs.rmdirSync(parent); } catch { /* not empty, or already absent */ }
    }
  }
}

export interface Inventory { entries: number; sha256: string; content: string; }
/**
 * A value-free inventory of a tree of directories and regular files: per entry its type, mode, size, mtime and inode
 * (`sha256`), and separately its relative path, type, size and content digest only (`content`, which a copy must share).
 * A link or a special file anywhere throws.
 */
const privateMode = (mode: number) => (mode & 0o7022) === 0;

/** The browser's profile in the data folder (connectors/browser): sign-ins, caches, and links while Chromium runs or after it was killed. Nothing of it is read back, so it is neither looked through nor copied. */
const BROWSER_PROFILE = 'browser';

/** Metadata binds the entry itself; content equivalence includes the modes the frozen manifest hashes. */
export function treeInventory(root: string, uid = process.geteuid!()): Inventory {
  const rows: string[] = [], content: string[] = [];
  const dev = fs.lstatSync(root, { bigint: true }).dev;
  const walk = (relative: string): void => {
    const full = relative ? path.join(root, relative) : root;
    const info = fs.lstatSync(full, { bigint: true }), mode = Number(info.mode & 0o7777n);
    if (!info.isFile() && !info.isDirectory()) throw new KitchenError('E_DATA_DIR', 'a link or a special file');
    if (info.uid !== BigInt(uid) || info.dev !== dev || !privateMode(mode))
      throw new KitchenError('E_DATA_DIR', 'a file or directory is not private to the account');
    const digest = info.isFile() ? regularDigest(full, info, uid, dev) : '';
    rows.push(JSON.stringify(relative || '.') + ' ' + info.mode.toString(8) + ' ' + info.size + ' ' + info.mtimeNs + ' ' + info.ctimeNs +
      ' ' + info.dev + ' ' + info.ino + ' ' + digest);
    content.push(JSON.stringify(relative || '.') + ' ' + mode.toString(8) + ' ' + (info.isFile() ? 'f ' + info.size + ' ' + digest : 'd'));
    if (info.isDirectory()) {
      for (const leaf of fs.readdirSync(full).sort()) if (relative || leaf !== BROWSER_PROFILE) walk(relative ? relative + '/' + leaf : leaf);
      const again = fs.lstatSync(full, { bigint: true });
      if (again.dev !== info.dev || again.ino !== info.ino || again.ctimeNs !== info.ctimeNs || again.mtimeNs !== info.mtimeNs)
        throw new KitchenError('E_DATA_DIR', 'a directory changed while being inventoried');
    }
  };
  walk('');
  return { entries: rows.length, sha256: createHash('sha256').update(rows.join('\n')).digest('hex'), content: createHash('sha256').update(content.join('\n')).digest('hex') };
}
/** Kept for callers of slice 1: the inventory's metadata digest. */
export const treeDigest = (root: string): { entries: number; sha256: string } => { const found = treeInventory(root); return { entries: found.entries, sha256: found.sha256 }; };

/**
 * The snapshot: kitchen copies the store itself, byte for byte, into a fresh private directory. Every source file is
 * opened with O_NOFOLLOW and checked on its descriptor (a regular file of this account, on the store's device); every
 * directory is listed and looked at again (the same inode); nothing but directories and regular files is ever made in
 * the copy, so the copy holds no link whatever the store did meanwhile. A changed or unexpected entry throws.
 */
export function snapshot(live: string, copy: string, uid: number): void {
  const root = fs.lstatSync(live);
  const walk = (from: string, to: string): void => {
    const before = fs.lstatSync(from);
    if (!privateMode(before.mode)) throw new KitchenError('E_DATA_DIR', 'not a private mode');
    if (before.isDirectory()) {
      if (before.uid !== uid || before.dev !== root.dev) throw new KitchenError('E_DATA_DIR', 'unexpected directory');
      fs.mkdirSync(to, { mode: 0o700 });
      const leaves = fs.readdirSync(from).sort().filter(leaf => from !== live || leaf !== BROWSER_PROFILE);
      const again = fs.lstatSync(from);
      if (!again.isDirectory() || again.ino !== before.ino || again.dev !== before.dev) throw new KitchenError('E_DATA_DIR', 'a directory changed while it was copied');
      for (const leaf of leaves) walk(path.join(from, leaf), path.join(to, leaf));
      fs.chmodSync(to, before.mode & 0o755);
    } else if (before.isFile()) {
      const source = fs.openSync(from, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      try {
        const open = fs.fstatSync(source);
        if (!open.isFile() || open.ino !== before.ino || open.dev !== root.dev || open.uid !== uid || open.nlink !== 1 || open.mode !== before.mode)
          throw new KitchenError('E_DATA_DIR', 'a file changed while it was copied');
        const dest = fs.openSync(to, 'wx', 0o600);
        try {
          const chunk = Buffer.alloc(1 << 16);
          for (let n; (n = fs.readSync(source, chunk, 0, chunk.length, null));)
            for (let offset = 0; offset < n;) offset += fs.writeSync(dest, chunk, offset, n - offset);
          fs.fchmodSync(dest, open.mode & 0o755);
        } finally { fs.closeSync(dest); }
      } finally { fs.closeSync(source); }
    } else throw new KitchenError('E_DATA_DIR', 'a link or a special file');
  };
  walk(live, copy);
}

/** The finished copy, before anything opens it: only directories and regular files of this account, single links, inside the scratch. */
export function copyIsPrivate(copy: string, scratch: string, uid: number): boolean {
  const parent = fs.lstatSync(scratch);
  if (!parent.isDirectory() || parent.uid !== uid || (parent.mode & 0o7777) !== 0o700 ||
    fs.realpathSync(copy) !== copy || path.dirname(copy) !== scratch || !fs.lstatSync(copy).isDirectory()) return false;
  const walk = (entry: string): boolean => {
    const info = fs.lstatSync(entry);
    if (info.uid !== uid || info.dev !== parent.dev || !privateMode(info.mode)) return false;
    if (info.isFile()) return info.nlink === 1;
    if (!info.isDirectory()) return false;
    return fs.readdirSync(entry).every(leaf => walk(path.join(entry, leaf)));
  };
  return walk(copy);
}
