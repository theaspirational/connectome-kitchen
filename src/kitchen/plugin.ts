/** The closed plugin wire protocol and its fixed, file-free loader. This is not a sandbox. */
import { RUNTIME_FLAGS } from './guard.js';
import { spawnSync } from 'node:child_process';
import { credential_shaped } from '../lock.js';
import type { Declaration } from './decl.js';
import { isObj, sha256 } from './recipe.js';
import type { Check } from './state.js';
import { DeclSyntaxError, parseJson } from './yaml.js';
import type { Json } from './yaml.js';
import { HOST_ADMISSION_CHECKS, type HostAdmissionSchema } from './host-admission.js';

export const PROTOCOL = 'connectome.kitchen-plugin/v1';
export const PLUGIN_LIMIT = 8 << 20;
const OUTPUT_LIMIT = 1 << 20;
const TIMEOUT_MS = 120_000;
const WORD = /^[a-z][a-z0-9_]{0,31}$/u;
const CHECK_NAME = /^[a-z][a-z0-9_.]{0,63}$/u;
const RESERVED_CHECKS = new Set(['plugin', 'compatibility']);
const SHA = /^[a-f0-9]{64}$/u;
const FIELD = /^[a-z][a-zA-Z0-9_]{0,31}$/u;
const SCALAR = /^[A-Za-z0-9._:/@+-]{0,128}$/u;
const reasons = ['unreadable', 'malformed', 'stale', 'wrong_release', 'wrong_resource'] as const;
type Reason = typeof reasons[number];
export type Hook = 'check' | 'state' | 'milestone' | 'switch_preflight' | 'host_admission';
type Header<H extends Hook> = { protocol: typeof PROTOCOL; hook: H };
type Agent = Pick<Declaration['agent'], 'provider' | 'model' | 'binding'> & { name: string };
type Profile = { id: string | null; version: number | null; sha256: string };
type CheckFields = {
  config: Json;
  agent: Agent & { secrets: readonly string[] };
  git: Declaration['git'] | null;
  paths: { data_dir: string; state: Readonly<Record<string, string>> };
  recipe: Json;
  unit_env: { HOME: string; USER: string; LOGNAME: string; PATH: string };
  tools: Pick<Declaration['tools'], 'git'>;
  externals: NonNullable<Declaration['externals']>;
};
export type BindingSwitch = { from: string; to: string };

export type CheckRequest = Header<'check'> & CheckFields & (
  { phase: 'plan' | 'local' } |
  { phase: 'verify'; binding_switch?: BindingSwitch } |
  { phase: 'prepare'; fresh: readonly string[] } |
  { phase: 'upgrade'; transition: { from: Profile; to: Profile } }
);
export interface ReadFields {
  config: Json;
  agent: Agent;
  copies: Record<string, string>;
  evidence: Record<string, { copy_inventory_sha256: string }>;
  release: { request_id: string; policy_sha256: string };
  build_app: string;
}
export type StateRequest = Header<'state'> & ReadFields;
export type MilestoneRequest = Header<'milestone'> & ReadFields & { milestone: string; resource: string };
export type SwitchPreflightRequest = Header<'switch_preflight'> & BindingSwitch & {
  config: Json;
  paths: CheckFields['paths'];
};
/**
 * Which Host admission check the plugin declares for a release (the Host commit is information only:
 * no pin is required). The core names no strategy: the script (a path inside the Host app) and the closed verdict
 * schema are the plugin's.
 */
