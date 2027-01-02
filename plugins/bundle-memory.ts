/**
 * Bundle-memory: the pack (an OKFy Git bundle) and the store (the Host's DATA_DIR), for kitchen slice 1.
 *
 * The checks follow the Host's own code at connectome-host 760d382d and this CLI's documented pack rules:
 *   - DNA: `readDnaManifest` (extensions/bundle-memory/dna-manifest.ts), the algorithm `bun scripts/pilot/dna-digest.ts`
 *     prints. Ported byte for byte below; test/unit/kitchen-memory.test.js holds vectors computed by the Host's code. A recipe
 *     with `gitPublication` has no pin: the Host takes the DNA from the commits.
 *   - Policy: `checkBundlePolicyFiles` (scripts/pilot/preflight-bundle-memory.ts): `meta/purpose.md` frontmatter with
 *     `write_policy: proposals` and `direct.prefixes` holding core/ and notes/ (no `direct.types`), and
 *     `protocols/memory.md`. Kitchen requires Memory and, when v1TimelineFiles is on, timeline in `meta/extraction-plan.md`.
 *   - Git identity: `checkEffectiveOkfyGitIdentity` (scripts/pilot/bundle-memory-git-identity.ts): Git must resolve an
 *     explicitly configured committer and author in the environment OKFy's stdio child gets from the Host.
 *   - A new pack only: created from the seed bundle at the seed commit, never into an occupied path (including an
 *     empty directory). This hook only inspects the selected path; kitchen owns creation.
 */
import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { crc32 } from 'node:zlib';

// This file is a self-contained wire implementation: no imports from kitchen or from the template.
const PROTOCOL = 'connectome.kitchen-plugin/v1';
type Check = { name: string; ok: boolean; detail: string; code?: string };
type Identity = { name: string; email: string };
type UnitEnv = { HOME: string; USER: string; LOGNAME: string; PATH: string };
type CheckRequest = { config: unknown; phase: 'plan' | 'prepare' | 'verify' | 'local' | 'upgrade'; git: Identity | null;
  paths: { state: Record<string, string> }; fresh?: readonly string[]; unit_env: UnitEnv; recipe: unknown;
  externals: Record<string, { data?: string; script?: string }>; transition?: { from: { sha256: string }; to: { sha256: string } } };
type StateRequest = { config: unknown; copies: Record<string, string>; build_app: string };
type Scalar = string | number | boolean | null;
const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const SHA = /^[0-9a-f]{64}$/iu;

// ---------------------------------------------------------------------------------------------------------------------
// DNA (port of connectome-host 760d382d extensions/bundle-memory/dna-manifest.ts)

const DNA_FILENAME = /^[0-9]{2}-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/u;
const DNA_DOMAIN = 'connectome.bundle-memory.dna.manifest.v1\0';

class DnaLayoutError extends Error {
  constructor(readonly code: 'missing' | 'link' | 'layout' | 'empty' | 'unreadable', message: string) { super(message); }
}

function u32(value: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
}

function withPlainFile<T>(file: string, id: string, read: (fd: number, size: number) => T, limit = Number.MAX_SAFE_INTEGER): T {
  const entry = fs.lstatSync(file);
  if (entry.isSymbolicLink()) throw new DnaLayoutError('link', 'Refusing linked DNA file ' + id);
  if (!entry.isFile()) throw new DnaLayoutError('layout', 'Expected a regular DNA file at ' + id);
  if (entry.size > limit) throw new DnaLayoutError('unreadable', 'File exceeds the read limit');
  if (entry.nlink !== 1) throw new DnaLayoutError('link', 'Refusing hardlinked DNA file ' + id);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const open = fs.fstatSync(fd);
    if (!open.isFile() || open.nlink !== 1 || open.dev !== entry.dev || open.ino !== entry.ino)
      throw new DnaLayoutError('link', 'DNA file changed while opening ' + id);
    if (open.size !== entry.size) throw new DnaLayoutError('unreadable', 'File size changed');
    const result = read(fd, open.size);
    if (fs.fstatSync(fd).size !== open.size) throw new DnaLayoutError('unreadable', 'File size changed');
    return result;
  } finally {
    fs.closeSync(fd);
  }
}

function readExactly(fd: number, bytes: Buffer, position: number): Buffer {
  for (let offset = 0; offset < bytes.length;) {
    const n = fs.readSync(fd, bytes, offset, bytes.length - offset, position + offset);
    if (!n) throw new DnaLayoutError('unreadable', 'Short read');
    offset += n;
  }
  return bytes;
}

function readPlainFile(file: string, id: string, limit = 64 << 20): Buffer {
  return withPlainFile(file, id, (fd, size) => readExactly(fd, Buffer.alloc(size), 0), limit);
}

