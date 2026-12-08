// Starts under stable_launch, engine side of Kitchen's ops (src/stable-launch.ts, src/deploy.ts):
//   - the unit bounds one start (TimeoutStartSec=90s): a check systemd kills at that bound gave no verdict. The launcher
//     marks `.checking` just before it runs the check; with no `.launched` or `.refused` beside it, the engine reconciles
//     (stops, reads back the nonce, admitted and markers) and reports CHECK_UNDECIDED: no CHECK_REFUSED is claimed, and
//     nothing is restored or started, the previous release included;
//   - a start that failed before the check began is still undone by pointer and restart;
//   - every activation that is not rolled back by design carries its fixed code (ActivationFailed.refusal);
//   - prepare never discards the release `admitted` names (a run may still read it).
// Fixture and fake service manager: test/unit/stable-launch-fixture.js (its start bound: <tmp>/start-timeout-s).
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {ActivationFailed, CHECK_REFUSED, CHECK_UNDECIDED, DeployError, HOLD_STATES, LAUNCH_REFUSALS, NotDispatched, ROLLBACK_REFUSED} from '../../dist/deploy.js';
import {CHECKING, COOK_RUN_ARGS, TIMEOUT_START, cookRunArgs, launcherText, unitText} from '../../dist/stable-launch.js';
import * as stableLaunch from '../../dist/stable-launch.js';
import {UNIT, fixture as makeFixture, secrets, short} from './stable-launch-fixture.js';

const ROOT = path.resolve('.');
const scratch = path.join(ROOT, '.cache', 'stable-launch-start-' + process.pid);
test.before(() => { fs.mkdirSync(scratch, {recursive: true}); fs.chmodSync(scratch, 0o755); });
test.after(() => fs.rmSync(scratch, {recursive: true, force: true}));
const fixture = label => makeFixture(scratch, label);
const who = lines => lines.map(line => line.split(' ').slice(0, line.startsWith('run') ? 4 : 3).join(' '));
const unitVerbs = (verbs, before) => verbs().slice(before).filter(verb => ['restart', 'start', 'stop', 'daemon-reload'].includes(verb));

test('the unit bounds one start: TimeoutStartSec=90s, the same as the manager default, written out', () => {
  assert.equal(TIMEOUT_START, '90s');
  assert.match(unitText('/var/lib/agent/launch'), /\nExecCondition=\/var\/lib\/agent\/launch check\nExecStart=\/var\/lib\/agent\/launch run\nTimeoutStartSec=90s\n/u);
  // The launcher marks the release just before it runs its check revision, after every other refusal it can make itself.
  const text = launcherText('/var/lib/agent');
  const at = text.indexOf(': >"$b/' + CHECKING + '"'), check = text.indexOf('"$c" ||');
  assert.ok(at > 0 && check > at, 'the .checking marker comes just before the check runs');
  assert.ok(text.indexOf('cd -- "$DATA_DIR"') < at, 'after the release is resolved, verified and its environment read');
});

test('engine: a check killed at the start bound is CHECK_UNDECIDED: reconciled, not CHECK_REFUSED, and the previous release is not started', () => {
  const {root, deployment, prepare, verbs, logged, state, hang} = fixture('undecided');
  const a = prepare(deployment({version: 1}));
  a.activate(secrets('alpha'));
  const b = prepare(deployment({version: 2}));
  hang(b, 1);
  const before = verbs().length;
  let failure;
  assert.throws(() => b.activate(secrets('beta')), error => { failure = error; return error instanceof ActivationFailed; });
  assert.equal(failure.restored, false);
  assert.equal(failure.rollback_refused, true);
  assert.equal(failure.refusal, 'CHECK_UNDECIDED');
  assert.ok(failure.message.includes(CHECK_UNDECIDED), failure.message);
  assert.ok(!failure.message.includes(CHECK_REFUSED));
  // Reconciled after the stop: this activation's nonce, no admission of it, the check began and gave no verdict.
  assert.equal(failure.reconciled.nonce, fs.readFileSync(path.join(root, 'launch.nonce'), 'utf8').trim());
  assert.deepEqual({...failure.reconciled, nonce: null}, {nonce: null, admitted_release: null, admitted_nonce_matches: false,
    admitted_changed: true, launched: false, refused: false, checking: true, process: {active_state: 'failed', main_pid: '0'}, unit_stopped: true});
  assert.equal(fs.readlinkSync(path.join(root, 'current')), b.build, 'current still names the candidate');
  assert.equal(fs.existsSync(path.join(b.build, '.launched')), false);
  assert.equal(fs.existsSync(path.join(b.build, '.refused')), false);
  assert.equal(fs.existsSync(path.join(b.build, CHECKING)), true);
  assert.deepEqual(who(logged()).slice(2), ['check ' + short(b) + ' beta'], 'nothing of B ran, and A was not started again');
  assert.deepEqual(unitVerbs(verbs, before), ['restart', 'stop'], 'stopped once, and not started again');
  assert.equal(state(), 'inactive');
  assert.equal(fs.existsSync(path.join(root, 'launch.hold')), false, 'the decision is made: the operator may start it');
});

test('engine: a start that failed before the check began is still undone by pointer and restart (no .checking)', () => {
  const {tmp, root, deployment, prepare, logged} = fixture('before-check');
  const a = prepare(deployment({version: 1}));
  a.activate(secrets('alpha'));
  const b = prepare(deployment({version: 2}));
  const failStart = path.join(tmp, 'fail-start');
  fs.writeFileSync(failStart, '');
  const install = b._install.bind(b);
  b._install = (...args) => { if (args[2] === a.build) fs.rmSync(failStart, {force: true}); return install(...args); };
  assert.throws(() => b.activate(secrets('beta')), error => error instanceof ActivationFailed && error.restored && error.refusal === null);
  assert.equal(fs.existsSync(path.join(b.build, CHECKING)), false);
  assert.equal(fs.readlinkSync(path.join(root, 'current')), a.build);
  assert.deepEqual(who(logged()).slice(2), ['check ' + short(a) + ' alpha', 'run ' + short(a) + ' alpha alpha-token']);
});

// Another actor (an operator, the manager) restarts the installed unit once current names B, before the engine's own
// restart; then a step before the engine's nonce fails. A check of B began, so this is no failure before any check.
// `setups` run one before each such start (a later start can meet another check outcome); `fail` false lets the
// activation go on to its own restart instead.
const externalStart = (f, b, setups = [() => {}], fail = true) => {
  let raced = 0;
  const status = b._exclusive_status.bind(b);
  b._exclusive_status = (...args) => {
    if (!raced && fs.readlinkSync(path.join(f.root, 'current')) === b.build) {
      for (const setup of setups) { raced++; setup(); f.restart(); f.settle(); }
      if (fail) throw new DeployError('injected status failure');
    }
    return status(...args);
  };
  return () => raced;
};
/** The manager carries out the stop (with `effect`), and its reply to the engine is lost: the call fails. */
const loseStopReply = (dep, effect = true) => {
  const run = dep.runner;
  dep.runner = (argv, options) => {
    if (argv.at(-2) !== 'stop') return run(argv, options);
    if (effect) run(argv, options);
    throw new DeployError('injected: the stop reply was lost');
  };
};

test('engine: another start\'s check of B times out, then a step before the nonce fails: CHECK_UNDECIDED, reconciled, A is not restarted', () => {
  const f = fixture('external-undecided');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const b = f.prepare(f.deployment({version: 2}));
  f.hang(b, 1);
  const raced = externalStart(f, b), before = f.verbs().length;
  let failure;
  assert.throws(() => b.activate(secrets('beta')), error => { failure = error; return error instanceof ActivationFailed; });
  assert.equal(raced(), 1);
  assert.equal(failure.restored, false, failure.message);
  assert.equal(failure.refusal, 'CHECK_UNDECIDED', failure.message);
  assert.equal(failure.reconciled?.nonce, null, 'the engine issued no start');
  assert.equal(failure.reconciled.checking, true);
  assert.equal(failure.reconciled.unit_stopped, true);
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), b.build, 'current still names B');
  assert.deepEqual(who(f.logged()).slice(2), ['check ' + short(b) + ' beta'], 'A was not started again');
  assert.deepEqual(unitVerbs(f.verbs, before), ['restart', 'stop'], 'the other start, the engine\'s stop; nothing after');
  assert.equal(f.state(), 'inactive');
  assert.equal(fs.existsSync(path.join(f.root, 'launch.hold')), false);
});

