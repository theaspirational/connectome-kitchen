import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, sha256File } from '../kitchen/world.mjs';

fs.mkdirSync(path.join(ROOT, '.cache'), { recursive: true });
const scratch = fs.mkdtempSync(path.join(ROOT, '.cache', 'bootstrap-test-'));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

// The bootstrap runs Kitchen on the machine's own Node: the first `node` on PATH, or KITCHEN_NODE.
function fakeNode(dir, version, { bun = false } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const node = path.join(dir, 'node');
  // A stand-in that reports `version` to the bootstrap's probe and runs the real interpreter otherwise.
  fs.writeFileSync(node, '#!/bin/sh\nif [ "$1" = -e ] && [ "$#" = 2 ]; then ' + (bun ? 'exit 1' : 'echo ' + version + '; exit 0') +
    '; fi\nexec ' + process.execPath + ' "$@"\n', { mode: 0o755 });
  return node;
}

function fixture(label) {
  const root = path.join(scratch, label), home = path.join(root, 'home'), base = path.join(home, 'installation');
  const release = path.join(root, 'release'), bin = path.join(root, 'system', 'bin');
  for (const dir of [home, release]) fs.mkdirSync(dir, { recursive: true });
  const node = fakeNode(bin, process.versions.node);
  const bundle = path.join(release, 'kitchen-0.1.0.mjs');
  fs.copyFileSync(path.join(ROOT, 'dist/kitchen-0.1.0.mjs'), bundle);
  const script = path.join(release, 'kitchen-bootstrap.sh'), bundleSha = sha256File(bundle);
  const text = fs.readFileSync(path.join(ROOT, 'kitchen-bootstrap.sh'), 'utf8');
  fs.writeFileSync(script, text.replace('bundle_sha=UNSET', 'bundle_sha=' + bundleSha));
  const env = { HOME: home, PATH: 'relative/bin:' + bin + ':/usr/bin:/bin' };
  const invoke = (cmd = [script, base], extra = {}) => spawnSync('/bin/sh', cmd, { env: { ...env, ...extra }, encoding: 'utf8' });
  const store = path.join(base, '.kitchen');
  return { env, base, root, script, invoke, node, bundle, store, bin,
    bundleTarget: path.join(store, 'kitchen', bundleSha),
    launcher: path.join(home, '.local/bin/kitchen'), record: path.join(store, 'launcher.json') };
}

const refused = (result, msg) => {
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, msg);
};

test('offline bootstrap refuses root before looking for release files or writing anything', () => {
  const w = fixture('root');
  // The gate account cannot create a UID namespace. Exercise the real script with a UID lookup double.
  if (process.geteuid() === 0) refused(w.invoke(), /root/u);
  else refused(w.invoke(['-c', 'id() { echo 0; }; . "$0"', w.script, w.base]), /root/u);
  assert.equal(fs.existsSync(w.base), false);
});

test('offline bootstrap refuses an unsealed copy and a release digest mismatch', () => {
  const w = fixture('unsealed');
  refused(w.invoke([path.join(ROOT, 'kitchen-bootstrap.sh'), w.base]), /not been sealed/u);
  assert.equal(fs.existsSync(w.base), false);
  const v = fixture('wrong-bundle');
  fs.appendFileSync(v.bundle, '# different bytes\n');
  refused(v.invoke(), /release digest mismatch/u);
  for (const target of [v.launcher, v.record, v.bundleTarget]) assert.ok(!fs.existsSync(target));
});

