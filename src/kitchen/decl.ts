/** Closed declaration layers for connectome.kitchen-agent/v1. */
import { defaultBun } from './atomic.js';
import { exactCliVersion } from '../agent-cli-record.js';
import path from 'node:path';
import { credential_shaped, external_name, repository } from '../lock.js';
import { DeclSyntaxError, parseDeclaration, type Json } from './yaml.js';
import { routeAddress, type ValueRules } from '../io/secret-environment.js';
import { MAC } from '../io/platform.js';
import { UNSET_NAMES } from '../stable-launch.js';

export const DECL_SCHEMA = 'connectome.kitchen-agent/v1';

/** A declaration that does not satisfy the schema. `at` is a dotted pointer into the declaration. */
export class DeclError extends Error {
  readonly code = 'E_DECL';
  constructor(readonly at: string, readonly detail: string, readonly layer?: 'instance' | 'template' | 'resolved') {
    super((layer ? layer + ': ' : '') + (at ? at + ': ' : '') + detail);
  }
}

export const SHARED_STORE = '/opt/connectome/store/sha256';
/** Programs of other makers that a connector drives, each unpacked from the archive that its template pins (src/kitchen/programs.ts). */
export const PROGRAM_STORE = '/opt/connectome/programs';
export interface InputPin { input: string; sha256: string; }
const ACCOUNT = /^[a-z_][a-z0-9_-]{0,31}$/u;
const COMMIT = /^[0-9a-f]{40}$/u;
const SHA256 = /^[0-9a-f]{64}$/u;
const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u;
const PACKAGE_KEY = /^[a-z][a-z0-9-]{0,62}$/u;
const SAFE_PATH = /^\/[A-Za-z0-9_./@+-]*$/u;
const IDENTITY_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,99}$/u;
const EMAIL = /^[A-Za-z0-9._+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*$/u;
/** The Node the archive reader is qualified on (src/pylike/tarfile.ts, backlog B10). */
export const NODE_VERSION = '24.14.0';

type Obj = { [key: string]: Json };

const join = (at: string, key: string): string => (at ? at + '.' + key : key);

function string(value: Json | undefined, at: string, pattern?: RegExp, what = 'a string'): string {
  if (typeof value !== 'string') throw new DeclError(at, 'must be ' + what);
  if (pattern && !pattern.test(value)) throw new DeclError(at, 'must be ' + what);
  return value;
}
const commit = (value: Json | undefined, at: string): string => {
  const text = string(value, at, COMMIT, 'a full 40-hex commit (no ranges, tags or "latest")');
  if (text === '0'.repeat(40)) throw new DeclError(at, 'must not be the all-zero commit');
  return text;
};
const sha256 = (value: Json | undefined, at: string): string => string(value, at, SHA256, 'a 64-hex sha256 (lowercase)');

/** An absolute, canonical path without whitespace or shell specials (the engine's own rule for unit paths). */
function absolute(value: Json | undefined, at: string): string {
  const text = string(value, at, SAFE_PATH, 'an absolute path of [A-Za-z0-9_./@+-]');
  if (text === '/' || path.posix.normalize(text) !== text || text.endsWith('/') || text.split('/').includes('..'))
    throw new DeclError(at, 'must be a canonical absolute path (no trailing slash, "." or "..")');
  return text;
}
const within = (child: string, parent: string): boolean => child === parent || child.startsWith(parent + '/');
const overlap = (a: string, b: string): boolean => within(a, b) || within(b, a);

/** Every string anywhere in the declaration, with its pointer: none may be credential-shaped. */
function credentialFree(value: Json, at: string, keyAt: (at: string, key: string) => string): void {
  if (typeof value === 'string') {
    if (credential_shaped(value)) throw new DeclError(at, 'a credential-shaped value: tokens never belong in a declaration');
  } else if (Array.isArray(value)) value.forEach((entry, index) => credentialFree(entry, at + '[' + index + ']', keyAt));
  else if (value !== null && typeof value === 'object') for (const [key, entry] of Object.entries(value)) {
    if (credential_shaped(key)) throw new DeclError(at, 'a credential-shaped key');
    credentialFree(entry, keyAt(at, key), keyAt);
  }
}
type Layer = NonNullable<DeclError['layer']>;
const INSTANCE_REQUIRED = ['name', 'user', 'home', 'paths', 'inputs'] as const;
const INSTANCE_OPTIONAL = ['tools', 'git', 'settings', 'agreed', 'cli_pins', 'launch'] as const;
const TEMPLATE_REQUIRED = ['pins'] as const;
const TEMPLATE_OPTIONAL = ['profile', 'build', 'externals', 'connectors', 'connector_secrets', 'module_secrets', 'parameters', 'state', 'plugin', 'agent_clis'] as const;
const TEMPLATE_AGENT_FIXED = ['provider', 'recipe', 'secrets', 'bindings', 'model_bindings', 'params'] as const;
const INSTANCE_NAME = /^[a-z][a-z0-9-]{0,30}$/u;
export const validateAgentName = (value: Json | undefined) => string(value, 'name', INSTANCE_NAME, 'an agent name matching ' + INSTANCE_NAME.source);
const WORD = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$/u;
const STATE_KEY = /^[a-z][a-z0-9-]{0,31}$/u;
const PARAMETER_NAME = /^[a-z][a-z0-9_]{0,31}$/u;
const SECRET_NAME = /^[A-Z_][A-Z0-9_]{0,63}$/u;
const RESERVED_STATE = new Set(['data_dir', 'kitchen', 'builds', 'state', 'current', 'inputs', 'tmp', 'codex-home']);
const RESERVED_SECRET = new Set([
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'PWD', 'OLDPWD', 'SHLVL', 'TERM', 'TZ', 'TMPDIR', 'LANG', 'IFS', 'ENV',
  'BASH_ENV', 'PS4', 'DATA_DIR', 'WORKSPACE_DIR', 'CODEX_HOME', 'CODEX_BINARY', 'MAINPID', 'MANAGERPID', 'INVOCATION_ID', 'JOURNAL_STREAM',
  'NOTIFY_SOCKET', 'CREDENTIALS_DIRECTORY', 'RUNTIME_DIRECTORY', 'STATE_DIRECTORY', 'CACHE_DIRECTORY',
  'LOGS_DIRECTORY', 'CONFIGURATION_DIRECTORY',
]);
/**
 * The names the stable unit unsets (UnsetEnvironment=): secrets.env is sourced with `set -a` after systemd's filter, so
 * a secret under one of them would give it back to the launcher, run.sh's bash and the Host. Reserved for
 * activation only: a declaration an earlier Kitchen release accepted with one is still read to retire its deployment
 * (`connectome remove`, `readCallerDeclaration(text, { retiring: true })`); every other op refuses it (E_DECL), and the
 * engine refuses it under stable_launch before secrets.env.
 */
const UNSET_RESERVED: ReadonlySet<string> = new Set(UNSET_NAMES);
let retiring = false;
const RESERVED_SECRET_PREFIX = /^(?:LC|XDG|DBUS|SYSTEMD|LISTEN|WATCHDOG|NODE|BUN|NPM|LD|GIT|SSH|CONNECTOME|KITCHEN)_/u;
/**
 * Names a connector token or a secret file's environment name may not take, beyond the reserved ones above. A token
 * and a file path are both put in the Host's own environment, so such a name must be one the Host neither passes to
 * other children nor reads itself (the file's secret name goes only to the engine, which writes the file):
 * - every stdio child gets these Host variables by default, whatever its recipe `env` says (`inheritEnv` false):
 *   agent-framework aa134e75 src/mcpl/transport.ts:185-221 (`CHILD_ENV_ALLOWLIST`; the `LC_` prefix of line 217 is
 *   reserved above). The Windows names fold case there; the secret-name pattern is upper case, as they are here.
 * - HOST_READS below: what the pinned Host and framework read from their own environment, directly or through a helper
 *   handed `process.env`.
 */
export const HOST_CHILD_ENV = [
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TERM', 'LANG', 'TZ', 'TMPDIR', 'TMP', 'TEMP', 'DISPLAY', 'WAYLAND_DISPLAY',
  'XDG_RUNTIME_DIR', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS',
  'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy',
  '__CF_USER_TEXT_ENCODING', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'USERNAME',
] as const;
/**
 * Set over a child's environment by the Host or framework, from the Host's own environment:
 * - AGENT_TIMEZONE: connectome-host 0d316aaa src/mcpl-config.ts:818-826 over every server's env, from the zone that
 *   agent-framework aa134e75 src/timezone.ts:20-29 resolves from the Host's AGENT_TIMEZONE (Host src/index.ts:283).
 * - DISCORD_SUPPRESSED_REACTIONS_BASELINE: the framework's legacy stdio env getter (src/framework.ts:36748-36770,
 *   :37385-37414), inherited from the Host's environment with `inheritEnv`.
 */
const CHILD_SET = ['AGENT_TIMEZONE', 'DISCORD_SUPPRESSED_REACTIONS_BASELINE'] as const;
/**
 * What the pinned Host (connectome-host 0d316aaa) and framework (agent-framework aa134e75) read from their process
 * environment for their own purposes, beyond CHILD_SET:
 * - Host `process.env.NAME` under src/ (provider credentials and endpoints, state and overlay paths); MCPL_AGENT_OVERLAY_FILE
 *   through agentOverlayPath(cwd, process.env) (src/update/agent-overlay-path.ts:5-8, src/mcpl-config.ts:200).
 * - Through helpers handed `process.env`: codexGateAuth (src/index.ts:966, src/codex-subscription-adapter.ts:387-396:
 *   CODEX_GATE_TOKEN is the provider's gate credential), gateOptionsFor (src/index.ts:358, src/gate-options.ts:18-31:
 *   SLEEP_PRIVILEGED_FILE is the wake gate's privileged-user list), failureHint (src/failure-hint.ts:15-42: also
 *   AWS_SESSION_TOKEN), gateTelemetryHeaders (src/gate-telemetry.ts:117-118: GATE_TELEMETRY), the update notice
 *   (src/update/update.ts:81-82: NO_UPDATE_NOTIFIER; CONNECTOME_* is reserved above), and the Pilot Review proxy check
 *   (src/index.ts:894: any (https?|all)_proxy, so ALL_PROXY).
 * - Framework `process.env.NAME`: DEBUG_CONTEXT (src/framework.ts:11434 and others), SUPPRESS_INFERENCE_FAILED_MARKER
 *   (:35093), AGENT_FRAMEWORK_WS_URL (src/api/mcp-server.ts:13).
 * - Whole namespaces (HOST_READ_PREFIX): AWS_* is the Bedrock adapter's (src/index.ts:1011-1019; failure-hint.ts:26-30);
 *   ANTHROPIC_* the Anthropic SDK's under the pinned membrane (bun.lock:28,30); CODEX_* the local Codex app-server's,
 *   which the Host starts with its whole environment (src/codex-subscription-adapter.ts:236-245).
 */
const HOST_READS = new Set<string>([
  'MCPL_AGENT_OVERLAY_FILE', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_OAUTH_AUTO_REFRESH',
  'ANTHROPIC_OAUTH_CREDENTIALS_FILE', 'CLAUDE_GATE_TOKEN', 'CLAUDE_GATE_URL', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'BEDROCK_BASE_URL',
  'CODEX_BASE_URL', 'CODEX_BINARY', 'CODEX_GATE_TOKEN', 'CODEX_HOME', 'CONTEXT_MANAGER_COMPRESSION_LOG', 'COUNT_TOKENS_MODEL',
  'DATA_DIR', 'IDENTITY_HOME', 'IDENTITY_KEY_FILE', 'LLM_CALLS_FULL_PAYLOADS', 'MODEL', 'OBSERVERS_FILE', 'OPENAI_API_KEY',
  'OPENAI_BASE_URL', 'OPENAI_COMPATIBLE_API_KEY', 'OPENROUTER_API_KEY', 'SLEEP_PRIVILEGED_FILE', 'GATE_TELEMETRY',
  'NO_UPDATE_NOTIFIER', 'ALL_PROXY', 'DEBUG_CONTEXT', 'SUPPRESS_INFERENCE_FAILED_MARKER', 'AGENT_FRAMEWORK_WS_URL',
]);
const HOST_READ_PREFIX = /^(?:AWS|ANTHROPIC|CODEX)_/iu;
/** A name every stdio child receives from, or as set over it by, the Host. */
const childPassed = (name: string): boolean => (HOST_CHILD_ENV as readonly string[]).some(entry => entry.toUpperCase() === name.toUpperCase())
  || /^LC_/iu.test(name) || (CHILD_SET as readonly string[]).includes(name.toUpperCase());
const hostReads = (name: string): boolean => HOST_READS.has(name.toUpperCase()) || HOST_READ_PREFIX.test(name);
const hostOwned = (name: string): boolean => childPassed(name) || hostReads(name);
/**
 * The Host inputs each provider route takes from the Host's environment: connectome-host 0d316aaa src/index.ts:140-151
 * (the config), :911 and :1011-1019 (Bedrock), :966 and src/codex-subscription-adapter.ts:387-396, :421 (the Codex
 * gate), and the route table of src/failure-hint.ts:15-42. An agent secret beside connector secrets may be one of
 * these only on its own route.
 */
const PROVIDER_INPUTS: Readonly<Record<string, readonly string[]>> = {
  anthropic: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_OAUTH_CREDENTIALS_FILE', 'ANTHROPIC_OAUTH_AUTO_REFRESH', 'CLAUDE_GATE_TOKEN', 'CLAUDE_GATE_URL'],
  'openai-responses': ['OPENAI_API_KEY', 'OPENAI_BASE_URL'],
  'openai-codex': ['CODEX_GATE_TOKEN', 'CODEX_BASE_URL'],
  'openai-compatible': ['OPENAI_COMPATIBLE_API_KEY'],
  openrouter: ['OPENROUTER_API_KEY'],
  bedrock: ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_REGION', 'BEDROCK_BASE_URL'],
};
/** An agent secret that, beside connector secrets, would reach every connector or another Host purpose. */
const ambientAgentSecret = (name: string, provider: string): boolean =>
  childPassed(name) || (hostReads(name) && !(Object.hasOwn(PROVIDER_INPUTS, provider) && PROVIDER_INPUTS[provider]!.includes(name)));
const PROTOTYPE_KEY = new Set(['__proto__', 'constructor', 'prototype']);

/** Only scanned, plain key names are shown, never values or arbitrary text. */
function member(at: string, key: string): string {
  return join(at, /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/u.test(key) ? key : '?');
}

function mapping(value: Json | undefined, at: string): Obj {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new DeclError(at, 'must be a mapping');
  return Object.fromEntries(Object.entries(value)); // Never read inherited properties.
}

/** Report the first wrong own key, even if the same mapping is also missing a required field. */
function closed(value: Json | undefined, at: string, required: readonly string[], optional: readonly string[] = [],
  foreign?: { layer: 'instance' | 'template'; keys: readonly string[] }): Obj {
  const record = mapping(value, at);
  for (const key of Object.keys(record)) {
    if (!required.includes(key) && !optional.includes(key)) throw new DeclError(member(at, key),
      foreign?.keys.includes(key) ? 'key belongs to the ' + foreign.layer + ' layer' : 'key is not allowed');
  }
  for (const key of required) if (!Object.hasOwn(record, key)) throw new DeclError(join(at, key), 'missing key');
  return record;
}

function inLayer<T>(layer: Layer, decode: () => T): T {
  try { return decode(); } catch (error) {
    if (error instanceof DeclError) throw new DeclError(error.at, error.detail, layer);
    if (error instanceof DeclSyntaxError) throw new DeclError('', error.message, layer);
    throw error;
  }
}

function document(data: Json): Obj {
  credentialFree(data, '', (at, key) => {
    if (PROTOTYPE_KEY.has(key)) throw new DeclError(member(at, key), 'prototype key is not allowed');
    return member(at, key);
  });
  const top = mapping(data, '');
  if (top.schema !== DECL_SCHEMA) throw new DeclError('schema', 'must be ' + DECL_SCHEMA);
  // Identify the first removed key in document order, rather than burying the migration hint in a missing-key error.
  for (const [key, value] of Object.entries(top)) {
    const legacy = key === 'memory' ? 'memory' : key === 'agent' && value !== null && typeof value === 'object'
      && !Array.isArray(value) && Object.hasOwn(value, 'mode') ? 'agent.mode' : null;
    if (['agent_clis', 'tools', 'cli_pins'].includes(key) && value !== null && typeof value === 'object' &&
        !Array.isArray(value) && Object.hasOwn(value, 'claude'))
      throw new DeclError(key + '.claude', "Claude Code isn't used; the Anthropic route needs only a credential");
    if (legacy !== null) throw new DeclError(legacy,
      'slice-1 cutover: use the slice-1 procedure to retire the old deployment when ready and deploy afresh; move staged inputs to staged/');
  }
  return top;
}

function optional<T>(value: Json | undefined, at: string, decode: (value: Json, at: string) => T): T | undefined {
  return value === undefined ? undefined : decode(value, at);
}
function choices<const T extends readonly string[]>(value: Json | undefined, at: string, allowed: T): T[number] {
  if (typeof value !== 'string' || !allowed.includes(value)) throw new DeclError(at, 'must be ' + allowed.join(' or '));
  return value;
}
function list<T>(value: Json | undefined, at: string, decode: (value: Json, at: string) => T): T[] {
  if (!Array.isArray(value)) throw new DeclError(at, 'must be a list');
  return value.map((entry, i) => decode(entry, join(at, String(i))));
}
function unique<T>(entries: T[], at: string): T[] {
  const seen = new Set<T>();
  entries.forEach((entry, i) => {
    if (seen.has(entry)) throw new DeclError(join(at, String(i)), 'declared twice');
    seen.add(entry);
  });
  return entries;
}
function map<T>(value: Json, at: string, decode: (value: Json, at: string, key: string) => T): Record<string, T> {
  return Object.fromEntries(Object.entries(mapping(value, at)).map(([key, entry]) => [key, decode(entry, member(at, key), key)]));
}

const INPUT_COMPONENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const SOURCE_COMPONENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/u;
function relative(value: Json | undefined, at: string, component = INPUT_COMPONENT): string {
  const text = string(value, at);
  const parts = text.split('/');
  if (parts.length > 8 || (component === INPUT_COMPONENT && Buffer.byteLength(text) > 512)
    || parts.some(part => !component.test(part))) throw new DeclError(at, 'must be a canonical relative path within the component and length limits');
  return text;
}

const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
function webPath(value: string, at: string): string {
  const slash = value.indexOf('/');
  const host = value.slice(0, slash);
  const labels = host.split('.');
  if (slash < 0 || labels.length < 2 || labels.some(label => !DNS_LABEL.test(label))) {
    throw new DeclError(at, 'must use a lowercase DNS host with no user or port, followed by a path');
  }
  // WHATWG URL also recognizes abbreviated, octal and hex IPv4. Do not let those pass as DNS names.
  if (URL.parse('https://' + host)?.hostname !== host || /^[0-9.]+$/u.test(host)) throw new DeclError(at, 'IP literals are not allowed');
  return value.slice(slash);
}
function templateSource(value: Json | undefined, at: string): string {
  const source = string(value, at);
  if (/^bundle:[a-z][a-z0-9-]{0,62}$/u.test(source)) return source;
  if (source.startsWith('/')) return absolute(source, at); // Realpath, owner and repository checks belong to the caller.
  relative(webPath(source, at).slice(1), at, SOURCE_COMPONENT);
  return source;
}
export function validateTemplateSource(value: string): string {
  credentialFree(value, 'extends.source', member);
  return templateSource(value, 'extends.source');
}
const TEMPLATE_COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
export function validateTemplateCommit(value: Json | undefined): string {
  const text = string(value, 'extends.commit', TEMPLATE_COMMIT, 'an exact Git object id (40 or 64 lowercase hex digits)');
  if (/^0+$/u.test(text)) throw new DeclError('extends.commit', 'must not be the all-zero commit');
  return text;
}
function httpsUrl(value: Json, at: string): string {
  const text = string(value, at);
  if (!text.startsWith('https://')) throw new DeclError(at, 'must be an https URL');
  const pathname = webPath(text.slice('https://'.length), at);
  if (!/^\/(?:[A-Za-z0-9._~!$&'()*+,;=:@/-]|%[0-9a-fA-F]{2})+$/u.test(pathname)) {
    throw new DeclError(at, 'must have an https path with no query or fragment');
  }
  let decoded: string;
  try { decoded = decodeURIComponent(pathname); } catch { throw new DeclError(at, 'invalid URL path escape'); }
  if (credential_shaped(decoded)) throw new DeclError(at, 'a credential-shaped URL path');
  return text;
}
function pinnedInput(record: Obj, at: string) {
  const url = optional(record.url, join(at, 'url'), httpsUrl);
  return { input: relative(record.input, join(at, 'input')), sha256: sha256(record.sha256, join(at, 'sha256')),
    ...(url === undefined ? {} : { url }) };
}
const PIN_FIELDS = ['input', 'sha256'] as const;
function inputRecord(value: Json | undefined, at: string) {
  return pinnedInput(closed(value, at, PIN_FIELDS, ['url']), at);
}
/** The machines that a connector's program is named for. One that is not among a program's has it not. */
export const PROGRAM_SYSTEMS = ['macos-arm64', 'linux-x64'] as const;
const packages = (value: Json, at: string) => unique(list(value, at, (each, i) => string(each, i, /^[a-z0-9][a-z0-9+.-]{1,99}$/u, 'the name of a package of the system')), at);
/**
 * A program that a connector drives and that the release does not carry (externals.<id>.programs.<name>). `systems` says for each
 * machine where it comes from: an archive at an https address, by its SHA-256 (`path` is the program in it), or a program of the
 * machine itself (`at`), which apt has (`apt`) or which the person installs (`from` is where). `when`: only with that answer to a setting.
 */
function program(value: Json, at: string) {
  const record = closed(value, at, ['title', 'systems'], ['when']);
  const title = string(record.title, join(at, 'title'), /^[A-Za-z][A-Za-z0-9 .()-]{0,59}$/u, 'a short name');
  const when = optional(record.when, join(at, 'when'), (v, k) => {
    const rule = closed(v, k, ['setting', 'is']);
    return { setting: parameterName(string(rule.setting, join(k, 'setting')), join(k, 'setting')), is: unique(list(rule.is, join(k, 'is'), word), join(k, 'is')) };
  });
  const systems = map(record.systems!, join(at, 'systems'), (entry, pointer, key) => {
    choices(key, pointer, PROGRAM_SYSTEMS);
    const has = mapping(entry, pointer);
    if (Object.hasOwn(has, 'at')) {
      const own = closed(entry, pointer, ['at'], ['apt', 'from']);
      const file = string(own.at, join(pointer, 'at'), /^(?:\/[A-Za-z0-9_+@-][A-Za-z0-9 _.+@-]*)+$/u, 'an absolute path');
      if ((own.apt === undefined) === (own.from === undefined)) throw new DeclError(pointer, 'says which packages have it, or where the person gets it');
      return { at: file, ...(own.apt !== undefined && { apt: packages(own.apt, join(pointer, 'apt')) }), ...(own.from !== undefined && { from: httpsUrl(own.from, join(pointer, 'from')) }) };
    }
    const pin = closed(entry, pointer, ['url', 'sha256', 'size', 'version', 'path'], ['apt', 'userns', 'min_system']);
    if (typeof pin.size !== 'number' || !Number.isSafeInteger(pin.size) || pin.size < 1) throw new DeclError(join(pointer, 'size'), 'must be a number of bytes');
    if (pin.userns !== undefined && pin.userns !== true) throw new DeclError(join(pointer, 'userns'), 'must be true');
    const url = httpsUrl(pin.url!, join(pointer, 'url'));
    if (!/\.(?:zip|tar\.gz)$/u.test(url)) throw new DeclError(join(pointer, 'url'), 'must name a .zip or a .tar.gz');
    return { url, sha256: sha256(pin.sha256, join(pointer, 'sha256')), size: pin.size, version: string(pin.version, join(pointer, 'version'), /^[0-9][A-Za-z0-9.+-]{0,39}$/u, 'a version'),
      path: string(pin.path, join(pointer, 'path'), /^[A-Za-z0-9][A-Za-z0-9 _.+-]*(?:\/[A-Za-z0-9][A-Za-z0-9 _.+-]*){0,7}$/u, 'a path in the archive'), ...(pin.apt !== undefined && { apt: packages(pin.apt, join(pointer, 'apt')) }), ...(pin.userns === true && { userns: true as const }),
      ...(pin.min_system !== undefined && { min_system: string(pin.min_system, join(pointer, 'min_system'), /^[0-9]{1,3}$/u, 'the first number of a version') }) };
  });
  if (!Object.keys(systems).length) throw new DeclError(join(at, 'systems'), 'must name a machine');
  return { title, systems, ...(when && { when }) };
}
export type ConnectorProgram = ReturnType<typeof program>;
export type ProgramSource = ConnectorProgram['systems'][string];
export type PinnedProgram = Extract<ProgramSource, { url: string }>;
function commitPin(value: Json | undefined, at: string) {
  const record = closed(value, at, [...PIN_FIELDS, 'commit'], ['url']);
  return { ...pinnedInput(record, at), commit: commit(record.commit, join(at, 'commit')) };
}
/** `pins.host` as a bundle in the content store (the original form). */
export type BundleHostPin = ReturnType<typeof commitPin>;
/** `pins.host` as an exact commit and its tree, fetched over HTTPS by Kitchen into a private repository of the agent. */
export type GitHostPin = { git: string; commit: string; tree: string };
export type PrebuiltHostPin = BundleHostPin & { tree_sha256: string };
/**
 * A release of the Host as npm has it, which looks after itself (src/kitchen/host-agent.ts): `input` is the list of the parts it
 * is put together from (src/kitchen/assemble.ts), `tree_sha256` the digest of the result, and `commit` its source's, for people.
 * `packed`: a build of the template's own, which no registry has. `input` is then the release itself as a package of Kitchen's
 * (src/kitchen/store.ts), laid out as npm lays one out, and its `version` names this build alone (0.33.0-memory.14).
 */
export type NpmHostPin = PrebuiltHostPin & { version: string; packed?: true };
export type HostPin = BundleHostPin | GitHostPin | PrebuiltHostPin;
export const isNpmHost = (pin: HostPin | undefined): pin is NpmHostPin => !!pin && Object.hasOwn(pin, 'version');
export const isPackedHost = (pin: HostPin | undefined): pin is NpmHostPin & { packed: true } => isNpmHost(pin) && pin.packed === true;
export const isPrebuilt = (pin: HostPin | undefined): pin is PrebuiltHostPin => !!pin && Object.hasOwn(pin, 'tree_sha256') && !isNpmHost(pin);
/** The connectors of an npm Host: one tree, put together from the list `input` as the Host is. */
export type ConnectorsPin = { input: string; sha256: string; tree_sha256: string };
export const isGitHost = (pin: HostPin): pin is GitHostPin => Object.hasOwn(pin, 'git');
const OBJECT_ID = /^[0-9a-f]{40}$/u;
function objectId(value: Json | undefined, at: string, what: string): string {
  if (typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value))
    throw new DeclError(at, 'a SHA-256 ' + what + ' id is not supported: the Git form takes only SHA-1 ids (40 lowercase hex digits), as the engine, lock and pinned Cook do');
  const text = string(value, at, OBJECT_ID, 'a full SHA-1 ' + what + ' id (40 lowercase hex digits; no ranges, tags or "latest")');
  if (/^0+$/u.test(text)) throw new DeclError(at, 'must not be the all-zero ' + what);
  return text;
}
/**
 * A Cook `pins.host` takes one of two forms, never both: the bundle form `{input, sha256, commit, url?}`, or the Git form
 * `{git, commit, tree}`, where `git` is an https URL. A Git-form commit and tree are SHA-1 ids (40 hex): the engine,
 * lock and pinned Cook take SHA-1 commits only, so a SHA-256 id is refused here rather than at build.
 */
function hostPin(value: Json | undefined, at: string): BundleHostPin | GitHostPin {
  const record = mapping(value, at);
  if (!Object.hasOwn(record, 'git')) return commitPin(value, at);
  for (const key of [...PIN_FIELDS, 'url']) if (Object.hasOwn(record, key))
    throw new DeclError(join(at, key), 'not with pins.host.git: the Git form {git, commit, tree} excludes the bundle form {input, sha256, url}');
  const git = closed(record, at, ['git', 'commit', 'tree']);
  const pin = { git: httpsUrl(git.git!, join(at, 'git')), commit: objectId(git.commit, join(at, 'commit'), 'commit'),
    tree: objectId(git.tree, join(at, 'tree'), 'tree') };
  return pin;
}
function pinsOf(value: Json | undefined) {
  const host = mapping(value, 'pins').host;
  const prebuilt = host && typeof host === 'object' && Object.hasOwn(host, 'tree_sha256');
  // Kitchen runs on Bun (pins.bun). Node is needed only by the Git form, whose Cook adapter runs Kitchen's archive
  // reader on Node (src/pylike/tarfile.ts): a prebuilt release may leave pins.node out.
  const top = closed(value, 'pins', prebuilt ? ['bun', 'host'] : ['node', 'bun', 'cook', 'host', 'packages'], prebuilt ? ['node', 'python', 'connectors'] : ['python']);
  const python = optional(top.python, 'pins.python', pythonPin);
  const node: NodePin | undefined = top.node === undefined ? undefined : nodePin(top.node);
  const engines = { ...(node === undefined ? {} : { node }), bun: bunPin(top.bun), ...(python === undefined ? {} : { python }) };
  if (prebuilt) {
    const pin = closed(host, 'pins.host', [...PIN_FIELDS, 'commit', 'tree_sha256'], ['version', 'packed']);
    if (pin.packed !== undefined && pin.packed !== true) throw new DeclError('pins.host.packed', 'must be true');
    const packed = pin.packed === true;
    const version = optional(pin.version, 'pins.host.version', packed ? (v, at) => string(v, at, /^(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}-[a-z]+\.(?:0|[1-9][0-9]*)$/u, 'a version of a build of its own, as 1.2.3-name.4') : exactVersion);
    if (packed && version === undefined) throw new DeclError('pins.host.version', 'required for a packed Host');
    const connectors = optional(top.connectors, 'pins.connectors', (value, at): ConnectorsPin => {
      if (version === undefined) throw new DeclError(at, 'needs pins.host.version');
      if (packed) throw new DeclError(at, 'a packed Host has its connectors in the shared packages');
      const tree = closed(value, at, [...PIN_FIELDS, 'tree_sha256']);
      return { ...pinnedInput(tree, at), tree_sha256: sha256(tree.tree_sha256, join(at, 'tree_sha256')) };
    });
    const result: typeof engines & { host: PrebuiltHostPin | NpmHostPin; connectors?: ConnectorsPin; cook?: never; packages?: never } = {
      ...engines, host: { ...pinnedInput(pin, 'pins.host'), commit: commit(pin.commit, 'pins.host.commit'),
        tree_sha256: sha256(pin.tree_sha256, 'pins.host.tree_sha256'), ...(version !== undefined && { version }), ...(packed && { packed: true as const }) }, ...(connectors && { connectors }),
    };
    return result;
  }
  const npmNames = new Set<string>();
  const packages = map(top.packages!, 'pins.packages', (entry, at, key) => {
    string(key, at, PACKAGE_KEY, 'a package key');
    const framework = key === 'agent-framework';
    const fields = [...PIN_FIELDS, 'name', 'version'];
    const record = closed(entry, at, fields, ['url', 'commit']);
    const name = string(record.name, join(at, 'name'), NPM_NAME, 'an npm package name');
    if (framework && name !== '@animalabs/agent-framework') throw new DeclError(join(at, 'name'), 'must name the required framework');
    if (npmNames.has(name)) throw new DeclError(join(at, 'name'), 'declared twice');
    npmNames.add(name);
    const revision = optional(record.commit, join(at, 'commit'), commit);
    return { ...pinnedInput(record, at), name, version: exactVersion(record.version, join(at, 'version')),
      ...(revision === undefined ? {} : { commit: revision }) };
  });
  if (!Object.hasOwn(packages, 'agent-framework')) throw new DeclError('pins.packages.agent-framework', 'missing key');
  const result: typeof engines & { cook: ReturnType<typeof commitPin>; host: BundleHostPin | GitHostPin; packages: typeof packages; connectors?: never } = {
    ...engines, cook: commitPin(top.cook, 'pins.cook'), host: hostPin(top.host, 'pins.host'), packages,
  };
  return result;
}

/**
 * Node and Bun come in one of two forms. The pinned form names exact bytes: `pins.node: {version, sha256}` and
 * `pins.bun: {input, sha256, version, url?}` (a Bun input of the template). The system form `{min_version}` takes the
 * machine's own Node and Bun at that version or newer (src/kitchen/system-tools.ts). Bun is `tools.bun`, by default
 * the first `bun` on PATH; it runs the Host, and the kitchen launcher runs Kitchen on the machine's Bun. Node, where
 * declared, runs the Git form's Cook adapter (the Node running Kitchen, else the first `node` on PATH).
 */
export type SystemEngine = { min_version: string };
export type NodePin = ReturnType<typeof nodePin>;
export type BunPin = ReturnType<typeof bunPin>;
export const isSystemEngine = <T extends object>(pin: T | SystemEngine): pin is SystemEngine => Object.hasOwn(pin, 'min_version');
function systemEngine(value: Json | undefined, at: string): SystemEngine {
  return { min_version: exactVersion(closed(value, at, ['min_version']).min_version, join(at, 'min_version')) };
}
function nodePin(value: Json | undefined): { version: string; sha256: string } | SystemEngine {
  if (Object.hasOwn(mapping(value, 'pins.node'), 'min_version')) return systemEngine(value, 'pins.node');
  const node = closed(value, 'pins.node', ['version', 'sha256']);
  if (node.version !== NODE_VERSION) throw new DeclError('pins.node.version', 'must be the qualified Node ' + NODE_VERSION);
  return { version: NODE_VERSION, sha256: sha256(node.sha256, 'pins.node.sha256') };
}
function bunPin(value: Json | undefined) {
  if (Object.hasOwn(mapping(value, 'pins.bun'), 'min_version')) return systemEngine(value, 'pins.bun');
  const bun = closed(value, 'pins.bun', [...PIN_FIELDS, 'version'], ['url']);
  return { ...pinnedInput(bun, 'pins.bun'), version: exactVersion(bun.version, 'pins.bun.version') };
}

/**
 * `pins.python: {min_version, tags}`: the machine's own CPython, at `min_version` or newer and with one of the CPython
 * wheel tags (`cp312`) the shared packages ship wheels for. It is `tools.python`, by default the first python3.M (for each
 * tag) or python3 on PATH; it must be root-controlled, because the kitchen-store helper builds the shared venv with it
 * (src/kitchen/python-venv.ts).
 */
export type PythonPin = { min_version: string; tags: string[] };
function pythonPin(value: Json, at: string): PythonPin {
  const record = closed(value, at, ['min_version', 'tags']);
  const tags = record.tags;
  if (!Array.isArray(tags) || !tags.length || tags.length > 8 || new Set(tags).size !== tags.length)
    throw new DeclError(join(at, 'tags'), 'must be a list of distinct CPython wheel tags');
  return { min_version: exactVersion(record.min_version, join(at, 'min_version')),
    tags: tags.map((tag, i) => string(tag, join(join(at, 'tags'), String(i)), /^cp3[0-9]{1,2}$/u, 'a CPython wheel tag such as cp312')) };
}

function exactVersion(value: Json | undefined, at: string): string {
  return string(value, at, /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/u, 'an exact x.y.z version');
}

export const CLI_NAMES = ['codex'] as const;
export type CliName = typeof CLI_NAMES[number];
export type CliPin = { version: string; sha256: string };
export type CliPolicy = {
  source: 'auto' | 'system' | 'pinned';
  min_version?: string;
  pin?: (CliPin & { input?: string; url?: string }) | { track: 'latest' };
};
export type CliPins = Partial<Record<CliName, CliPin>>;
type CliPolicies = Partial<Record<CliName, CliPolicy>>;

/** The machine's own CLI archive, as npm names it. */
export const CLI_PLATFORM = MAC ? 'darwin-arm64' : 'linux-x64';
/** A template that runs on several systems gives the archive's SHA-256 for each: {"linux-x64": …, "darwin-arm64": …}. */
function cliSha256(value: Json | undefined, at: string): string {
  if (typeof value === 'string' || value === undefined || value === null) return sha256(value, at);
  const each = closed(value, at, [], ['linux-x64', 'darwin-arm64']);
  for (const [platform, digest] of Object.entries(each)) sha256(digest, join(at, platform));
  if (each[CLI_PLATFORM] === undefined) throw new DeclError(at, 'names no archive for ' + CLI_PLATFORM);
  return sha256(each[CLI_PLATFORM], join(at, CLI_PLATFORM));
}
function cliPin(value: Json, at: string, allowTransport = false) {
  const record = closed(value, at, ['version', 'sha256'], allowTransport ? ['input', 'url'] : []);
  const input = optional(record.input, join(at, 'input'), relative);
  const url = optional(record.url, join(at, 'url'), httpsUrl);
  return { version: string(record.version, join(at, 'version'), exactCliVersion, 'an exact x.y.z CLI version'), sha256: allowTransport ? cliSha256(record.sha256, join(at, 'sha256')) : sha256(record.sha256, join(at, 'sha256')),
    ...(input === undefined ? {} : { input }), ...(url === undefined ? {} : { url }) };
}
function cliTable<T>(value: Json, at: string, read: (v: Json, pointer: string) => T): Partial<Record<CliName, T>> {
  const record = closed(value, at, [], CLI_NAMES);
  return Object.fromEntries(CLI_NAMES.flatMap(name => record[name] === undefined ? [] : [[name, read(record[name], join(at, name))]]));
}
function cliPolicy(value: Json, at: string): CliPolicy {
  const record = closed(value, at, ['source'], ['min_version', 'pin']);
  const source = choices(record.source, join(at, 'source'), ['auto', 'system', 'pinned']);
  const min_version = optional(record.min_version, join(at, 'min_version'), (v, at) => string(v, at, exactCliVersion, 'an exact x.y.z CLI version'));
  const pin = optional(record.pin, join(at, 'pin'), (value, at) => Object.hasOwn(mapping(value, at), 'track')
    ? { track: choices(closed(value, at, ['track']).track, join(at, 'track'), ['latest']) }
    : cliPin(value, at, true));
  if (source === 'auto' && !min_version) throw new DeclError(join(at, 'min_version'), 'required for auto');
  if (source !== 'system' && !pin) throw new DeclError(join(at, 'pin'), 'required for pinned and auto');
  if (source === 'system' && pin) throw new DeclError(join(at, 'pin'), 'not allowed for system');
  return { source, ...(min_version && { min_version }), ...(pin && { pin }) };
}

function stateKey(value: Json | undefined, at: string): string {
  if (typeof value === 'string' && (RESERVED_STATE.has(value) || value.startsWith('codex-home-'))) throw new DeclError(at, 'reserved state key');
  return string(value, at, STATE_KEY, 'a state key matching ' + STATE_KEY.source);
}
function frozenPaths(value: Json, at: string): string[] {
  if (Array.isArray(value) && value.length > 64) throw new DeclError(at, 'at most 64 entries are allowed');
  const seen: string[] = [];
  return list(value, at, (entry, pointer) => {
    const text = string(entry, pointer);
    const bare = relative(text.endsWith('/') ? text.slice(0, -1) : text, pointer);
    if (seen.some(other => overlap(bare, other))) throw new DeclError(pointer, 'a frozen path duplicates or overlaps another');
    seen.push(bare);
    return text;
  });
}

function resource(value: Json, at: string, key: string, storedPython: boolean) {
  stateKey(key, at);
  const kind = choices(mapping(value, at).kind, join(at, 'kind'), ['git', 'empty']);
  const record = closed(value, at, kind === 'git' ? ['kind', 'seed'] : ['kind'], kind === 'git' ? ['frozen', 'init', 'first_note'] : ['frozen']);
  const frozen = optional(record.frozen, join(at, 'frozen'), frozenPaths);
  const fields = frozen === undefined ? {} : { frozen };
  if (kind !== 'git') return { ...fields, kind };
  const init = optional(record.init, join(at, 'init'), (v, p) => stateInit(v, p, storedPython));
  // A file added to a new resource only, in a commit after the seed's, with one setting in place of every `{}`.
  const first_note = optional(record.first_note, join(at, 'first_note'), (v, p) => {
    const note = closed(v, p, ['path', 'parameter', 'lines']);
    return { path: relative(note.path!, join(p, 'path')), parameter: parameterName(note.parameter as string, join(p, 'parameter')),
      lines: list(note.lines!, join(p, 'lines'), (line, q) => string(line, q, /^[ -~]{0,400}$/u, 'a line of at most 400 printable ASCII characters')) };
  });
  return { ...fields, kind, seed: commitPin(record.seed, join(at, 'seed')), ...(init === undefined ? {} : { init }), ...(first_note === undefined ? {} : { first_note }) };
}
/**
 * `init: {okfy: {runtime, venv, command, sha256, commit}}`: the pinned OKFy CLI mints the pack's bundle_uid at the
 * first prepare of a fresh target only (src/kitchen/okfy-init.ts). `runtime` is a root-maintained package tree with
 * python/venv.json; `command` (the console script, run by the venv's interpreter) lies inside it; `venv` is the venv the
 * kitchen-store helper built for that tree from the machine's Python; `sha256` is the digest of the whole tree's
 * canonical manifest; `commit` is the source commit, recorded, not verified.
 */
function stateInit(value: Json, at: string, storedPython: boolean) {
  const record = closed(value, at, ['okfy']);
  const pointer = join(at, 'okfy'), pin = closed(record.okfy, pointer, ['runtime', storedPython ? 'python' : 'venv', 'command', 'sha256', 'commit']);
  const runtime = absolute(pin.runtime, join(pointer, 'runtime'));
  const command = absolute(pin.command, join(pointer, 'command'));
  if (!command.startsWith(runtime + '/')) throw new DeclError(join(pointer, 'command'), 'must lie inside the runtime');
  const fields = { runtime, command, sha256: sha256(pin.sha256, join(pointer, 'sha256')), commit: commit(pin.commit, join(pointer, 'commit')) };
  // Older releases stored their interpreter inside the package. Preserve the
  // original field for the byte-for-byte policy check, only on retained inputs.
  if (storedPython) {
    const python = absolute(pin.python, join(pointer, 'python'));
    if (!python.startsWith(runtime + '/')) throw new DeclError(join(pointer, 'python'), 'must lie inside the runtime');
    return { okfy: { ...fields, python } };
  }
  const venv = absolute(pin.venv, join(pointer, 'venv'));
  if (venv === runtime || venv.startsWith(runtime + '/') || runtime.startsWith(venv + '/')) throw new DeclError(join(pointer, 'venv'), 'must lie outside the runtime');
  return { okfy: { ...fields, venv } };
}

const word = (value: Json | undefined, at: string) => string(value, at, WORD, 'a word matching ' + WORD.source);
const parameterName = (value: string, at: string) => string(value, at, PARAMETER_NAME, 'a parameter name matching ' + PARAMETER_NAME.source);
/** The Host modules that have settings of their own in the recipe, and that a toggle turns on and off whole. */
const MODULES = ['webui', 'workspace', 'fetch', 'heartbeat', 'retrieval', 'instructions'] as const;
const PARAMETER_KINDS = ['word', 'text', 'title', 'sha256', 'integer', 'port', 'optional_id', 'toggle', 'tools'] as const;
function parameterValue(value: Json, at: string, kind: (typeof PARAMETER_KINDS)[number]): string {
  switch (kind) {
    case 'toggle': return choices(value, at, ['on', 'off'] as const);
    // An account's number at a service, kept as text: Discord's have up to 20 digits, more than a number holds exactly.
    case 'optional_id': return value === 'off' ? value : string(value, at, /^[1-9][0-9]{0,19}$/u, 'a positive whole number of at most 20 digits');
    case 'integer': {
      const n = string(value, at, /^[1-9][0-9]{0,15}$/u, 'a positive integer');
      if (!Number.isSafeInteger(Number(n))) throw new DeclError(at, 'outside the supported integer range');
      return n;
    }
    // A port that an ordinary account may listen on.
    case 'port': {
      const n = parameterValue(value, at, 'integer');
      if (Number(n) < 1024 || Number(n) > 65535) throw new DeclError(at, 'a port is a number from 1024 to 65535');
      return n;
    }
    case 'word': return word(value, at);
    case 'text': return string(value, at, /^[ -~]{0,1024}$/u, 'at most 1024 printable ASCII characters');
    // A name in any script: letters, marks, digits, single spaces and . _ ' ’ -, starting with a letter or a digit.
    case 'title': return string(value, at, /^(?=.{1,64}$)[\p{L}\p{N}][\p{L}\p{M}\p{N}._'’-]*(?: [\p{L}\p{M}\p{N}._'’-]+)*$/u, 'a name of at most 64 letters, digits, spaces and . _ \' -');
    case 'sha256': return sha256(value, at);
    // The single tools that the agent goes without, by their full names as the Host has them.
    case 'tools': {
      const names = value === 'none' ? [] : string(value, at).split(',').map(each => string(each.trim(), at, TOOL_NAME, 'none, or the full names of tools with commas between them'));
      return toolList(unique(names, at));
    }
  }
}
const TOOL_NAME = /^[A-Za-z0-9_-]{1,128}$/u;
/** The names in a setting of kind `tools`, and the setting for a list of names. */
export const toolNames = (value: string | undefined): string[] => value === undefined || value === 'none' ? [] : value.split(',').map(each => each.trim());
export const toolList = (names: readonly string[]): string => names.join(', ') || 'none';
/**
 * The setting of an earlier template that this one takes the place of: an update gives the agent a share of its number, in percent, or
 * the answer that says what the agent did then. A share of 100 is the number itself, which an older template gets back on the way back.
 */
function formerSetting(value: Json, at: string, kind: (typeof PARAMETER_KINDS)[number]) {
  const record = closed(value, at, ['setting'], ['percent', 'answer']);
  const setting = parameterName(string(record.setting, join(at, 'setting')), join(at, 'setting'));
  const percent = optional(record.percent, join(at, 'percent'), (v, k) => {
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1 || v > 100) throw new DeclError(k, 'a percent is a whole number from 1 to 100');
    return v;
  });
  const answer = optional(record.answer, join(at, 'answer'), (v, k) => parameterValue(v, k, kind));
  if ((percent === undefined) === (answer === undefined)) throw new DeclError(at, 'takes a percent or an answer');
  if (percent !== undefined && kind !== 'integer') throw new DeclError(at, 'a percent belongs to an integer');
  return { setting, ...(percent !== undefined && { percent }), ...(answer !== undefined && { answer }) };
}
function parameter(value: Json, at: string, key: string) {
  parameterName(key, at);
  const record = closed(value, at, ['kind'], ['default', 'connector', 'module', 'needs', 'from']);
  const kind = choices(record.kind, join(at, 'kind'), PARAMETER_KINDS);
  const connector = optional(record.connector, join(at, 'connector'), (v, k) => word(v,k));
  if (connector && (kind !== 'optional_id' && kind !== 'toggle'))
    throw new DeclError(at, 'an optional connector takes a toggle or an optional numeric ID');
  const module = optional(record.module, join(at, 'module'), (v, k) => choices(v, k, MODULES));
  if (module && (kind !== 'toggle' || connector)) throw new DeclError(at, 'a Host module takes a toggle of its own');
  // Something that works only with another toggle on, or a word that means something only then.
  const needs = optional(record.needs, join(at, 'needs'), (v, k) => parameterName(string(v, k), k));
  if (needs && kind !== 'toggle' && kind !== 'word') throw new DeclError(at, 'only a toggle or a word needs another one');
  const from = optional(record.from, join(at, 'from'), (v, k) => formerSetting(v, k, kind));
  return { kind, ...(connector && { connector }), ...(module && { module }), ...(needs && { needs }), ...(from && { from }),
    ...(record.default === undefined ? {} : { default: parameterValue(record.default, join(at, 'default'), kind) }) };
}

