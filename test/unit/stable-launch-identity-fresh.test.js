// secrets.env and FRESH_CHECK_FAILED, engine side (Kitchen side in kitchen-stable-launch.test.js).
//   1. secrets.env under the secrets model (stable-launch-secrets-model.test.js):
//      the engine never overwrites or deletes a file it did not create in the same activation. Re-selecting a release
//      whose secrets.env an operator replaced, rotated secrets over an edited file, a failed reapply, and prepare's
//      discard of an unprepared build all keep the file.
//   2. FRESH_CHECK_FAILED: the fresh restart of the active release (no admission of its current check) that fails is
//      reconciled before anything is reported or changed: a release proven running is left running (no stop, no hold);
//      a refused one stays skipped; anything unproven is held (nothing starts automatically) and reported uncertain.
// Fixture and fake service manager: test/unit/stable-launch-fixture.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {ActivationFailed, DeployError, FRESH_CHECK_FAILED, FRESH_OUTCOMES, SecretFileRefused} from '../../dist/deploy.js';
import {fixture as makeFixture, secrets, short, UNIT} from './stable-launch-fixture.js';

const scratch = path.join(path.resolve('.'), '.cache', 'stable-launch-identity-fresh-' + process.pid);
test.before(() => { fs.mkdirSync(scratch, {recursive: true}); fs.chmodSync(scratch, 0o755); });
test.after(() => fs.rmSync(scratch, {recursive: true, force: true}));
const fixture = label => makeFixture(scratch, label);
const unitVerbs = (verbs, before) => verbs().slice(before).filter(verb => ['restart', 'start', 'stop', 'daemon-reload'].includes(verb));
const replace = (file, text) => { fs.rmSync(file); fs.writeFileSync(file, text, {mode: 0o600}); };
const point = (root, build) => { const tmp = path.join(root, 'current.tmp'); fs.symlinkSync(build, tmp); fs.renameSync(tmp, path.join(root, 'current')); };
/** The first restart runs to its end, then its call fails as a timeout would. */
const timedOut = (dep, around = () => {}, after = () => {}) => {
  const runner = dep.runner;
  let fired = false;
  Object.defineProperty(dep, 'runner', {value: (argv, options) => {
    if (!fired && argv.includes('restart')) {
      fired = true;
      around();
      runner(argv, options);
      after();
      throw new DeployError('command failed (output redacted)');
    }
    return runner(argv, options);
  }});
};
const caught = fn => { try { fn(); } catch (error) { return error; } assert.fail('expected a failure'); };

test('1a. re-selecting A whose secrets.env an operator replaced (kept by the switch to B): refused before any change, the file kept', () => {
  const f = fixture('reselect');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const b = f.prepare(f.deployment({version: 2}));
  b.activate(secrets('beta'));
  const env = path.join(a.build, 'secrets.env');
  replace(env, 'EXAMPLE_SECRET="operator"\n');
  const before = f.verbs().length;
  const again = f.deployment({version: 1});
  const error = caught(() => again.activate(secrets('alpha')));
  assert.ok(error instanceof SecretFileRefused && error.kind === 'exists', String(error));
  assert.equal(fs.readFileSync(env, 'utf8'), 'EXAMPLE_SECRET="operator"\n', 'kept, never overwritten');
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), b.build, 'nothing changed');
  assert.deepEqual(unitVerbs(f.verbs, before), [], 'no manager call');
  assert.equal(f.state(), 'active');
  // Check mode (Kitchen's plan, which has no values) cannot compare bytes, but it knows the origin (the model's record): a
  // well-formed file the engine did not create is refused there too. So is one that cannot be what is needed (a link).
  const planned = () => { const dep = f.deployment({version: 1}); Object.defineProperty(dep, 'check', {value: true}); return dep; };
  assert.throws(() => planned().activate(secrets('alpha')), error => error instanceof SecretFileRefused && error.kind === 'exists');
  const aside = env + '.operator';
  fs.renameSync(env, aside); fs.symlinkSync(aside, env);
  assert.throws(() => planned().activate(secrets('alpha')), error => error instanceof SecretFileRefused && error.kind === 'exists');
  fs.rmSync(env); fs.renameSync(aside, env);
  // The operator removes it: the re-selection creates a new one (A's connector file, unchanged, is used as it is).
  fs.rmSync(env);
  f.deployment({version: 1}).activate(secrets('alpha'));
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), a.build);
  assert.match(fs.readFileSync(env, 'utf8'), /EXAMPLE_SECRET="alpha"/u);
});