test('offline bootstrap refuses a missing, old or non-Node system Node before writing anything, naming the remedy', () => {
  const remedy = /Node 24\.14\.0 or newer is required to run Kitchen; install it from https:\/\/nodejs\.org\/en\/download/u;
  const none = fixture('no-node');
  fs.rmSync(none.node);
  refused(none.invoke(), /no node on PATH/u);
  refused(none.invoke(undefined, {}), remedy);
  assert.equal(fs.existsSync(none.base), false);
  for (const [label, version, bun] of [['old-major', '22.23.5'], ['old-minor', '24.13.9'], ['bun-node', '24.14.0', true]]) {
    const w = fixture(label);
    fakeNode(w.bin, version, { bun });
    const result = w.invoke();
    refused(result, remedy);
    assert.match(result.stderr, bun ? /is not Node\.js/u : new RegExp('is Node ' + version.replaceAll('.', '\\.')));
    assert.equal(fs.existsSync(w.base), false);
  }
  const relative = fixture('relative-node');
  refused(relative.invoke(undefined, { KITCHEN_NODE: 'bin/node' }), /KITCHEN_NODE must be an absolute path/u);
  assert.equal(fs.existsSync(relative.base), false);
});

test('without a terminal, a missing or old Node is refused with the install-node.sh commands beside the bootstrap', () => {
  const w = fixture('node-commands');
  fs.copyFileSync(path.join(ROOT, 'scripts/install-node.sh'), path.join(path.dirname(w.script), 'install-node.sh'));
  fakeNode(w.bin, '22.23.5');
  const result = w.invoke();
  refused(result, /is Node 22\.23\.5\. Node 24\.14\.0 or newer is required to run Kitchen/u);
  const ubuntu = /^ID=(ubuntu|debian)$/mu.test(fs.readFileSync('/etc/os-release', 'utf8')) && process.arch === 'x64';
  if (ubuntu) {
    assert.match(result.stderr, /install-node: To install Node\.js 24\.14\.0 \(the official archive from nodejs\.org, checked against its SHASUMS256\.txt\) into \/usr\/local, run/u);
    for (const line of ['curl -fsSLO https://nodejs.org/dist/v24.14.0/node-v24.14.0-linux-x64.tar.gz', 'curl -fsSLO https://nodejs.org/dist/v24.14.0/SHASUMS256.txt',
      "grep '  node-v24.14.0-linux-x64.tar.gz$' SHASUMS256.txt | sha256sum -c -",
      'sudo tar -xzf node-v24.14.0-linux-x64.tar.gz -C /usr/local --strip-components=1 --no-same-owner --no-overwrite-dir node-v24.14.0-linux-x64/bin'])
      assert.ok(result.stderr.includes('  ' + line), line + '\n' + result.stderr);
  }
  assert.equal(fs.existsSync(w.base), false);
  // install-node.sh itself: a version argument only, and no terminal means the commands, not an install.
  const script = path.join(ROOT, 'scripts/install-node.sh');
  const run = args => spawnSync('/bin/sh', [script, ...args], { encoding: 'utf8', input: '' });
  for (const args of [[], ['24'], ['24.14.0;id'], ['--print'], ['24.14.0', 'x']]) assert.equal(run(args).status, 2, args.join(' '));
  if (ubuntu) {
    const piped = run(['24.14.0']);
    assert.equal(piped.status, 1);
    assert.match(piped.stderr, /no terminal to confirm at|needs curl or wget/u);
    assert.doesNotMatch(piped.stderr, /checksum OK|installed Node/u);
  }
});

test('offline bootstrap takes a newer system Node, and KITCHEN_NODE over PATH', () => {
  const w = fixture('newer-node');
  const newer = fakeNode(path.join(w.root, 'newer'), '26.1.0');
  const result = w.invoke(undefined, { KITCHEN_NODE: newer });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'node: ' + newer + ' (Node 26.1.0)\n');
  assert.match(fs.readFileSync(w.launcher, 'utf8'), new RegExp('^#!/bin/sh\nexec ' + newer + ' '));
});

test('offline bootstrap refuses a foreign launcher, preserving it and publishing no objects', () => {
  const w = fixture('foreign');
  fs.mkdirSync(path.dirname(w.launcher), { recursive: true });
  fs.writeFileSync(w.launcher, 'not kitchen\n');
  refused(w.invoke(), /not ours/u);
  assert.equal(fs.readFileSync(w.launcher, 'utf8'), 'not kitchen\n');
  for (const target of [w.record, w.bundleTarget]) assert.ok(!fs.existsSync(target));
});