function binding(value: Json, at: string) {
  const record = closed(value, at, ['at', 'value'], ['map', 'filename', 'folder', 'text']);
  const pointer = string(record.at, join(at, 'at'), /^(?:\/(?:[^~/]|~[01])*)*$/u, 'a JSON pointer');
  const source = string(record.value, join(at, 'value'));
  const external = /^externals\.(.+?)\.(?:command|script|programs\.[a-z][a-z0-9-]{0,31})$/u.exec(source);
  if (!['name', 'agent.provider', 'agent.model', 'agent.model_limit', 'paths.data_dir'].includes(source)) {
    if (source.startsWith('state.')) stateKey(source.slice('state.'.length), join(at, 'value'));
    else if (source.startsWith('parameters.')) parameterName(source.slice('parameters.'.length), join(at, 'value'));
    else if (!external || !external_name(external[1]!)) throw new DeclError(join(at, 'value'), 'not a declaration binding source');
  }
  const table = optional(record.map, join(at, 'map'), (v,k) => mapping(v,k));
  if (table && (!source.startsWith('parameters.') || !Object.keys(table).length ||
      Object.values(table).some(v => !['boolean','number','string'].includes(typeof v))))
    throw new DeclError(at, 'a parameter map must list scalar replacements');
  const filename = optional(record.filename, join(at, 'filename'), (v,k) => string(v,k,/^[A-Za-z0-9][A-Za-z0-9_.-]*$/u,'a file name'));
  // A folder that prepare makes there, for files that the agent and a connector hand each other.
  const folder = optional(record.folder, join(at, 'folder'), (v,k) => string(v,k,/^[A-Za-z0-9][A-Za-z0-9_.-]*$/u,'a folder name'));
  if ((filename || folder) && source !== 'paths.data_dir') throw new DeclError(at, (filename ? 'filename' : 'folder') + ' requires paths.data_dir');
  if (filename && folder) throw new DeclError(at, 'takes a filename or a folder, not both');
  // Words around the value, which stands where {} is: the name of the agent in its system prompt.
  const text = optional(record.text, join(at, 'text'), (v,k) => {
    const words = string(v, k);
    if (words.split('{}').length !== 2 || words.length > 16_384) throw new DeclError(k, 'must hold {} once, in at most 16384 characters');
    return words;
  });
  if (text !== undefined && (table || filename || folder)) throw new DeclError(at, 'text stands alone, without map, filename or folder');
  return { at: pointer, value: source, ...(table && { map: table }), ...(filename && { filename }), ...(folder && { folder }), ...(text !== undefined && { text }) };
}
function secretName(value: Json, at: string) {
  const name = string(value, at, SECRET_NAME, 'a logical secret name matching ' + SECRET_NAME.source);
  if (RESERVED_SECRET.has(name) || (!retiring && UNSET_RESERVED.has(name)) || RESERVED_SECRET_PREFIX.test(name)) throw new DeclError(at, 'reserved secret name');
  return name;
}
/**
 * Per recipe server, the secrets it receives at start (names only). `files` binds a secret to the environment name that
 * receives the path of a private file the engine writes from it (its `secret_files`); only a declared external stdio
 * server takes files. `token` names the secret a websocket (url) server's recipe `token` references as `${NAME}`; it is
 * delivered to the Host's environment directly. Every secret and environment name is declared once.
 */
