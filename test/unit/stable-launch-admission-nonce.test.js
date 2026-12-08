// No false admission. The caller confirmed the unit inactive. An operator start then admits release A with the old
//   secret (alpha) before a same-build rotation writes beta. Were the engine to issue `start` on the now-active unit (a
//   no-op) and count the operator's admission, apply would succeed with beta live and no check run for beta.
// The rule: a rotation (any secret or connector-file change) restarts through ExecCondition, and success counts only
// the verdict of that restart (bound by the activation nonce written just before it), never an earlier admission.
// The service manager is the fake of stable-launch-fixture.js (no real systemd here): `start` of an active unit does
// nothing, `restart` is stop + start, both run ExecCondition synchronously.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import * as deploy from '../../dist/deploy.js';
import {dropSecrets, fixture, secrets, short, UNIT} from './stable-launch-fixture.js';

const {ActivationFailed} = deploy;
const scratch = path.join(path.resolve('.'), '.cache', 'stable-launch-admission-nonce-' + process.pid);
test.before(() => { fs.mkdirSync(scratch, {recursive: true}); fs.chmodSync(scratch, 0o755); });
test.after(() => fs.rmSync(scratch, {recursive: true, force: true}));

/** A, active with alpha, then stopped: the state the caller confirmed (inactive) before it asks to start with rotated secrets. */
function stopped(label) {
  const f = fixture(scratch, label);
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha', 'a-token'));
  assert.equal(spawnSync(process.execPath, [path.join(f.tmp, 'systemctl.mjs'), f.tmp, f.units, '--user', 'stop', UNIT]).status, 0);
  assert.equal(f.state(), 'inactive');
  return {f, a};
}
/**
 * In the activation, after the plan and before any write: an operator starts the unit. Under the secrets model, a
 * rotation needs the operator to delete the release's secret files first (dropSecrets), so A has no secrets.env then:
 * the launcher refuses that start before any check (skipped), and nothing of alpha is admitted.
 */
const operatorStart = f => () => {
  assert.equal(spawnSync(process.execPath, [path.join(f.tmp, 'systemctl.mjs'), f.tmp, f.units, '--user', 'start', UNIT]).status, 0);
  assert.equal(f.state(), 'inactive', 'the operator\'s start was refused: A has no secrets.env');
};

test('1. rotation with start_inactive after an operator start: the check of beta refuses, and the apply fails (no false admission)', () => {
  const {f, a} = stopped('operator-start-refused');
  f.refuseSecret('beta');
  dropSecrets(a.build);
  const lines = f.logged().length;
  let error;
  assert.throws(() => f.deployment({version: 1}).activate(secrets('beta', 'b-token'), operatorStart(f), {start_inactive: true}),
    caught => { error = caught; return caught instanceof ActivationFailed; }, 'apply must not succeed on the operator\'s admission of alpha');
  assert.equal(error.restored, false, error.message);
  assert.equal(error.rollback_refused, true, error.message);
  assert.ok(error.message.includes(deploy.CHECK_REFUSED), error.message);
  const checks = f.logged().slice(lines).filter(line => line.startsWith('check '));
  assert.deepEqual(checks, ['check ' + short(a) + ' beta'], 'the operator\'s start ran no check; one of beta');
  assert.equal(f.state(), 'inactive', 'refused: stopped, not restarted');
  assert.equal(fs.existsSync(path.join(f.root, 'admitted')), false);
  assert.equal(fs.readFileSync(path.join(a.build, 'secret-files', 'EXAMPLE_FILE'), 'utf8'), 'b-token', 'nothing restored');
});

test('2. the same interleaving, beta admitted: success counts the restart\'s own verdict, recorded with this activation\'s nonce', () => {
  const {f, a} = stopped('operator-start-admitted');
  dropSecrets(a.build);
  const lines = f.logged().length, before = f.verbs().length;
  const dep = f.deployment({version: 1});
  dep.activate(secrets('beta', 'b-token'), operatorStart(f), {start_inactive: true});
  assert.deepEqual(f.verbs().slice(before).filter(verb => verb === 'start'), ['start'], 'the operator\'s start only: the engine restarts');
  const lines2 = f.logged().slice(lines).map(line => line.split(' ').slice(0, 4).join(' '));
  assert.deepEqual(lines2.filter(line => line.startsWith('check ')), ['check ' + short(a) + ' beta']);
  assert.ok(lines2.includes('run ' + short(a) + ' beta b-token'), 'beta runs: ' + lines2);
  assert.match(dep.launch_nonce, /^[0-9a-f]{32}$/u);
  const record = fs.readFileSync(path.join(f.root, 'admitted'), 'utf8').split('\n');
  assert.equal(record[2], dep.launch_nonce, 'the admission is this activation\'s');
  assert.equal(f.state(), 'active');
});

test('3. an admission without this activation\'s nonce never counts: health refuses a record left by another start', () => {
  const f = fixture(scratch, 'stale-nonce');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const admitted = path.join(f.root, 'admitted'), record = fs.readFileSync(admitted, 'utf8');
  assert.equal(a._admitted(a.build, a.launch_nonce), true);
  assert.equal(a._admitted(a.build, 'f'.repeat(32)), false, 'another activation\'s nonce');
  assert.equal(a._admitted(a.build), true, 'without a start of its own (an unchanged reapply), any verdict of this check counts');
  fs.writeFileSync(admitted, record.split('\n').slice(0, 2).join('\n') + '\n');
  assert.equal(a._admitted(a.build), false, 'a record with no nonce (an earlier launcher) is no admission');
});
