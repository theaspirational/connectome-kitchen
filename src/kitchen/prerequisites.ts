/**
 * The machine's prerequisites (Bun, Python; Node only where a template's Git form or an enabled connector needs it; and
 * the Codex CLI for the local Codex route): Kitchen ships none of them (src/kitchen/system-tools.ts). This module checks
 * each one, shows what it found, and on a terminal offers to install the missing or older ones with official,
 * checksum-verified methods, running nothing until the user confirms.
 *
 * - Bun: the oven-sh/bun GitHub release zip, checked against the release's SHASUMS256.txt, installed to /usr/local/bin.
 * - Python: the distribution's own python3.M and python3.M-venv packages (apt), only where the default archive has them.
 * - Node: the nodejs.org binary tarball, checked against the release's SHASUMS256.txt, unpacked into /usr/local.
 * - Codex CLI: `bun add -g @openai/codex@<version>` with the root-owned Bun, its global directory under /usr/local/lib
 *   and its command in /usr/local/bin (Bun checks the registry's integrity hash and runs no install scripts). Kitchen
 *   runs the CLI's native executable from that package, not its Node wrapper (src/kitchen/agent-cli.ts).
 *
 * Every installed file is root-owned (the administrator's kitchen-store helper runs Bun and Python as root from
 * /usr/local/bin or /usr/bin). As the agent account the privileged commands run through sudo, which asks for the
 * password on the terminal; Kitchen never sees or keeps it. Downloads land in a private scratch directory and are
 * refused on a checksum mismatch before anything privileged runs. Ubuntu and Debian on x86-64 only; elsewhere, and
 * without a terminal, Kitchen prints the commands (or where to get the tool) instead.
 *
 * macOS on Apple silicon has its own sources for the same tools (macPlan), all under /opt/connectome: Bun's darwin build,
 * a CPython from python-build-standalone (Apple ships none with the wheels' ABI, and Homebrew's is not root's), and the
 * Codex CLI the same way.
 */
import fs from 'node:fs';
import { accountInfo } from '../io/account.js';
import { ADMIN_BIN, ADMIN_LIB, MAC, SYSTEM_DIRS } from '../io/platform.js';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import zlib from 'node:zlib';
import { download, systemTransport, type Transport } from './download.js';
import { KitchenError } from './errors.js';
import type { KitchenUI } from './prompt.js';
import { bunVersion, nodeVersion, defaultPython, inspectSystemBun, inspectSystemPython, versionAtLeast, versionCore } from './system-tools.js';
import { probePython, rootControlled, cpythonTag, type PythonFacts } from './python-venv.js';
import { systemCli } from './agent-cli.js';
import { defaultBun } from './atomic.js';
import { missingOf, programCommands, programNeeds, programPath, isPinned, type Missing, type ProgramNeed } from './programs.js';
import { isSystemEngine, modelBindings, type Declaration, type PythonPin, type TemplateDeclaration } from './decl.js';

export type Tool = 'node' | 'bun' | 'python' | 'codex' | 'program';
export type State = 'ok' | 'missing' | 'old' | 'unusable' | 'optional';

/** What to check. `agent` also checks what the agent account runs (Kitchen's Bun, tools.bun/python/codex). */
export interface Need {
  scope: 'agent' | 'system';
  node?: string;
  /** What needs Node (the Git form's Cook adapter, or connectors), and where it must be (default /usr/local/bin, /usr/bin). */
  nodeFor?: string;
  nodeDirs?: readonly string[];
  bun?: string;
  python?: PythonPin;
  codex?: { min: string; required: boolean };
  tools?: { bun?: string; python?: string; codex?: string };
  /** Programs of other makers that the enabled connectors drive (src/kitchen/programs.ts). */
  programs?: readonly ProgramNeed[];
}

export interface Found {
  tool: Tool;
  title: string;
  minimum: string;
  state: State;
  required: boolean;
  /** Installing the standard root-owned copy (the plan below) would fix it. */
  installable: boolean;
  /** Python: the CPython wheel tags the template supports. */
  tags?: string[];
  /** What is needed, when "<minimum> or newer" does not say it (Python: the minor versions the wheels are for). */
  needs?: string;
  version?: string;
  path?: string;
  detail: string;
  notes?: string[];
  /** A program of another maker, and what is missing of it. */
  program?: ProgramNeed & { missing: Missing };
}

export interface Platform { id: string; versionId: string; name: string; arch: string; avx2: boolean }