export type HostAdmissionRequest = Header<'host_admission'> & { config: Json; host: { commit: string } };
export type Request = CheckRequest | StateRequest | MilestoneRequest | SwitchPreflightRequest | HostAdmissionRequest;
export type PluginCheck = { name: string; ok: boolean; detail?: string; code?: string };
type Scalars = Record<string, string | number | boolean | null>;
type Compatibility = { from: string; to: string; compatible: boolean; basis: string };
export type CheckResult = Header<'check'> & { checks: PluginCheck[]; compatibility?: Compatibility };
export type StateResult = Header<'state'> & { checks: PluginCheck[]; values: Scalars };
export type MilestoneResult = Header<'milestone'> & {
  name: string; fields: Scalars;
} & (
  { status: 'observed'; reason: null; record: Scalars } |
  { status: 'not_observed'; reason: null; record: null } |
  { status: 'unknown'; reason: Reason; record: Scalars | null }
);
type SwitchPreflightResult = Header<'switch_preflight'> & (
  { status: 'ok'; reason?: string } |
  { status: 'refused' | 'unknown'; reason: string }
);
/** The schema is src/kitchen/host-admission.ts's HostAdmissionSchema, checked here as closed data. */
export type HostAdmissionResult = Header<'host_admission'> & { preflight: null | { script: string; schema: HostAdmissionSchema } };
type Result = CheckResult | StateResult | MilestoneResult | SwitchPreflightResult | HostAdmissionResult;
type ResultOf<R extends Request> = Extract<Result, { hook: R['hook'] }>;
export type Failure = 'digest' | 'node_pin' | 'exit_status' | 'timeout' | 'output_limit' | 'not_one_line' | 'not_json' |
  'schema' | 'duplicate' | 'credential_shaped' | 'wrong_hook' | 'wrong_milestone' | 'copy_changed';
type Answer<R extends Request> = { result: ResultOf<R> } | { failure: Failure };

export const pluginFailure = (detail: Failure): Check => ({ name: 'template.plugin', ok: false, detail });
export function templateChecks(checks: PluginCheck[]): Check[] {
  return checks.map(({ name, ok, detail, code }) => ({
    name: 'template.' + name, ok, detail: detail === undefined ? '' : 'template: ' + detail, ...(code === undefined ? {} : { code }),
  }));
}

// This is source for a separate process, not an import of the kitchen bundle.
const LOADER = `
const frame = process.getBuiltinModule('node:fs').readFileSync(0);
const nl = frame.indexOf(10);
const length = frame.subarray(0, nl).toString('ascii');
const end = nl + 1 + Number(length);
if (!/^(0|[1-9][0-9]*)$/.test(length) || frame[end] !== 10) process.exit(1);
const request = JSON.parse(frame.subarray(nl + 1, end).toString('utf8'));
const module = await ${'import'}('data:text/javascript;base64,' + frame.subarray(end + 1).toString('base64'));
const answer = JSON.stringify(await module[request.hook](request));
if (answer === undefined) process.exit(1);
await new Promise((resolve, reject) => process.stdout.write(answer + '\\n', error => error ? reject(error) : resolve()));
process.exit(0);
`;

const matches = (value: unknown, re: RegExp): value is string => typeof value === 'string' && re.test(value);
const closed = (value: ReturnType<typeof parseJson>, required: string[], optional: string[] = []): boolean =>
  isObj(value) && required.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => required.includes(key) || optional.includes(key));

function scalars(value: Json | undefined): boolean {
  if (!isObj(value)) return false;
  const entries = Object.entries(value);
  return entries.length <= 32 && entries.every(([key, entry]) => FIELD.test(key) &&
    (entry === null || typeof entry === 'boolean' || Number.isSafeInteger(entry) || matches(entry, SCALAR)));
}
function checksFailure(value: Json | undefined): Failure | null {
  if (!Array.isArray(value) || value.length > 64) return 'schema';
  const names = new Set<string>();
  for (const check of value) {
    if (!isObj(check) || !closed(check, ['name', 'ok'], ['detail', 'code']) || !matches(check.name, CHECK_NAME)
      || RESERVED_CHECKS.has(check.name) || typeof check.ok !== 'boolean' || (check.detail !== undefined && !matches(check.detail, /^[ -~]{0,160}$/u))
      || (check.code !== undefined && !matches(check.code, WORD))) return 'schema';
    if (names.has(check.name)) return 'duplicate';
    names.add(check.name);
  }
  return null;
}

