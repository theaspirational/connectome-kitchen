// Races in stable_launch's on mode: one test per interleaving in which another actor could make the engine run, admit
// or roll back the wrong release. The service manager is the fake of stable-launch-fixture.js (Type=simple:
// ExecCondition synchronous, ExecStart forked), not a real systemd user manager.
// "Another actor" is the fake's own restart, run at the engine's step named in each test.
// Tests 6 and 7: a unit rename, and a reapply whose check changed.
// A refused check is never restored or restarted (tests 1, 3, 4, 5 expect CHECK_REFUSED; 2a fails its start without a
// check, so a rollback still happens); the refusal's own tests are stable-launch-check-refusal.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {ActivationFailed, CHECK_REFUSED, DeployError} from '../../dist/deploy.js';
import {fixture, revision, secrets, short, UNIT} from './stable-launch-fixture.js';

const scratch = path.join(path.resolve('.'), '.cache', 'stable-launch-races-' + process.pid);
test.before(() => { fs.mkdirSync(scratch, {recursive: true}); fs.chmodSync(scratch, 0o755); });
test.after(() => fs.rmSync(scratch, {recursive: true, force: true}));

const failed = (fn, expect = {}) => {
  let error;
  assert.throws(fn, caught => { error = caught; return caught instanceof ActivationFailed; });
  for (const [key, value] of Object.entries(expect)) assert.equal(error[key], value, key + ': ' + error.message);
  return error;
};
const runs = (lines, dep) => lines.filter(line => line.startsWith('run ' + short(dep)));

test('1. admission gates activation: a refused check fails the first start and the switch, and its run.sh never starts', () => {
  const f = fixture(scratch, 'gate');
  const first = f.prepare(f.deployment({version: 1}));
  f.refuse(first);
  failed(() => first.activate(secrets('alpha')), {restored: false, rollback_refused: true});
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), first.build, 'nothing undone: the operator decides');
  assert.equal(f.state(), 'inactive');
  assert.deepEqual(runs(f.logged(), first), []);

  f.admit(first);
  first.activate(secrets('alpha'), undefined, {start_inactive: true});
  const b = f.prepare(f.deployment({version: 2}));
  f.refuse(b);
  const error = failed(() => b.activate(secrets('beta')), {restored: false, rollback_refused: true});
  assert.ok(error.message.includes(CHECK_REFUSED), error.message);
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), b.build);
  const lines = f.logged();
  assert.deepEqual(runs(lines, b), [], 'the refused release never ran');
  assert.equal(lines.at(-1), 'check ' + short(b) + ' beta', 'the previous release was not started again');
  assert.equal(f.state(), 'inactive');
});

test('2a. rollback: a start after the marker inspection cannot run the candidate before the pointer is restored', () => {
  const f = fixture(scratch, 'race-rollback');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const b = f.prepare(f.deployment({version: 2}));
  // B's start fails before any check runs (the start job fails), so the engine decides on a rollback. (A check that
  // refused would end in no rollback at all: stable-launch-check-refusal.test.js.)
  fs.writeFileSync(path.join(f.tmp, 'fail-start'), '');
  const inspect = b._launched.bind(b);
  let raced = 0;
  // Right after the engine read the marker: starts work again, and another actor restarts the unit.
  b._launched = build => {
    const result = inspect(build);
    fs.rmSync(path.join(f.tmp, 'fail-start')); f.restart(); f.settle(); raced++;
    return result;
  };
  failed(() => b.activate(secrets('beta')), {restored: true});
  assert.equal(raced, 1);
  assert.deepEqual(runs(f.logged(), b), [], 'the candidate did not run');
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), a.build);
});

test('2b. first install: after the candidate started run.sh, a failure rolls nothing back (current stays, unit stopped)', () => {
  const f = fixture(scratch, 'first-launched');
  const a = f.prepare(f.deployment({version: 1}));
  fs.writeFileSync(path.join(f.tmp, 'fail-health'), '');
  failed(() => a.activate(secrets('alpha')), {restored: false, rollback_refused: true});
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), a.build);
  assert.equal(fs.lstatSync(path.join(f.units, UNIT)).isFile(), true, 'the unit is kept');
  assert.equal(f.state(), 'inactive', 'stopped, and not started again');
  assert.equal(runs(f.logged(), a).length, 1);
});

