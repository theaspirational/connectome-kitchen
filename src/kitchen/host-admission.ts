/**
 * The Host-side admission check of one prepared build (run by prepare, verify and the launch check; src/kitchen/ops.ts).
 *
 * Kitchen runs the build's own Host admission CLI, never a copy of its rules:
 *
 *   cd <DATA_DIR>; <pinned bun> --no-env-file --config=/dev/null <app>/<script> --admission-only --json \
 *     <root>/cook-config/<id>/recipes/cook-recipe.json
 *
 * The core names no strategy: `script` (a path inside the Host app) is the caller's, from the agent's plugin. With
 * `--admission-only` (connectome-host a7e82f56) the Host runs only its recipe and host-isolation checks:
 * its recipe loader and the extension's registered tool isolation over the runtime recipe, mcpl-servers.json and the
 * agent overlay of the working directory. It starts no connector or launcher, opens no session store and makes no
 * network call.
 *
 * The check sees the given service environment only. Bun would load DATA_DIR/.env* and DATA_DIR/bunfig.toml (its
 * working directory) into the CLI and into the check child the CLI starts with process.execPath; the flags turn both
 * off for the CLI, and BUN_OPTIONS (always set, never the caller's) for every Bun it starts.
 *
 * Kitchen reads only the machine verdict on stdout, and only if it is exactly the Host's encoding of one admission-only
 * verdict (`JSON.stringify(document, null, 2)` and a newline; no duplicate key, no other field, order or spacing): `ok`,
 * each check's fixed code from the caller's closed schema, and the counts or booleans that code carries. What it
 * passes on is built from the schema's strings and numbers, never from the input. Stderr is not read. A missing script, a symlink on the
 * path to it, a failed start, a time-out, a non-zero exit, or output that is not exactly one such verdict is a
 * refusal; only exit 0 with both admission checks `ok` admits.
 */
import { spawnSync } from 'node:child_process';
import { accountInfo } from '../io/account.js';
import fs from 'node:fs';
import path from 'node:path';

/** The checks `--admission-only` runs, in its order. */
export const HOST_ADMISSION_CHECKS = ['recipe', 'host-isolation'] as const;
/** Longer than the Host CLI's own 120 s limit on its check child, so the CLI normally reports its own time-out. */
export const HOST_ADMISSION_TIMEOUT_MS = 150_000;
/** A valid verdict is far smaller (the Host caps its report at 16 KiB). */
const MAX_OUTPUT = 64 * 1024;
/** Bun flags of every Bun the check starts: no env file, no bunfig.toml from DATA_DIR. */
export const HOST_ADMISSION_BUN_FLAGS = ['--no-env-file', '--config=/dev/null'] as const;

type CheckName = (typeof HOST_ADMISSION_CHECKS)[number];
/** The facts a code carries: required, then optional. */
export type HostAdmissionCodeFacts = readonly [required: readonly string[], optional: readonly string[]];
/**
 * The closed schema of the Host CLI's admission-only verdict, from the Host commit the build pins (the caller's, like
 * `script`: the core names no strategy). A code, fact or refusal not listed here is refused, not passed on.
 */
export interface HostAdmissionSchema {
  /** Every fact name in the order of the Host's encoding, each a count (a non-negative integer) or a boolean. */
  readonly facts: readonly (readonly [name: string, type: 'count' | 'boolean'])[];
  /** Per check, every fixed code it can report (`ok` included) and the facts each carries. */
  readonly codes: Readonly<Record<CheckName, Readonly<Record<string, HostAdmissionCodeFacts>>>>;
  /** The Host CLI's own refusal codes, when its check gave no valid report. */
  readonly errors: readonly string[];
}

/** The runtime recipe Cook writes for build `id` under the agent root. */
export function runtimeRecipePath(root: string, id: string): string {
  return path.join(root, 'cook-config', id, 'recipes', 'cook-recipe.json');
}