/** A plain relative path inside the Host app: words of [A-Za-z0-9_.-], no `.` or `..` segment, no leading `/`. */
const SCRIPT = /^(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}(?:\/[A-Za-z0-9_.][A-Za-z0-9_.-]{0,63}){0,15}$/u;
const FACT = /^[a-z][A-Za-z0-9]{0,63}$/u;
const CODE = /^[a-z][a-z0-9-]{0,63}$/u;
/** The closed verdict schema a plugin names (types, sizes, every code's facts among the declared facts, `ok` present). */
function admissionSchema(value: Json | undefined): boolean {
  if (!isObj(value) || !closed(value, ['facts', 'codes', 'errors'])) return false;
  const { facts, codes, errors } = value;
  if (!Array.isArray(facts) || facts.length > 64 || !Array.isArray(errors) || errors.length > 64 || !isObj(codes)) return false;
  const names = new Set<string>();
  for (const fact of facts) {
    if (!Array.isArray(fact) || fact.length !== 2 || !matches(fact[0], FACT) || (fact[1] !== 'count' && fact[1] !== 'boolean') || names.has(fact[0])) return false;
    names.add(fact[0]);
  }
  if (!errors.every(code => matches(code, CODE)) || new Set(errors).size !== errors.length) return false;
  if (!closed(codes, [...HOST_ADMISSION_CHECKS])) return false;
  return HOST_ADMISSION_CHECKS.every(check => {
    const table = codes[check];
    if (!isObj(table) || !Object.hasOwn(table, 'ok') || Object.keys(table).length > 128) return false;
    return Object.entries(table).every(([code, carried]) => CODE.test(code) && Array.isArray(carried) && carried.length === 2
      && carried.every(list => Array.isArray(list) && list.every(fact => typeof fact === 'string' && names.has(fact)))
      && new Set([...(carried[0] as string[]), ...(carried[1] as string[])]).size === (carried[0] as string[]).length + (carried[1] as string[]).length);
  });
}

function credentialIn(value: Json): boolean {
  if (typeof value === 'string') return credential_shaped(value);
  if (value === null || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, entry]) => credential_shaped(key) || credentialIn(entry));
}

function validate<R extends Request>(value: Json, request: R): Answer<R> {
  if (!isObj(value) || value.protocol !== PROTOCOL || !Object.hasOwn(value, 'hook')) return { failure: 'schema' };
  if (value.hook !== request.hook) return { failure: 'wrong_hook' };
  const header = ['protocol', 'hook'];
  switch (request.hook) {
    case 'check': {
      const upgrade = request.phase === 'upgrade';
      if (!closed(value, [...header, 'checks', ...(upgrade ? ['compatibility'] : [])])) return { failure: 'schema' };
      const c = value.compatibility;
      if (upgrade && (!isObj(c) || !closed(c, ['from', 'to', 'compatible', 'basis']) ||
        !matches(c.from, SHA) || !matches(c.to, SHA) || typeof c.compatible !== 'boolean' || !matches(c.basis, WORD)))
        return { failure: 'schema' };
      const failure = checksFailure(value.checks);
      if (failure) return { failure };
      break;
    }
    case 'switch_preflight': {
      if (!closed(value, [...header, 'status'], ['reason']) ||
          (value.status !== 'ok' && value.status !== 'refused' && value.status !== 'unknown') ||
          ((value.status !== 'ok' || value.reason !== undefined) && !matches(value.reason, /^[ -~]{1,160}$/u)))
        return { failure: 'schema' };
      break;
    }
    case 'host_admission': {
      const preflight = value.preflight;
      if (!closed(value, [...header, 'preflight']) || (preflight !== null && (!isObj(preflight) || !closed(preflight, ['script', 'schema'])
          || !matches(preflight.script, SCRIPT) || !admissionSchema(preflight.schema)))) return { failure: 'schema' };
      break;
    }
    case 'state': {
      if (!closed(value, [...header, 'checks', 'values']) || !scalars(value.values)) return { failure: 'schema' };
      const failure = checksFailure(value.checks);
      if (failure) return { failure };
      break;
    }
    case 'milestone': {
      if (!closed(value, [...header, 'name', 'status', 'reason', 'record', 'fields']) || !scalars(value.fields)) return { failure: 'schema' };
      if (value.name !== request.milestone) return { failure: 'wrong_milestone' };
      switch (value.status) {
        case 'observed': if (value.reason !== null || !scalars(value.record)) return { failure: 'schema' }; break;
        case 'not_observed': if (value.reason !== null || value.record !== null) return { failure: 'schema' }; break;
        case 'unknown':
          if (!reasons.some(reason => reason === value.reason) || !(value.record === null || scalars(value.record))) return { failure: 'schema' };
          break;
        default: return { failure: 'schema' };
      }
      break;
    }
  }
  return { result: value as unknown as ResultOf<R> };
}

