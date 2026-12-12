// Synthetic proof of the stable launcher on a real systemd user manager (opt in; default CI skips it):
//
//   KITCHEN_TEST_REAL_SYSTEMD=1 node --test test/unit/stable-launch-real-systemd.test.js
//
// Linux, a non-root account, a reachable user manager that searches ~/.local/share/systemd/user (systemd 255 checked).
// No network. Each case is its own root and its own throwaway unit (connectome-stable<random>.service), stopped and
// removed afterwards; nothing else of the manager, its environment or linger is changed.
//
// The engine with stable_launch, as Kitchen's ops drive it (src/deploy.ts), on the manager itself: ExecCondition runs the
// release's check revision (here a synthetic check that logs, refuses, hangs or moves current), ExecStart its run.sh.
// Each release has its own id, code (run.sh), DATA_DIR and secret file content. run.sh writes one line: the release id,
// its working directory, the sha256 of its own code, whether its secret file holds that release's fake value
// (binding_match, never the value) and the nonce `admitted` holds; then it stays up. Every line must be the admitted
// release's on all five. Cases: a clean update A->B; current moved to C between check and run (the run is still B); B
// refused by its check (unit inactive, nothing of B ran, CHECK_REFUSED); B's check outlasting the unit's start bound
// (TimeoutStartSec=90s: CHECK_UNDECIDED, A not started); A->B on one shared DATA_DIR (as a deployed agent has it);
// a restart of B that times out after current was moved to A for its check and run and back
// to B: reconciled (nonce, admitted, the unit's process), ROLLBACK_REFUSED, and A is not restarted by the recovery.
// A cold start of the stopped, deployed A whose restart times out after A ran: reconciled,
// ROLLBACK_REFUSED, never "restored", and nothing is started again. A fresh restart of the active A
// (no admission of its check) that times out after A ran: FRESH_CHECK_FAILED, reconciled running, A left running.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ActivationFailed, DeployError, Deployment } from '../../dist/deploy.js';
import { realHost } from '../../dist/io/host.js';
import { loads } from '../../dist/pylike/pyjson.js';
import { example, secrets } from './stable-launch-fixture.js';

const runtime = process.env.XDG_RUNTIME_DIR || '/run/user/' + process.geteuid?.();
const env = { HOME: os.homedir(), PATH: '/usr/bin:/bin', LC_ALL: 'C', XDG_RUNTIME_DIR: runtime,
  DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS || 'unix:path=' + path.join(runtime, 'bus') };
const ctl = (...args) => spawnSync('/usr/bin/systemctl', ['--user', ...args], { env, encoding: 'utf8', timeout: 150_000 });
const unitDir = path.join(os.homedir(), '.local/share/systemd/user');
const skip = (() => {
  if (process.env.KITCHEN_TEST_REAL_SYSTEMD !== '1') return 'set KITCHEN_TEST_REAL_SYSTEMD=1 to use the real user manager';
  if (process.platform !== 'linux' || !process.geteuid?.()) return 'requires a Linux non-root account';
  const paths = ctl('show', '-p', 'UnitPath', '--value');
  if (paths.status !== 0) return 'no reachable systemd user manager';
  if (!paths.stdout.trim().split(/\s+/u).includes(unitDir)) return 'the manager does not search ' + unitDir;
  return false;
})();
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** The synthetic check: logs; refuses (refuse-<id>), never answers (hang-<id>), or moves current to <id> (flip-<id>). */
const CHECK = `import fs from 'node:fs';
import path from 'node:path';
const [log, build] = process.argv.slice(2), id = path.basename(build), dir = path.dirname(log);
fs.appendFileSync(log, 'check ' + id.slice(0, 8) + '\\n');
const flag = name => fs.existsSync(path.join(dir, name + '-' + id));
if (flag('hang')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150000);
if (flag('refuse')) process.exit(1);
for (const leaf of fs.readdirSync(dir)) if (leaf.startsWith('flip-' + id + '-to-')) {
  const root = path.dirname(path.dirname(build)), target = path.join(root, 'builds', leaf.slice(('flip-' + id + '-to-').length));
  fs.symlinkSync(target, path.join(root, 'current.flip'));
  fs.renameSync(path.join(root, 'current.flip'), path.join(root, 'current'));
}
`;

