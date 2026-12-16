// state.<key>.init.okfy (src/kitchen/okfy-init.ts): at the first prepare of a fresh Git state resource, a pinned OKFy
// runtime mints the pack's bundle_uid in the private scratch, before inventory, check, marker and publication.
//
// Synthetic throughout: the seed is the fixture pack; the OKFy runtime is a self-contained Python prefix built here from
// a copy of the host's interpreter, the few standard-library files it needs to start, and a synthetic `okfy` package in
// its site-packages whose CLI implements the agreed contract (`okfy migrate seed-uid <bundle>`; OKFY_CONTRACT). The driver's host model
// says the tree is root's (KITCHEN_TEST_ROOT_TREE); its real modes still count. Kitchen v1 runs only the one allowlisted
// interpreter build (SUPPORTED_PYTHON.builds), which the host's python3.12 is not: these synthetic runtimes are accepted
// only through the driver's test-only allowlist override (KITCHEN_TEST_PYTHON_BUILDS -> MainOptions.stateSeams), and the
// tests under "The interpreter allowlist" show that without it the same runtimes are refused before exec. The real
// allowlisted build is exercised only when external fixtures are provided (see the positive control below).
// No network or keys. Only the offline bundle fixture starts a synthetic Host.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { world, kitchen, git, privateScratch, PACK_FILES, dnaOf, DNA_FILES } from '../kitchen/world.mjs';
import { releaseWorld } from '../kitchen/upgrade-world.mjs';
import { offlineReleases, DEPENDENCY } from '../kitchen/offline-release.mjs';
import { treeInventory } from '../../dist/kitchen/state.js';
import { parseDeclaration } from '../../dist/kitchen/yaml.js';
import { validateResolvedDeclaration } from '../../dist/kitchen/decl.js';
import { runtimeManifest, okfyInvocation, OKFY_CONTRACT, readInterpreterImage, bindInterpreter, verifyRuntime, runOkfy, SUPPORTED_PYTHON } from '../../dist/kitchen/okfy-init.js';
import { realHost } from '../../dist/io/host.js';
import { parents } from '../../dist/pylike/pathio.js';

