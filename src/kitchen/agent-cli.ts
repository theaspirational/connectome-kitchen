import { CLI_PATH_PATTERN, exactCliVersion } from '../agent-cli-record.js';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { realHost } from '../io/host.js';
import { ADMIN_BIN, MAC } from '../io/platform.js';
import { nativeDigest } from './cli-archive.js';
import { CLI_EXECUTABLE_LIMIT, CODEX_MEMBER, CODEX_PLATFORM } from './cli-pins.js';
import { CLI_NAMES, chosenBinding, usesLegacyStorage, localCodex, offersCodexLogin, type CliName, type CliPin, type Declaration } from './decl.js';
import { KitchenError } from './errors.js';
import { CODEX_INSTALL } from './system-tools.js';
import { accountPath } from './account-path.js';
import { digestFd, readBoundedFd } from './inputs.js';
import { sha256 } from './recipe.js';
import { occupied, renameNoReplace, requireAncestors, type Check } from './state.js';

const SYSTEM_PATH = (MAC ? ADMIN_BIN + ':' : '') + '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
export const CODEX_STATE = 'codex-home';
export const codexHome = (decl: Pick<Declaration, 'paths'> & { agent?: Declaration['agent'] | { binding?: string } }) => {
  const agent = decl.agent ?? {};
  return path.join(decl.paths.state, usesLegacyStorage(agent) ? CODEX_STATE : CODEX_STATE + '-' + chosenBinding(agent));
};
export const authFile = (decl: Pick<Declaration, 'paths'> & { agent?: Declaration['agent'] | { binding?: string } }) => path.join(codexHome(decl), 'auth.json');
export interface CliFact extends CliPin {
  path: string;
  source: 'system' | 'pinned';
  reproducible: boolean;
}
export type CliFacts = Partial<Record<CliName, CliFact>>;
type SystemSkip = 'not-found' | 'size' | 'permissions' | 'ancestors' | 'unparseable-version' | 'below-minimum' | 'changed' | 'unusable';
export type CliSystemSkips = Partial<Record<CliName, SystemSkip>>;
class CandidateError extends Error {
  constructor(readonly reason: SystemSkip) { super(reason); }
}
const safePath = (file: string) => CLI_PATH_PATTERN.test(file) && path.resolve(file) === file;
const digest = (file: string, uid: number, pinned: boolean): string => {
  if (!safePath(file)) throw new CandidateError('ancestors');
  try { requireAncestors(file, uid, realHost); } catch { throw new CandidateError('ancestors'); }
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || (st.mode & 0o111) === 0 ||
        (pinned ? st.uid !== uid || st.nlink !== 1 || (st.mode & 0o7777) !== 0o500
          : (st.uid !== 0 && st.uid !== uid) || (st.mode & 0o7022) !== 0)) throw new CandidateError('permissions');
    if (st.size > CLI_EXECUTABLE_LIMIT) throw new CandidateError('size');
    return digestFd(fd, CLI_EXECUTABLE_LIMIT);
  } finally { fs.closeSync(fd); }
};

export function codexEnv(decl: Declaration): NodeJS.ProcessEnv {
  return { PATH: SYSTEM_PATH, HOME: decl.home, USER: decl.user, LOGNAME: decl.user, LC_ALL: 'C', CODEX_HOME: codexHome(decl) };
}

function versionOf(decl: Declaration, file: string): string | undefined {
  const out = spawnSync(file, ['--version'], { env: { ...codexEnv(decl), CODEX_HOME: '/dev/null', RUST_LOG: 'off' }, cwd: decl.home, encoding: 'utf8',
    timeout: 5_000, killSignal: 'SIGKILL', maxBuffer: 4096, stdio: ['ignore', 'pipe', 'ignore'] });
  if ((out.error as NodeJS.ErrnoException | undefined)?.code === 'EACCES') throw new CandidateError('permissions');
  if (out.status !== 0) return undefined;
  const got = /^codex(?:-cli)? ([0-9.]+)$/u
    .exec(out.stdout.trim())?.[1];
  return got && exactCliVersion.test(got) ? got : undefined;
}

const meets = (version: string, minimum: string | undefined) => {
  const got = version.split('.').map(Number), want = (minimum ?? '0.0.0').split('.').map(Number);
  const first = got.findIndex((n, i) => n !== want[i]);
  return first < 0 || got[first]! > want[first]!;
};