function connectorSecrets(value: Json, at: string, externals: Record<string, unknown>) {
  const seen = new Set<string>();
  // Errors point at the record and name the field in words: a pointer ending in `.secret` or `.token` followed by a
  // colon reads as a credential assignment, and the receipt would be withheld whole.
  const once = (value: Json | undefined, pointer: string, field: string) => {
    let name: string;
    try { name = secretName(value ?? null, pointer); }
    catch (error) { throw error instanceof DeclError ? new DeclError(pointer, 'the ' + field + ' name is not usable (' + error.detail + ')') : error; }
    // A token and a file's path both go into the Host's environment: never under a name the Host passes to every
    // stdio child or reads itself (the file's secret name goes only to the engine, which writes the file).
    if (field !== 'secret' && hostOwned(name))
      throw new DeclError(pointer, 'the ' + field + ' name is one the Host passes to every connector or reads itself');
    if (seen.has(name)) throw new DeclError(pointer, 'each connector secret and environment name is declared once');
    seen.add(name);
    return name;
  };
  return map(value, at, (entry, pointer, key) => {
    if (!external_name(key)) throw new DeclError(pointer, 'must be a recipe server name');
    const record = closed(entry, pointer, [], ['files', 'token']);
    const external = Object.hasOwn(externals, key);
    const files = optional(record.files, join(pointer, 'files'), (v, at) => list(v, at, (item, p) => {
      const file = closed(item, p, ['secret', 'env']);
      return { secret: once(file.secret, p, 'secret'), env: once(file.env, p, 'env') };
    }));
    const token = optional(record.token, pointer, (v, p) => once(v, p, 'token'));
    if (!files?.length && token === undefined) throw new DeclError(pointer, 'declare files or a token');
    if (files && !external) throw new DeclError(join(pointer, 'files'), 'secret files go only to a declared external server');
    if (token !== undefined && external) throw new DeclError(pointer, 'a token goes only to a websocket server, not a declared external');
    return { ...(files && { files }), ...(token !== undefined && { token }) };
  });
}
export type ConnectorSecrets = ReturnType<typeof connectorSecrets>;
/**
 * Per Host module, its user name and the password that Kitchen makes for it (its name only): the recipe holds them in the
 * module's `basicAuth`, the password as `${NAME}`, and it is delivered to the Host's environment directly.
 */
