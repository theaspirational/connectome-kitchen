/**
 * The machine's own Python for a shared package that ships wheels instead of an interpreter. Such a package holds
 * `python/venv.json` (VENV_SPEC), `python/requirements.txt` (hash-pinned) and `python/wheels/`. The kitchen-store helper
 * (root) builds one venv per package tree at `/opt/connectome/venv/sha256/<tree>` with a root-controlled system Python,
 * offline (`pip install --no-index --require-hashes`), removes pip and the console scripts from it, checks it and
 * publishes it with a no-replace rename. Kitchen and the helper check it the same way (verifyVenv): `bin/` holds only the
 * interpreter links, `lib/python3.M/site-packages` holds exactly the files of the wheels venv.json lists for that
 * CPython tag (each with its sha256) plus pip's INSTALLER, RECORD and REQUESTED, every entry is root's and not
 * group/other-writable, and the base interpreter is root-controlled. The wheels' contents are unpacked, never run.
 *
 * Kept free of the declaration and engine modules: kitchen-store's bundle includes it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { MAC, SYSTEM_DIRS } from '../io/platform.js';

export const VENV_STORE = '/opt/connectome/venv/sha256';
export const VENV_SPEC = 'python/venv.json';
export const PYTHON_INSTALL = MAC ? 'sudo sh install-prerequisites.sh, beside this release\'s README' : 'Ubuntu 24.04: sudo apt install python3.12 python3.12-venv';

export class VenvRefused extends Error {}
const no = (detail: string): never => { throw new VenvRefused(detail); };

export interface VenvWheel { sha256: string; dist_info: string; files: Record<string, string> }
export interface VenvSpec {
  min_version: string; requirements: string; wheels: string;
  /** For each CPython tag (`cp312`), the wheels pip installs there, by file name. */
  tags: Record<string, Record<string, VenvWheel>>;
}
/** What the helper and Kitchen read of an entry's owner: `Host.lstat` in Kitchen, `fs.lstatSync` in the helper. */
export type Owner = (file: string) => { uid: number; mode: number };
export const realOwner: Owner = file => fs.lstatSync(file);

const SHA = /^[0-9a-f]{64}$/u, VERSION = /^([0-9]+)\.([0-9]+)\.([0-9]+)/u, TAG = /^cp3([0-9]{1,2})$/u;
const relativeOk = (p: unknown): p is string => typeof p === 'string' && p.length > 0 && p.length < 4096 && !p.startsWith('/') &&
  p.split('/').every(part => part !== '' && part !== '.' && part !== '..') && !/[\0-\x1f\x7f]/u.test(p);
const obj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

export function versionCore(text: string): string | undefined {
  const m = VERSION.exec(text.trim());
  return m ? m.slice(1, 4).map(Number).join('.') : undefined;
}
export function versionAtLeast(version: string, minimum: string): boolean {
  const got = version.split('.').map(Number), want = minimum.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (got[i] !== want[i]) return got[i]! > want[i]!;
  return true;
}
/** `3.12.3` -> `cp312`. */
export const cpythonTag = (version: string): string => 'cp' + version.split('.').slice(0, 2).join('');

export function parseVenvSpec(text: string): VenvSpec {
  let v: unknown;
  try { v = JSON.parse(text); } catch { return no('python/venv.json is not JSON'); }
  if (!obj(v) || v.schema !== 'connectome.python-venv/v1' || typeof v.min_version !== 'string' || versionCore(v.min_version) !== v.min_version
    || !relativeOk(v.requirements) || !relativeOk(v.wheels) || !obj(v.tags) || !Object.keys(v.tags).length) return no('python/venv.json is not a venv spec');
  for (const [tag, wheels] of Object.entries(v.tags)) {
    if (!TAG.test(tag) || !obj(wheels) || !Object.keys(wheels).length) return no('python/venv.json: bad tag ' + tag);
    for (const [file, w] of Object.entries(wheels)) {
      if (!relativeOk(file) || file.includes('/') || !file.endsWith('.whl') || !obj(w) || typeof w.sha256 !== 'string' || !SHA.test(w.sha256)
        || !relativeOk(w.dist_info) || (w.dist_info as string).includes('/') || !(w.dist_info as string).endsWith('.dist-info') || !obj(w.files))
        return no('python/venv.json: bad wheel ' + file);
      for (const [name, digest] of Object.entries(w.files)) if (!relativeOk(name) || typeof digest !== 'string' || !SHA.test(digest)) return no('python/venv.json: bad file in ' + file);
    }
  }
  return v as unknown as VenvSpec;
}