test('1b. an in-place edit of the active release\'s secrets.env (same inode) is not overwritten by rotated secrets', () => {
  const f = fixture('inplace');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const env = path.join(a.build, 'secrets.env'), ino = fs.statSync(env).ino;
  fs.appendFileSync(env, '# an operator\'s note\n');
  assert.equal(fs.statSync(env).ino, ino);
  const edited = fs.readFileSync(env, 'utf8');
  assert.throws(() => f.deployment({version: 1}).activate(secrets('alpha-rotated')), error => error instanceof SecretFileRefused && error.kind === 'exists');
  assert.equal(fs.readFileSync(env, 'utf8'), edited);
  // The same secrets as before do not help either: the file does not hold exactly what is needed.
  assert.throws(() => f.deployment({version: 1}).activate(secrets('alpha')), error => error instanceof SecretFileRefused && error.kind === 'exists');
  assert.equal(fs.readFileSync(env, 'utf8'), edited);
});

test('1c. a failed reapply after the operator removed the files: the undo removes only what it created; a file replaced meanwhile is kept, nothing is restored', () => {
  const f = fixture('restore-replaced');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const env = path.join(a.build, 'secrets.env'), file = path.join(a.build, 'secret-files', 'EXAMPLE_FILE');
  // The rotation's prerequisite (the secrets model): the operator deletes the release's secret files.
  fs.rmSync(env); fs.rmSync(path.join(a.build, 'secret-files'), {recursive: true});
  const dep = f.deployment({version: 1});
  const failStart = path.join(f.tmp, 'fail-start');
  fs.writeFileSync(failStart, '');
  const install = dep._install.bind(dep);
  let calls = 0;
  dep._install = (...args) => {
    // First (the candidate's restart, which fails before any check): an operator replaces the secrets.env just created.
    // Second (the restore's restart): starts work again.
    if (calls++ === 0) replace(env, 'EXAMPLE_SECRET="operator"\n'); else fs.rmSync(failStart, {force: true});
    return install(...args);
  };
  const error = caught(() => dep.activate(secrets('alpha-rotated')));
  fs.rmSync(failStart, {force: true});
  assert.ok(error instanceof ActivationFailed, String(error));
  assert.equal(fs.readFileSync(env, 'utf8'), 'EXAMPLE_SECRET="operator"\n', 'kept, never deleted nor overwritten');
  assert.equal(fs.existsSync(file), false, 'the connector file this activation created is removed');
  assert.deepEqual(error.secrets_undo, {removed: [file], kept: [env], left: []});
});

test('1d. prepare does not discard an unprepared build holding a secrets.env the engine did not record', () => {
  const f = fixture('discard');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const b = f.prepare(f.deployment({version: 2}));
  b.activate(secrets('beta'));
  f.deployment({version: 1}).activate(secrets('alpha'));
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), a.build);
  // B: neither current nor admitted, its marker gone (an interrupted rebuild), its secrets.env an operator's.
  fs.rmSync(path.join(b.build, '.prepared'));
  const env = path.join(b.build, 'secrets.env');
  replace(env, 'EXAMPLE_SECRET="operator"\n');
  assert.throws(() => f.deployment({version: 2}).prepare(), error => error instanceof SecretFileRefused && error.kind === 'discard');
  assert.equal(fs.readFileSync(env, 'utf8'), 'EXAMPLE_SECRET="operator"\n');
  // Once the operator removed what the engine cannot prove it wrote (here its secret files too: this engine-only fixture
  // binds no Kitchen secrets, so it records none of them), the build is discarded and rebuilt.
  fs.rmSync(env);
  fs.rmSync(path.join(b.build, 'secret-files'), {recursive: true, force: true});
  f.deployment({version: 2}).prepare();
  assert.ok(fs.existsSync(path.join(b.build, '.prepared')));
});