function moduleSecrets(value: Json, at: string) {
  return map(value, at, (entry, pointer, key) => {
    choices(key, pointer, MODULES);
    // As above: the field is named in words, or the receipt would take the pointer for a credential.
    const record = closed(entry, pointer, ['username', 'password']);
    let name: string;
    try { name = secretName(record.password!, pointer); }
    catch (error) { throw error instanceof DeclError ? new DeclError(pointer, 'the name of its secret is not usable (' + error.detail + ')') : error; }
    if (hostOwned(name)) throw new DeclError(pointer, 'the name of its secret is one the Host passes to every connector or reads itself');
    return { username: word(record.username, join(pointer, 'username')), password: name };
  });
}
export type ModuleSecrets = ReturnType<typeof moduleSecrets>;
type SecretRoutes = { agent: { secrets?: readonly string[] }; connector_secrets?: ConnectorSecrets; module_secrets?: ModuleSecrets };
/** File bindings in declaration order, as the engine's `secret_files` records. */
export const secretFiles = (decl: SecretRoutes) =>
  Object.values(decl.connector_secrets ?? {}).flatMap(entry => (entry.files ?? []).map(({ secret, env }) => ({ secret, env })));
/** The names of the passwords that Kitchen makes itself: nobody is asked for one. */
export const madeSecretNames = (decl: Pick<SecretRoutes, 'module_secrets'>): string[] => Object.values(decl.module_secrets ?? {}).map(entry => entry.password);
/** Names delivered to the unit environment directly: the agent's, then each websocket server's token, then each module's password. */
export const directSecretNames = (decl: SecretRoutes): string[] => [...(decl.agent.secrets ?? []),
  ...Object.values(decl.connector_secrets ?? {}).flatMap(entry => entry.token === undefined ? [] : [entry.token]), ...madeSecretNames(decl)];
/** Every name the operator's secrets source holds. */
export const secretNames = (decl: SecretRoutes): string[] => [...directSecretNames(decl), ...secretFiles(decl).map(file => file.secret)];
/** Names whose values become file contents and so may span lines. */
export const fileSecretNames = (decl: SecretRoutes): string[] => secretFiles(decl).map(file => file.secret);

