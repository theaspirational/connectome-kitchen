/**
 * The Git form of `pins.host` ({git, commit, tree}): Kitchen fetches exactly that commit over HTTPS into a private
 * repository of the agent, checks that it is a commit whose tree is the pinned tree, and hands that repository (never
 * the declared source) to Cook as `cook.host_repo`. Cook then fetches the commit from it as it fetches from a bundle.
 *
 * The repository is `<paths.base>/.kitchen/host-v2/<commit>.git`, beside the cook checkout: a bare repository of this
 * account with that commit and its whole history (never shallow: Cook's host-dependency preflight fetches the commit
 * from it with a full-history `git fetch --tags`, which Git refuses at a shallow root), one branch `kitchen-host` at
 * it, no other ref, no remote, no hooks and no alternates. Nothing in it is a link of another repository's file: every
 * file has one name, and Git fetches over its transport (never a local clone, which would hard-link). It is made in a
 * scratch directory beside it and published by a no-replace rename; what is already there is used only after the
 * same checks, and never repaired or replaced (a shallow one too is refused: remove it to fetch again).
 *
 * The directory is versioned. An earlier Kitchen fetched shallow copies into `<paths.base>/.kitchen/host/`; this Kitchen
 * never reads, uses, moves or removes anything there. It only says, where it has no complete copy, that one is there.
 *
 * Only `fetch` and `prepare` may fetch. `prepare` fetches only where `build.network` is public; with none, it uses only
 * a copy already in the agent's store (made by `connectome fetch` or an earlier prepare) and otherwise refuses. `plan`
 * never fetches or checks and says only what is expected; `verify` checks the copy that is there, without the network.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import type { Declaration, GitHostPin } from './decl.js';
import { isGitHost } from './decl.js';
import { KitchenError } from './errors.js';
import type { Host } from '../io/host.js';
import { realHost } from '../io/host.js';
import { occupied, renameNoReplace, requireAncestors } from './state.js';

/**
 * In-process tests only (test/kitchen/driver.mjs, test/unit/kitchen-host-git.test.js); never set by the CLI, the
 * environment or a declaration. `source` names a local bare repository that stands in for the declared https URL: it
 * is the only way a `file://` source is ever fetched. No declaration can name one.
 */
export interface HostGitSeams { source?(declared: string): string; }

export const HOST_BRANCH = 'refs/heads/kitchen-host';
const FETCH_MS = 600_000;
const LOCAL_MS = 120_000;
const SMALL = 1 << 20;

export const hostRepoDir = (decl: Pick<Declaration, 'paths'>): string => path.join(decl.paths.base, '.kitchen', 'host-v2');
export const hostRepoPath = (decl: Pick<Declaration, 'paths'>, pin: Pick<GitHostPin, 'commit'>): string =>
  path.join(hostRepoDir(decl), pin.commit + '.git');
/** Where an earlier Kitchen put its shallow copy. Never used: only looked at (lstat) to say it is not used. */
export const legacyHostRepoPath = (decl: Pick<Declaration, 'paths'>, pin: Pick<GitHostPin, 'commit'>): string =>
  path.join(decl.paths.base, '.kitchen', 'host', pin.commit + '.git');
function legacyNote(decl: Pick<Declaration, 'paths'>, pin: Pick<GitHostPin, 'commit'>): string {
  const legacy = legacyHostRepoPath(decl, pin);
  try { fs.lstatSync(legacy); } catch { return ''; }
  return ' (' + legacy + ', an earlier connectome-kitchen\'s copy in the old layout, which may be shallow, is not used and is left as it is)';
}

/** What a receipt says of the Git-form Host. `verified` is true only after a check of the repository in this op. */
export interface HostGitView {
  git: string; commit: string; tree: string; path: string;
  verified: boolean; fetched: boolean; detail: string;
  uncertain_temporary_left?: number;
}

/** What `plan` says: the expected ids and nothing it has not done. */
export function plannedHostGit(decl: Declaration): Record<string, unknown> | null {
  const pin = decl.pins.host;
  if (!isGitHost(pin)) return null;
  return { git: pin.git, commit_expected: pin.commit, tree_expected: pin.tree, path: hostRepoPath(decl, pin), checked: false,
    detail: 'plan neither fetches nor checks the Host repository; prepare fetches the commit (build.network public) or uses the copy in the agent\'s store, and checks its tree before cook' };
}

const storeError = (detail: string) => new KitchenError('E_INPUT_STORE', 'pins.host.git: ' + detail);
const digestError = (detail: string) => new KitchenError('E_INPUT_DIGEST', 'pins.host.git: ' + detail);

