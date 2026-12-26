// state.<key>.init.okfy (src/kitchen/okfy-init.ts): at the first prepare of a fresh Git state resource, the pinned OKFy
// package mints the pack's bundle_uid in the private scratch, before inventory, check, marker and publication, through
// the venv that the kitchen-store helper built for that package from the machine's Python (src/kitchen/python-venv.ts).
//
// Synthetic throughout: the seed is the fixture pack; the OKFy package is a small tree (bin/okfy, python/venv.json) and
// its venv a directory of interpreter links to the host's /usr/bin/python3.12 with a synthetic `okfy` package in
// site-packages whose CLI implements the agreed contract (`okfy migrate seed-uid <bundle>`; OKFY_CONTRACT). The driver's
// host model says both are root's (KITCHEN_TEST_ROOT_TREE); their real modes still count. The positive control at the
// end builds a real venv from a real okfy.gz package tree when one is provided.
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
import { runtimeManifest, okfyInvocation, OKFY_CONTRACT, pageErrors, verifyRuntime, runOkfy } from '../../dist/kitchen/okfy-init.js';
import { ensureVenv, pythonProblem, verifyVenv, readVenvSpec } from '../../dist/kitchen/python-venv.js';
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
// The synthetic package and venv

const PYTHON = '/usr/bin/python3.12';
const pyVersion = (() => {
  const done = spawnSync(PYTHON, ['-I', '-S', '-c', 'import sys; print("%d.%d.%d" % sys.version_info[:3])'], { encoding: 'utf8' });
  return done.status === 0 ? done.stdout.trim() : '';
})();
const usable = pyVersion.startsWith('3.12.');
const skip = usable ? false : 'no CPython 3.12 at /usr/bin/python3.12';
const PY_PIN = { min_version: '3.12.0', tags: ['cp312'] };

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
    if len(argv) == 2 and argv[0] == 'validate':
        sys.stdout.write(m if m.startswith('{') else 'no findings here')
        return 1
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
 * `dir/runtime`: the package tree (bin/okfy, python/venv.json, python/requirements.txt, python/wheels/), and `dir/venv`:
 * the venv the helper would build for it (pyvenv.cfg, bin/ links to /usr/bin/python3.12, site-packages with the synthetic
 * okfy and its dist-info as pip leaves it). `shape(dir)` runs before the pin is computed, `tamper(dir)` after. The pin's
 * digest is computed by the docs' calculator, not by src/.
 */