function dnaBody(raw: string, id: string): string {
  if (raw.startsWith('﻿')) throw new DnaLayoutError('layout', 'Unsupported BOM at ' + id);
  if (!/^[ \t]*---(?:\s|$)/u.test(raw)) return raw;
  const opener = /^---\r?\n/u.exec(raw);
  const unsupported = (): DnaLayoutError => new DnaLayoutError('layout', 'Unsupported DNA frontmatter at ' + id);
  if (!opener) throw unsupported();
  const seen = new Set<string>();
  let start = opener[0].length;
  for (;;) {
    const end = raw.indexOf('\n', start);
    if (end === -1) throw unsupported();
    const line = raw.slice(start, end).replace(/\r$/u, '');
    if (line === '---' && seen.size) return raw.slice(end + 1);
    const field = /^(type|title|description): +([A-Za-z][A-Za-z0-9 .,/'_()-]*)$/u.exec(line);
    if (!field || seen.has(field[1]!) || /^(?:yes|no|on|off|true|false|null)$/iu.test(field[2]!.trimEnd())) throw unsupported();
    seen.add(field[1]!);
    start = end + 1;
  }
}

interface DnaManifest { sha256: string; files: string[]; }

/**
 * The DNA digest of a bundle root: SHA-256 over a domain-separated, length-prefixed manifest of `dna/NN-slug.md`. As the Host's: with
 * no dna/, or nothing in it, the manifest holds no file and has a digest of its own.
 */
function readDnaManifest(bundlePath: string): DnaManifest {
  const root = path.resolve(bundlePath);
  if (fs.realpathSync(root) !== root) throw new DnaLayoutError('link', 'DNA requires a canonical, non-symlink bundle root');
  for (const name of fs.readdirSync(root)) {
    const canonical = name.normalize('NFKC').toLowerCase().replace(/[. ]+$/u, '');
    if (canonical === 'dna.md' || (canonical === 'dna' && name !== 'dna'))
      throw new DnaLayoutError('layout', 'Refusing legacy or ambiguous DNA entry ' + JSON.stringify(name));
  }
  const dir = path.join(root, 'dna');
  const entry = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (entry?.isSymbolicLink()) throw new DnaLayoutError('link', 'Refusing linked dna/ directory');
  if (entry && !entry.isDirectory()) throw new DnaLayoutError('layout', 'Expected a real dna/ directory');
  // JavaScript's default sort compares UTF-16 code units, as the Host's does; DNA names are ASCII.
  const names = entry ? fs.readdirSync(dir).sort() : [];
  const ordinals = new Set<string>();
  const sha = createHash('sha256').update(DNA_DOMAIN).update(u32(names.length));
  const files = names.map(name => {
    const order = name.slice(0, 2);
    if (!DNA_FILENAME.test(name) || ordinals.has(order)) throw new DnaLayoutError('layout', 'Expected a unique NN-slug.md in dna/, got ' + JSON.stringify(name));
    ordinals.add(order);
    const id = 'dna/' + name;
    const bytes = readPlainFile(path.join(dir, name), id);
    const idBytes = Buffer.from(id, 'ascii');
    sha.update(u32(idBytes.length)).update(idBytes).update(u32(bytes.length)).update(bytes);
    if (!isUtf8(bytes) || bytes.includes(0)) throw new DnaLayoutError('layout', 'Expected UTF-8 Markdown at ' + id);
    const body = dnaBody(bytes.toString('utf8'), id);
    if (!body.trim()) throw new DnaLayoutError('empty', 'Protected DNA at ' + id + ' is empty');
    return id;
  });
  return { sha256: sha.digest('hex'), files };
}

// ---------------------------------------------------------------------------------------------------------------------
// OKFy policy (port of checkBundlePolicyFiles, connectome-host 760d382d scripts/pilot/preflight-bundle-memory.ts)

function frontmatter(text: string): string | null {
  return /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(text)?.[1] ?? null;
}
function readSmall(file: string): string | null {
  try {
    if (fs.realpathSync(path.dirname(file)) !== path.dirname(file)) return null;
    return FATAL_UTF8.decode(readPlainFile(file, 'pack metadata', 1 << 20));
  } catch { return null; }
}

/**
 * The fields `keys` of a frontmatter, each read as structured data. Every top-level line must be a plain `key:` (a quoted,
 * complex, flow, anchored or merged top-level entry makes the whole frontmatter ambiguous), a wanted key may appear once,
 * and its block must be in the strict YAML subset of src/kitchen/yaml.ts. Other keys are not read. No value is quoted
 * back in a refusal.
 */
function frontmatterFields(fm: string, keys: readonly string[]): { ok: true; values: Map<string, Json> } | { ok: false; why: string } {
  const groups: { key: string; lines: string[] }[] = [];
  for (const line of fm.split(/\r?\n/u)) {
    if (/^\s*(?:#.*)?$/u.test(line)) { groups.at(-1)?.lines.push(line); continue; }
    if (line.startsWith('\t')) return { ok: false, why: 'a tab at the start of a frontmatter line' };
    if (line.startsWith(' ') || line === '-' || line.startsWith('- ')) {
      if (!groups.length) return { ok: false, why: 'the frontmatter starts with an indented line or a sequence item' };
      groups.at(-1)!.lines.push(line);
      continue;
    }
    const match = /^([A-Za-z_][A-Za-z0-9_.-]*):(?: |$)/u.exec(line);
    if (!match) return { ok: false, why: 'a top-level frontmatter line that is not a plain "key:" (quoted, complex, flow, anchored or merged)' };
    groups.push({ key: match[1]!, lines: [line] });
  }
  const values = new Map<string, Json>();
  for (const key of keys) {
    const found = groups.filter(group => group.key === key);
    if (found.length > 1) return { ok: false, why: key + ' is given more than once' };
    if (found.length === 0) continue;
    let parsed: Json;
    try { parsed = parseYaml(found[0]!.lines.join('\n') + '\n'); } catch { return { ok: false, why: key + ' is not in the strict YAML subset (anchors, tags, block scalars, ambiguous scalars, duplicate keys are refused)' }; }
    values.set(key, (parsed as Record<string, Json>)[key]!);
  }
  return { ok: true, values };
}
const isList = (value: Json | undefined): value is string[] => Array.isArray(value) && value.every(entry => typeof entry === 'string');
const isMapping = (value: Json | undefined): value is { [key: string]: Json } => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * `meta/purpose.md`, `protocols/memory.md`. Two conditions, both required: the Host preflight's `bundle-policy` check
 * (its text rules, unchanged: a pack it refuses is refused here), and the same fields read as structured data with
 * exact membership: `write_policy` is the string `proposals`, `direct` a mapping whose `prefixes` is a list of strings
 * holding the members `core/` and `notes/` exactly, and no `direct.types`.
 */
function checkPolicy(pack: string): Check {
  const name = 'memory.policy';
  if (readSmall(path.join(pack, 'protocols', 'memory.md')) === null) return { name, ok: false, detail: 'missing packaged protocol file protocols/memory.md' };
  const purpose = readSmall(path.join(pack, 'meta', 'purpose.md'));
  if (purpose === null) return { name, ok: false, detail: 'missing meta/purpose.md' };
  const fm = frontmatter(purpose);
  if (!fm) return { name, ok: false, detail: 'meta/purpose.md has no YAML frontmatter' };
  // The Host's text rules (connectome-host 760d382d scripts/pilot/preflight-bundle-memory.ts).
  if (!/^write_policy:\s*proposals\s*$/mu.test(fm)) return { name, ok: false, detail: 'meta/purpose.md must declare write_policy: proposals' };
  const direct = /^direct:\s*\r?\n((?:[ \t]+[^\r\n]*\r?\n?)*)/mu.exec(fm)?.[1] ?? '';
  const prefixes =
    /^\s+prefixes:\s*\[[^\]]*['"]?core\/['"]?[^\]]*\]/mu.test(direct) && /^\s+prefixes:\s*\[[^\]]*['"]?notes\/['"]?[^\]]*\]/mu.test(direct)
      ? true
      : /^\s+prefixes:\s*\r?\n(?:\s+-\s+[^\r\n]+\r?\n)*\s+-\s+['"]?core\/['"]?\s*(?:\r?\n|$)/mu.test(direct)
        && /^\s+prefixes:\s*\r?\n(?:\s+-\s+[^\r\n]+\r?\n)*\s+-\s+['"]?notes\/['"]?\s*(?:\r?\n|$)/mu.test(direct);
  const prefixRule = 'meta/purpose.md must configure direct.prefixes with core/ and notes/ (without direct.types)';
  if (!prefixes || /^\s+types:/mu.test(direct)) return { name, ok: false, detail: prefixRule };
  // The same fields as data, with exact membership: a near miss such as archive-core/ is not core/.
  const fields = frontmatterFields(fm, ['write_policy', 'direct']);
  if (!fields.ok) return { name, ok: false, detail: 'meta/purpose.md frontmatter is ambiguous: ' + fields.why };
  if (fields.values.get('write_policy') !== 'proposals') return { name, ok: false, detail: 'meta/purpose.md must declare write_policy: proposals' };
  const block = fields.values.get('direct');
  if (!isMapping(block) || !isList(block['prefixes']) || Object.hasOwn(block, 'types')) return { name, ok: false, detail: prefixRule };
  const members = new Set(block['prefixes']);
  if (!members.has('core/') || !members.has('notes/')) return { name, ok: false, detail: prefixRule };
  return { name, ok: true, detail: 'write_policy=proposals, direct.prefixes=[core/, notes/], protocols/memory.md present' };
}

/**
 * `meta/extraction-plan.md` declares the Memory type: frontmatter `types` is a list of strings with the member
 * `Memory` exactly. With timeline files every Review also creates a page of type `timeline`, even on no_change.
 */
function checkMemoryType(pack: string, timelineFiles = false): Check {
  const name = 'memory.extraction_plan.memory_type';
  const plan = readSmall(path.join(pack, 'meta', 'extraction-plan.md'));
  if (plan === null) return { name, ok: false, detail: 'missing meta/extraction-plan.md' };
  const fm = frontmatter(plan);
  if (!fm || !/^types:\s*(?:\[.*\]|\s*$)/mu.test(fm)) return { name, ok: false, detail: 'meta/extraction-plan.md has no frontmatter types list' };
  const fields = frontmatterFields(fm, ['types']);
  if (!fields.ok) return { name, ok: false, detail: 'meta/extraction-plan.md frontmatter is ambiguous: ' + fields.why };
  const types = fields.values.get('types');
  if (!isList(types)) return { name, ok: false, detail: 'meta/extraction-plan.md has no frontmatter types list' };
  if (!types.includes('Memory')) return { name, ok: false, detail: 'meta/extraction-plan.md declares types without Memory (direct Review notes would fail with E_UNKNOWN_TYPE)' };
  if (timelineFiles && !types.includes('timeline')) return { name, ok: false,
    detail: 'v1TimelineFiles requires timeline in meta/extraction-plan.md types. Add timeline, keep Memory and existing types, commit the change, then retry.' };
  return { name, ok: true, detail: timelineFiles ? 'types include Memory and timeline' : 'types include Memory' };
}

// ---------------------------------------------------------------------------------------------------------------------
// Git

/** agent-framework's CHILD_ENV_ALLOWLIST (mirrored in connectome-host 760d382d scripts/pilot/bundle-memory-git-identity.ts). */
const AF_CHILD_ENV_ALLOWLIST = new Set([
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TERM', 'LANG', 'TZ', 'TMPDIR', 'TMP', 'TEMP',
  'DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS', 'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', '__CF_USER_TEXT_ENCODING',
  'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'USERNAME',
]);
const OKFY_GIT_ALLOW_PREFIXES = ['GIT_AUTHOR_', 'GIT_COMMITTER_', 'GIT_CONFIG', 'GIT_SSH'];
const OKFY_GIT_ALLOW_EXACT = new Set(['GIT_TERMINAL_PROMPT', 'GIT_ASKPASS', 'GIT_EXEC_PATH']);

interface MemoryServer { env?: Record<string, string>; inheritEnv?: boolean; }

/**
 * The environment OKFy's `run_git` gets when the Host starts the memory server under the unit: the Host's
 * `composeMcplChildEnv`, agent-framework's `buildChildEnv`, then OKFy's `git_env()` filter (bundle-memory-git-identity.ts).
 * The unit's own environment is modelled as what the user manager gives it: HOME, USER, LOGNAME, the manager's PATH and
 * XDG_RUNTIME_DIR. No ~/.gitconfig is assumed; if one is there, Git reads it, as it would for the agent.
 */
function effectiveOkfyEnv(unit: UnitEnv, server: MemoryServer): Record<string, string> {
  const unitEnv = { ...unit, XDG_RUNTIME_DIR: '/run/user/' + process.geteuid!() };
  const composed = { ...(server.env ?? {}), AGENT_TIMEZONE: 'UTC' };
  const af: Record<string, string> = server.inheritEnv === true ? { ...unitEnv } : {};
  if (server.inheritEnv !== true) for (const [key, value] of Object.entries(unitEnv)) if (AF_CHILD_ENV_ALLOWLIST.has(key) || key.startsWith('LC_')) af[key] = value;
  const merged = { ...af, ...composed };
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(merged)) {
    if (key.startsWith('GIT_') && !OKFY_GIT_ALLOW_EXACT.has(key) && !OKFY_GIT_ALLOW_PREFIXES.some(prefix => key.startsWith(prefix))) continue;
    env[key] = value;
  }
  return env;
}

/** The first executable regular file `command` in a PATH, as exec would find it. Relative entries are not searched. */
function resolveInPath(command: string, searchPath: string | undefined): string | null {
  for (const directory of (searchPath ?? '').split(':')) {
    if (!directory || !path.isAbsolute(directory)) continue;
    const file = path.join(directory, command);
    try { fs.accessSync(file, fs.constants.X_OK); if (fs.statSync(file).isFile()) return file; } catch { /* next */ }
  }
  return null;
}

/**
 * Git resolves an explicitly configured committer and author identity in the agent's environment (`user.useConfigOnly`),
 * and both are the declared `git.name <git.email>`. Git is the one OKFy's `run_git` would execute: `git` resolved
 * in the effective environment's PATH (connectome-host 760d382d `runGitIdentVar` spawns plain `git` with that
 * environment), not `tools.git`. Git's own words are not forwarded, nor is an identity that is not the declared one.
 */
function checkIdentity(pack: string, env: Record<string, string>, declared: { name: string; email: string }): Check {
  const name = 'memory.git_identity';
  const gitPath = resolveInPath('git', env['PATH']);
  if (gitPath === null) return { name, ok: false, detail: 'git is not found in the effective OKFy environment\'s PATH: OKFy could not commit' };
  const expected = declared.name + ' <' + declared.email + '>';
  for (const variable of ['GIT_COMMITTER_IDENT', 'GIT_AUTHOR_IDENT']) {
    const done = spawnSync(gitPath, ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
      '-C', pack, '-c', 'user.useConfigOnly=true', 'var', variable],
    { env, encoding: 'utf8', cwd: '/', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 16, timeout: 10_000, killSignal: 'SIGKILL' });
    const match = /^(.+ <.+>) \d+ [+-]\d{4}$/u.exec(done.stdout?.trim() ?? '');
    if (done.status !== 0 || !match) {
      return { name, ok: false, detail: variable + ' does not resolve in the effective OKFy environment (git ' + (done.status === null ? 'could not run' : 'exited ' + done.status) + '). Set user.name and user.email in the pack\'s .git/config by hand; kitchen never changes an existing pack' };
    }
    if (match[1] !== expected) return { name, ok: false, detail: variable + ' in the effective OKFy environment is not the declared git.name and git.email; kitchen never changes an existing pack' };
  }
  return { name, ok: true, detail: 'the effective OKFy Git committer and author match the declared identity' };
}

/** With `dnaPin` undefined the recipe pins nothing: the Host takes a committed change up by itself, and a file it cannot use leaves
 *  the agent with the DNA it has. So then this only says what is there. */
function checkDna(pack: string, dnaPin: string | undefined): Check {
  const name = 'memory.dna';
  try {
    const { sha256, files } = readDnaManifest(pack);
    if (dnaPin === undefined) return { name, ok: true, detail: files.length + ' DNA file(s); a committed change is used from the next window on' };
    return { name, ok: sha256 === dnaPin, detail: sha256 === dnaPin
      ? files.length + ' file(s) match the pinned recipe DNA ' + sha256
      : 'DNA digest mismatch: disk ' + sha256 + ', pinned recipe ' + dnaPin };
  } catch (error) {
    const code = error instanceof DnaLayoutError ? error.code : (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'ENOENT' : 'unreadable';
    if (dnaPin === undefined && code !== 'ENOENT') return { name, ok: true, code: code.toLowerCase(), detail: 'the agent keeps the DNA it has, since dna/ cannot be used: ' + DNA_WORDS[code]! };
    return { name, ok: false, code: code.toLowerCase(), detail: 'DNA refused (' + code + '): ' + DNA_WORDS[code]! };
  }
}

const DNA_WORDS: Record<string, string> = {
  ENOENT: 'there is no pack, or a part of its dna/ went while it was read', link: 'a linked or hardlinked DNA entry, or a bundle root that is not canonical',
  layout: 'the dna/ layout is not unique NN-slug.md files of UTF-8 Markdown with supported frontmatter, or a legacy/ambiguous DNA entry', empty: 'the protected DNA is empty',
  unreadable: 'the DNA cannot be read', missing: 'there is no dna/ directory',
};

// Standalone copy of the strict block/flow YAML subset used by the previous pack checker.
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** A declaration that is not in the accepted format. `line` is 1-based, 0 where none applies. */
class DeclSyntaxError extends Error {
  constructor(readonly line: number, message: string) { super(line ? 'line ' + line + ': ' + message : message); }
}

const KEY = /^[A-Za-z_][A-Za-z0-9_.-]*$/u;
const AMBIGUOUS_BOOL = /^(?:y|n|yes|no|on|off|true|false|null)$/iu;
const INTEGER = /^-?(?:0|[1-9][0-9]*)$/u;
/** YAML 1.1 base-60 numbers (`12:30` is 750) and timestamps (`2024-01-01`). */
const SEXAGESIMAL = /^[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+(?:\.[0-9_]*)?$/u;
const TIMESTAMP = /^[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}(?:[Tt ]|$)/u;
/** Keys that would reach an object's prototype. */
const PROTO = new Set(['__proto__', 'constructor', 'prototype']);
/**
 * What some YAML reader takes as a number: decimal and float forms, `.inf`/`.nan`, and whole hex, octal and binary
 * numerals (`0x1f`, `0o17`, `0b1010`, `0777`). A word that only starts like one (a sha256 `0b3f…`) is text in every
 * reader, and is not refused.
 */
const NUMBERISH = /^[-+]?(?:\.[0-9]|[0-9])[0-9_]*(?:\.[0-9_]*)?(?:[eE][-+]?[0-9]+)?$|^[-+]?0(?:x[0-9a-f_]*|o[0-7_]*|b[01_]*)$|^[-+]?\.(?:inf|nan)$/iu;

interface Line { no: number; indent: number; text: string; }

function stripComment(raw: string, no: number): string {
  let quote: string | null = null;
  for (let index = 0; index < raw.length; index++) {
    const char = raw[index]!;
    if (quote === '"') {
      if (char === '\\') index++;
      else if (char === '"') quote = null;
    } else if (quote === "'") {
      if (char === "'") { if (raw[index + 1] === "'") index++; else quote = null; }
    } else if (char === '"' || char === "'") {
      // A quote opens a quoted scalar only where a scalar starts.
      const before = raw.slice(0, index).trimEnd();
      // At the start of the value, after "key: " or "- ", or right after a flow indicator: never inside a plain scalar.
      if (before === '' || /(?:^|\s)(?:-|[^\s]*:)$/u.test(before) && /\s$/u.test(raw.slice(0, index)) || /[[{,]$/u.test(before)) quote = char;
    } else if (char === '#' && (index === 0 || raw[index - 1] === ' ')) return raw.slice(0, index);
  }
  if (quote !== null) throw new DeclSyntaxError(no, 'unterminated quoted scalar');
  return raw;
}

function lines(text: string): Line[] {
  const result: Line[] = [];
  text.split(/\r?\n/u).forEach((raw, index) => {
    const no = index + 1;
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(raw) || raw.includes('\r')) throw new DeclSyntaxError(no, 'control characters are not accepted');
    const indentText = /^[ \t]*/u.exec(raw)![0];
    if (indentText.includes('\t')) throw new DeclSyntaxError(no, 'indent with spaces, not tabs');
    const body = stripComment(raw, no).trimEnd();
    if (body.trim() === '') return;
    if (body.includes('\t')) throw new DeclSyntaxError(no, 'tabs are not accepted');
    const content = body.slice(indentText.length);
    if (indentText.length === 0 && (content === '---' || content === '...' || content.startsWith('--- ') || content.startsWith('%')))
      throw new DeclSyntaxError(no, 'document markers and directives are not accepted: one declaration per file');
    result.push({ no, indent: indentText.length, text: content });
  });
  return result;
}

function parseYaml(text: string): Json {
  const all = lines(text);
  if (!all.length) throw new DeclSyntaxError(0, 'the declaration is empty');
  let at = 0;
  if (all[0]!.indent !== 0) throw new DeclSyntaxError(all[0]!.no, 'the document must start at column 1');

  function block(indent: number): Json {
    const first = all[at]!;
    return first.text === '-' || first.text.startsWith('- ') ? sequence(indent) : mapping(indent);
  }

  function mapping(indent: number): Json {
    const result: Record<string, Json> = {};
    while (at < all.length && all[at]!.indent === indent) {
      const line = all[at]!;
      if (line.text === '-' || line.text.startsWith('- ')) throw new DeclSyntaxError(line.no, 'a sequence item where a mapping key was expected');
      const [key, rest] = splitKey(line.text, line.no);
      if (Object.hasOwn(result, key)) throw new DeclSyntaxError(line.no, 'a duplicate key');
      at++;
      result[key] = rest === '' ? nested(indent, line.no) : scalarOrFlow(rest, line.no);
    }
    if (at < all.length && all[at]!.indent > indent) throw new DeclSyntaxError(all[at]!.no, 'unexpected indentation');
    return result;
  }

  /** What follows `key:` with nothing after it: a deeper block, or a sequence at the key's own indent. */
  function nested(indent: number, no: number): Json {
    const next = all[at];
    if (next && next.indent > indent) return block(next.indent);
    if (next && next.indent === indent && (next.text === '-' || next.text.startsWith('- '))) return sequence(indent);
    throw new DeclSyntaxError(no, 'a key without a value: write null, [] or {} explicitly');
  }

  function sequence(indent: number): Json {
    const result: Json[] = [];
    while (at < all.length && all[at]!.indent === indent && (all[at]!.text === '-' || all[at]!.text.startsWith('- '))) {
      const line = all[at]!;
      const rest = line.text === '-' ? '' : line.text.slice(2).replace(/^ +/u, '');
      const offset = line.text.length - rest.length;
      at++;
      if (rest === '') {
        const next = all[at];
        if (!next || next.indent <= indent) throw new DeclSyntaxError(line.no, 'an empty sequence item: write null explicitly');
        result.push(block(next.indent));
      } else if (isKeyLine(rest)) {
        // `- key: value` opens a mapping whose further keys sit at the column of `key`.
        all[at - 1] = { no: line.no, indent: indent + offset, text: rest };
        at--;
        result.push(mapping(indent + offset));
      } else result.push(scalarOrFlow(rest, line.no));
    }
    return result;
  }

  const value = block(0);
  if (at !== all.length) throw new DeclSyntaxError(all[at]!.no, 'unexpected content');
  return value;
}

function isKeyLine(text: string): boolean {
  const match = /^([^\s:'"[\]{},#]+):(?: |$)/u.exec(text);
  return match !== null;
}

function splitKey(text: string, no: number): [string, string] {
  if (text.startsWith('? ') || text === '?') throw new DeclSyntaxError(no, 'complex keys are not accepted');
  const match = /^([^\s:'"[\]{},#]+):(?: +(.*)|)$/u.exec(text);
  if (!match) throw new DeclSyntaxError(no, 'expected "key: value"');
  const key = match[1]!;
  if (key === '<<') throw new DeclSyntaxError(no, 'merge keys are not accepted');
  if (!KEY.test(key) || PROTO.has(key)) throw new DeclSyntaxError(no, 'a key must match ' + KEY.source + ' and not be ' + [...PROTO].join(', '));
  return [key, (match[2] ?? '').trim()];
}

function scalarOrFlow(text: string, no: number): Json {
  const reader = new Flow(text, no);
  const value = reader.value();
  reader.end();
  return value;
}

/** Single-line flow values: a flow collection or a scalar. */
class Flow {
  private at = 0;
  constructor(private readonly text: string, private readonly no: number) {}

  private fail(message: string): never { throw new DeclSyntaxError(this.no, message); }
  private space(): void { while (this.text[this.at] === ' ') this.at++; }

  end(): void { this.space(); if (this.at !== this.text.length) this.fail('unexpected text after a value'); }

  value(inFlow = false): Json {
    this.space();
    const char = this.text[this.at];
    if (char === undefined) this.fail('a value is missing');
    if (char === '[') return this.list();
    if (char === '{') return this.map();
    if (char === '"') return this.double();
    if (char === "'") return this.single();
    if ('&*!|>%@`'.includes(char)) this.fail('anchors, aliases, tags, block scalars and reserved indicators are not accepted');
    if (',]}#'.includes(char)) this.fail('a plain scalar cannot start with ' + JSON.stringify(char) + ': quote the value');
    return this.plain(inFlow);
  }

  private list(): Json[] {
    const result: Json[] = [];
    this.at++;
    this.space();
    if (this.text[this.at] === ']') { this.at++; return result; }
    for (;;) {
      result.push(this.value(true));
      this.space();
      const char = this.text[this.at++];
      if (char === ']') return result;
      if (char !== ',') this.fail('expected , or ] in a flow sequence');
    }
  }

  private map(): Record<string, Json> {
    const result: Record<string, Json> = {};
    this.at++;
    this.space();
    if (this.text[this.at] === '}') { this.at++; return result; }
    for (;;) {
      this.space();
      const match = /^([^\s:'"[\]{},#]+):(?= )/u.exec(this.text.slice(this.at));
      if (!match) this.fail('expected "key: value" in a flow mapping');
      const key = match[1]!;
      if (key === '<<') this.fail('merge keys are not accepted');
      if (!KEY.test(key) || PROTO.has(key)) this.fail('a key must match ' + KEY.source + ' and not be ' + [...PROTO].join(', '));
      if (Object.hasOwn(result, key)) this.fail('a duplicate key');
      this.at += match[0].length;
      result[key] = this.value(true);
      this.space();
      const char = this.text[this.at++];
      if (char === '}') return result;
      if (char !== ',') this.fail('expected , or } in a flow mapping');
    }
  }

  private double(): string {
    const start = this.at++;
    while (this.at < this.text.length && this.text[this.at] !== '"') {
      if (this.text[this.at] === '\\') {
        const escape = this.text[this.at + 1];
        if (escape === undefined || !'"\\/bfnrtu'.includes(escape)) this.fail('only JSON escapes are accepted in a double-quoted scalar');
        this.at++;
      }
      this.at++;
    }
    if (this.text[this.at] !== '"') this.fail('unterminated double-quoted scalar');
    this.at++;
    try { return JSON.parse(this.text.slice(start, this.at)) as string; } catch { return this.fail('invalid double-quoted scalar'); }
  }

  private single(): string {
    let result = '';
    this.at++;
    for (;;) {
      const char = this.text[this.at++];
      if (char === undefined) this.fail('unterminated single-quoted scalar');
      if (char === "'") {
        if (this.text[this.at] === "'") { result += "'"; this.at++; continue; }
        return result;
      }
      result += char;
    }
  }

  private plain(inFlow: boolean): Json {
    const start = this.at;
    while (this.at < this.text.length) {
      const char = this.text[this.at]!;
      if (inFlow && ',[]{}'.includes(char)) break;
      if (char === ':' && (this.text[this.at + 1] === ' ' || this.at + 1 === this.text.length)) this.fail('": " inside a plain scalar: quote the value');
      this.at++;
    }
    const word = this.text.slice(start, this.at).trimEnd();
    if (word === '') this.fail('a value is missing');
    if (word.startsWith('- ') || word === '-' || word.startsWith('? ')) this.fail('an indicator starts this plain scalar: quote the value');
    if (word === 'null' || word === '~') return null;
    if (word === 'true') return true;
    if (word === 'false') return false;
    if (AMBIGUOUS_BOOL.test(word)) this.fail('a plain scalar that reads differently in YAML 1.1 and 1.2: quote it, or write true, false or null');
    if (INTEGER.test(word)) {
      const number = Number(word);
      if (!Number.isSafeInteger(number)) this.fail('an integer outside the safe range: quote it');
      return number;
    }
    if (NUMBERISH.test(word)) this.fail('a plain scalar that could be read as a number: quote it');
    if (SEXAGESIMAL.test(word) || TIMESTAMP.test(word)) this.fail('a plain scalar that is a number or a date in YAML 1.1: quote it');
    return word;
  }
}

function directory(dir: string): boolean {
  try { return path.isAbsolute(dir) && fs.realpathSync(dir) === dir && fs.lstatSync(dir).isDirectory(); }
  catch { return false; }
}
function absent(file: string): boolean {
  try { fs.lstatSync(file); return false; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT'; }
}

/** `/session new`: the memory in use can be the conversation's own, beside the one the recipe names. The Host finds it through sessions.json. */
const ofSession = (pack: string, installed: string): boolean => pack.startsWith(installed + '-') && /^[0-9a-f]{8}$/u.test(pack.slice(installed.length + 1));

/** The strategies that keep the memory: alone, and beside the summaries that the autobiographical one writes. */
const KEEPS_MEMORY: readonly unknown[] = ['bundle-memory', 'bundle-memory-autobiographical'];
/** `config.pack: false`: an agent of this template without Bundle Memory. It has no pack, and nothing in its recipe may ask for one. */
const withoutPack = (config: unknown): boolean => object(config)?.pack === false;

function packChecks(request: CheckRequest): Check[] {
  const { recipe, externals, paths, git } = request;
  const r = object(recipe), a = object(r?.agent);
  if (withoutPack(request.config)) {
    const ok = object(a?.strategy)?.type === 'autobiographical' && !object(r?.extensions)?.['bundle-memory'] && !object(r?.mcpServers)?.memory && !externals.memory;
    return [{ name: 'memory.recipe', ok, detail: ok ? 'the agent keeps summaries of its conversation alone, and no pack'
      : 'an agent without a pack takes the autobiographical strategy alone, without the bundle-memory extension and its server', ...(ok ? {} : { code: 'recipe' }) }];
  }
  const config = object(object(object(r?.extensions)?.['bundle-memory'])?.config);
  const server = object(object(r?.mcpServers)?.memory);
  const key = externals.memory?.data;
  const pack = key && Object.hasOwn(paths.state, key) ? paths.state[key] : undefined;
  const fail = (detail: string): Check[] => [{ name: 'memory.recipe', ok: false, detail, code: 'recipe' }];
  if (!git || !key || !pack || !server || !Array.isArray(server.args)) return fail('externals.memory.data must select a declared Git pack and identity');
  if ((object(request.config)?.pack ?? 'pack') !== key) return fail('config.pack must name the same pack as externals.memory.data');
  if (!KEEPS_MEMORY.includes(object(a?.strategy)?.type)) return fail('agent.strategy.type must be bundle-memory or bundle-memory-autobiographical');
  if ((a?.systemPrompt ?? '') !== '') return fail('agent.systemPrompt must be empty (the pack owns the system prompt)');
  // In prepare, the selected path may be a scratch clone; the pinned effective recipe still names the live path.
  // The core has checked the actual positional external argument against the live path in the declaration.
  const serve = externals.memory?.script === undefined ? 0 : 1;
  if (typeof config?.bundlePath !== 'string' || server.args.length !== serve + 2 || server.args[serve] !== 'serve'
    || server.args[serve + 1] !== config.bundlePath || (pack !== config.bundlePath && !ofSession(pack, config.bundlePath) && !request.fresh?.includes(key)))
    return fail('the extension bundlePath must match the positional external pack path in the effective recipe');
  // A Host that publishes the memory in Git takes the DNA from its commits, and has no use for a pin, also where an older recipe has one.
  const dna = config.gitPublication === true ? undefined : config.dnaSha256;
  if (config.gitPublication !== true && (typeof dna !== 'string' || !SHA.test(dna))) return fail('the effective recipe must pin the pack DNA digest');
  if (request.phase === 'plan' && absent(pack))
    return [{ name: 'memory.pack', ok: true, detail: 'pack does not exist yet; prepare checks its seed before publication' }];
  if (!directory(pack) || !directory(path.join(pack, '.git')))
    return [{ name: 'memory.pack', ok: false, detail: 'the selected state path is not a real Git pack directory', code: 'pack' }];
  const env = { env: (object(server.env) ?? {}) as Record<string, string>, inheritEnv: server.inheritEnv === true };
  return [checkDna(pack, typeof dna === 'string' ? dna.toLowerCase() : undefined), checkPolicy(pack),
    checkMemoryType(pack, object(config.nativeReview)?.v1TimelineFiles === true),
    checkIdentity(pack, effectiveOkfyEnv(request.unit_env, env), git)];
}

function wireChecks(checks: Check[]): Check[] {
  // Details are fixed text (plus digest/length/error code), never raw Git output or file contents.
  return checks.map(check => ({ ...check, detail: check.detail.replace(/[^ -~]/gu, '?').slice(0, 160) }));
}
export function check(request: CheckRequest) {
  const checks = wireChecks(packChecks(request));
  // No compatibility assertion for a different profile has been established by these checks.
  return { protocol: PROTOCOL, hook: 'check', checks, ...(request.phase === 'upgrade' && request.transition ? {
    compatibility: { from: request.transition.from.sha256, to: request.transition.to.sha256, compatible: false, basis: 'not_assessed' },
  } : {}) };
}

// Readback diagnostics, not milestone evidence. The Host writes snapshot-strategy Set updates to
// sessions/<id>/records.log. Inspect framed, checksummed log metadata without opening a Chronicle
// store handle, repairing the log, or trying to recover the active branch/checkpoint.
const REVIEW_SLOT = 'bundle-memory:okfy-state';
const FATAL_UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

const STATE_FRAME_LIMIT = 16 << 20;
const SLOT_LIMIT = 1 << 16;
const STATE_UPDATE = Buffer.from('state_update');

/** Positional, bounded readahead for frame headers and checksum chunks. */
class LogReader {
  private readonly buffer = Buffer.alloc(1 << 16);
  private start = 0;
  private length = 0;
  constructor(private readonly fd: number, private readonly size: number) {}
  read(position: number, length: number): Buffer {
    if (length > this.buffer.length) return readExactly(this.fd, Buffer.alloc(length), position);
    if (position < this.start || position + length > this.start + this.length) {
      this.start = position;
      this.length = Math.min(this.buffer.length, this.size - position);
      readExactly(this.fd, this.buffer.subarray(0, this.length), position);
    }
    return this.buffer.subarray(position - this.start, position - this.start + length);
  }
}

/** Chronicle v1 record framing, LE; the checksum covers the payload, not the header. */
function inspectFrames(fd: number, size: number, visit: (id: bigint, branch: bigint, sequence: bigint, payload: Buffer) => void): bigint {
  let at = 0, last = 0n, lastOversized = 0n;
  const log = new LogReader(fd, size);
  const advance = (length: number) => {
    if (length > size - at) throw new Error('truncated record');
    const start = at;
    at += length;
    return start;
  };
  const take = (length: number) => log.read(advance(length), length);
  while (at < size) {
    const header = take(40);
    if (header.subarray(0, 6).toString('hex') !== '524543000100') throw new Error('unsupported record framing');
    const id = header.readBigUInt64LE(6), sequence = header.readBigUInt64LE(14), branch = header.readBigUInt64LE(22);
    if (id <= last || !branch || !sequence) throw new Error('invalid record coordinates');
    last = id;
    const isState = take(header.readUInt16LE(38)).equals(STATE_UPDATE);
    const encoding = take(1)[0];
    if (isState && encoding !== 1) throw new Error('unsupported state update encoding');
    const length = take(4).readUInt32LE();
    const start = advance(length);
    advance(8 * take(2).readUInt16LE());
    advance(8 * take(2).readUInt16LE());
    const expected = take(4).readUInt32LE();
    if (isState && length <= STATE_FRAME_LIMIT) {
      const payload = log.read(start, length);
      if (crc32(payload) !== expected) throw new Error('invalid record checksum');
      visit(id, branch, sequence, payload);
    } else {
      // Opaque and oversized frames still have their entire payload checksummed.
      let checksum = 0;
      for (let offset = 0; offset < length;) {
        const block = log.read(start + offset, Math.min(1 << 16, length - offset));
        checksum = crc32(block, checksum);
        offset += block.length;
      }
      if (checksum !== expected) throw new Error('invalid record checksum');
      if (isState) lastOversized = id;
    }
  }
  return lastOversized;
}

/** Only the MessagePack primitives needed by Chronicle's StateUpdateRecord envelope. */
class StateEnvelope {
  private at = 0;
  constructor(private readonly bytes: Buffer) {}
  private take(size: number): Buffer {
    if (size > this.bytes.length - this.at) throw new Error('truncated state update');
    const part = this.bytes.subarray(this.at, this.at + size);
    this.at += size;
    return part;
  }
  private byte(): number { return this.take(1)[0]!; }
  private uint(tag: number): bigint {
    if (tag <= 0x7f) return BigInt(tag);
    if (tag === 0xcc) return BigInt(this.byte());
    if (tag === 0xcd) return BigInt(this.take(2).readUInt16BE());
    if (tag === 0xce) return BigInt(this.take(4).readUInt32BE());
    if (tag === 0xcf) return this.take(8).readBigUInt64BE();
    throw new Error('unsupported unsigned integer');
  }
  private text(tag = this.byte()): string {
    const size = (tag & 0xe0) === 0xa0 ? tag & 31 : tag === 0xd9 ? this.byte() :
      tag === 0xda ? this.take(2).readUInt16BE() : tag === 0xdb ? this.take(4).readUInt32BE() : -1;
    if (size < 0) throw new Error('unsupported string');
    return FATAL_UTF8.decode(this.take(size));
  }
  private skip(depth = 0): void {
    if (depth > 32) throw new Error('state operation nesting limit');
    const tag = this.byte();
    if (tag <= 0x7f || tag >= 0xe0 || tag === 0xc0 || tag === 0xc2 || tag === 0xc3) return;
    if ((tag & 0xe0) === 0xa0 || tag === 0xd9 || tag === 0xda || tag === 0xdb) { this.text(tag); return; }
    if (tag >= 0xcc && tag <= 0xcf) { this.uint(tag); return; }
    if (tag >= 0xd0 && tag <= 0xd3) { this.take(1 << (tag - 0xd0)); return; }
    if (tag === 0xca || tag === 0xcb) { this.take(tag === 0xca ? 4 : 8); return; }
    if (tag >= 0xc4 && tag <= 0xc6) { this.binary(tag); return; }
    const map = (tag & 0xf0) === 0x80 || tag === 0xde || tag === 0xdf;
    const count = ((tag & 0xf0) === 0x90 || (tag & 0xf0) === 0x80) ? tag & 15 :
      tag === 0xdc || tag === 0xde ? this.take(2).readUInt16BE() :
      tag === 0xdd || tag === 0xdf ? this.take(4).readUInt32BE() : -1;
    if (count < 0) throw new Error('unsupported state operation value');
    for (let i = 0; i < count * (map ? 2 : 1); i++) this.skip(depth + 1);
  }
  private binary(tag: number): Buffer {
    const size = tag === 0xc4 ? this.byte() : tag === 0xc5 ? this.take(2).readUInt16BE() :
      tag === 0xc6 ? this.take(4).readUInt32BE() : -1;
    if (size < 0) throw new Error('unsupported state value encoding');
    return this.take(size);
  }
  review(sequence: bigint): { id: string; json: Buffer } | null {
    // The envelope is six named fields. Don't rely on their serialization order.
    if (this.byte() !== 0x86) throw new Error('unsupported state envelope');
    const fields = new Set<string>();
    let id = '', seq = -1n, operation: Buffer | undefined;
    for (let i = 0; i < 6; ++i) {
      const key = this.text();
      if (fields.has(key)) throw new Error('duplicate state envelope field');
      fields.add(key);
      switch (key) {
        case 'state_id': id = this.text(); break;
        case 'global_sequence': seq = this.uint(this.byte()); break;
        case 'operation': {
          const start = this.at;
          this.skip();
          operation = this.bytes.subarray(start, this.at);
          break;
        }
        case 'record_id': case 'timestamp': case 'prev_update_offset': this.skip(); break;
        default: throw new Error('unsupported state envelope field');
      }
    }
    if (this.at !== this.bytes.length || !id || seq !== sequence || !operation) throw new Error('invalid state envelope');
    if (id !== REVIEW_SLOT && !id.endsWith('/' + REVIEW_SLOT)) return null;
    const op = new StateEnvelope(operation);
    if (op.byte() !== 0x81 || op.text() !== 'Set') throw new Error('unsupported Review update');
    const json = op.binary(op.byte());
    if (op.at !== operation.length) throw new Error('invalid Review update');
    return { id, json };
  }
}

function generation(value: unknown, prefix: 'active' | 'pending', through: number): Record<string, Scalar> {
  const g = object(value);
  if (!g || !counter(g.gen) || g.tag !== 'gen.' + g.gen || !counter(g.reviewedThroughSequence)
    || g.reviewedThroughSequence > through || (g.gitCommit !== null && (typeof g.gitCommit !== 'string' || !/^[0-9a-f]{40,64}$/u.test(g.gitCommit))))
    throw new Error('invalid Review generation');
  // Only fixed-shape metadata leaves the hook. In particular, note names, core data and provenance never do.
  return { [prefix + 'Gen']: g.gen, [prefix + 'Tag']: g.tag,
    [prefix + 'GitCommit']: g.gitCommit, [prefix + 'Through']: g.reviewedThroughSequence };
}
const counter = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
function loggedBoundary(json: Buffer, sequence: bigint): Record<string, Scalar> {
  const raw = object(JSON.parse(FATAL_UTF8.decode(json)));
  if (!raw || raw.version !== 3 || typeof raw.dnaSha256 !== 'string' || !SHA.test(raw.dnaSha256)
    || !counter(raw.anchor) || !counter(raw.reviewedThroughSequence)
    || BigInt(raw.anchor) > sequence || BigInt(raw.reviewedThroughSequence) > sequence)
    throw new Error('invalid Review boundary');
  const active = generation(raw.activeGeneration, 'active', raw.reviewedThroughSequence);
  const pending = raw.pendingGeneration === null ? { pendingGen: null } : generation(raw.pendingGeneration, 'pending', raw.reviewedThroughSequence);
  if (typeof pending.pendingGen === 'number'
    && (pending.pendingGen !== (active.activeGen as number) + 1 || (pending.pendingThrough as number) < (active.activeThrough as number)))
    throw new Error('invalid pending generation');
  return { loggedVersion: 3, loggedDnaSha256: raw.dnaSha256, loggedAnchor: raw.anchor,
    loggedReviewedThroughSequence: raw.reviewedThroughSequence, ...active, ...pending };
}

function checkStore(copy: string, buildApp: string): { check: Check; values: Record<string, Scalar> } {
  const name = 'memory.store.sessions';
  try {
    // Check the prepared build supplies the expected API. Loading it is not a store open.
    const dependency = path.join(buildApp, 'node_modules', '@animalabs', 'chronicle');
    const chronicle = createRequire(path.join(buildApp, 'package.json'))(dependency);
    if (typeof chronicle.JsStore !== 'function') throw new Error('no store ABI');
    if (!directory(copy)) throw new Error('no data_dir copy');
    const sessionsDir = path.join(copy, 'sessions');
    const sessions = absent(sessionsDir) ? [] : (() => {
      if (!directory(sessionsDir)) throw new Error('invalid sessions directory');
      return fs.readdirSync(sessionsDir).sort();
    })();
    let slots = 0, last: Record<string, Scalar> = {}, withinBudget = true;
    for (const leaf of sessions) {
      const session = path.join(sessionsDir, leaf);
      if (!directory(session)) throw new Error('invalid session directory');
      if (!readPlainFile(path.join(session, 'MANIFEST'), 'store manifest', 5).equals(Buffer.from('5253540001', 'hex')))
        throw new Error('unsupported store manifest');
      const heads = new Map<string, { frame: bigint; value: Record<string, Scalar> | null }>();
      const lastOversized = withPlainFile(path.join(session, 'records.log'), 'record log', (fd, size) => inspectFrames(fd, size, (frame, branch, sequence, payload) => {
        const record = new StateEnvelope(payload).review(sequence);
        if (!record) return;
        const key = branch + '/' + createHash('sha256').update(record.id).digest('hex');
        if (heads.size >= SLOT_LIMIT && !heads.has(key)) { withinBudget = false; return; }
        // Only the latest logged Set per slot is relevant. Keep a small projection (or an invalid
        // marker), never the frame, a JSON buffer, or the full branch state across frames.
        try { heads.set(key, { frame, value: loggedBoundary(record.json, sequence) }); }
        catch { heads.set(key, { frame, value: null }); }
      }));
      withinBudget &&= lastOversized === 0n;
      slots += heads.size;
      for (const head of heads.values()) {
        // Damage is conclusive unless a later oversized frame could have superseded this head.
        if (head.value === null) {
          if (head.frame > lastOversized) throw new Error('invalid Review boundary');
        } else last = head.value;
      }
    }
    if (!withinBudget) return { check: { name, ok: true, detail: 'copied session log exceeds the state inspection budget', code: 'inspection_budget' }, values: {} };
    return { check: { name, ok: true, detail: sessions.length ? 'copied session logs inspected without opening a store' : 'no session store yet' },
      values: { sessionCount: sessions.length, loggedReviewSlots: slots, ...(slots === 1 ? last : {}) } };
  } catch {
    return { check: { name, ok: false, detail: 'a copied session log or the prepared reader ABI could not be verified', code: 'unreadable' }, values: {} };
  }
}

export function state(request: StateRequest) {
  const key = object(request.config)?.pack ?? 'pack';
  const pack = typeof key === 'string' && Object.hasOwn(request.copies, key) ? request.copies[key] : undefined;
  const store = checkStore(request.copies.data_dir!, request.build_app);
  const checks = [store.check];
  if (withoutPack(request.config)) return { protocol: PROTOCOL, hook: 'state', checks: wireChecks(checks), values: store.check.code === 'inspection_budget' ? {} : store.values };
  let packDnaSha256: string | null = null, read = false;
  if (pack && directory(pack)) {
    // A DNA that cannot be used is the matter of the check `memory.dna`, which knows what it means for the agent.
    try { packDnaSha256 = readDnaManifest(pack).sha256; read = true; } catch (error) { read = error instanceof DnaLayoutError; }
    checks.push(checkPolicy(pack), checkMemoryType(pack));
  }
  checks.push({ name: 'memory.pack_snapshot', ok: read, detail: packDnaSha256 ? 'pack DNA was read from the copy'
    : read ? 'the copy of the pack was read; its DNA cannot be used as it is' : 'the copy of the pack or its DNA could not be read' });
  return { protocol: PROTOCOL, hook: 'state', checks: wireChecks(checks),
    values: store.check.code === 'inspection_budget' ? {} : { ...store.values, packDnaSha256 } };
}

// No milestone export: persisted version 3 has no request/policy binding. A matching DNA digest or a logged
// boundary cannot show which release recorded it. Never promote this diagnostic to a milestone.

// ---------------------------------------------------------------------------------------------------------------------
// Host admission: the Host CLI that checks a build's runtime recipe and DATA_DIR before a start
// (connectome-host's `--admission-only` mode). Kitchen's core names no strategy: this plugin declares which check
// runs (the script inside the Host app and its closed verdict schema), and Kitchen runs it (src/kitchen/host-admission.ts)
// from the target release's own Host app. The answer depends on no Host commit: the pin fixes which release is checked,
// never whether a check is named. A release whose Host app lacks the script is refused (`script-missing`: not
// activatable), and one whose CLI answers outside this schema is refused too (`unparsable`); no pin is a key here.

const HOST_ADMISSION_SCRIPT = 'extensions/bundle-memory/scripts/preflight-bundle-memory.ts';
const NO_FACTS: [string[], string[]] = [[], []];
const codeTable = (list: string[], facts: Record<string, [string[], string[]]> = {}) =>
  Object.fromEntries(list.map(code => [code, facts[code] ?? NO_FACTS]));
/**
 * The verdict schema of that CLI: the fixed codes each admission-only check can report (CODE_TEXT in the script's own
 * preflight-bundle-memory-report.ts, by the check in preflight-bundle-memory-check.ts that raises them), the facts each
 * carries, the fact order and types (FACT_TYPES) and the CLI's own refusals (RUN_FAILURE_TEXT). It lists the codes of
 * every Host this plugin serves; a code it does not know is refused without its name. The same table in
 * test/unit/kitchen-host-admission.test.js is held against the real Host.
 */
const VERDICT_SCHEMA = {
  facts: [['extensions', 'count'], ['migrationPending', 'boolean'], ['sessionIds', 'count'], ['notOptedIn', 'count'],
    ['memoryConnectors', 'count'], ['connectors', 'count'], ['reselects', 'boolean']],
  codes: {
    recipe: codeTable(['ok', 'recipe-url', 'recipe-not-found', 'recipe-not-regular', 'recipe-unreadable', 'recipe-invalid-json',
      'recipe-env-unset', 'recipe-guidance-env-reference', 'recipe-invalid', 'recipe-strategy', 'recipe-system-prompt',
      'recipe-context-unfit', 'recipe-extensions', 'recipe-extension-kind', 'recipe-extension-path', 'build-extension-missing'],
    { 'recipe-extensions': [['extensions'], []] }),
    'host-isolation': codeTable(['ok', 'bundle-memory-config-invalid', 'legacy-store', 'session-layout-refused', 'session-not-reselectable', 'facts-not-turned-on',
      'session-index-not-regular',
      'session-index-unreadable', 'session-id-not-plain', 'sessions-symlink', 'sessions-not-directory', 'sessions-outside',
      'sessions-symlink-inside', 'sessions-special-file', 'sessions-mount-point', 'sessions-changed', 'server-file-not-regular',
      'overlay-not-regular', 'server-files-invalid', 'extension-no-tool-isolation', 'layout-changed', 'recipe-changed',
      'server-files-changed', 'build-changed', 'admission-refused', 'admission-error', 'companion-extensions',
      'workspace-module-enabled', 'workspace-reaches-memory', 'tool-presentation', 'module-not-supported', 'incompatible-features', 'connector-set',
      'connector-embedded-id', 'duplicate-connector-id', 'memory-launcher', 'memory-bundle-mismatch', 'bundle-not-standalone',
      'store-bundle-overlap', 'memory-enabled-tools', 'duplicate-tool-prefix', 'connector-refused', 'connector-unsupported-fields',
      'connector-tool-prefix', 'connector-launcher', 'connector-enabled-tools', 'connector-protected-path', 'shell-frontend-args',
      'shell-frontend-package', 'shell-env', 'shell-daemon-address', 'zulip-upload-roots', 'zulip-relative-state-path',
      'zulip-session-id'],
    { ok: [['connectors'], ['reselects']], 'legacy-store': [['migrationPending'], []], 'session-id-not-plain': [['sessionIds'], []],
      'connector-set': [['notOptedIn'], ['memoryConnectors']] }),
  },
  errors: ['preflight-timeout', 'preflight-child-exit', 'preflight-child-signal', 'preflight-child-failed', 'preflight-no-report', 'preflight-report-too-large',
    'preflight-report-invalid', 'preflight-error'],
};
type HostAdmissionRequest = { config: unknown; host: { commit: string } };
/** The check this strategy runs, the same for every Host commit: the target release's Host app carries it, or is refused. */
export function host_admission(_request: HostAdmissionRequest) {
  return { protocol: PROTOCOL, hook: 'host_admission', preflight: { script: HOST_ADMISSION_SCRIPT, schema: VERDICT_SCHEMA } };
}
