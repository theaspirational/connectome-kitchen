// The secrets model's origin record, engine side (Kitchen side in kitchen-secrets-model.test.js).
//
// (b) A root that ever held a stable release stays under the secrets model: its record (`state/secrets-model.json`,
//     written before the first secret file of the model and never removed) says so even after the old launch metadata
//     is pruned and the shared state/secret-files are cleared.
// (c) An existing secret file is used as it is only if the engine's record says the engine created it (that inode, as it
//     was right after the create). A byte-identical file of unknown origin is refused (`exists`), before any change.
// (a) A doubtful tree (one holding a file this operation did not create, or changed since) is never deleted, in discard
//     and in rollback alike: left in place and reported for separate cleanup.
// Fixture and fake service manager: test/unit/stable-launch-fixture.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {ActivationFailed, SecretFileRefused, stableRoot} from '../../dist/deploy.js';
import {fixture as makeFixture, secrets} from './stable-launch-fixture.js';

const scratch = path.join(path.resolve('.'), '.cache', 'stable-launch-secrets-record-' + process.pid);
test.before(() => { fs.mkdirSync(scratch, {recursive: true}); fs.chmodSync(scratch, 0o755); });
test.after(() => fs.rmSync(scratch, {recursive: true, force: true}));
const fixture = label => makeFixture(scratch, label);
const unitVerbs = (verbs, before) => verbs().slice(before).filter(verb => ['restart', 'start', 'stop', 'daemon-reload'].includes(verb));
const caught = fn => { try { fn(); } catch (error) { return error; } assert.fail('expected a failure'); };
const refusedExisting = error => error instanceof SecretFileRefused && error.kind === 'exists';
const inode = file => fs.statSync(file).ino;
/** An operator's copy at the name: the same bytes and mode, a new inode (what a restore from a backup leaves). */
const copyInPlace = file => { const bytes = fs.readFileSync(file); fs.rmSync(file); fs.writeFileSync(file, bytes, {mode: 0o600}); fs.chmodSync(file, 0o600); };
const prune = build => { for (const leaf of ['launch.env', 'check.sha256', 'checks', 'check.sha256.held']) fs.rmSync(path.join(build, leaf), {recursive: true, force: true}); };

test('1 (b). a root that held a stable release stays modeled after its launch metadata is pruned and the shared secret files are cleared', () => {
  const f = fixture('prune');
  const s = f.prepare(f.deployment({version: 9}));
  const a = f.prepare(f.deployment({version: 1, on: false}));
  a.activate(secrets('alpha'));
  assert.ok(fs.existsSync(path.join(f.root, 'state', 'secrets-model.json')), 'the record is written before the first secret file of the model');
  prune(s.build);
  fs.rmSync(path.join(f.root, 'state', 'secret-files'), {recursive: true});
  assert.equal(stableRoot(f.root), true, 'still a root that has held a stable release');
  // Still the model: an operator's file at the shared name is refused, never overwritten (the oracle would replace it).
  const shared = path.join(f.root, 'state', 'secret-files');
  fs.mkdirSync(shared, {mode: 0o700}); fs.chmodSync(shared, 0o700);
  fs.writeFileSync(path.join(shared, 'EXAMPLE_FILE'), 'operator', {mode: 0o600});
  const b = f.prepare(f.deployment({version: 2, on: false}));
  const before = f.verbs().length;
  assert.throws(() => b.activate(secrets('alpha')), refusedExisting);
  assert.equal(fs.readFileSync(path.join(shared, 'EXAMPLE_FILE'), 'utf8'), 'operator');
  assert.deepEqual(unitVerbs(f.verbs, before), []);
});

test('2 (c). a byte-identical connector file of unknown origin (an operator\'s copy) is refused before any change, and kept', () => {
  const f = fixture('copy-file');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  f.settle();
  const file = path.join(a.build, 'secret-files', 'EXAMPLE_FILE');
  copyInPlace(file);
  const ino = inode(file), before = f.verbs().length;
  assert.throws(() => f.deployment({version: 1}).activate(secrets('alpha')), refusedExisting);
  assert.equal(inode(file), ino, 'kept as it is');
  assert.equal(fs.readFileSync(file, 'utf8'), 'alpha-token');
  assert.deepEqual(unitVerbs(f.verbs, before), [], 'no manager call');
  // Check mode (Kitchen's plan) refuses it too: the origin is known without the values.
  const check = f.deployment({version: 1});
  check.check = true;
  assert.throws(() => check.activate(secrets('alpha')), refusedExisting);
  // The engine's own files are still used as they are (stable-launch-secrets-model.test.js, test 4): with the copy deleted by the operator, it is created again.
  fs.rmSync(file);
  f.deployment({version: 1}).activate(secrets('alpha'));
  const created = inode(file);
  f.deployment({version: 1}).activate(secrets('alpha'));
  assert.equal(inode(file), created, 'its own file, not rewritten');
});

