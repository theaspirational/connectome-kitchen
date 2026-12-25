/**
 * The machine's own Bun and Node, for templates whose `pins.bun` and `pins.node` take the system form `{min_version}`
 * (src/kitchen/decl.ts). Kitchen ships neither. Kitchen runs on Bun (the launcher written by kitchen-bootstrap.sh names
 * it); the Host's Bun is `tools.bun`, by default the first `bun` on PATH (src/kitchen/atomic.ts). The Git form runs
 * Kitchen on Node (pins.node), whose archive reader is verified on Node only.
 * Each check refuses with the tool, the version found and where to get it, before anything is written.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isSystemEngine, NODE_VERSION, type Declaration, type PythonPin } from './decl.js';
import { accountPath } from './account-path.js';
import { probePython, pythonNames, pythonProblem, PYTHON_INSTALL, rootControlled } from './python-venv.js';
import { KitchenError } from './errors.js';
import { ADMIN_BIN, MAC, SYSTEM_DIRS } from '../io/platform.js';
import { STEPWISE_RUNTIMES } from '../pylike/tarfile.js';

export const NODE_INSTALL = 'https://nodejs.org/en/download';
export const BUN_INSTALL = 'https://bun.com';
/** The Bun Kitchen runs on and its own file publication (bun:ffi renameat2) is qualified on. */
export const KITCHEN_BUN = '1.4.4';
export const CODEX_INSTALL = 'https://www.npmjs.com/package/@openai/codex (bun add -g @openai/codex, or npm install -g @openai/codex)';

const VERSION = /^v?([0-9]+)\.([0-9]+)\.([0-9]+)/u;
/** x.y.z of a version string such as "1.4.4", "v24.14.0" or "1.4.5-canary.1+abc"; undefined if there is none. */
export function versionCore(text: string): string | undefined {
  const match = VERSION.exec(text.trim());
  return match ? match.slice(1, 4).map(Number).join('.') : undefined;
}
/** Whether x.y.z `version` is at least x.y.z `minimum`, numerically. */
export function versionAtLeast(version: string, minimum: string): boolean {
  const got = version.split('.').map(Number), want = minimum.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (got[i] !== want[i]) return got[i]! > want[i]!;
  return true;
}