export function systemCli(name: CliName, decl: Declaration, uid: number, minimum?: string,
  skipped?: (reason: SystemSkip, old?: { path: string; version: string }) => void): CliFact | undefined {
  const tool = decl.tools[name];
  // tools.<name> overrides the search; otherwise the account's PATH (absolute entries), then the fixed system path.
  const dirs = [...accountPath().split(':').filter(dir => path.isAbsolute(dir)), ...SYSTEM_PATH.split(':')];
  const candidates = tool ? [tool] : [...new Set(dirs.map(dir => path.join(dir, name)))];
  let first: SystemSkip | undefined, old: { path: string; version: string } | undefined;
  for (const file of candidates) {
    try {
      let real = fs.realpathSync(file);
      // The supported npm launcher has a known layout. Run and fingerprint its native
      // payload rather than trusting an unchanged JS wrapper to identify the binary.
      if (real.endsWith('/@openai/codex/bin/codex.js')) {
        // npm nests the platform package under the wrapper's node_modules; Bun's global install hoists it beside it.
        const member = CODEX_MEMBER.slice('package/'.length), wrapper = path.dirname(real);
        const nested = path.resolve(wrapper, '../node_modules/@openai/codex-' + CODEX_PLATFORM, member);
        real = fs.realpathSync(fs.existsSync(nested) ? nested : path.resolve(wrapper, '../../codex-' + CODEX_PLATFORM, member));
      } else if (/\.(?:js|mjs|cjs)$/u.test(real)) throw new CandidateError('unparseable-version');
      const sha256 = digest(real, uid, false);
      const version = versionOf(decl, real);
      if (!version) throw new CandidateError('unparseable-version');
      if (!meets(version, minimum)) { if (!first) old = { path: file, version }; throw new CandidateError('below-minimum'); }
      if (digest(real, uid, false) !== sha256) throw new CandidateError('changed');
      if (first) skipped?.(first);
      return { path: real, version, sha256, source: 'system', reproducible: false };
    } catch (error) {
      // Report the first actionable skip in search order, not an absent PATH entry.
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') first ??= error instanceof CandidateError ? error.reason
        : code === 'EACCES' || code === 'EPERM' ? 'permissions' : 'unusable';
    }
  }
  skipped?.(first ?? 'not-found', old);
  return undefined;
}

const SKIP_WORDS: Record<SystemSkip, string> = {
  'not-found': 'none was found on PATH or in ' + SYSTEM_PATH, size: 'the executable is too large',
  permissions: 'the executable must belong to this account or root and not be group- or world-writable',
  ancestors: 'its directories must belong to this account or root and not be group- or world-writable',
  'unparseable-version': 'it does not report a version connectome-kitchen can read', 'below-minimum': 'it is older than that',
  changed: 'it changed while connectome-kitchen read it', unusable: 'it could not be run',
};
/** Names the tool, its minimum, why the system copy was refused, and where to get it. */
export function systemCliRefusal(name: CliName, minimum: string | undefined, declared: string | undefined, reason: SystemSkip | undefined, old?: { path: string; version: string }): string {
  return 'the Codex CLI' + (minimum ? ' ' + minimum + ' or newer' : '') + ' is required for the local Codex subscription route (' + name + '): '
    + (old ? old.path + ' is ' + old.version : SKIP_WORDS[reason ?? 'not-found']) + (declared ? ' (tools.' + name + ': ' + declared + ')' : '')
    + '. Install it from ' + CODEX_INSTALL + ' so that `' + name + '` is on PATH, or set tools.' + name + ' in the declaration to its absolute path';
}

const pinnedPath = (keep: string, name: CliName, pin: CliPin) => path.join(keep, 'cli', pin.sha256, name);

/** A read-only selection. Pinned bytes are inspected, never executed by plan. */
export async function resolveAgentClis(decl: Declaration, uid: number, keep: string, skips: CliSystemSkips): Promise<CliFacts> {
  if (!localCodex(decl)) return {};
  if (!decl.agent_clis?.codex)
    throw new KitchenError('E_DECL', 'local openai-codex needs an explicit agent_clis.codex policy; connectome-kitchen does not use the personal Codex login');
  const facts: CliFacts = {};
  for (const name of CLI_NAMES) {
    const policy = decl.agent_clis?.[name];
    if (!policy) continue;
    if (policy.source !== 'pinned') {
      let old: { path: string; version: string } | undefined;
      const system = systemCli(name, decl, uid, policy.min_version, (reason, at) => { skips[name] = reason; old = at; });
      if (system && policy.source === 'system') delete skips[name];
      if (system) { facts[name] = system; continue; }
      if (policy.source === 'system') throw new KitchenError('E_HOST_PREREQ', systemCliRefusal(name, policy.min_version, decl.tools[name], skips[name], old));
    }
    const pin = policy.pin;
    if (!pin || 'track' in pin) throw new KitchenError('E_DECL', name + ': CLI pin has not been frozen');
    facts[name] = { path: pinnedPath(keep, name, pin), version: pin.version,
      sha256: await nativeDigest(decl, name, pin, uid), source: 'pinned', reproducible: true };
  }
  return facts;
}

const privateDir = (directory: string, uid: number) => {
  const info = fs.lstatSync(directory);
  return info.isDirectory() && info.uid === uid && (info.mode & 0o7777) === 0o700;
};