/** The openai-codex Gate inputs (connectome-host 0d316aaa src/index.ts:966, src/codex-subscription-adapter.ts:387-396). */
export const GATE_INPUTS = ['CODEX_GATE_TOKEN', 'CODEX_BASE_URL'] as const;
/** The same for Claude models: the Host takes the token only with an address, and then uses no other Anthropic credential (src/claude-gate.ts). */
export const CLAUDE_GATE_INPUTS = ['CLAUDE_GATE_TOKEN', 'CLAUDE_GATE_URL'] as const;
/** The agent gets at its model through a gateway of the person's own, which has the accounts. */
export const isGateway = (route: { secrets?: readonly string[] }): boolean => ['CODEX_GATE_TOKEN', 'CLAUDE_GATE_TOKEN'].some(name => route.secrets?.includes(name));
/** What is wrong with a gateway's address. Its token may never go to a maker of models itself. */
export function gatewayFault(name: string, value: string): string | undefined {
  if (!hostPresent(value)) return 'Nothing arrived.';
  const claude = name === 'CLAUDE_GATE_URL';
  if (!routeAddress(value)) return 'That is not a plain web address, like https://gate.example.com/' + (claude ? 'anthropic' : 'codex') + '.';
  const url = new URL(value);
  if (/(?:^|\.)(?:anthropic\.com|claude\.com|claude\.ai|openai\.com|chatgpt\.com)\.?$/iu.test(url.hostname)) return url.hostname + ' is no gateway, and the token of one must not go there.';
  // The Host adds /v1/messages.
  if (claude && /\/v1\/*$/u.test(url.pathname)) return 'Leave out the /v1 at its end: the agent adds that itself.';
  return undefined;
}
type ValueRoutes = { agent: { provider: string; secrets?: readonly string[] }; connector_secrets?: ConnectorSecrets };
/** The selected route is the Codex Gate beside connector secrets: both Gate inputs declared (validateResolvedDeclaration). */
export const gateRoute = (decl: ValueRoutes): boolean => decl.connector_secrets !== undefined &&
  decl.agent.provider === 'openai-codex' && GATE_INPUTS.every(name => decl.agent.secrets?.includes(name));
/**
 * The pinned Host's own presence test for a Gate input: codexGateAuth reads `env.CODEX_GATE_TOKEN?.trim()` and
 * `env.CODEX_BASE_URL?.trim()` and treats a falsy result as absent (connectome-host 0d316aaa
 * src/codex-subscription-adapter.ts:387-390). With the token absent it returns undefined and the Host builds the local
 * Codex app-server login instead (src/index.ts:966-977, codex-subscription-adapter.ts:409-410): another provider.
 * String.prototype.trim is the same predicate here (ECMAScript WhiteSpace and LineTerminator).
 */
export const hostPresent = (value: string): boolean => value.trim() !== '';
/**
 * Whether an `Authorization: Bearer` header carries a token as configured: printable ASCII with no space at either end.
 * The pinned framework's own predicate (agent-framework aa134e75 src/mcpl/protocol-family.ts:833-835), which refuses a
 * header-mode static token outside it (:717-722) and refuses the dial (src/mcpl/transport.ts:735-738).
 */
export const headerCarries = (value: string): boolean => /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/u.test(value);
/**
 * Per bound name, what Kitchen checks of its value beyond usability, at plan/prepare/start and in the installed
 * environment check (`connectome verify --local`, which every unit start runs before the Host): on the Gate route beside
 * connector secrets, each Gate input is present as the pinned Host reads it, so the Host never falls back to local Codex,
 * and the base URL is a route address; and each connector token is one a header carries.
 */
export function secretValueRules(decl: ValueRoutes): ValueRules {
  const rules = new Map<string, (value: string) => boolean>();
  const names = decl.agent.secrets ?? [];
  if (gateRoute(decl) || names.includes('CLAUDE_GATE_TOKEN'))
    for (const name of [...GATE_INPUTS, ...CLAUDE_GATE_INPUTS]) if (names.includes(name)) rules.set(name, name.endsWith('_URL') ? value => gatewayFault(name, value) === undefined : hostPresent);
  for (const entry of Object.values(decl.connector_secrets ?? {})) if (entry.token !== undefined) rules.set(entry.token, headerCarries);
  return rules;
}

function pluginRecord(value: Json, resources: Record<string, unknown>, at = 'plugin') {
  const record = closed(value, at, [...PIN_FIELDS, 'capabilities'], ['url', 'config', 'readback', 'milestone']);
  const capabilities = unique(list(record.capabilities, join(at, 'capabilities'),
    (entry, pointer) => choices(entry, pointer, ['check', 'state', 'milestone', 'switch_preflight', 'host_admission'])), join(at, 'capabilities'));
  if (capabilities.length === 0) throw new DeclError(join(at, 'capabilities'), 'must not be empty');
  const readsState = capabilities.includes('state') || capabilities.includes('milestone');
  if (!readsState && record.readback !== undefined) throw new DeclError(join(at, 'readback'), 'requires state or milestone capability');
  if (!readsState && record.milestone !== undefined) throw new DeclError(join(at, 'milestone'), 'requires state or milestone capability');
  const readback = optional(record.readback, join(at, 'readback'), (entries, pointer) => unique(list(entries, pointer, (entry, item) => {
    if (entry === 'data_dir') return entry;
    const key = stateKey(entry, item);
    if (!Object.hasOwn(resources, key)) throw new DeclError(item, 'must name a declared state resource or data_dir');
    return key;
  }), pointer));
  if (readsState && !readback?.length) throw new DeclError(join(at, 'readback'), 'a non-empty list is required for state or milestone');
  const milestone = optional(record.milestone, join(at, 'milestone'), word);
  if (capabilities.includes('milestone') && milestone === undefined) throw new DeclError(join(at, 'milestone'), 'required for milestone capability');
  const config = optional(record.config, join(at, 'config'), mapping);
  return { ...pinnedInput(record, at), capabilities, ...(config === undefined ? {} : { config }),
    ...(readback === undefined ? {} : { readback }), ...(milestone === undefined ? {} : { milestone }) };
}

function checkPathLayout(home: string, paths: ReturnType<typeof pathsOf>, inputsDir: string) {
  const separate: [string, string][] = [
    ['paths.base', paths.base], ['paths.unit_dir', paths.unit_dir], ['paths.secrets_file', path.posix.dirname(paths.secrets_file)],
    ['paths.data_dir', paths.data_dir], ['paths.state', paths.state], ['inputs.dir', inputsDir],
    ...Object.entries(paths.resources ?? {}).map(([key, dir]): [string, string] => ['paths.resources.' + key, dir]),
  ];
  // Root is a direct child of base, and so is a resource of state unless paths.resources places it. Disjoint parents then prove
  // all cross-group pairs disjoint as well; valid, distinct state keys also give disjoint siblings.
  for (const [at, dir] of separate) if (dir === home || !within(dir, home)) throw new DeclError(at, 'must lie strictly inside home');
  for (const [i, [at, dir]] of separate.entries()) {
    const conflict = separate.slice(0, i).find(([, other]) => overlap(dir, other));
    if (conflict) throw new DeclError(at, 'must be separate from ' + conflict[0]);
  }
}
function pathsOf(value: Json | undefined, home: string, name: string) {
  const record = closed(value, 'paths', ['base', 'root', 'unit_dir', 'secrets_file'], ['data_dir', 'state', 'resources']);
  const base = absolute(record.base, 'paths.base');
  const root = absolute(record.root, 'paths.root');
  if (root !== base + '/' + name) throw new DeclError('paths.root', 'must be paths.base + "/" + name');
  return { base, root, unit_dir: absolute(record.unit_dir, 'paths.unit_dir'), secrets_file: absolute(record.secrets_file, 'paths.secrets_file'),
    data_dir: optional(record.data_dir, 'paths.data_dir', absolute) ?? home + '/.local/state/connectome/' + name,
    state: optional(record.state, 'paths.state', absolute) ?? home + '/.local/share/connectome-state/' + name,
    // Where a state resource is when not at <paths.state>/<key>: an agent's memory, at a place its person looks at.
    ...(record.resources === undefined ? {} : { resources: map(record.resources, 'paths.resources', (entry, at, key) => {
      stateKey(key, at);
      return absolute(entry, at);
    }) }) };
}
/** Where the state resource `key` of this agent is. */
export const resourcePath = (decl: { paths: { state: string; resources?: Record<string, string> } }, key: string): string =>
  decl.paths.resources && Object.hasOwn(decl.paths.resources, key) ? decl.paths.resources[key]! : decl.paths.state + '/' + key;

export const TOOL_DEFAULTS = {
  // launchctl on macOS: the guard answers the same calls with it (src/io/launchd.ts).
  systemctl: MAC ? '/bin/launchctl' : '/usr/bin/systemctl', loginctl: MAC ? '/bin/launchctl' : '/usr/bin/loginctl', git: '/usr/bin/git', sudo: '/usr/bin/sudo',
  bun: defaultBun(), env: '/usr/bin/env',
};
function identity(value: Json, at: string) {
  const record = closed(value, at, ['name', 'email']);
  return { name: string(record.name, 'git.name', IDENTITY_NAME, 'a plain display name'),
    email: string(record.email, 'git.email', EMAIL, 'an email address') };
}
function instanceFields(top: Obj) {
  const name = validateAgentName(top.name);
  const user = string(top.user, 'user', ACCOUNT, 'an account name');
  const home = absolute(top.home, 'home');
  const paths = pathsOf(top.paths, home, name);
  const inputs = { dir: absolute(closed(top.inputs, 'inputs', ['dir']).dir, 'inputs.dir') };
  checkPathLayout(home, paths, inputs.dir);
  const tools = { ...TOOL_DEFAULTS };
  const declared = closed(top.tools === undefined ? {} : top.tools, 'tools', [], [...Object.keys(tools), ...CLI_NAMES, 'python3', 'python']);
  // Accept older declarations without using their interpreter for filesystem operations.
  optional(declared.python3, 'tools.python3', absolute);
  // The machine's Python for pins.python (src/kitchen/python-venv.ts); install writes the one it found on PATH.
  const python = optional(declared.python, 'tools.python', absolute);
  const cliTools = cliTable(Object.fromEntries(CLI_NAMES.flatMap(name => declared[name] === undefined ? [] : [[name, declared[name]]])), 'tools', absolute);
  for (const key of Object.keys(tools) as (keyof typeof tools)[]) {
    tools[key] = optional(declared[key], join('tools', key), absolute) ?? tools[key];
  }
  const git = optional(top.git, 'git', identity);
  const settings = optional(top.settings, 'settings', (value, at) => map(value, at, (entry, pointer, key) => {
    parameterName(key, pointer);
    return string(entry, pointer);
  }));
  const agreed = optional(top.agreed, 'agreed', (value, at) => map(value, at, (entry, pointer, key) => {
    stateKey(key, pointer);
    return sha256(entry, pointer);
  }));
  // Omitted means a build-bound unit. Stable requires Host admission. TUI uses no service.
  const launch = optional(top.launch, 'launch', (value, at) => choices(value, at, ['stable', 'tui']));
  return { name, user, home, paths, tools: { ...tools, ...cliTools, ...(python === undefined ? {} : { python }) }, inputs, ...(git === undefined ? {} : { git }),
    ...(settings === undefined ? {} : { settings }), ...(agreed === undefined ? {} : { agreed }), ...(launch === undefined ? {} : { launch }) };
}

function profileRecord(value: Json, at: string) {
  const record = closed(value, at, ['id', 'version']);
  if (typeof record.version !== 'number' || !Number.isSafeInteger(record.version) || record.version <= 0)
    throw new DeclError(join(at, 'version'), 'must be a positive safe integer');
  return { id: word(record.id, join(at, 'id')), version: record.version };
}
function templateFields(top: Obj, stored: boolean) {
  const pins = pinsOf(top.pins);
  const spec = closed(top.build === undefined ? {} : top.build, 'build', [], ['network']);
  if (!pins.cook && spec.network !== undefined && spec.network !== 'none')
    throw new DeclError('build.network', 'a prebuilt Host takes no public build');
  const build = { network: spec.network === undefined ? (pins.cook ? 'public' as const : 'none' as const) : choices(spec.network, 'build.network', ['public', 'none']) };
  const profile = optional(top.profile, 'profile', profileRecord);
  const parameters = optional(top.parameters, 'parameters', (value, at) => map(value, at, parameter));
  const storedPython = stored && !pins.python;
  const state = optional(top.state, 'state', (value, at) => map(value, at, (v, p, k) => resource(v, p, k, storedPython)));
  // A state init runs in a venv built from the machine's Python, which pins.python describes.
  for (const [key, entry] of Object.entries(state ?? {}))
    if ((entry as { init?: unknown }).init !== undefined && !pins.python && !storedPython) throw new DeclError('state.' + key + '.init', 'requires pins.python');
  const externals = optional(top.externals, 'externals', (value, at) => map(value, at, (entry, pointer, key) => {
    if (!external_name(key)) throw new DeclError(pointer, 'must be an external server name');
    const record = closed(entry, pointer, ['command', 'sha256', 'commit'], ['script', 'data', 'package', 'node', 'programs']);
    // `node: {min_version}`: the server runs on the machine's root-owned Node at /usr/local/bin/node (its command or
    // its launcher's interpreter). Kitchen then checks that Node, and offers it, only while the connector is enabled.
    const node = optional(record.node, join(pointer, 'node'), systemEngine);
    const programs = optional(record.programs, join(pointer, 'programs'), (value, at) => map(value, at, (entry, where, name) => {
      string(name, where, /^[a-z][a-z0-9-]{0,31}$/u, 'the short name of a program');
      const made = program(entry, where), rule = made.when && Object.hasOwn(parameters ?? {}, made.when.setting) ? parameters![made.when.setting] : undefined;
      if (made.when && rule?.kind !== 'word') throw new DeclError(join(where, 'when'), 'must name a setting of kind word');
      return made;
    }));
    const command = absolute(record.command, join(pointer, 'command'));
    const pkg = optional(record.package, join(pointer, 'package'), (value, at) => {
      const pin = closed(value, at, [...PIN_FIELDS, 'tree_sha256'], ['url']);
      return { ...pinnedInput(pin, at), tree_sha256: sha256(pin.tree_sha256, join(at, 'tree_sha256')) };
    });
    const script = optional(record.script, join(pointer, 'script'), absolute);
    const data = optional(record.data, join(pointer, 'data'), stateKey);
    if (script === undefined && data === undefined) throw new DeclError(join(pointer, 'data'), 'a standalone launcher requires a state resource');
    if (data !== undefined && !Object.hasOwn(state ?? {}, data)) throw new DeclError(join(pointer, 'data'), 'must name a declared state resource');
    if (pkg && !(script ?? command).startsWith(SHARED_STORE + '/' + pkg.tree_sha256 + '/'))
      throw new DeclError(pointer, 'the packaged launcher must be under ' + SHARED_STORE + '/<tree_sha256>/');
    return { command, ...(pkg && { package: pkg }), ...(script === undefined ? {} : { script }),
      sha256: sha256(record.sha256, join(pointer, 'sha256')), commit: commit(record.commit, join(pointer, 'commit')),
      ...(data === undefined ? {} : { data }), ...(node === undefined ? {} : { node }), ...(programs === undefined ? {} : { programs }) };
  }));
  // `connectors.<name>: {entry, commit}`: a server whose program is a script inside the tree of pins.connectors, which Bun runs.
  // `commit` is its source's, for people: recorded, not verified.
  const connectors = optional(top.connectors, 'connectors', (value, at) => map(value, at, (entry, pointer, key) => {
    if (!external_name(key) || Object.hasOwn(externals ?? {}, key)) throw new DeclError(pointer, 'must be a server name that externals does not have');
    if (!Object.hasOwn(pins, 'connectors')) throw new DeclError(pointer, 'needs pins.connectors, whose tree it is in');
    const record = closed(entry, pointer, ['entry', 'commit']);
    return { entry: relative(record.entry, join(pointer, 'entry')), commit: commit(record.commit, join(pointer, 'commit')) };
  }));
  const connector_secrets = optional(top.connector_secrets, 'connector_secrets', (v, at) => connectorSecrets(v, at, { ...externals, ...connectors }));
  const module_secrets = optional(top.module_secrets, 'module_secrets', moduleSecrets);
  const toggled = Object.values(parameters ?? {}).flatMap(entry => entry.module ? [entry.module] : []);
  if (new Set(toggled).size !== toggled.length) throw new DeclError('parameters', 'a Host module has one toggle');
  for (const [key, { needs, default: usual }] of Object.entries(parameters ?? {})) {
    const other = needs === undefined ? undefined : Object.hasOwn(parameters!, needs) ? parameters![needs] : null;
    if (other === undefined) continue;
    if (other?.kind !== 'toggle' || other.needs !== undefined) throw new DeclError('parameters.' + key, 'needs a toggle that stands on its own');
    if (usual === 'on' && other.default !== 'on') throw new DeclError('parameters.' + key, 'is on by default and what it needs is not');
  }
  const agent_clis: CliPolicies | undefined = optional(top.agent_clis, 'agent_clis', (v, at) => cliTable(v, at, cliPolicy));
  const plugin = optional(top.plugin, 'plugin', value => pluginRecord(value, state ?? {}));
  return { pins, build, ...(agent_clis === undefined ? {} : { agent_clis }), ...(profile === undefined ? {} : { profile }),
    ...(parameters === undefined ? {} : { parameters }), ...(state === undefined ? {} : { state }),
    ...(externals === undefined ? {} : { externals }), ...(connectors === undefined ? {} : { connectors }), ...(connector_secrets === undefined ? {} : { connector_secrets }),
    ...(module_secrets === undefined ? {} : { module_secrets }),
    ...(plugin === undefined ? {} : { plugin }) };
}
const LEGACY_BINDING = 'legacy';
const API_KEY_BINDING = 'legacy-api-key';
const BINDING_ID = /^[a-z][a-z0-9-]{0,31}$/u;
const bindingId = (value: Json | undefined, at: string) => string(value, at, BINDING_ID, 'a binding id matching ' + BINDING_ID.source);

function recipeParams(value: Json, at: string) {
  const params = mapping(value, at);
  for (const key of Object.keys(params)) {
    string(key, member(at, key), /^[A-Za-z][A-Za-z0-9_]{0,63}$/u, 'a recipe agent field');
    if (key === 'provider' || key === 'model') throw new DeclError(member(at, key), 'cannot override a model binding slot');
  }
  return params;
}

// Written by update when an explicit binding takes over the deployed implicit route.
function legacyStorage(value: Json, at: string): true {
  if (value !== true) throw new DeclError(at, 'must be true');
  return true;
}

function agentFields(record: Obj, at: string) {
  const secrets = optional(record.secrets, join(at, 'secrets'), (value, at) => unique(list(value, at, secretName), at));
  const bindings = optional(record.bindings, join(at, 'bindings'), (value, at) => list(value, at, binding));
  const params = optional(record.params, join(at, 'params'), recipeParams);
  return { provider: word(record.provider, join(at, 'provider')),
    ...(secrets === undefined ? {} : { secrets }), ...(bindings === undefined ? {} : { bindings }),
    ...(params === undefined ? {} : { params }) };
}

const tokenCount = (value: Json, at: string): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new DeclError(at, 'must be a number of tokens');
  return value;
};

function modelTable(value: Json, fields: ReturnType<typeof templateFields>) {
  const at = 'agent.model_bindings';
  const table = map(value, at, (entry, at, id) => {
    bindingId(id, at);
    if (id === LEGACY_BINDING || id === API_KEY_BINDING) throw new DeclError(at, 'reserved implicit binding id');
    const record = closed(entry, at, ['provider', 'models', 'secrets'],
      ['params', 'recipe', 'bindings', 'agent_clis', 'profile', 'plugin', 'switch_from', 'limits']);
    const agent = agentFields(record, at);
    const models = unique(list(record.models, join(at, 'models'), (value, at) => {
      // A literal id or a nonempty literal prefix followed by a single trailing "*".
      return typeof value === 'string' && value.endsWith('*') ? word(value.slice(0, -1), at) + '*' : word(value, at);
    }), join(at, 'models'));
    if (!models.length) throw new DeclError(join(at, 'models'), 'must not be empty');
    const limits = optional(record.limits, join(at, 'limits'), (v, k) => map(v, k, (tokens, k, name) => {
      if (!models.some(each => matchesModel(each, name.replace(/\*$/u, '')))) throw new DeclError(k, 'is none of the models of this route');
      return tokenCount(tokens, k);
    }));
    const recipe = optional(record.recipe, join(at, 'recipe'), inputRecord);
    const agent_clis = optional(record.agent_clis, join(at, 'agent_clis'), (v, at) => cliTable(v, at, cliPolicy));
    const profile = optional(record.profile, join(at, 'profile'), profileRecord);
    const plugin = optional(record.plugin, join(at, 'plugin'), (v, at) => pluginRecord(v, fields.state ?? {}, at));
    checkCliRoute(agent, agent_clis, join(at, 'agent_clis'));
    if (agent.params?.codex !== undefined && agent.provider !== 'openai-codex')
      throw new DeclError(join(at, 'params.codex'), 'only valid on openai-codex');
    const switch_from = optional(record.switch_from, join(at, 'switch_from'), (v, at) => unique(list(v, at, bindingId), at));
    return { ...agent, models, limits, recipe, agent_clis, profile, plugin, switch_from };
  });
  if (!Object.keys(table).length) throw new DeclError(at, 'must not be empty');
  for (const [id, route] of Object.entries(table)) {
    for (const from of route.switch_from ?? []) {
      if (from === id) throw new DeclError(join(at, id) + '.switch_from', 'cannot name itself');
      // A predecessor may exist only in a retained template revision.
    }
  }
  return table;
}

function checkResolved(instance: ReturnType<typeof instanceFields>, template: ReturnType<typeof templateFields>): void {
  if (Object.values(template.state ?? {}).some(entry => entry.kind === 'git') && instance.git === undefined)
    throw new DeclError('git', 'required when a state resource has kind git');
  for (const [key, value] of Object.entries(instance.settings ?? {})) {
    const at = member('settings', key);
    if (!template.parameters || !Object.hasOwn(template.parameters, key)) throw new DeclError(at, 'no such declared parameter');
    parameterValue(value, at, template.parameters[key]!.kind);
  }
  for (const key of Object.keys(instance.agreed ?? {})) {
    if (!Object.hasOwn(template.state ?? {}, key)) throw new DeclError(member('agreed', key), 'no such declared state resource');
  }
}

/** A parsed instance, validated on its own. No template has been read. */
export function validateInstanceDeclaration(data: Json) {
  return inLayer('instance', () => {
    const top = closed(document(data), '', ['schema', 'extends', ...INSTANCE_REQUIRED], ['agent', ...INSTANCE_OPTIONAL],
      { layer: 'template', keys: [...TEMPLATE_REQUIRED, ...TEMPLATE_OPTIONAL, 'install'] });
    const agent = optional(top.agent, 'agent', (value, at) => closed(value, at, [], ['model', 'auth', 'binding', 'legacy_storage'],
      { layer: 'template', keys: TEMPLATE_AGENT_FIXED }));
    const model = optional(agent?.model, 'agent.model', word);
    const auth = optional(agent?.auth, 'agent.auth', (v, at) => choices(v, at, ['api-key']));
    const selected = optional(agent?.binding, 'agent.binding', bindingId);
    const storage = optional(agent?.legacy_storage, 'agent.legacy_storage', legacyStorage);
    if (storage && (!selected || implicitBinding(selected) || auth))
      throw new DeclError('agent.legacy_storage', 'requires an explicit model binding');
    const cli_pins: CliPins | undefined = optional(top.cli_pins, 'cli_pins', (v, at) => cliTable(v, at, cliPin));
    return { schema: DECL_SCHEMA, ...instanceFields(top),
      extends: validateTemplateReference(top.extends),
      ...(cli_pins === undefined ? {} : { cli_pins }),
      ...(model === undefined && auth === undefined && selected === undefined && storage === undefined ? {} :
        { agent: { ...(model && { model }), ...(auth && { auth }), ...(selected && { binding: selected }), ...(storage && { legacy_storage: storage }) } }) } as const;
  });
}

export function validateTemplateReference(value: Json | undefined) {
  const ref = closed(value, 'extends', ['source', 'commit', 'sha256']);
  return { source: templateSource(ref.source, 'extends.source'), commit: validateTemplateCommit(ref.commit),
    sha256: sha256(ref.sha256, 'extends.sha256') };
}
export type TemplateReference = ReturnType<typeof validateTemplateReference>;

export interface InstallPrompt {
  key: string;
  label: string;
  help?: string;
  default?: string;
  choices?: readonly string[];
  /** What to show for each of `choices`, in their order; the answer stays the choice itself. */
  labels?: readonly string[];
  /** What to know before answering, shown to stand out, right above the question. */
  warning?: string;
  required: boolean;
  /** Asked by itself, not in one question with the settings that have a good answer already. */
  alone?: true;
  /** The list that a box is on; without it, that of the tools. */
  menu?: 'connectors' | 'tools' | 'memory';
  /** A box that a new agent has ticked: an agent from before it is asked about it once, at its update. Any other new box is only named there. */
  askOnUpdate?: true;
  /**
   * `min` and `max` bound a whole number. When it is asked, so do the limit of the chosen model (`model`), and another setting that it
   * has to stay under by some tokens (`below`), of which a new answer starts at a share. `model` on another kind of setting says only
   * that the answer hangs on that limit, for the person to know where the template does not know it.
   */
  validation?: { enum?: readonly string[]; pattern?: RegExp; minLength?: number; maxLength?: number; min?: number; max?: number;
    model?: true; below?: { setting: string; by: number; start: number } };
}

/** One tool of an agent, as its person is shown it. */
export interface SingleTool {
  name: string;
  /** What it does, after its name. */
  label: string;
  help?: string;
  /** The settings that have to be on for the agent to have it at all. */
  needs?: readonly string[];
  /** It stays on, and why. */
  always?: string;
  /** What it needs is this tool and nothing else, or nothing without it: it goes on and off with that. */
  whole?: true;
  /** Only Windows has it, or only the others. */
  on?: 'windows' | 'others';
}
/** Nobody turns it off by itself. */
export const staysOn = (tool: SingleTool): boolean => tool.always !== undefined || tool.whole === true;
/** A part of what the agent can do. `rows`: what is asked first, prompts with a box and single tools, in this order. */
export interface ToolCategory { title: string; group: string; about?: string; rows: readonly string[]; tools: readonly SingleTool[] }

// Only these instance slots may be prompted. Account, derived root and frozen agreements
// are not questions. Tools may be explicitly entered by the operator, never suggested.
const PROMPT_PATHS = ['home', 'paths.base', 'paths.unit_dir', 'paths.secrets_file', 'paths.data_dir', 'paths.state', 'inputs.dir'];
const promptTool = (key: string) => key.startsWith('tools.') && Object.hasOwn(TOOL_DEFAULTS, key.slice(6));
type PromptParameters = Pick<ReturnType<typeof templateFields>, 'parameters'>;
function promptDecoder(key: string, template: PromptParameters): ((value: Json, at: string) => string) | undefined {
  if (key === 'name') return (value, at) => string(value, at, INSTANCE_NAME, 'an agent name');
  if (key === 'agent.model') return word;
  if (key === 'git.name') return (value, at) => string(value, at, IDENTITY_NAME, 'a plain display name');
  if (key === 'git.email') return (value, at) => string(value, at, EMAIL, 'an email address');
  if (PROMPT_PATHS.includes(key) || promptTool(key)) return absolute;
  const setting = key.startsWith('settings.') ? key.slice(9) : '';
  const parameters = template.parameters ?? {};
  if (Object.hasOwn(parameters, setting)) return (value, at) => parameterValue(value, at, parameters[setting]!.kind);
  return undefined;
}

const plainPromptText = (value: Json | undefined, at: string, limit: number): string => {
  const text = string(value, at);
  if (!text.trim() || text.length > limit || !text.isWellFormed() || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(text))
    throw new DeclError(at, 'must be nonempty single-line text within the length limit');
  return text;
};

// Full match, with one variable repetition at most. No grouping, alternation,
// assertions or backreferences: never run an unrestricted author regex on input.
function promptPattern(value: Json, at: string): RegExp {
  const text = plainPromptText(value, at, 256);
  const body = text.replace(/^\^/u, '').replace(/(?<!\\)\$$/u, '');
  const atoms = /(\[(?:\^)?(?:[A-Za-z0-9 ._:@/+\-])+\]|[A-Za-z0-9 ._:@/\-]|\\[.\-+*?^$\\])(\{[0-9]{1,3}(?:,[0-9]{0,3})?\}|[?*+])?/gyu;
  let cursor = 0, variable = 0;
  for (let match; (match = atoms.exec(body));) {
    cursor = atoms.lastIndex;
    if (match[2] && !/^\{\d+\}$/u.test(match[2])) variable++;
  }
  if (!cursor || cursor !== body.length || variable > 1)
    throw new DeclError(at, 'must use the bounded install pattern syntax');
  try { return new RegExp('^(?:' + body + ')$', 'u'); }
  catch { throw new DeclError(at, 'must use the bounded install pattern syntax'); }
}

/** A default that names the agent. */
export const filled = (text: string, title: string, name: string): string => text.replaceAll('{title}', title).replaceAll('{name}', name);

export function validateInstallAnswer(prompt: InstallPrompt, value: Json | undefined,
  template: PromptParameters): string {
  const key = prompt.key;
  const answer = plainPromptText(value, key, 4096);
  credentialFree(answer, key, member);
  const rule = prompt.validation;
  if ((prompt.choices && !prompt.choices.includes(answer)) || (rule?.enum && !rule.enum.includes(answer)) ||
      (rule?.pattern && !rule.pattern.test(answer)) ||
      answer.length < (rule?.minLength ?? 1) || answer.length > (rule?.maxLength ?? 4096) ||
      (rule?.min !== undefined && Number(answer) < rule.min) || (rule?.max !== undefined && Number(answer) > rule.max))
    throw new DeclError(key, 'does not satisfy its install validation');
  return promptDecoder(key, template)!(answer, key);
}

/**
 * Everything the agent can have, in categories (`install.tools`): each box of the questions is in one of them, and each single tool.
 * The setting of kind `tools` holds the single tools that are off.
 */
function toolCategories(value: Json, at: string, template: PromptParameters, prompts: readonly InstallPrompt[]): ToolCategory[] {
  const parameters = template.parameters ?? {}, seen = new Set<string>();
  const once = (name: string, k: string) => { if (seen.has(name)) throw new DeclError(k, name + ' is there twice'); seen.add(name); return name; };
  const off = Object.entries(parameters).filter(([, each]) => each.kind === 'tools');
  if (off.length !== 1 || off[0]![1].default !== 'none') throw new DeclError(at, 'needs one setting of kind tools whose default is none');
  if (!prompts.some(each => each.key === 'settings.' + off[0]![0])) throw new DeclError(at, 'needs a question about ' + off[0]![0]);
  const box = (key: string) => { const kind = key.startsWith('settings.') ? parameters[key.slice(9)]?.kind : undefined; return kind === 'toggle' || kind === 'optional_id'; };
  const made = list(value, at, (entry, i): ToolCategory => {
    const c = closed(entry, i, ['title', 'group', 'rows', 'tools'], ['about']);
    const tools = Object.entries(mapping(c.tools, join(i, 'tools'))).map(([name, each]): SingleTool => {
      const k = member(join(i, 'tools'), name), t = closed(each, k, ['label'], ['help', 'needs', 'always', 'whole', 'on']);
      once(string(name, k, TOOL_NAME, 'the full name of a tool'), k);
      const needs = optional(t.needs, join(k, 'needs'), (v, n) => unique(list(v, n, (item, p) => {
        const setting = parameterName(string(item, p), p);
        if (!box('settings.' + setting)) throw new DeclError(p, 'names no setting that is on or off');
        return setting;
      }), n));
      const always = optional(t.always, join(k, 'always'), (v, n) => plainPromptText(v, n, 160)), help = optional(t.help, join(k, 'help'), (v, n) => plainPromptText(v, n, 400));
      if (t.whole !== undefined && (t.whole !== true || always || needs?.length !== 1)) throw new DeclError(join(k, 'whole'), 'must be true, for a tool that needs one setting');
      const on = optional(t.on, join(k, 'on'), (v, n) => choices(v, n, ['windows', 'others'] as const));
      return { name, label: plainPromptText(t.label, join(k, 'label'), 120), ...(help && { help }), ...(needs && { needs }), ...(always && { always }), ...(t.whole === true && { whole: true as const }), ...(on && { on }) };
    });
    const rows = list(c.rows, join(i, 'rows'), (item, k) => {
      const row = string(item, k);
      if (prompts.some(each => each.key === row) && box(row)) return once(row, k);
      if (!tools.some(each => each.name === row)) throw new DeclError(k, 'is no question with a box, and no tool of this category');
      return row;
    });
    const about = optional(c.about, join(i, 'about'), (v, k) => plainPromptText(v, k, 400));
    return { title: plainPromptText(c.title, join(i, 'title'), 60), group: plainPromptText(c.group, join(i, 'group'), 60), ...(about && { about }), rows: unique(rows, join(i, 'rows')), tools };
  });
  unique(made.map(each => each.title), at);
  for (const { key } of prompts) if (box(key) && !seen.has(key)) throw new DeclError(at, 'has no place for ' + key);
  return made;
}

const promptMenu = (value: Json, at: string) => choices(value, at, ['connectors', 'tools', 'memory'] as const);

function installRecord(value: Json, at: string, template: ReturnType<typeof templateFields>) {
  const record = closed(value, at, ['prompts'], ['remote', 'launch', 'chat', 'quick', 'releases', 'tools']);
  const launch = optional(record.launch, 'install.launch', (v, k) => choices(v, k, ['tui', 'stable']));
  const remote = optional(record.remote, 'install.remote', stateKey);
  if (remote && template.state?.[remote]?.kind !== 'git') throw new DeclError('install.remote', 'must name a Git state resource');
  const prompts = Object.entries(mapping(record.prompts, 'install.prompts'));
  if (prompts.length > 64) throw new DeclError('install.prompts', 'at most 64 prompts are allowed');
  if (record.chat !== undefined && typeof record.chat !== 'boolean') throw new DeclError('install.chat', 'expected a boolean');
  // The rest has a good answer: a new agent is asked for its model and the way to it only, and told what it got.
  if (record.quick !== undefined && typeof record.quick !== 'boolean') throw new DeclError('install.quick', 'expected a boolean');
  // Where `connectome update` looks for a newer release: the GitHub repository whose releases have this template's install.sh.
  const releases = optional(record.releases, 'install.releases', (v, k) => string(v, k, /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/u, 'OWNER/REPOSITORY on github.com'));
  const asked = prompts.map(([key, entry]): InstallPrompt => {
    const pointer = member('install.prompts', key);
    if (!promptDecoder(key, template)) throw new DeclError('install.prompts', 'target is not a promptable instance key');
    const p = closed(entry, pointer, ['label'], ['help', 'warning', 'default', 'choices', 'labels', 'validation', 'required', 'alone', 'menu', 'askOnUpdate']);
    if (p.alone !== undefined && p.alone !== true) throw new DeclError(join(pointer, 'alone'), 'must be true');
    if (p.askOnUpdate !== undefined && p.askOnUpdate !== true) throw new DeclError(join(pointer, 'askOnUpdate'), 'must be true');
    const parameter = key.startsWith('settings.') ? template.parameters?.[key.slice(9)] : undefined;
    const menu = optional(p.menu, join(pointer, 'menu'), promptMenu);
    if (menu && parameter?.kind !== 'toggle' && !(parameter?.kind === 'optional_id' && parameter.connector)) throw new DeclError(join(pointer, 'menu'), 'belongs to something that is on or off');
    if (p.askOnUpdate && parameter?.kind !== 'toggle') throw new DeclError(join(pointer, 'askOnUpdate'), 'belongs to a toggle');
    // A word that needs a box is asked once that box is ticked, by itself.
    if (parameter?.needs && parameter.kind === 'word' && !prompts.slice(0, prompts.findIndex(each => each[0] === key)).some(each => each[0] === 'settings.' + parameter.needs))
      throw new DeclError(pointer, 'what it needs, ' + parameter.needs + ', must be asked before it');
    // A box waits for the one it needs, so where both are asked about they are on one list.
    if (parameter?.needs && parameter.kind === 'toggle') {
      const other = mapping(record.prompts, 'install.prompts')['settings.' + parameter.needs];
      if (record.tools === undefined && other !== undefined && (mapping(other, pointer).menu ?? 'tools') !== (menu ?? 'tools')) throw new DeclError(pointer, 'what it needs, ' + parameter.needs + ', must be asked on the same list');
    }
    const label = plainPromptText(p.label, join(pointer, 'label'), 120);
    const help = optional(p.help, join(pointer, 'help'), (v, k) => plainPromptText(v, k, 400));
    const warning = optional(p.warning, join(pointer, 'warning'), (v, k) => plainPromptText(v, k, 400));
    if (p.required !== undefined && typeof p.required !== 'boolean')
      throw new DeclError(join(pointer, 'required'), 'must be a boolean');
    const options = (v: Json, k: string) => {
      if (!Array.isArray(v) || !v.length || v.length > 32) throw new DeclError(k, 'must list 1 to 32 distinct strings');
      return unique(list(v, k, (item, i) => plainPromptText(item, i, 4096)), k);
    };
    const length = (v: Json, k: string) => {
      if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1 || v > 4096)
        throw new DeclError(k, 'must be an integer from 1 to 4096');
      return v;
    };
    const validation = optional(p.validation, join(pointer, 'validation'), (v, k) => {
      const r = closed(v, k, [], ['enum', 'pattern', 'minLength', 'maxLength', 'min', 'max', 'model', 'below']);
      const whole = (v: Json, k: string) => {
        if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1) throw new DeclError(k, 'must be a positive integer');
        return v;
      };
      const min = optional(r.min, join(k, 'min'), whole), max = optional(r.max, join(k, 'max'), whole);
      if (r.model !== undefined && r.model !== true) throw new DeclError(join(k, 'model'), 'must be true');
      const below = optional(r.below, join(k, 'below'), (v, at) => {
        const b = closed(v, at, ['setting', 'by', 'start']), setting = parameterName(string(b.setting, join(at, 'setting')), join(at, 'setting'));
        if (template.parameters?.[setting]?.kind !== 'integer') throw new DeclError(join(at, 'setting'), 'must name an integer setting');
        const start = whole(b.start!, join(at, 'start'));
        if (start > 100) throw new DeclError(join(at, 'start'), 'a percent is a whole number from 1 to 100');
        return { setting, by: whole(b.by!, join(at, 'by')), start };
      });
      if ((min !== undefined || max !== undefined || below) && template.parameters?.[key.slice(9)]?.kind !== 'integer') throw new DeclError(k, 'min and max belong to an integer setting');
      if ((min ?? 1) > (max ?? Infinity)) throw new DeclError(k, 'min exceeds max');
      const values = optional(r.enum, join(k, 'enum'), options);
      const pattern = optional(r.pattern, join(k, 'pattern'), promptPattern);
      const minLength = optional(r.minLength, join(k, 'minLength'), length);
      const maxLength = optional(r.maxLength, join(k, 'maxLength'), length);
      if ((minLength ?? 1) > (maxLength ?? 4096)) throw new DeclError(k, 'minLength exceeds maxLength');
      return { ...(values && { enum: values }), ...(pattern && { pattern }),
        ...(minLength && { minLength }), ...(maxLength && { maxLength }), ...(min && { min }), ...(max && { max }),
        ...(r.model === true && { model: true as const }), ...(below && { below }) };
    });
    const choices = optional(p.choices, join(pointer, 'choices'), options);
    const labels = optional(p.labels, join(pointer, 'labels'), (v, k) => unique(list(v, k, (item, i) => plainPromptText(item, i, 120)), k));
    if (labels && labels.length !== choices?.length) throw new DeclError(join(pointer, 'labels'), 'must name each of the choices once');
    if (promptTool(key) && (p.default !== undefined || choices || validation?.enum))
      throw new DeclError(pointer, 'tool paths must be entered explicitly, without default, choices or enum');
    const prompt: InstallPrompt = { key, label, required: p.required === true, ...(p.alone === true && { alone: true }), ...(menu && { menu }), ...(p.askOnUpdate === true && { askOnUpdate: true }), ...(help && { help }), ...(warning && { warning }),
      ...(validation && { validation }), ...(choices && { choices }), ...(labels && { labels }) };
    const check = (value: Json, at: string, rule: InstallPrompt) => {
      try { return validateInstallAnswer(rule, value, template); }
      catch { throw new DeclError(at, 'does not meet the target schema and validation'); }
    };
    validation?.enum?.forEach((value, i) => {
      const { choices: _choices, ...rule } = prompt;
      check(value, join(pointer, 'validation.enum.' + i), rule);
    });
    choices?.forEach((value, i) => check(value, join(pointer, 'choices.' + i), prompt));
    // Who writes the memory's history may be called after the agent: {title} is what the person calls it, {name} its folder.
    const named = key.startsWith('git.') && typeof p.default === 'string' && /\{(?:title|name)\}/u.test(p.default) ? p.default : undefined;
    if (p.default !== undefined) prompt.default = check(named === undefined ? p.default : filled(named, 'My agent', 'my-agent'), join(pointer, 'default'), prompt);
    if (named !== undefined) prompt.default = named;
    return prompt;
  });
  const tools = optional(record.tools, 'install.tools', (v, k) => toolCategories(v, k, template, asked));
  return { ...(record.chat === true && { chat: true }), ...(record.quick === true && { quick: true }), ...(releases && { releases }), ...(launch && { launch }), ...(remote && { remote }), ...(tools && { tools }), prompts: asked };
}