function gitEnvironment(home: string, protocol: 'https' | 'file') {
  return {
    PATH: '/usr/bin:/bin', HOME: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: protocol, LC_ALL: 'C',
  };
}
const fixed = (protocol: 'https' | 'file') => [
  '-c', 'credential.helper=', '-c', 'core.askPass=', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
  '-c', 'protocol.allow=never', '-c', 'protocol.' + protocol + '.allow=always', '-c', 'http.followRedirects=false',
  '-c', 'transfer.fsckObjects=true', '-c', 'fetch.recurseSubmodules=false', '-c', 'submodule.recurse=false',
  '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', '--no-optional-locks',
];

interface Run { status: number | null; stdout: string; }
function run(gitPath: string, gitDir: string, args: readonly string[], env: Record<string, string>, protocol: 'https' | 'file', timeout = LOCAL_MS): Run {
  const done = spawnSync(gitPath, [...fixed(protocol), '--git-dir=' + gitDir, ...args], {
    cwd: '/', env, timeout, killSignal: 'SIGKILL', maxBuffer: SMALL, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8',
  });
  return { status: done.error ? null : done.status, stdout: done.stdout ?? '' };
}

/** A real directory of this account that others cannot write: the place itself, not a link to one. */
function privateDirectory(info: fs.Stats, uid: number): boolean {
  return info.isDirectory() && !info.isSymbolicLink() && info.uid === uid && (info.mode & 0o022) === 0;
}

/**
 * Every entry of the repository is a real directory or a single-name regular file of this account that others cannot
 * write: no symbolic link (to another repository's objects or anywhere else), no hard link, no alternates.
 */
function safeTree(directory: string, uid: number): string | null {
  const pending = [directory];
  while (pending.length) {
    const here = pending.pop()!;
    for (const entry of fs.readdirSync(here)) {
      const full = path.join(here, entry), info = fs.lstatSync(full);
      if (info.isSymbolicLink()) return 'a symbolic link in the repository: ' + path.relative(directory, full);
      if (info.isDirectory()) {
        if (!privateDirectory(info, uid)) return 'a directory of another account or writable by others: ' + path.relative(directory, full);
        pending.push(full);
      } else if (info.isFile()) {
        if (info.uid !== uid || info.nlink !== 1 || (info.mode & 0o022) !== 0)
          return 'a file of another account, writable by others or linked elsewhere: ' + path.relative(directory, full);
      } else return 'neither a file nor a directory: ' + path.relative(directory, full);
    }
  }
  for (const alternates of ['objects/info/alternates', 'objects/info/http-alternates'])
    if (occupied(path.join(directory, alternates))) return 'the repository borrows objects of another one (' + alternates + ')';
  return null;
}

/**
 * The commit and its tree as the repository has them, every object of that tree, and the whole history (not shallow,
 * every object reachable from the commit). Read-only, no network.
 */
type Why = 'commit' | 'tree' | 'objects' | 'shallow' | 'history' | 'branch';
function objectsOf(gitPath: string, repo: string, pin: GitHostPin, home: string): { ok: true } | { ok: false; why: Why; observed?: string } {
  const env = gitEnvironment(home, 'file');
  const commit = run(gitPath, repo, ['rev-parse', '--verify', '--quiet', pin.commit + '^{commit}'], env, 'file');
  if (commit.status !== 0 || commit.stdout.trim() !== pin.commit) return { ok: false, why: 'commit' };
  const tree = run(gitPath, repo, ['rev-parse', '--verify', '--quiet', pin.commit + '^{tree}'], env, 'file');
  if (tree.status !== 0) return { ok: false, why: 'commit' };
  if (tree.stdout.trim() !== pin.tree) return { ok: false, why: 'tree', observed: tree.stdout.trim() };
  // The whole tree is there: cook gets every object it checks out, from this repository alone.
  const listed = spawnSync(gitPath, [...fixed('file'), '--git-dir=' + repo, 'rev-list', '--objects', '--no-walk', pin.commit],
    { cwd: '/', env, timeout: LOCAL_MS, killSignal: 'SIGKILL', stdio: ['ignore', 'ignore', 'ignore'] });
  if (listed.error || listed.status !== 0) return { ok: false, why: 'objects' };
  // The whole history too: Cook fetches the commit from here without a depth, which Git refuses at a shallow root.
  const shallow = run(gitPath, repo, ['rev-parse', '--is-shallow-repository'], env, 'file');
  if (shallow.status !== 0 || shallow.stdout.trim() !== 'false' || occupied(path.join(repo, 'shallow'))) return { ok: false, why: 'shallow' };
  const history = spawnSync(gitPath, [...fixed('file'), '--git-dir=' + repo, 'rev-list', '--objects', pin.commit],
    { cwd: '/', env, timeout: LOCAL_MS, killSignal: 'SIGKILL', stdio: ['ignore', 'ignore', 'ignore'] });
  if (history.error || history.status !== 0) return { ok: false, why: 'history' };
  const branch = run(gitPath, repo, ['rev-parse', '--verify', '--quiet', HOST_BRANCH], env, 'file');
  if (branch.status !== 0 || branch.stdout.trim() !== pin.commit) return { ok: false, why: 'branch' };
  return { ok: true };
}