test('engine: another start\'s check refuses B, then a step before the nonce fails: CHECK_REFUSED after the hold, stop and readback', () => {
  const f = fixture('external-refused');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const b = f.prepare(f.deployment({version: 2}));
  f.refuse(b);
  const raced = externalStart(f, b), before = f.verbs().length;
  let failure;
  assert.throws(() => b.activate(secrets('beta')), error => { failure = error; return error instanceof ActivationFailed; });
  assert.equal(raced(), 1);
  assert.equal(failure.restored, false, failure.message);
  assert.equal(failure.refusal, 'CHECK_REFUSED', failure.message);
  assert.ok(failure.reconciled, 'reconciled before the decision');
  assert.equal(failure.reconciled.nonce, null);
  assert.equal(failure.reconciled.refused, true);
  assert.equal(failure.reconciled.unit_stopped, true);
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), b.build);
  assert.deepEqual(who(f.logged()).slice(2), ['check ' + short(b) + ' beta'], 'nothing of B ran, A was not started again');
  assert.deepEqual(unitVerbs(f.verbs, before), ['restart', 'stop']);
  assert.equal(f.state(), 'inactive');
  assert.equal(fs.existsSync(path.join(f.root, 'launch.hold')), false);
});

// The verdict is the latest check's: an earlier refusal of B does not answer for a later check of B that gave none.
test('engine: two other starts, B refused, then B\'s check times out; a step before the nonce fails: CHECK_UNDECIDED, not the earlier refusal', () => {
  const f = fixture('external-refused-then-undecided');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const b = f.prepare(f.deployment({version: 2}));
  f.refuse(b);
  const raced = externalStart(f, b, [() => {}, () => { f.admit(b); f.hang(b, 1); }]), before = f.verbs().length;
  let failure;
  assert.throws(() => b.activate(secrets('beta')), error => { failure = error; return error instanceof ActivationFailed; });
  assert.equal(raced(), 2);
  assert.equal(failure.restored, false, failure.message);
  assert.equal(failure.refusal, 'CHECK_UNDECIDED', failure.message);
  assert.ok(!failure.message.includes(CHECK_REFUSED), failure.message);
  assert.equal(failure.reconciled.nonce, null);
  assert.equal(failure.reconciled.refused, false, 'the latest check gave no verdict');
  assert.equal(failure.reconciled.checking, true, 'a check of B began: it may have run');
  assert.equal(failure.reconciled.unit_stopped, true);
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), b.build);
  assert.deepEqual(who(f.logged()).slice(2), ['check ' + short(b) + ' beta', 'check ' + short(b) + ' beta'], 'A was not started again');
  assert.deepEqual(unitVerbs(f.verbs, before), ['restart', 'restart', 'stop']);
  assert.equal(fs.existsSync(path.join(f.root, 'launch.hold')), false);
});

test('engine: another start\'s check refuses B, then the engine\'s own restart of B times out: CHECK_UNDECIDED, not the earlier refusal', () => {
  const f = fixture('external-refused-own-undecided');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const b = f.prepare(f.deployment({version: 2}));
  f.refuse(b);
  const raced = externalStart(f, b, [() => {}], false), before = f.verbs().length;
  const install = b._install.bind(b);
  // After the other start and before the engine's own restart: B's next check never answers.
  b._install = (...args) => { const after = args[5]; args[5] = () => { after?.(); f.admit(b); f.hang(b, 1); }; return install(...args); };
  let failure;
  assert.throws(() => b.activate(secrets('beta')), error => { failure = error; return error instanceof ActivationFailed; });
  assert.equal(raced(), 1);
  assert.equal(failure.restored, false, failure.message);
  assert.equal(failure.refusal, 'CHECK_UNDECIDED', failure.message);
  assert.equal(failure.reconciled.nonce, fs.readFileSync(path.join(f.root, 'launch.nonce'), 'utf8').trim(), 'the engine issued the latest restart');
  assert.equal(failure.reconciled.refused, false);
  assert.equal(failure.reconciled.checking, true);
  assert.equal(failure.reconciled.process?.active_state, 'failed', 'the manager saw the start time out');
  assert.equal(failure.reconciled.unit_stopped, true);
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), b.build);
  assert.deepEqual(who(f.logged()).slice(2), ['check ' + short(b) + ' beta', 'check ' + short(b) + ' beta'], 'A was not started again');
  assert.deepEqual(unitVerbs(f.verbs, before), ['restart', 'restart', 'stop'], 'the other start, the engine\'s restart, its stop');
});

// The stop took effect and its reply was lost: the engine still reads the unit back, and decides as for a stop it saw.
for (const [label, setup, code, marker] of [['undecided', (f, b) => f.hang(b, 1), 'CHECK_UNDECIDED', 'checking'], ['refused', (f, b) => f.refuse(b), 'CHECK_REFUSED', 'refused']]) {
  test('engine: another start\'s check of B (' + label + '), a step before the nonce fails, the stop\'s reply is lost: read back, ' + code, () => {
    const f = fixture('external-lost-stop-' + label);
    const a = f.prepare(f.deployment({version: 1}));
    a.activate(secrets('alpha'));
    const b = f.prepare(f.deployment({version: 2}));
    setup(f, b);
    externalStart(f, b);
    loseStopReply(b);
    const before = f.verbs().length;
    let failure;
    assert.throws(() => b.activate(secrets('beta')), error => { failure = error; return error instanceof ActivationFailed; });
    assert.equal(failure.restored, false, failure.message);
    assert.equal(failure.refusal, code, failure.message);
    assert.equal(failure.reconciled?.[marker], true, 'reconciled after the stop');
    assert.equal(failure.reconciled.unit_stopped, true, 'the manager shows the unit stopped');
    assert.equal(fs.readlinkSync(path.join(f.root, 'current')), b.build);
    assert.deepEqual(unitVerbs(f.verbs, before), ['restart', 'stop']);
    assert.equal(f.state(), 'inactive');
    assert.equal(fs.existsSync(path.join(f.root, 'launch.hold')), false, 'decided: the hold goes');
  });
}

test('engine: a step before the nonce fails, no check of B began, and the stop\'s reply is lost: read back stopped, A restored and restarted', () => {
  const f = fixture('lost-stop-before-check');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const b = f.prepare(f.deployment({version: 2}));
  externalStart(f, b, []);
  loseStopReply(b);
  let failure;
  assert.throws(() => b.activate(secrets('beta')), error => { failure = error; return error instanceof ActivationFailed; });
  assert.equal(failure.restored, true, failure.message);
  assert.equal(failure.refusal, null);
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), a.build);
  assert.deepEqual(who(f.logged()).slice(2), ['check ' + short(a) + ' alpha', 'run ' + short(a) + ' alpha alpha-token'], 'A runs again');
  assert.equal(f.state(), 'active');
  assert.equal(fs.existsSync(path.join(f.root, 'launch.hold')), false);
});

test('engine: a stop whose effect cannot be proven keeps the hold and is a recovery failure, not a check verdict', () => {
  const f = fixture('external-stop-unproven');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const b = f.prepare(f.deployment({version: 2}));
  externalStart(f, b);
  loseStopReply(b, false);
  let failure;
  assert.throws(() => b.activate(secrets('beta')), error => { failure = error; return error instanceof ActivationFailed; });
  assert.equal(failure.restored, false, failure.message);
  assert.equal(failure.refusal, null, failure.message);
  assert.equal(failure.rollback_refused, false);
  assert.match(failure.message, /rollback recovery also failed/u);
  assert.equal(failure.reconciled?.launched, true, 'what was read back is reported');
  assert.equal(failure.reconciled.unit_stopped, false);
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), b.build);
  assert.equal(fs.existsSync(path.join(f.root, 'launch.hold')), true, 'held: nothing starts');
});

