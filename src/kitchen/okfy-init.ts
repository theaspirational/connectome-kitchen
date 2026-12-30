/**
 * `state.<key>.init.okfy`: at the first prepare of a fresh Git state resource, the pinned OKFy CLI gives the new pack its
 * own random `bundle_uid`. OKFy owns the format and mints the UID; Kitchen only runs the command, once, in the private
 * scratch, after it has proved the whole package tree is the pinned one and that the venv the kitchen-store helper built
 * for it from the machine's root-controlled CPython holds exactly the pinned wheels (src/kitchen/python-venv.ts), and then
 * checks what the command did.
 *
 * Everything that depends on the OKFy command line is in OKFY_CONTRACT below (the argv, the success line, the refusal
 * codes), so the agreed contract can change in one place.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { check_external_command } from '../deploy.js';
import type { Host } from '../io/host.js';
import { PinRefused, refuse, resolveConfined, runtimeManifest, type FileIdentity } from './runtime-manifest.js';
export { runtimeManifest, type FileIdentity };
import { fileIdentity, readVenvSpec, VenvRefused, verifyVenv, type VenvFacts } from './python-venv.js';
import { KitchenError } from './errors.js';

export interface OkfyInitPin { runtime: string; venv: string; command: string; sha256: string; commit: string; }
export interface OkfyInitRecord { bundle_uid: string; commit: string; runtime_sha256: string; okfy_commit: string; }

/**
 * The agreed OKFy CLI contract for the seed-UID migration:
 *   `<okfy> migrate seed-uid <bundle>`
 *   - exit 0: stdout is exactly one JSON line `{"bundle_uid":"<uuid4>","commit":"<40-hex>"}`; OKFy made exactly one new
 *     commit on top of the seed commit that changes only meta/purpose.md (it adds bundle_uid).
 *   - exit 2 with one of the refusal codes first on stderr: refused before any write.
 *   - exit 3 `E_SEED_UID_UNCONFIRMED`, and any other outcome: an unconfirmed effect.
 */
export const OKFY_CONTRACT = Object.freeze({
  argv: (bundle: string): string[] => ['migrate', 'seed-uid', bundle],
  refusalStatus: 2,
  refusals: Object.freeze(['E_SEED_UID_PRESENT', 'E_SEED_UID_NOT_FRESH', 'E_SEED_UID_STATE', 'E_MIGRATE_TARGET'] as const),
  unconfirmedStatus: 3,
  unconfirmedCode: 'E_SEED_UID_UNCONFIRMED',
  changedPath: 'meta/purpose.md',
  /** The top-level module the console script imports; before exec the bootstrap proves it resolves inside the tree. */
  module: 'okfy',
  successKeys: Object.freeze(['bundle_uid', 'commit'] as const),
  timeoutMs: 120_000,
});
export type OkfyRefusal = typeof OKFY_CONTRACT.refusals[number];

const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const COMMIT = /^[0-9a-f]{40}$/u, SHA = /^[0-9a-f]{64}$/u;

/** What a marker records under `init` when the first prepare ran OKFy. */
export type MarkerInit = { okfy: OkfyInitRecord };

const okfyRecordValid = (value: unknown): value is OkfyInitRecord => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return Object.keys(record).sort().join(',') === 'bundle_uid,commit,okfy_commit,runtime_sha256'
    && typeof record['bundle_uid'] === 'string' && UUID4.test(record['bundle_uid'])
    && typeof record['commit'] === 'string' && COMMIT.test(record['commit'])
    && typeof record['runtime_sha256'] === 'string' && SHA.test(record['runtime_sha256'])
    && typeof record['okfy_commit'] === 'string' && COMMIT.test(record['okfy_commit']);
};

/** A marker's `init`, whatever the declaration says now: exactly `{okfy: <record>}`. */
export const markerInitValid = (value: unknown): value is MarkerInit => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).join(',') === 'okfy' && okfyRecordValid((value as Record<string, unknown>)['okfy']);
/** The bundle_uid a marker records, if its first prepare minted one. */
export const recordedUid = (marker: { init?: MarkerInit } | null): string | null => marker?.init?.okfy.bundle_uid ?? null;