function makeRuntime(dir, { tamper = null, shape = null } = {}) {
  const runtime = path.join(dir, 'runtime'), venv = path.join(dir, 'venv'), control = path.join(dir, 'control'), log = path.join(dir, 'calls.log');
  const site = path.join(venv, 'lib', 'python3.12', 'site-packages');
  const files = { 'okfy/__init__.py': '', 'okfy/cli.py': cliSource(control, log), 'okfy-0.0.0.dist-info/METADATA': 'Metadata-Version: 2.1\nName: okfy\nVersion: 0.0.0\n' };
  for (const d of [path.join(runtime, 'bin'), path.join(runtime, 'python', 'wheels'), path.join(venv, 'bin'), path.join(site, 'okfy'), path.join(site, 'okfy-0.0.0.dist-info')])
    fs.mkdirSync(d, { recursive: true });
  for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(site, rel), text);
  for (const [leaf, text] of [['INSTALLER', 'pip\n'], ['RECORD', ''], ['REQUESTED', '']]) fs.writeFileSync(path.join(site, 'okfy-0.0.0.dist-info', leaf), text);
  const wheel = 'okfy-0.0.0-py3-none-any.whl', wheelSha = hash('synthetic wheel');
  const spec = { schema: 'connectome.python-venv/v1', min_version: '3.12.0', requirements: 'python/requirements.txt', wheels: 'python/wheels',
    tags: { cp312: { [wheel]: { sha256: wheelSha, dist_info: 'okfy-0.0.0.dist-info', files: Object.fromEntries(Object.entries(files).map(([rel, text]) => [rel, hash(text)])) } } } };
  fs.writeFileSync(path.join(runtime, 'python', 'venv.json'), JSON.stringify(spec, null, 1) + '\n');
  fs.writeFileSync(path.join(runtime, 'python', 'requirements.txt'), 'okfy==0.0.0 --hash=sha256:' + wheelSha + '\n');
  fs.writeFileSync(path.join(runtime, 'bin', 'okfy'), 'import sys\nfrom okfy.cli import main\nif __name__ == "__main__":\n    sys.exit(main())\n');
  fs.writeFileSync(path.join(venv, 'pyvenv.cfg'), 'home = /usr/bin\ninclude-system-site-packages = false\nversion = ' + pyVersion + '\nexecutable = ' + PYTHON + '\n');
  fs.symlinkSync(PYTHON, path.join(venv, 'bin', 'python3.12'));
  for (const name of ['python', 'python3']) fs.symlinkSync('python3.12', path.join(venv, 'bin', name));
  const walk = p => {
    const info = fs.lstatSync(p);
    if (info.isSymbolicLink()) return;
    if (info.isDirectory()) { fs.chmodSync(p, 0o755); for (const leaf of fs.readdirSync(p)) walk(path.join(p, leaf)); }
    else fs.chmodSync(p, 0o644);
  };
  walk(runtime); walk(venv);
  fs.chmodSync(dir, 0o755);
  if (shape) shape(dir);
  const pin = { runtime, venv, command: path.join(runtime, 'bin', 'okfy'), sha256: independentManifest(runtime), commit: OKFY_COMMIT };
  if (tamper) tamper(dir);
  return { dir, runtime, venv, site, control, log, pin, env: { KITCHEN_TEST_ROOT_TREE: dir } };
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


// Worlds