// The runner refuses the engine's restart of B before sending it (Kitchen's gate): no start was issued. With no check of
// B begun, A is restored and restarted; a check of B another start began meanwhile still holds the rollback.
for (const [label, other, restored, code] of [['alone', null, true, null], ['with another start of B', f => f.refuse(f.b), false, 'CHECK_REFUSED']]) {
  test('engine: the restart of B refused before it was sent (' + label + '): ' + (restored ? 'A restored and restarted' : code + ', A not restarted'), () => {
    const f = fixture('not-dispatched-' + label.replaceAll(' ', '-'));
    const a = f.prepare(f.deployment({version: 1}));
    a.activate(secrets('alpha'));
    const b = f.b = f.prepare(f.deployment({version: 2}));
    const run = b.runner;
    let refused = 0;
    b.runner = (argv, options) => {
      if (!refused && argv.at(-2) === 'restart' && fs.readlinkSync(path.join(f.root, 'current')) === b.build) {
        refused++;
        if (other) { other(f); f.restart(); f.settle(); }
        throw new NotDispatched('injected: the gate refused before the restart');
      }
      return run(argv, options);
    };
    let failure;
    assert.throws(() => b.activate(secrets('beta')), error => { failure = error; return error instanceof ActivationFailed; });
    assert.equal(refused, 1);
    assert.equal(failure.restored, restored, failure.message);
    assert.equal(failure.refusal, code, failure.message);
    assert.equal(fs.readlinkSync(path.join(f.root, 'current')), restored ? a.build : b.build);
    if (restored) {
      assert.deepEqual(who(f.logged()).slice(2), ['check ' + short(a) + ' alpha', 'run ' + short(a) + ' alpha alpha-token']);
      assert.equal(f.state(), 'active');
    } else {
      assert.equal(failure.reconciled.nonce, null, 'no start was issued');
      assert.equal(failure.reconciled.refused, true);
      assert.deepEqual(who(f.logged()).slice(2), ['check ' + short(b) + ' beta'], 'A was not started again');
    }
    assert.equal(fs.existsSync(path.join(f.root, 'launch.hold')), false);
  });
}

/**
 * The rename that writes `launch.nonce` fails (EIO) once, while current names `build`: the engine armed a nonce (and
 * its hold) and sent no restart. Returns the restore of fs.renameSync, which says how many renames it failed.
 */
const failNonceWrite = (f, build) => {
  const rename = fs.renameSync;
  let failed = 0;
  fs.renameSync = (from, to) => {
    if (!failed && String(to).endsWith('/launch.nonce') && fs.readlinkSync(path.join(f.root, 'current')) === build) {
      failed++;
      throw Object.assign(new Error('EIO: injected i/o error, rename'), {code: 'EIO', errno: -5, syscall: 'rename'});
    }
    return rename(from, to);
  };
  return () => { fs.renameSync = rename; return failed; };
};

/** The release's next run keeps serving (a live main process, as a Host has) until a stop kills it; later runs exit. */
const serveOnce = (f, dep) => {
  const flag = path.join(f.tmp, 'serve-' + path.basename(dep.build)), run = path.join(dep.build, 'run.sh');
  fs.writeFileSync(flag, '');
  fs.appendFileSync(run, 'if [ -e ' + flag + ' ]; then rm -f ' + flag + '; exec sleep 60; fi\n');
};

// Arming a nonce is not issuing a restart: with the nonce file not written, no restart of B was sent and no check of B
// began. A, stopped by the recovery, is restored and restarted; nothing reports a restart this activation issued.
test('engine: the nonce of B\'s restart cannot be written (armed, never sent): no restart of B, A restored and restarted', () => {
  const f = fixture('nonce-write-failed');
  const a = f.prepare(f.deployment({version: 1}));
  serveOnce(f, a);
  a.activate(secrets('alpha'));
  assert.notEqual(a._seen_process(new Map([['connectome-example.service', '']]))?.main_pid ?? '0', '0', 'A serves: a live main process');
  const b = f.prepare(f.deployment({version: 2}));
  const undo = failNonceWrite(f, b.build), before = f.verbs().length;
  let failure;
  try { assert.throws(() => b.activate(secrets('beta')), error => { failure = error; return error instanceof ActivationFailed; }); }
  finally { assert.equal(undo(), 1, 'the nonce write failed once'); }
  assert.equal(failure.restored, true, failure.message);
  assert.equal(failure.refusal, null, failure.message);
  assert.equal(failure.reconciled?.nonce ?? null, null, 'no restart was sent');
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), a.build);
  assert.deepEqual(unitVerbs(f.verbs, before), ['stop', 'restart'], 'no restart of B; A stopped by the recovery, then restarted');
  assert.deepEqual(who(f.logged()).slice(2), ['check ' + short(a) + ' alpha', 'run ' + short(a) + ' alpha alpha-token'], 'nothing of B ran; A runs again');
  for (const marker of ['.checking', '.launched', '.refused']) assert.equal(fs.existsSync(path.join(b.build, marker)), false, marker);
  assert.equal(f.state(), 'active');
  assert.equal(fs.existsSync(path.join(f.root, 'launch.hold')), false);
});

// The cold start of the deployed release (stopped, same release): no restart sent, whichever step before it failed.
// The receipt names no restart nonce; with no check begun, the unit is back where it was (stopped, current unchanged).
for (const [label, inject] of [
  ['the gate refuses the restart before sending it', (f, dep) => {
    const run = dep.runner;
    dep.runner = (argv, options) => {
      if (argv.at(-2) === 'restart') throw new NotDispatched('injected: the gate refused before the restart');
      return run(argv, options);
    };
    return () => 1;
  }],
  ['the nonce cannot be written', (f, dep) => failNonceWrite(f, dep.build)],
]) {
  test('engine: a cold start of the deployed release, ' + label + ': no restart nonce reported, back to stopped', () => {
    const f = fixture('cold-unsent-' + label.split(' ').slice(1, 3).join('-'));
    const a = f.prepare(f.deployment({version: 1}));
    a.activate(secrets('alpha'));
    const stopped = f.deployment({version: 1});
    stopped.runner([...stopped.systemctl, 'stop', 'connectome-example.service']);
    const again = f.deployment({version: 1}), undo = inject(f, again), before = f.verbs().length;
    let failure;
    try {
      assert.throws(() => again.activate(secrets('alpha'), undefined, {start_inactive: true, restore_inactive: true}),
        error => { failure = error; return error instanceof ActivationFailed; });
    } finally { assert.equal(undo(), 1); }
    assert.equal(failure.refusal, null, failure.message);
    assert.equal(failure.restored, true, failure.message);
    assert.ok(failure.reconciled, 'reconciled first');
    assert.equal(failure.reconciled.nonce, null, 'no restart was sent: no restart nonce');
    assert.equal(failure.reconciled.unit_stopped, true);
    assert.deepEqual(unitVerbs(f.verbs, before), ['daemon-reload', 'stop'], 'no restart');
    assert.deepEqual(who(f.logged()).slice(2), [], 'no check and no run');
    assert.equal(f.state(), 'inactive');
    assert.equal(fs.readlinkSync(path.join(f.root, 'current')), a.build);
    assert.equal(fs.existsSync(path.join(f.root, 'launch.hold')), false);
  });
}