test('3. two releases with different secrets and a concurrent start: no foreign secret reaches a connector', () => {
  const f = fixture(scratch, 'secrets');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha', 'a-token'));
  const b = f.prepare(f.deployment({version: 2}));
  f.refuse(b);
  const put = b._put.bind(b);
  let raced = 0;
  // Just before the pointer switch (B's secrets written, current still A), another actor restarts the unit.
  b._put = (file, ...rest) => { if (file === path.join(f.root, 'current') && !raced) { raced++; f.restart(); f.settle(); } return put(file, ...rest); };
  let error = null;
  try { b.activate(secrets('beta', 'b-token')); } catch (caught) { error = caught; }
  assert.equal(raced, 1);
  const lines = f.logged();
  for (const line of runs(lines, a)) assert.deepEqual(line.split(' ').slice(2, 4), ['alpha', 'a-token'], line);
  assert.ok(runs(lines, a).length >= 2, 'A ran during and after the attempt');
  assert.deepEqual(runs(lines, b), [], 'the refused release did not start');
  assert.ok(error instanceof ActivationFailed && !error.restored && error.rollback_refused, String(error));
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), b.build, 'not rolled back: the operator decides');

  f.admit(b);
  const again = f.prepare(f.deployment({version: 2}));
  again.activate(secrets('beta', 'b-token'), undefined, {start_inactive: true});
  assert.deepEqual(runs(f.logged(), b).map(line => line.split(' ').slice(2, 4)), [['beta', 'b-token']]);
});

test('4. re-preparing with another check argv never reuses the old check; activating under a mismatched one is refused', () => {
  const f = fixture(scratch, 'reapply');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  f.prepare(f.deployment({version: 2}));
  // Reapply B as dispatch does (prepare, then activate) with a check that refuses everything.
  const strict = f.deployment({version: 2, check: {check: ['/bin/false']}});
  strict.prepare();
  assert.match(fs.readFileSync(path.join(strict.build, 'checks', revision(strict.build)), 'utf8'), /\nexec '\/bin\/false' '/u);
  failed(() => strict.activate(secrets('beta')), {restored: false, rollback_refused: true});
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), strict.build, 'refused by its check: left for the operator');
  assert.deepEqual(runs(f.logged(), strict), []);
  // Without re-preparing: the build now names /bin/false's check; activating under the passing argv is refused unchanged.
  const before = f.verbs().length;
  // A plan says that there is something to prepare and then activate; it does not refuse the way back to such a build.
  const plan = f.deployment({version: 2, plan: true});
  assert.equal(plan.prepare().get('changed'), true);
  assert.equal(plan.activate(null).get('changed'), true);
  assert.throws(() => f.deployment({version: 2}).activate(secrets('beta')), /launch files are missing or not this option's/u);
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), strict.build);
  assert.deepEqual(f.verbs().slice(before).filter(verb => ['start', 'restart', 'stop'].includes(verb)), []);
});

test('5. the shared unit carries nothing of a release: cwd and DATA_DIR come from the release that starts', () => {
  const f = fixture(scratch, 'state-dir');
  const a = f.prepare(f.deployment({version: 1, state: 'state-a'}));
  a.activate(secrets('alpha'));
  const b = f.prepare(f.deployment({version: 2, state: 'state-b'}));
  b.activate(secrets('beta'));
  const where = dep => runs(f.logged(), dep).map(line => line.split(' ').slice(4).join(' '));
  assert.deepEqual(where(a), [f.stateDir('state-a') + ' ' + f.stateDir('state-a')]);
  assert.deepEqual(where(b), [f.stateDir('state-b') + ' ' + f.stateDir('state-b')]);
  // And back: B refused at its next start, A again with A's own values, though the unit was last rendered for B.
  const c = f.prepare(f.deployment({version: 3, state: 'state-c'}));
  f.refuse(c);
  failed(() => c.activate(secrets('gamma')), {restored: false, rollback_refused: true});
  assert.deepEqual(where(c), []);
  // The operator rolls back to B by activating it again: B's own values again, though the unit was last used for C.
  b.activate(secrets('beta'), undefined, {start_inactive: true});
  assert.deepEqual(where(b).at(-1), f.stateDir('state-b') + ' ' + f.stateDir('state-b'));
  for (const file of fs.readdirSync(f.units, {recursive: true}).map(leaf => path.join(f.units, leaf)).filter(file => fs.lstatSync(file).isFile()))
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /state-[abc]|[0-9a-f]{64}/u, file);
});

/** Every file and link under a directory, with its content or target. */
const files = dir => fs.readdirSync(dir, {recursive: true}).sort().map(leaf => {
  const file = path.join(dir, leaf), info = fs.lstatSync(file);
  return [leaf, info.isSymbolicLink() ? 'link ' + fs.readlinkSync(file) : info.isFile() ? fs.readFileSync(file, 'utf8') : 'dir'];
});
const STARTS = ['start', 'restart', 'stop', 'daemon-reload'];

test('6. a unit rename is refused while stable_launch is on, before any pointer or unit change', () => {
  const f = fixture(scratch, 'rename');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const units = files(f.units), before = f.verbs().length;
  const b = f.deployment({version: 2, name: 'renamed'});
  // Refused at prepare (its activation plan) or at activate, but before anything changes.
  assert.throws(() => { f.prepare(b); b.activate(secrets('beta')); }, error => error instanceof DeployError && !(error instanceof ActivationFailed)
    && /^stable_launch: the unit name would change/u.test(error.message));
  assert.deepEqual(f.verbs().slice(before).filter(verb => STARTS.includes(verb)), [], 'no unit was started, stopped or reloaded');
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), a.build);
  assert.deepEqual(files(f.units), units);
  assert.equal(f.state(), 'active');
  assert.deepEqual(runs(f.logged(), b), []);
});