/** A parsed template, validated on its own. Instance-only fields, including extends, are forbidden. */
export function validateTemplateDeclaration(data: Json) { return parseTemplate(data, false); }
function parseTemplateFields(data: Json, stored: boolean) {
  return inLayer('template', () => {
    const top = closed(document(data), '', ['schema', 'agent', ...TEMPLATE_REQUIRED], [...TEMPLATE_OPTIONAL, 'install'],
      { layer: 'instance', keys: ['extends', ...INSTANCE_REQUIRED, ...INSTANCE_OPTIONAL] });
    const explicit = Object.hasOwn(mapping(top.agent, 'agent'), 'model_bindings');
    const record = explicit ? closed(top.agent, 'agent', ['recipe', 'model_bindings'], ['model', 'bindings'])
      : closed(top.agent, 'agent', ['provider', 'recipe'], ['model', 'secrets', 'bindings']);
    const model = optional(record.model, 'agent.model', word);
    const recipe = inputRecord(record.recipe, 'agent.recipe');
    const fields = templateFields(top, stored);
    const install = optional(top.install, 'install', (v, at) => installRecord(v, at, fields));
    const common = { schema: DECL_SCHEMA, ...fields, ...(install && { install }) } as const;
    if (install?.launch === 'stable' && !isPrebuilt(fields.pins.host))
      throw new DeclError('install.launch', 'stable is a default of prebuilt Host releases (bundle: sources) only');
    const stablePlugins = (plugins: readonly ({ capabilities: readonly string[] } | undefined)[]) => {
      if (install?.launch === 'stable' && plugins.some(plugin => !plugin?.capabilities.includes('host_admission')))
        throw new DeclError('install.launch', 'stable needs the plugin of every route to have the host_admission capability');
    };
    if (explicit) {
      for (const key of ['profile', 'plugin', 'agent_clis'])
        if (top[key] !== undefined) throw new DeclError(key, 'declare this on each applicable model binding');
      const bindings = optional(record.bindings, 'agent.bindings', (v, at) => list(v, at, binding));
      const model_bindings = modelTable(record.model_bindings!, fields);
      stablePlugins(Object.values(model_bindings).map(route => route.plugin));
      if (model && !Object.values(model_bindings).some(b => b.models.some(m => matchesModel(m, model))))
        throw new DeclError('agent.model', 'the default must match a declared model binding: ' + bindingOptions(model_bindings));
      if (install?.prompts.some(prompt => prompt.key === 'agent.model'))
        throw new DeclError('install.prompts.agent.model', 'the model binding table supplies this prompt');
      return { ...common, agent: { recipe, model_bindings, ...(model && { model }), ...(bindings && { bindings }) } };
    }
    const agent = { ...agentFields(record, 'agent'), recipe, ...(model && { model }) };
    checkCliRoute(agent, fields.agent_clis);
    stablePlugins([fields.plugin]);
    return { ...common, agent };
  });
}