// A stopped upgrade whose restart B's check refused. Before its stop the engine must show that the unit under that name
// is the candidate's (its fragment): here the manager shows another fragment. No stop is sent, and that failed proof is
// no lost stop reply: the hold stays, the recovery failed, and nothing is judged from the other unit's state.
for (const foreign of [false, true]) {
  test('engine: a stopped upgrade refused by B\'s check, ' + (foreign ? 'then the manager shows another fragment: no stop, the hold stays, a failed recovery'
    : 'the unit shown as the candidate\'s: stopped, read back, CHECK_REFUSED'), () => {
    const f = fixture('stopped-upgrade-' + (foreign ? 'foreign' : 'own'));
    const a = f.prepare(f.deployment({version: 1}));
    a.activate(secrets('alpha'));
    a.runner([...a.systemctl, 'stop', 'connectome-example.service']);
    const b = f.prepare(f.deployment({version: 2}));
    f.refuse(b);
    if (foreign) fs.writeFileSync(path.join(f.tmp, 'foreign-fragment-when'), path.join(b.build, '.refused'));
    const before = f.verbs().length;
    let failure;
    assert.throws(() => b.activate(secrets('beta'), undefined, {start_inactive: true, restore_inactive: true}),
      error => { failure = error; return error instanceof ActivationFailed; });
    assert.equal(failure.restored, false, failure.message);
    assert.deepEqual(who(f.logged()).slice(2), ['check ' + short(b) + ' beta'], 'nothing of B ran, and A was not started');
    assert.equal(fs.readlinkSync(path.join(f.root, 'current')), b.build);
    if (foreign) {
      assert.equal(failure.refusal, null, failure.message);
      assert.equal(failure.rollback_refused, false);
      assert.equal(failure.reconciled, null, 'nothing read back from another fragment');
      assert.match(failure.message, /rollback recovery also failed/u);
      assert.deepEqual(unitVerbs(f.verbs, before), ['restart'], 'no stop sent');
      assert.equal(fs.existsSync(path.join(f.root, 'launch.hold')), true, 'held: nothing starts');
    } else {
      assert.equal(failure.refusal, 'CHECK_REFUSED', failure.message);
      assert.equal(failure.reconciled.unit_stopped, true);
      assert.deepEqual(unitVerbs(f.verbs, before), ['restart', 'stop']);
      assert.equal(fs.existsSync(path.join(f.root, 'launch.hold')), false);
    }
  });
}

// The readback itself: the unit under the name must be the root's unit file. A stop sent (to the unit shown as the
// root's), then a manager that shows the name loaded from another fragment, proves nothing about the candidate: no
// verdict, the hold stays.
test('engine: a cold start refused by the check, then the name is shown from another fragment: not shown stopped, held, no verdict', () => {
  const f = fixture('cold-foreign-readback');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const stopped = f.deployment({version: 1});
  stopped.runner([...stopped.systemctl, 'stop', 'connectome-example.service']);
  f.refuse(a);
  const after = path.join(f.tmp, 'after-stop');
  fs.writeFileSync(path.join(f.tmp, 'foreign-fragment-when'), after);
  const again = f.deployment({version: 1}), run = again.runner;
  again.runner = (argv, options) => {
    const result = run(argv, options);
    if (argv.at(-2) === 'stop') fs.writeFileSync(after, '');
    return result;
  };
  const before = f.verbs().length;
  let failure;
  assert.throws(() => again.activate(secrets('alpha'), undefined, {start_inactive: true, restore_inactive: true}),
    error => { failure = error; return error instanceof ActivationFailed; });
  assert.deepEqual(unitVerbs(f.verbs, before), ['daemon-reload', 'restart', 'stop'], 'stopped once, the unit shown as the root\'s');
  assert.equal(failure.refusal, null, failure.message);
  assert.equal(failure.restored, false);
  assert.equal(failure.reconciled?.refused, true, 'what was read back is reported');
  assert.equal(failure.reconciled.unit_stopped, false, 'another fragment\'s state proves nothing');
  assert.equal(fs.existsSync(path.join(f.root, 'launch.hold')), true, 'held: nothing starts');
});

// The launcher an earlier Kitchen release wrote: the same, except that a check does not remove an earlier check's
// `.refused` as it begins. Exactly these bytes (pinned for one root) are the engine's former launcher.
const formerLauncher = root => launcherText(root).replace(' && rm -f -- "$b/.refused"', '');
const sha256 = text => crypto.createHash('sha256').update(text).digest('hex');
test('the former launcher is the one an earlier Kitchen release wrote, byte for byte; only the removal of .refused differs', () => {
  assert.equal(sha256(formerLauncher('/var/lib/agent')), '3506ffaa0e805dd8fa4ea7e6999e50943b6ff959a147f96ccd01663c6eb3c7da');
  assert.notEqual(formerLauncher('/var/lib/agent'), launcherText('/var/lib/agent'));
  assert.equal(stableLaunch.formerLauncherText?.('/var/lib/agent'), formerLauncher('/var/lib/agent'));
});

// First upgrade from the former launcher: current moves to B before the unit installation. Every check of B from then
// on must be the new launcher's, or an earlier refusal answers for a later check that gave no verdict.
test('engine: first upgrade from the former launcher: B refused, then B\'s check times out, a step after the pointer fails: CHECK_UNDECIDED', () => {
  const f = fixture('former-launcher-upgrade');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const launch = path.join(f.root, 'launch'), now = launcherText(f.root), former = formerLauncher(f.root);
  const manifestFile = path.join(f.root, 'state', 'ownership.json'), manifest = fs.readFileSync(manifestFile, 'utf8');
  assert.ok(manifest.includes(sha256(now)));
  fs.writeFileSync(launch, former); fs.writeFileSync(manifestFile, manifest.replace(sha256(now), sha256(former)));
  const b = f.prepare(f.deployment({version: 2}));
  f.refuse(b);
  let seen = null;
  const raced = externalStart(f, b, [() => { seen = fs.readFileSync(launch, 'utf8'); }, () => { f.admit(b); f.hang(b, 1); }]);
  let failure;
  assert.throws(() => b.activate(secrets('beta')), error => { failure = error; return error instanceof ActivationFailed; });
  assert.equal(raced(), 2);
  assert.equal(failure.restored, false, failure.message);
  assert.equal(failure.refusal, 'CHECK_UNDECIDED', failure.message);
  assert.equal(failure.reconciled.refused, false, 'the latest check gave no verdict');
  assert.equal(seen, now, 'the launcher is the new one once current names B');
  assert.equal(failure.reconciled.checking, true);
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), b.build);
  assert.deepEqual(who(f.logged()).slice(2), ['check ' + short(b) + ' beta', 'check ' + short(b) + ' beta'], 'A was not started again');
  assert.equal(fs.readFileSync(launch, 'utf8'), now);
  assert.ok(fs.readFileSync(manifestFile, 'utf8').includes(sha256(now)), 'and recorded');
});

/** As an earlier Kitchen release left a root: its launcher's bytes on disk, and recorded as owned. */
const installFormerLauncher = f => {
  const launch = path.join(f.root, 'launch'), manifestFile = path.join(f.root, 'state', 'ownership.json');
  fs.writeFileSync(launch, formerLauncher(f.root));
  fs.writeFileSync(manifestFile, fs.readFileSync(manifestFile, 'utf8').replace(sha256(launcherText(f.root)), sha256(formerLauncher(f.root))));
};
/**
 * The rename that saves the ownership record fails (EIO) while the new launcher is on disk, `times` times (Infinity:
 * every time): the launcher was written, its record not saved. Returns the restore, which says how many it failed.
 */
const failRecordSave = (f, times = 1) => {
  const rename = fs.renameSync, manifestFile = path.join(f.root, 'state', 'ownership.json'), launch = path.join(f.root, 'launch');
  let failed = 0;
  fs.renameSync = (from, to) => {
    if (failed < times && String(to) === manifestFile && fs.readFileSync(launch, 'utf8') === launcherText(f.root)) {
      failed++;
      throw Object.assign(new Error('EIO: injected i/o error, rename'), {code: 'EIO', errno: -5, syscall: 'rename'});
    }
    return rename(from, to);
  };
  return () => { fs.renameSync = rename; return failed; };
};
/** Which launcher the ownership record on disk holds: the new one's digest, the former one's. */
const recordedLauncher = f => {
  const manifest = fs.readFileSync(path.join(f.root, 'state', 'ownership.json'), 'utf8');
  return {now: manifest.includes(sha256(launcherText(f.root))), former: manifest.includes(sha256(formerLauncher(f.root)))};
};
/**
 * A hold that refuses every start: `launch.hold` is there and not armed for the nonce `launch.nonce` names; and an
 * external restart (an operator's, Restart=) runs nothing, neither a check nor a run.
 */