export function runPlugin<R extends Request>(
  node: string, bytes: Buffer, digest: string, request: R, scratch?: string, timeout = TIMEOUT_MS,
): Answer<R> {
  if (sha256(bytes) !== digest) return { failure: 'digest' };
  const json = Buffer.from(JSON.stringify(request));
  const input = Buffer.concat([Buffer.from(json.length + '\n'), json, Buffer.from('\n'), bytes]);
  const env = { PATH: '/usr/bin:/bin', LC_ALL: 'C', ...(request.hook === 'check' || scratch === undefined ? {} : { HOME: scratch }) };
  // This hook reads the stopped, authoritative state instead of disposable
  // copies. Do not grant writes, subprocesses, native addons, or workers.
  // Node permissions protect trusted plugin code against accidental mutation;
  // they do not turn a Kitchen template into untrusted-code sandboxing. Bun has
  // no permission model: on Bun the hook runs without that guard, from `/`,
  // with no .env, bunfig.toml or package installs (RUNTIME_FLAGS).
  const bun = process.versions['bun'] !== undefined;
  const permission = request.hook === 'switch_preflight' && !bun ? ['--permission',
    ...[request.paths.data_dir, ...Object.values(request.paths.state)].map(p => '--allow-fs-read=' + p + '/')] : [];
  const done = spawnSync(node, bun ? [...RUNTIME_FLAGS, '--eval', LOADER] : [...permission, '--input-type=module', '--eval', LOADER],
    { input, cwd: '/', env, stdio: ['pipe', 'pipe', 'ignore'], timeout, maxBuffer: OUTPUT_LIMIT, killSignal: 'SIGKILL' });
  const errno = (done.error as NodeJS.ErrnoException | undefined)?.code;
  if (errno === 'ETIMEDOUT') return { failure: 'timeout' };
  if (errno === 'ENOBUFS' || (done.stdout?.length ?? 0) > OUTPUT_LIMIT) return { failure: 'output_limit' };
  if (done.error || done.status !== 0) return { failure: 'exit_status' };
  const bytesOut = done.stdout;
  if (bytesOut.indexOf(10) < 0 || bytesOut.indexOf(10) !== bytesOut.length - 1 || bytesOut.includes(13)) return { failure: 'not_one_line' };
  try {
    const line = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytesOut.subarray(0, -1));
    if (credential_shaped(line)) return { failure: 'credential_shaped' };
    // The shared reader also enforces declaration scalar types. Distinguish these schema errors from invalid JSON.
    JSON.parse(line);
    const parsed = parseJson(line);
    if (credentialIn(parsed)) return { failure: 'credential_shaped' };
    return validate(parsed, request);
  } catch (error) {
    if (error instanceof DeclSyntaxError) return { failure: error.message === 'a duplicate key' ? 'duplicate' :
      error.message === 'not valid JSON' ? 'not_json' : 'schema' };
    return { failure: 'not_json' };
  }
}