test('offline bootstrap refuses a preexisting content-addressed directory containing other bytes', () => {
  for (const kind of ['bundle']) {
    const w = fixture('content-' + kind);
    const file = path.join(w.bundleTarget, 'kitchen.mjs');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'foreign bytes\n', { mode: 0o444 });
    refused(w.invoke(), /different bytes/u);
    assert.equal(fs.readFileSync(file, 'utf8'), 'foreign bytes\n');
    assert.ok(!fs.existsSync(w.launcher));
  }
});

test('offline bootstrap installs and reuses only matching bytes and records the launcher digest', () => {
  const w = fixture('installed');
  const first = w.invoke();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.stdout, 'node: ' + w.node + ' (Node ' + process.versions.node + ')\n');
  const bundle = path.join(w.bundleTarget, 'kitchen.mjs'), mode = file => fs.statSync(file).mode & 0o777;
  assert.equal(mode(bundle), 0o444);
  assert.deepEqual(JSON.parse(fs.readFileSync(w.record)), { path: w.launcher, sha256: sha256File(w.launcher) });
  // The launcher gives Kitchen the heap its archive reader requires, whatever the host's memory makes Node's default.
  assert.equal(fs.readFileSync(w.launcher, 'utf8'),
    '#!/bin/sh\nexec ' + w.node + ' --max-old-space-size=2048 ' + bundle + ' "$@"\n');
  const old = fs.statSync(bundle).ino;
  const used = spawnSync(w.launcher, ['version'], { env: w.env, encoding: 'utf8' });
  assert.equal(used.status, 0, used.stderr);
  assert.equal(JSON.parse(used.stdout).core.version, '0.1.0');
  const replay = w.invoke();
  assert.equal(replay.status, 0, replay.stderr);
  assert.equal(fs.statSync(bundle).ino, old);
  fs.appendFileSync(w.launcher, '# not the recorded bytes\n');
  const changed = sha256File(w.launcher);
  refused(w.invoke(), /not ours/u);
  assert.equal(sha256File(w.launcher), changed);
});

test('offline bootstrap recreates a deleted launcher only with a matching record, without rewriting the record', () => {
  const w = fixture('missing-launcher');
  const first = w.invoke();
  assert.equal(first.status, 0, first.stderr);
  const bytes = fs.readFileSync(w.launcher), record = fs.readFileSync(w.record), digest = sha256File(w.launcher);
  fs.unlinkSync(w.launcher);
  fs.writeFileSync(w.record, record.toString().replace(digest, 'f'.repeat(64)));
  const mismatched = fs.readFileSync(w.record);
  refused(w.invoke(), /not ours/u);
  assert.equal(fs.existsSync(w.launcher), false);
  assert.deepEqual(fs.readFileSync(w.record), mismatched);
  fs.writeFileSync(w.record, record);
  const ino = fs.statSync(w.record).ino;
  const replay = w.invoke();
  assert.equal(replay.status, 0, replay.stderr);
  assert.deepEqual(fs.readFileSync(w.launcher), bytes);
  assert.deepEqual(fs.readFileSync(w.record), record);
  assert.equal(fs.statSync(w.record).ino, ino);
});

test('offline bootstrap does not claim a published launcher whose ownership record was not published', () => {
  const w = fixture('missing-record');
  const first = w.invoke();
  assert.equal(first.status, 0, first.stderr);
  const bytes = fs.readFileSync(w.launcher);
  fs.unlinkSync(w.record);
  refused(w.invoke(), /not ours/u);
  assert.deepEqual(fs.readFileSync(w.launcher), bytes);
  assert.equal(fs.existsSync(w.record), false);
});