export function checkCodexHome(decl: Declaration, uid: number, create = false): void {
  if (!offersCodexLogin(decl)) return;
  const dir = codexHome(decl);
  try {
    requireAncestors(path.join(dir, '.path-check'), uid, realHost);
    const identity = Buffer.from(sha256(decl.paths.root) + '\n');
    const marker = '.kitchen-owner';
    if (create && !occupied(dir)) {
      const parent = path.dirname(dir);
      fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
      const scratch = fs.mkdtempSync(path.join(parent, '.codex-home-'));
      try {
        fs.writeFileSync(path.join(scratch, marker), identity, { flag: 'wx', mode: 0o400, flush: true });
        renameNoReplace(decl.tools.bun, scratch, dir);
      } finally { fs.rmSync(scratch, { force: true, recursive: true }); }
    }
    if (!privateDir(dir, uid)) throw new Error();
    const fd = fs.openSync(path.join(dir, marker), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const info = fs.fstatSync(fd);
      if (!info.isFile() || info.uid !== uid || info.nlink !== 1 || (info.mode & 0o7777) !== 0o400 ||
          !readBoundedFd(fd, identity.length).equals(identity)) throw new Error();
    } finally { fs.closeSync(fd); }
    const file = authFile(decl);
    if (occupied(file)) {
      const info = fs.lstatSync(file);
      if (!info.isFile() || info.uid !== uid || info.nlink !== 1 || (info.mode & 0o7777) !== 0o600) throw new Error();
    }
  } catch { throw new KitchenError('E_SECRETS', 'CODEX_HOME must be a private real 0700 directory of this deployment; auth.json, if present, must be an owned, unlinked 0600 file'); }
}

export function cliChecks(decl: Declaration, facts: CliFacts, uid: number): Check[] {
  const checks: Check[] = [];
  for (const name of CLI_NAMES) {
    const fact = facts[name];
    if (!fact) continue;
    let ok = false;
    try { ok = digest(fact.path, uid, fact.source === 'pinned') === fact.sha256; } catch { /* drift */ }
    checks.push({ name: 'agent_cli.' + name, ok, detail: fact.source === 'system'
      ? (ok ? 'system CLI matches the build; it is outside connectome-kitchen control and rollback cannot restore it'
        : 'system CLI changed or disappeared since the build; connectome-kitchen cannot restore it')
      : (ok ? 'the pinned CLI matches the build' : 'the pinned CLI does not match the build') });
  }
  if (localCodex(decl)) {
    if (!facts.codex) return [...checks, { name: 'agent_cli.codex', ok: false, detail: 'no recorded Codex CLI; use an explicit codex CLI policy' }];
    let ok = false;
    try { checkCodexHome(decl, uid); ok = true; } catch { /* no usable home */ }
    checks.push({ name: 'agent_cli.codex_home', ok, detail: ok ? 'private per-agent CODEX_HOME' : 'CODEX_HOME or auth.json is not private and owned' });
  }
  return checks;
}

export async function provisionAgentClis(decl: Declaration, facts: CliFacts, keep: string, uid: number, note: (change: string) => void): Promise<void> {
  if (offersCodexLogin(decl)) {
    const absent = !occupied(codexHome(decl));
    checkCodexHome(decl, uid, true);
    if (absent) note('private per-agent CODEX_HOME created');
  }
  for (const name of CLI_NAMES) {
    const fact = facts[name];
    if (!fact) continue;
    if (fact.source === 'pinned' && !occupied(fact.path)) {
      const pin = decl.agent_clis?.[name]?.pin;
      if (!pin || 'track' in pin || fact.path !== pinnedPath(keep, name, pin)) throw new KitchenError('E_DECL', 'invalid retained CLI pin');
      for (const dir of [path.join(keep, 'cli'), path.dirname(fact.path)]) {
        requireAncestors(dir, uid, realHost);
        if (!occupied(dir)) fs.mkdirSync(dir, { mode: 0o700 });
        if (!privateDir(dir, uid)) throw new KitchenError('E_STATE_EXISTS', 'CLI cache directory is not private');
      }
      const scratch = fs.mkdtempSync(path.join(path.dirname(fact.path), '.cli-'));
      try {
        const temporary = path.join(scratch, name);
        const fd = fs.openSync(temporary, 'wx', 0o600);
        try {
          if (await nativeDigest(decl, name, pin, uid, fd) !== fact.sha256)
            throw new KitchenError('E_INPUT_DIGEST', name + ': pinned CLI bytes changed');
          fs.fchmodSync(fd, 0o500);
          fs.fsyncSync(fd);
        } finally { fs.closeSync(fd); }
        if (renameNoReplace(decl.tools.bun, temporary, fact.path) === 'renamed') note('pinned CLI ' + name + ' ' + fact.version);
      } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
    }
    const pinned = fact.source === 'pinned';
    let matches = false;
    try {
      matches = digest(fact.path, uid, pinned) === fact.sha256 &&
        (!pinned || (versionOf(decl, fact.path) === fact.version && digest(fact.path, uid, pinned) === fact.sha256));
    } catch { /* no usable executable */ }
    if (!matches)
      throw new KitchenError('E_INPUT_DIGEST', name + ': CLI does not match the selected version and digest');
  }
}