/**
 * One template for several kinds of an agent, of which a setting (`setting`, a word that has a default) names one: how it remembers.
 * The template itself is that of the default. Each other answer (`of`) says what it has in place of that, with the same models, pins
 * and settings: a recipe of its own, the slots (`without.bindings`, by the start of their pointers), state resources, servers and
 * questions that it lacks, the slots and seeds that it adds, what it says otherwise in a question (`prompts`), and an id of its own
 * for its profile, so that no update turns one kind into another.
 */
function variantDocument(top: Obj, value: Json, at: string): Json {
  const spec = closed(value, at, ['recipe', 'profile'], ['plugin', 'without', 'bindings', 'seeds', 'prompts']);
  const without = closed(spec.without ?? {}, join(at, 'without'), [], ['bindings', 'state', 'externals', 'prompts', 'tools']);
  const names = (key: string) => optional(without[key], join(at, 'without.' + key), (v, k) => unique(list(v, k, (item, i) => string(item, i)), k)) ?? [];
  const next = structuredClone(top) as Obj;
  // Of the copy, to be changed in place.
  const own = (group: Json | undefined, where: string): Obj => { mapping(group, where); return group as Obj; };
  const drop = (group: Json | undefined, key: string, where: string) => {
    if (group === undefined || !Object.hasOwn(mapping(group, where), key)) throw new DeclError(at, 'the template has no ' + where + '.' + key);
    delete (group as Obj)[key];
  };
  for (const key of names('state')) drop(next.state, key, 'state');
  for (const key of names('externals')) {
    drop(next.externals, key, 'externals');
    if (next.connector_secrets !== undefined) delete own(next.connector_secrets, 'connector_secrets')[key];
  }
  for (const group of ['state', 'externals', 'connector_secrets']) if (next[group] !== undefined && !Object.keys(mapping(next[group]!, group)).length) delete next[group];
  for (const [key, seed] of Object.entries(mapping(spec.seeds ?? {}, join(at, 'seeds')))) {
    const resource = next.state === undefined ? undefined : mapping(next.state, 'state')[key];
    if (resource === undefined || mapping(resource, 'state.' + key).seed === undefined) throw new DeclError(join(at, 'seeds.' + key), 'names no state resource with a seed');
    own(resource, 'state.' + key).seed = seed;
  }
  const agent = own(next.agent, 'agent');
  agent.recipe = spec.recipe!;
  const gone = names('bindings'), met = new Set<string>();
  const lacks = (at: Json | undefined) => { const from = gone.filter(each => at === each || (typeof at === 'string' && at.startsWith(each + '/'))); for (const each of from) met.add(each); return from.length > 0; };
  const left = (slots: Json | undefined): Json[] => slots === undefined ? [] : list(slots, 'bindings', slot => slot).filter(slot => !lacks(mapping(slot, 'bindings').at));
  const common = [...left(agent.bindings), ...list(spec.bindings ?? [], join(at, 'bindings'), slot => slot)];
  if (common.length) agent.bindings = common; else delete agent.bindings;
  const profile = word(spec.profile, join(at, 'profile')), plugin = closed(spec.plugin ?? {}, join(at, 'plugin'), [], ['config', 'readback']);
  for (const route of agent.model_bindings === undefined ? [next] : Object.values(mapping(agent.model_bindings, 'agent.model_bindings')).map(each => own(each, 'agent.model_bindings'))) {
    if (route !== next && route.bindings !== undefined) route.bindings = left(route.bindings);
    if (route.profile === undefined) throw new DeclError(join(at, 'profile'), 'takes the place of the id of a profile, and the template has none');
    route.profile = { ...mapping(route.profile, 'profile'), id: profile };
    if (route.plugin !== undefined) route.plugin = { ...mapping(route.plugin, 'plugin'), ...plugin };
  }
  for (const from of gone) if (!from || !met.has(from)) throw new DeclError(join(at, 'without.bindings'), 'the template fills no slot at ' + (from || 'the empty pointer'));
  if (next.install !== undefined) {
    const install = own(next.install, 'install'), prompts = own(install.prompts, 'install.prompts');
    if (typeof install.remote === 'string' && names('state').includes(install.remote)) delete install.remote;
    for (const key of names('prompts')) drop(prompts, key, 'install.prompts');
    // A server that is not there brings none of its tools.
    const without = new Set([...names('prompts'), ...names('tools')]), servers = names('externals'), settings = new Set(names('prompts').filter(key => key.startsWith('settings.')).map(key => key.slice(9)));
    for (const name of names('tools')) if (install.tools === undefined || !list(install.tools, 'install.tools', each => mapping(each, 'install.tools')).some(each => Object.hasOwn(mapping(each.tools, 'install.tools'), name))) throw new DeclError(join(at, 'without.tools'), 'the template has no ' + name);
    // What a question that is not asked would turn on goes with it.
    if (install.tools !== undefined) install.tools = list(install.tools, 'install.tools', each => {
      const category = own(each, 'install.tools'), tools = own(category.tools, 'install.tools');
      for (const [name, tool] of Object.entries(tools)) if (without.has(name) || servers.some(each => name.startsWith(each + '--')) || list(mapping(tool, 'install.tools').needs ?? [], 'install.tools', item => item).some(item => settings.has(String(item)))) { without.add(name); delete tools[name]; }
      category.rows = list(category.rows, 'install.tools', row => row).filter(row => !without.has(String(row)));
      return category;
    });
    for (const [key, prompt] of Object.entries(mapping(spec.prompts ?? {}, join(at, 'prompts'))))
      prompts[key] = { ...(Object.hasOwn(prompts, key) ? mapping(prompts[key]!, 'install.prompts') : {}), ...mapping(prompt, join(at, 'prompts')) };
  }
  return next;
}

type OneTemplate = ReturnType<typeof parseTemplateFields>;
function parseTemplate(data: Json, stored: boolean): OneTemplate & { variants?: { setting: string; of: Readonly<Record<string, OneTemplate>> } } {
  if (data === null || typeof data !== 'object' || Array.isArray(data) || !Object.hasOwn(data, 'variants')) return parseTemplateFields(data, stored);
  const { variants, ...top } = data as Obj;
  const base = parseTemplateFields(top, stored);
  return inLayer('template', () => {
    credentialFree(variants!, 'variants', member);
    const record = closed(variants, 'variants', ['setting', 'of']), setting = parameterName(string(record.setting, 'variants.setting'), 'variants.setting');
    const parameter = base.parameters?.[setting];
    if (parameter?.kind !== 'word' || parameter.default === undefined) throw new DeclError('variants.setting', 'must name a setting of kind word that has a default');
    const of = map(record.of!, 'variants.of', (entry, at, key): OneTemplate => {
      if (key === parameter.default) throw new DeclError(at, 'the default is the template itself');
      word(key, at);
      const document = variantDocument(top, entry, at);
      try { return parseTemplateFields(document, stored); }
      catch (error) { throw error instanceof DeclError ? new DeclError(at, (error.at ? error.at + ' ' : '') + error.detail) : error; }
    });
    const kinds = [parameter.default, ...Object.keys(of)], prompt = base.install?.prompts.find(each => each.key === 'settings.' + setting);
    if (kinds.length < 2) throw new DeclError('variants.of', 'must not be empty');
    // The id of the profile is what keeps an update from turning one kind into another.
    const routes = (each: OneTemplate) => 'model_bindings' in each.agent ? Object.values(each.agent.model_bindings) : [{ profile: 'profile' in each ? each.profile : undefined, bindings: undefined }];
    const seen = new Set(routes(base).map(route => route.profile?.id));
    for (const [kind, each] of Object.entries(of)) {
      const id = routes(each)[0]?.profile?.id;
      if (seen.has(id)) throw new DeclError(member('variants.of', kind) + '.profile', 'must be the id of this kind alone');
      seen.add(id);
      for (const route of routes(each)) {
        const at = [...each.agent.bindings ?? [], ...route.bindings ?? []].map(slot => slot.at), twice = at.find((slot, i) => at.indexOf(slot) !== i);
        if (twice !== undefined) throw new DeclError(member('variants.of', kind) + '.bindings', 'fills ' + twice + ' twice');
      }
    }
    if (prompt && (prompt.choices?.length !== kinds.length || !kinds.every(kind => prompt.choices!.includes(kind))))
      throw new DeclError('install.prompts.settings.' + setting, 'must offer the default and each of variants.of');
    return { ...base, variants: { setting, of } };
  });
}

/** The template for an agent with these settings: that of its kind, where the template has several. */
export function templateFor(settings: Readonly<Record<string, string>> | undefined, template: TemplateDeclaration): TemplateDeclaration {
  if (!template.variants) return template;
  const { setting, of } = template.variants, usual = template.parameters![setting]!.default!, kind = settings?.[setting] ?? usual;
  if (kind === usual) return template;
  if (!Object.hasOwn(of, kind)) throw new DeclError('settings.' + setting, 'is one of ' + [usual, ...Object.keys(of)].join(', '), 'instance');
  return of[kind]!;
}