test('2a. FRESH_CHECK_FAILED, the restart ran A and then timed out: reconciled as running; A is left running, not stopped, no hold', () => {
  const f = fixture('fresh-running');
  const a = f.prepare(f.deployment({version: 1}));
  // A run.sh that keeps running (a Host), so the unit has a main process.
  fs.writeFileSync(path.join(a.build, 'run.sh'), '#!/bin/sh\necho "run ' + short(a) + ' $EXAMPLE_SECRET" >>' + f.log + '\nexec sleep 30\n', {mode: 0o700});
  a.activate(secrets('alpha'));
  // Active A with no admitted record: a reapply restarts it for a fresh verdict.
  fs.rmSync(path.join(f.root, 'admitted'));
  const dep = f.deployment({version: 1});
  timedOut(dep);
  const before = f.verbs().length;
  try {
    const error = caught(() => dep.activate(secrets('alpha')));
    assert.ok(error instanceof ActivationFailed, String(error));
    assert.equal(error.refusal, 'FRESH_CHECK_FAILED', error.message);
    assert.ok(error.message.includes(FRESH_CHECK_FAILED) && error.message.includes(FRESH_OUTCOMES.running), error.message);
    const found = error.reconciled;
    assert.ok(found?.fresh, 'reconciled before it was reported');
    assert.equal(found.fresh.outcome, 'running');
    assert.equal(found.fresh.held, false);
    assert.deepEqual(found.fresh.other_checks, []);
    assert.equal(found.fresh.current_names_release, true);
    assert.equal(found.admitted_release, a.build);
    assert.equal(found.admitted_nonce_matches, true);
    assert.equal(found.launched, true);
    assert.notEqual(found.process.main_pid, '0');
    assert.equal(found.process.main_pid, found.fresh.process_after.main_pid);
    assert.deepEqual(unitVerbs(f.verbs, before), ['restart'], 'not stopped for a clean state, nothing started again');
    assert.equal(f.state(), 'active');
    assert.equal(fs.existsSync(path.join(f.root, 'launch.hold')), false);
    assert.equal(fs.readlinkSync(path.join(f.root, 'current')), a.build);
  } finally { dep.runner([...dep.systemctl, 'stop', UNIT]); }
});

test('2b. FRESH_CHECK_FAILED with another release started during the restart: uncertain; held, nothing stopped or started', () => {
  const f = fixture('fresh-uncertain');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const b = f.prepare(f.deployment({version: 2}));
  b.activate(secrets('beta'));
  f.deployment({version: 1}).activate(secrets('alpha'));
  fs.rmSync(path.join(f.root, 'admitted'));
  const dep = f.deployment({version: 1});
  // During the restart, current names B (another actor), then A again: B's check and run.sh ran, not A's.
  timedOut(dep, () => point(f.root, b.build), () => point(f.root, a.build));
  const before = f.verbs().length;
  const error = caught(() => dep.activate(secrets('alpha')));
  assert.equal(error.refusal, 'FRESH_CHECK_FAILED', error.message);
  assert.ok(error.message.includes(FRESH_OUTCOMES.uncertain), error.message);
  assert.equal(error.reconciled.fresh.outcome, 'uncertain');
  assert.equal(error.reconciled.fresh.held, true);
  assert.deepEqual(error.reconciled.fresh.other_checks, [b.build]);
  assert.equal(error.reconciled.admitted_release, b.build);
  assert.ok(fs.existsSync(path.join(f.root, 'launch.hold')), 'nothing starts automatically');
  assert.deepEqual(unitVerbs(f.verbs, before), ['restart'], 'no stop and no start');
  // The hold refuses every start of the launcher (Restart=, an operator's): nothing more of either release runs.
  const lines = f.logged().length;
  f.restart();
  assert.equal(f.logged().length, lines);
});

test('2c. FRESH_CHECK_FAILED, the fresh check refused A: reconciled as not running; skipped, nothing held, stopped or started', () => {
  const f = fixture('fresh-refused');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const strict = f.deployment({version: 1, check: {check: ['/bin/false']}});
  strict.prepare();
  const before = f.verbs().length;
  const error = caught(() => strict.activate(secrets('alpha')));
  assert.equal(error.refusal, 'FRESH_CHECK_FAILED', error.message);
  assert.equal(error.reconciled?.fresh?.outcome, 'not_running', error.message);
  assert.equal(error.reconciled.refused, true);
  assert.equal(error.reconciled.fresh.held, false);
  assert.deepEqual(unitVerbs(f.verbs, before), ['restart']);
  assert.equal(f.state(), 'inactive');
  assert.equal(fs.existsSync(path.join(f.root, 'launch.hold')), false);
});
