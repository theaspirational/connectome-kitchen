// The secrets model, engine side (Kitchen side in kitchen-secrets-model.test.js).
//
// Under stable_launch, and for a build that was a stable release, the engine
// writes a release's secret files (`secrets.env`, `secret-files/<ENV>`) only by creating a new file of its own (a private
// temporary linked to the name: no replace). It never overwrites, and never deletes, a file it did not create in the
// same activation. An existing file of unknown origin is a refusal, decided before any change, never "check, then
// replace". Files already holding exactly what the activation needs are left as they are (nothing is written).
//
// The hold: the hold is written before the restart, armed for that restart's nonce only; the
// launcher's check takes it (makes it a plain hold) before it runs anything, so a failure afterwards finds the hold set
// even if the root can no longer be written. If the root cannot be written, the release's check pointer is set aside
// (the launcher refuses a release without one); if that fails too, the report says plainly that the hold is NOT set.
// Fixture and fake service manager: test/unit/stable-launch-fixture.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {ActivationFailed, DeployError, SecretFileRefused} from '../../dist/deploy.js';
import {fixture as makeFixture, secrets, short, UNIT} from './stable-launch-fixture.js';

const scratch = path.join(path.resolve('.'), '.cache', 'stable-launch-secrets-model-' + process.pid);
test.before(() => { fs.mkdirSync(scratch, {recursive: true}); fs.chmodSync(scratch, 0o755); });
test.after(() => fs.rmSync(scratch, {recursive: true, force: true}));
const fixture = label => makeFixture(scratch, label);
const unitVerbs = (verbs, before) => verbs().slice(before).filter(verb => ['restart', 'start', 'stop', 'daemon-reload'].includes(verb));
const replace = (file, text) => { fs.rmSync(file); fs.writeFileSync(file, text, {mode: 0o600}); };
const point = (root, build) => { const tmp = path.join(root, 'current.tmp'); fs.symlinkSync(build, tmp); fs.renameSync(tmp, path.join(root, 'current')); };
const caught = fn => { try { fn(); } catch (error) { return error; } assert.fail('expected a failure'); };
const refusedExisting = error => error instanceof SecretFileRefused && error.kind === 'exists';
const inode = file => fs.statSync(file).ino;
/** The first restart runs to its end (around/after: what other actors do then), then its call fails as a timeout would. */
const timedOut = (dep, around = () => {}, after = () => {}) => {
  const runner = dep.runner;
  let fired = false;
  Object.defineProperty(dep, 'runner', {value: (argv, options) => {
    if (!fired && argv.includes('restart')) {
      fired = true;
      around();
      try { runner(argv, options); } finally { after(); }
      throw new DeployError('command failed (output redacted)');
    }
    return runner(argv, options);
  }});
};

test('1. an operator file created at the name after every check (the manager callback) is never overwritten: refused, kept, A untouched', () => {
  const f = fixture('callback');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const b = f.prepare(f.deployment({version: 2}));
  const env = path.join(b.build, 'secrets.env');
  assert.equal(fs.existsSync(env), false);
  const before = f.verbs().length, lines = f.logged().length;
  // The last callback before the engine writes (Kitchen's final manager show): an operator's file arrives at the name.
  const error = caught(() => b.activate(secrets('beta'), () => fs.writeFileSync(env, 'EXAMPLE_SECRET="operator"\n', {mode: 0o600})));
  assert.ok(refusedExisting(error), String(error));
  assert.equal(fs.readFileSync(env, 'utf8'), 'EXAMPLE_SECRET="operator"\n', 'kept, never overwritten');
  assert.equal(fs.existsSync(path.join(b.build, 'secret-files')), false, 'nothing of the candidate was left behind');
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), a.build, 'current unchanged');
  assert.deepEqual(unitVerbs(f.verbs, before), [], 'no manager call: A is neither stopped nor restarted');
  assert.equal(f.state(), 'active');
  assert.equal(f.logged().length, lines);
});

test('2. an engine-only reapply (no Kitchen secrets) never overwrites a replaced connector file: refused before any change, kept', () => {
  const f = fixture('connector');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const file = path.join(a.build, 'secret-files', 'EXAMPLE_FILE');
  replace(file, 'operator');
  const before = f.verbs().length;
  assert.throws(() => f.deployment({version: 1}).activate(secrets('alpha')), refusedExisting);
  assert.equal(fs.readFileSync(file, 'utf8'), 'operator');
  assert.deepEqual(unitVerbs(f.verbs, before), []);
  assert.equal(f.state(), 'active');
});