/** The machine: /etc/os-release, the CPU architecture, and whether the CPU has AVX2 (Bun's baseline build otherwise). */
export function readPlatform(): Platform {
  if (MAC) return { id: 'macos', versionId: '', name: 'macOS', arch: process.arch, avx2: false };
  const fields: Record<string, string> = {};
  try {
    for (const line of fs.readFileSync('/etc/os-release', 'utf8').split('\n')) {
      const m = /^([A-Z_]+)=(.*)$/u.exec(line.trim());
      if (m) fields[m[1]!] = m[2]!.replace(/^(["'])(.*)\1$/u, '$2');
    }
  } catch { /* unknown system */ }
  let avx2 = false;
  try { avx2 = /^flags\s*:.*\bavx2\b/mu.test(fs.readFileSync('/proc/cpuinfo', 'utf8')); } catch { /* unknown */ }
  return { id: fields['ID'] ?? 'unknown', versionId: fields['VERSION_ID'] ?? '', name: fields['PRETTY_NAME'] ?? fields['NAME'] ?? 'this system',
    arch: process.arch, avx2 };
}

/** The python3.M that each release's default archive has (with python3.M-venv). Kitchen adds no other archive. */
const DEFAULT_PYTHON: Record<string, Record<string, string>> = {
  ubuntu: { '20.04': '3.8', '22.04': '3.10', '24.04': '3.12', '24.10': '3.12', '25.04': '3.13', '25.10': '3.13' },
  debian: { '11': '3.9', '12': '3.11', '13': '3.13' },
};
const onMac = (p: Platform) => p.id === 'macos' && p.arch === 'arm64';
const supported = (p: Platform) => ((p.id === 'ubuntu' || p.id === 'debian') && p.arch === 'x64') || onMac(p);

export const NODE_DOWNLOAD = 'https://nodejs.org/en/download';
export const BUN_DOWNLOAD = 'https://bun.com/docs/installation';
export const CODEX_PACKAGE = 'https://www.npmjs.com/package/@openai/codex';
/** Where Bun's global install keeps the Codex CLI package (root-owned; Kitchen runs its native executable). */
export const CODEX_GLOBAL_DIR = ADMIN_LIB + '/bun-global';
export const PYTHON_DOWNLOAD = 'https://www.python.org/downloads/';

export interface CheckSeams {
  /** Where the administrator's helper looks for Bun (and Kitchen for Node), in order (scripts/kitchen-store). */
  dirs?: readonly string[];
  owner?: Parameters<typeof rootControlled>[1];
  /** Kitchen's own runtime: Bun's version and path (absent while Kitchen runs on Node). */
  kitchenBun?: { version: string; path: string } | null;
  uid?: number;
}

const firstExecutable = (name: string, dirs: readonly string[]): string | undefined => dirs.map(dir => path.join(dir, name)).find(file => {
  try { const info = fs.statSync(file); return info.isFile() && (info.mode & 0o111) !== 0; } catch { return false; }
});
const resolved = (file: string): string => { try { return fs.realpathSync(file); } catch { return file; } };

interface Copy { state: Exclude<State, 'optional'>; path?: string; version?: string; detail: string }

/** The root-owned copy the helper runs (first executable in `dirs`), against `min`. */
function systemCopy(tool: 'node' | 'bun', min: string, seams: CheckSeams, dirs: readonly string[] = seams.dirs ?? SYSTEM_DIRS,
  why = 'the package helper runs it as root'): Copy {
  const title = tool === 'node' ? 'Node' : 'Bun';
  const where = dirs.map(dir => path.join(dir, tool)).join(' or ');
  const need = title + ' ' + min + ' or newer is needed at ' + where + ', owned by root (' + why + ')';
  const file = firstExecutable(tool, dirs);
  if (!file) return { state: 'missing', detail: need + '; there is none' };
  const real = resolved(file);
  try { rootControlled(real, seams.owner); }
  catch { return { state: 'unusable', path: file, detail: need + '; ' + file + ' (' + real + ') is not root-owned, or a directory above it is writable by others' }; }
  const version = tool === 'node' ? nodeVersion(real) : bunVersion(real);
  if (!version) return { state: 'unusable', path: file, detail: need + '; ' + file + ' does not report a ' + title + ' version' };
  if (!versionAtLeast(version, min)) return { state: 'old', path: file, version, detail: need + '; ' + file + ' is ' + title + ' ' + version };
  return { state: 'ok', path: file, version, detail: title + ' ' + version + ' at ' + file };
}

/** Node, where something needs it: root-owned at `need.nodeDirs` (the Git form's adapter; connectors at /usr/local/bin). */
function checkNode(min: string, need: Need, seams: CheckSeams): Found {
  const copy = systemCopy('node', min, seams, need.nodeDirs ?? seams.dirs ?? SYSTEM_DIRS, need.nodeFor ?? 'runs it');
  return { tool: 'node', title: 'Node.js', minimum: min, required: true, state: copy.state,
    installable: copy.state === 'missing' || copy.state === 'old', detail: copy.detail,
    ...(copy.version && { version: copy.version }), ...(copy.path && { path: copy.path }) };
}

function checkBun(min: string, need: Need, seams: CheckSeams): Found {
  const copy = systemCopy('bun', min, seams);
  const found: Found = { tool: 'bun', title: 'Bun', minimum: min, required: true, state: copy.state,
    installable: copy.state === 'missing' || copy.state === 'old', detail: copy.detail,
    ...(copy.version && { version: copy.version }), ...(copy.path && { path: copy.path }) };
  if (need.scope === 'agent') {
    // Kitchen itself runs on Bun: the one the kitchen launcher names (kitchen-bootstrap.sh).
    const own = seams.kitchenBun !== undefined ? seams.kitchenBun
      : process.versions['bun'] !== undefined ? { version: process.versions['bun'], path: process.execPath } : null;
    if (own && !versionAtLeast(versionCore(own.version) ?? '0.0.0', min)) {
      found.state = found.state === 'ok' ? 'old' : found.state;
      found.detail = 'connectome-kitchen runs on Bun ' + own.version + ' at ' + own.path + ', older than ' + min +
        '. Once a newer Bun is installed, run kitchen-bootstrap.sh again (KITCHEN_BUN=<its path>)' + (copy.state === 'ok' ? ' with ' + copy.path : '');
      return found;
    }
    const chosen = need.tools?.bun ?? defaultBun();
    const { bun, problem } = inspectSystemBun({ pins: { bun: { min_version: min } }, tools: { bun: chosen } } as Parameters<typeof inspectSystemBun>[0]);
    if (problem && copy.state === 'ok') {
      found.state = 'unusable';
      found.detail = problem.replace(/\. Install Bun from .*$/u, '') + '. The root-owned ' + copy.path + ' is Bun ' + copy.version +
        ': set tools.bun in the declaration to ' + copy.path + ', or put its directory first on PATH';
    } else if (problem && copy.state !== 'ok' && !(seams.dirs ?? SYSTEM_DIRS).includes(path.dirname(chosen)))
      found.notes = [problem.replace(/\. Install Bun from .*$/u, '')];
    else if (bun && resolved(bun.path) !== resolved(copy.path ?? '')) found.notes = ['The agent runs Bun ' + bun.version + ' at ' + bun.path];
  }
  return found;
}

/** The python3.M that apt would install for this template here, or why there is none. */
export function aptPython(pin: PythonPin, platform: Platform): { minor: string } | { reason: string } {
  if (onMac(platform)) return pin.tags.includes('cp312') ? { minor: '3.12' } : { reason: 'connectome-kitchen installs only CPython 3.12 on macOS' };
  const minor = DEFAULT_PYTHON[platform.id]?.[platform.versionId];
  const wanted = pin.tags.map(tag => '3.' + tag.slice(3)).join(' or ');
  if (!supported(platform)) return { reason: 'connectome-kitchen installs Python only on Ubuntu or Debian (x86-64); this is ' + platform.name };
  if (!minor) return { reason: platform.name + ' is not a release connectome-kitchen knows the Python of' };
  if (!pin.tags.includes(cpythonTag(minor + '.0')) || !versionAtLeast(minor + '.99', pin.min_version))
    return { reason: 'Python ' + wanted + ' is not in the default package archive of ' + platform.name + ' (it has Python ' + minor + '), and connectome-kitchen does not add other package archives' };
  return { minor };
}

function checkPython(pin: PythonPin, need: Need, platform: Platform, seams: CheckSeams): Found {
  const dirs = seams.dirs ?? SYSTEM_DIRS;
  const file = need.scope === 'agent' ? (need.tools?.python ?? defaultPython(pin.tags)) : defaultPython(pin.tags, { PATH: dirs.join(':') });
  const title = 'Python ' + pin.tags.map(tag => '3.' + tag.slice(3)).join('/');
  const found: Found = { tool: 'python', title, minimum: pin.min_version, tags: [...pin.tags], required: true, state: 'ok', installable: false, detail: '',
    needs: 'CPython ' + pin.tags.map(tag => '3.' + tag.slice(3) + '.x').join(' or ') + ' at least ' + pin.min_version + ', with venv' };
  let facts: PythonFacts | undefined, exists = true;
  try { const info = fs.statSync(file); exists = info.isFile() && (info.mode & 0o111) !== 0; } catch { exists = false; }
  if (exists) facts = probePython(resolved(file));
  const { python, problem } = inspectSystemPython({ pins: { python: pin }, tools: { python: file } });
  if (python) Object.assign(found, { version: python.version, path: file, detail: 'Python ' + python.version + ' at ' + file + ', with venv' });
  else {
    found.detail = problem!.replace(/ \(tools\.python is [^)]*\)/u, '');
    if (exists) found.path = file;
    if (facts) found.version = facts.version;
    // A Python of another minor version (3.13 where the wheels are for 3.12) means the right one is missing.
    found.state = !exists ? 'missing' : facts && facts.implementation === 'cpython' && !versionAtLeast(facts.version, pin.min_version) ? 'old'
      : facts && facts.implementation === 'cpython' && !pin.tags.includes(cpythonTag(facts.version)) ? 'missing' : 'unusable';
    if (found.state === 'missing') { delete found.path; delete found.version; }
  }
  // apt fixes it when its own interpreter (/usr/bin/python3.M) is missing or lacks venv/ensurepip.
  const apt = aptPython(pin, platform);
  if (found.state !== 'ok') {
    const target = (onMac(platform) ? ADMIN_BIN : '/usr/bin') + '/python' + ('minor' in apt ? apt.minor : pin.tags.map(tag => '3.' + tag.slice(3))[0]);
    const targetFacts = fs.existsSync(target) ? probePython(target) : undefined;
    found.installable = !targetFacts || !targetFacts.venv || !targetFacts.ensurepip;
    if (!found.installable) found.detail += '. ' + target + ' is usable: set tools.python in the declaration to ' + target + ', or put /usr/bin first on PATH';
  }
  return found;
}

function checkCodex(codex: NonNullable<Need['codex']>, need: Need, seams: CheckSeams): Found {
  const title = 'Codex CLI';
  const { username, homedir } = accountInfo();
  const decl = { tools: need.tools?.codex ? { codex: need.tools.codex } : {}, home: homedir, user: username,
    paths: { state: '/nonexistent' }, agent: { binding: 'prerequisites' } } as unknown as Declaration;
  let reason: string | undefined, old: { path: string; version: string } | undefined;
  const fact = systemCli('codex', decl, seams.uid ?? process.getuid!(), codex.min, (skip, at) => { reason = skip; old = at; });
  const why = 'needed only for the local Codex subscription route (Claude and Gate do not use it)';
  if (fact) return { tool: 'codex', title, minimum: codex.min, state: 'ok', required: codex.required, installable: false,
    version: fact.version, path: fact.path, detail: 'Codex CLI ' + fact.version + ' at ' + fact.path };
  const state: State = !codex.required ? 'optional' : reason === 'below-minimum' ? 'old' : reason === 'not-found' || reason === undefined ? 'missing' : 'unusable';
  const found = reason === 'below-minimum' ? (old ? old.path + ' is ' + old.version : 'the codex on PATH is older than ' + codex.min) : reason === 'not-found' || reason === undefined ? 'none is on PATH' : 'the codex found is not usable (' + reason + ')';
  return { tool: 'codex', title, minimum: codex.min, state, required: codex.required,
    installable: reason === 'not-found' || reason === 'below-minimum' || reason === undefined, ...old,
    detail: codex.required ? 'Codex CLI ' + codex.min + ' or newer is required for the local Codex subscription route; ' + found
      : 'optional: ' + why + '; ' + found + '. connectome-kitchen checks it again once the route is chosen' };
}

/** A program that a connector drives: unpacked here, root's, with the packages of the system that it needs. */
function checkProgram(need: ProgramNeed, seams: CheckSeams): Found {
  const { title, source } = need, missing = missingOf(source), whole = !missing.files && !missing.packages.length && !missing.profile;
  const version = isPinned(source) ? source.version : undefined, file = isPinned(source) ? programPath(source) : source.at;
  const found: Found = { tool: 'program', title: title + (version ? ' ' + version : ''), minimum: version ?? '', required: true, state: whole ? 'ok' : 'missing', installable: !whole && (isPinned(source) || source.apt !== undefined),
    detail: whole ? title + ' at ' + file : [missing.files && 'there is none at ' + file, missing.packages.length && 'packages of the system are missing: ' + missing.packages.join(', '), missing.profile && 'AppArmor does not let it make its own sandbox yet'].filter(Boolean).join('; ') +
      (!isPinned(source) && source.from ? '. Install it from ' + source.from : ''),
    ...(version && { version }), ...(whole && { path: file }), program: { ...need, missing } };
  if (whole && isPinned(source)) try { rootControlled(file, seams.owner); } catch { Object.assign(found, { state: 'unusable', detail: file + ' is not root-owned, or a directory above it is writable by others' }); }
  return found;
}

/** Checks every tool `need` names. Nothing is written or installed. */
export function checkPrerequisites(need: Need, platform: Platform = readPlatform(), seams: CheckSeams = {}): Found[] {
  const found: Found[] = [];
  if (need.bun) found.push(checkBun(need.bun, need, seams));
  if (need.node) found.push(checkNode(need.node, need, seams));
  if (need.python) found.push(checkPython(need.python, need, platform, seams));
  if (need.codex) found.push(checkCodex(need.codex, need, seams));
  for (const program of need.programs ?? []) found.push(checkProgram(program, seams));
  return found;
}

/** What a template needs, from its pins and Codex policies; `tools` are the declaration's own overrides. */
export function templateNeed(template: TemplateDeclaration, tools: Record<string, unknown> | undefined, codexRequired?: boolean): Need {
  const policies = [template.agent_clis?.codex, ...Object.values(modelBindings(template) ?? {}).map(route => route.agent_clis?.codex)];
  const codexMin = policies.flatMap(policy => policy?.source === 'system' && policy.min_version ? [policy.min_version] : [])
    .sort((a, b) => versionAtLeast(a, b) ? -1 : 1)[0];
  const text = (key: string) => typeof tools?.[key] === 'string' ? tools[key] as string : undefined;
  const own: NonNullable<Need['tools']> = {};
  for (const key of ['bun', 'python', 'codex'] as const) { const value = text(key); if (value !== undefined) own[key] = value; }
  // Node only for the Git form, which runs Kitchen on Node: its archive reader is verified on Node only (system-tools.ts).
  const node = template.pins.cook && template.pins.node && isSystemEngine(template.pins.node) ? template.pins.node.min_version : undefined;
  return { scope: 'agent',
    ...(node && { node, nodeFor: 'the Git form runs connectome-kitchen on Node, whose archive reader is verified on Node only' }),
    ...(isSystemEngine(template.pins.bun) && { bun: template.pins.bun.min_version }),
    ...(template.pins.python && { python: template.pins.python }),
    ...(codexMin && codexRequired !== false && { codex: { min: codexMin, required: codexRequired === true } }),
    tools: own };
}

/** Node for the enabled connectors that run on it (externals.<id>.node), at /usr/local/bin/node; undefined if none. */
export function connectorNodeNeed(declaration: Pick<Declaration, 'externals'>): Need | undefined {
  const servers = Object.entries(declaration.externals ?? {}).filter(([, pin]) => pin.node).sort(([a], [b]) => a < b ? -1 : 1);
  if (!servers.length) return undefined;
  const min = servers.map(([, pin]) => pin.node!.min_version).sort((a, b) => versionAtLeast(a, b) ? -1 : 1)[0]!;
  return { scope: 'system', node: min, nodeDirs: [ADMIN_BIN],
    nodeFor: 'the enabled connector' + (servers.length > 1 ? 's ' : ' ') + servers.map(([name]) => name).join(' and ') + ' run' + (servers.length > 1 ? '' : 's') + ' on it' };
}

/** The programs of other makers that the enabled connectors drive here; undefined if none. `own`: also one that the person has to install. */
export function connectorProgramNeed(declaration: Parameters<typeof programNeeds>[0], own = false): Need | undefined {
  const programs = programNeeds(declaration, own);
  return programs.length ? { scope: 'system', programs } : undefined;
}

// ---------------------------------------------------------------------------------------------------------------------
// Plans

/** `sums` lists the SHA-256 of the file, or `sha256` is it. */
export interface Fetch { url: string; sums?: string; sha256?: string; file: string; extract?: { member: string; to: string } }
export interface Plan {
  tool: Tool;
  title: string;
  source: string;
  fetch?: Fetch;
  /** Privileged commands, each an argv without sudo. */
  commands: string[][];
  /** The same steps as shell commands an administrator can run by hand. */
  manual: string[];
}
export interface Instructions { tool: Tool; title: string; instructions: string }

const quote = (word: string) => /^[A-Za-z0-9_@%+=:,./-]+$/u.test(word) ? word : "'" + word.replaceAll("'", "'\\''") + "'";
export const shellLine = (argv: readonly string[]) => argv.map(quote).join(' ');

/** CPython for macOS: python-build-standalone's relocatable build, one release, by its published SHA256SUMS. */
const MAC_PYTHON = { release: '20261215', version: '3.12.16' };

/** Bun and Python for macOS on Apple silicon, root-owned under /opt/connectome. */
function macPlan(found: Found, dir: string, sudo: string): Plan | Instructions {
  const mkdir = ['/usr/bin/install', '-d', '-o', 'root', '-g', 'wheel', '-m', '0755', path.dirname(ADMIN_BIN), ADMIN_BIN];
  const fetchLines = (base: string, name: string, sums: string) => ['cd "$(mktemp -d)"', 'curl -fsSLO ' + base + name, 'curl -fsSLO ' + base + sums,
    "grep '  " + name + "$' " + sums + ' | shasum -a 256 -c -'];
  if (found.tool === 'bun') {
    const asset = 'bun-darwin-aarch64', base = 'https://github.com/oven-sh/bun/releases/download/bun-v' + found.minimum + '/';
    const file = path.join(dir, asset + '.zip'), binary = path.join(dir, 'bun');
    const install = (from: string) => ['/usr/bin/install', '-o', 'root', '-g', 'wheel', '-m', '0755', from, ADMIN_BIN + '/bun'];
    return { tool: 'bun', title: 'Bun ' + found.minimum, source: 'the official release ' + asset + '.zip from github.com/oven-sh/bun, checked against its SHASUMS256.txt',
      fetch: { url: base + asset + '.zip', sums: base + 'SHASUMS256.txt', file, extract: { member: asset + '/bun', to: binary } },
      commands: [mkdir, install(binary)],
      manual: [...fetchLines(base, asset + '.zip', 'SHASUMS256.txt'), 'unzip -q ' + asset + '.zip', sudo + shellLine(mkdir), sudo + shellLine(install(asset + '/bun'))] };
  }
  if (found.tool === 'python') {
    const { release, version } = MAC_PYTHON, home = path.dirname(ADMIN_BIN);
    const name = 'cpython-' + version + '+' + release + '-aarch64-apple-darwin-install_only_stripped.tar.gz';
    const base = 'https://github.com/astral-sh/python-build-standalone/releases/download/' + release + '/';
    const file = path.join(dir, name);
    const steps = (from: string) => [mkdir, ['/usr/bin/tar', '-xzf', from, '-C', home, '--no-same-owner'],
      // The archive's files are group-writable, and tar keeps that when root unpacks it.
      ['/bin/chmod', '-R', 'go-w', home + '/python'],
      ['/bin/ln', '-sfn', '../python/bin/python3.12', ADMIN_BIN + '/python3.12']];
    return { tool: 'python', title: 'Python ' + version, source: 'the CPython build of github.com/astral-sh/python-build-standalone (release ' + release + '), checked against its SHA256SUMS, unpacked into ' + home + '/python',
      fetch: { url: base + name, sums: base + 'SHA256SUMS', file }, commands: steps(file),
      manual: [...fetchLines(base, name, 'SHA256SUMS'), ...steps(name).map(argv => sudo + shellLine(argv))] };
  }
  return { tool: found.tool, title: found.title, instructions: 'The connectors that run on Node are not part of the macOS release' };
}

const megabytes = (bytes: number) => Math.round(bytes / 1e6) + ' MB';
function programPlan(found: Found, dir: string, sudo: string): Plan {
  const { source, missing } = found.program!, packages = missing.packages.length ? 'the packages ' + missing.packages.join(', ') + ' of this system' : '';
  if (!isPinned(source)) return { tool: 'program', title: found.title, source: packages, commands: programCommands(source, missing, ''), manual: programCommands(source, missing, '').map(argv => sudo + shellLine(argv)) };
  const name = source.url.slice(source.url.lastIndexOf('/') + 1), commands = programCommands(source, missing, path.join(dir, name));
  return { tool: 'program', title: found.title, source: [missing.files && megabytes(source.size) + ' from ' + new URL(source.url).hostname + ', checked against the SHA-256 in this release, unpacked into ' + path.dirname(programPath({ ...source, path: 'x' })),
    packages, missing.profile && 'a line for AppArmor that lets it make its own sandbox'].filter(Boolean).join('; with '),
    ...(missing.files && { fetch: { url: source.url, sha256: source.sha256, file: path.join(dir, name) } }), commands,
    manual: [...(missing.files ? ['cd "$(mktemp -d)"', 'curl -fsSLO ' + source.url] : []), ...programCommands(source, missing, name).map(argv => sudo + shellLine(argv))] };
}

/** How to install the standard copy of `found.tool` here (`dir`: private scratch for downloads), or what to do instead. */
export function planFor(found: Found, platform: Platform, dir: string, context: { root: boolean; bunPlanned?: boolean; dirs?: readonly string[] }): Plan | Instructions {
  const sudo = context.root ? '' : 'sudo ';
  const version = found.minimum;
  const minors = (found.tags ?? []).map(tag => '3.' + tag.slice(3)).join(' or ');
  const fetchLines = (url: string, sums: string, name: string) => ['cd "$(mktemp -d)"', 'curl -fsSLO ' + url, 'curl -fsSLO ' + sums,
    "grep '  " + name + "$' SHASUMS256.txt | sha256sum -c -"];
  if (found.tool === 'program' && supported(platform)) return programPlan(found, dir, sudo);
  if (!supported(platform)) {
    const words: Record<Tool, string> = {
      program: found.detail,
      node: 'Install Node.js ' + version + ' or newer from ' + NODE_DOWNLOAD + ', owned by root at /usr/local/bin/node or /usr/bin/node',
      bun: 'Install Bun ' + version + ' or newer from ' + BUN_DOWNLOAD + ', owned by root at /usr/local/bin/bun or /usr/bin/bun',
      python: 'Install CPython ' + minors + ' with its venv module (' + PYTHON_DOWNLOAD + ' or the system\'s packages), owned by root',
      codex: 'Install the Codex CLI ' + version + ' or newer: bun add -g @openai/codex@' + version + ' (or npm install -g; ' + CODEX_PACKAGE + ')',
    };
    return { tool: found.tool, title: found.title, instructions: 'connectome-kitchen installs prerequisites on Ubuntu and Debian (x86-64) only; this is ' +
      platform.name + ' (' + platform.arch + '). ' + words[found.tool] };
  }
  if (onMac(platform) && found.tool !== 'codex') return macPlan(found, dir, sudo);
  if (found.tool === 'node') {
    const name = 'node-v' + version + '-linux-x64', archive = name + '.tar.gz';
    const base = 'https://nodejs.org/dist/v' + version + '/';
    const file = path.join(dir, archive);
    const tar = (from: string) => ['/usr/bin/tar', '-xzf', from, '-C', '/usr/local', '--strip-components=1', '--no-same-owner', '--no-overwrite-dir',
      ...['bin', 'include', 'lib', 'share'].map(sub => name + '/' + sub)];
    return { tool: 'node', title: 'Node.js ' + version, source: 'the official binary archive from nodejs.org, checked against its SHASUMS256.txt, unpacked into /usr/local',
      fetch: { url: base + archive, sums: base + 'SHASUMS256.txt', file }, commands: [tar(file)],
      manual: [...fetchLines(base + archive, base + 'SHASUMS256.txt', archive), sudo + shellLine(tar(archive))] };
  }
  if (found.tool === 'bun') {
    const asset = platform.avx2 ? 'bun-linux-x64' : 'bun-linux-x64-baseline';
    const base = 'https://github.com/oven-sh/bun/releases/download/bun-v' + version + '/';
    const file = path.join(dir, asset + '.zip'), binary = path.join(dir, 'bun');
    const install = (from: string) => ['/usr/bin/install', '-D', '-o', 'root', '-g', 'root', '-m', '0755', from, '/usr/local/bin/bun'];
    return { tool: 'bun', title: 'Bun ' + version, source: 'the official release ' + asset + '.zip from github.com/oven-sh/bun, checked against its SHASUMS256.txt' +
        (platform.avx2 ? '' : ' (the baseline build: this CPU has no AVX2)'),
      fetch: { url: base + asset + '.zip', sums: base + 'SHASUMS256.txt', file, extract: { member: asset + '/bun', to: binary } },
      commands: [install(binary)],
      manual: [...fetchLines(base + asset + '.zip', base + 'SHASUMS256.txt', asset + '.zip'), 'unzip -q ' + asset + '.zip', sudo + shellLine(install(asset + '/bun'))] };
  }
  if (found.tool === 'python') {
    const apt = aptPython({ min_version: found.minimum, tags: found.tags ?? [] }, platform);
    if (!('minor' in apt)) return { tool: 'python', title: found.title, instructions: apt.reason + '. Install CPython ' + minors +
      ' with its venv module, owned by root (for example from ' + PYTHON_DOWNLOAD + '), and set tools.python to it' };
    const pkg = 'python' + apt.minor;
    const commands = [['/usr/bin/apt-get', 'update'], ['/usr/bin/apt-get', 'install', '-y', pkg, pkg + '-venv']];
    return { tool: 'python', title: 'Python ' + apt.minor + ' with venv', source: 'the ' + platform.name + ' packages ' + pkg + ' and ' + pkg + '-venv (apt)',
      commands, manual: commands.map(argv => sudo + shellLine(argv)) };
  }
  // codex: the root-owned Bun's package manager (the Bun just installed, or the one at /usr/local/bin or /usr/bin). Its
  // global directory and command are under /usr/local; its download cache is a directory root makes and removes.
  const dirs = context.dirs ?? SYSTEM_DIRS;
  const bun = context.bunPlanned ? ADMIN_BIN + '/bun' : firstExecutable('bun', dirs);
  const env = (cache: string) => ['/usr/bin/env', 'BUN_INSTALL_GLOBAL_DIR=' + CODEX_GLOBAL_DIR, 'BUN_INSTALL_BIN=' + ADMIN_BIN, 'BUN_INSTALL_CACHE_DIR=' + cache];
  const add = (runtime: string) => [runtime, 'add', '-g', '--no-progress', '@openai/codex@' + version];
  // Root makes the cache directory and removes it again (as root, so nothing root-owned is left in a user's directory).
  const script = (runtime: string) => 'cache=$(mktemp -d) && ' + shellLine(env('CACHE')).replace('=CACHE', '="$cache"') + ' ' +
    shellLine(add(runtime)) + '; status=$?; rm -rf "$cache"; exit $status';
  const manualAdd = (runtime: string) => sudo + "sh -c '" + script(runtime) + "'";
  if (!bun) return { tool: 'codex', title: found.title, instructions: 'The Codex CLI installs with Bun\'s package manager, and there is no root-owned Bun at ' +
    dirs.join(' or ') + '. Install Bun first, then: ' + manualAdd(ADMIN_BIN + '/bun') };
  const command = ['/bin/sh', '-c', script(bun)];
  return { tool: 'codex', title: 'Codex CLI ' + version, source: 'the npm package @openai/codex ' + version + ' through Bun (it checks the registry\'s integrity hash and runs no install scripts), installed under ' + CODEX_GLOBAL_DIR + ' with its command in ' + ADMIN_BIN,
    commands: [command], manual: [manualAdd(bun)] };
}

// ---------------------------------------------------------------------------------------------------------------------
// Downloads

async function collect(url: string, limit: number, transport: Transport): Promise<Buffer> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of download(url, url, transport)) {
    size += chunk.byteLength;
    if (size > limit) throw new KitchenError('E_FETCH', url + ': larger than expected');
    parts.push(Buffer.from(chunk));
  }
  return Buffer.concat(parts);
}