/** The same closed schema for a standalone declaration and for the result of merging both layers. */
export function validateResolvedDeclaration(data: Json) { return parseResolvedFields(data, false); }
function parseResolvedFields(data: Json, stored: boolean) {
  return inLayer('resolved', () => {
    const top = closed(document(data), '', ['schema', 'agent', ...INSTANCE_REQUIRED, ...TEMPLATE_REQUIRED],
      [...INSTANCE_OPTIONAL.filter(key => key !== 'cli_pins'), ...TEMPLATE_OPTIONAL]);
    const record = closed(top.agent, 'agent', ['provider', 'recipe', 'model'], ['secrets', 'bindings', 'auth', 'binding', 'params', 'legacy_storage', 'model_limit']);
    const instance = instanceFields(top);
    const template = templateFields(top, stored);
    const auth = optional(record.auth, 'agent.auth', (v, at) => choices(v, at, ['api-key']));
    const selected = optional(record.binding, 'agent.binding', bindingId);
    const storage = optional(record.legacy_storage, 'agent.legacy_storage', legacyStorage);
    if (storage && (!selected || implicitBinding(selected) || auth))
      throw new DeclError('agent.legacy_storage', 'requires an explicit model binding');
    const model_limit = optional(record.model_limit, 'agent.model_limit', tokenCount);
    const agent = { ...agentFields(record, 'agent'), recipe: inputRecord(record.recipe, 'agent.recipe'),
      model: word(record.model, 'agent.model'), ...(model_limit !== undefined && { model_limit }), ...(auth && { auth }), ...(selected && { binding: selected }), ...(storage && { legacy_storage: storage }) };
    if (selected && implicitBinding(selected) && (selected === API_KEY_BINDING) !== (auth === 'api-key'))
      throw new DeclError('agent.binding', 'does not match the implicit auth route');
    if (auth && (agent.provider !== 'openai-responses' || !agent.secrets?.includes('OPENAI_API_KEY')))
      throw new DeclError('agent.auth', 'api-key requires an openai-responses agent with OPENAI_API_KEY');
    const connectorNames = Object.values(template.connector_secrets ?? {})
      .flatMap(entry => [...(entry.files ?? []).flatMap(file => [file.secret, file.env]), ...(entry.token === undefined ? [] : [entry.token])]);
    if (connectorNames.some(name => agent.secrets?.includes(name)))
      throw new DeclError('connector_secrets', 'a connector secret or environment name is also an agent secret');
    const made = madeSecretNames(template);
    webUi({ ...instance, ...template, agent });
    if (new Set(made).size !== made.length || made.some(name => agent.secrets?.includes(name) || connectorNames.includes(name)))
      throw new DeclError('module_secrets', 'the password of a Host module needs a name of its own');
    // Agent secrets go into the Host's environment directly, beside the connectors' tokens and paths: with those
    // declared, none may be a name every connector receives, or a Host input of another route or purpose.
    if (template.connector_secrets) agent.secrets?.forEach((name, i) => {
      if (ambientAgentSecret(name, agent.provider)) throw new DeclError('agent.secrets.' + i,
        'with connector secrets declared, an agent secret may not be a name the Host passes to every connector or reads for another purpose');
    });
    // Beside connector secrets the Codex Gate is selected only as a pair: a token without its base URL stops the
    // pinned Host, and a base URL without a token would select the local Codex app-server, which takes the Host's whole
    // environment (connectome-host 0d316aaa src/codex-subscription-adapter.ts:236-245, :387-396).
    if (template.connector_secrets && agent.provider === 'openai-codex' &&
        GATE_INPUTS.some(name => agent.secrets?.includes(name)) && !GATE_INPUTS.every(name => agent.secrets?.includes(name)))
      throw new DeclError('agent.secrets', 'with connector secrets declared, the Codex Gate takes CODEX_GATE_TOKEN and CODEX_BASE_URL together');
    if (agent.secrets?.includes('CLAUDE_GATE_TOKEN') && !(agent.provider === 'anthropic' && agent.secrets.includes('CLAUDE_GATE_URL')))
      throw new DeclError('agent.secrets', 'CLAUDE_GATE_TOKEN is for the provider anthropic, together with CLAUDE_GATE_URL, the address of the gateway');
    checkCliRoute(agent, template.agent_clis);

    for (const name of CLI_NAMES) {
      const pin = template.agent_clis?.[name]?.pin;
      if (pin && 'track' in pin) throw new DeclError('agent_clis.' + name + '.pin', 'track: latest needs a frozen pin from new, install, or update');
    }
    checkResolved(instance, template);
    return { schema: DECL_SCHEMA, ...instance, ...template, agent } as const;
  });
}
export type InstanceDeclaration = ReturnType<typeof validateInstanceDeclaration>;
export type TemplateDeclaration = ReturnType<typeof parseTemplate>;
export type ResolvedDeclaration = ReturnType<typeof validateResolvedDeclaration>;

/** No effects: select one declared route before freezing pins or rendering recipes. */
export function mergeDeclarations(instance: Json, template: Json): ResolvedDeclaration {
  return resolveDeclarations(validateInstanceDeclaration(instance), validateTemplateDeclaration(template));
}

export function resolveDeclarations(instance: InstanceDeclaration, authored: TemplateDeclaration): ResolvedDeclaration {
  const template = templateFor(instance.settings, authored);
  const { extends: _ref, agent: override, cli_pins, ...instanceFields } = instance;
  const { agent: _agent, install: _install, agent_clis: _clis, profile: _profile, plugin: _plugin, variants: _variants, ...templateFields } = template;
  const { agent, agent_clis, profile, plugin } = selectAgent(override, template);
  // An npm Host needs nothing of the template but its small lists, so such a template comes from its repository or in a bundle.
  if (!isNpmHost(template.pins.host) && _ref.source.startsWith('bundle:') !== isPrebuilt(template.pins.host))
    throw new DeclError('pins.host', 'a bundle source and a prebuilt Host must be used together');
  const policies: CliPolicies = { ...agent_clis };
  for (const name of CLI_NAMES) {
    const policy = policies[name], pin = policy?.pin, frozen = cli_pins?.[name];
    if (pin && 'track' in pin && frozen) policies[name] = { ...policy!, pin: frozen };
    else if (frozen && !override?.auth) throw new DeclError('cli_pins.' + name, 'only a tracking pin of the selected binding can be frozen here');
  }
  const tools = { ...instanceFields.tools };
  // Only a template whose Host still runs the Codex CLI has a policy for it.
  if (!policies.codex) delete tools.codex;
  const paths = { ...instanceFields.paths };
  for (const key of Object.keys(paths.resources ?? {})) {
    if (Object.hasOwn(template.state ?? {}, key)) continue;
    if (!Object.hasOwn(authored.state ?? {}, key)) throw new DeclError('paths.resources.' + key, 'is not a state resource of the template');
    // An agent of another kind has a place for it, and nothing there.
    const { [key]: _gone, ...others } = paths.resources!;
    if (Object.keys(others).length) paths.resources = others; else delete paths.resources;
  }
  if (!usesLegacyStorage(agent)) paths.secrets_file += '.binding-' + agent.binding;
  // A disabled connector has no install, credential, or launcher requirements.
  // Never mutate the verified template while deriving an instance.
  const fields = structuredClone(templateFields);
  // The single tools that are off, as far as the template still has them and the agent would have them: the Host is told of no other.
  const settings = { ...instance.settings };
  for (const [key, spec] of Object.entries(fields.parameters ?? {})) {
    if (spec.kind !== 'tools' || settings[key] === undefined) continue;
    settings[key] = parameterValue(settings[key]!, member('settings', key), 'tools');
    if (!template.install?.tools) continue;
    const off = (each: string) => (settings[each] ?? fields.parameters?.[each]?.default) === 'off', names = toolNames(settings[key]), here = process.platform === 'win32' ? 'windows' : 'others';
    settings[key] = toolList(template.install.tools.flatMap(part => part.tools).filter(tool => names.includes(tool.name) && !staysOn(tool) && (tool.on ?? here) === here && !tool.needs?.some(off)).map(tool => tool.name));
  }
  if (instance.settings) instanceFields.settings = settings;
  const isOff = (key: string) => (instance.settings?.[key] ?? fields.parameters?.[key]?.default) === 'off';
  for (const [key, spec] of Object.entries(fields.parameters ?? {})) {
    const id = spec.connector, off = isOff(key);
    if (spec.needs && spec.kind === 'toggle' && !off && isOff(spec.needs)) throw new DeclError('settings.' + key, 'works only with ' + spec.needs + ' on: turn that on too, or this off');
    if (spec.module && off) {
      if (fields.module_secrets) delete fields.module_secrets[spec.module];
      if (agent.bindings) agent.bindings = agent.bindings.filter(b => !b.at.startsWith('/modules/' + spec.module + '/'));
    }
    if (!id) continue;
    const servers = [fields.externals, fields.connectors].find(each => each && Object.hasOwn(each, id));
    if (!servers) throw new DeclError('parameters.' + key, 'unknown external');
    if (!off) continue;
    delete servers[id];
    if (fields.connector_secrets) delete fields.connector_secrets[id];
    if (agent.bindings) agent.bindings = agent.bindings.filter(b => !b.at.startsWith('/mcpServers/' + id + '/'));
  }
  if (fields.module_secrets && !Object.keys(fields.module_secrets).length) delete fields.module_secrets;
  return validateResolvedDeclaration({ ...fields, ...instanceFields, paths, tools,
    ...(Object.keys(policies).length ? { agent_clis: policies } : {}), ...(profile && { profile }), ...(plugin && { plugin }), agent });
}

/**
 * The agent's Web UI: where it listens, by the settings bound to it, and who may in. Null where it is off. `setting` is the one
 * that holds its port.
 */
export function webUi(decl: Pick<ResolvedDeclaration, 'agent' | 'module_secrets' | 'parameters' | 'settings'>): { host: string; port: number; setting: string; username: string; secret: string } | null {
  const own = decl.module_secrets?.['webui'];
  if (!own) return null;
  const bound = (slot: string): [string, string] | undefined => {
    const key = decl.agent.bindings?.find(each => each.at === '/modules/webui/' + slot && each.value.startsWith('parameters.') && !each.map)?.value.slice('parameters.'.length);
    const value = key === undefined ? undefined : decl.settings?.[key] ?? decl.parameters?.[key]?.default;
    return key === undefined || value === undefined ? undefined : [key, value];
  };
  const host = bound('host'), port = bound('port');
  if (!host || !port || decl.parameters?.[port[0]]?.kind !== 'port') throw new DeclError('module_secrets', 'the Web UI needs its host and its port bound to settings, the port to one of kind port');
  // The Host refuses to start with a port or a scheme there.
  if (!/^(?:[A-Za-z0-9._-]+|[0-9A-Fa-f]*:[0-9A-Fa-f:]*:[0-9A-Fa-f:.]*)$/u.test(host[1])) throw new DeclError('settings.' + host[0], 'is an address or a host name alone, without a port or http://');
  return { host: host[1], port: Number(port[1]), setting: port[0], username: own.username, secret: own.password };
}

export type AgentRoute = { provider: string; secrets?: readonly string[] };
function checkCliRoute(agent: AgentRoute, policies: CliPolicies | undefined, at = 'agent_clis'): void {
  if (policies?.codex && !offersCodexLogin({ agent }))
    throw new DeclError(join(at, 'codex'), 'only valid for a local openai-codex subscription');
}

type ModelTable = ReturnType<typeof modelTable>;
export const modelBindings = (template: TemplateDeclaration): ModelTable | undefined =>
  'model_bindings' in template.agent ? template.agent.model_bindings : undefined;
export const matchesModel = (matcher: string, model: string) => matcher.endsWith('*')
  ? model.startsWith(matcher.slice(0, -1)) : matcher === model;
const bindingOptions = (table: ModelTable) => Object.entries(table)
  .map(([id, route]) => id + ' (' + route.provider + ': ' + route.models.join(', ') + ')').join('; ');

export class AmbiguousBinding extends DeclError {
  constructor(readonly options: readonly string[], detail: string) { super('agent.binding', detail); }
}

export function implicitBinding(id: string): boolean { return id === LEGACY_BINDING || id === API_KEY_BINDING; }
export const chosenBinding = (agent: { binding?: string; auth?: 'api-key' }) =>
  agent.binding ?? (agent.auth ? API_KEY_BINDING : LEGACY_BINDING);
export const usesLegacyStorage = (agent: Parameters<typeof chosenBinding>[0] & { legacy_storage?: true }) =>
  agent.legacy_storage === true || implicitBinding(chosenBinding(agent));

/** What a route's provider takes in one request for a model, in tokens: by its own name, else by the longest prefix. Undefined where the template does not know. */
export function limitOf(limits: Readonly<Record<string, number>> | undefined, model: string): number | undefined {
  const names = Object.keys(limits ?? {}).filter(each => matchesModel(each, model)).sort((a, b) => Number(a.endsWith('*')) - Number(b.endsWith('*')) || b.length - a.length);
  return names.length ? limits![names[0]!] : undefined;
}

/** Resolve exact IDs or author-declared prefixes only. Legacy templates declare one unrestricted route. */
export function selectAgent(override: InstanceDeclaration['agent'], template: TemplateDeclaration) {
  const { model: requested, binding: selected, auth, legacy_storage } = override ?? {};
  const model = requested ?? template.agent.model;
  const base = template.agent;
  if ('model_bindings' in base) {
    const table = base.model_bindings;
    if (auth) throw new DeclError('agent.auth', 'choose the openai-responses model binding instead of api-key');
    if (selected && !Object.hasOwn(table, selected))
      throw new DeclError('agent.binding', 'unknown binding ' + selected + '; allowed: ' + bindingOptions(table));
    if (!model) throw new DeclError('agent.model', 'select a model; allowed: ' + bindingOptions(table));
    const matches = Object.entries(table).filter(([, b]) => b.models.some(m => matchesModel(m, model)));
    if (!matches.length) throw new DeclError('agent.model', 'no binding matches the selected model; allowed: ' + bindingOptions(table));
    if (!selected && matches.length > 1)
      throw new AmbiguousBinding(matches.map(([id]) => id), 'several bindings match the model: ' + bindingOptions(Object.fromEntries(matches)));
    const match = matches.find(([id]) => !selected || id === selected);
    if (!match) throw new DeclError('agent.binding', 'the selected binding does not allow this model; matches: ' + bindingOptions(Object.fromEntries(matches)));
    const [id, { recipe, bindings, ...route }] = match;
    const { models: _models, limits, switch_from, agent_clis, profile, plugin, ...agent } = route, model_limit = limitOf(limits, model);
    return { agent: { ...agent, model, ...(model_limit !== undefined && { model_limit }), binding: id, ...(legacy_storage && { legacy_storage }), recipe: recipe ?? base.recipe,
      ...((bindings || base.bindings) && { bindings: [...(base.bindings ?? []), ...(bindings ?? [])] }) },
      agent_clis, profile, plugin, switch_from };
  }
  if (legacy_storage) throw new DeclError('agent.legacy_storage', 'requires an explicit model binding');
  if (auth && !offersCodexLogin({ agent: base }))
    throw new DeclError('agent.auth', 'api-key is available only as an alternative to a legacy local Codex subscription');
  const id = chosenBinding(auth ? { auth } : {});
  if (selected && selected !== id) throw new DeclError('agent.binding', 'unknown binding ' + selected + '; expected ' + id);
  if (!model) throw new DeclError('agent.model', 'a model is required', 'resolved');
  return { agent: { ...base, model, binding: id, ...(auth && { auth, provider: 'openai-responses', secrets: [...new Set([...(base.secrets ?? []), 'OPENAI_API_KEY'])] }) },
    agent_clis: auth ? undefined : template.agent_clis, profile: template.profile, plugin: template.plugin, switch_from: undefined };
}

/** The agent signs in to a ChatGPT subscription itself: the Codex route without a gateway. */
export function offersCodexLogin({ agent }: { agent: AgentRoute }): boolean {
  return agent.provider === 'openai-codex' && !agent.secrets?.includes('CODEX_GATE_TOKEN');
}

function readLayer<T>(text: string, layer: Layer, validate: (data: Json) => T): T {
  return validate(inLayer(layer, () => parseDeclaration(text)));
}
export const readInstanceDeclaration = (text: string): InstanceDeclaration => readLayer(text, 'instance', validateInstanceDeclaration);
export const readTemplateDeclaration = (text: string): TemplateDeclaration => readLayer(text, 'template', validateTemplateDeclaration);
// For previously recorded policy bytes and their digest-bound template only.
export const readStoredTemplate = (text: string): TemplateDeclaration => readLayer(text, 'template', d => parseTemplate(d, true));
export const readStoredDeclaration = (text: string): ResolvedDeclaration => readLayer(text, 'resolved', d => parseResolvedFields(d, true));
export const readStandaloneDeclaration = (text: string): ResolvedDeclaration => readLayer(text, 'resolved', validateResolvedDeclaration);

export function readCallerDeclaration(text: string, options: { retiring?: boolean } = {}): InstanceDeclaration | ResolvedDeclaration {
  const data = inLayer('resolved', () => parseDeclaration(text));
  retiring = options.retiring === true;
  try {
    return data !== null && typeof data === 'object' && Object.hasOwn(data, 'extends')
      ? validateInstanceDeclaration(data) : validateResolvedDeclaration(data);
  } finally { retiring = false; }
}

export const readOpsDeclaration = readStandaloneDeclaration;
export type Declaration = ReturnType<typeof readOpsDeclaration>;
export const unitName = (decl: Pick<Declaration, 'name'>): string => 'connectome-' + decl.name + '.service';