const assertBlocked = (f, label) => {
  const hold = path.join(f.root, 'launch.hold'), nonce = path.join(f.root, 'launch.nonce');
  assert.equal(fs.existsSync(hold), true, label + ': the hold is there');
  if (fs.existsSync(nonce)) assert.ok(!fs.readFileSync(hold, 'utf8').startsWith(fs.readFileSync(nonce, 'utf8')), label + ': the hold is not armed for the last nonce');
  const seen = f.logged().length;
  f.restart();
  assert.deepEqual(f.logged().slice(seen), [], label + ': an external start runs nothing');
};

// A save of the ownership record that fails after its file was written leaves the record on disk behind the file, and
// a later put of the same bytes saves nothing. A rollback is reported restored only once the record is persisted and
// read back: the root stays the engine's (the next activation loads it), whether the activation is an upgrade or a
// start of the deployed release that only replaces the former launcher.
for (const upgrade of [true, false]) {
  test('engine: ' + (upgrade ? 'first upgrade from the former launcher' : 'a start of the deployed release that replaces the former launcher')
    + ', the record\'s save fails once after the new launcher is written: restored with the record persisted, and the next activation goes through', () => {
    const f = fixture('former-launcher-record-' + (upgrade ? 'upgrade' : 'same'));
    const a = f.prepare(f.deployment({version: 1}));
    a.activate(secrets('alpha'));
    installFormerLauncher(f);
    const next = upgrade ? f.prepare(f.deployment({version: 2})) : f.deployment({version: 1}), value = upgrade ? 'beta' : 'alpha';
    const undo = failRecordSave(f);
    let failure;
    try { assert.throws(() => next.activate(secrets(value)), error => { failure = error; return error instanceof ActivationFailed; }); }
    finally { assert.equal(undo(), 1, 'one save of the record failed'); }
    assert.equal(failure.restored, true, failure.message);
    assert.equal(failure.refusal, null, failure.message);
    assert.equal(fs.readlinkSync(path.join(f.root, 'current')), a.build);
    assert.equal(fs.readFileSync(path.join(f.root, 'launch'), 'utf8'), launcherText(f.root), 'the new launcher stays');
    assert.deepEqual(recordedLauncher(f), {now: true, former: false}, 'and the record on disk holds it');
    assert.equal(f.state(), 'active');
    assert.equal(fs.existsSync(path.join(f.root, 'launch.hold')), false);
    f.deployment({version: upgrade ? 2 : 1}).activate(secrets(value));
    assert.equal(fs.readlinkSync(path.join(f.root, 'current')), upgrade ? next.build : a.build, 'the root is still the engine\'s');
  });
}

// The record cannot be saved at all: the restore is not confirmed. Nothing is reported restored over a record that does
// not hold the files; the previous release is not restarted, and the hold refuses every start.
test('engine: first upgrade from the former launcher, the ownership record cannot be saved at all: not restored, the hold stays, nothing starts', () => {
  const f = fixture('former-launcher-record-lost');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  installFormerLauncher(f);
  const b = f.prepare(f.deployment({version: 2}));
  const undo = failRecordSave(f, Infinity), before = f.verbs().length;
  let failure, failed;
  try { assert.throws(() => b.activate(secrets('beta')), error => { failure = error; return error instanceof ActivationFailed; }); }
  finally { failed = undo(); }
  assert.equal(failure.restored, false, failure.message);
  assert.equal(failure.refusal, null, failure.message);
  assert.match(failure.message, /rollback recovery also failed/u);
  assert.ok(failed >= 2, 'the put and the rollback\'s save both failed');
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), a.build);
  assert.deepEqual(recordedLauncher(f), {now: false, former: true}, 'the record on disk is still the former one');
  assert.deepEqual(unitVerbs(f.verbs, before), ['stop'], 'stopped by the recovery; A not restarted over that record');
  assert.equal(f.state(), 'inactive');
  assertBlocked(f, 'record not saved');
});

// A running upgrade whose restart of B was refused before it was sent (Kitchen's gate). Before the recovery's stop the
// engine must show what the manager loaded under the name: another fragment here. No stop is sent (the file on disk
// proves nothing about the unit the manager loaded): a failed recovery, the hold stays, nothing is read back from it.
test('engine: a running upgrade, B\'s restart refused before it was sent, then the manager shows another fragment: no stop, a failed recovery, the hold stays', () => {
  const f = fixture('running-foreign');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const b = f.prepare(f.deployment({version: 2}));
  fs.writeFileSync(path.join(f.tmp, 'foreign-fragment-when'), path.join(f.root, 'launch.hold'));
  const run = b.runner;
  let refused = 0;
  b.runner = (argv, options) => {
    if (argv.at(-2) === 'restart' && fs.readlinkSync(path.join(f.root, 'current')) === b.build) {
      refused++;
      throw new NotDispatched('injected: the gate refused before the restart');
    }
    return run(argv, options);
  };
  const before = f.verbs().length;
  let failure;
  assert.throws(() => b.activate(secrets('beta')), error => { failure = error; return error instanceof ActivationFailed; });
  assert.deepEqual(unitVerbs(f.verbs, before), [], 'no stop sent, nothing started');
  assert.equal(refused, 1, 'B\'s restart was refused before it was sent');
  assert.equal(failure.restored, false, failure.message);
  assert.equal(failure.refusal, null, failure.message);
  assert.equal(failure.reconciled, null, 'nothing read back from another fragment');
  assert.match(failure.message, /rollback recovery also failed/u);
  assert.equal(f.state(), 'active', 'the unit under the name was left as it was');
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), b.build);
  assertBlocked(f, 'foreign fragment');
});

// A first install whose nonce cannot be written (no restart sent): the recovery stops the root's unit (shown as the
// root's), removes current, and then takes the install back (_install with no units), which stops the unit again. That
// second stop needs its own proof, right before it: the earlier one says nothing about what the manager loaded since.
// With another fragment loaded under the name by then (a same-name unit, running), no stop is sent: a failed recovery,
// the hold stays. Without one, the install is taken back as before (stopped again, files removed, reloaded).
for (const foreign of [false, true]) {
  test('engine: a first install whose nonce cannot be written, ' + (foreign
    ? 'then the manager shows another fragment once current is removed: no second stop, a failed recovery, the hold stays'
    : 'taken back: stopped (shown as the root\'s each time), current and the unit removed'), () => {
    const f = fixture('first-install-' + (foreign ? 'foreign' : 'own'));
    const a = f.prepare(f.deployment({version: 1}));
    const undo = failNonceWrite(f, a.build), remove = a._remove.bind(a), states = path.join(f.tmp, 'states.json');
    let injected = 0;
    a._remove = (target, ...rest) => {
      const result = remove(target, ...rest);
      if (foreign && target === path.join(f.root, 'current')) {
        injected++;
        fs.writeFileSync(path.join(f.tmp, 'foreign-fragment-when'), path.join(f.root, 'launch.hold'));
        fs.writeFileSync(states, JSON.stringify({...JSON.parse(fs.readFileSync(states, 'utf8')), [UNIT]: {state: 'active'}}));
      }
      return result;
    };
    const before = f.verbs().length;
    let failure;
    try { assert.throws(() => a.activate(secrets('alpha')), error => { failure = error; return error instanceof ActivationFailed; }); }
    finally { assert.equal(undo(), 1, 'the nonce write failed once'); }
    assert.equal(injected, foreign ? 1 : 0);
    assert.equal(failure.refusal, null, failure.message);
    assert.equal(failure.reconciled?.nonce ?? null, null, 'no restart was sent');
    assert.equal(fs.existsSync(path.join(f.root, 'current')), false, 'current removed');
    assert.deepEqual(who(f.logged()), [], 'nothing checked or ran');
    if (foreign) {
      assert.deepEqual(unitVerbs(f.verbs, before), ['daemon-reload', 'stop'], 'the root\'s unit stopped once; no stop to the other fragment');
      assert.equal(f.state(), 'active', 'the unit under the name was left as it was');
      assert.equal(failure.restored, false, failure.message);
      assert.match(failure.message, /rollback recovery also failed/u);
      assert.equal(fs.existsSync(path.join(f.units, UNIT)), true, 'not taken back: the unit file stays');
      fs.rmSync(path.join(f.tmp, 'foreign-fragment-when'));
      assertBlocked(f, 'foreign fragment');
    } else {
      assert.deepEqual(unitVerbs(f.verbs, before), ['daemon-reload', 'stop', 'stop', 'daemon-reload'], 'as before: stopped, stopped again, reloaded');
      assert.equal(f.state(), 'inactive');
      assert.equal(failure.restored, true, failure.message);
      assert.equal(fs.existsSync(path.join(f.units, UNIT)), false, 'the unit file removed');
      assert.equal(fs.existsSync(path.join(f.root, 'launch.hold')), false);
    }
  });
}