/** The spec of a package tree, or null when the package needs no venv. */
export function readVenvSpec(tree: string): VenvSpec | null {
  let text: string;
  try { text = fs.readFileSync(path.join(tree, VENV_SPEC), 'utf8'); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    return no('python/venv.json is not readable');
  }
  return parseVenvSpec(text);
}

/** The real path of `file`, whose every component (from `/`) is root's and not group/other-writable. */
export function rootControlled(file: string, owner: Owner = realOwner): string {
  let real: string;
  try { real = fs.realpathSync(file); } catch { return no(file + ' does not resolve'); }
  for (let p = real; ; p = path.dirname(p)) {
    let info: { uid: number; mode: number };
    try { info = owner(p); } catch { return no(p + ' is not readable'); }
    if (info.uid !== 0 || (info.mode & 0o022)) return no(file + ' is not root-controlled (' + p + ' is not root\'s, or is group/other-writable)');
    if (p === '/') return real;
  }
}

export interface PythonFacts { implementation: string; version: string; venv: boolean; ensurepip: boolean }
const PROBE = 'import sys, importlib.util as u\n' +
  'print(sys.implementation.name, "%d.%d.%d" % sys.version_info[:3], int(u.find_spec("venv") is not None), int(u.find_spec("ensurepip") is not None))';
/** Runs the interpreter isolated, without site, to read its implementation, version and venv/ensurepip modules. */
export function probePython(file: string): PythonFacts | undefined {
  const out = spawnSync(file, ['-I', '-S', '-B', '-c', PROBE], { cwd: '/', env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent', LC_ALL: 'C' },
    encoding: 'utf8', timeout: 20_000, killSignal: 'SIGKILL', maxBuffer: 4096, stdio: ['ignore', 'pipe', 'ignore'] });
  const m = out.status === 0 ? /^([a-z]+) ([0-9]+\.[0-9]+\.[0-9]+) ([01]) ([01])\n?$/u.exec(out.stdout) : null;
  return m ? { implementation: m[1]!, version: m[2]!, venv: m[3] === '1', ensurepip: m[4] === '1' } : undefined;
}

/** Why `facts` cannot build this release's venv, in the user's terms; undefined when it can. */
export function pythonProblem(file: string, facts: PythonFacts | undefined, minVersion: string, tags: readonly string[],
  where = 'it must be on PATH, or set tools.python in the declaration to its absolute path'): string | undefined {
  const need = 'Python ' + minVersion + ' or newer with its venv module is required for the Python packages of this template (the memory tools)';
  const fix = '. Install it (' + PYTHON_INSTALL + '); ' + where;
  if (!facts) return need + '; ' + file + ' does not report a Python version' + fix;
  const found = file + ' is ' + (facts.implementation === 'cpython' ? 'Python' : facts.implementation) + ' ' + facts.version;
  if (facts.implementation !== 'cpython') return need + '; ' + found + ', not CPython' + fix;
  if (!versionAtLeast(facts.version, minVersion)) return need + '; ' + found + fix;
  if (!tags.includes(cpythonTag(facts.version)))
    return need + '; ' + found + ', and this release ships its Python wheels for CPython ' + tags.map(t => '3.' + TAG.exec(t)![1]).join(', ') + ' only' + fix;
  if (!facts.venv || !facts.ensurepip) return need + '; ' + found + ' without its ' + (facts.venv ? 'ensurepip' : 'venv') +
    ' module. Install python' + facts.version.split('.').slice(0, 2).join('.') + '-venv (Ubuntu); ' + where.replace(/^it must be/u, 'the Python must be');
  return undefined;
}