/** The SHA-256 SHASUMS256.txt lists for `name` (`<hex>  <name>` or `<hex> *<name>`). */
export function listedSha256(sums: string, name: string): string | undefined {
  for (const line of sums.split('\n')) {
    const m = /^([0-9a-f]{64}) [ *](.+)$/u.exec(line.trim());
    if (m && m[2] === name) return m[1];
  }
  return undefined;
}

/** One member of a zip archive (stored or deflated, no zip64), checked against its size and CRC-32. */
export function zipMember(zip: Buffer, name: string): Buffer {
  const bad = (why: string) => new KitchenError('E_HOST_PREREQ', 'the downloaded zip is not usable: ' + why);
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65_557); i--) if (zip.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw bad('no central directory');
  const count = zip.readUInt16LE(end + 10);
  let p = zip.readUInt32LE(end + 16);
  for (let n = 0; n < count; n++) {
    if (p + 46 > zip.length || zip.readUInt32LE(p) !== 0x02014b50) throw bad('a damaged central directory');
    const method = zip.readUInt16LE(p + 10), crc = zip.readUInt32LE(p + 16), packed = zip.readUInt32LE(p + 20), size = zip.readUInt32LE(p + 24);
    const nameLength = zip.readUInt16LE(p + 28), extra = zip.readUInt16LE(p + 30), comment = zip.readUInt16LE(p + 32), local = zip.readUInt32LE(p + 42);
    const entry = zip.toString('utf8', p + 46, p + 46 + nameLength);
    p += 46 + nameLength + extra + comment;
    if (entry !== name) continue;
    if (packed === 0xffffffff || size === 0xffffffff || local === 0xffffffff) throw bad('zip64 is not supported');
    if (zip.readUInt32LE(local) !== 0x04034b50) throw bad('a damaged local header');
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + packed);
    if (data.length !== packed) throw bad('a truncated member');
    const out = method === 0 ? Buffer.from(data) : method === 8 ? zlib.inflateRawSync(data, { maxOutputLength: size + 1 }) : (() => { throw bad('compression method ' + method); })();
    if (out.length !== size || zlib.crc32(out) !== crc) throw bad(name + ' does not match its size or CRC-32');
    return out;
  }
  throw bad('it has no ' + name);
}

