// A refused or swapped check revision.
//   1. the launcher must run the check it records: if it hashed the check and then reopened it to run it, a re-prepare
//      in between would make it run one check and record another's digest, and a later reapply of the refusing check
//      would count that record without running it.
//   2. a refused check is never rolled back: on a refused check there is no automatic restore or restart, on every
//      activation path; the unit stays stopped and the failure is reported, current and the secrets are left as they are.
// The service manager is the fake of stable-launch-fixture.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import * as deploy from '../../dist/deploy.js';

// A namespace import: a missing CHECK_REFUSED export fails the tests on behaviour rather than the file at load.
const {ActivationFailed} = deploy, CHECK_REFUSED = deploy.CHECK_REFUSED ?? '(CHECK_REFUSED is not defined)';
import {fixture, secrets, short, UNIT, dropSecrets} from './stable-launch-fixture.js';

const scratch = path.join(path.resolve('.'), '.cache', 'stable-launch-check-refusal-' + process.pid);
test.before(() => { fs.mkdirSync(scratch, {recursive: true}); fs.chmodSync(scratch, 0o755); });
test.after(() => fs.rmSync(scratch, {recursive: true, force: true}));

const failed = (fn, expect = {}) => {
  let error;
  assert.throws(fn, caught => { error = caught; return caught instanceof ActivationFailed; });
  for (const [key, value] of Object.entries(expect)) assert.equal(error[key], value, key + ': ' + error.message);
  return error;
};
const runs = (lines, dep) => lines.filter(line => line.startsWith('run ' + short(dep)));
const STARTS = ['start', 'restart', 'stop'];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(condition, what) {
  for (let i = 0; i < 1000; i++) { if (condition()) return; await pause(20); }
  assert.fail('timed out waiting for ' + what);
}

/** A check that logs that it ran and refuses: an argv of plain words, as stable_launch takes it. */
function refusingCheck(f) {
  const script = path.join(f.tmp, 'refusing-check.sh'), log = path.join(f.tmp, 'refusing-log');
  fs.writeFileSync(script, '#!/bin/sh\necho "refusing $1" >>' + log + '\nexit 1\n', {mode: 0o755});
  return {option: {check: [script]}, ran: () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0};
}

test('1. a re-prepare during a restart: the start runs exactly the check it records; a reapply of the refusing check is not counted unrun', async () => {
  const f = fixture(scratch, 'reprepare-race');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const refusing = refusingCheck(f);
  // The build is re-prepared with the refusing check (not activated): the next start of the unit is to run it.
  f.deployment({version: 1, check: refusing.option}).prepare();
  // A hook in the release's launch.env, which the launcher reads after it took the check and before it runs it: it says
  // it is there, then waits. Meanwhile the build is re-prepared with the passing check, as a concurrent prepare would.
  const reached = path.join(f.tmp, 'hook-reached'), go = path.join(f.tmp, 'hook-go'), hook = path.join(f.tmp, 'hook.mjs');
  fs.writeFileSync(hook, `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(reached)}, '');\n`
    + `for (let i = 0; i < 1000 && !fs.existsSync(${JSON.stringify(go)}); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);\n`);
  fs.appendFileSync(path.join(a.build, 'launch.env'), "'" + process.execPath + "' '" + hook + "'\n");
  const revisions = path.join(a.build, 'checks');
  const before = fs.existsSync(revisions) ? fs.readdirSync(revisions).map(leaf => [leaf, fs.statSync(path.join(revisions, leaf)).ino]) : null;
  // Another actor (an operator, Restart=) restarts the unit.
  const actor = spawn(process.execPath, [path.join(f.tmp, 'systemctl.mjs'), f.tmp, f.units, '--user', 'restart', UNIT], {stdio: 'ignore'});
  const exited = new Promise(resolve => actor.on('exit', resolve));
  await until(() => fs.existsSync(reached), 'the launcher to reach the hook');
  const passing = f.deployment({version: 1});
  passing.prepare();
  fs.writeFileSync(go, '');
  await exited;
  f.settle();
  // The start ran the refusing check it had taken; nothing was admitted on another check's verdict.
  assert.equal(refusing.ran(), 1, 'the start ran the check it took');
  assert.equal(fs.existsSync(path.join(f.root, 'admitted')), false, 'no admission recorded for a check that did not run');
  assert.equal(f.state(), 'inactive');
  assert.equal(runs(f.logged(), a).length, 1, 'run.sh did not start again');
  // Re-prepare never mutates an existing revision: the refusing check's revision is the same file, now beside the passing one.
  if (before !== null) for (const [leaf, ino] of before) assert.equal(fs.statSync(path.join(revisions, leaf)).ino, ino, leaf);
  // A reapply of the refusing check does not succeed: its verdict is not taken from a record of another check.
  const again = f.deployment({version: 1, check: refusing.option});
  again.prepare();
  assert.throws(() => again.activate(secrets('alpha')), 'the refusing check is never counted as admitted');
  assert.equal(fs.existsSync(path.join(f.root, 'admitted')), false);
});