/** Candidate names on PATH, in order: python3.M for each supported tag, then python3. */
export const pythonNames = (tags: readonly string[]): string[] => [...tags.map(t => 'python3.' + TAG.exec(t)![1]), 'python3'];

function sha256Fd(fd: number): string {
  const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(1 << 18);
  for (let n; (n = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0;) hash.update(buffer.subarray(0, n));
  return hash.digest('hex');
}
export function sha256File(file: string): string {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try { return sha256Fd(fd); } finally { fs.closeSync(fd); }
}
const hookName = (name: string): boolean => name.endsWith('.pth') || name.endsWith('._pth') || name.startsWith('__editable__') || name.endsWith('.egg-link');

export interface VenvFacts {
  /** The venv's interpreter link and the root-controlled file it resolves to. */
  python: string; base: string;
  version: string; tag: string; sha256: string; site: string;
  /** dev/ino/size/mtime/ctime of the base interpreter as read for sha256. */
  identity: string;
}
const identity = (st: fs.BigIntStats): string => [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':');
export const fileIdentity = (file: string): string => identity(fs.statSync(file, { bigint: true }));

/** Checks a built venv against the package's spec (see the module comment). Throws VenvRefused with the reason. */
export function verifyVenv(venv: string, spec: VenvSpec, owner: Owner = realOwner): VenvFacts {
  const safe = (p: string, what: 'dir' | 'file'): void => {
    let info: { uid: number; mode: number };
    try { info = owner(p); } catch { return no(p + ' is missing or unreadable'); }
    const st = fs.lstatSync(p);
    if (what === 'dir' ? !st.isDirectory() : !st.isFile()) no(p + ' is not a ' + (what === 'dir' ? 'directory' : 'regular file'));
    if (info.uid !== 0 || (info.mode & 0o022) || (st.mode & 0o6022)) no(p + ' is not root\'s, or is group/other-writable or set-id');
  };
  const names = (dir: string): string[] => fs.readdirSync(dir).sort();
  const same = (got: string[], want: string[], where: string): void => {
    if (got.join('\0') !== [...want].sort().join('\0')) no(where + ' holds ' + JSON.stringify(got) + ', expected ' + JSON.stringify([...want].sort()));
  };
  safe(venv, 'dir');
  same(names(venv), ['bin', 'lib', 'pyvenv.cfg'], venv);
  safe(path.join(venv, 'pyvenv.cfg'), 'file');
  const cfg = new Map<string, string>();
  for (const line of fs.readFileSync(path.join(venv, 'pyvenv.cfg'), 'utf8').split('\n')) {
    const m = /^([a-z-]+) = (.*)$/u.exec(line);
    if (m) cfg.set(m[1]!, m[2]!); else if (line.trim()) no('pyvenv.cfg has an unexpected line');
  }
  const version = cfg.get('version') ?? '', home = cfg.get('home') ?? '';
  if (cfg.get('include-system-site-packages') !== 'false' || versionCore(version) !== version || !path.isAbsolute(home))
    no('pyvenv.cfg is not an isolated venv of a known Python version');
  const minor = version.split('.').slice(0, 2).join('.'), tag = cpythonTag(version), wheels = spec.tags[tag];
  if (!versionAtLeast(version, spec.min_version)) no('the venv is Python ' + version + ', older than ' + spec.min_version);
  if (!wheels) no('the venv is Python ' + version + ', and the package has wheels for ' + Object.keys(spec.tags).join(', ') + ' only');
  // bin/: python3.M links to the base interpreter; every other entry (python, python3, ...) links to python3.M.
  const bin = path.join(venv, 'bin'), exe = 'python' + minor;
  safe(bin, 'dir');
  const entries = names(bin);
  if (!entries.includes(exe) || !entries.includes('python')) no('the venv has no bin/' + exe + ' or bin/python');
  let target = '';
  for (const entry of entries) {
    const file = path.join(bin, entry), st = fs.lstatSync(file);
    if (owner(file).uid !== 0 || !st.isSymbolicLink()) no('bin/' + entry + ' is not root\'s interpreter link');
    const link = fs.readlinkSync(file);
    if (entry === exe) target = link; else if (link !== exe) no('bin/' + entry + ' links to ' + link + ', not ' + exe);
  }
  if (!path.isAbsolute(target) || path.dirname(target) !== home) no('bin/' + exe + ' does not link to the base interpreter in ' + home);
  const base = rootControlled(target, owner);
  if (path.basename(base) !== exe) no('bin/' + exe + ' does not link to a ' + exe + ' (it resolves to ' + base + ')');
  // lib/python3.M/site-packages: exactly the wheels' files.
  const lib = path.join(venv, 'lib'), pylib = path.join(lib, exe), site = path.join(pylib, 'site-packages');
  safe(lib, 'dir'); same(names(lib), [exe], lib);
  safe(pylib, 'dir'); same(names(pylib), ['site-packages'], pylib);
  const want = new Map<string, string | null>();
  for (const w of Object.values(wheels!)) {
    for (const [file, digest] of Object.entries(w.files)) want.set(file, digest);
    for (const extra of ['INSTALLER', 'RECORD', 'REQUESTED']) want.set(w.dist_info + '/' + extra, null);
  }
  const seen = new Set<string>();
  const walk = (rel: string): void => {
    const full = rel ? path.join(site, rel) : site;
    safe(full, 'dir');
    for (const leaf of names(full)) {
      const r = rel ? rel + '/' + leaf : leaf, f = path.join(site, r), st = fs.lstatSync(f);
      if (hookName(leaf)) no('site-packages holds ' + r + ', a startup hook');
      if (st.isDirectory()) { walk(r); continue; }
      safe(f, 'file');
      if (!want.has(r)) no('site-packages holds ' + r + ', which no pinned wheel installs');
      const digest = want.get(r);
      if (digest !== null && sha256File(f) !== digest) no('site-packages/' + r + ' is not the pinned wheel\'s file');
      seen.add(r);
    }
  };
  walk('');
  for (const [file, digest] of want) if (!seen.has(file) && (digest !== null || !file.endsWith('/REQUESTED'))) no('site-packages lacks ' + file);
  const before = fs.statSync(base, { bigint: true });
  const sha256 = sha256File(base);
  if (identity(fs.statSync(base, { bigint: true })) !== identity(before)) no('the base interpreter changed while it was read');
  return { python: path.join(bin, 'python'), base, version, tag, sha256, site, identity: identity(before) };
}

// ---------------------------------------------------------------------------------------------------------------------
// The helper's side (root): build, check and publish

export const STORE_PYTHONS = (tags: readonly string[]): string[] =>
  pythonNames(tags).flatMap(name => SYSTEM_DIRS.map(dir => dir + '/' + name));

function run(file: string, args: string[], env: Record<string, string>, what: string): void {
  const done = spawnSync(file, args, { cwd: '/', env, encoding: 'utf8', timeout: 600_000, killSignal: 'SIGKILL', maxBuffer: 1 << 22, stdio: ['ignore', 'pipe', 'pipe'] });
  if (done.status !== 0) {
    const tail = ((done.stderr ?? '') + (done.stdout ?? '')).trim().split('\n').slice(-6).join('\n');
    no(what + ' failed' + (tail ? ':\n' + tail : ''));
  }
}

/**
 * The helper's step after a package tree is installed or reused: for a tree with python/venv.json, the venv at
 * `<venvStore>/<tree>` is checked if it exists, else built with `python` (a root-controlled CPython that fits the spec;
 * by default the first of STORE_PYTHONS that exists) and published. Returns what it did, or null without a spec.
 */
export function ensureVenv(tree: string, venvStore: string, python: string | undefined,
  publish: (from: string, to: string) => 'renamed' | 'exists', owner: Owner = realOwner): string | null {
  const spec = readVenvSpec(tree);
  if (spec === null) return null;
  const dest = path.join(venvStore, path.basename(tree));
  if (fs.existsSync(dest)) { verifyVenv(dest, spec, owner); return 'reused venv ' + dest; }
  const tags = Object.keys(spec.tags);
  const chosen = python ?? STORE_PYTHONS(tags).find(file => { try { return fs.statSync(file).isFile(); } catch { return false; } });
  if (chosen === undefined) return no('no Python found at ' + STORE_PYTHONS(tags).join(', ') + '. Python ' + spec.min_version + ' or newer is required for the package\'s venv (' + PYTHON_INSTALL + ')');
  if (!path.isAbsolute(chosen)) no('--python must be an absolute path');
  const real = rootControlled(chosen);
  const problem = pythonProblem(chosen, probePython(real), spec.min_version, tags,
    'pass a root-controlled one to kitchen-store install with --python, or leave --python out to use ' + SYSTEM_DIRS.join(' or '));
  if (problem) no(problem);
  const temp = fs.mkdtempSync(path.join(venvStore, '.build-'));
  try {
    const venv = path.join(temp, 'venv');
    const env = { PATH: '/usr/bin:/bin', HOME: '/nonexistent', LC_ALL: 'C', PIP_CONFIG_FILE: '/dev/null', PYTHONDONTWRITEBYTECODE: '1' };
    run(real, ['-I', '-m', 'venv', venv], env, 'python -m venv');
    const pip = [path.join(venv, 'bin', 'python'), '-I', '-B', '-m', 'pip', '--isolated', '--disable-pip-version-check', '--no-input'];
    run(pip[0]!, [...pip.slice(1), 'install', '--quiet', '--no-cache-dir', '--no-index', '--find-links', path.join(tree, spec.wheels),
      '--only-binary', ':all:', '--no-deps', '--require-hashes', '--no-compile', '--root-user-action=ignore', '-r', path.join(tree, spec.requirements)],
      env, 'pip install (offline, from the package\'s wheels)');
    run(pip[0]!, [...pip.slice(1), 'uninstall', '--quiet', '--yes', '--root-user-action=ignore', 'pip'], env, 'pip uninstall pip');
    // Only the interpreter links stay in bin/ (console scripts name the build path); include/ and lib64 are unused.
    const exe = fs.readdirSync(path.join(venv, 'lib'))[0]!;
    for (const leaf of fs.readdirSync(path.join(venv, 'bin'))) {
      const file = path.join(venv, 'bin', leaf), st = fs.lstatSync(file);
      if (!(st.isSymbolicLink() && (leaf === exe || fs.readlinkSync(file) === exe))) fs.rmSync(file, { recursive: true });
    }
    // pip's RECORD files also list the removed console scripts, with hashes of their build-path shebangs: drop those rows.
    const site = path.join(venv, 'lib', exe, 'site-packages');
    for (const leaf of fs.readdirSync(site).filter(name => name.endsWith('.dist-info'))) {
      const record = path.join(site, leaf, 'RECORD');
      const rows = fs.readFileSync(record, 'utf8').split('\n').filter(row => !row.startsWith('../../../bin/'));
      fs.writeFileSync(record, rows.join('\n'));
    }
    fs.rmSync(path.join(venv, 'include'), { recursive: true, force: true });
    fs.rmSync(path.join(venv, 'lib64'), { force: true });
    const cfg = path.join(venv, 'pyvenv.cfg');
    fs.writeFileSync(cfg, fs.readFileSync(cfg, 'utf8').split('\n').filter(line => !line.startsWith('command = ')).join('\n'));
    fs.chmodSync(cfg, 0o644);
    verifyVenv(venv, spec, owner);
    if (publish(venv, dest) === 'exists') { verifyVenv(dest, spec, owner); return 'reused venv ' + dest; }
    return 'built venv ' + dest + ' with ' + real;
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}