const MISMATCH: Record<Why, string> = {
  commit: 'the repository does not hold pins.host.commit as a commit',
  tree: 'the tree of pins.host.commit is not pins.host.tree',
  objects: 'the repository lacks objects of the tree of pins.host.commit',
  shallow: 'the repository is shallow: Cook needs the whole history of pins.host.commit',
  history: 'the repository lacks objects of the history of pins.host.commit',
  branch: 'the repository\'s ' + HOST_BRANCH + ' is not pins.host.commit',
};

export type HostGitCheck =
  | { state: 'ok'; path: string; detail: string }
  | { state: 'missing'; path: string; detail: string }
  | { state: 'unsafe' | 'mismatch'; path: string; detail: string; code: 'E_INPUT_STORE' | 'E_INPUT_DIGEST' };

/**
 * Check the private repository as it is now. Writes nothing and uses no network. The parents must be real directories
 * of this account or root, not writable by others; the repository and its parent this account's, with nothing linked.
 */
export function checkHostRepository(decl: Declaration, uid: number, host: Host = realHost): HostGitCheck {
  const pin = decl.pins.host;
  if (!isGitHost(pin)) throw new Error('pins.host is not the Git form');
  const repo = hostRepoPath(decl, pin), parent = path.dirname(repo);
  try { requireAncestors(repo, uid, host); }
  catch { return { state: 'unsafe', path: repo, code: 'E_INPUT_STORE', detail: 'the parents of the private Host repository are not real directories of this account or root that others cannot write' }; }
  for (const dir of [path.dirname(parent), parent]) {
    let info: fs.Stats;
    try { info = fs.lstatSync(dir); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { state: 'missing', path: repo, detail: 'no fetched copy of pins.host.commit in the agent\'s store' };
      throw error;
    }
    if (!privateDirectory(info, uid)) return { state: 'unsafe', path: repo, code: 'E_INPUT_STORE', detail: dir + ' is not a real directory of this account that others cannot write' };
  }
  let info: fs.Stats;
  try { info = fs.lstatSync(repo); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { state: 'missing', path: repo, detail: 'no fetched copy of pins.host.commit in the agent\'s store' };
    throw error;
  }
  if (!privateDirectory(info, uid))
    return { state: 'unsafe', path: repo, code: 'E_INPUT_STORE', detail: 'the private Host repository is not a real directory of this account that others cannot write (a link is never followed)' };
  const unsafe = safeTree(repo, uid);
  if (unsafe) return { state: 'unsafe', path: repo, code: 'E_INPUT_STORE', detail: unsafe };
  // Read-only Git with no home, configuration or hooks of its own: nothing is written here.
  const objects = objectsOf(decl.tools.git, repo, pin, '/nonexistent');
  if (!objects.ok) return { state: 'mismatch', path: repo, code: 'E_INPUT_DIGEST',
    detail: MISMATCH[objects.why] + (objects.observed ? ' (the repository has ' + objects.observed + ')' : '') };
  return { state: 'ok', path: repo, detail: 'the private Host repository holds pins.host.commit ' + pin.commit + ' with tree ' + pin.tree + ' (checked now)' };
}

/**
 * Fetch `pin.commit` from `url` into a new bare repository under `scratch` and check it. Returns the repository that
 * holds only that commit and its history. A source that refuses a want by id (protocol v0) is fetched by its branches
 * and tags into a staging repository, and the commit (with its history) alone is then fetched from it, locally, into a
 * clean one.
 */