test('3 (c). a byte-identical secrets.env of unknown origin on re-selection is refused before any change; current is unchanged', () => {
  const f = fixture('copy-env');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const b = f.prepare(f.deployment({version: 2}));
  b.activate(secrets('beta'));
  const env = path.join(a.build, 'secrets.env');
  copyInPlace(env);
  const ino = inode(env), before = f.verbs().length;
  assert.throws(() => f.deployment({version: 1}).activate(secrets('alpha')), refusedExisting);
  assert.equal(inode(env), ino);
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), b.build);
  assert.deepEqual(unitVerbs(f.verbs, before), []);
});

test('4 (a). discard: an unprepared build holding a secret file is a doubtful tree: left in place, nothing deleted, reported for separate cleanup', () => {
  const f = fixture('discard-left');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const b = f.prepare(f.deployment({version: 2}));
  fs.rmSync(path.join(b.build, '.prepared'));
  const env = path.join(b.build, 'secrets.env');
  fs.writeFileSync(env, 'EXAMPLE_SECRET="operator"\n', {mode: 0o600});
  const entries = fs.readdirSync(b.build).sort();
  const error = caught(() => f.deployment({version: 2}).prepare());
  assert.ok(error instanceof SecretFileRefused && error.kind === 'discard', String(error));
  assert.deepEqual(error.left, {tree: b.build, files: [env]}, 'the tree and its secret files, for separate cleanup');
  assert.ok(error.message.includes(b.build), error.message);
  assert.deepEqual(fs.readdirSync(b.build).sort(), entries, 'the tree is left in place');
  assert.equal(fs.readFileSync(env, 'utf8'), 'EXAMPLE_SECRET="operator"\n');
});

test('5 (a). rollback: the secret-files directory this activation created is not deleted once it holds a file the activation did not create: left, reported', () => {
  const f = fixture('undo-left');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const dep = f.prepare(f.deployment({version: 2}));
  const env = path.join(dep.build, 'secrets.env'), directory = path.join(dep.build, 'secret-files');
  const own = path.join(directory, 'EXAMPLE_FILE'), stray = path.join(directory, 'OPERATOR_NOTE');
  const failStart = path.join(f.tmp, 'fail-start');
  const install = dep._install.bind(dep);
  let calls = 0;
  dep._install = (...args) => {
    // The candidate's install: an operator puts a file of their own into the directory this activation created; its
    // start then fails before any check. The restore of A: starts work again.
    if (calls++ === 0) { fs.writeFileSync(stray, 'operator', {mode: 0o600}); fs.writeFileSync(failStart, ''); } else fs.rmSync(failStart, {force: true});
    return install(...args);
  };
  const error = caught(() => dep.activate(secrets('beta')));
  fs.rmSync(failStart, {force: true});
  assert.ok(error instanceof ActivationFailed, String(error));
  assert.equal(error.restored, true, error.message);
  assert.equal(fs.existsSync(env), false, 'its own secrets.env is removed');
  assert.equal(fs.existsSync(own), false, 'its own connector file is removed');
  assert.equal(fs.readFileSync(stray, 'utf8'), 'operator', 'the operator\'s file is kept');
  assert.deepEqual(error.secrets_undo, {removed: [own, env].sort(), kept: [], left: [directory]}, 'the doubtful directory is reported, not deleted');
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), a.build);
});

// The record's writer must never grow a valid record past its own reader's limit: the next identical activation would
// find the record unusable.
test('6. an activation that would grow the origin record past its reader\'s limit is refused before writing it; its own files are undone and the record stays readable', () => {
  const f = fixture('record-limit');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const record = path.join(f.root, 'state', 'secrets-model.json');
  const data = JSON.parse(fs.readFileSync(record, 'utf8'));
  // Pad the record with entries for files long gone until it is valid and just under the limit (1 MiB).
  const limit = 1 << 20;
  let size = Buffer.byteLength(JSON.stringify(data) + '\n');
  for (let i = 0; size < limit - 400; i++) {
    const file = path.join(f.root, 'builds', 'gone-' + String(i).padStart(6, '0'), 'secrets.env'), identity = ['1', i, '1', '1'].join(':');
    data.files[file] = identity;
    size += Buffer.byteLength(JSON.stringify(file) + ':' + JSON.stringify(identity) + ',');
  }
  const text = JSON.stringify(data) + '\n';
  assert.ok(Buffer.byteLength(text) <= limit);
  fs.writeFileSync(record, text, {mode: 0o600});
  const dep = f.prepare(f.deployment({version: 2}));
  for (let round = 0; round < 2; round++) {
    const error = caught(() => dep.activate(secrets('beta')));
    assert.ok(error instanceof SecretFileRefused && error.kind === 'record', String(error));
    assert.match(error.message, /would exceed its reader's limit of 1048576 bytes/u);
    assert.equal(fs.readFileSync(record, 'utf8'), text, 'the record is not written');
    assert.equal(fs.existsSync(path.join(dep.build, 'secrets.env')), false, 'its own secrets.env is undone');
    assert.equal(fs.existsSync(path.join(dep.build, 'secret-files')), false, 'its own directory is undone');
    assert.equal(fs.readlinkSync(path.join(f.root, 'current')), a.build);
  }
});