test('3. rotated secrets on the active release are refused before any change (nothing is overwritten); once the operator removed the files, new ones are created', () => {
  const f = fixture('rotate');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const env = path.join(a.build, 'secrets.env'), file = path.join(a.build, 'secret-files', 'EXAMPLE_FILE');
  const envBytes = fs.readFileSync(env, 'utf8'), envInode = inode(env), fileInode = inode(file);
  const before = f.verbs().length;
  assert.throws(() => f.deployment({version: 1}).activate(secrets('alpha-rotated')), refusedExisting);
  assert.equal(fs.readFileSync(env, 'utf8'), envBytes);
  assert.equal(inode(env), envInode);
  assert.equal(inode(file), fileInode);
  assert.equal(fs.readFileSync(file, 'utf8'), 'alpha-token');
  assert.deepEqual(unitVerbs(f.verbs, before), []);
  fs.rmSync(env);
  fs.rmSync(path.join(a.build, 'secret-files'), {recursive: true});
  f.deployment({version: 1}).activate(secrets('alpha-rotated'));
  assert.match(fs.readFileSync(env, 'utf8'), /EXAMPLE_SECRET="alpha-rotated"/u);
  assert.equal(fs.readFileSync(file, 'utf8'), 'alpha-rotated-token');
  assert.ok(f.logged().includes('run ' + short(a) + ' alpha-rotated alpha-rotated-token ' + f.stateDir() + ' ' + f.stateDir()), f.logged().join('\n'));
});

test('4. re-selecting A after A→B with the same secrets writes nothing: A\'s files are used as they are (same inodes)', () => {
  const f = fixture('reselect-same');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const env = path.join(a.build, 'secrets.env'), file = path.join(a.build, 'secret-files', 'EXAMPLE_FILE');
  const envInode = inode(env), fileInode = inode(file);
  f.prepare(f.deployment({version: 2})).activate(secrets('beta'));
  f.deployment({version: 1}).activate(secrets('alpha'));
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), a.build);
  assert.equal(inode(env), envInode, 'not rewritten');
  assert.equal(inode(file), fileInode, 'not rewritten');
  assert.equal(f.state(), 'active');
});

test('5. a failed switch undoes only what it created: its own secrets.env goes, an operator file that replaced its connector file stays', () => {
  const f = fixture('undo');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const dep = f.prepare(f.deployment({version: 2}));
  const env = path.join(dep.build, 'secrets.env'), file = path.join(dep.build, 'secret-files', 'EXAMPLE_FILE');
  const failStart = path.join(f.tmp, 'fail-start');
  const install = dep._install.bind(dep);
  let calls = 0;
  dep._install = (...args) => {
    // The candidate's install: an operator replaces the connector file this activation created; its start then fails
    // before any check. The restore of A: starts work again.
    if (calls++ === 0) { replace(file, 'operator'); fs.writeFileSync(failStart, ''); } else fs.rmSync(failStart, {force: true});
    return install(...args);
  };
  const error = caught(() => dep.activate(secrets('beta')));
  fs.rmSync(failStart, {force: true});
  assert.ok(error instanceof ActivationFailed, String(error));
  assert.equal(error.restored, true, error.message);
  assert.equal(fs.existsSync(env), false, 'the secrets.env this activation created is removed');
  assert.equal(fs.readFileSync(file, 'utf8'), 'operator', 'the operator\'s file is kept');
  // The directory it made now holds a file it did not create: left in place, reported (never deleted).
  assert.deepEqual(error.secrets_undo, {removed: [env], kept: [file], left: [path.dirname(file)]});
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), a.build);
  assert.equal(f.state(), 'active');
});

test('6. prepare never discards an unprepared build holding any secret file, whoever wrote it', () => {
  const f = fixture('discard');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const b = f.prepare(f.deployment({version: 2}));
  b.activate(secrets('beta'));
  f.deployment({version: 1}).activate(secrets('alpha'));
  // B: neither current nor admitted, its marker gone (an interrupted rebuild); its secrets.env is the engine's own (as
  // the engine created it), and it has no connector file left.
  fs.rmSync(path.join(b.build, '.prepared'));
  fs.rmSync(path.join(b.build, 'secret-files'), {recursive: true});
  const env = path.join(b.build, 'secrets.env'), envInode = inode(env);
  assert.throws(() => f.deployment({version: 2}).prepare(), error => error instanceof SecretFileRefused && error.kind === 'discard');
  assert.equal(inode(env), envInode);
  fs.rmSync(env);
  f.deployment({version: 2}).prepare();
  assert.ok(fs.existsSync(path.join(b.build, '.prepared')));
});

/** Active A (a run.sh that keeps running) with no admitted record: a reapply restarts it for a fresh verdict. */
const freshWorld = label => {
  const f = fixture(label);
  const a = f.prepare(f.deployment({version: 1}));
  const b = f.prepare(f.deployment({version: 2}));
  b.activate(secrets('beta'));
  fs.writeFileSync(path.join(a.build, 'run.sh'), '#!/bin/sh\necho "run ' + short(a) + ' $EXAMPLE_SECRET" >>' + f.log + '\nexec sleep 30\n', {mode: 0o700});
  f.deployment({version: 1}).activate(secrets('alpha'));
  fs.rmSync(path.join(f.root, 'admitted'));
  return {f, a, b};
};
const runs = f => f.logged().filter(line => line.startsWith('run ')).length;