// A cold start of the deployed release whose restart Kitchen's gate refused before sending it: the manager shows
// another fragment under the name (a same-name unit, running). Before the recovery's stop the engine must show what the
// manager loaded, as for an upgrade: not the root's unit file, so no stop is sent. That is no lost stop reply but a
// failed recovery: nothing is read back from the other unit, the hold stays, nothing starts.
test('engine: a cold start of the deployed release, the restart refused before it was sent, then the manager shows another fragment: no stop, a failed recovery, the hold stays', () => {
  const f = fixture('cold-foreign');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const stopped = f.deployment({version: 1});
  stopped.runner([...stopped.systemctl, 'stop', 'connectome-example.service']);
  fs.writeFileSync(path.join(f.tmp, 'foreign-fragment-when'), path.join(f.root, 'launch.hold'));
  const again = f.deployment({version: 1}), run = again.runner, states = path.join(f.tmp, 'states.json');
  let refused = 0;
  again.runner = (argv, options) => {
    if (argv.at(-2) === 'restart') {
      refused++;
      // The other unit under the name is running.
      fs.writeFileSync(states, JSON.stringify({...JSON.parse(fs.readFileSync(states, 'utf8')), 'connectome-example.service': {state: 'active'}}));
      throw new NotDispatched('injected: the gate refused before the restart');
    }
    return run(argv, options);
  };
  const before = f.verbs().length;
  let failure;
  assert.throws(() => again.activate(secrets('alpha'), undefined, {start_inactive: true, restore_inactive: true}),
    error => { failure = error; return error instanceof ActivationFailed; });
  assert.equal(refused, 1, 'the restart was refused before it was sent');
  assert.deepEqual(unitVerbs(f.verbs, before), ['daemon-reload'], 'no stop sent, nothing started');
  assert.equal(f.state(), 'active', 'the unit under the name was left as it was');
  assert.equal(failure.restored, false, failure.message);
  assert.equal(failure.refusal, null, failure.message);
  assert.equal(failure.reconciled, null, 'nothing read back from another fragment');
  assert.match(failure.message, /rollback recovery also failed/u);
  assert.deepEqual(who(f.logged()).slice(2), [], 'no check and no run');
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), a.build);
  assertBlocked(f, 'foreign fragment');
});

// B's nonce cannot be written (no restart of B), the recovery stops the unit and moves current back to A, and then the
// restart of A that restores it fails: refused before it was sent, or sent and failed before A's check ran. The restore
// had armed a hold for A's nonce; a failed recovery must leave a hold that refuses every start, read back, not that.
for (const [label, inject] of [
  ['refused before it was sent', (f, b, a) => {
    const run = b.runner;
    let refused = 0;
    b.runner = (argv, options) => {
      if (argv.at(-2) === 'restart' && fs.readlinkSync(path.join(f.root, 'current')) === a.build) {
        refused++;
        throw new NotDispatched('injected: the gate refused before the restart');
      }
      return run(argv, options);
    };
    return () => refused;
  }],
  ['sent and failed before A\'s check ran', f => {
    const failStart = path.join(f.tmp, 'fail-start');
    fs.writeFileSync(failStart, '');
    return () => { fs.rmSync(failStart); return 1; };
  }],
]) {
  test('engine: B\'s nonce cannot be written, then the restart of A that restores it fails (' + label + '): not restored, a plain hold refuses every start', () => {
    const f = fixture('rollback-restart-failed-' + label.split(' ')[0]);
    const a = f.prepare(f.deployment({version: 1}));
    a.activate(secrets('alpha'));
    const b = f.prepare(f.deployment({version: 2}));
    const undoNonce = failNonceWrite(f, b.build), undo = inject(f, b, a), before = f.verbs().length;
    let failure;
    try { assert.throws(() => b.activate(secrets('beta')), error => { failure = error; return error instanceof ActivationFailed; }); }
    finally { assert.equal(undoNonce(), 1, 'B\'s nonce write failed'); assert.equal(undo(), 1, 'A\'s restart failed'); }
    assert.equal(failure.restored, false, failure.message);
    assert.equal(failure.refusal, null, failure.message);
    assert.match(failure.message, /rollback recovery also failed/u);
    assert.ok(!failure.message.includes(HOLD_STATES.none), 'the hold was set');
    assert.equal(fs.readlinkSync(path.join(f.root, 'current')), a.build);
    assert.ok(unitVerbs(f.verbs, before).includes('stop'), 'stopped by the recovery');
    assert.deepEqual(who(f.logged()).slice(2), [], 'nothing of B or A ran');
    assertBlocked(f, label);
  });
}

// The same failed restore of A, and no hold can be set again: the report says so (HOLD_STATES.none), never "held".
test('engine: the restore of A fails and no hold can be set again: the failed recovery says the hold is NOT set', () => {
  const f = fixture('rollback-restart-unheld');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const b = f.prepare(f.deployment({version: 2}));
  const undoNonce = failNonceWrite(f, b.build), run = b.runner, hold = b._hold.bind(b);
  b.runner = (argv, options) => {
    if (argv.at(-2) === 'restart' && fs.readlinkSync(path.join(f.root, 'current')) === a.build) throw new NotDispatched('injected');
    return run(argv, options);
  };
  let holds = 0;
  b._hold = builds => ++holds === 1 ? hold(builds) : {held: false, hold: null};
  let failure;
  try { assert.throws(() => b.activate(secrets('beta')), error => { failure = error; return error instanceof ActivationFailed; }); }
  finally { assert.equal(undoNonce(), 1); }
  assert.equal(failure.restored, false, failure.message);
  assert.ok(failure.message.includes(HOLD_STATES.none), failure.message);
  assert.equal(holds, 2, 'the recovery\'s hold, then the hold set again after the failed restore');
});

test('engine: another start admits and runs B, then a step before the nonce fails: ROLLBACK_REFUSED, which does not say the activation issued it', () => {
  const f = fixture('external-admitted');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const b = f.prepare(f.deployment({version: 2}));
  externalStart(f, b);
  let failure;
  assert.throws(() => b.activate(secrets('beta')), error => { failure = error; return error instanceof ActivationFailed; });
  assert.equal(failure.refusal, 'ROLLBACK_REFUSED', failure.message);
  assert.equal(failure.reconciled.nonce, null);
  assert.equal(failure.reconciled.launched, true);
  assert.ok(failure.message.includes(ROLLBACK_REFUSED));
  assert.ok(!ROLLBACK_REFUSED.includes('a start this activation issued'), 'no claim that the activation issued it');
  assert.match(ROLLBACK_REFUSED, /or another start once current named the release/u);
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), b.build);
  assert.deepEqual(who(f.logged()).slice(2), ['check ' + short(b) + ' beta', 'run ' + short(b) + ' beta beta-token']);
});

test('engine: a stopped start of the deployed release whose check is killed at the bound is CHECK_UNDECIDED too', () => {
  const {root, deployment, prepare, logged, state, hang} = fixture('undecided-stopped');
  const a = prepare(deployment({version: 1}));
  a.activate(secrets('alpha'));
  const stopped = deployment({version: 1});
  stopped.runner([...stopped.systemctl, 'stop', 'connectome-example.service']);
  hang(a, 1);
  const again = deployment({version: 1});
  let failure;
  assert.throws(() => again.activate(secrets('alpha'), undefined, {start_inactive: true, restore_inactive: true}), error => { failure = error; return error instanceof ActivationFailed; });
  assert.equal(failure.refusal, 'CHECK_UNDECIDED', failure.message);
  assert.equal(state(), 'inactive');
  assert.equal(fs.readlinkSync(path.join(root, 'current')), a.build);
  assert.deepEqual(who(logged()).slice(2), ['check ' + short(a) + ' alpha']);
});

