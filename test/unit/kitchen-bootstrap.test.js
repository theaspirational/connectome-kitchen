import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, sha256File } from '../kitchen/world.mjs';

fs.mkdirSync(path.join(ROOT, '.cache'), { recursive: true });
const scratch = fs.mkdtempSync(path.join(ROOT, '.cache', 'bootstrap-test-'));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

function fixture(label) {
  const root = path.join(scratch, label), home = path.join(root, 'home'), base = path.join(home, 'installation');
  const release = path.join(root, 'release');
  const nodeDir = 'node-v24.14.0-linux-x64';
  const bin = path.join(root, nodeDir, 'bin');
  for (const dir of [home, release, bin]) fs.mkdirSync(dir, { recursive: true });
  const node = path.join(bin, 'node');
  // A tiny fixture executable in the exact Node archive layout, launching the pinned interpreter.
  fs.writeFileSync(node, '#!/bin/sh\nexec ' + process.execPath + ' "$@"\n', { mode: 0o755 });
  const archive = path.join(release, nodeDir + '.tar.xz');
  const tar = spawnSync('tar', ['-cJf', archive, '-C', root, nodeDir], { encoding: 'utf8' });
  assert.equal(tar.status, 0, tar.stderr);
  const bundle = path.join(release, 'kitchen-0.1.0.mjs');
  fs.copyFileSync(path.join(ROOT, 'dist/kitchen-0.1.0.mjs'), bundle);
  const script = path.join(release, 'kitchen-bootstrap.sh'), nodeSha = sha256File(archive), bundleSha = sha256File(bundle);
  const text = fs.readFileSync(path.join(ROOT, 'kitchen-bootstrap.sh'), 'utf8');
  fs.writeFileSync(script, text.replace('node_sha=UNSET', 'node_sha=' + nodeSha).replace('bundle_sha=UNSET', 'bundle_sha=' + bundleSha));
  const env = { HOME: home };
  const invoke = (cmd = [script, base]) => spawnSync('/bin/sh', cmd, { env, encoding: 'utf8' });
  const store = path.join(base, '.kitchen');
  return { env, base, archive, root, script, invoke, node, bundle, store,
    nodeTarget: path.join(store, 'node', nodeSha), bundleTarget: path.join(store, 'kitchen', bundleSha),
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

test('offline bootstrap refuses an unsealed copy and either release digest mismatch', () => {
  const w = fixture('unsealed');
  refused(w.invoke([path.join(ROOT, 'kitchen-bootstrap.sh'), w.base]), /not been sealed/u);
  assert.equal(fs.existsSync(w.base), false);
  for (const kind of ['archive', 'bundle']) {
    const v = fixture('wrong-' + kind);
    fs.appendFileSync(v[kind], '# different bytes\n');
    refused(v.invoke(), /release digest mismatch/u);
    for (const target of [v.launcher, v.record, v.nodeTarget, v.bundleTarget]) assert.ok(!fs.existsSync(target));
  }
});

test('offline bootstrap refuses a foreign launcher, preserving it and publishing no objects', () => {
  const w = fixture('foreign');
  fs.mkdirSync(path.dirname(w.launcher), { recursive: true });
  fs.writeFileSync(w.launcher, 'not kitchen\n');
  refused(w.invoke(), /not ours/u);
  assert.equal(fs.readFileSync(w.launcher, 'utf8'), 'not kitchen\n');
  for (const target of [w.record, w.nodeTarget, w.bundleTarget]) assert.ok(!fs.existsSync(target));
});

test('offline bootstrap refuses preexisting content-addressed directories containing other bytes', () => {
  for (const kind of ['node', 'bundle']) {
    const w = fixture('content-' + kind);
    const file = kind === 'node' ? path.join(w.nodeTarget, 'bin/node') : path.join(w.bundleTarget, 'kitchen.mjs');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'foreign bytes\n', { mode: kind === 'node' ? 0o555 : 0o444 });
    refused(w.invoke(), /different bytes/u);
    assert.equal(fs.readFileSync(file, 'utf8'), 'foreign bytes\n');
    assert.ok(!fs.existsSync(w.launcher));
    assert.ok(!fs.existsSync(kind === 'node' ? w.bundleTarget : w.nodeTarget));
  }
});

test('offline bootstrap installs and reuses only matching bytes and records the launcher digest', () => {
  const w = fixture('installed');
  const first = w.invoke();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.stdout, 'pins.node.sha256: ' + sha256File(w.node) + '\n');
  const bundle = path.join(w.bundleTarget, 'kitchen.mjs'), mode = file => fs.statSync(file).mode & 0o777;
  assert.equal(mode(bundle), 0o444);
  assert.equal(mode(path.join(w.nodeTarget, 'bin/node')), 0o555);
  assert.deepEqual(JSON.parse(fs.readFileSync(w.record)), { path: w.launcher, sha256: sha256File(w.launcher) });
  // The launcher gives Kitchen the heap its archive reader requires, whatever the host's memory makes Node's default.
  assert.equal(fs.readFileSync(w.launcher, 'utf8'),
    '#!/bin/sh\nexec ' + path.join(w.nodeTarget, 'bin/node') + ' --max-old-space-size=2048 ' + bundle + ' "$@"\n');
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