test('2a. rotating secrets with the same check: a refused check restores no secret and restarts nothing', () => {
  const f = fixture(scratch, 'rotate-refused');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha', 'a-token'));
  const lines = f.logged().length, before = f.verbs().length;
  f.refuseSecret('beta');
  // The secrets model: a rotation needs the operator to delete the release's secret files first.
  dropSecrets(a.build);
  const error = failed(() => f.deployment({version: 1}).activate(secrets('beta', 'b-token')), {restored: false, rollback_refused: true});
  assert.ok(error.message.includes(CHECK_REFUSED), error.message);
  assert.deepEqual(f.logged().slice(lines), ['check ' + short(a) + ' beta'], 'one refused check, and no restart with the old secrets');
  assert.deepEqual(f.verbs().slice(before).filter(verb => STARTS.includes(verb)), ['restart', 'stop'], 'stopped once, not started again');
  assert.equal(f.state(), 'inactive');
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), a.build);
  assert.equal(fs.readFileSync(path.join(a.build, 'secret-files', 'EXAMPLE_FILE'), 'utf8'), 'b-token', 'the rotated secrets are left');
  assert.match(fs.readFileSync(path.join(a.build, 'secrets.env'), 'utf8'), /EXAMPLE_SECRET="beta"/u);
  assert.equal(fs.existsSync(path.join(f.root, 'launch.hold')), false);
});

test('2b. a switch and a first install refused by the check: no pointer restore, no restart of the previous release', () => {
  const f = fixture(scratch, 'switch-refused');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  const b = f.prepare(f.deployment({version: 2}));
  f.refuse(b);
  const lines = f.logged().length, before = f.verbs().length;
  const error = failed(() => b.activate(secrets('beta')), {restored: false, rollback_refused: true});
  assert.ok(error.message.includes(CHECK_REFUSED), error.message);
  assert.equal(fs.readlinkSync(path.join(f.root, 'current')), b.build, 'current is left naming the refused release');
  assert.deepEqual(f.logged().slice(lines), ['check ' + short(b) + ' beta'], 'the previous release was not started again');
  assert.deepEqual(f.verbs().slice(before).filter(verb => STARTS.includes(verb)), ['restart', 'stop']);
  assert.equal(f.state(), 'inactive');

  const g = fixture(scratch, 'first-refused');
  const first = g.prepare(g.deployment({version: 1}));
  g.refuse(first);
  failed(() => first.activate(secrets('alpha')), {restored: false, rollback_refused: true});
  assert.equal(fs.readlinkSync(path.join(g.root, 'current')), first.build);
  assert.equal(fs.lstatSync(path.join(g.units, UNIT)).isFile(), true, 'the unit is left installed');
  assert.equal(g.state(), 'inactive');
  assert.deepEqual(runs(g.logged(), first), []);
});

test('2c. the start of a stopped unit refused by the check: reported as a refusal, reconciled first, nothing restored or started', () => {
  const f = fixture(scratch, 'stopped-refused');
  const a = f.prepare(f.deployment({version: 1}));
  a.activate(secrets('alpha'));
  f.refuseSecret('beta');
  dropSecrets(a.build);
  failed(() => f.deployment({version: 1}).activate(secrets('beta')), {rollback_refused: true});
  const lines = f.logged().length, before = f.verbs().length;
  const error = failed(() => f.deployment({version: 1}).activate(secrets('beta'), undefined, {start_inactive: true}),
    {restored: false, rollback_refused: true});
  assert.ok(error.message.includes(CHECK_REFUSED), error.message);
  assert.deepEqual(f.logged().slice(lines), ['check ' + short(a) + ' beta']);
  // Every failed start of a stopped unit is reconciled (hold, the skipped unit stopped, read back)
  // before the decision; the refusal stands, and nothing is started after the stop.
  assert.deepEqual(f.verbs().slice(before).filter(verb => STARTS.includes(verb)), ['restart', 'stop']);
  assert.equal(error.reconciled?.refused, true);
  assert.equal(error.reconciled?.launched, false);
  assert.equal(f.state(), 'inactive');
  assert.equal(fs.existsSync(path.join(f.root, 'launch.hold')), false);
});