test('engine: every activation not rolled back by design carries its fixed code', () => {
  assert.deepEqual(Object.keys(LAUNCH_REFUSALS), ['CHECK_REFUSED', 'ROLLBACK_REFUSED', 'FRESH_CHECK_FAILED', 'CHECK_UNDECIDED']);
  const {tmp, deployment, prepare, refuse} = fixture('codes');
  const a = prepare(deployment({version: 1}));
  a.activate(secrets('alpha'));
  const b = prepare(deployment({version: 2}));
  refuse(b);
  assert.throws(() => b.activate(secrets('beta')), error => error instanceof ActivationFailed && error.refusal === 'CHECK_REFUSED'
    && error.reconciled?.refused === true && error.reconciled.admitted_nonce_matches === false && error.reconciled.process?.main_pid === '0');
  const c = prepare(deployment({version: 3}));
  fs.writeFileSync(path.join(tmp, 'fail-health'), '');
  assert.throws(() => c.activate(secrets('gamma')), error => error instanceof ActivationFailed && error.refusal === 'ROLLBACK_REFUSED'
    && error.message.includes(ROLLBACK_REFUSED) && error.reconciled?.launched === true);
});

// A restart that times out after it may have launched something. The timeout is
// injected at the runner (the job ran; the call then fails, as `systemctl restart` cut off by a timeout would). Before
// anything is decided the engine reconciles: this activation's nonce, admitted, the candidate's markers, the unit's
// process before its stop and its end. It never restarts A on its own.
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
const point = (root, build) => { fs.symlinkSync(build, path.join(root, 'current.flip')); fs.renameSync(path.join(root, 'current.flip'), path.join(root, 'current')); };

test('engine: a restart that times out after B ran is reconciled (nonce, admitted, process) before ROLLBACK_REFUSED; A is not started', () => {
  const {root, deployment, prepare, verbs, logged, state} = fixture('timeout-after-run');
  const a = prepare(deployment({version: 1}));
  a.activate(secrets('alpha'));
  const b = prepare(deployment({version: 2}));
  timedOut(b);
  const before = verbs().length;
  let failure;
  assert.throws(() => b.activate(secrets('beta')), error => { failure = error; return error instanceof ActivationFailed; });
  assert.equal(failure.restored, false);
  assert.equal(failure.refusal, 'ROLLBACK_REFUSED', failure.message);
  const found = failure.reconciled;
  assert.ok(found, 'reconciled before the decision');
  assert.equal(found.nonce, fs.readFileSync(path.join(root, 'launch.nonce'), 'utf8').trim());
  assert.equal(found.admitted_release, b.build);
  assert.equal(found.admitted_nonce_matches, true, 'B was admitted by the restart this activation issued');
  assert.equal(found.launched, true);
  assert.notEqual(found.process, null, 'the manager\'s view of the process before the stop');
  assert.equal(found.unit_stopped, true);
  assert.deepEqual(unitVerbs(verbs, before), ['restart', 'stop'], 'stopped, and nothing started again');
  assert.deepEqual(who(logged()).slice(2), ['check ' + short(b) + ' beta', 'run ' + short(b) + ' beta beta-token'], 'A was not started again');
  assert.equal(state(), 'inactive');
  assert.equal(fs.readlinkSync(path.join(root, 'current')), b.build, 'current is left as it is');
  assert.equal(fs.existsSync(path.join(root, 'launch.hold')), false);
});

test('engine: current moved to A for the check and run and back to B before the timeout: reconciled, A is not restarted', () => {
  const {root, deployment, prepare, verbs, logged, state} = fixture('timeout-flipped');
  const a = prepare(deployment({version: 1}));
  a.activate(secrets('alpha'));
  const b = prepare(deployment({version: 2}));
  timedOut(b, () => point(root, a.build), () => point(root, b.build));
  const before = verbs().length;
  let failure;
  assert.throws(() => b.activate(secrets('beta')), error => { failure = error; return error instanceof ActivationFailed; });
  assert.equal(failure.restored, false, failure.message);
  assert.equal(failure.refusal, 'ROLLBACK_REFUSED', failure.message);
  const found = failure.reconciled;
  assert.equal(found.admitted_release, a.build, 'the reconciliation says what ran: A, admitted by this activation\'s restart');
  assert.equal(found.admitted_nonce_matches, true);
  assert.equal(found.launched, false, 'nothing of B ran');
  assert.equal(found.checking, false);
  assert.equal(found.unit_stopped, true);
  // A ran once, by the restart this activation issued while current named A; the recovery started nothing.
  assert.deepEqual(who(logged()).slice(2), ['check ' + short(a) + ' alpha', 'run ' + short(a) + ' alpha alpha-token']);
  assert.deepEqual(unitVerbs(verbs, before), ['restart', 'stop'], 'no restart of A after the stop');
  assert.equal(state(), 'inactive');
  assert.equal(fs.readlinkSync(path.join(root, 'current')), b.build, 'current is left as it is');
});

// The cold start of the deployed release (stopped, same release). The Host ran, then the restart call failed as a
// timeout would: reconciled and refused, never reported as "previous deployment restored".
test('engine: a cold start of the deployed release whose restart times out after the Host ran is reconciled, ROLLBACK_REFUSED, never "restored"', () => {
  const {root, deployment, prepare, verbs, logged, state} = fixture('timeout-cold');
  const a = prepare(deployment({version: 1}));
  a.activate(secrets('alpha'));
  const stopped = deployment({version: 1});
  stopped.runner([...stopped.systemctl, 'stop', 'connectome-example.service']);
  const again = deployment({version: 1});
  timedOut(again);
  const before = verbs().length;
  let failure;
  assert.throws(() => again.activate(secrets('alpha'), undefined, {start_inactive: true, restore_inactive: true}), error => { failure = error; return error instanceof ActivationFailed; });
  assert.equal(failure.restored, false, failure.message);
  assert.ok(!failure.message.includes('previous deployment restored'), failure.message);
  assert.equal(failure.refusal, 'ROLLBACK_REFUSED', failure.message);
  const found = failure.reconciled;
  assert.ok(found, 'reconciled before the decision');
  assert.equal(found.nonce, fs.readFileSync(path.join(root, 'launch.nonce'), 'utf8').trim());
  assert.equal(found.admitted_release, a.build);
  assert.equal(found.admitted_nonce_matches, true);
  assert.equal(found.launched, true);
  assert.equal(found.unit_stopped, true);
  assert.deepEqual(unitVerbs(verbs, before), ['daemon-reload', 'restart', 'stop'], 'stopped, and nothing started again');
  assert.deepEqual(who(logged()).slice(2), ['check ' + short(a) + ' alpha', 'run ' + short(a) + ' alpha alpha-token'], 'A ran once, by this restart');
  assert.equal(state(), 'inactive');
  assert.equal(fs.readlinkSync(path.join(root, 'current')), a.build);
  assert.equal(fs.existsSync(path.join(root, 'launch.hold')), false);
});