const scratch = privateScratch('state-init');
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
const driver = path.resolve('test/kitchen/driver.mjs');
const hash = value => createHash('sha256').update(value).digest('hex');
const OKFY_COMMIT = 'c'.repeat(39) + '1';
const SEED_GIT = { PATH: '/usr/bin:/bin', HOME: '/nonexistent', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', LC_ALL: 'C' };
const gitIn = (dir, ...args) => {
  const done = spawnSync('/usr/bin/git', ['-C', dir, ...args], { env: SEED_GIT, encoding: 'utf8' });
  assert.equal(done.status, 0, done.stderr);
  return done.stdout;
};

// ---------------------------------------------------------------------------------------------------------------------
// The synthetic runtime

const realPython = fs.existsSync('/usr/bin/python3') ? fs.realpathSync('/usr/bin/python3') : '';
const minor = /^python3\.([0-9]+)$/u.exec(path.basename(realPython))?.[1];
const stdlib = minor && path.join('/usr/lib', 'python3.' + minor);
// Kitchen supports exactly CPython 3.12 (SUPPORTED_PYTHON); the fixture copies the host's.
const usable = minor === '12' && fs.existsSync(path.join(stdlib, 'os.py')) && fs.existsSync(path.join(stdlib, 'encodings'));
const skip = usable ? false : 'the host python3 is not CPython 3.12 (python3.12) with its standard library under /usr/lib/python3.12';
const versionOf = v => (v >>> 24) + '.' + ((v >>> 16) & 0xff) + '.' + ((v >>> 8) & 0xff);
/**
 * The test-only allowlist entry for the host's interpreter (never in SUPPORTED_PYTHON.builds): handed to Kitchen only
 * through the driver's KITCHEN_TEST_PYTHON_BUILDS, i.e. MainOptions.stateSeams.pythonBuilds.
 */
const hostBuild = (bytes = usable ? fs.readFileSync(realPython) : null) => bytes && ({ sha256: hash(bytes),
  version: versionOf(readInterpreterImage(realPython).version), build: 'host-fixture (test only)', platform: 'linux-host', platlibdir: 'lib', source: realPython });
const HOST_BUILD = usable ? hostBuild() : null;

/** The synthetic OKFy CLI. Its behaviour is chosen by the control file; every call is logged. Imports only sys and os. */
const cliSource = (control, log) => `import os, sys
CONTROL = ${JSON.stringify(control)}
LOG = ${JSON.stringify(log)}
GIT = '/usr/bin/git'

def read(p):
    with open(p, 'rb') as h:
        return h.read().decode('utf-8')

def write(p, text):
    with open(p, 'wb') as h:
        h.write(text.encode('utf-8'))

def mode():
    try:
        return read(CONTROL).strip() or 'ok'
    except OSError:
        return 'ok'

def log(line):
    with open(LOG, 'ab') as h:
        h.write((line + '\\n').encode('utf-8'))

def git(bundle, *args):
    r, w = os.pipe()
    pid = os.fork()
    if pid == 0:
        os.close(r)
        os.dup2(w, 1)
        null = os.open('/dev/null', os.O_WRONLY)
        os.dup2(null, 2)
        try:
            os.execve(GIT, [GIT, '-C', bundle] + list(args), os.environ)
        finally:
            os._exit(127)
    os.close(w)
    out = b''
    while True:
        chunk = os.read(r, 65536)
        if not chunk:
            break
        out += chunk
    os.close(r)
    return os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]), out.decode('utf-8')

def refuse(code):
    sys.stderr.write(code + ': the synthetic okfy refuses\\n')
    return 2

def main():
    argv = sys.argv[1:]
    m = mode()
    log('call ' + ' '.join(argv[:2]) + ' mode=' + m + ' isolated=' + str(sys.flags.isolated) + ' no_site=' + str(sys.flags.no_site) + ' env=' + ','.join(sorted(os.environ)))
    if len(argv) != 3 or argv[:2] != ['migrate', 'seed-uid']:
        sys.stderr.write('usage: okfy migrate seed-uid <bundle>\\n')
        return 64
    bundle = argv[2]
    purpose = os.path.join(bundle, 'meta', 'purpose.md')
    if m.startswith('refuse-E_'):
        return refuse(m[len('refuse-'):])
    if m == 'exit-2-no-code':
        sys.stderr.write('Traceback (most recent call last):\\n  File "okfy/frontmatter.py", line 1\\nValueError: broken frontmatter\\n')
        return 2
    if m == 'exit-3-before-write':
        sys.stderr.write('E_SEED_UID_UNCONFIRMED: the synthetic okfy cannot tell\\n')
        return 3
    if not os.path.isdir(os.path.join(bundle, '.git')) or not os.path.isdir(os.path.join(bundle, 'meta')):
        return refuse('E_MIGRATE_TARGET')
    status, dirty = git(bundle, 'status', '--porcelain', '--untracked-files=all')
    if status != 0 or dirty != '' or not os.path.isfile(purpose):
        return refuse('E_SEED_UID_STATE')
    text = read(purpose)
    if not text.startswith('---\\n') or '\\n---\\n' not in text[3:]:
        return refuse('E_SEED_UID_STATE')
    front = text[4:text.index('\\n---\\n', 3)]
    if any(line.startswith('bundle_uid:') for line in front.split('\\n')):
        return refuse('E_SEED_UID_PRESENT')
    if os.path.exists(os.path.join(bundle, 'meta', 'okfy-ids')):
        return refuse('E_SEED_UID_NOT_FRESH')
    b = bytearray(os.urandom(16))
    b[6] = (b[6] & 0x0f) | 0x40
    b[8] = (b[8] & 0x3f) | 0x80
    h = b.hex()
    uid = '-'.join((h[:8], h[8:12], h[12:16], h[16:20], h[20:]))
    write(purpose, '---\\nbundle_uid: ' + uid + '\\n' + text[4:])
    if m == 'extra-change':
        write(os.path.join(bundle, 'notes', 'extra.md'), 'extra\\n')
    if m == 'refuse-after-write':
        return refuse('E_SEED_UID_STATE')
    git(bundle, 'add', '--all')
    if git(bundle, 'commit', '--quiet', '-m', 'okfy: seed bundle_uid')[0] != 0:
        sys.stderr.write('commit failed\\n')
        return 1
    commit = git(bundle, 'rev-parse', 'HEAD')[1].strip()
    log('minted ' + uid + ' ' + commit)
    if m == 'two-commits':
        git(bundle, 'commit', '--quiet', '--allow-empty', '-m', 'second')
        commit = git(bundle, 'rev-parse', 'HEAD')[1].strip()
    if m == 'untracked':
        write(os.path.join(bundle, 'stray'), 'stray\\n')
    if m == 'kill-after-write':
        os.kill(os.getpid(), 9)
    if m == 'unconfirmed-after-write':
        sys.stderr.write('E_SEED_UID_UNCONFIRMED: the synthetic okfy lost track\\n')
        return 3
    if m == 'exit-after-write':
        return 1
    if m == 'bad-json':
        sys.stdout.write('{"bundle_uid": "' + uid + '"}\\n')
        return 0
    if m == 'two-lines':
        sys.stdout.write('{"bundle_uid":"%s","commit":"%s"}\\nmore\\n' % (uid, commit))
        return 0
    if m == 'wrong-commit':
        commit = git(bundle, 'rev-parse', 'HEAD^')[1].strip()
    if m == 'wrong-uid':
        uid = uid[:-1] + ('0' if uid[-1] != '0' else '1')
    sys.stdout.write('{"bundle_uid":"%s","commit":"%s"}\\n' % (uid, commit))
    return 0
`;

/**
 * A self-contained Python prefix with the synthetic okfy package in lib/python3.<minor>/site-packages, next to its
 * okfy-0.0.0.dist-info (a prefix-sharing sibling: the documented global byte order and a depth-first walk differ on it);
 * returns its paths and pin. The pin is computed by the docs' calculator, not by src/.
 */
function makeRuntime(dir, { tamper = null, shape = null, allow = 'host' } = {}) {
  const runtime = path.join(dir, 'runtime'), control = path.join(dir, 'control'), log = path.join(dir, 'calls.log');
  const lib = path.join(runtime, 'lib', 'python3.' + minor), pkgs = path.join(lib, 'site-packages');
  for (const d of [path.join(runtime, 'bin'), path.join(lib, 'lib-dynload'), path.join(pkgs, 'okfy'), path.join(pkgs, 'okfy-0.0.0.dist-info')]) fs.mkdirSync(d, { recursive: true });
  fs.copyFileSync(realPython, path.join(runtime, 'bin', 'python3.' + minor));
  fs.chmodSync(path.join(runtime, 'bin', 'python3.' + minor), 0o755);
  fs.symlinkSync('python3.' + minor, path.join(runtime, 'bin', 'python3'));
  fs.copyFileSync(path.join(stdlib, 'os.py'), path.join(lib, 'os.py'));
  fs.cpSync(path.join(stdlib, 'encodings'), path.join(lib, 'encodings'), { recursive: true, filter: source => path.basename(source) !== '__pycache__' });
  fs.writeFileSync(path.join(pkgs, 'okfy', '__init__.py'), '');
  fs.writeFileSync(path.join(pkgs, 'okfy', 'cli.py'), cliSource(control, log));
  fs.writeFileSync(path.join(pkgs, 'okfy-0.0.0.dist-info', 'METADATA'), 'Metadata-Version: 2.1\nName: okfy\nVersion: 0.0.0\n');
  fs.writeFileSync(path.join(runtime, 'bin', 'okfy'), '#!' + path.join(runtime, 'bin', 'python3') + '\nimport sys\nfrom okfy.cli import main\nif __name__ == "__main__":\n    sys.exit(main())\n');
  const walk = p => {
    const info = fs.lstatSync(p);
    if (info.isSymbolicLink()) return;
    if (info.isDirectory()) { fs.chmodSync(p, 0o755); for (const leaf of fs.readdirSync(p)) walk(path.join(p, leaf)); }
    else if (p !== path.join(runtime, 'bin', 'python3.' + minor) && p !== path.join(runtime, 'bin', 'okfy')) fs.chmodSync(p, 0o644);
    else fs.chmodSync(p, 0o755);
  };
  walk(runtime);
  if (shape) shape(runtime);
  const pin = { runtime, python: path.join(runtime, 'bin', 'python3'), command: path.join(runtime, 'bin', 'okfy'), sha256: independentManifest(runtime), commit: OKFY_COMMIT };
  // The test-only allowlist: the host's interpreter, or (allow: 'as-shaped') whatever bytes `shape` left in
  // bin/python3.12, for the tests whose subject is a later check (the ELF checks), or none.
  const shaped = path.join(runtime, 'bin', 'python3.12');
  const builds = allow === 'host' ? [HOST_BUILD] : allow === 'as-shaped' ? [{ ...HOST_BUILD, sha256: hash(fs.readFileSync(shaped)) }] : [];
  if (tamper) tamper(runtime);
  return { runtime, control, log, pin, builds, env: { KITCHEN_TEST_ROOT_TREE: runtime, KITCHEN_TEST_PYTHON_BUILDS: JSON.stringify(builds) } };
}
/** The driver's host model, in process: the tree is root's with its real modes. */
const rootHost = tree => ({ ...realHost, lstat: p => (p === tree || p.startsWith(tree + '/')) ? { ...realHost.lstat(p), uid: 0, gid: 0 } : realHost.lstat(p) });
/** The driver's whole model (KITCHEN_TEST_ROOT_TREE), in process: the tree is root's and its ancestors are root's 0755 directories. */
const treeHost = tree => {
  const above = new Set(parents(tree)), inner = rootHost(tree);
  return { ...inner, lstat: p => above.has(p) ? { mode: fs.constants.S_IFDIR | 0o755, uid: 0, gid: 0 } : inner.lstat(p) };
};

/**
 * The manifest as docs/kitchen-cli.md (State init) specifies it, written from the docs and not from
 * src/kitchen/okfy-init.ts: list every entry in any order, then sort all of them once by the UTF-8 bytes of the relative
 * path (the root is ""), then hash the domain line and one compact JSON line per entry, each ending in "\n".
 */
function independentManifest(root) {
  const entries = [];
  const pending = [''];
  while (pending.length) {
    const rel = pending.pop(), full = rel ? root + '/' + rel : root, info = fs.lstatSync(full);
    if (info.isSymbolicLink()) entries.push([rel, { p: rel, t: 'l', l: fs.readlinkSync(full) }]);
    else if (info.isDirectory()) {
      entries.push([rel, { p: rel, t: 'd', m: info.mode & 0o7777 }]);
      for (const leaf of fs.readdirSync(full)) pending.push(rel ? rel + '/' + leaf : leaf);
    } else entries.push([rel, { p: rel, t: 'f', m: info.mode & 0o7777, s: String(info.size), h: hash(fs.readFileSync(full)) }]);
  }
  entries.sort(([a], [b]) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')));
  return hash('connectome.kitchen-runtime/v1\n' + entries.map(([, entry]) => JSON.stringify(entry) + '\n').join(''));
}
/** The other order, depth first with each directory's children sorted: what the docs do NOT specify. */
function depthFirstManifest(root) {
  const lines = ['connectome.kitchen-runtime/v1'];
  const walk = rel => {
    const full = rel ? root + '/' + rel : root, info = fs.lstatSync(full);
    if (info.isDirectory()) {
      lines.push(JSON.stringify({ p: rel, t: 'd', m: info.mode & 0o7777 }));
      for (const leaf of fs.readdirSync(full).sort()) walk(rel ? rel + '/' + leaf : leaf);
    } else lines.push(JSON.stringify({ p: rel, t: 'f', m: info.mode & 0o7777, s: String(info.size), h: hash(fs.readFileSync(full)) }));
  };
  walk('');
  return hash(lines.join('\n') + '\n');
}

// ---------------------------------------------------------------------------------------------------------------------
// Worlds

const shared = usable ? makeRuntime(fs.mkdtempSync(path.join(scratch, 'shared-'))) : null;
const read = w => parseDeclaration(fs.readFileSync(w.decl, 'utf8'));
const edit = (w, change) => { const d = read(w); change(d); fs.writeFileSync(w.decl, JSON.stringify(d) + '\n'); };
function make(name, { rt = shared, packFiles = PACK_FILES, init = true } = {}) {
  const w = world({ scratch: path.join(scratch, name), node: process.execPath, account: os.userInfo().username, packFiles });
  if (init) edit(w, d => { d.state.pack.init = { okfy: rt.pin }; });
  w.rt = rt;
  return w;
}
const run = (w, argv, extraEnv = {}) => kitchen(w, process.execPath, [...argv, '--decl', w.decl], { driver, extraEnv: { ...w.rt.env, ...extraEnv } });
const prep = (w, extraEnv) => run(w, ['prepare'], extraEnv);
const step = (name, action = 'crash') => ({ KITCHEN_TEST_STATE_STEP: name, KITCHEN_TEST_STATE_ACTION: action, KITCHEN_TEST_STATE_KEY: 'pack' });
const core = (result, status = 0) => { assert.equal(result.status, status, result.stdout + result.stderr); return result.receipt.core; };
const control = (w, mode) => { fs.writeFileSync(w.rt.control, mode + '\n'); };
const calls = w => { try { return fs.readFileSync(w.rt.log, 'utf8').split('\n').filter(line => line.startsWith('call ')); } catch { return []; } };
const minted = w => { try { return fs.readFileSync(w.rt.log, 'utf8').split('\n').filter(line => line.startsWith('minted ')).map(line => line.split(' ')[1]); } catch { return []; } };
const reset = rt => { fs.rmSync(rt.log, { force: true }); fs.rmSync(rt.control, { force: true }); };
const markerFile = w => path.join(w.root, 'kitchen', 'state', 'pack.json');
const marker = w => JSON.parse(fs.readFileSync(markerFile(w), 'utf8'));
const purpose = w => fs.readFileSync(path.join(w.paths.pack, 'meta', 'purpose.md'), 'utf8');
const uidIn = text => /^bundle_uid: ([0-9a-f-]{36})$/mu.exec(text)?.[1] ?? null;
const identity = p => { const info = fs.lstatSync(p, { bigint: true }); return [String(info.dev), String(info.ino)]; };
const leftovers = w => fs.existsSync(w.paths.state) ? fs.readdirSync(w.paths.state).filter(leaf => leaf.startsWith('.pack.kitchen-new-')) : [];
const pending = w => fs.existsSync(path.join(w.root, 'kitchen', 'state', 'pack.pending'));
const check = (result, name) => result.receipt?.core.checks?.find(row => row.name === name);
const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
/** Nothing of the pack was published and nothing of its prepare is left behind. */
function nothingPublished(w) {
  assert.equal(fs.existsSync(w.paths.pack), false);
  assert.equal(fs.existsSync(markerFile(w)), false);
  assert.equal(pending(w), false);
  assert.deepEqual(leftovers(w), []);
}
/** Every file of the pack outside .git, with purpose.md's bundle_uid line removed. */
function seededContent(root) {
  const out = {};
  const walk = rel => {
    for (const leaf of fs.readdirSync(path.join(root, rel)).sort()) {
      const r = rel ? rel + '/' + leaf : leaf, full = path.join(root, r);
      if (r === '.git') continue;
      if (fs.lstatSync(full).isDirectory()) walk(r);
      else out[r] = fs.readFileSync(full, 'utf8').replace(/^bundle_uid: .*\n/mu, '');
    }
  };
  walk('');
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------

test('the runtime manifest is the documented canonical form', { skip }, () => {
  assert.equal(runtimeManifest(shared.runtime, rootHost(shared.runtime)).sha256, shared.pin.sha256);
  assert.equal(shared.pin.sha256, independentManifest(shared.runtime));
  // site-packages holds okfy/ and okfy-0.0.0.dist-info/: the two orders differ on this tree, so the pin above is the
  // documented global order and not a depth-first walk.
  assert.notEqual(depthFirstManifest(shared.runtime), shared.pin.sha256);
  assert.deepEqual(OKFY_CONTRACT.argv('/b'), ['migrate', 'seed-uid', '/b']);
  assert.deepEqual([...OKFY_CONTRACT.refusals], ['E_SEED_UID_PRESENT', 'E_SEED_UID_NOT_FRESH', 'E_SEED_UID_STATE', 'E_MIGRATE_TARGET']);
  assert.deepEqual([OKFY_CONTRACT.refusalStatus, OKFY_CONTRACT.unconfirmedStatus, OKFY_CONTRACT.unconfirmedCode], [2, 3, 'E_SEED_UID_UNCONFIRMED']);
});

test('manifest order: one global byte order of the relative path, not depth first (a, a-file, a/child)', () => {
  // Nested prefix-sharing siblings: a directory `a` with a child, a file `a-file`, and the same again one level down.
  // The manifest text is written out by hand from the docs; '-' (0x2d) sorts before '/' (0x2f).
  const root = fs.mkdtempSync(path.join(scratch, 'order-'));
  for (const d of ['a', 'a/child', 'a/child/x']) fs.mkdirSync(path.join(root, d), { mode: 0o755 });
  const files = { 'a-file': 'one\n', 'a/child-file': 'two\n', 'a/child/x/y': 'three\n', 'a/child/x-z': 'four\n', 'a0': 'five\n' };
  for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(root, rel), text, { mode: 0o644 });
  for (const d of ['', 'a', 'a/child', 'a/child/x']) fs.chmodSync(path.join(root, d), 0o755);
  const f = rel => ({ p: rel, t: 'f', m: 0o644, s: String(Buffer.byteLength(files[rel])), h: hash(files[rel]) });
  const d = rel => ({ p: rel, t: 'd', m: 0o755 });
  const documented = [d(''), d('a'), f('a-file'), d('a/child'), f('a/child-file'), d('a/child/x'), f('a/child/x-z'), f('a/child/x/y'), f('a0')];
  const text = 'connectome.kitchen-runtime/v1\n' + documented.map(entry => JSON.stringify(entry) + '\n').join('');
  assert.deepEqual(documented.map(entry => entry.p), ['', 'a', 'a-file', 'a/child', 'a/child-file', 'a/child/x', 'a/child/x-z', 'a/child/x/y', 'a0']);
  assert.deepEqual(documented.map(entry => entry.p), documented.map(entry => entry.p).sort((x, y) => Buffer.compare(Buffer.from(x), Buffer.from(y))));
  const actual = runtimeManifest(root, rootHost(root));
  assert.equal(actual.sha256, hash(text));
  assert.equal(actual.entries, documented.length);
  assert.equal(independentManifest(root), hash(text));
  assert.notEqual(depthFirstManifest(root), hash(text), 'the fixture must tell the two orders apart');
});

test('A/B: two fresh prepares from identical seed bytes publish different bundle_uids; all else equal; DNA green', { skip }, () => {
  reset(shared);
  const a = make('ab-a'), b = make('ab-b');
  assert.equal(a.seedCommit, b.seedCommit, 'identical seed bytes and history');
  const ra = core(prep(a)), rb = core(prep(b));
  assert.equal(calls(a).length, 2);
  for (const line of calls(a)) assert.match(line, /^call migrate seed-uid mode=ok isolated=1 no_site=1 env=GIT_CONFIG_COUNT,GIT_CONFIG_GLOBAL,GIT_CONFIG_KEY_0,GIT_CONFIG_KEY_1,GIT_CONFIG_NOSYSTEM,GIT_CONFIG_VALUE_0,GIT_CONFIG_VALUE_1,GIT_TERMINAL_PROMPT,HOME,LC_ALL,PATH$/u);
  const [ua, ub] = [a, b].map(w => uidIn(purpose(w)));
  assert.match(ua, UUID4);
  assert.match(ub, UUID4);
  assert.notEqual(ua, ub);
  assert.deepEqual(minted(a), [ua, ub]);
  for (const [w, r, uid] of [[a, ra, ua], [b, rb, ub]]) {
    const row = r.state.find(x => x.key === 'pack');
    assert.deepEqual([row.created, row.bundle_uid], [true, uid]);
    const m = marker(w);
    assert.deepEqual(Object.keys(m.init.okfy).sort(), ['bundle_uid', 'commit', 'okfy_commit', 'runtime_sha256']);
    assert.equal(m.init.okfy.bundle_uid, uid);
    assert.equal(m.init.okfy.okfy_commit, OKFY_COMMIT);
    assert.equal(m.init.okfy.runtime_sha256, w.rt.pin.sha256);
    assert.equal(m.seed_commit, w.seedCommit);
    // One OKFy commit on the seed commit, changing only meta/purpose.md; nothing else in the work tree.
    assert.equal(gitIn(w.paths.pack, 'rev-parse', 'HEAD').trim(), m.init.okfy.commit);
    assert.equal(gitIn(w.paths.pack, 'rev-list', '--parents', '-n', '1', 'HEAD').trim(), m.init.okfy.commit + ' ' + w.seedCommit);
    assert.equal(gitIn(w.paths.pack, 'diff-tree', '-r', '--name-only', '--no-commit-id', w.seedCommit, 'HEAD'), 'meta/purpose.md\n');
    assert.equal(gitIn(w.paths.pack, 'status', '--porcelain', '--untracked-files=all'), '');
    // The DNA check of the shipped plugin ran on the scratch and is green.
    const dna = r.checks.filter(x => /dna/iu.test(x.name));
    assert.ok(dna.length > 0 && dna.every(x => x.ok), JSON.stringify(r.checks));
  }
  assert.deepEqual(seededContent(a.paths.pack), seededContent(b.paths.pack));
  assert.equal(seededContent(a.paths.pack)['meta/purpose.md'], PACK_FILES['meta/purpose.md']);
  assert.equal(dnaOf(Object.fromEntries(Object.entries(seededContent(a.paths.pack)).filter(([k]) => k.startsWith('dna/')))), dnaOf(DNA_FILES));
});

test('reruns of prepare and verify never call OKFy again or change the bundle_uid', { skip }, () => {
  reset(shared);
  const w = make('rerun');
  core(prep(w));
  const uid = uidIn(purpose(w)), before = fs.readFileSync(markerFile(w), 'utf8'), inode = identity(w.paths.pack), head = gitIn(w.paths.pack, 'rev-parse', 'HEAD');
  for (let i = 0; i < 2; i++) {
    const again = core(prep(w));
    assert.deepEqual(again.state.find(x => x.key === 'pack'), { ...again.state.find(x => x.key === 'pack'), created: false, bundle_uid: uid });
    const verified = run(w, ['verify']);
    assert.equal(core(verified).ok, true);
    assert.match(check(verified, 'state.pack.origin').detail, new RegExp('bundle_uid ' + uid));
  }
  assert.equal(calls(w).length, 1);
  assert.equal(fs.readFileSync(markerFile(w), 'utf8'), before);
  assert.deepEqual(identity(w.paths.pack), inode);
  assert.equal(gitIn(w.paths.pack, 'rev-parse', 'HEAD'), head);
  assert.equal(uidIn(purpose(w)), uid);
  assert.equal(core(run(w, ['verify'])).ok, true);
});

test('update to the next template commit keeps the pack and its bundle_uid, with no OKFy call', { skip }, () => {
  reset(shared);
  const { w } = releaseWorld({ scratch: fs.mkdtempSync(path.join(scratch, 'update-')), packInit: shared.pin });
  w.rt = shared;
  for (const op of ['fetch', 'plan', 'prepare', 'verify', 'start']) core(run(w, [op]));
  assert.equal(calls(w).length, 1);
  const uid = uidIn(purpose(w)), before = fs.readFileSync(markerFile(w), 'utf8'), inode = identity(w.paths.pack), head = gitIn(w.paths.pack, 'rev-parse', 'HEAD');
  assert.equal(marker(w).init.okfy.bundle_uid, uid);
  const updated = core(run(w, ['update', '--human']));
  assert.equal(updated.activation, 'active');
  assert.equal(updated.declaration, 'target');
  assert.deepEqual(updated.steps.prepare.core.state.find(x => x.key === 'pack'),
    { ...updated.steps.prepare.core.state.find(x => x.key === 'pack'), created: false, bundle_uid: uid });
  assert.equal(calls(w).length, 1);
  assert.equal(fs.readFileSync(markerFile(w), 'utf8'), before);
  assert.deepEqual(identity(w.paths.pack), inode);
  assert.equal(gitIn(w.paths.pack, 'rev-parse', 'HEAD'), head);
  assert.equal(uidIn(purpose(w)), uid);
  assert.equal(core(run(w, ['verify'])).ok, true);
});

test('an existing pack gains no bundle_uid when init is declared later', { skip }, () => {
  reset(shared);
  const w = make('existing', { init: false });
  core(prep(w));
  const before = fs.readFileSync(markerFile(w), 'utf8'), text = purpose(w);
  edit(w, d => { d.state.pack.init = { okfy: shared.pin }; });
  const again = core(prep(w));
  assert.equal(again.state.find(x => x.key === 'pack').created, false);
  assert.equal(again.state.find(x => x.key === 'pack').bundle_uid, undefined);
  assert.equal(calls(w).length, 0);
  assert.equal(fs.readFileSync(markerFile(w), 'utf8'), before);
  assert.equal(purpose(w), text);
  assert.equal(core(run(w, ['verify'])).ok, true);
  assert.equal(core(run(w, ['plan'])).state.find(x => x.key === 'pack').init, undefined);
});

// Interruption around publication: Kitchen dies (exit 99, no finally) at each step. A rerun either recognises the
// published pack and its recorded UID (no second call, no second pack, no new UID), or, before publication, discards
// the scratch through the journal and mints in a new one; the first scratch's UID is never published.
for (const moment of ['state-init', 'inventory', 'during-check', 'before-marker', 'marker', 'after-rename', 'before-journal-clear', 'published']) {
  test('crash at ' + moment + ': the rerun recognises the published pack or discards the unpublished scratch', { skip }, () => {
    reset(shared);
    const w = make('crash-' + moment);
    const crashed = prep(w, step(moment));
    assert.equal(crashed.status, 99, crashed.stdout + crashed.stderr);
    assert.equal(calls(w).length, 1);
    const [first] = minted(w);
    assert.match(first, UUID4);
    const published = ['after-rename', 'before-journal-clear', 'published'].includes(moment);
    assert.equal(fs.existsSync(w.paths.pack), published);
    if (published) {
      assert.equal(marker(w).init.okfy.bundle_uid, first);
      assert.equal(uidIn(purpose(w)), first);
    }
    const inode = published ? identity(w.paths.pack) : null;
    const rerun = core(prep(w));
    const row = rerun.state.find(x => x.key === 'pack');
    assert.equal(pending(w), false);
    assert.deepEqual(leftovers(w), []);
    if (published) {
      // Recognised: no second call, the same pack (inode) and the UID its marker recorded.
      assert.deepEqual([row.created, row.bundle_uid], [false, first]);
      assert.equal(calls(w).length, 1);
      assert.deepEqual(identity(w.paths.pack), inode);
      assert.equal(marker(w).init.okfy.bundle_uid, first);
      assert.equal(uidIn(purpose(w)), first);
    } else {
      // Never published: the scratch holding `first` was discarded; one new call in a new scratch, one pack.
      assert.equal(calls(w).length, 2);
      const [, second] = minted(w);
      assert.notEqual(second, first);
      assert.deepEqual([row.created, row.bundle_uid], [true, second]);
      assert.equal(marker(w).init.okfy.bundle_uid, second);
      assert.equal(uidIn(purpose(w)), second);
      assert.equal(row.recovery.recovered, moment === 'state-init' || moment === 'inventory' || moment === 'during-check' || moment === 'before-marker' || moment === 'marker' ? 1 : 0);
    }
    assert.deepEqual(fs.readdirSync(w.paths.state), ['pack']);
    // A third prepare is a plain rerun.
    assert.equal(core(prep(w)).state.find(x => x.key === 'pack').created, false);
    assert.equal(calls(w).length, published ? 1 : 2);
  });
}

test('crash after rename with a changed pack stays red (E_STATE_CHECK) and never calls OKFy again', { skip }, () => {
  reset(shared);
  const w = make('crash-changed');
  assert.equal(prep(w, step('after-rename')).status, 99);
  const [first] = minted(w);
  fs.appendFileSync(path.join(w.paths.pack, 'notes', '.keep'), 'changed after the crash');
  for (let i = 0; i < 2; i++) {
    const red = core(prep(w), 1);
    assert.equal(red.error_code, 'E_STATE_CHECK');
    assert.ok(red.checks.some(x => x.name === 'state.pack.content' && !x.ok));
    assert.equal(check(run(w, ['verify']), 'state.pack.content').ok, false);
  }
  assert.equal(calls(w).length, 1);
  assert.equal(marker(w).init.okfy.bundle_uid, first);
  assert.equal(uidIn(purpose(w)), first);
});

test('a tampered runtime module is refused before anything of the runtime runs', { skip }, () => {
  const dir = fs.mkdtempSync(path.join(scratch, 'tamper-'));
  const sentinel = path.join(dir, 'ran');
  const rt = makeRuntime(dir, { tamper: runtime => fs.appendFileSync(path.join(runtime, 'lib', 'python3.' + minor, 'site-packages', 'okfy', 'cli.py'),
    '\nopen(' + JSON.stringify(sentinel) + ', "w").close()\n') });
  const w = make('tamper', { rt });
  const refused = core(prep(w), 1);
  assert.equal(refused.error_code, 'E_STATE_INIT_PIN');
  assert.match(refused.msg, /OKFy was not run: runtime digest mismatch: found [0-9a-f]{64}, pinned [0-9a-f]{64}/u);
  assert.equal(fs.existsSync(sentinel), false);
  assert.deepEqual(calls(w), []);
  nothingPublished(w);
});

for (const [label, change, words] of [
  ['an interpreter module (stdlib)', rt => fs.appendFileSync(path.join(rt, 'lib', 'python3.' + minor, 'encodings', 'utf_8.py'), '\n# changed\n'), /runtime digest mismatch/u],
  ['a new site module', rt => fs.writeFileSync(path.join(rt, 'lib', 'python3.' + minor, 'sitecustomize.py'), 'raise SystemExit(0)\n', { mode: 0o644 }), /runtime digest mismatch/u],
  ['the console script', rt => fs.appendFileSync(path.join(rt, 'bin', 'okfy'), '\n'), /runtime digest mismatch/u],
  ['a group-writable file', rt => fs.chmodSync(path.join(rt, 'lib', 'python3.' + minor, 'site-packages', 'okfy', 'cli.py'), 0o664), /group\/other-writable/u],
  ['a link that leaves the runtime', rt => fs.symlinkSync(stdlib, path.join(rt, 'lib', 'outside')), /leaves the runtime/u],
  ['a dangling link', rt => fs.symlinkSync('missing', path.join(rt, 'lib', 'dangling')), /dangling/u],
  ['a pyvenv.cfg', rt => fs.writeFileSync(path.join(rt, 'pyvenv.cfg'), 'home = /usr/bin\n'), /pyvenv\.cfg/u],
  ['a ._pth file', rt => fs.writeFileSync(path.join(rt, 'bin', 'python3.' + minor + '._pth'), '/usr/lib\n'), /\._pth/u],
]) {
  test('the runtime pin refuses ' + label + ' before exec', { skip }, () => {
    const dir = fs.mkdtempSync(path.join(scratch, 'pin-'));
    const rt = makeRuntime(dir, { tamper: change });
    const w = make('pin-' + label.replace(/[^a-z]+/gu, '-'), { rt });
    const refused = core(prep(w), 1);
    assert.equal(refused.error_code, 'E_STATE_INIT_PIN');
    assert.match(refused.msg, words);
    assert.deepEqual(calls(w), []);
    nothingPublished(w);
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// The interpreter is bound before it runs: no Python of the runtime or the host starts unless the binary is CPython 3.12
// and the tree is the prefix its path calculation must pick.

/**
 * A witness prefix OUTSIDE the runtime (in its parent, `dir`): `lib/python3.12/os.py` and an `encodings` package whose
 * import writes `sentinel`. If the interpreter were started and fell back from the tree, getpath's upward search would
 * take `dir` as its prefix and the witness would run at startup, before any bootstrap check.
 */
function outsideWitness(dir) {
  const lib = path.join(dir, 'lib', 'python3.' + minor), sentinel = path.join(dir, 'outside-startup-ran');
  fs.mkdirSync(path.join(lib, 'encodings'), { recursive: true });
  fs.mkdirSync(path.join(lib, 'lib-dynload'), { recursive: true });
  fs.copyFileSync(path.join(stdlib, 'os.py'), path.join(lib, 'os.py'));
  // At this point of startup there is no builtin open() yet; the builtin posix module is there.
  fs.writeFileSync(path.join(lib, 'encodings', '__init__.py'),
    'import posix\nposix.close(posix.open(' + JSON.stringify(sentinel) + ', posix.O_WRONLY | posix.O_CREAT, 0o644))\nraise SystemExit(97)\n');
  return sentinel;
}
/** Kitchen's exact process (okfyInvocation) for `python`, started directly past the static checks: the live control. */
function startDirectly(rt, python) {
  const proof = { sha256: rt.pin.sha256, entries: 0, python, minor, command: rt.pin.command, packages: path.join(rt.runtime, 'lib', 'python3.' + minor, 'site-packages') };
  const call = okfyInvocation(rt.pin, proof, path.join(rt.runtime, 'no-bundle'));
  return spawnSync(call.file, call.args, { env: call.env, cwd: call.cwd, encoding: 'utf8' });
}
/** The pin refused before exec: nothing of the runtime or the witness ran, OKFy was not called, nothing published. */
function refusedBeforeExec(w, words, sentinel) {
  const refused = core(prep(w), 1);
  assert.equal(refused.error_code, 'E_STATE_INIT_PIN');
  assert.match(refused.msg, /OKFy was not run: /u);
  assert.match(refused.msg, words);
  assert.doesNotMatch(refused.msg, /bootstrap check/u);
  if (sentinel) assert.equal(fs.existsSync(sentinel), false, 'startup Python ran');
  assert.deepEqual(calls(w), []);
  nothingPublished(w);
}

test('R2: a CPython 3.12 binary named python3.99 with only lib/python3.99 is refused before the interpreter starts', { skip }, () => {
  // R2's fixture: the minor used to be read from the file name, so this passed the static checks and the interpreter
  // then started from a standard library outside the tree. Now the layout is fixed (bin/python3.12) and the version is
  // read from the binary, so it is refused before exec. The live control shows what would have run.
  const dir = fs.mkdtempSync(path.join(scratch, 'r2-'));
  const sentinel = outsideWitness(dir);
  const rt = makeRuntime(dir, { shape: runtime => {
    const bin = path.join(runtime, 'bin'), wrong = path.join(runtime, 'lib', 'python3.99');
    fs.renameSync(path.join(bin, 'python3.' + minor), path.join(bin, 'python3.99'));
    fs.unlinkSync(path.join(bin, 'python3'));
    fs.symlinkSync('python3.99', path.join(bin, 'python3'));
    fs.renameSync(path.join(runtime, 'lib', 'python3.' + minor), wrong);
    fs.rmSync(path.join(wrong, 'encodings'), { recursive: true });
  } });
  const w = make('r2', { rt });
  refusedBeforeExec(w, /the interpreter must resolve to <runtime>\/bin\/python3\.12/u, sentinel);
  const live = startDirectly(rt, path.join(rt.runtime, 'bin', 'python3.99'));
  assert.equal(live.status, 1, live.stderr);
  assert.equal(fs.existsSync(sentinel), true, 'control: started directly, the interpreter runs the outside witness at startup');
});

for (const [label, change, words, fallsBack] of [
  ['no lib/python3.12 at all', lib => fs.rmSync(lib, { recursive: true }), /lib\/python3\.12\/os\.py is not a real file/u, true],
  ['no lib/python3.12/os.py', lib => fs.rmSync(path.join(lib, 'os.py')), /lib\/python3\.12\/os\.py is not a real file/u, true],
  ['no lib/python3.12/encodings', lib => fs.rmSync(path.join(lib, 'encodings'), { recursive: true }), /lib\/python3\.12\/encodings\/__init__\.py is not a real file/u, false],
  ['no lib/python3.12/lib-dynload', lib => fs.rmdirSync(path.join(lib, 'lib-dynload')), /lib\/python3\.12\/lib-dynload is not a real directory/u, false],
]) {
  test('required standard library absent (' + label + '): refused before the interpreter starts, the outside witness never runs', { skip }, () => {
    const dir = fs.mkdtempSync(path.join(scratch, 'stdlib-'));
    const sentinel = outsideWitness(dir);
    const rt = makeRuntime(dir, { shape: runtime => change(path.join(runtime, 'lib', 'python3.' + minor)) });
    const w = make('stdlib-' + label.replace(/[^a-z0-9]+/gu, '-'), { rt });
    refusedBeforeExec(w, words, sentinel);
    assert.match(core(prep(w), 1).msg, /not a self-contained CPython 3\.12 prefix/u);
    if (fallsBack) {
      // Control: the same process started directly does fall back to the outside prefix and runs its encodings.
      const live = startDirectly(rt, path.join(rt.runtime, 'bin', 'python3.' + minor));
      assert.equal(live.status, 1, live.stderr);
      assert.equal(fs.existsSync(sentinel), true, 'control: the fallback is live');
    }
  });
}

test('an ancestor lib/python312.zip, which getpath prefers to the tree\'s standard library, is refused before exec', { skip }, () => {
  const dir = fs.mkdtempSync(path.join(scratch, 'zip-'));
  const sentinel = outsideWitness(dir);
  fs.writeFileSync(path.join(dir, 'lib', 'python312.zip'), '');
  const rt = makeRuntime(dir);
  const w = make('ancestor-zip', { rt });
  refusedBeforeExec(w, new RegExp(path.join(dir, 'lib', 'python312.zip').replace(/[.]/gu, '\\.') + ' exists outside the runtime', 'u'), sentinel);
  // Control: with a complete tree, the zip in the parent still makes the parent the prefix and its encodings run.
  const live = startDirectly(rt, path.join(rt.runtime, 'bin', 'python3.' + minor));
  assert.equal(live.status, 1, live.stderr);
  assert.equal(fs.existsSync(sentinel), true, 'control: the ancestor zip moves the prefix out of the tree');
});

test('an ancestor lib/ that is not root-maintained (where a python312.zip could appear) is refused', { skip }, () => {
  const dir = fs.mkdtempSync(path.join(scratch, 'anclib-'));
  fs.mkdirSync(path.join(dir, 'lib'), { mode: 0o755 });
  const rt = makeRuntime(dir);
  refusedBeforeExec(make('ancestor-lib', { rt }), /\/lib is not root-maintained \(or not accessible\): a python312\.zip created there would become the interpreter's prefix/u);
});

test('a bin/lib directory in the tree (where getpath\'s search starts) is refused', { skip }, () => {
  const dir = fs.mkdtempSync(path.join(scratch, 'binlib-'));
  const rt = makeRuntime(dir, { shape: runtime => fs.mkdirSync(path.join(runtime, 'bin', 'lib'), { mode: 0o755 }) });
  refusedBeforeExec(make('bin-lib', { rt }), /the runtime holds bin\/lib, which would move the interpreter's prefix/u);
});

// ---------------------------------------------------------------------------------------------------------------------
// The interpreter allowlist: v1 runs exactly one interpreter binary, identified by the sha256 of its bytes.

test('SUPPORTED_PYTHON lists exactly one build: Astral CPython 3.12.16 (20261211), platlibdir lib; frozen', () => {
  assert.equal(SUPPORTED_PYTHON.builds.length, 1);
  assert.deepEqual({ ...SUPPORTED_PYTHON.builds[0] }, {
    sha256: '9611777cf56ebf9c1bea796f5bbdce6aa00e9cfd19364171443449b55750b261', version: '3.12.16', build: '20261211',
    platform: 'linux-x86_64', platlibdir: 'lib',
    source: 'Astral python-build-standalone CPython 3.12.16, build 20261211, Linux x86_64 (sys.platlibdir verified as lib)' });
  assert.equal(SUPPORTED_PYTHON.stdlib, SUPPORTED_PYTHON.builds[0].platlibdir + '/python3.12');
  for (const value of [SUPPORTED_PYTHON, SUPPORTED_PYTHON.builds, SUPPORTED_PYTHON.builds[0]]) assert.ok(Object.isFrozen(value));
  assert.throws(() => SUPPORTED_PYTHON.builds.push(HOST_BUILD ?? {}), TypeError);
  assert.throws(() => { SUPPORTED_PYTHON.builds[0].sha256 = 'f'.repeat(64); }, TypeError);
  if (HOST_BUILD) assert.ok(!SUPPORTED_PYTHON.builds.some(build => build.sha256 === HOST_BUILD.sha256), 'the host\'s python3.12 is not the allowlisted build');
});

/** Every process Kitchen started during a driver run (the driver's KITCHEN_TEST_CAPTURE spawn record). */
const spawned = file => { try { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(event => event.child); } catch { return []; } };
/** The processes of a runtime: started from inside it, or handed any path inside it. */
const ofRuntime = (events, runtime) => events.filter(event => event.child.startsWith(runtime + '/') || (event.argv ?? []).some(arg => typeof arg === 'string' && arg.startsWith(runtime + '/')));
/** Refused before exec without the test-only allowlist: no process of the runtime was spawned at all. */
function refusedByAllowlist(w, rt, sentinel) {
  const capture = path.join(w.scratch, 'spawned.jsonl');
  const refused = core(prep(w, { KITCHEN_TEST_PYTHON_BUILDS: '', KITCHEN_TEST_CAPTURE: capture }), 1);
  assert.equal(refused.error_code, 'E_STATE_INIT_PIN');
  assert.match(refused.msg, /OKFy was not run: the interpreter is not the supported build: bin\/python3\.12 has sha256 [0-9a-f]{64}; Kitchen v1 runs only CPython 3\.12\.16 build 20261211 \(linux-x86_64, sha256 9611777cf56ebf9c1bea796f5bbdce6aa00e9cfd19364171443449b55750b261\)/u);
  const children = spawned(capture);
  assert.ok(children.length > 0, 'the spawn record works (Kitchen ran git for the scratch)');
  assert.deepEqual(ofRuntime(children, rt.runtime), [], 'no process of the runtime was spawned');
  if (sentinel) assert.equal(fs.existsSync(sentinel), false, 'startup Python ran');
  assert.deepEqual(calls(w), []);
  nothingPublished(w);
  return refused;
}

test('allowlist: the host\'s CPython 3.12 in a complete, correctly pinned prefix is refused before exec without the test seam', { skip }, () => {
  const dir = fs.mkdtempSync(path.join(scratch, 'allow-host-'));
  const rt = makeRuntime(dir);
  const w = make('allow-host', { rt });
  const refused = refusedByAllowlist(w, rt, null);
  assert.ok(refused.msg.includes(HOST_BUILD.sha256), 'the refusal names the bytes it found');
  // Control: the same world with the test-only allowlist entry for these bytes prepares and mints.
  const minted = core(prep(w));
  assert.match(minted.state.find(x => x.key === 'pack').bundle_uid, UUID4);
  assert.equal(calls(w).length, 1);
});

test('allowlist: a lib64-style prefix (stdlib in lib64/python3.12, misleading lib/python3.12 landmarks) is refused before exec', { skip }, () => {
  // R3's P2 shape: a non-allowlisted 3.12 binary next to decoy lib/python3.12 landmarks, with its real standard library
  // elsewhere. Kitchen does not try to learn the binary's platlibdir: the bytes are not the allowlisted build, so it never
  // starts, whatever directory it would search.
  const dir = fs.mkdtempSync(path.join(scratch, 'allow-lib64-'));
  const sentinel = outsideWitness(dir);
  const rt = makeRuntime(dir, { shape: runtime => {
    const lib = path.join(runtime, 'lib', 'python3.' + minor), lib64 = path.join(runtime, 'lib64', 'python3.' + minor);
    fs.mkdirSync(path.dirname(lib64), { mode: 0o755 });
    fs.cpSync(lib, lib64, { recursive: true });
    // The decoys: the landmarks Kitchen checks, with nothing a startup could use.
    fs.writeFileSync(path.join(lib, 'os.py'), '# decoy landmark\n', { mode: 0o644 });
    fs.writeFileSync(path.join(lib, 'encodings', '__init__.py'), '# decoy landmark\n', { mode: 0o644 });
  } });
  refusedByAllowlist(make('allow-lib64', { rt }), rt, sentinel);
});

test('allowlist: one byte added to an allowlisted binary is refused before exec (exact bytes, not ELF content)', { skip }, () => {
  const dir = fs.mkdtempSync(path.join(scratch, 'allow-byte-'));
  const sentinel = outsideWitness(dir);
  const rt = makeRuntime(dir, { shape: runtime => fs.appendFileSync(path.join(runtime, 'bin', 'python3.' + minor), Buffer.from([0])) });
  // The test-only allowlist (rt.env) names the unchanged host bytes; the file differs by one trailing byte.
  const w = make('allow-byte', { rt });
  const capture = path.join(w.scratch, 'spawned.jsonl');
  const refused = core(prep(w, { KITCHEN_TEST_CAPTURE: capture }), 1);
  assert.equal(refused.error_code, 'E_STATE_INIT_PIN');
  assert.match(refused.msg, /the interpreter is not the supported build: bin\/python3\.12 has sha256 [0-9a-f]{64}; Kitchen v1 runs only CPython 3\.12\.[0-9]+ build host-fixture \(test only\)/u);
  assert.deepEqual(ofRuntime(spawned(capture), rt.runtime), []);
  assert.equal(fs.existsSync(sentinel), false);
  assert.deepEqual(calls(w), []);
  nothingPublished(w);
});

test('allowlist seam: unreachable from the CLI, the environment and the declaration', { skip }, () => {
  reset(shared);
  // 1. The shipped CLI entry hands `main` nothing but argv; only `main`'s second argument (MainOptions.stateSeams) can
  //    carry pythonBuilds, and only the test driver passes one.
  const cli = fs.readFileSync(path.resolve('src/cli.ts'), 'utf8');
  assert.deepEqual(cli.match(/\bmain\([^)]*\)/gu), ['main(argv)']);
  for (const file of fs.readdirSync(path.resolve('src'), { recursive: true }).filter(f => f.endsWith('.ts')).map(f => path.resolve('src', f))) {
    const text = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /PYTHON_BUILDS/u, file + ' reads no allowlist variable');
    const code = text.split('\n').filter(line => !/^\s*(\*|\/\/|\/\*)/u.test(line)).join('\n');
    if (/pythonBuilds/u.test(code)) assert.equal(path.relative(path.resolve('src'), file), 'kitchen/state.ts', 'pythonBuilds is only the StateSeams field');
  }
  const bundle = fs.readFileSync(path.resolve('dist/kitchen-0.1.0.mjs'), 'utf8');
  assert.doesNotMatch(bundle, /PYTHON_BUILDS/u);
  // In the bundle's code, pythonBuilds is read only from the state notes' seams (the rest are its doc comments).
  for (const use of new Set(bundle.match(/[\w.?]*pythonBuilds/gu)))
    assert.ok(['notes.seams?.pythonBuilds', 'StateSeams.pythonBuilds'].includes(use), use);
  // 2. The environment: the product never reads it. In process, with the variable set, the default list still refuses.
  const rt = shared;
  process.env.KITCHEN_TEST_PYTHON_BUILDS = JSON.stringify(rt.builds);
  try {
    assert.throws(() => verifyRuntime('pack', rt.pin, treeHost(rt.runtime)), error => error.code === 'E_STATE_INIT_PIN' && /not the supported build/u.test(error.message));
  } finally { delete process.env.KITCHEN_TEST_PYTHON_BUILDS; }
  assert.equal(verifyRuntime('pack', rt.pin, treeHost(rt.runtime), rt.builds).interpreter.build.build, 'host-fixture (test only)');
  // 3. The shipped launcher itself (no driver, so no seams at all), with the variable in its environment: refused, never
  //    started. (Without the driver's host model it may refuse on an earlier rule; it never reaches the interpreter.)
  const w = make('seam-cli');
  const direct = kitchen(w, process.execPath, ['prepare', '--decl', w.decl], { extraEnv: rt.env });
  assert.notEqual(direct.status, 0);
  assert.deepEqual(calls(w), []);
  nothingPublished(w);
  // 4. The declaration: init.okfy has a closed key set, so no allowlist, hash or build key is accepted.
  for (const key of ['builds', 'python_builds', 'python_sha256', 'allow', 'pythonBuilds']) {
    const saved = fs.readFileSync(w.decl);
    edit(w, d => { d.state.pack.init.okfy[key] = rt.builds; });
    assert.throws(() => validateResolvedDeclaration(read(w)), error => error.code === 'E_DECL' && new RegExp('okfy\\.' + key + ': key is not allowed', 'u').test(error.message), key);
    fs.writeFileSync(w.decl, saved);
  }
  assert.deepEqual(calls(w), []);
});

test('read/hash/exec binding: the manifest must read the same interpreter file, and it must not change before the start', { skip }, () => {
  const dir = fs.mkdtempSync(path.join(scratch, 'toctou-'));
  const rt = makeRuntime(dir);
  const python = path.join(rt.runtime, 'bin', 'python3.' + minor);
  // The same bytes and mode rewritten in place: the digest and the directory are unchanged, the file's identity
  // (mtime/ctime) is not. (Replacing the file by rename would also change bin/, which the manifest refuses on its own.)
  const swap = () => { const bytes = fs.readFileSync(python); fs.writeFileSync(python, bytes); };
  // (a) between the allowlist read and the manifest: swapped when the manifest walk reaches bin/python3 (just before
  //     bin/python3.12; the host model's lstat is the walk's first look at each entry).
  let swapped = false;
  const base = treeHost(rt.runtime);
  const racing = { ...base, lstat: p => { if (!swapped && p === path.join(rt.runtime, 'bin', 'python3')) { swapped = true; swap(); } return base.lstat(p); } };
  assert.throws(() => verifyRuntime('pack', rt.pin, racing, rt.builds),
    error => error.code === 'E_STATE_INIT_PIN' && /the interpreter changed between its identity check and the runtime manifest/u.test(error.message));
  assert.ok(swapped);
  // (b) after verification, before the start: runOkfy refuses without spawning.
  const proof = verifyRuntime('pack', rt.pin, treeHost(rt.runtime), rt.builds);
  swap();
  let gitCalls = 0;
  assert.throws(() => runOkfy('pack', rt.pin, proof, path.join(dir, 'no-bundle'), 'a'.repeat(40), () => { gitCalls++; return { status: 0, stdout: '' }; }),
    error => error.code === 'E_STATE_INIT_PIN' && /OKFy was not run: the interpreter changed after it was verified/u.test(error.message));
  assert.equal(gitCalls, 0);
  assert.equal(fs.existsSync(rt.log), false, 'the synthetic OKFy never ran');
});

/** The ELF64 little-endian offset of the PT_DYNAMIC segment's entries in `data` (the host interpreter's layout). */
function dynamicEntries(data) {
  const phoff = Number(data.readBigUInt64LE(32)), phnum = data.readUInt16LE(56);
  for (let i = 0; i < phnum; i++) {
    const h = phoff + i * 56;
    if (data.readUInt32LE(h) === 2) return { offset: Number(data.readBigUInt64LE(h + 8)), size: Number(data.readBigUInt64LE(h + 32)) };
  }
  throw new Error('no PT_DYNAMIC');
}
/** The file offset of the host interpreter's Py_Version value, read with the system's readelf-free layout: .dynsym. */
function pyVersionOffset(data) {
  const shoff = Number(data.readBigUInt64LE(40)), shnum = data.readUInt16LE(60);
  const sh = i => { const h = shoff + i * 64; return { type: data.readUInt32LE(h + 4), addr: Number(data.readBigUInt64LE(h + 16)), offset: Number(data.readBigUInt64LE(h + 24)), size: Number(data.readBigUInt64LE(h + 32)), link: data.readUInt32LE(h + 40) }; };
  for (let i = 0; i < shnum; i++) {
    const s = sh(i);
    if (s.type !== 11) continue;
    const names = sh(s.link);
    for (let o = s.offset; o < s.offset + s.size; o += 24) {
      const name = data.toString('latin1', names.offset + data.readUInt32LE(o), data.indexOf(0, names.offset + data.readUInt32LE(o)));
      const shndx = data.readUInt16LE(o + 6);
      if (name === 'Py_Version' && shndx !== 0) { const t = sh(shndx); return t.offset + Number(data.readBigUInt64LE(o + 8)) - t.addr; }
    }
  }
  throw new Error('no Py_Version');
}
const host64 = () => { const data = fs.readFileSync(realPython); return data[4] === 2 && data[5] === 1 ? data : null; };
for (const [label, patch, words] of [
  ['whose own Py_Version says 3.13 (a binary/landmark mismatch)', data => { data.writeUInt32LE(0x030d00f0, pyVersionOffset(data)); },
    /the interpreter is CPython 3\.13\.0 \(its Py_Version\); Kitchen supports exactly CPython 3\.12/u],
  ['that needs libpython as a shared library', data => {
    const at = data.indexOf(Buffer.from('libexpat.so.1\0', 'latin1'));
    assert.ok(at > 0);
    data.write('libpython3.12', at, 'latin1');
  }, /loads libpython3\.12 as a shared library/u],
  ['with a library search path outside the tree', data => {
    const dyn = dynamicEntries(data);
    let patched = false;
    for (let o = dyn.offset; o < dyn.offset + dyn.size; o += 16) if (data.readBigUInt64LE(o) === 0x15n) { data.writeBigUInt64LE(0x1dn, o); patched = true; break; }
    assert.ok(patched, 'no DT_DEBUG to turn into DT_RUNPATH');
  }, /library search path "" is not \$ORIGIN-relative inside the runtime/u],
  ['that is not an ELF executable (a script)', () => Buffer.from('#!/bin/sh\nexit 0\n'), /is not an ELF executable Kitchen can read \(no ELF header\)/u],
  ['that is an ELF executable without Py_Version (not CPython)', () => fs.readFileSync('/usr/bin/true'), /exports no Py_Version/u],
]) {
  test('the interpreter is bound by its own bytes: a bin/python3.12 ' + label + ' is refused before exec', { skip: skip || (host64() ? false : 'the host interpreter is not ELF64 little-endian') }, () => {
    const dir = fs.mkdtempSync(path.join(scratch, 'elf-'));
    const sentinel = outsideWitness(dir);
    // The patched bytes are put on the test-only allowlist, so that the ELF check (the second layer) is what refuses.
    const rt = makeRuntime(dir, { allow: 'as-shaped', shape: runtime => {
      const file = path.join(runtime, 'bin', 'python3.' + minor), data = fs.readFileSync(file);
      const out = patch(data) ?? data;
      fs.writeFileSync(file, out);
      fs.chmodSync(file, 0o755);
    } });
    refusedBeforeExec(make('elf-' + label.replace(/[^a-z0-9]+/gu, '-').slice(0, 40), { rt }), words, sentinel);
  });
}

/**
 * A minimal synthetic ELF file (never executed): one PT_LOAD over the whole file, a PT_DYNAMIC with DT_NEEDED,
 * DT_RUNPATH, DT_STRTAB, DT_STRSZ, and a .dynsym holding an optional Py_Version object. Built here from the ELF
 * specification, not from src/.
 */
function syntheticElf({ wide = true, le = true, needed = [], runpath = null, version = 0x030c05f0, size = wide ? 8 : 4 } = {}) {
  const put = (buf, off, bytes, value) => {
    const v = BigInt(value);
    for (let i = 0; i < bytes; i++) buf[off + (le ? i : bytes - 1 - i)] = Number((v >> BigInt(8 * i)) & 0xffn);
  };
  const W = wide ? 8 : 4, eh = wide ? 64 : 52, ph = wide ? 56 : 32, shs = wide ? 64 : 40, sym = wide ? 24 : 16, dynent = 2 * W;
  const strings = ['', ...needed, ...(runpath === null ? [] : [runpath]), 'Py_Version'];
  const offsets = []; let dynstr = Buffer.alloc(0);
  for (const text of strings) { offsets.push(dynstr.length); dynstr = Buffer.concat([dynstr, Buffer.from(text + '\0', 'latin1')]); }
  const align = n => (n + 7) & ~7;
  const strOff = eh + 2 * ph, dynOff = align(strOff + dynstr.length);
  const dyn = [...needed.map((_, i) => [1, offsets[1 + i]]), ...(runpath === null ? [] : [[29, offsets[1 + needed.length]]]), [5, strOff], [10, dynstr.length], [0, 0]];
  const symOff = align(dynOff + dyn.length * dynent), syms = version === null ? 1 : 2, valOff = align(symOff + syms * sym), shOff = align(valOff + 8);
  const buf = Buffer.alloc(shOff + 4 * shs);
  buf.write('\x7fELF', 0, 'latin1'); buf[4] = wide ? 2 : 1; buf[5] = le ? 1 : 2; buf[6] = 1;
  put(buf, 16, 2, 2); put(buf, 18, 2, 62); put(buf, 20, 4, 1);
  if (wide) { put(buf, 32, 8, eh); put(buf, 40, 8, shOff); put(buf, 52, 2, eh); put(buf, 54, 2, ph); put(buf, 56, 2, 2); put(buf, 58, 2, shs); put(buf, 60, 2, 4); }
  else { put(buf, 28, 4, eh); put(buf, 32, 4, shOff); put(buf, 40, 2, eh); put(buf, 42, 2, ph); put(buf, 44, 2, 2); put(buf, 46, 2, shs); put(buf, 48, 2, 4); }
  const phdr = (i, type, offset, filesz) => {
    const h = eh + i * ph;
    if (wide) { put(buf, h, 4, type); put(buf, h + 8, 8, offset); put(buf, h + 16, 8, offset); put(buf, h + 24, 8, offset); put(buf, h + 32, 8, filesz); put(buf, h + 40, 8, filesz); }
    else { put(buf, h, 4, type); put(buf, h + 4, 4, offset); put(buf, h + 8, 4, offset); put(buf, h + 12, 4, offset); put(buf, h + 16, 4, filesz); put(buf, h + 20, 4, filesz); }
  };
  phdr(0, 1, 0, buf.length); phdr(1, 2, dynOff, dyn.length * dynent);
  dynstr.copy(buf, strOff);
  dyn.forEach(([tag, value], i) => { put(buf, dynOff + i * dynent, W, tag); put(buf, dynOff + i * dynent + W, W, value); });
  if (version !== null) {
    const s = symOff + sym, name = offsets[strings.length - 1];
    if (wide) { put(buf, s, 4, name); buf[s + 4] = 0x11; put(buf, s + 6, 2, 3); put(buf, s + 8, 8, valOff); put(buf, s + 16, 8, size); }
    else { put(buf, s, 4, name); put(buf, s + 4, 4, valOff); put(buf, s + 8, 4, size); buf[s + 12] = 0x11; put(buf, s + 14, 2, 3); }
    put(buf, valOff, size, version);
  }
  const shdr = (i, type, offset, len, link) => {
    const h = shOff + i * shs;
    if (wide) { put(buf, h + 4, 4, type); put(buf, h + 16, 8, offset); put(buf, h + 24, 8, offset); put(buf, h + 32, 8, len); put(buf, h + 40, 4, link); }
    else { put(buf, h + 4, 4, type); put(buf, h + 12, 4, offset); put(buf, h + 16, 4, offset); put(buf, h + 20, 4, len); put(buf, h + 24, 4, link); }
  };
  shdr(1, 11, symOff, syms * sym, 2); shdr(2, 3, strOff, dynstr.length, 0); shdr(3, 1, valOff, 8, 0);
  return buf;
}

test('ELF reading: every class and byte order; the version, needs and search paths come from the file', () => {
  const dir = fs.mkdtempSync(path.join(scratch, 'synthetic-elf-'));
  const file = path.join(dir, 'python3.12');
  for (const wide of [true, false]) for (const le of [true, false]) {
    fs.writeFileSync(file, syntheticElf({ wide, le, needed: ['libm.so.6', 'libc.so.6'], runpath: '$ORIGIN/../lib:${ORIGIN}/x', version: 0x030c05f0 }));
    assert.deepEqual(readInterpreterImage(file), { needed: ['libm.so.6', 'libc.so.6'], searchPaths: ['$ORIGIN/../lib', '${ORIGIN}/x'], version: 0x030c05f0 }, `wide=${wide} le=${le}`);
    fs.writeFileSync(file, syntheticElf({ wide, le, version: null }));
    assert.deepEqual(readInterpreterImage(file), { needed: [], searchPaths: [], version: null });
  }
  if (usable && host64()) assert.equal(readInterpreterImage(realPython).version >>> 16, 0x030c);
  const runtime = path.join(dir, 'runtime'), python = path.join(runtime, 'bin', 'python3.12');
  fs.mkdirSync(path.dirname(python), { recursive: true });
  // Each synthetic file is put on an allowlist of its own (as 3.12.5), so that the ELF checks are what is exercised.
  const bind = (options, version = '3.12.5') => {
    const bytes = syntheticElf(options);
    fs.writeFileSync(python, bytes);
    const builds = [{ sha256: hash(bytes), version, build: 'synthetic', platform: 'none', platlibdir: 'lib', source: 'syntheticElf' }];
    try { const bound = bindInterpreter(runtime, python, builds); assert.equal(bound.build, builds[0]); assert.equal(bound.sha256, hash(bytes)); return bound.version; }
    catch (error) { return error.message; }
  };
  assert.equal(bind({ runpath: '$ORIGIN/../lib' }), '3.12.5');
  assert.equal(bind({ runpath: '$ORIGIN' }), '3.12.5');
  assert.equal(bind({ wide: false, le: false, runpath: '${ORIGIN}/../lib/x' }), '3.12.5');
  assert.match(bind({}, '3.12.16'), /the interpreter is CPython 3\.12\.5 \(its Py_Version\), not 3\.12\.16 as its allowlisted build says/u);
  // Without an allowlist entry for its bytes, nothing of the file is even parsed: the default list refuses it.
  fs.writeFileSync(python, syntheticElf({ runpath: '$ORIGIN/../lib' }));
  assert.throws(() => bindInterpreter(runtime, python), /the interpreter is not the supported build: bin\/python3\.12 has sha256 [0-9a-f]{64}; Kitchen v1 runs only CPython 3\.12\.16 build 20261211/u);
  fs.writeFileSync(python, '#!/bin/sh\nexit 0\n');
  assert.throws(() => bindInterpreter(runtime, python), /not the supported build/u);
  assert.match(bind({ runpath: '$ORIGIN/../../outside' }), /"\$ORIGIN\/\.\.\/\.\.\/outside" is not \$ORIGIN-relative inside the runtime/u);
  assert.match(bind({ runpath: '/usr/lib' }), /"\/usr\/lib" is not \$ORIGIN-relative/u);
  assert.match(bind({ runpath: '$ORIGINAL/x' }), /is not \$ORIGIN-relative/u);
  assert.match(bind({ needed: ['libpython3.12.so.1.0'] }), /loads libpython3\.12\.so\.1\.0 as a shared library/u);
  assert.match(bind({ version: 0x030b09f0 }), /is CPython 3\.11\.9 \(its Py_Version\)/u);
  assert.match(bind({ version: 0x040c00f0 }), /is CPython 4\.12\.0/u);
  assert.match(bind({ version: null }), /exports no Py_Version/u);
  for (const cut of [10, 63, 100]) {
    fs.writeFileSync(python, syntheticElf().subarray(0, cut));
    assert.throws(() => readInterpreterImage(python), /not an ELF executable Kitchen can read/u, 'truncated at ' + cut);
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// Import redirection: a hook inside the pinned prefix that maps `okfy` to code outside it.

/** An `okfy` package outside the runtime whose import (and main) writes the sentinel. */
function outsideOkfy(dir) {
  const source = path.join(dir, 'outside-src'), sentinel = path.join(dir, 'outside-ran');
  fs.mkdirSync(path.join(source, 'okfy'), { recursive: true });
  const touch = 'open(' + JSON.stringify(sentinel) + ', "w").close()\n';
  fs.writeFileSync(path.join(source, 'okfy', '__init__.py'), touch);
  fs.writeFileSync(path.join(source, 'okfy', 'cli.py'), touch + 'def main():\n    ' + touch + '    return 0\n');
  return { source, sentinel };
}
/** A PEP 660-style editable finder (synthetic: frozen/builtin imports only) mapping okfy to `source`. */
const editableFinder = source => 'import sys\nfrom _frozen_importlib_external import PathFinder\nMAPPING = {"okfy": ' + JSON.stringify(source) + '}\n' +
  'class _EditableFinder:\n    @classmethod\n    def find_spec(cls, name, path=None, target=None):\n' +
  '        return PathFinder.find_spec(name, [MAPPING[name]]) if name in MAPPING else None\n' +
  'def install():\n    if _EditableFinder not in sys.meta_path:\n        sys.meta_path.append(_EditableFinder)\n';
/**
 * A prefix whose own okfy is gone and whose package directory redirects okfy outside through `hook`; pinned correctly.
 * The hook goes into site-packages and into dist-packages, the directory a Debian-patched `site` (the host interpreter
 * copied here) processes instead, so that the live control below works with either interpreter build.
 */
function redirectedRuntime(label, hook) {
  const dir = fs.mkdtempSync(path.join(scratch, 'redirect-'));
  const outside = outsideOkfy(dir);
  const rt = makeRuntime(dir, { shape: runtime => {
    const lib = path.join(runtime, 'lib', 'python3.' + minor);
    fs.rmSync(path.join(lib, 'site-packages', 'okfy'), { recursive: true });
    fs.mkdirSync(path.join(lib, 'dist-packages'), { mode: 0o755 });
    fs.chmodSync(path.join(lib, 'dist-packages'), 0o755);
    for (const pkgs of ['site-packages', 'dist-packages'])
      for (const [leaf, text] of Object.entries(hook(outside.source))) fs.writeFileSync(path.join(lib, pkgs, leaf), text, { mode: 0o644 });
  } });
  return { ...rt, ...outside, label };
}
/** The same interpreter with -I -B but site startup on, importing okfy: shows the fixture's redirection is live. */
function redirectionIsLive(rt) {
  const done = spawnSync(path.join(rt.runtime, 'bin', 'python3'), ['-I', '-B', '-c', 'import okfy, sys; sys.stdout.write(okfy.__file__)'], { env: {}, cwd: '/', encoding: 'utf8' });
  assert.equal(done.status, 0, done.stderr);
  assert.equal(done.stdout, path.join(rt.source, 'okfy', '__init__.py'));
  assert.equal(fs.existsSync(rt.sentinel), true);
}
const HOOKS = [
  ['a PEP 660 editable finder (__editable__ .pth and finder module)', source => ({
    '__editable__.okfy-0.0.0.pth': 'import __editable___okfy_0_0_0_finder; __editable___okfy_0_0_0_finder.install()\n',
    '__editable___okfy_0_0_0_finder.py': editableFinder(source) })],
  ['a .pth path line', source => ({ 'okfy-src.pth': source + '\n' })],
  ['a .pth import line with a finder under another name', source => ({ 'zz-loader.pth': 'import okfy_loader; okfy_loader.install()\n', 'okfy_loader.py': editableFinder(source) })],
];

for (const [label, hook] of HOOKS) {
  test('import redirection: the pin refuses ' + label + ' before any OKFy code runs (sentinel never written)', { skip }, () => {
    const rt = redirectedRuntime(label, hook);
    const w = make('redirect-' + label.replace(/[^a-z0-9]+/gu, '-').slice(0, 40), { rt });
    const refused = core(prep(w), 1);
    assert.equal(refused.error_code, 'E_STATE_INIT_PIN');
    assert.match(refused.msg, /OKFy was not run: the runtime holds lib\/python3\.[0-9]+\/dist-packages\/[^ ]+, a startup or editable-install hook/u);
    assert.equal(fs.existsSync(rt.sentinel), false);
    assert.deepEqual(calls(w), []);
    nothingPublished(w);
    redirectionIsLive(rt);
  });

  test('import redirection: Kitchen\'s own invocation (-I -S, stock finders) does not follow ' + label + ' even unrefused', { skip }, () => {
    // The second layer, run directly past the static refusal: Kitchen's exact argv and environment (okfyInvocation).
    const rt = redirectedRuntime(label, hook);
    const lib = path.join(rt.runtime, 'lib', 'python3.' + minor);
    const proof = { sha256: rt.pin.sha256, entries: 0, python: path.join(rt.runtime, 'bin', 'python3.' + minor), minor, command: rt.pin.command, packages: path.join(lib, 'site-packages') };
    const call = okfyInvocation(rt.pin, proof, path.join(rt.runtime, 'no-bundle'));
    assert.deepEqual(call.args.slice(0, 4), ['-I', '-S', '-B', '-c']);
    const done = spawnSync(call.file, call.args, { env: call.env, cwd: call.cwd, encoding: 'utf8' });
    assert.equal(done.status, 125, done.stderr);
    assert.equal(done.stderr, 'E_KITCHEN_RUNTIME_NOT_CONFINED module_origin\n');
    assert.equal(fs.existsSync(rt.sentinel), false);
    redirectionIsLive(rt);
  });
}

// A finder installed by hashed code that runs at startup (the stdlib's encodings package) is not a .pth: the static
// rule cannot see it. The bootstrap's stock-finder checks stop it before the console script runs.
const STARTUP_HOOKS = [
  ['meta_path', source => editableFinder(source) + 'install()\n'],
  ['path_hooks', source => 'import sys as _s\nfrom _frozen_importlib_external import FileFinder as _FF, SourceFileLoader as _SL\n' +
    'def _hook(entry):\n    if entry.endswith("/site-packages"):\n        return _FF(' + JSON.stringify(source) + ', (_SL, [".py"]))\n    raise ImportError\n' +
    '_s.path_hooks.insert(0, _hook)\n'],
  ['importer_cache', source => 'import sys as _s\nfrom _frozen_importlib_external import FileFinder as _FF, SourceFileLoader as _SL\n' +
    'class _Cached(_FF):\n    pass\n' +
    '_s.path_importer_cache[' + JSON.stringify('@PKGS@') + '] = _Cached(' + JSON.stringify(source) + ', (_SL, [".py"]))\n'],
];
for (const [check, code] of STARTUP_HOOKS) {
  test('import redirection: a ' + check + ' hook installed at interpreter startup is stopped by the bootstrap (E_STATE_INIT_PIN)', { skip }, () => {
    const dir = fs.mkdtempSync(path.join(scratch, 'startup-'));
    const outside = outsideOkfy(dir);
    const rt = makeRuntime(dir, { shape: runtime => {
      const lib = path.join(runtime, 'lib', 'python3.' + minor);
      fs.rmSync(path.join(lib, 'site-packages', 'okfy'), { recursive: true });
      fs.appendFileSync(path.join(lib, 'encodings', '__init__.py'), '\n' + code(outside.source).replace('@PKGS@', path.join(lib, 'site-packages')));
    } });
    const w = make('startup-' + check.replace(/_/gu, '-'), { rt });
    const refused = core(prep(w), 1);
    assert.equal(refused.error_code, 'E_STATE_INIT_PIN');
    assert.match(refused.msg, new RegExp('did not start isolated inside the pinned tree \\(bootstrap check ' + check + '\\); OKFy\'s own code did not run', 'u'));
    assert.equal(fs.existsSync(outside.sentinel), false);
    assert.deepEqual(calls(w), []);
    nothingPublished(w);
    // Control: under -S without the bootstrap, the same hook does deliver the outside okfy.
    const live = spawnSync(path.join(rt.runtime, 'bin', 'python3'), ['-I', '-S', '-B', '-c', 'import sys; sys.path.append(sys.argv[1]); import okfy; sys.stdout.write(okfy.__file__)',
      path.join(rt.runtime, 'lib', 'python3.' + minor, 'site-packages')], { env: {}, cwd: '/', encoding: 'utf8' });
    assert.equal(live.status, 0, live.stderr);
    assert.equal(live.stdout, path.join(outside.source, 'okfy', '__init__.py'));
    assert.equal(fs.existsSync(outside.sentinel), true);
  });
}

test('the runtime pin refuses a tree that is not root-maintained, even with the right digest', { skip }, () => {
  reset(shared);
  const w = make('not-root');
  const refused = core(kitchen(w, process.execPath, ['prepare', '--decl', w.decl], { driver }), 1);
  assert.equal(refused.error_code, 'E_STATE_INIT_PIN');
  assert.match(refused.msg, /not root-maintained/u);
  assert.deepEqual(calls(w), []);
  nothingPublished(w);
});

for (const code of ['E_SEED_UID_PRESENT', 'E_SEED_UID_NOT_FRESH', 'E_SEED_UID_STATE', 'E_MIGRATE_TARGET']) {
  test('a refusal before writing (' + code + ') discards the scratch and reports the code', { skip }, () => {
    reset(shared);
    const w = make('refuse-' + code);
    control(w, 'refuse-' + code);
    const refused = core(prep(w), 1);
    assert.equal(refused.error_code, 'E_STATE_INIT_REFUSED');
    assert.equal(refused.okfy_code, code);
    assert.equal(calls(w).length, 1);
    nothingPublished(w);
    control(w, 'ok');
    const later = core(prep(w));
    assert.equal(later.state.find(x => x.key === 'pack').created, true);
    assert.equal(calls(w).length, 2);
  });
}

test('the synthetic CLI detects a seed that already has a bundle_uid (E_SEED_UID_PRESENT) on its own', { skip }, () => {
  reset(shared);
  const text = '---\nbundle_uid: 2b0c4e2e-6f1e-4c4a-9d7e-0123456789ab\ntitle: Purpose\n---\nA seed made by okfy init.\n';
  const w = make('seed-has-uid', { packFiles: { ...PACK_FILES, 'meta/purpose.md': text } });
  const refused = core(prep(w), 1);
  assert.deepEqual([refused.error_code, refused.okfy_code], ['E_STATE_INIT_REFUSED', 'E_SEED_UID_PRESENT']);
  nothingPublished(w);
});

for (const mode of ['bad-json', 'two-lines', 'wrong-commit', 'wrong-uid', 'two-commits', 'extra-change', 'untracked', 'exit-after-write',
  'kill-after-write', 'refuse-after-write', 'unconfirmed-after-write', 'exit-3-before-write', 'refuse-E_UNKNOWN', 'exit-2-no-code']) {
  test('an unconfirmed effect (' + mode + ') is never published; the rerun mints in a new scratch', { skip }, () => {
    reset(shared);
    const w = make('unconfirmed-' + mode);
    control(w, mode);
    const failed = core(prep(w), 1);
    assert.equal(failed.error_code, 'E_STATE_INIT_UNCONFIRMED');
    assert.match(failed.msg, /scratch is discarded and nothing is published; rerun prepare/u);
    assert.equal(failed.okfy_code, mode === 'unconfirmed-after-write' || mode === 'exit-3-before-write' ? 'E_SEED_UID_UNCONFIRMED' : undefined);
    assert.equal(calls(w).length, 1, 'one call per scratch');
    nothingPublished(w);
    const discarded = minted(w);
    control(w, 'ok');
    const later = core(prep(w));
    const uid = later.state.find(x => x.key === 'pack').bundle_uid;
    assert.match(uid, UUID4);
    assert.ok(!discarded.includes(uid));
    assert.equal(calls(w).length, 2);
    assert.equal(uidIn(purpose(w)), uid);
  });
}

test('declaration: init is only for git state, with python and command inside the runtime', { skip }, () => {
  reset(shared);
  const w = make('decl');
  for (const [change, words] of [
    [d => { d.state.spare = { kind: 'empty', init: { okfy: shared.pin } }; }, /state\.spare\.init: key is not allowed/u],
    [d => { d.state.pack.init.okfy.python = '/usr/bin/python3'; }, /python: must lie inside the runtime/u],
    [d => { d.state.pack.init.okfy.extra = 1; }, /okfy\.extra: key is not allowed/u],
    [d => { d.state.pack.init = { other: {} }; }, /init\.other: key is not allowed/u],
    [d => { delete d.state.pack.init.okfy.sha256; }, /sha256: missing key/u],
  ]) {
    const saved = fs.readFileSync(w.decl);
    edit(w, change);
    assert.throws(() => validateResolvedDeclaration(read(w)), error => error.code === 'E_DECL' && words.test(error.message), String(words));
    assert.equal(core(run(w, ['plan']), 2).error_code, 'E_DECL');
    fs.writeFileSync(w.decl, saved);
  }
  assert.match(core(run(w, ['plan'])).state.find(x => x.key === 'pack').init, /^okfy: /u);
});

// ---------------------------------------------------------------------------------------------------------------------
// Positive control: the allowlisted build itself, with its real standard library and the reviewed OKFy, no test seam.
//
// Supply the root-owned prefix of that exact build and the seed bundle via the two environment variables below.
// Neither input is fetched or modified. The driver runs `main` with its sandbox-ancestor model only, so the runtime
// is checked against SUPPORTED_PYTHON.builds and the engine's real root-ownership rule without an allowlist override.

const REAL_PREFIX = process.env.KITCHEN_TEST_REAL_PYTHON_PREFIX;
const REAL_SEED = process.env.KITCHEN_TEST_REAL_SEED_BUNDLE;
const REAL_LAUNCHER_SHA256 = '7786d5276aa42a7511ff3940b996013d380ab3c2fe97a61037e409baa2389511';
// OKFy's base commit for the frozen seed-uid candidate (recorded in the marker, not verified by Kitchen).
const REAL_OKFY_COMMIT = '21c69a674cf2a8b620ffe997575ce6533fd12489';
const realSkip = (() => {
  const missing = [
    !REAL_PREFIX && 'KITCHEN_TEST_REAL_PYTHON_PREFIX',
    !REAL_SEED && 'KITCHEN_TEST_REAL_SEED_BUNDLE',
  ].filter(Boolean);
  if (missing.length) return 'unset: ' + missing.join(', ');
  try {
    if (hash(fs.readFileSync(path.join(REAL_PREFIX, 'bin', 'python3.12'))) === SUPPORTED_PYTHON.builds[0].sha256 &&
        fs.statSync(REAL_SEED).isFile()) return false;
  } catch { /* Missing or unreadable fixture. */ }
  return 'expected the allowlisted interpreter in KITCHEN_TEST_REAL_PYTHON_PREFIX and a file at KITCHEN_TEST_REAL_SEED_BUNDLE';
})();

test('positive control: the allowlisted CPython 3.12.16 with its real stdlib runs the reviewed OKFy seed-uid; A/B differ', { skip: realSkip, timeout: 600_000 }, t => {
  const launcher = path.join(REAL_PREFIX, 'bin', 'okfy'), python = path.join(REAL_PREFIX, 'bin', 'python3.12');
  assert.equal(hash(fs.readFileSync(launcher)), REAL_LAUNCHER_SHA256, 'the generated launcher is the recorded one');
  // The pin is the docs' calculator over the whole prefix as it is (the launcher included), not src/.
  const pin = { runtime: REAL_PREFIX, python, command: launcher, sha256: independentManifest(REAL_PREFIX), commit: REAL_OKFY_COMMIT };
  t.diagnostic('runtime sha256 ' + pin.sha256);
  const proof = verifyRuntime('pack', pin, realHost);
  assert.deepEqual([proof.sha256, proof.python, proof.interpreter.sha256, proof.interpreter.version, proof.interpreter.build],
    [pin.sha256, python, SUPPORTED_PYTHON.builds[0].sha256, '3.12.16', SUPPORTED_PYTHON.builds[0]]);
  t.diagnostic('runtime entries ' + proof.entries);
  // The seed bundle byte for byte; its DNA files for the declaration's DNA pin.
  const clone = fs.mkdtempSync(path.join(scratch, 'real-seed-'));
  spawnSync('/usr/bin/git', ['clone', '--quiet', '--branch', 'main', REAL_SEED, path.join(clone, 's')], { env: SEED_GIT, encoding: 'utf8' });
  const seedCommit = gitIn(path.join(clone, 's'), 'rev-parse', 'HEAD').trim();
  const seedFiles = Object.fromEntries(gitIn(path.join(clone, 's'), 'ls-files').split('\n').filter(Boolean)
    .map(rel => [rel, fs.readFileSync(path.join(clone, 's', rel), 'utf8')]));
  const real = { pin, env: {}, log: path.join(clone, 'no-log'), control: path.join(clone, 'no-control') };
  const worlds = ['real-a', 'real-b'].map(name => {
    const w = world({ scratch: path.join(scratch, name), node: process.execPath, account: os.userInfo().username, declDna: seedFiles,
      seed: { bundle: REAL_SEED, commit: seedCommit } });
    edit(w, d => { d.state.pack.init = { okfy: pin }; });
    w.rt = real;
    return w;
  });
  const uids = worlds.map(w => {
    const capture = path.join(w.scratch, 'spawned.jsonl');
    const r = core(prep(w, { KITCHEN_TEST_CAPTURE: capture }));
    const uid = uidIn(purpose(w));
    assert.match(uid, UUID4);
    assert.equal(r.state.find(x => x.key === 'pack').bundle_uid, uid);
    const m = marker(w);
    assert.deepEqual(m.init.okfy, { bundle_uid: uid, commit: m.init.okfy.commit, runtime_sha256: pin.sha256, okfy_commit: REAL_OKFY_COMMIT });
    assert.equal(m.seed_commit, seedCommit);
    assert.equal(gitIn(w.paths.pack, 'rev-list', '--parents', '-n', '1', 'HEAD').trim(), m.init.okfy.commit + ' ' + seedCommit);
    assert.equal(gitIn(w.paths.pack, 'rev-list', '--count', seedCommit + '..HEAD').trim(), '1');
    assert.equal(gitIn(w.paths.pack, 'diff-tree', '-r', '--name-only', '--no-commit-id', seedCommit, 'HEAD'), 'meta/purpose.md\n');
    assert.equal(gitIn(w.paths.pack, 'status', '--porcelain', '--untracked-files=all'), '');
    // The launcher ran through the verified interpreter path only: exactly one runtime process, <runtime>/bin/python3.12
    // with -I -S -B -c <bootstrap>, the launcher passed as the script argument; neither its shebang nor PATH was used.
    // (The world's own `externals.memory` check runs /usr/bin/python3; it is not of the runtime and not OKFy.)
    const children = ofRuntime(spawned(capture), REAL_PREFIX);
    assert.equal(children.length, 1, JSON.stringify(children.map(event => event.child)));
    const [child] = children;
    assert.equal(child.child, python);
    assert.deepEqual(child.argv.slice(0, 4), ['-I', '-S', '-B', '-c']);
    assert.deepEqual(child.argv.slice(5), [REAL_PREFIX, '12', path.join(REAL_PREFIX, 'lib', 'python3.12', 'site-packages'), 'okfy', launcher, 'migrate', 'seed-uid', child.argv.at(-1)]);
    assert.equal(child.env.PATH, '/usr/bin:/bin');
    const verified = run(w, ['verify']);
    assert.equal(core(verified).ok, true);
    assert.match(check(verified, 'state.pack.origin').detail, new RegExp('bundle_uid ' + uid + ' minted by the state init'));
    t.diagnostic(w.scratch.split('/').at(-1) + ' bundle_uid ' + uid + '; commit ' + m.init.okfy.commit + ' "' + gitIn(w.paths.pack, 'log', '-1', '--format=%s').trim() +
      '"; purpose.md starts ' + JSON.stringify(purpose(w).split('\n').slice(0, 3).join('\n')));
    return uid;
  });
  assert.notEqual(uids[0], uids[1]);
  assert.deepEqual(seededContent(worlds[0].paths.pack), seededContent(worlds[1].paths.pack));
});

test('offline Git bundles: install and update a prebuilt Host without Cook, keep the real pack and minted UID', { skip }, async () => {
  reset(shared);
  const { w, a } = releaseWorld({ scratch: fs.mkdtempSync(path.join(scratch, 'offline-')), packInit: shared.pin });
  w.rt = shared;
  const { first, second } = await offlineReleases(w, a);
  fs.writeFileSync(w.decl, JSON.stringify({ ...a.instance, extends: first.ref }));
  const denied = path.join(w.tools, 'download-attempt');
  const offline = (...argv) => kitchen(w, process.execPath, [...argv, '--decl', w.decl], {
    driver, shell: 'exec /usr/bin/python3 -I "' + path.resolve('test/kitchen/offline.py') + '" "$@"',
    extraEnv: { ...shared.env, KITCHEN_TEST_DENY_TRANSPORT: denied },
  });
  const current = () => fs.readlinkSync(path.join(w.root, 'current'));
  const journal = () => fs.readFileSync(path.join(w.tools, 'fake-systemd', w.unit + '.journal'), 'utf8');
  assert.equal(fs.existsSync(w.inputs), false);
  assert.equal(offline('install', '--bundle', second.file, '--yes').receipt.core.error_code, 'E_TEMPLATE');
  const installed = core(offline('install', '--bundle', first.file, '--yes'));
  const A = current(), uid = uidIn(purpose(w)), before = marker(w), inode = identity(w.paths.pack);
  assert.match(uid, UUID4);
  assert.equal(before.init.okfy.bundle_uid, uid);
  assert.match(journal(), /loaded fixture dependency 1/u);
  const record = () => path.join(w.root, 'kitchen/builds', path.basename(current()) + '.json');
  const provenance = JSON.parse(fs.readFileSync(record()));
  assert.deepEqual(provenance.template, first.ref);
  assert.equal(provenance.runtime.tree_sha256, first.tree);
  assert.equal(provenance.runtime.tree_verified, true);
  assert.equal(provenance.isolated, null);
  assert.equal(provenance.adapter_calls, 0);
  assert.equal(provenance.local_action, 'materialization');
  assert.deepEqual(installed.steps.prepare.core.network.provenance, provenance);
  assert.equal(installed.steps.prepare.core.cook, null);
  assert.equal(fs.existsSync(path.join(w.paths.base, '.kitchen/cook')), false);
  fs.unlinkSync(first.file);
  const binding = read(w).agent.binding;
  fs.writeFileSync(path.join(w.paths.pack, 'notes/user.md'), 'mine', { mode: 0o600 });
  fs.writeFileSync(path.join(w.paths.store, 'live'), 'preserve', { mode: 0o600 });
  const inventory = () => [w.paths.pack, w.paths.store, w.paths.state].map(dir => treeInventory(dir));
  const state = inventory();
  const update = ['update', '--bundle', second.file, '--to', second.ref.commit];
  assert.equal(offline(...update, '--model', 'other').receipt.core.error_code, 'E_DECL');
  const preview = core(offline(...update, '--plan-only'));
  // An import interrupted after the engine's `.prepared` and before its record (the order of an older Kitchen):
  // B prepared through the low-level steps, never activated, then left without its record file.
  const recordOf = build => path.join(w.root, 'kitchen/builds', path.basename(build) + '.json');
  const snapshot = root => {
    const rows = [];
    const walk = relative => {
      const full = path.join(root, relative), info = fs.lstatSync(full, { bigint: true });
      rows.push([relative, info.ino, info.mtimeNs, info.ctimeNs, info.mode,
        info.isFile() ? hash(fs.readFileSync(full)) : null].map(String).join(' '));
      if (info.isDirectory()) for (const leaf of fs.readdirSync(full).sort()) walk(path.join(relative, leaf));
    };
    walk('.');
    return rows;
  };
  const instanceA = fs.readFileSync(w.decl), treeA = snapshot(A);
  fs.writeFileSync(w.decl, JSON.stringify({ ...read(w), extends: second.ref }));
  core(offline('fetch', '--bundle', second.file));
  const stranded = path.join(w.root, 'builds', core(offline('prepare')).request_id);
  assert.equal(stranded, path.join(w.root, 'builds', preview.steps.plan.core.request_id));
  const strandedApp = fs.statSync(path.join(stranded, 'app')).ino;
  fs.unlinkSync(recordOf(stranded));
  assert.equal(fs.existsSync(path.join(stranded, '.prepared')), true);
  const planned = core(offline('plan'));
  assert.equal(planned.would_prepare, true);
  assert.equal(planned.network.record, 'missing');
  assert.equal(planned.network.offline, false);
  fs.writeFileSync(w.decl, instanceA);
  assert.equal(current(), A);
  assert.deepEqual(snapshot(A), treeA);
  const moved = path.join(w.home, 'relocated.bundle');
  fs.renameSync(second.file, moved);
  update[2] = moved;
  const result = core(offline(...update));
  assert.equal(result.activation, 'active');
  // update recovered the interrupted import by itself: discarded, materialized afresh, recorded from that materialization.
  const changes = result.steps.prepare.core.changes;
  assert.ok(changes.includes('interrupted Host import ' + path.basename(stranded) + ' discarded for materialization'), changes.join());
  assert.ok(changes.includes('Host import record ' + path.basename(stranded)), changes.join());
  assert.equal(current(), stranded);
  assert.notEqual(fs.statSync(path.join(stranded, 'app')).ino, strandedApp);
  // The record now precedes the engine's `.prepared`.
  const mtime = file => fs.statSync(file, { bigint: true }).mtimeNs;
  assert.ok(mtime(recordOf(stranded)) <= mtime(path.join(stranded, '.prepared')));
  assert.deepEqual(JSON.parse(fs.readFileSync(recordOf(stranded))), result.steps.prepare.core.network.provenance);
  assert.equal(preview.steps.plan.core.request_id, path.basename(current()));
  assert.notEqual(current(), A);
  assert.equal(read(w).agent.binding, binding);
  assert.equal(read(w).agent.model, 'mock-model');
  assert.deepEqual(read(w).extends, second.ref);
  assert.match(journal(), /loaded fixture dependency 2/u);
  assert.equal(result.steps.prepare.core.network.provenance.runtime.tree_sha256, second.tree);
  assert.equal(result.steps.prepare.core.state.find(x => x.key === 'pack').bundle_uid, uid);
  assert.deepEqual(inventory(), state);
  assert.deepEqual(identity(w.paths.pack), inode);
  assert.deepEqual(marker(w), before);
  assert.equal(uidIn(purpose(w)), uid);
  assert.equal(calls(w).length, 1);
  assert.equal(fs.existsSync(denied), false);
  fs.unlinkSync(moved);
  assert.equal(core(offline('prepare')).changed, false);
  assert.equal(core(offline('verify', '--local')).ok, true);
  assert.deepEqual(core(offline('readback')).network.provenance, result.steps.prepare.core.network.provenance);
  const saved = fs.readFileSync(record());
  fs.writeFileSync(record(), JSON.stringify({ ...JSON.parse(saved), isolated: true }));
  assert.equal(offline('prepare').receipt.core.error_code, 'E_OFFLINE');
  assert.equal(core(offline('verify', '--local'), 3).network.offline, false);
  fs.writeFileSync(record(), saved);
  fs.renameSync(w.inputs, w.inputs + '.aside');
  assert.equal(core(offline('verify', '--local')).ok, true);
  fs.renameSync(w.inputs + '.aside', w.inputs);
  const B = current();
  // The current build is never rewritten: without its record, plan and prepare refuse (E_OFFLINE) and leave every byte.
  const recordB = fs.readFileSync(recordOf(B)), treeB = snapshot(B);
  fs.unlinkSync(recordOf(B));
  assert.equal(offline('prepare').receipt.core.error_code, 'E_OFFLINE');
  assert.equal(core(offline('plan'), 1).error_code, 'E_OFFLINE');
  assert.equal(current(), B);
  assert.deepEqual(snapshot(B), treeB);
  assert.equal(fs.existsSync(recordOf(B)), false);
  fs.writeFileSync(recordOf(B), recordB, { mode: 0o600, flag: 'wx' });
  assert.equal(core(offline('verify', '--local')).ok, true);
  fs.appendFileSync(path.join(current(), 'app', DEPENDENCY), '// drift');
  for (const args of [[], ['--local']])
    assert.equal(core(offline('verify', ...args), 3).checks.find(row => row.name === 'host.prebuilt').ok, false);
  assert.equal(offline('prepare').receipt.core.error_code, 'E_INPUT_DIGEST');
});

// The user path of docs/prebuilt-host.md, with no hand-written instance: `install --from bundle:<channel>` with answers
// and --yes writes the starter, takes `launch: stable` from the release's install.launch, and starts the stable unit;
// `update --bundle … --to <B>` (preview, then apply) moves it to B with the same pack, state, minted UID and model.
test('offline Git bundles through the user path: install --from makes a stable instance that update moves to B', { skip }, async () => {
  reset(shared);
  const { w, a } = releaseWorld({ scratch: fs.mkdtempSync(path.join(scratch, 'offline-user-')), packInit: shared.pin, admission: true });
  w.rt = shared;
  const prompts = { home: { label: 'Home', required: true }, 'tools.systemctl': { label: 'Service manager', required: true },
    'tools.loginctl': { label: 'Linger tool', required: true } };
  const { first, second } = await offlineReleases(w, a, { model: 'changed-default-1', stable: true, install: { launch: 'stable', prompts } });
  // Nothing hand-written: the world's own declaration goes, and install writes the only instance.
  fs.rmSync(w.decl);
  const dir = path.join(w.home, w.name), store = path.join(w.home, 'kitchen-inputs');
  w.decl = path.join(dir, 'agent.yaml');
  const answers = path.join(w.work, 'answers.json');
  fs.writeFileSync(answers, JSON.stringify({ home: w.home, 'tools.systemctl': path.join(w.tools, 'systemctl'),
    'tools.loginctl': path.join(w.tools, 'loginctl'), 'git.name': 'Fixture Agent', 'git.email': 'fixture@example.invalid' }));
  const denied = path.join(w.tools, 'download-attempt');
  const offline = (...argv) => kitchen(w, process.execPath, argv, {
    driver, shell: 'exec /usr/bin/python3 -I "' + path.resolve('test/kitchen/offline.py') + '" "$@"',
    extraEnv: { ...shared.env, KITCHEN_TEST_DENY_TRANSPORT: denied },
  });
  const current = () => fs.readlinkSync(path.join(w.root, 'current'));
  const admitted = () => fs.readFileSync(path.join(w.root, 'admitted'), 'utf8').split('\n')[0];
  const journal = () => fs.readFileSync(path.join(w.tools, 'fake-systemd', w.unit + '.journal'), 'utf8');
  const unitFile = path.join(w.paths.unit_dir, w.unit);
  assert.equal(fs.existsSync(store), false);
  assert.equal(fs.existsSync(dir), false);

  const installed = core(offline('install', '--from', 'bundle:main', '--commit', first.ref.commit, '--bundle', first.file,
    '--dir', dir, '--answers', answers, '--yes'));
  assert.deepEqual(Object.keys(installed.steps), ['fetch', 'plan', 'prepare', 'verify', 'start']);
  const instance = read(w);
  assert.equal(instance.launch, 'stable');
  assert.deepEqual(instance.extends, first.ref);
  assert.equal(instance.agent.model, undefined, 'the starter keeps the release default model');
  assert.equal(installed.steps.prepare.core.launch.stable, true);
  assert.equal(installed.steps.prepare.core.launch.host_admission.ok, true);
  assert.equal(installed.steps.verify.core.checks.find(row => row.name === 'host.admission').ok, true);
  // The stable unit: one file of the root (no link into a build), its launch check admitted the release current names.
  assert.equal(fs.lstatSync(unitFile).isFile(), true);
  assert.match(fs.readFileSync(unitFile, 'utf8'), new RegExp('^ExecCondition=' + path.join(w.root, 'launch') + ' check$', 'mu'));
  assert.equal(fs.existsSync(unitFile + '.d'), false);
  const A = current();
  assert.equal(admitted(), A);
  assert.match(journal(), /loaded fixture dependency 1/u);
  const uid = uidIn(purpose(w)), before = marker(w), inode = identity(w.paths.pack);
  assert.match(uid, UUID4);
  assert.equal(before.init.okfy.bundle_uid, uid);
  const provenance = installed.steps.prepare.core.network.provenance;
  assert.deepEqual(provenance.template, first.ref);
  assert.deepEqual([provenance.local_action, provenance.adapter_calls, provenance.isolated], ['materialization', 0, null]);
  assert.equal(installed.steps.prepare.core.cook, null);

  fs.unlinkSync(first.file);
  fs.writeFileSync(path.join(w.paths.pack, 'notes/user.md'), 'mine', { mode: 0o600 });
  fs.writeFileSync(path.join(w.paths.store, 'live'), 'preserve', { mode: 0o600 });
  const inventory = () => [w.paths.pack, w.paths.store, w.paths.state].map(directory => treeInventory(directory));
  const state = inventory(), declared = fs.readFileSync(w.decl);
  const update = ['update', '--decl', w.decl, '--bundle', second.file, '--to', second.ref.commit];
  const preview = core(offline(...update, '--plan-only'));
  assert.deepEqual(preview.target_extends, second.ref);
  assert.equal(current(), A);
  assert.deepEqual(fs.readFileSync(w.decl), declared);
  const result = core(offline(...update));
  assert.deepEqual(Object.keys(result.steps), ['deployed', 'transition', 'declaration', 'fetch', 'plan', 'prepare', 'verify', 'start']);
  const B = current();
  assert.notEqual(B, A);
  assert.equal(path.basename(B), preview.steps.plan.core.request_id);
  assert.equal(admitted(), B);
  assert.equal(result.steps.prepare.core.launch.host_admission.ok, true);
  assert.equal(result.steps.start.core.compatibility.basis, 'host_admission');
  assert.match(journal(), /loaded fixture dependency 2/u);
  const after = read(w);
  assert.equal(after.launch, 'stable');
  assert.deepEqual(after.extends, second.ref);
  assert.equal(after.agent.model, 'changed-default-1', 'update keeps the deployed model, not B\'s new default');
  assert.equal(after.agent.binding, instance.agent.binding);
  assert.equal(result.steps.prepare.core.network.provenance.runtime.tree_sha256, second.tree);
  assert.equal(result.steps.prepare.core.state.find(x => x.key === 'pack').bundle_uid, uid);
  assert.deepEqual(inventory(), state);
  assert.deepEqual(identity(w.paths.pack), inode);
  assert.deepEqual(marker(w), before);
  assert.equal(uidIn(purpose(w)), uid);
  assert.equal(calls(w).length, 1);
  assert.equal(fs.existsSync(denied), false);
  fs.unlinkSync(second.file);
  assert.equal(core(offline('verify', '--local', '--decl', w.decl)).ok, true);
  assert.deepEqual(core(offline('readback', '--decl', w.decl)).network.provenance, result.steps.prepare.core.network.provenance);
});
