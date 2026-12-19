/**
 * The machine's own Node and Bun, for templates whose `pins.node` and `pins.bun` take the system form `{min_version}`
 * (src/kitchen/decl.ts). Kitchen then ships neither: Node is the one that runs Kitchen (the launcher written by
 * kitchen-bootstrap.sh names it), and Bun is `tools.bun`, by default the first `bun` on PATH (src/kitchen/atomic.ts).
 * Each check refuses with the tool, the version found and where to get it, before anything is written.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isSystemEngine, type Declaration, type PythonPin } from './decl.js';
import { accountPath } from './account-path.js';
import { probePython, pythonNames, pythonProblem, PYTHON_INSTALL, rootControlled } from './python-venv.js';
import { KitchenError } from './errors.js';
import { STEPWISE_RUNTIMES } from '../pylike/tarfile.js';

export const NODE_INSTALL = 'https://nodejs.org/en/download';
export const BUN_INSTALL = 'https://bun.com';
/** The Bun Kitchen's own file publication (bun:ffi renameat2) is qualified on. */
export const KITCHEN_BUN = '1.4.4';
export const CODEX_INSTALL = 'https://www.npmjs.com/package/@openai/codex (npm install -g @openai/codex)';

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

/** The Node running Kitchen against `pins.node`. The pinned form names its bytes; the system form a lowest version. */
export function nodeCheck(decl: Pick<Declaration, 'pins'>): ToolCheck {
  const pin = decl.pins.node, version = process.versions.node;
  if (!isSystemEngine(pin)) {
    let same = false;
    try { same = process.version === 'v' + pin.version && sha256File(process.execPath) === pin.sha256; } catch { /* unreadable */ }
    return { ok: same, detail: process.version + (same ? ', the pinned executable' : ', not the pinned executable (pins.node.sha256)') };
  }
  const where = 'Node ' + version + ' at ' + process.execPath;
  if (process.versions['bun'] !== undefined || !versionAtLeast(versionCore(version) ?? '0.0.0', pin.min_version))
    return { ok: false, detail: 'Node ' + pin.min_version + ' or newer is required to run Kitchen; this is ' + where +
      '. Install Node from ' + NODE_INSTALL + ' and run kitchen-bootstrap.sh again so the kitchen launcher uses it' };
  // Cook's archive reader drives zlib through a call verified on these Node versions only (src/pylike/tarfile.ts).
  if ((decl.pins as { cook?: unknown }).cook && !STEPWISE_RUNTIMES.includes(version))
    return { ok: false, detail: 'the Git form builds with Cook, whose archive reader is verified on Node ' +
      STEPWISE_RUNTIMES.join(' and ') + ' only; this is ' + where + '. Install one of them from ' + NODE_INSTALL +
      ' and run kitchen-bootstrap.sh again, or use the offline release archive' };
  return { ok: true, detail: where + ', at least ' + pin.min_version };
}
export const nodeAccepted = (decl: Pick<Declaration, 'pins'>): boolean => nodeCheck(decl).ok;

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
  const dirs = [...(env['PATH'] ?? '').split(':').filter(dir => path.isAbsolute(dir)), '/usr/local/bin', '/usr/bin'];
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