function sha256File(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

export interface ToolCheck { ok: boolean; detail: string }

/** Whether this process is Bun (Kitchen's runtime; a Node runs it only for templates that declare pins.node). */
export const onBun = (): boolean => process.versions['bun'] !== undefined;

/** `node`'s own version of an executable (refusing Bun or Deno posing as Node), without the caller's environment. */
export function nodeVersion(file: string): string | undefined {
  const out = spawnSync(file, ['-e', 'if (process.versions.bun || process.versions.deno) process.exit(1); console.log(process.versions.node)'], {
    cwd: '/', env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent', LC_ALL: 'C' }, encoding: 'utf8', timeout: 10_000,
    killSignal: 'SIGKILL', maxBuffer: 4096, stdio: ['ignore', 'pipe', 'ignore'] });
  return out.status === 0 ? versionCore(out.stdout) : undefined;
}

/** The Bun Kitchen needs to run on: KITCHEN_BUN, or the template's system pins.bun where that is newer. */
export function kitchenBunMinimum(decl: Pick<Declaration, 'pins'>): string {
  const pin = decl.pins.bun;
  return isSystemEngine(pin) && !versionAtLeast(KITCHEN_BUN, pin.min_version) ? pin.min_version : KITCHEN_BUN;
}

/** The Node running Kitchen against `pins.node` (a template that still names the Node to run Kitchen on). */
function legacyNodeCheck(decl: Pick<Declaration, 'pins'>): ToolCheck {
  const pin = decl.pins.node, version = process.versions.node;
  if (!pin) return { ok: false, detail: 'connectome-kitchen runs on Bun ' + kitchenBunMinimum(decl) + ' or newer; this is Node ' + version + ' at ' +
    process.execPath + '. Install Bun from ' + BUN_INSTALL + ' and run kitchen-bootstrap.sh again so the kitchen launcher uses it' };
  if (!isSystemEngine(pin)) {
    let same = false;
    try { same = process.version === 'v' + pin.version && sha256File(process.execPath) === pin.sha256; } catch { /* unreadable */ }
    return { ok: same, detail: process.version + (same ? ', the pinned executable' : ', not the pinned executable (pins.node.sha256)') };
  }
  const where = 'Node ' + version + ' at ' + process.execPath;
  if (!versionAtLeast(versionCore(version) ?? '0.0.0', pin.min_version))
    return { ok: false, detail: 'Node ' + pin.min_version + ' or newer is required to run connectome-kitchen on Node; this is ' + where +
      '. Run kitchen-bootstrap.sh again so the kitchen launcher uses Bun' };
  // Cook's archive reader drives zlib through a call verified on these Node versions only (src/pylike/tarfile.ts).
  if ((decl.pins as { cook?: unknown }).cook && !STEPWISE_RUNTIMES.includes(version))
    return { ok: false, detail: 'the Git form builds with Cook, whose archive reader is verified on Node ' +
      STEPWISE_RUNTIMES.join(' and ') + ' only; this is ' + where + '. Install one of them from ' + NODE_INSTALL +
      ', or use the offline release archive' };
  return { ok: true, detail: where + ', at least ' + pin.min_version };
}

/**
 * The runtime running Kitchen. Kitchen runs on Bun, the one the kitchen launcher names (kitchen-bootstrap.sh), at
 * KITCHEN_BUN or newer (and at a system pins.bun's minimum). It runs on Node for a template that declares pins.node: the
 * Git form, whose engine and Cook adapter read package archives with Kitchen's archive reader, verified on Node only
 * (src/pylike/tarfile.ts), and releases from before Kitchen moved to Bun.
 */
export function runtimeCheck(decl: Pick<Declaration, 'pins'>): ToolCheck {
  const version = process.versions['bun'];
  if (version === undefined) return legacyNodeCheck(decl);
  const where = 'Bun ' + version + ' at ' + process.execPath;
  if ((decl.pins as { cook?: unknown }).cook) {
    const node = decl.pins.node && !isSystemEngine(decl.pins.node) ? decl.pins.node.version : NODE_VERSION;
    return { ok: false, detail: 'the Git form builds with Cook, whose package archives connectome-kitchen reads on Node ' + STEPWISE_RUNTIMES.join(' or ') +
      ' only; this is ' + where + '. Install Node ' + node + ' from ' + NODE_INSTALL + ' and run kitchen-bootstrap.sh with KITCHEN_NODE=<its path> so ' +
      'the kitchen launcher runs connectome-kitchen on it, or use the offline release archive' };
  }
  const min = kitchenBunMinimum(decl);
  if (!versionAtLeast(versionCore(version) ?? '0.0.0', min))
    return { ok: false, detail: 'Bun ' + min + ' or newer is required to run connectome-kitchen; this is ' + where + '. Install Bun from ' +
      BUN_INSTALL + ' and run kitchen-bootstrap.sh again so the kitchen launcher uses it' };
  return { ok: true, detail: where + ', at least ' + min };
}
export const runtimeAccepted = (decl: Pick<Declaration, 'pins'>): boolean => runtimeCheck(decl).ok;
/** The check `verify` reports for the runtime: host.node while Kitchen runs on Node, host.runtime on Bun. */
export const runtimeCheckName = (): string => onBun() ? 'host.runtime' : 'host.node';

/** `bun --version` of an executable, without the caller's environment, project config or install hooks. */
export function bunVersion(file: string): string | undefined {
  const out = spawnSync(file, ['--version'], { cwd: '/', env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent', LC_ALL: 'C' },
    encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL', maxBuffer: 4096, stdio: ['ignore', 'pipe', 'ignore'] });
  return out.status === 0 ? versionCore(out.stdout) : undefined;
}

/** The canonical path of `tools.bun`, or the declared path where it does not resolve (the host.bun check says why). */
export function systemBunPath(decl: Pick<Declaration, 'tools'>): string {
  try { return fs.realpathSync(decl.tools.bun); } catch { return decl.tools.bun; }
}

export interface SystemBun { path: string; version: string; sha256: string }

/** The system Bun of `tools.bun`: a regular executable at `pins.bun.min_version` or newer. Undefined with a reason otherwise. */
export function inspectSystemBun(decl: Pick<Declaration, 'pins' | 'tools'>): { bun?: SystemBun; problem?: string } {
  const pin = decl.pins.bun;
  if (!isSystemEngine(pin)) throw new Error('not a system Bun');
  const need = 'Bun ' + pin.min_version + ' or newer is required to run the Host';
  const fix = '. Install Bun from ' + BUN_INSTALL + ' (it must be on PATH, or set tools.bun in the declaration to its absolute path)';
  let real: string;
  try {
    real = fs.realpathSync(decl.tools.bun);
    const info = fs.statSync(real);
    if (!info.isFile() || (info.mode & 0o111) === 0) throw new Error();
  } catch { return { problem: need + '; there is no executable Bun at ' + decl.tools.bun + fix }; }
  const version = bunVersion(real);
  if (!version) return { problem: need + '; ' + real + ' does not report a Bun version' + fix };
  if (!versionAtLeast(version, pin.min_version)) return { problem: need + '; ' + real + ' is Bun ' + version + fix };
  return { bun: { path: real, version, sha256: sha256File(real) } };
}

export function bunCheck(decl: Pick<Declaration, 'pins' | 'tools'>): ToolCheck | null {
  if (!isSystemEngine(decl.pins.bun)) return null;
  const { bun, problem } = inspectSystemBun(decl);
  return bun ? { ok: true, detail: 'Bun ' + bun.version + ' at ' + bun.path + ', at least ' + decl.pins.bun.min_version }
    : { ok: false, detail: problem! };
}

export function requireSystemBun(decl: Pick<Declaration, 'pins' | 'tools'>): SystemBun {
  const { bun, problem } = inspectSystemBun(decl);
  if (!bun) throw new KitchenError('E_HOST_PREREQ', problem!);
  return bun;
}

// ---------------------------------------------------------------------------------------------------------------------
// The machine's Python (pins.python: {min_version, tags}): the shared venvs' interpreter (src/kitchen/python-venv.ts)

/** The first python3.M (for each supported tag) or python3 on the caller's PATH, else at /usr/local/bin or /usr/bin. */
export function defaultPython(tags: readonly string[], env: NodeJS.ProcessEnv = { PATH: accountPath() }): string {
  const dirs = [...(MAC ? [ADMIN_BIN] : []), ...(env['PATH'] ?? '').split(':').filter(dir => path.isAbsolute(dir)), ...SYSTEM_DIRS];
  for (const name of pythonNames(tags)) for (const dir of dirs) {
    const file = path.join(dir, name);
    try { if (fs.statSync(file).isFile()) return file; } catch { /* next */ }
  }
  return '/usr/bin/' + pythonNames(tags)[0];
}
export const pythonOf = (decl: { pins: { python?: PythonPin }; tools: { python?: string } }): string =>
  decl.tools.python ?? defaultPython(decl.pins.python?.tags ?? []);

export interface SystemPython { path: string; version: string; sha256: string }

/** `tools.python` against pins.python: root-controlled CPython, version, wheel tag and venv/ensurepip. */
export function inspectSystemPython(decl: { pins: { python?: PythonPin }; tools: { python?: string } }): { python?: SystemPython; problem?: string } {
  const pin = decl.pins.python;
  if (!pin) throw new Error('no pins.python');
  const file = pythonOf(decl);
  let real: string;
  try {
    real = fs.realpathSync(file);
    const info = fs.statSync(real);
    if (!info.isFile() || (info.mode & 0o111) === 0) throw new Error();
  } catch {
    return { problem: 'Python ' + pin.min_version + ' or newer with its venv module is required for the Python packages of this template (the memory tools); there is no executable ' +
      pythonNames(pin.tags).join(' or ') + ' on PATH' + (decl.tools.python ? ' (tools.python is ' + file + ')' : '') +
      '. Install it (' + PYTHON_INSTALL + '); it must be on PATH, or set tools.python in the declaration to its absolute path' };
  }
  const facts = probePython(real);
  const problem = pythonProblem(file, facts, pin.min_version, pin.tags);
  if (problem) return { problem };
  try { rootControlled(real); } catch {
    return { problem: file + ' (' + real + ') is not root-controlled: the administrator\'s kitchen-store helper builds the shared venv with this Python as root, ' +
      'so it must be a system Python owned by root, such as /usr/bin/python3.12 (' + PYTHON_INSTALL + '); set tools.python to one' };
  }
  return { python: { path: real, version: facts!.version, sha256: sha256File(real) } };
}
export function pythonCheck(decl: { pins: { python?: PythonPin }; tools: { python?: string } }): ToolCheck | null {
  if (!decl.pins.python) return null;
  const { python, problem } = inspectSystemPython(decl);
  return python ? { ok: true, detail: 'Python ' + python.version + ' at ' + python.path + ', at least ' + decl.pins.python.min_version + ', with venv' }
    : { ok: false, detail: problem! };
}
export function requireSystemPython(decl: { pins: { python?: PythonPin }; tools: { python?: string } }): SystemPython {
  const { python, problem } = inspectSystemPython(decl);
  if (!python) throw new KitchenError('E_HOST_PREREQ', problem!);
  return python;
}