test('7. FRESH uncertain, the root unwritable after the restart ran: the hold is set (taken by the check before it ran); the next restart starts nothing', () => {
  const {f, a, b} = freshWorld('hold-after');
  const dep = f.deployment({version: 1});
  // During the restart current names B (another actor): B's check and run.sh run. Then the root can no longer be written.
  timedOut(dep, () => point(f.root, b.build), () => { point(f.root, a.build); fs.chmodSync(f.root, 0o500); });
  let error;
  try { error = caught(() => dep.activate(secrets('alpha'))); } finally { fs.chmodSync(f.root, 0o700); }
  assert.equal(error.refusal, 'FRESH_CHECK_FAILED', error.message);
  assert.equal(error.reconciled.fresh.outcome, 'uncertain');
  assert.equal(error.reconciled.fresh.held, true, 'held although the root could not be written');
  assert.match(error.message, /the launch hold is set/u);
  assert.doesNotMatch(error.message, /NOT set/u);
  const before = runs(f);
  f.restart();
  assert.equal(runs(f), before, 'the next restart starts no Host');
  dep.runner([...dep.systemctl, 'stop', UNIT]);
});

test('8. FRESH uncertain, the root unwritable before the check ran (it cannot take the hold): the release\'s check pointer is set aside; the next restart starts nothing', () => {
  const {f, a} = freshWorld('hold-before');
  const dep = f.deployment({version: 1});
  timedOut(dep, () => fs.chmodSync(f.root, 0o500));
  let error;
  try { error = caught(() => dep.activate(secrets('alpha'))); } finally { fs.chmodSync(f.root, 0o700); }
  assert.equal(error.refusal, 'FRESH_CHECK_FAILED', error.message);
  assert.equal(error.reconciled.fresh.outcome, 'uncertain');
  assert.equal(error.reconciled.fresh.held, true);
  assert.equal(error.reconciled.fresh.hold, 'release');
  assert.equal(fs.existsSync(path.join(a.build, 'check.sha256')), false, 'the pointer is set aside');
  assert.ok(fs.existsSync(path.join(a.build, 'check.sha256.held')));
  const before = runs(f);
  f.restart();
  assert.equal(runs(f), before, 'the next restart starts no Host');
  dep.runner([...dep.systemctl, 'stop', UNIT]);
});

test('9. FRESH uncertain and nothing can be written (root and release): the report says plainly that the hold is NOT set', () => {
  const {f, a} = freshWorld('hold-none');
  const dep = f.deployment({version: 1});
  timedOut(dep, () => { fs.chmodSync(a.build, 0o500); fs.chmodSync(f.root, 0o500); });
  let error;
  try { error = caught(() => dep.activate(secrets('alpha'))); } finally { fs.chmodSync(f.root, 0o700); fs.chmodSync(a.build, 0o700); }
  assert.equal(error.refusal, 'FRESH_CHECK_FAILED', error.message);
  assert.equal(error.reconciled.fresh.outcome, 'uncertain');
  assert.equal(error.reconciled.fresh.held, false);
  assert.equal(error.reconciled.fresh.hold, null);
  assert.match(error.message, /the launch hold is NOT set/u);
  assert.doesNotMatch(error.message, /the launch hold is set/u);
  dep.runner([...dep.systemctl, 'stop', UNIT]);
});

test('10. a root that has held a stable release (after a switch back): the oracle\'s activation creates its files as new ones and never overwrites the shared state/secret-files', () => {
  const f = fixture('opt-off-after');
  f.prepare(f.deployment({version: 9}));
  // The root holds a stable release (prepared under stable_launch); the agent now runs the oracle's unit.
  const a = f.prepare(f.deployment({version: 1, on: false}));
  a.activate(secrets('alpha'));
  const file = path.join(f.root, 'state', 'secret-files', 'EXAMPLE_FILE'), fileInode = inode(file);
  assert.equal(fs.readFileSync(file, 'utf8'), 'alpha-token');
  // The same values: the shared file is used as it is (not rewritten); the new release's secrets.env is created.
  const b = f.prepare(f.deployment({version: 2, on: false}));
  b.activate(secrets('alpha'));
  assert.equal(inode(file), fileInode);
  assert.ok(fs.existsSync(path.join(a.build, 'secrets.env')), 'no release\'s file is deleted');
  // An operator's file at the shared name: refused before any change, kept.
  replace(file, 'operator');
  const c = f.prepare(f.deployment({version: 3, on: false}));
  const before = f.verbs().length;
  assert.throws(() => c.activate(secrets('alpha')), refusedExisting);
  assert.equal(fs.readFileSync(file, 'utf8'), 'operator');
  assert.deepEqual(unitVerbs(f.verbs, before), []);
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), b.build);
  // A root that never held a stable release keeps the oracle's behaviour (stable-launch.test.js, deploy-activation tests).
});