function stand(t, label) {
  const scratch = fs.mkdtempSync(path.join(os.homedir(), '.kitchen-test-stable-real-' + label + '-'));
  fs.chmodSync(scratch, 0o755);
  const root = path.join(scratch, 'agent'), log = path.join(scratch, 'launch-log');
  const name = 'stable' + crypto.randomBytes(5).toString('hex'), unit = 'connectome-' + name + '.service';
  for (const file of [path.join(unitDir, unit), path.join(unitDir, 'default.target.wants', unit)])
    assert.equal(fs.existsSync(file), false, file);
  fs.writeFileSync(path.join(scratch, 'check.mjs'), CHECK);
  const secretsFile = path.join(scratch, 'secrets', 'agent.json');
  fs.mkdirSync(path.dirname(secretsFile), { mode: 0o700 });
  fs.writeFileSync(secretsFile, '{}', { mode: 0o600 });
  const settings = { ...example.config, name, secrets_file: secretsFile, required_secrets: ['EXAMPLE_SECRET'],
    secret_files: [{ env: 'EXAMPLE_FILE', secret: 'EXAMPLE_KEY' }] };
  const cook = [process.execPath, path.resolve('test/fixtures/deploy/cook.mjs'), '{recipe}', '{build_dir}', '{state_dir}'];
  const above = new Set(); for (let at = path.dirname(scratch); ; at = path.dirname(at)) { above.add(at); if (at === '/') break; }
  const host = { ...realHost, lstat: target => above.has(target) ? { mode: fs.constants.S_IFDIR | 0o755, uid: 0, gid: 0 } : realHost.lstat(target) };
  const option = { check: [process.execPath, path.join(scratch, 'check.mjs'), log] };
  /** A release: its own version (so its own id), DATA_DIR and run.sh (its own code: the label is in it). */
  const release = (label, state = 'data-' + label) => {
    const dep = new Deployment({ root, unit_dir: unitDir, config: loads(JSON.stringify({ ...settings, state_dir: path.join(scratch, state),
      modules: { conversation: { enabled: true, settings: { version: label.charCodeAt(0) } } } })), versions: loads(JSON.stringify(example.versions)),
    cook_command: cook, systemctl: ['/usr/bin/systemctl', '--user'], analyze_command: [], host, stable_launch: option });
    dep.prepare();
    const value = 'fake-' + label + '-token';
    fs.writeFileSync(path.join(dep.build, 'run.sh'), ['#!/bin/sh', '# release ' + label,
      'b=$(dirname "$0"); root=$(dirname "$(dirname "$b")")',
      'got=$(sha256sum <"$EXAMPLE_FILE" | cut -d" " -f1)',
      'match=false; [ "$got" = "' + sha(value) + '" ] && match=true',
      'printf "run release=%s cwd=%s code=%s binding_match=%s nonce=%s\\n" "$(basename "$b")" "$(pwd)" "$(sha256sum <"$0" | cut -d" " -f1)" "$match" "$(sed -n 3p "$root/admitted")" >>' + log,
      'exec sleep 600', ''].join('\n'), { mode: 0o700 });
    return Object.assign(dep, { label, value, dataDir: path.join(scratch, state) });
  };
  const runs = () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(line => line.startsWith('run ')) : [];
  const waitRuns = count => { for (let i = 0; i < 500 && runs().length < count; i++) sleep(20); return runs(); };
  const fields = line => Object.fromEntries(line.slice(4).split(' ').map(word => word.split('=')));
  /** The five fields of a run line, all the admitted release's. */
  const assertRun = (line, dep, nonce) => assert.deepEqual(fields(line), { release: path.basename(dep.build), cwd: dep.dataDir,
    code: sha(fs.readFileSync(path.join(dep.build, 'run.sh'))), binding_match: 'true', nonce });
  const nonce = () => fs.readFileSync(path.join(root, 'launch.nonce'), 'utf8').trim();
  const show = property => ctl('show', '-p', property, '--value', unit).stdout.trim();
  t.after(() => {
    ctl('stop', unit);
    for (const file of [path.join(unitDir, 'default.target.wants', unit), path.join(unitDir, unit)]) fs.rmSync(file, { force: true });
    ctl('daemon-reload');
    ctl('reset-failed', unit);
    fs.rmSync(scratch, { recursive: true, force: true });
  });
  return { root, log, unit, release, runs, waitRuns, assertRun, nonce, show, flag: (name, dep, to = null) =>
    fs.writeFileSync(path.join(scratch, name + '-' + path.basename(dep.build) + (to ? '-to-' + path.basename(to.build) : '')), '') };
}