/** The digest of the check revision the release names, checked against the revision's bytes. */
const digest = dep => {
  const named = revision(dep.build);
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(dep.build, 'checks', named))).digest('hex'), named);
  return named;
};

test('7a. reapplying the active build with a changed check runs a fresh check; admitted records the build and that check', () => {
  const f = fixture(scratch, 'fresh-check');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const admitted = path.join(f.root, 'admitted'), first = digest(a);
  assert.equal(fs.readFileSync(admitted, 'utf8'), a.build + '\n' + first + '\n' + a.launch_nonce + '\n');
  // Reapply A as dispatch does (prepare, then activate), with another check argv that admits it.
  const other = f.deployment({version: 1, check: {check: [...f.stable.check.slice(0, -1), path.join(f.tmp, 'launch-log-2')]}});
  other.prepare();
  assert.equal(other.build, a.build);
  let before = f.verbs().length;
  assert.equal(other.activate(secrets('alpha')).get('changed'), true);
  assert.ok(f.verbs().slice(before).includes('restart'), 'a fresh check ran');
  assert.notEqual(digest(other), first);
  assert.equal(fs.readFileSync(admitted, 'utf8'), a.build + '\n' + digest(other) + '\n' + other.launch_nonce + '\n');
  assert.equal(fs.readFileSync(path.join(f.tmp, 'launch-log-2'), 'utf8').split('\n').filter(Boolean).length, 1);
  assert.equal(runs(f.logged(), a).length, 2);
  // Unchanged again: the verdict matches, nothing restarts.
  before = f.verbs().length;
  assert.equal(f.deployment({version: 1, check: other.stable}).activate(secrets('alpha')).get('changed'), false);
  assert.ok(!f.verbs().slice(before).includes('restart'));
});

test('7b. reapplying the active build with a refusing check fails on the fresh verdict; nothing is rolled back or started again', () => {
  const f = fixture(scratch, 'fresh-refused');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const admitted = path.join(f.root, 'admitted');
  const strict = f.deployment({version: 1, check: {check: ['/bin/false']}});
  strict.prepare();
  const before = f.verbs().length;
  const error = failed(() => strict.activate(secrets('alpha')), {restored: false, rollback_refused: true});
  assert.match(error.message, /fresh launch check/u);
  assert.ok(f.verbs().slice(before).includes('restart'), 'a fresh check ran');
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), a.build);
  assert.equal(fs.existsSync(admitted), false);
  assert.equal(f.state(), 'inactive', 'skipped by its check, and not started again');
  assert.equal(fs.existsSync(path.join(f.root, 'launch.hold')), false);
  assert.equal(runs(f.logged(), a).length, 1);
  // Back to the original check, the stopped unit started on request: its own fresh verdict.
  const back = f.deployment({version: 1});
  back.prepare();
  back.activate(secrets('alpha'), undefined, {start_inactive: true});
  assert.equal(fs.readFileSync(admitted, 'utf8'), a.build + '\n' + digest(back) + '\n' + back.launch_nonce + '\n');
  assert.equal(f.state(), 'active');
  assert.equal(runs(f.logged(), a).length, 2);
});

test('an engine cut while it waited for the new release\'s health leaves that start\'s hold: the same start again lifts it, and only it', () => {
  const f = fixture(scratch, 'cut-in-health'), hold = path.join(f.root, 'launch.hold');
  f.prepare(f.deployment({version: 1})).activate(secrets('alpha'));
  const b = f.prepare(f.deployment({version: 2})), health = b._health;
  // Kept beside, with its times, as the hold of the check is at that moment; back in place it is what a kill leaves.
  b._health = (...args) => { fs.linkSync(hold, hold + '.kept'); return health.apply(b, args); };
  b.activate(secrets('alpha'));
  fs.renameSync(hold + '.kept', hold);
  assert.equal(fs.readFileSync(hold, 'utf8'), '');
  assert.equal(f.state(), 'active');
  assert.equal(f.deployment({version: 2}).activate(secrets('alpha')).get('changed'), false);
  assert.equal(fs.existsSync(hold), false);
  f.restart();                              // a reboot, or the manager's restart after a crash
  assert.equal(f.state(), 'active');
  // One that somebody set since stays: it was not made by the check of the start that runs.
  fs.writeFileSync(hold, '', {mode: 0o600});
  assert.equal(f.deployment({version: 2}).activate(secrets('alpha')).get('changed'), false);
  assert.equal(fs.existsSync(hold), true);
});