function fetchInto(gitPath: string, scratch: string, url: string, protocol: 'https' | 'file', pin: GitHostPin): string {
  const home = path.join(scratch, 'home'), empty = path.join(scratch, 'template');
  for (const dir of [home, empty]) fs.mkdirSync(dir, { mode: 0o700 });
  const init = (repo: string) => {
    const done = spawnSync(gitPath, [...fixed('file'), 'init', '--quiet', '--bare', '--template=' + empty, '--object-format=sha1', repo],
      { cwd: '/', env: gitEnvironment(home, 'file'), timeout: LOCAL_MS, killSignal: 'SIGKILL', stdio: 'ignore' });
    if (done.error || done.status !== 0) throw storeError('could not initialize the private Host repository');
  };
  const final = path.join(scratch, 'host.git');
  init(final);
  const env = gitEnvironment(home, protocol);
  // The commit and its whole history, nothing else: no tags, no other branch, no FETCH_HEAD.
  const fetched = run(gitPath, final, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--', url, pin.commit], env, protocol, FETCH_MS);
  if (fetched.status !== 0) {
    const stage = path.join(scratch, 'stage.git');
    init(stage);
    const all = run(gitPath, stage, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--', url, '+refs/heads/*:refs/heads/*', '+refs/tags/*:refs/tags/*'], env, protocol, FETCH_MS);
    if (all.status !== 0 || run(gitPath, stage, ['cat-file', '-e', pin.commit + '^{commit}'], gitEnvironment(home, 'file'), 'file').status !== 0)
      throw new KitchenError('E_FETCH', 'pins.host.git: the source did not supply pins.host.commit ' + pin.commit + ' (no such commit, or the source is unreachable or refused)');
    if (run(gitPath, stage, ['update-ref', '--no-deref', HOST_BRANCH, pin.commit], gitEnvironment(home, 'file'), 'file').status !== 0)
      throw storeError('could not name the fetched commit');
    const local = run(gitPath, final, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--', pathToFileURL(stage).href, pin.commit],
      gitEnvironment(home, 'file'), 'file');
    if (local.status !== 0) throw storeError('could not take the fetched commit into the private Host repository');
    fs.rmSync(stage, { recursive: true, force: true });
  }
  const objects = objectsOf(gitPath, final, pin, home);
  if (!objects.ok && (objects.why === 'shallow' || objects.why === 'history'))
    throw new KitchenError('E_FETCH', 'pins.host.git: the source did not supply the whole history of pins.host.commit ' + pin.commit + ' (a shallow or incomplete source); Cook needs it');
  if (!objects.ok && objects.why !== 'branch')
    throw digestError(MISMATCH[objects.why] + (objects.observed ? ' (the source has ' + objects.observed + ')' : ''));
  if (run(gitPath, final, ['update-ref', '--no-deref', HOST_BRANCH, pin.commit], gitEnvironment(home, 'file'), 'file').status !== 0)
    throw storeError('could not name the fetched commit');
  // The repository is bare and has no remote: nothing in it names where it came from or points cook elsewhere.
  fs.writeFileSync(path.join(final, 'HEAD'), 'ref: ' + HOST_BRANCH + '\n');
  privateModes(final);
  return final;
}

/** Whatever the umask was, nothing of the repository is group- or other-accessible once published. */
function privateModes(directory: string): void {
  const pending = [directory];
  while (pending.length) {
    const here = pending.pop()!;
    fs.chmodSync(here, fs.lstatSync(here).mode & 0o700);
    for (const entry of fs.readdirSync(here, { withFileTypes: true })) {
      const full = path.join(here, entry.name);
      if (entry.isDirectory()) pending.push(full);
      else if (entry.isFile()) fs.chmodSync(full, fs.lstatSync(full).mode & 0o700);
    }
  }
}

/**
 * The private Host repository for `cook.host_repo`, fetched if `network` allows and it is not there yet, and checked.
 * Throws KitchenError: E_OFFLINE (no copy and no network), E_FETCH (the source did not supply the commit or
 * its whole history), E_INPUT_DIGEST (not a commit, or not the pinned tree), E_INPUT_STORE (an unsafe or linked
 * repository or parent).
 */
export function ensureHostRepository(decl: Declaration, uid: number, options: {
  network: boolean; why?: string; seams?: HostGitSeams; host?: Host; note?: (change: string) => void;
}): HostGitView {
  const pin = decl.pins.host;
  if (!isGitHost(pin)) throw new Error('pins.host is not the Git form');
  const host = options.host ?? realHost;
  const view = (fetched: boolean, check: HostGitCheck, extra: Partial<HostGitView> = {}): HostGitView =>
    ({ git: pin.git, commit: pin.commit, tree: pin.tree, path: check.path, verified: true, fetched, detail: check.detail, ...extra });
  const before = checkHostRepository(decl, uid, host);
  if (before.state === 'ok') return view(false, before);
  // Anything at the path that fails a check is refused, never repaired, replaced or removed.
  if (before.state !== 'missing') throw new KitchenError(before.code, 'pins.host.git: ' + before.detail + '; it is not repaired: remove ' + before.path + ' to fetch again');
  if (!options.network) throw new KitchenError('E_OFFLINE', 'pins.host.git: ' + (options.why ?? 'build.network is none') +
    ', and the agent\'s store has no fetched copy of pins.host.commit ' + pin.commit + ' at ' + before.path + legacyNote(decl, pin) +
    ': run connectome fetch (it fetches the commit and its whole history over https), or declare build.network: public');
  const declared = pin.git;
  const source = options.seams?.source?.(declared);
  const url = source ?? declared, protocol = source !== undefined ? 'file' : 'https';
  if (protocol === 'https' ? !url.startsWith('https://') : !url.startsWith('file:///')) throw new KitchenError('E_DECL', 'pins.host.git: must be an https URL');

  const repo = hostRepoPath(decl, pin), parent = path.dirname(repo);
  requireAncestors(repo, uid, host);
  // paths.base itself may not be there yet before the first prepare: made 0700, as prepare makes the cook checkout's
  // parents. A fetch that fails removes again the (empty) directories it made: a refusal leaves nothing behind.
  const made: string[] = [];
  let published = false, uncertain = 0;
  try {
    for (const dir of [decl.paths.base, path.dirname(parent), parent]) {
      if (!occupied(dir)) {
        // Every level from the first one mkdir made down to `dir` is new; `made` is outermost first.
        const first = fs.mkdirSync(dir, { recursive: true, mode: 0o700 }) ?? dir, levels: string[] = [];
        for (let level = dir; ; level = path.dirname(level)) { levels.unshift(level); if (level === first || level === path.dirname(level)) break; }
        for (const level of levels) { fs.chmodSync(level, 0o700); made.push(level); }
      }
      const info = fs.lstatSync(dir);
      if (dir === decl.paths.base ? !info.isDirectory() || info.isSymbolicLink() || info.uid !== uid : !privateDirectory(info, uid))
        throw storeError(dir + ' is not a real directory of this account that others cannot write');
    }
    const prefix = '.' + pin.commit.slice(0, 12) + '.kitchen-new-';
    uncertain = fs.readdirSync(parent).filter(leaf => leaf.startsWith(prefix)).length;
    const scratch = fs.mkdtempSync(path.join(parent, prefix));
    try {
      fs.chmodSync(scratch, 0o700);
      const fetchedRepo = fetchInto(decl.tools.git, scratch, url, protocol, pin);
      // Never over anything: what arrived at the path meanwhile (a concurrent fetch) stays, and is checked below. The
      // scratch holds only this fetch's own repository, so removing it can take nothing else with it.
      published = renameNoReplace(decl.tools.bun, fetchedRepo, repo) === 'renamed';
    } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
  } catch (error) {
    for (const dir of [...made].reverse()) { try { fs.rmdirSync(dir); } catch { break; } }
    throw error;
  }
  for (const dir of made) options.note?.('directory ' + dir);
  if (published) options.note?.('host repository ' + repo);
  // What is at the path now (this fetch, or a concurrent one that won the rename) is used only after the same check.
  const after = checkHostRepository(decl, uid, host);
  if (after.state !== 'ok') throw new KitchenError(after.state === 'missing' ? 'E_INPUT_STORE' : after.code,
    'pins.host.git: ' + after.detail + '; it is not repaired');
  return view(true, after, uncertain ? { uncertain_temporary_left: uncertain } : {});
}

/** The `verify` row for the Git-form Host, under the name the bundle form's row has. */
export function hostRepositoryCheck(decl: Declaration, uid: number, host: Host = realHost): { name: string; ok: boolean; detail: string } {
  let check: HostGitCheck;
  try { check = checkHostRepository(decl, uid, host); }
  catch { check = { state: 'unsafe', path: hostRepoPath(decl, decl.pins.host as GitHostPin), code: 'E_INPUT_STORE', detail: 'the private Host repository cannot be checked' }; }
  return { name: 'input.pins.host', ok: check.state === 'ok', detail: check.state === 'missing'
    ? check.detail + legacyNote(decl, decl.pins.host as GitHostPin) + ': run connectome fetch, or prepare with build.network public' : check.detail };
}