test('real systemd: a clean update A->B; every field of each run is its admitted release\'s', { skip }, t => {
  const s = stand(t, 'clean');
  const a = s.release('a');
  a.activate(secrets('alpha', a.value));
  assert.equal(s.show('ActiveState'), 'active');
  s.assertRun(s.waitRuns(1)[0], a, s.nonce());
  const b = s.release('b');
  b.activate(secrets('beta', b.value));
  const lines = s.waitRuns(2);
  s.assertRun(lines[1], b, s.nonce());
  assert.equal(fs.readlinkSync(path.join(s.root, 'current')), b.build);
  assert.equal(s.show('FragmentPath'), path.join(unitDir, s.unit));
  assert.equal(s.show('EnvironmentFiles'), '');
  assert.equal(s.show('TimeoutStartUSec'), '1min 30s');
});

test('real systemd: current moved to C between B\'s check and its run: the run is still B', { skip }, t => {
  const s = stand(t, 'flip');
  const a = s.release('a');
  a.activate(secrets('alpha', a.value));
  const b = s.release('b'), c = s.release('c');
  s.flag('flip', b, c);
  b.activate(secrets('beta', b.value));
  assert.equal(fs.readlinkSync(path.join(s.root, 'current')), c.build, 'the check moved current to C');
  const lines = s.waitRuns(2);
  assert.equal(lines.length, 2);
  s.assertRun(lines[1], b, s.nonce());
  assert.equal(fs.readFileSync(path.join(s.root, 'admitted'), 'utf8').split('\n')[0], b.build);
});

test('real systemd: B refused by its check: the unit is skipped (inactive), nothing of B ran, CHECK_REFUSED, A not started', { skip }, t => {
  const s = stand(t, 'refused');
  const a = s.release('a');
  a.activate(secrets('alpha', a.value));
  s.waitRuns(1);
  const b = s.release('b');
  s.flag('refuse', b);
  assert.throws(() => b.activate(secrets('beta', b.value)), error => error instanceof ActivationFailed && error.refusal === 'CHECK_REFUSED');
  sleep(500);
  assert.equal(s.runs().length, 1, 'nothing of B ran, and A was not started again');
  assert.equal(s.show('ActiveState'), 'inactive');
  assert.equal(fs.readlinkSync(path.join(s.root, 'current')), b.build);
  assert.ok(fs.existsSync(path.join(b.build, '.refused')) && !fs.existsSync(path.join(b.build, '.launched')));
});

test('real systemd: B\'s check outlasts the start bound (90 s): CHECK_UNDECIDED, reconciled; A is not started', { skip, timeout: 240_000 }, t => {
  const s = stand(t, 'timeout');
  const a = s.release('a');
  a.activate(secrets('alpha', a.value));
  s.waitRuns(1);
  const b = s.release('b');
  s.flag('hang', b);
  const started = Date.now();
  let failure;
  assert.throws(() => b.activate(secrets('beta', b.value)), error => { failure = error; return error instanceof ActivationFailed; });
  const took = Date.now() - started;
  assert.equal(failure.refusal, 'CHECK_UNDECIDED', failure.message);
  assert.ok(took >= 85_000 && took < 150_000, 'the manager\'s bound, not another: ' + took + ' ms');
  assert.equal(failure.reconciled.launched, false);
  assert.equal(failure.reconciled.checking, true);
  assert.equal(failure.reconciled.admitted_nonce_matches, false);
  sleep(1000);
  assert.equal(s.runs().length, 1, 'nothing of B ran, and A was not started again');
  assert.notEqual(s.show('ActiveState'), 'active');
  assert.equal(fs.readlinkSync(path.join(s.root, 'current')), b.build);
  assert.equal(fs.existsSync(path.join(s.root, 'launch.hold')), false);
});

test('real systemd: A->B on one shared DATA_DIR (as a deployed agent has it): each run is its admitted release\'s', { skip }, t => {
  const s = stand(t, 'shared');
  const a = s.release('a', 'shared-data');
  a.activate(secrets('alpha', a.value));
  s.assertRun(s.waitRuns(1)[0], a, s.nonce());
  const b = s.release('b', 'shared-data');
  b.activate(secrets('beta', b.value));
  const lines = s.waitRuns(2);
  s.assertRun(lines[1], b, s.nonce());
  assert.equal(a.dataDir, b.dataDir);
});