/** Downloads `fetch.url`, refuses it unless its SHA-256 is the one `fetch.sums` lists, and extracts the member asked for. */
export async function fetchVerified(fetch: Fetch, transport: Transport): Promise<string> {
  const name = fetch.url.slice(fetch.url.lastIndexOf('/') + 1);
  const expected = fetch.sha256 ?? listedSha256((await collect(fetch.sums!, 1 << 20, transport)).toString('utf8'), name);
  if (!expected) throw new KitchenError('E_HOST_PREREQ', fetch.sums + ' lists no SHA-256 for ' + name + '; nothing was installed');
  const hash = createHash('sha256');
  const fd = fs.openSync(fetch.file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try {
    for await (const chunk of download(fetch.url, name, transport)) {
      hash.update(chunk);
      for (let off = 0; off < chunk.byteLength;) off += fs.writeSync(fd, chunk, off);
    }
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  const actual = hash.digest('hex');
  if (actual !== expected) {
    fs.rmSync(fetch.file, { force: true });
    throw new KitchenError('E_HOST_PREREQ', 'checksum mismatch for ' + name + ': ' + (fetch.sums ? fetch.sums + ' lists ' : 'this release takes ') + expected + ', the download is ' + actual +
      '; it was deleted and nothing was installed');
  }
  if (!fetch.extract) return fetch.file;
  const member = zipMember(fs.readFileSync(fetch.file), fetch.extract.member);
  fs.writeFileSync(fetch.extract.to, member, { mode: 0o755, flag: 'wx' });
  return fetch.extract.to;
}

// ---------------------------------------------------------------------------------------------------------------------
// The offer

export interface OfferSeams extends CheckSeams {
  platform?: Platform;
  transport?: Transport;
  /** Runs one argv with the terminal (stdout/stderr to Kitchen's stderr); the exit status, or -1 if it could not run. */
  run?: (argv: readonly string[]) => number;
  root?: boolean;
  sudo?: string;
  /** The parent of the private scratch directory for downloads. */
  tmp?: string;
  check?: (need: Need) => Found[];
}

const named = (f: Found) => f.title.replace(/ [0-9./]+$/u, '') + (f.version ? ' ' + f.version : '');
/** One line for each tool: what is there, or what is missing and why the copy that is there does not do. */
export function showFound(ui: KitchenUI, found: readonly Found[]): void {
  for (const f of found) {
    if (f.state === 'ok') ui.note('✔ ' + named(f) + ' at ' + f.path);
    else if (f.state !== 'optional') ui.note('✖ ' + (f.installable && f.state === 'missing' ? f.title + ' is not here yet' : f.installable && f.state === 'old' && f.version && !versionAtLeast(f.version, f.minimum) ? f.title + ': the one here is ' + f.version + (f.path ? ' (' + f.path + ')' : '') + ', and the agent needs ' + f.minimum + ' or newer' : f.title + ': ' + f.detail));
    for (const note of f.notes ?? []) ui.note(note);
  }
}

const isPlan = (p: Plan | Instructions): p is Plan => 'commands' in p;
const ORDER: Tool[] = ['python', 'bun', 'node', 'codex', 'program'];

/** The commands (or instructions) for every required tool that is not usable: what a refusal prints. */
export function installCommands(found: readonly Found[], platform: Platform, root: boolean, dirs?: readonly string[]): string[] {
  const failing = found.filter(f => f.required && f.state !== 'ok').sort((a, b) => ORDER.indexOf(a.tool) - ORDER.indexOf(b.tool));
  const bunPlanned = failing.some(f => f.tool === 'bun' && f.installable);
  const lines: string[] = [];
  for (const f of failing) {
    if (!f.installable) { lines.push('# ' + f.title + ': ' + f.detail); continue; }
    const plan = planFor(f, platform, '.', { root, bunPlanned, ...(dirs && { dirs }) });
    lines.push('# ' + (isPlan(plan) ? plan.title + ': ' + plan.source : plan.title));
    lines.push(...(isPlan(plan) ? plan.manual : [plan.instructions]));
  }
  return lines;
}

/** Prints a refusal's install_commands (the caller of ensurePrerequisites does, once). */
export function showInstallCommands(ui: KitchenUI, commands: unknown): void {
  if (!Array.isArray(commands) || !commands.length) return;
  ui.note('To install it by hand, or to have an administrator do it, run these commands and start again:');
  for (const line of commands) if (typeof line === 'string') ui.plain('  ' + line);
}

function refusal(found: readonly Found[], why: string, commands: string[], _ui?: KitchenUI): KitchenError {
  const failing = found.filter(f => f.required && f.state !== 'ok');
  return new KitchenError('E_HOST_PREREQ', why + ': ' + failing.map(f => f.title + ' (' + f.detail + ')').join('; '),
    { install_commands: commands, prerequisites: found.map(f => ({ tool: f.tool, state: f.state, ...(f.version && { version: f.version }), ...(f.path && { path: f.path }) })) });
}

/** Quiet while it works: what a command said is shown only when it fails. */
function realRun(ui: KitchenUI): (argv: readonly string[]) => number {
  return argv => {
    const restore = ui.interview?.release?.(), asks = argv.at(-1) === '-v';
    try {
      const out = spawnSync(argv[0]!, argv.slice(1), { cwd: '/', stdio: ['inherit', asks ? 2 : 'pipe', asks ? 2 : 'pipe'], encoding: 'utf8', maxBuffer: 64 << 20,
        env: { PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', HOME: accountInfo().homedir, LC_ALL: 'C', DEBIAN_FRONTEND: 'noninteractive' } });
      if (!asks && out.status !== 0) for (const line of ((out.stdout ?? '') + (out.stderr ?? '')).trimEnd().split('\n').slice(-15)) ui.note('  ' + line);
      return out.error ? -1 : out.status ?? -1;
    } finally { restore?.(); }
  };
}

/**
 * Checks `need`, shows the result, and where a required tool is missing or too old offers to install it: a box for each,
 * ticked. With `yes` it installs them without asking (the caller has asked). Without a terminal it refuses with the
 * commands, and so it does when nothing is ticked. After installing it checks again and returns the new result; it
 * throws E_HOST_PREREQ while a required tool is still missing. With `quiet` it says nothing when nothing is missing.
 */
export async function ensurePrerequisites(need: Need, ui: KitchenUI, seams: OfferSeams = {}, how: { yes?: boolean; quiet?: boolean } = {}): Promise<Found[]> {
  const platform = seams.platform ?? readPlatform();
  const check = seams.check ?? ((n: Need) => checkPrerequisites(n, platform, seams));
  const root = seams.root ?? process.geteuid?.() === 0;
  const found = check(need);
  if (how.quiet && !found.some(f => f.required && f.state !== 'ok')) return found;
  ui.section('What the agent runs on');
  showFound(ui, found);
  const failing = found.filter(f => f.required && f.state !== 'ok').sort((a, b) => ORDER.indexOf(a.tool) - ORDER.indexOf(b.tool));
  const ready = (all: readonly Found[]) => ui.success('Ready: ' + all.filter(f => f.state === 'ok').map(named).join(', '));
  if (!failing.length) { ready(found); return found; }
  const manual = installCommands(found, platform, root, seams.dirs);
  const questions = ui.inputUnavailable ? undefined : ui.interview;
  if (!questions && !how.yes) throw refusal(found, 'something the agent runs on is missing', manual, ui);
  const dir = fs.mkdtempSync(path.join(seams.tmp ?? os.tmpdir(), 'kitchen-prerequisites-'));
  try {
    fs.chmodSync(dir, 0o700);
    const bunPlanned = failing.some(f => f.tool === 'bun' && f.installable);
    const plans = failing.filter(f => f.installable).map(f => planFor(f, platform, dir, { root, bunPlanned, ...(seams.dirs && { dirs: seams.dirs }) }));
    const offers = plans.filter(isPlan);
    for (const p of plans.filter(p => !isPlan(p)) as Instructions[]) ui.note(p.title + ': ' + p.instructions);
    if (!offers.length) throw refusal(found, 'connectome-kitchen cannot install what is missing here', manual, ui);
    const sudo = root ? [] : [seams.sudo ?? '/usr/bin/sudo'];
    const kept = (p: Plan) => {
      const own = failing.find(f => f.tool === p.tool && f.tool !== 'program');
      return own?.state === 'old' && own.path && !p.commands.flat().includes(own.path) ? (p.tool === 'codex' ? ' The agent uses this one.' : '') + ' Your own ' + own.version + ' at ' + own.path + ' stays as it is.' : '';
    };
    let accepted: Plan[] = [...offers];
    if (!how.yes) {
      ui.note('What is missing can be installed now' + (root ? '' : ', with your administrator password') + '. Untick everything to get the commands for an administrator instead.');
      const ticked = await questions!.checklist('Install',
        offers.map(p => ({ label: p.title, checked: true, detail: p.source[0]!.toUpperCase() + p.source.slice(1) + '.' + kept(p) })));
      accepted = offers.filter((_, i) => ticked[i]);
    }
    // Codex installs with the Bun planned with it.
    if (accepted.some(p => p.tool === 'codex') && bunPlanned && !accepted.some(p => p.tool === 'bun')) {
      ui.note('The Codex CLI needs the Bun that was not ticked, so it is not installed either.');
      accepted.splice(accepted.findIndex(p => p.tool === 'codex'), 1);
    }
    if (!accepted.length) throw refusal(found, 'nothing was ticked, so nothing was installed', manual, ui);
    const run = seams.run ?? realRun(ui);
    if (!root) {
      const sudoPath = sudo[0]!;
      let usable = false;
      try { fs.accessSync(sudoPath, fs.constants.X_OK); usable = true; } catch { /* none */ }
      if (!usable) throw refusal(found, 'sudo is not available (' + sudoPath + ') to install them as root', manual, ui);
      ui.note('sudo asks for the password of ' + accountInfo().username + '. connectome-kitchen does not see it.');
      if (run([sudoPath, '-v']) !== 0) throw refusal(found, 'sudo did not grant administrator rights', manual, ui);
    }
    const transport = seams.transport ?? systemTransport;
    for (const p of accepted) {
      if (p.fetch) {
        const stop = ui.spinner('Download ' + p.title + ' and check its SHA-256');
        try { await fetchVerified(p.fetch, transport); stop(true); }
        catch (error) {
          stop(false);
          const why = error instanceof KitchenError ? error.detail : 'the download failed';
          throw refusal(found, 'could not install ' + p.title + ': ' + why, manual, ui);
        }
      }
      const stop = ui.spinner('Install ' + p.title);
      for (const argv of p.commands) {
        const line = [...sudo, ...argv];
        const status = run(line);
        if (status !== 0) stop(false);
        if (status !== 0) throw refusal(found, p.title + ' could not be installed, for the reason above', manual, ui);
      }
      stop(true);
    }
    const again = check(need);
    if (again.some(f => f.required && f.state !== 'ok'))
      throw refusal(again, 'something is still missing', installCommands(again, platform, root, seams.dirs), ui);
    ready(again);
    return again;
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); }
    catch { ui.note('Could not remove the download directory ' + dir + '; remove it by hand.'); }
  }
}

/** A non-interactive refusal (E_HOST_PREREQ) with the commands that would fix it, as `install_commands`. */
export function withInstallCommands(error: unknown, need: Need, seams: OfferSeams = {}): unknown {
  if (!(error instanceof KitchenError) || error.code !== 'E_HOST_PREREQ' || error.extra['install_commands']) return error;
  try {
    const platform = seams.platform ?? readPlatform();
    const found = (seams.check ?? ((n: Need) => checkPrerequisites(n, platform, seams)))(need);
    const commands = installCommands(found, platform, seams.root ?? process.geteuid?.() === 0, seams.dirs);
    if (!commands.length) return error;
    return new KitchenError(error.code, error.detail, { ...error.extra, install_commands: commands });
  } catch { return error; }
}