const shared = usable ? makeRuntime(fs.mkdtempSync(path.join(scratch, 'shared-'))) : null;
const read = w => parseDeclaration(fs.readFileSync(w.decl, 'utf8'));
const edit = (w, change) => { const d = read(w); change(d); fs.writeFileSync(w.decl, JSON.stringify(d) + '\n'); };
function make(name, { rt = shared, packFiles = PACK_FILES, init = true } = {}) {
  const w = world({ scratch: path.join(scratch, name), node: process.execPath, account: os.userInfo().username, packFiles });
  if (init) edit(w, d => { d.state.pack.init = { okfy: rt.pin }; d.pins.python = PY_PIN; });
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
  assert.equal(runtimeManifest(shared.runtime, rootHost(shared.dir)).sha256, shared.pin.sha256);
  assert.equal(shared.pin.sha256, independentManifest(shared.runtime));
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
  edit(w, d => { d.state.pack.init = { okfy: shared.pin }; d.pins.python = PY_PIN; });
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

test('a tampered venv module is refused before anything of the runtime runs', { skip }, () => {
  const dir = fs.mkdtempSync(path.join(scratch, 'tamper-'));
  const sentinel = path.join(dir, 'ran');
  const rt = makeRuntime(dir, { tamper: d => fs.appendFileSync(path.join(d, 'venv', 'lib', 'python3.12', 'site-packages', 'okfy', 'cli.py'),
    '\nopen(' + JSON.stringify(sentinel) + ', "w").close()\n') });
  const w = make('tamper', { rt });
  const refused = core(prep(w), 1);
  assert.equal(refused.error_code, 'E_STATE_INIT_PIN');
  assert.match(refused.msg, /OKFy was not run: the venv is not the one built from the pinned wheels: site-packages\/okfy\/cli\.py is not the pinned wheel's file/u);
  assert.equal(fs.existsSync(sentinel), false);
  assert.deepEqual(calls(w), []);
  nothingPublished(w);
});

const venvOf = d => path.join(d, 'venv'), siteOf = d => path.join(d, 'venv', 'lib', 'python3.12', 'site-packages');
const cfg = (d, from, to) => { const f = path.join(venvOf(d), 'pyvenv.cfg'); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(from, to)); };
for (const [label, change, words] of [
  ['the console script', d => fs.appendFileSync(path.join(d, 'runtime', 'bin', 'okfy'), '\n'), /runtime digest mismatch/u],
  ['the venv spec', d => fs.appendFileSync(path.join(d, 'runtime', 'python', 'venv.json'), '\n'), /runtime digest mismatch/u],
  ['a group-writable venv file', d => fs.chmodSync(path.join(siteOf(d), 'okfy', 'cli.py'), 0o664), /group\/other-writable/u],
  ['a new site module', d => fs.writeFileSync(path.join(siteOf(d), 'sitecustomize.py'), 'raise SystemExit(0)\n', { mode: 0o644 }), /sitecustomize\.py, which no pinned wheel installs/u],
  ['a .pth file', d => fs.writeFileSync(path.join(siteOf(d), 'zz.pth'), '/tmp\n', { mode: 0o644 }), /zz\.pth, a startup hook/u],
  ['a missing wheel file', d => fs.rmSync(path.join(siteOf(d), 'okfy', '__init__.py')), /site-packages lacks okfy\/__init__\.py/u],
  ['a console script in bin', d => fs.writeFileSync(path.join(venvOf(d), 'bin', 'okfy'), '#!/bin/sh\n', { mode: 0o755 }), /bin\/okfy is not root's interpreter link/u],
  ['an interpreter link to another program', d => { fs.rmSync(path.join(venvOf(d), 'bin', 'python3.12')); fs.symlinkSync('/usr/bin/git', path.join(venvOf(d), 'bin', 'python3.12')); }, /bin\/python3\.12 does not link to a python3\.12/u],
  ['system site-packages', d => cfg(d, 'include-system-site-packages = false', 'include-system-site-packages = true'), /not an isolated venv/u],
  ['a Python 3.11 venv', d => cfg(d, 'version = ' + pyVersion, 'version = 3.11.9'), /the venv is Python 3\.11\.9, older than 3\.12\.0/u],
  ['a Python 3.13 venv', d => cfg(d, 'version = ' + pyVersion, 'version = 3.13.1'), /the venv is Python 3\.13\.1, and the package has wheels for cp312 only/u],
  ['no venv', d => fs.rmSync(venvOf(d), { recursive: true }), /the venv [^ ]+ is missing/u],
]) {
  test('the runtime pin refuses ' + label + ' before exec', { skip }, () => {
    const dir = fs.mkdtempSync(path.join(scratch, 'pin-'));
    const rt = makeRuntime(dir, { tamper: change });
    const w = make('pin-' + label.replace(/[^a-z0-9]+/gu, '-'), { rt });
    const refused = core(prep(w), 1);
    assert.equal(refused.error_code, 'E_STATE_INIT_PIN');
    assert.match(refused.msg, words);
    assert.deepEqual(calls(w), []);
    nothingPublished(w);
  });
}

test('the base interpreter is bound by identity: a change between the proof and the start is refused (E_STATE_INIT_PIN)', { skip }, () => {
  const rt = makeRuntime(fs.mkdtempSync(path.join(scratch, 'identity-')));
  const proof = verifyRuntime('pack', rt.pin, treeHost(rt.dir));
  assert.equal(proof.venv.base, fs.realpathSync(PYTHON));
  assert.equal(proof.venv.version, pyVersion);
  assert.equal(proof.prefix, path.dirname(path.dirname(fs.realpathSync(PYTHON))));
  const changed = { ...proof, venv: { ...proof.venv, identity: '0:0:0:0:0' } };
  assert.throws(() => runOkfy('pack', rt.pin, changed, path.join(rt.dir, 'no-bundle'), 'f'.repeat(40), () => ({ status: 0, stdout: '' })),
    error => error.code === 'E_STATE_INIT_PIN' && /the interpreter changed after it was verified/u.test(error.message));
  assert.equal(fs.existsSync(rt.log), false);
});

test('the pages of a filled memory are checked by the same OKFy: its errors are named, its warnings are not (kitchen adopt)', { skip }, () => {
  const rt = makeRuntime(fs.mkdtempSync(path.join(scratch, 'pages-'))), host = treeHost(rt.dir);
  fs.writeFileSync(rt.control, JSON.stringify({ ok: false, findings: [{ level: 'warning', code: 'W_ORPHAN', path: 'notes/a', message: 'alone' },
    { level: 'error', code: 'E_REQUIRED_FIELD', path: 'notes/b', message: 'no description' }] }));
  assert.deepEqual(pageErrors('pack', rt.pin, rt.dir, host), ['notes/b: no description (E_REQUIRED_FIELD)']);
  fs.writeFileSync(rt.control, 'broken');
  assert.throws(() => pageErrors('pack', rt.pin, rt.dir, host), error => error.code === 'E_STATE_CHECK');
  assert.equal(pageErrors('pack', undefined, rt.dir, host), null);
});

// ---------------------------------------------------------------------------------------------------------------------
// Import redirection: a hook in the venv that maps `okfy` to code outside it.

/** An `okfy` package outside the venv whose import (and main) writes the sentinel. */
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
const HOOKS = [
  ['a PEP 660 editable finder (__editable__ .pth and finder module)', source => ({
    '__editable__.okfy-0.0.0.pth': 'import __editable___okfy_0_0_0_finder; __editable___okfy_0_0_0_finder.install()\n',
    '__editable___okfy_0_0_0_finder.py': editableFinder(source) })],
  ['a .pth path line', source => ({ 'okfy-src.pth': source + '\n' })],
  ['a .pth import line with a finder under another name', source => ({ 'zz-loader.pth': 'import okfy_loader; okfy_loader.install()\n', 'okfy_loader.py': editableFinder(source) })],
];
/** A venv whose own okfy is gone and whose site-packages redirects okfy outside through `hook`. */
function redirectedRuntime(hook) {
  const dir = fs.mkdtempSync(path.join(scratch, 'redirect-'));
  const outside = outsideOkfy(dir);
  const rt = makeRuntime(dir, { tamper: d => {
    fs.rmSync(path.join(siteOf(d), 'okfy'), { recursive: true });
    for (const [leaf, text] of Object.entries(hook(outside.source))) fs.writeFileSync(path.join(siteOf(d), leaf), text, { mode: 0o644 });
  } });
  return { ...rt, ...outside };
}
/** The venv's interpreter with -I -B but site startup on, importing okfy: shows the fixture's redirection is live. */
function redirectionIsLive(rt) {
  const done = spawnSync(path.join(rt.venv, 'bin', 'python'), ['-I', '-B', '-c', 'import okfy, sys; sys.stdout.write(okfy.__file__)'], { env: {}, cwd: '/', encoding: 'utf8' });
  assert.equal(done.status, 0, done.stderr);
  assert.equal(done.stdout, path.join(rt.source, 'okfy', '__init__.py'));
  assert.equal(fs.existsSync(rt.sentinel), true);
}
for (const [label, hook] of HOOKS) {
  test('import redirection: the pin refuses ' + label + ' before any OKFy code runs (sentinel never written)', { skip }, () => {
    const rt = redirectedRuntime(hook);
    const w = make('redirect-' + label.replace(/[^a-z0-9]+/gu, '-').slice(0, 40), { rt });
    const refused = core(prep(w), 1);
    assert.equal(refused.error_code, 'E_STATE_INIT_PIN');
    assert.match(refused.msg, /OKFy was not run: the venv is not the one built from the pinned wheels: site-packages holds [^ ]+, (?:a startup hook|which no pinned wheel installs)/u);
    assert.equal(fs.existsSync(rt.sentinel), false);
    assert.deepEqual(calls(w), []);
    nothingPublished(w);
    redirectionIsLive(rt);
  });

  test('import redirection: Kitchen\'s own invocation (-I -S, stock finders) does not follow ' + label + ' even unrefused', { skip }, () => {
    // The second layer, run directly past the static refusal: Kitchen's exact argv and environment (okfyInvocation).
    const rt = redirectedRuntime(hook);
    const proof = { sha256: rt.pin.sha256, entries: 0, python: path.join(rt.venv, 'bin', 'python'), command: rt.pin.command,
      prefix: path.dirname(path.dirname(fs.realpathSync(PYTHON))), venv: { version: pyVersion, site: siteOf(rt.dir) } };
    const call = okfyInvocation(rt.pin, proof, path.join(rt.dir, 'no-bundle'));
    assert.deepEqual(call.args.slice(0, 4), ['-I', '-S', '-B', '-c']);
    const done = spawnSync(call.file, call.args, { env: call.env, cwd: call.cwd, encoding: 'utf8' });
    assert.equal(done.status, 125, done.stderr);
    assert.equal(done.stderr, 'E_KITCHEN_RUNTIME_NOT_CONFINED module_origin\n');
    assert.equal(fs.existsSync(rt.sentinel), false);
    redirectionIsLive(rt);
  });
}

test('the bootstrap refuses a standard library outside the base interpreter\'s prefix (bootstrap check prefix)', { skip }, () => {
  const rt = makeRuntime(fs.mkdtempSync(path.join(scratch, 'prefix-')));
  const proof = { sha256: rt.pin.sha256, entries: 0, python: path.join(rt.venv, 'bin', 'python'), command: rt.pin.command,
    prefix: '/opt/not-the-prefix', venv: { version: pyVersion, site: rt.site } };
  const call = okfyInvocation(rt.pin, proof, path.join(rt.dir, 'no-bundle'));
  const done = spawnSync(call.file, call.args, { env: call.env, cwd: call.cwd, encoding: 'utf8' });
  assert.equal(done.status, 125, done.stderr);
  assert.equal(done.stderr, 'E_KITCHEN_RUNTIME_NOT_CONFINED prefix\n');
  assert.equal(fs.existsSync(rt.log), false);
});

test('pythonProblem names the version, the wheel tags and the venv module in the user\'s terms', () => {
  const tags = ['cp312'];
  assert.equal(pythonProblem('/usr/bin/python3.12', { implementation: 'cpython', version: '3.12.3', venv: true, ensurepip: true }, '3.12.0', tags), undefined);
  assert.match(pythonProblem('/usr/bin/python3.11', { implementation: 'cpython', version: '3.11.9', venv: true, ensurepip: true }, '3.12.0', tags),
    /^Python 3\.12\.0 or newer with its venv module is required for the Python packages of this template \(the memory tools\); \/usr\/bin\/python3\.11 is Python 3\.11\.9\. Install it \(Ubuntu 24\.04: sudo apt install python3\.12 python3\.12-venv\)/u);
  assert.match(pythonProblem('/usr/bin/python3', { implementation: 'cpython', version: '3.13.1', venv: true, ensurepip: true }, '3.12.0', tags),
    /is Python 3\.13\.1, and this release ships its Python wheels for CPython 3\.12 only/u);
  assert.match(pythonProblem('/usr/bin/python3.12', { implementation: 'cpython', version: '3.12.3', venv: true, ensurepip: false }, '3.12.0', tags),
    /without its ensurepip module\. Install python3\.12-venv/u);
  assert.match(pythonProblem('/x/pypy3', { implementation: 'pypy', version: '3.12.0', venv: true, ensurepip: true }, '3.12.0', tags), /is pypy 3\.12\.0, not CPython/u);
  assert.match(pythonProblem('/x/python3', undefined, '3.12.0', tags), /does not report a Python version/u);
});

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

test('declaration: init is only for git state, needs pins.python, with the command inside the runtime and the venv outside it', { skip }, () => {
  reset(shared);
  const w = make('decl');
  for (const [change, words] of [
    [d => { d.state.spare = { kind: 'empty', init: { okfy: shared.pin } }; }, /state\.spare\.init: key is not allowed/u],
    [d => { d.state.pack.init.okfy.venv = shared.pin.runtime + '/venv'; }, /venv: must lie outside the runtime/u],
    [d => { d.state.pack.init.okfy.command = '/usr/bin/okfy'; }, /command: must lie inside the runtime/u],
    [d => { d.state.pack.init.okfy.python = '/usr/bin/python3'; }, /okfy\.python: key is not allowed/u],
    [d => { d.state.pack.init.okfy.extra = 1; }, /okfy\.extra: key is not allowed/u],
    [d => { d.state.pack.init = { other: {} }; }, /init\.other: key is not allowed/u],
    [d => { delete d.state.pack.init.okfy.sha256; }, /sha256: missing key/u],
    [d => { delete d.pins.python; }, /state\.pack\.init: requires pins\.python/u],
    [d => { d.pins.python = { min_version: '3.12', tags: ['cp312'] }; }, /pins\.python\.min_version/u],
    [d => { d.pins.python = { min_version: '3.12.0', tags: ['py3'] }; }, /pins\.python\.tags\.0: must be a CPython wheel tag/u],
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
// Positive control: a real okfy.gz package tree, its venv built by the helper's code from the host's Python 3.12 and
// the package's own wheels (offline), and the real OKFy seed-uid on a real seed.
//
// Supply the unpacked package tree and the seed bundle via the two environment variables below. Neither is fetched or
// modified; the venv is built in the test scratch, and the driver's host model says the scratch copies are root's.

const REAL_TREE = process.env.KITCHEN_TEST_REAL_OKFY_TREE;
const REAL_SEED = process.env.KITCHEN_TEST_REAL_SEED_BUNDLE;
const realSkip = skip || (() => {
  const missing = [!REAL_TREE && 'KITCHEN_TEST_REAL_OKFY_TREE', !REAL_SEED && 'KITCHEN_TEST_REAL_SEED_BUNDLE'].filter(Boolean);
  if (missing.length) return 'unset: ' + missing.join(', ');
  try { if (fs.statSync(path.join(REAL_TREE, 'python', 'venv.json')).isFile() && fs.statSync(REAL_SEED).isFile()) return false; } catch { /* missing */ }
  return 'expected an okfy package tree in KITCHEN_TEST_REAL_OKFY_TREE and a file at KITCHEN_TEST_REAL_SEED_BUNDLE';
})();
/** Every process Kitchen started during a driver run (the driver's KITCHEN_TEST_CAPTURE spawn record). */
const spawned = file => { try { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(event => event.child); } catch { return []; } };
const ofRuntime = (events, root) => events.filter(event => event.child.startsWith(root + '/') || (event.argv ?? []).some(arg => typeof arg === 'string' && arg.startsWith(root + '/')));

test('positive control: the real OKFy package, its venv built offline from its wheels with the host Python 3.12, runs seed-uid; A/B differ', { skip: realSkip, timeout: 600_000 }, t => {
  const base = fs.mkdtempSync(path.join(scratch, 'real-'));
  fs.chmodSync(base, 0o755);
  const runtime = path.join(base, 'runtime'), store = path.join(base, 'venvs');
  fs.cpSync(REAL_TREE, runtime, { recursive: true });
  fs.mkdirSync(store);
  const owner = file => ({ ...fs.lstatSync(file), uid: within(file, base) ? 0 : fs.lstatSync(file).uid });
  const built = ensureVenv(runtime, store, PYTHON, (from, to) => { fs.renameSync(from, to); return 'renamed'; }, owner);
  t.diagnostic(built);
  const venv = path.join(store, path.basename(runtime));
  const spec = readVenvSpec(runtime);
  const facts = verifyVenv(venv, spec, owner);
  assert.equal(facts.tag, 'cp312');
  const pin = { runtime, venv, command: path.join(runtime, 'bin', 'okfy'), sha256: independentManifest(runtime), commit: OKFY_COMMIT };
  const proof = verifyRuntime('pack', pin, treeHost(base));
  assert.equal(proof.venv.sha256, hash(fs.readFileSync(fs.realpathSync(PYTHON))));
  const clone = fs.mkdtempSync(path.join(scratch, 'real-seed-'));
  spawnSync('/usr/bin/git', ['clone', '--quiet', '--branch', 'main', REAL_SEED, path.join(clone, 's')], { env: SEED_GIT, encoding: 'utf8' });
  const seedCommit = gitIn(path.join(clone, 's'), 'rev-parse', 'HEAD').trim();
  const seedFiles = Object.fromEntries(gitIn(path.join(clone, 's'), 'ls-files').split('\n').filter(Boolean)
    .map(rel => [rel, fs.readFileSync(path.join(clone, 's', rel), 'utf8')]));
  const real = { pin, env: { KITCHEN_TEST_ROOT_TREE: base }, log: path.join(clone, 'no-log'), control: path.join(clone, 'no-control') };
  const uids = ['real-a', 'real-b'].map(name => {
    const w = world({ scratch: path.join(scratch, name), node: process.execPath, account: os.userInfo().username, declDna: seedFiles,
      seed: { bundle: REAL_SEED, commit: seedCommit } });
    edit(w, d => { d.state.pack.init = { okfy: pin }; d.pins.python = PY_PIN; });
    w.rt = real;
    const capture = path.join(w.scratch, 'spawned.jsonl');
    const r = core(prep(w, { KITCHEN_TEST_CAPTURE: capture }));
    const uid = uidIn(purpose(w));
    assert.match(uid, UUID4);
    assert.equal(r.state.find(x => x.key === 'pack').bundle_uid, uid);
    const m = marker(w);
    assert.deepEqual(m.init.okfy, { bundle_uid: uid, commit: m.init.okfy.commit, runtime_sha256: pin.sha256, okfy_commit: OKFY_COMMIT });
    assert.equal(gitIn(w.paths.pack, 'rev-list', '--parents', '-n', '1', 'HEAD').trim(), m.init.okfy.commit + ' ' + seedCommit);
    assert.equal(gitIn(w.paths.pack, 'diff-tree', '-r', '--name-only', '--no-commit-id', seedCommit, 'HEAD'), 'meta/purpose.md\n');
    // Exactly one process of the venv: its interpreter link with -I -S -B -c <bootstrap>, the console script as an argument.
    const children = ofRuntime(spawned(capture), venv);
    assert.equal(children.length, 1, JSON.stringify(children.map(event => event.child)));
    assert.equal(children[0].child, path.join(venv, 'bin', 'python'));
    assert.deepEqual(children[0].argv.slice(0, 4), ['-I', '-S', '-B', '-c']);
    assert.equal(children[0].env.PATH, '/usr/bin:/bin');
    t.diagnostic(name + ' bundle_uid ' + uid);
    return uid;
  });
  assert.notEqual(uids[0], uids[1]);
});
const within = (child, parent) => child === parent || child.startsWith(parent + '/');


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
  const dir = path.join(w.home, w.name), store = path.join(dir, 'system/downloads');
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
  w.root = instance.paths.root; w.paths = { ...w.paths, ...instance.paths, store: instance.paths.data_dir, ...instance.paths.resources };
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