// ---------------------------------------------------------------------------------------------------------------------
// The runtime pin: the package tree by its manifest digest, and the venv built for it from the machine's Python

export interface RuntimeProof {
  sha256: string; entries: number;
  /** The venv's interpreter link, which Kitchen starts, and what verifyVenv proved about it. */
  python: string; venv: VenvFacts; command: string;
  /** The base interpreter's installation prefix (`<prefix>/bin/python3.M`), where its standard library lives. */
  prefix: string;
}

/**
 * Proves the runtime before anything of it runs:
 * - the package tree (`runtime`) and its ancestors pass the engine's external-server rule (root-maintained, not
 *   group/other-writable, accessible to this account), with no link in its path; the console script lies inside it and
 *   is a root-maintained regular file; the tree holds no startup or editable-install hook and its manifest digest is the
 *   pinned one (which covers python/venv.json, the hash-pinned requirements and the wheels);
 * - `venv` passes the same rule and verifyVenv (src/kitchen/python-venv.ts): only interpreter links in bin/, linking to a
 *   root-controlled base CPython at the spec's minimum version or newer with a supported wheel tag, and site-packages
 *   holding exactly the files of the pinned wheels for that tag;
 * - the base interpreter lies at `<prefix>/bin/`, whose `<prefix>/lib` the bootstrap below confines the standard library to.
 */