test('real systemd: B\'s restart times out after current moved to A for the check and run and back: reconciled; A not restarted', { skip }, t => {
  const s = stand(t, 'timeout-flip');
  const a = s.release('a');
  a.activate(secrets('alpha', a.value));
  s.waitRuns(1);
  const b = s.release('b');
  const point = build => { fs.symlinkSync(build, path.join(s.root, 'current.flip')); fs.renameSync(path.join(s.root, 'current.flip'), path.join(s.root, 'current')); };
  const runner = b.runner;
  let fired = false;
  // The injected timeout: the restart job runs (on A, current moved), then the call fails as a cut-off systemctl would.
  Object.defineProperty(b, 'runner', { value: (argv, options) => {
    if (fired || !argv.includes('restart')) return runner(argv, options);
    fired = true;
    point(a.build);
    runner(argv, options);
    s.waitRuns(2);
    point(b.build);
    throw new DeployError('command failed (output redacted)');
  } });
  let failure;
  assert.throws(() => b.activate(secrets('beta', b.value)), error => { failure = error; return error instanceof ActivationFailed; });
  assert.equal(failure.restored, false, failure.message);
  assert.equal(failure.refusal, 'ROLLBACK_REFUSED', failure.message);
  const found = failure.reconciled;
  assert.equal(found.admitted_release, a.build, 'what ran: A, admitted by the restart this activation issued');
  assert.equal(found.admitted_nonce_matches, true);
  assert.equal(found.launched, false, 'nothing of B ran');
  assert.ok(found.process && found.process.main_pid !== '0', 'the main process the manager showed before the stop: ' + JSON.stringify(found.process));
  assert.equal(found.unit_stopped, true);
  sleep(1500);
  const lines = s.runs();
  assert.equal(lines.length, 2, 'A ran once more, by that restart; the recovery started nothing');
  s.assertRun(lines[1], a, found.nonce);
  assert.notEqual(s.show('ActiveState'), 'active');
  assert.equal(fs.readlinkSync(path.join(s.root, 'current')), b.build, 'current is left as it is');
  assert.equal(fs.existsSync(path.join(s.root, 'launch.hold')), false);
});

test('real systemd: a cold start of the stopped, deployed A whose restart times out after A ran: reconciled, ROLLBACK_REFUSED, never restored', { skip }, t => {
  const s = stand(t, 'timeout-cold');
  const a = s.release('a');
  a.activate(secrets('alpha', a.value));
  s.waitRuns(1);
  assert.equal(ctl('stop', s.unit).status, 0);
  assert.equal(s.show('ActiveState'), 'inactive');
  const again = s.release('a');
  assert.equal(again.build, a.build, 'the same release');
  const runner = again.runner;
  let fired = false;
  // The injected timeout: the restart job runs A, then the call fails as a cut-off systemctl would.
  Object.defineProperty(again, 'runner', { value: (argv, options) => {
    if (fired || !argv.includes('restart')) return runner(argv, options);
    fired = true;
    runner(argv, options);
    s.waitRuns(2);
    throw new DeployError('command failed (output redacted)');
  } });
  let failure;
  assert.throws(() => again.activate(secrets('alpha', a.value), undefined, { start_inactive: true, restore_inactive: true }),
    error => { failure = error; return error instanceof ActivationFailed; });
  assert.equal(failure.restored, false, failure.message);
  assert.ok(!failure.message.includes('restored'), failure.message);
  assert.equal(failure.refusal, 'ROLLBACK_REFUSED', failure.message);
  const found = failure.reconciled;
  assert.equal(found.admitted_release, a.build);
  assert.equal(found.admitted_nonce_matches, true);
  assert.equal(found.launched, true);
  assert.ok(found.process && found.process.main_pid !== '0', 'the main process the manager showed before the stop: ' + JSON.stringify(found.process));
  assert.equal(found.unit_stopped, true);
  sleep(1500);
  const lines = s.runs();
  assert.equal(lines.length, 2, 'A ran once more, by that restart; the recovery started nothing');
  s.assertRun(lines[1], a, found.nonce);
  assert.notEqual(s.show('ActiveState'), 'active');
  assert.equal(fs.readlinkSync(path.join(s.root, 'current')), a.build);
  assert.equal(fs.existsSync(path.join(s.root, 'launch.hold')), false);
  assert.equal(fs.existsSync(path.join(a.build, 'secrets.env.identity')), false, 'the secrets model keeps no identity record');
  assert.ok(fs.existsSync(path.join(a.build, 'secrets.env')), 'the release\'s files are left as they are');
});