test('engine: a cold start that failed before any check began is reconciled first; only then is it reported as back to stopped', () => {
  const {tmp, root, deployment, prepare, verbs, logged, state} = fixture('cold-before-check');
  const a = prepare(deployment({version: 1}));
  a.activate(secrets('alpha'));
  const stopped = deployment({version: 1});
  stopped.runner([...stopped.systemctl, 'stop', 'connectome-example.service']);
  fs.writeFileSync(path.join(tmp, 'fail-start'), '');
  const before = verbs().length;
  let failure;
  assert.throws(() => deployment({version: 1}).activate(secrets('alpha'), undefined, {start_inactive: true, restore_inactive: true}),
    error => { failure = error; return error instanceof ActivationFailed; });
  fs.rmSync(path.join(tmp, 'fail-start'), {force: true});
  assert.equal(failure.refusal, null, failure.message);
  assert.equal(failure.restored, true);
  assert.deepEqual({...failure.reconciled, nonce: null}, {nonce: null, admitted_release: a.build, admitted_nonce_matches: false,
    admitted_changed: false, launched: false, refused: false, checking: false, process: {active_state: 'failed', main_pid: '0'}, unit_stopped: true});
  assert.deepEqual(unitVerbs(verbs, before), ['daemon-reload', 'restart', 'stop']);
  assert.deepEqual(who(logged()).slice(2), [], 'no check and no run');
  assert.equal(state(), 'inactive');
  assert.equal(fs.readlinkSync(path.join(root, 'current')), a.build);
});

test('engine: prepare never discards the release admitted names, even an unprepared directory a run may still read', () => {
  const {root, deployment, prepare} = fixture('admitted-kept');
  const a = prepare(deployment({version: 1}));
  a.activate(secrets('alpha'));
  // The oracle's cook stub fails once and leaves an owned, incomplete build: the one directory prepare may discard.
  fs.writeFileSync(path.join(root, 'cook-fail-once'), '');
  assert.throws(() => deployment({version: 2}).prepare());
  const b = deployment({version: 2});
  assert.equal(fs.readFileSync(path.join(b.build, 'partial'), 'utf8'), 'incomplete');
  // A record naming B (as a run would read it): prepare must not rmtree it.
  fs.writeFileSync(path.join(root, 'admitted'), b.build + '\n' + 'f'.repeat(64) + '\n' + '0'.repeat(32) + '\n', {mode: 0o600});
  assert.throws(() => b.prepare(), /refusing to rebuild the admitted release/u);
  assert.equal(fs.readFileSync(path.join(b.build, 'partial'), 'utf8'), 'incomplete');
  fs.writeFileSync(path.join(root, 'admitted'), a.build + '\n' + 'f'.repeat(64) + '\n' + '0'.repeat(32) + '\n', {mode: 0o600});
  deployment({version: 2}).prepare();
  assert.equal(fs.existsSync(path.join(b.build, 'partial')), false, 'not admitted: the incomplete build is made again');
});

test('a unit made from Cook\'s export passes Cook\'s run.sh arguments (--headless): the Host serves, not batch mode', () => {
  assert.deepEqual(COOK_RUN_ARGS, ['--headless']);
  assert.match(unitText('/var/lib/agent/launch', COOK_RUN_ARGS), /\nExecCondition=\/var\/lib\/agent\/launch check\nExecStart=\/var\/lib\/agent\/launch run --headless\n/u);
  assert.throws(() => unitText('/var/lib/agent/launch', ['--a b']), /plain words only/u);
  // run passes its arguments after the mode on to run.sh; check runs no run.sh.
  const text = launcherText('/var/lib/agent');
  assert.match(text, /\nmode=\$1\nshift\n/u);
  assert.ok(text.endsWith('\nexec "$b/run.sh" "$@"\n'));
  // Cook's unit (33ca463 src/host-unit.ts:38) is read for exactly its ExecStart; anything else is not started the same way.
  const build = '/r/builds/' + 'a'.repeat(64);
  const cook = '[Service]\nType=simple\nWorkingDirectory=/s\nExecStart=/bin/bash "' + build + '/run.sh" --headless\nRestart=on-failure\n';
  assert.deepEqual(cookRunArgs(cook, build), ['--headless']);
  assert.equal(cookRunArgs(cook.replace(' --headless', ''), build), null, 'batch mode');
  assert.equal(cookRunArgs(cook.replace('/bin/bash "' + build + '/run.sh"', build + '/run.sh'), build), null);
  assert.equal(cookRunArgs(cook.replace(build, '/r/builds/' + 'b'.repeat(64)), build), null, 'another build');
  assert.equal(cookRunArgs(cook + 'ExecStart=/bin/true\n', build), null, 'two ExecStart lines');
});

// A build-bound deployment can unset these five names with a drop-in of its own; a stable unit without
// UnsetEnvironment= would let the manager's environment deliver the overlay variable to the Host and have bash source
// BASH_ENV before run.sh. The stable unit unsets them for every process it starts.
test('the stable unit keeps the overlay variable and bash\'s startup names away from the launcher, run.sh and the Host', () => {
  const unset = '\nUnsetEnvironment=MCPL_AGENT_OVERLAY_FILE BASH_ENV SHELLOPTS BASHOPTS PS4\n';
  for (const text of [unitText('/var/lib/agent/launch'), unitText('/var/lib/agent/launch', COOK_RUN_ARGS)]) {
    const service = text.slice(text.indexOf('[Service]\n'), text.indexOf('[Install]\n'));
    assert.ok(service.includes(unset), 'in [Service], before ExecCondition: ' + text);
    assert.equal(text.split('\nUnsetEnvironment=').length, 2, 'once');
  }
});

test('a stable unit an earlier Kitchen release installed (no UnsetEnvironment) is the engine\'s own: the next activation rewrites it and reloads', () => {
  const {root, units, deployment, prepare, verbs} = fixture('unset-upgrade');
  const a = prepare(deployment({version: 1}));
  a.activate(secrets('alpha'));
  const unit = path.join(units, 'connectome-example.service'), launch = path.join(root, 'launch');
  const now = unitText(launch), old = now.replace(/\nUnsetEnvironment=[^\n]*/u, '');
  assert.notEqual(old, now);
  // As that earlier release left it: the unit file with its bytes, and the ownership record of those bytes.
  const manifestFile = path.join(root, 'state', 'ownership.json'), manifest = fs.readFileSync(manifestFile, 'utf8');
  const sha = text => crypto.createHash('sha256').update(text).digest('hex');
  assert.ok(manifest.includes(sha(now)));
  fs.writeFileSync(unit, old); fs.writeFileSync(manifestFile, manifest.replace(sha(now), sha(old)));
  const before = verbs().length;
  const b = prepare(deployment({version: 2}));
  b.activate(secrets('beta'));
  assert.equal(fs.readFileSync(unit, 'utf8'), now, 'rewritten with the line');
  assert.ok(fs.readFileSync(manifestFile, 'utf8').includes(sha(now)), 'and recorded');
  assert.deepEqual(unitVerbs(verbs, before), ['daemon-reload', 'restart']);
});

// A secret name the unit unsets would come back through secrets.env, which the launcher sources with
// `set -a` after systemd's UnsetEnvironment= (a connector token named BASHOPTS reached the Host). The engine refuses
// such a name for a stable release before it plans, writes or reads secrets.env: an already-prepared release included.
test('engine: a direct or file secret under a name the stable unit unsets is refused before secrets.env', () => {
  const {root, deployment, prepare, verbs} = fixture('unset-names');
  for (const name of ['MCPL_AGENT_OVERLAY_FILE', 'BASH_ENV', 'SHELLOPTS', 'BASHOPTS', 'PS4']) {
    for (const extra of [{required_secrets: ['EXAMPLE_SECRET', name]}, {secret_files: [{env: name, secret: 'EXAMPLE_KEY'}]}]) {
      assert.throws(() => deployment({extra}), error => error instanceof DeployError && error.message.includes('unsets'), name);
    }
  }
  // Off (build-bound) is the oracle's behaviour, unchanged.
  deployment({on: false, extra: {required_secrets: ['BASHOPTS']}});
  // A release prepared before the rule: its activation is refused before secrets.env exists or is read.
  const a = prepare(deployment());
  const before = verbs().length;
  assert.throws(() => deployment({extra: {required_secrets: ['EXAMPLE_SECRET', 'BASHOPTS']}}).activate(secrets('alpha')), DeployError);
  for (const id of fs.readdirSync(path.join(root, 'builds'))) assert.equal(fs.existsSync(path.join(root, 'builds', id, 'secrets.env')), false, id);
  assert.ok(fs.existsSync(a.build));
  assert.deepEqual(verbs().slice(before), [], 'no unit verb');
});