export function verifyRuntime(key: string, pin: OkfyInitPin, host: Host): RuntimeProof {
  const name = 'state.' + key + '.init.okfy';
  try {
    let root: string;
    try { root = check_external_command(name, pin.runtime, true, null, host); } catch { return refuse('the runtime directory or an ancestor is not root-maintained or not accessible'); }
    if (root !== pin.runtime || !fs.lstatSync(root).isDirectory()) refuse('the runtime path must be a real directory with no link in it');
    const command = resolveConfined(root, pin.command);
    try { check_external_command(name, command, true, null, host); } catch { return refuse('the console script is not a root-maintained readable file'); }
    if (!fs.lstatSync(command).isFile()) refuse('the console script is not a regular file');
    const manifest = runtimeManifest(root, host);
    if (manifest.sha256 !== pin.sha256)
      refuse('runtime digest mismatch: found ' + manifest.sha256 + ', pinned ' + pin.sha256 + ' (' + manifest.entries + ' entries)');
    let spec;
    try { spec = readVenvSpec(root); } catch (error) { return refuse(error instanceof Error ? error.message : 'python/venv.json is unreadable'); }
    if (spec === null) refuse('the runtime has no python/venv.json: it is not a package for the machine\'s Python');
    let venvRoot: string;
    try { venvRoot = check_external_command(name, pin.venv, true, null, host); } catch {
      return refuse('the venv ' + pin.venv + ' is missing, or it or an ancestor is not root-maintained or not accessible: run connectome fetch and its admin_command');
    }
    if (venvRoot !== pin.venv) refuse('the venv path must be a real directory with no link in it');
    let venv: VenvFacts;
    try { venv = verifyVenv(pin.venv, spec!, file => host.lstat(file)); } catch (error) {
      return refuse('the venv is not the one built from the pinned wheels: ' + (error instanceof VenvRefused ? error.message : 'unreadable'));
    }
    try { check_external_command(name, venv.python, false, null, host); } catch { return refuse('the venv\'s interpreter is not a root-maintained executable'); }
    const prefix = path.dirname(path.dirname(venv.base));
    if (path.basename(path.dirname(venv.base)) !== 'bin' || prefix === '/') refuse('the base interpreter ' + venv.base + ' is not in a <prefix>/bin directory');
    return { sha256: manifest.sha256, entries: manifest.entries, python: venv.python, venv, command, prefix };
  } catch (error) {
    const detail = error instanceof PinRefused ? error.message : 'the runtime could not be read safely';
    throw new KitchenError('E_STATE_INIT_PIN', 'state.' + key + ': OKFy was not run: ' + detail, { checks: [{ name, ok: false, detail }] });
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The call

/**
 * Started through the venv's interpreter link with `-I -S -B -c`: isolated (no environment, no user site, no script
 * directory on the path), with no automatic site startup (no site-packages on the path, no .pth file processed, no
 * sitecustomize) and no bytecode writes. Before any code of the console script runs, the bootstrap proves:
 * - the flags, and that `site` was never imported; the version is the venv's (major.minor);
 * - the prefixes are the base interpreter's `<prefix>`, the executable is the venv's link, and every sys.path entry,
 *   every importer-cache key and every module loaded so far lie in `<prefix>/lib` (the root-controlled standard library)
 *   or in the venv (normalised paths only);
 * - `sys.meta_path` is exactly the stock BuiltinImporter, FrozenImporter, PathFinder, and `sys.path_hooks` exactly the
 *   stock zipimporter and FileFinder hook with the stock loaders, so no finder can map a name elsewhere.
 * It then appends the venv's site-packages (a plain path entry: no .pth is read), and proves that the console script's
 * module (OKFY_CONTRACT.module) resolves through those stock finders to a file inside the venv, without importing it.
 * Only then does it run the console script. A failure prints `E_KITCHEN_RUNTIME_NOT_CONFINED <check>` and exits 125.
 */
const BOOTSTRAP = [
  'import sys',
  'venv, prefix, minor, packages, module, script = sys.argv[1:7]',
  'def under(p, root):',
  '    if not isinstance(p, str): return False',
  '    q = p + "/"',
  '    return (p == root or p.startswith(root + "/")) and "//" not in p and "/./" not in q and "/../" not in q',
  'def inside(p): return under(p, venv) or under(p, prefix + "/lib")',
  'def stop(check):',
  '    sys.stderr.write("E_KITCHEN_RUNTIME_NOT_CONFINED " + check + "\\n")',
  '    sys.exit(125)',
  'def checks():',
  '    import _frozen_importlib as fi, _frozen_importlib_external as fe, zipimport',
  '    f = sys.flags',
  '    yield "flags", (f.isolated == 1 and f.ignore_environment == 1 and f.no_user_site == 1 and f.no_site == 1',
  '        and f.dont_write_bytecode == 1 and "site" not in sys.modules)',
  '    yield "version", "%d.%d" % sys.version_info[:2] == minor',
  '    yield "prefix", all(p == prefix for p in (sys.prefix, sys.exec_prefix, sys.base_prefix, sys.base_exec_prefix)) and under(sys.executable, venv)',
  '    yield "path", all(inside(p) for p in sys.path)',
  '    yield "modules", all(inside(getattr(m, "__file__", None) or venv) for m in list(sys.modules.values()))',
  '    stock = (fi.BuiltinImporter, fi.FrozenImporter, fe.PathFinder)',
  '    yield "meta_path", len(sys.meta_path) == 3 and all(a is b for a, b in zip(sys.meta_path, stock))',
  '    hooks, ref = sys.path_hooks, fe.FileFinder.path_hook(*fe._get_supported_file_loaders())',
  '    cells = [c.cell_contents for c in (getattr(hooks[1], "__closure__", None) or ())] if len(hooks) == 2 else []',
  '    yield "path_hooks", (len(hooks) == 2 and hooks[0] is zipimport.zipimporter and type(hooks[1]) is type(ref)',
  '        and hooks[1].__code__ is ref.__code__ and len(cells) == 2 and cells[0] is fe.FileFinder',
  '        and list(cells[1]) == list(ref.__closure__[1].cell_contents))',
  '    yield "importer_cache", all(inside(k) and (v is None or type(v) in (fe.FileFinder, zipimport.zipimporter))',
  '        for k, v in list(sys.path_importer_cache.items()))',
  '    sys.path.append(packages)',
  '    spec = None',
  '    for finder in sys.meta_path:',
  '        spec = finder.find_spec(module, None)',
  '        if spec is not None: break',
  '    yield "module_origin", (spec is not None and spec.has_location and under(spec.origin, packages)',
  '        and type(spec.loader) in (fe.SourceFileLoader, fe.SourcelessFileLoader, fe.ExtensionFileLoader)',
  '        and all(under(p, packages) for p in (spec.submodule_search_locations or ())))',
  '    yield "importer_cache", all(inside(k) for k in list(sys.path_importer_cache))',
  'name = "bootstrap"',
  'try:',
  '    for name, ok in checks():',
  '        if not ok: stop(name)',
  'except Exception:',
  '    stop(name)',
  'sys.argv = [script] + sys.argv[7:]',
  'with open(script, "rb") as h:',
  '    code = compile(h.read(), script, "exec")',
  'exec(code, {"__name__": "__main__", "__file__": script, "__builtins__": __builtins__})',
].join('\n');

/** OKFy's environment: Kitchen's own Git environment, and no Git hook or fsmonitor for the Git that OKFy runs. */
function okfyEnv(): Record<string, string> {
  return { PATH: '/usr/bin:/bin', HOME: '/nonexistent', LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: '/dev/null', GIT_CONFIG_KEY_1: 'core.fsmonitor', GIT_CONFIG_VALUE_1: 'false' };
}

export type GitRun = (args: string[]) => { status: number | null; stdout: string };

/** The scratch is exactly the seed checkout: HEAD on main is the seed commit, the tree is clean, no other ref. */
function untouched(run: GitRun, seedCommit: string): boolean {
  const head = run(['rev-parse', '--verify', 'HEAD^{commit}']), status = run(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=matching']);
  const refs = run(['for-each-ref', '--format=%(refname)']);
  return head.status === 0 && head.stdout.trim() === seedCommit && status.status === 0 && status.stdout === ''
    && refs.status === 0 && refs.stdout === 'refs/heads/main\n';
}

/** What OKFy reported matches the scratch: one commit on the seed changing only meta/purpose.md, which names the UID. */
function confirmed(run: GitRun, seedCommit: string, uid: string, commit: string): boolean {
  const ok = (args: string[], expect: (out: string) => boolean): boolean => { const done = run(args); return done.status === 0 && expect(done.stdout); };
  return ok(['rev-parse', '--verify', 'HEAD^{commit}'], out => out.trim() === commit)
    && ok(['symbolic-ref', 'HEAD'], out => out === 'refs/heads/main\n')
    && ok(['rev-list', '--parents', '--max-count=1', 'HEAD'], out => out === commit + ' ' + seedCommit + '\n')
    && ok(['diff-tree', '-r', '--no-commit-id', '--no-renames', '--name-only', '-z', seedCommit, commit], out => out === OKFY_CONTRACT.changedPath + '\0')
    && ok(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=matching'], out => out === '')
    && ok(['for-each-ref', '--format=%(refname)'], out => out === 'refs/heads/main\n')
    && ok(['cat-file', 'blob', commit + ':' + OKFY_CONTRACT.changedPath], out => out.includes(uid))
    && ok(['cat-file', 'blob', seedCommit + ':' + OKFY_CONTRACT.changedPath], out => !out.includes(uid));
}

function parseSuccess(stdout: string): { bundle_uid: string; commit: string } | null {
  const lines = stdout.endsWith('\n') ? stdout.slice(0, -1).split('\n') : stdout.split('\n');
  if (lines.length !== 1) return null;
  let value: unknown;
  try { value = JSON.parse(lines[0]!); } catch { return null; }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).sort().join(',') !== [...OKFY_CONTRACT.successKeys].sort().join(',')) return null;
  const { bundle_uid, commit } = record;
  return typeof bundle_uid === 'string' && UUID4.test(bundle_uid) && typeof commit === 'string' && COMMIT.test(commit) ? { bundle_uid, commit } : null;
}

const unconfirmed = (key: string, why: string, okfyCode?: string): KitchenError => new KitchenError('E_STATE_INIT_UNCONFIRMED',
  'state.' + key + ': OKFy\'s effect on the scratch is unconfirmed (' + why + '); the scratch is discarded and nothing is published; ' +
  'rerun prepare, which mints a new private bundle_uid in a new scratch',
  { ...(okfyCode === undefined ? {} : { okfy_code: okfyCode }), checks: [{ name: 'state.' + key + '.init.okfy', ok: false, detail: why }] });
const leading = (line: string, code: string): boolean => line === code || line.startsWith(code + ':') || line.startsWith(code + ' ');

/**
 * Runs the contract's command once on `bundle` (the scratch's work tree) and returns the UID only when everything it
 * reported is confirmed on disk. A refusal (exit 2 with a known code and the scratch untouched) is E_STATE_INIT_REFUSED;
 * anything else after the start is E_STATE_INIT_UNCONFIRMED. The caller never publishes the scratch after either, and
 * never calls again on it.
 */
/** The exact process Kitchen starts for `bundle`: the pinned interpreter, its flags, the bootstrap and its arguments. */
export function okfyInvocation(pin: OkfyInitPin, proof: RuntimeProof, bundle: string, argv = OKFY_CONTRACT.argv(bundle)): { file: string; args: string[]; env: Record<string, string>; cwd: string } {
  const minor = proof.venv.version.split('.').slice(0, 2).join('.');
  return { file: proof.python, env: okfyEnv(), cwd: '/',
    args: ['-I', '-S', '-B', '-c', BOOTSTRAP, pin.venv, proof.prefix, minor, proof.venv.site, OKFY_CONTRACT.module, proof.command, ...argv] };
}
const NOT_CONFINED = /^E_KITCHEN_RUNTIME_NOT_CONFINED ([a-z_]{1,32})$/u;

export function runOkfy(key: string, pin: OkfyInitPin, proof: RuntimeProof, bundle: string, seedCommit: string, run: GitRun): OkfyInitRecord {
  // The base interpreter is still the file whose bytes verifyVenv read (same device, inode, size, mtime and ctime). It
  // and its directories are root-controlled, so only root could change it in between; this narrows that window.
  let now: string | null = null;
  try { now = fileIdentity(proof.venv.base); } catch { /* refused below */ }
  if (now === null || now !== proof.venv.identity) {
    const detail = 'OKFy was not run: the interpreter changed after it was verified';
    throw new KitchenError('E_STATE_INIT_PIN', 'state.' + key + ': ' + detail, { checks: [{ name: 'state.' + key + '.init.okfy', ok: false, detail }] });
  }
  const call = okfyInvocation(pin, proof, bundle);
  const done = spawnSync(call.file, call.args, {
    env: call.env, cwd: call.cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: OKFY_CONTRACT.timeoutMs, killSignal: 'SIGKILL', maxBuffer: 1 << 16 });
  const stderr = done.stderr ?? '', first = stderr.split('\n', 1)[0] ?? '';
  if (done.error !== undefined || done.status === null) throw unconfirmed(key, done.signal ? 'OKFy was killed (' + done.signal + ')' : 'OKFy did not finish');
  const notConfined = done.status === 125 ? NOT_CONFINED.exec(first)?.[1] : undefined;
  if (notConfined !== undefined) {
    const detail = 'the interpreter did not start isolated inside the venv and its standard library (bootstrap check ' + notConfined + '); OKFy\'s own code did not run';
    if (!untouched(run, seedCommit)) throw unconfirmed(key, detail + ', yet the scratch changed');
    throw new KitchenError('E_STATE_INIT_PIN', 'state.' + key + ': ' + detail, { checks: [{ name: 'state.' + key + '.init.okfy', ok: false, detail }] });
  }
  if (done.status === OKFY_CONTRACT.refusalStatus) {
    const code = OKFY_CONTRACT.refusals.find(known => leading(first, known));
    if (code === undefined) throw unconfirmed(key, 'OKFy exited 2 without a known refusal code');
    if (!untouched(run, seedCommit)) throw unconfirmed(key, 'OKFy refused with ' + code + ' but the scratch changed');
    const detail = 'OKFy refused the seed before writing: ' + code;
    throw new KitchenError('E_STATE_INIT_REFUSED', 'state.' + key + ': ' + detail + '; the scratch is discarded and nothing is published',
      { okfy_code: code, checks: [{ name: 'state.' + key + '.init.okfy', ok: false, detail, code }] });
  }
  if (done.status === OKFY_CONTRACT.unconfirmedStatus && leading(first, OKFY_CONTRACT.unconfirmedCode))
    throw unconfirmed(key, 'OKFy reported ' + OKFY_CONTRACT.unconfirmedCode, OKFY_CONTRACT.unconfirmedCode);
  if (done.status !== 0) throw unconfirmed(key, 'OKFy exited ' + done.status);
  const result = parseSuccess(done.stdout ?? '');
  if (result === null) throw unconfirmed(key, 'OKFy\'s output is not the one contract line');
  if (!confirmed(run, seedCommit, result.bundle_uid, result.commit))
    throw unconfirmed(key, 'the scratch is not one commit on the seed commit changing only ' + OKFY_CONTRACT.changedPath + ' with the reported bundle_uid');
  return { bundle_uid: result.bundle_uid, commit: result.commit, runtime_sha256: proof.sha256, okfy_commit: pin.commit };
}

type RetainedPin = Omit<OkfyInitPin, 'venv'> & { python: string };

/**
 * What the pinned OKFy finds wrong with the pages of `bundle` (`okfy validate`, read-only): its errors, not its warnings.
 * Null where the declaration pins no OKFy that Kitchen can run.
 */
export function pageErrors(key: string, pin: OkfyInitPin | RetainedPin | undefined, bundle: string, host: Host): string[] | null {
  if (pin === undefined || !('venv' in pin)) return null;
  const call = okfyInvocation(pin, verifyRuntime(key, pin, host), bundle, ['validate', bundle]);
  const done = spawnSync(call.file, call.args, { env: call.env, cwd: call.cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    timeout: OKFY_CONTRACT.timeoutMs, killSignal: 'SIGKILL', maxBuffer: 64 << 20 });
  try {
    const { findings } = JSON.parse(done.stdout) as { findings: { level: string; code: string; path: string; message: string }[] };
    return findings.filter(each => each.level === 'error').map(each => each.path + ': ' + each.message + ' (' + each.code + ')');
  } catch { throw new KitchenError('E_STATE_CHECK', 'state.' + key + ': OKFy did not check ' + bundle + ' (exit ' + String(done.status) + ')'); }
}

/**
 * The one call of the state path (src/kitchen/state.ts, prepareState): for a fresh target with `init.okfy`, inside its
 * scratch work tree `bundle`. Proves the runtime, runs the contract's command once and returns what the marker records.
 * Throws on any failure; the caller then discards the scratch through its journal and never calls again on it.
 */
export function mintInScratch(key: string, init: { okfy: OkfyInitPin | RetainedPin }, bundle: string, seedCommit: string, run: GitRun, host: Host,
  log: (entry: Record<string, unknown>) => void): MarkerInit {
  if (!('venv' in init.okfy)) throw new KitchenError('E_STATE_INIT_PIN', 'a retained interpreter pin cannot initialize new state');
  const proof = verifyRuntime(key, init.okfy, host);
  log({ state: key, init: 'okfy', runtime_sha256: proof.sha256, entries: proof.entries,
    python: { version: proof.venv.version, path: proof.venv.base, sha256: proof.venv.sha256 } });
  const record = runOkfy(key, init.okfy, proof, bundle, seedCommit, run);
  log({ state: key, init: 'okfy', bundle_uid: record.bundle_uid, commit: record.commit });
  return { okfy: record };
}