export interface HostAdmissionRequest {
  readonly prebuilt?: boolean;
  /** The pinned Bun executable: canonical absolute path of a regular file (not a symlink). */
  readonly bun: string;
  /** The build's Host app directory (the Host tree the build will start): absolute, normal form, a real directory. */
  readonly app: string;
  /** The Host admission CLI, a relative path inside `app` (`scripts/...`), as the agent's plugin names it. */
  readonly script: string;
  /** DATA_DIR: the working directory of the check, as of the service; a canonical absolute directory (its realpath is
   *  the same value for both). */
  readonly dataDir: string;
  /** Where the Host will run, when that is not DATA_DIR: an absolute directory. */
  readonly cwd?: string;
  /** The runtime recipe, `runtimeRecipePath(root, id)`: canonical absolute path of a regular file. */
  readonly recipe: string;
  /** The verdict schema of that Host CLI, as the agent's plugin names it. */
  readonly schema: HostAdmissionSchema;
  /**
   * The service environment the recipe's `${VAR}`s and the Host read (secrets.env names, AGENT_TIMEZONE, ...). Nothing
   * is inherited from Kitchen's own environment or read from DATA_DIR. DATA_DIR is always `dataDir`, update checks are
   * always off, and BUN_OPTIONS is always the flags above.
   */
  readonly env?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
}

export type HostAdmissionFacts = Readonly<Record<string, number | boolean>>;
export interface HostAdmissionCheck {
  readonly name: CheckName;
  readonly ok: boolean;
  readonly code: string;
  readonly facts?: HostAdmissionFacts;
}

/**
 * Why a check is not green:
 *   - path-relative: `bun`, `dataDir` or `recipe` is not absolute (a relative DATA_DIR would be resolved once as the
 *     working directory and again by the Host against it);
 *   - path-invalid: `bun`, `dataDir` or `recipe` is not in canonical absolute form (trailing slash, `.` or `..`
 *     segment, `//`, a control character), or by lstat `bun` or `recipe` is not a regular file or `dataDir` not a
 *     directory (a symlink is neither);
 *   - script-missing: `app` is not a canonical absolute real directory, `script` is not a plain relative path,
 *     or some component from `app` to the script is not a real directory (a symlink is refused) or the script is not
 *     a regular file;
 *   - start-failed: Bun could not be started in DATA_DIR;
 *   - timeout: no exit within the limit;
 *   - unparsable: stdout is not exactly the Host's encoding of one admission-only verdict with the schema's codes and
 *     facts;
 *   - refused: the Host refused (non-zero exit and `ok: false`);
 *   - inconsistent: the exit status and the verdict disagree.
 */
export type HostAdmissionReason = 'path-relative' | 'path-invalid' | 'script-missing' | 'start-failed' | 'timeout' | 'unparsable' | 'refused' | 'inconsistent';

/** A person's words for the codes that say the check did not run through, or that the conversation stops the start. */
const WORDS: Readonly<Record<string, string>> = {
  'preflight-timeout': 'the check took too long and was stopped',
  'preflight-child-exit': 'the check ended with an error of its own',
  'preflight-child-signal': 'the system ended the check, as it does when memory runs out',
  'preflight-child-failed': 'the check was interrupted, or how it ended is not known',
  'preflight-no-report': 'the check ended without an answer',
  'preflight-error': 'the check could not be started',
  'session-layout-refused': 'the conversation is missing, not complete, or not what sessions.json says',
  'session-not-reselectable': 'sessions.json is missing, and the conversation beside it may have unfinished work: put sessions.json back',
  'facts-not-turned-on': 'facts or rules are turned on, and the memory cannot take what they need: its meta/extraction-plan.md has changes that are not committed, or types that cannot be read, or no branch is checked out. Look with git status in the folder of the memory, put that right, and go on from here',
};
/** The fixed words of a refusal: the reason, and the schema's codes with what they mean where that is not plain. */
export const refusalWords = ({ reason, codes }: { readonly reason: string | null; readonly codes: readonly string[] }): string =>
  '(' + reason + (codes.length ? ': ' + codes.map(code => Object.hasOwn(WORDS, code) ? code + ', ' + WORDS[code]! : code).join('; ') : '') + ')';