// The active A with no admission of its check is restarted for a fresh verdict; the restart ran A
// and then the call timed out. Reconciled without a stop: A runs (admitted by that restart), so it is left running.
test('real systemd: a fresh restart of the active A that times out after A ran: FRESH_CHECK_FAILED, reconciled running; A not stopped', { skip }, t => {
  const s = stand(t, 'fresh-running');
  const a = s.release('a');
  a.activate(secrets('alpha', a.value));
  s.waitRuns(1);
  fs.rmSync(path.join(s.root, 'admitted'));
  const again = s.release('a');
  assert.equal(again.build, a.build, 'the same release');
  const runner = again.runner;
  let fired = false;
  Object.defineProperty(again, 'runner', { value: (argv, options) => {
    if (fired || !argv.includes('restart')) return runner(argv, options);
    fired = true;
    runner(argv, options);
    s.waitRuns(2);
    throw new DeployError('command failed (output redacted)');
  } });
  let failure;
  assert.throws(() => again.activate(secrets('alpha', a.value)), error => { failure = error; return error instanceof ActivationFailed; });
  assert.equal(failure.refusal, 'FRESH_CHECK_FAILED', failure.message);
  const found = failure.reconciled;
  assert.equal(found?.fresh?.outcome, 'running', JSON.stringify(found));
  assert.equal(found.admitted_release, a.build);
  assert.equal(found.admitted_nonce_matches, true);
  assert.equal(found.fresh.held, false);
  assert.deepEqual(found.fresh.other_checks, []);
  sleep(1500);
  const lines = s.runs();
  assert.equal(lines.length, 2, 'A ran once more, by that restart; nothing stopped or started it since');
  s.assertRun(lines[1], a, found.nonce);
  assert.equal(s.show('ActiveState'), 'active');
  assert.equal(s.show('MainPID'), found.process.main_pid, 'the same main process: not stopped for a clean state');
  assert.equal(fs.existsSync(path.join(s.root, 'launch.hold')), false);
});

// An uncertain FRESH_CHECK_FAILED with a root that cannot be written. A hold written only after the failure could not
// be written there, and the next manager restart would run the Host. The hold is armed before the restart and taken
// (made plain) by its check before it runs anything: set, whatever happens after.
test('real systemd: FRESH uncertain and the root unwritable after the restart ran: the hold is set; a manager restart starts nothing', { skip }, t => {
  const s = stand(t, 'fresh-hold');
  const a = s.release('a'), b = s.release('b');
  a.activate(secrets('alpha', a.value));
  s.waitRuns(1);
  b.activate(secrets('beta', b.value));
  s.waitRuns(2);
  // A again (its files are used as they are), then active with no admission: a reapply restarts it for a fresh verdict.
  s.release('a').activate(secrets('alpha', a.value));
  s.waitRuns(3);
  fs.rmSync(path.join(s.root, 'admitted'));
  const again = s.release('a');
  // A's check moves current to B (another actor), so the outcome cannot be proven; then the root can no longer be written.
  s.flag('flip', a, b);
  const runner = again.runner;
  let fired = false;
  Object.defineProperty(again, 'runner', { value: (argv, options) => {
    if (fired || !argv.includes('restart')) return runner(argv, options);
    fired = true;
    try { runner(argv, options); s.waitRuns(4); } finally { fs.chmodSync(s.root, 0o500); }
    throw new DeployError('command failed (output redacted)');
  } });
  let failure;
  try { assert.throws(() => again.activate(secrets('alpha', a.value)), error => { failure = error; return error instanceof ActivationFailed; }); }
  finally { fs.chmodSync(s.root, 0o700); }
  assert.equal(failure.refusal, 'FRESH_CHECK_FAILED', failure.message);
  assert.equal(failure.reconciled?.fresh?.outcome, 'uncertain', JSON.stringify(failure.reconciled));
  assert.equal(failure.reconciled.fresh.held, true);
  assert.match(failure.message, /the launch hold is set/u);
  assert.equal(fs.readFileSync(path.join(s.root, 'launch.hold'), 'utf8'), '', 'a plain hold');
  ctl('stop', s.unit);
  const before = s.runs().length;
  ctl('restart', s.unit);
  sleep(1500);
  assert.equal(s.runs().length, before, 'the manager restart started no Host (current names B, which would run without the hold)');
  assert.notEqual(s.show('ActiveState'), 'active');
});