export type HostAdmissionVerdict =
  | { readonly ok: true; readonly status: 0; readonly checks: readonly HostAdmissionCheck[] }
  | { readonly ok: false; readonly reason: HostAdmissionReason; readonly status: number | null;
      /** The failing fixed codes: a check code, or the Host CLI's own refusal; only the schema's. */
      readonly codes: readonly string[]; readonly checks: readonly HostAdmissionCheck[] };

/** The argv the check runs (the first word is the executable). */
export function hostAdmissionArgv(request: Pick<HostAdmissionRequest, 'bun' | 'app' | 'script' | 'recipe' | 'prebuilt'>): string[] {
  return [request.bun, ...(request.prebuilt ? ['--no-install'] : []), ...HOST_ADMISSION_BUN_FLAGS, path.join(request.app, request.script), '--admission-only', '--json', request.recipe];
}

/** The complete environment of the check. */
export function hostAdmissionEnv(request: Pick<HostAdmissionRequest, 'dataDir' | 'env' | 'prebuilt'>): Record<string, string> {
  return {
    PATH: '/usr/bin:/bin', HOME: accountInfo().homedir, ...request.env,
    DATA_DIR: request.dataDir, CONNECTOME_UPDATE_CHECK: '0', NO_UPDATE_NOTIFIER: '1', BUN_OPTIONS: (request.prebuilt ? '--no-install ' : '') + HOST_ADMISSION_BUN_FLAGS.join(' '),
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const exactKeys = (value: Record<string, unknown>, allowed: readonly string[], required: readonly string[]) =>
  Object.keys(value).every(key => allowed.includes(key)) && required.every(key => Object.hasOwn(value, key));
/** The Host CLI's encoding of a document. */
const encode = (document: unknown): string => JSON.stringify(document, null, 2) + '\n';

type Parsed = { ok: boolean; checks: HostAdmissionCheck[]; error?: undefined } | { ok: false; error: string; checks?: undefined };

/** One check, rebuilt from the schema's codes and facts, or undefined. */
function readCheck(value: unknown, name: CheckName, schema: HostAdmissionSchema): HostAdmissionCheck | undefined {
  if (!isRecord(value) || !exactKeys(value, ['name', 'ok', 'code', 'facts'], ['name', 'ok', 'code'])) return undefined;
  if (value.name !== name || typeof value.ok !== 'boolean' || typeof value.code !== 'string') return undefined;
  const known = schema.codes[name];
  const code = Object.keys(known).find(candidate => candidate === value.code);
  if (code === undefined || value.ok !== (code === 'ok')) return undefined;
  const [required, optional] = known[code]!;
  if (value.facts === undefined) return required.length === 0 ? { name, ok: value.ok, code } : undefined;
  if (!isRecord(value.facts) || !exactKeys(value.facts, [...required, ...optional], required) || Object.keys(value.facts).length === 0)
    return undefined;
  const facts: Record<string, number | boolean> = {};
  for (const [fact, type] of schema.facts) {
    if (!Object.hasOwn(value.facts, fact)) continue;
    const given = value.facts[fact];
    if (type === 'boolean') {
      if (typeof given !== 'boolean') return undefined;
      facts[fact] = given === true;
    } else {
      if (typeof given !== 'number' || !Number.isSafeInteger(given) || given < 0) return undefined;
      facts[fact] = Number(given);
    }
  }
  // Every given fact is a schema fact (the order above is the encoding's).
  if (Object.keys(facts).length !== Object.keys(value.facts).length) return undefined;
  return { name, ok: value.ok, code, facts };
}

/**
 * The machine verdict, or undefined unless stdout is exactly the Host's encoding of one admission-only document: the
 * Host CLI's own refusal `{ok: false, error: <code>}`, or `{ok, checks}` with the checks in order, stopping at
 * the first failed one, each code `ok` exactly when the check passed, `ok` exactly when both passed. The result is
 * rebuilt from the schema; it is accepted only if it encodes back to stdout byte for byte (so a duplicate key, an
 * extra field, another order or spacing is refused).
 */
export function parseHostAdmission(stdout: string, schema: HostAdmissionSchema): Parsed | undefined {
  let value: unknown;
  try { value = JSON.parse(stdout); } catch { return undefined; }
  if (!isRecord(value)) return undefined;
  let parsed: Parsed;
  if (Object.hasOwn(value, 'error')) {
    if (!exactKeys(value, ['ok', 'error'], ['ok', 'error']) || value.ok !== false) return undefined;
    const error = schema.errors.find(candidate => candidate === value.error);
    if (error === undefined) return undefined;
    parsed = { ok: false, error };
  } else {
    if (!exactKeys(value, ['ok', 'checks'], ['ok', 'checks']) || typeof value.ok !== 'boolean' || !Array.isArray(value.checks)) return undefined;
    if (value.checks.length === 0 || value.checks.length > HOST_ADMISSION_CHECKS.length) return undefined;
    const checks: HostAdmissionCheck[] = [];
    for (const [i, check] of value.checks.entries()) {
      const read = readCheck(check, HOST_ADMISSION_CHECKS[i]!, schema);
      if (!read) return undefined;
      checks.push(read);
    }
    const passed = checks.every(check => check.ok);
    // The preflight stops at the first failed check; a passing verdict has every check.
    if (passed ? checks.length !== HOST_ADMISSION_CHECKS.length : checks.findIndex(check => !check.ok) !== checks.length - 1) return undefined;
    if (value.ok !== passed) return undefined;
    parsed = { ok: passed, checks };
  }
  const document = parsed.error !== undefined ? { ok: parsed.ok, error: parsed.error }
    : { ok: parsed.ok, checks: parsed.checks.map(({ name, ok, code, facts }) => ({ name, ok, code, ...(facts ? { facts } : {}) })) };
  return encode(document) === stdout ? parsed : undefined;
}

/** No control character (NUL included): such a path cannot be passed to a child or names something else. */
const CONTROL = /[\u0000-\u001f\u007f]/;
/**
 * `p` is a string already in canonical absolute form: absolute, `path.normalize(p) === p`, no trailing slash, no `.`
 * or `..` segment, no `//`, no control character. Normalizing is never done for the caller: it can drop a failing
 * component (`x/` on a file, `missing/..`), so the checked path would not be the given one.
 */
function canonical(p: unknown): p is string {
  if (typeof p !== 'string' || !path.isAbsolute(p) || CONTROL.test(p) || path.normalize(p) !== p) return false;
  if (p !== '/' && p.endsWith('/')) return false;
  return !p.includes('//') && p.split('/').slice(1).every(part => part !== '.' && part !== '..');
}

/** The realpath of `p` if `p` is canonical and, by lstat (so not a symlink), of the given type; otherwise undefined. */
function verified(p: string, type: 'file' | 'directory'): string | undefined {
  if (!canonical(p)) return undefined;
  try {
    const entry = fs.lstatSync(p);
    if (type === 'file' ? !entry.isFile() : !entry.isDirectory()) return undefined;
    return fs.realpathSync(p);
  } catch {
    return undefined;
  }
}

/** The realpaths of `app` and `<app>/<script>` if `app` is canonical, a real directory, and each component down to the
 *  script is a real directory, the script a regular file (lstat, so no symlink anywhere from `app` on); otherwise
 *  undefined. */
function buildScript(app: string, script: string): { app: string; script: string } | undefined {
  if (!canonical(app) || typeof script !== 'string' || CONTROL.test(script)) return undefined;
  const parts = script.split('/');
  if (script === '' || path.isAbsolute(script) || parts.some(part => part === '' || part === '.' || part === '..')) return undefined;
  try {
    if (!fs.lstatSync(app).isDirectory()) return undefined;
    let at = app;
    for (const [i, part] of parts.entries()) {
      at = path.join(at, part);
      const entry = fs.lstatSync(at);
      if (i < parts.length - 1 ? !entry.isDirectory() : !entry.isFile()) return undefined;
    }
    // The same, resolved: nothing under `app` is a link.
    const real = fs.realpathSync(app);
    return fs.realpathSync(at) === path.join(real, script) ? { app: real, script } : undefined;
  } catch {
    return undefined;
  }
}

/** Run the build's Host admission and return its verdict. Never throws: anything that cannot run is a refusal. */
export function runHostAdmission(request: HostAdmissionRequest): HostAdmissionVerdict {
  try {
    return admit(request);
  } catch {
    return { ok: false, reason: 'start-failed', status: null, codes: [], checks: [] };
  }
}

function admit(request: HostAdmissionRequest): HostAdmissionVerdict {
  const refuse = (reason: HostAdmissionReason, status: number | null, codes: readonly string[] = [],
    checks: readonly HostAdmissionCheck[] = []): HostAdmissionVerdict => ({ ok: false, reason, status, codes, checks });
  // Every path is checked as given before anything starts, never normalized; the verified realpath is passed on, once,
  // so cwd and DATA_DIR are one and the same value.
  const { bun, dataDir, recipe } = request;
  if (![bun, dataDir, recipe].every(given => typeof given === 'string' && path.isAbsolute(given))) return refuse('path-relative', null);
  const built = buildScript(request.app, request.script);
  if (built === undefined) return refuse('script-missing', null);
  const real = { bun: verified(bun, 'file'), dataDir: verified(dataDir, 'directory'), recipe: verified(recipe, 'file') };
  if (real.bun === undefined || real.dataDir === undefined || real.recipe === undefined) return refuse('path-invalid', null);
  const normal = { ...request, ...built, bun: real.bun, dataDir: real.dataDir, recipe: real.recipe };
  const [command, ...args] = hostAdmissionArgv(normal);
  if ([command!, ...args].some(arg => CONTROL.test(arg))) return refuse('path-invalid', null);
  let done;
  try {
    done = spawnSync(command!, args, {
      cwd: normal.cwd ?? normal.dataDir, env: hostAdmissionEnv(normal), stdio: ['ignore', 'pipe', 'ignore'],
      timeout: request.timeoutMs ?? HOST_ADMISSION_TIMEOUT_MS, killSignal: 'SIGTERM', maxBuffer: MAX_OUTPUT, encoding: 'utf8',
    });
  } catch {
    // An argument or environment value spawn refuses (a NUL in a given service variable, ...).
    return refuse('start-failed', null);
  }
  const error = done.error as NodeJS.ErrnoException | undefined;
  if (error?.code === 'ETIMEDOUT') return refuse('timeout', null);
  if (error?.code === 'ENOBUFS') return refuse('unparsable', done.status);
  if (error) return refuse('start-failed', null);
  const parsed = parseHostAdmission(done.stdout ?? '', request.schema);
  if (!parsed) return refuse('unparsable', done.status);
  const exitedZero = done.status === 0 && done.signal === null;
  if (parsed.error !== undefined) return refuse(exitedZero ? 'inconsistent' : 'refused', done.status, [parsed.error]);
  if (parsed.ok) return exitedZero ? { ok: true, status: 0, checks: parsed.checks } : refuse('inconsistent', done.status, [], parsed.checks);
  const failing = parsed.checks.filter(check => !check.ok).map(check => check.code);
  return refuse(exitedZero ? 'inconsistent' : 'refused', done.status, failing, parsed.checks);
}
