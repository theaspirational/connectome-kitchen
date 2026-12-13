import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { treeInventory } from '../../dist/kitchen/state.js';
import { parseDeclaration } from '../../dist/kitchen/yaml.js';
import { bindRecipe, BUNDLE_CLI, kitchen, privateScratch, putObject, ROOT, sha256, world } from '../kitchen/world.mjs';
import { write } from '../kitchen/fetch-world.mjs';

const scratch = privateScratch('upgrade'), node = process.execPath;
const driver = path.join(ROOT, 'test/kitchen/driver.mjs');
const guard = path.join(ROOT, 'scripts/takeover/systemctl-guard');
const oldValue = 'fixture only: old apron', newValue = 'fixture only: new apron';
const fake = (w, file) => path.join(w.tools, 'fake-systemd', file);
const keep = (w, file) => path.join(w.root, 'kitchen', file);
const current = w => fs.readlinkSync(path.join(w.root, 'current'));
const fragment = (w, build) => path.join(build, 'managed-units', w.unit);
const envFile = build => path.join(build, 'secrets.env');
const dropin = w => path.join(w.paths.unit_dir, w.unit + '.d', '50-kitchen-local-check.conf');
const read = file => fs.readFileSync(file, 'utf8');
const events = (w, start = 0) => read(path.join(w.tools, 'host-executions')).split('\n').filter(Boolean).slice(start).map(JSON.parse);
const actions = w => read(fake(w, 'calls.log')).trim().split('\n').filter(line => /^--user (start|restart|stop|daemon-reload)\b/u.test(line));
const run = (w, op, options = {}) => kitchen(w, node, [...op.split(' '), '--decl', w.decl], { driver, ...options });
const ctl = (w, ...args) => spawnSync(path.join(w.tools, 'systemctl'), ['--user', ...args], { encoding: 'utf8' });
function result(done, status = 0, code) {
  assert.equal(done.status, status, done.stdout + done.stderr);
  assert.equal(done.lines, 1);
  assert.equal(done.receipt.meta.exit, status);
  assert.equal(done.receipt.core.error_code, code);
  return done.receipt.core;
}
const ok = (w, op) => result(run(w, op));
const variant = (w, name) => { write(w.decl, { ...w.baseDecl, agent: { ...w.baseDecl.agent, model: name } }); return ok(w, 'prepare'); };
const assertNoSwitch = (w, old, before) => {
  assert.equal(current(w), old.build_dir);
  assert.deepEqual(actions(w).slice(before), [], 'no start, restart, stop or reload');
};
const expected = (w, value) => fs.writeFileSync(path.join(w.tools, 'expect-digest'), sha256(value));
const newSecrets = (w, value) => write(w.paths.secrets_file, { ANTHROPIC_API_KEY: value });
function managerEdit(w, edit) {
  const file = path.join(w.tools, 'systemctl');
  fs.writeFileSync(file, edit(read(file)));
}
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { assert.equal(error.code, 'ESRCH'); return false; } };

function fixture(label, options = {}) {
  const w = world({ scratch: path.join(scratch, label), node, account: os.userInfo().username, plain: true,
    liveDigest: options.values ? sha256(oldValue) : null });
  bindRecipe(w, true);
  w.baseDecl = parseDeclaration(read(w.decl));
  if (options.profile) w.baseDecl.profile = { id: 'fixture', version: 1 };
  if (options.frozen) {
    // Git seed makes both paths available before first start. The plain Host does not modify state.
    w.baseDecl.git = { name: 'Fixture', email: 'fixture@example.invalid' };
    w.baseDecl.state = { pack: { kind: 'git', seed: { input: 'memory-seed.bundle', sha256: sha256(fs.readFileSync(path.join(w.work, 'inputs/memory-seed.bundle'))), commit: w.seedCommit }, frozen: ['meta/purpose.md'] } };
    putObject(w.inputs, 'memory-seed.bundle', fs.readFileSync(path.join(w.work, 'inputs/memory-seed.bundle')));
  }
  write(w.decl, w.baseDecl);
  fs.writeFileSync(path.join(w.tools, 'host-executions'), '');
  // Health runs in the build's cwd. It can witness the actual live Host (not the fake manager's synthetic PID).
  const health = `#!/bin/sh
set -eu
tools=$(dirname "$0")
state=$tools/fake-systemd
printf '%s\\n' "$PWD" >>"$tools/health-calls"
[ ! -f "$tools/unhealthy" ] || [ "$(cat "$tools/unhealthy")" != "$PWD" ] || {
  if [ -s "$state/${w.unit}.pid" ]; then
    pid=$(cat "$state/${w.unit}.pid")
    kill -0 "$pid"
    echo "$pid" >"$tools/live-at-health-failure"
  fi
  touch "$state/health-failed"
  exit 1
}
if [ -f "$state/health-failed" ]; then touch "$state/rollback-health"; fi
`;
  fs.writeFileSync(path.join(w.tools, 'health'), health, { mode: 0o700 });
  return w;
}
const deploy = (w, value) => {
  const prepared = ok(w, 'prepare');
  if (value !== undefined) newSecrets(w, value);
  assert.equal(ok(w, 'start').request_id, prepared.request_id);
  return prepared;
};
const unhealthy = (w, build) => fs.writeFileSync(path.join(w.tools, 'unhealthy'), build + '\n');
const askStop = w => assert.equal(ctl(w, 'stop', w.unit).status, 0);
function preload(w, source) {
  const file = path.join(w.tools, 'fault.mjs');
  fs.writeFileSync(file, `import fs from 'node:fs';
import { Deployment } from ${JSON.stringify(path.join(ROOT, 'dist/kitchen-0.1.0.mjs'))};
${source}
`);
  return { extraEnv: { NODE_OPTIONS: '--import ' + file } };
}
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

for (const stopped of [false, true]) {
  test('2j upgrade over ' + (stopped ? 'stopped' : 'running') + ': installs only the target, gate and sweep confirmed', () => {
    const w = fixture('upgrade-' + stopped, { values: true });
    const a = deploy(w, oldValue), b = variant(w, 'next-model');
    if (stopped) askStop(w);
    const before = actions(w).length, body = fs.readFileSync(dropin(w)), ino = fs.statSync(dropin(w)).ino;
    assert.equal(ok(w, 'verify').request_id, b.request_id);
    const next = ok(w, 'start');
    assert.equal(next.activation, 'upgrade');
    assert.equal(next.previous, a.build_dir);
    assert.equal(next.request_id, b.request_id);
    assert.equal(current(w), b.build_dir);
    assert.equal(next.local_check.loaded, true);
    assert.deepEqual(actions(w).slice(before), ['--user daemon-reload', '--user ' + (stopped ? 'start ' : 'restart ') + w.unit]);
    assert.deepEqual(events(w, 1), [{ build: b.build_dir, valueDigest: sha256(oldValue) }]);
    const log = read(keep(w, 'systemctl-calls.log'));
    assert.match(log, new RegExp((stopped ? 'stopped-upgrade allowed --user start' : 'start allowed --user restart') + ' ' + w.unit));
    assert.deepEqual(fs.readFileSync(dropin(w)), body);
    assert.equal(fs.statSync(dropin(w)).ino, ino, 'never rewritten');
    assert.equal(ok(w, 'verify --local').request_id, b.request_id);
    assert.deepEqual(next.secrets_cleanup.removed, [a.request_id]);
    assert.deepEqual([a, b].filter(r => fs.existsSync(envFile(r.build_dir))).map(r => r.request_id), [b.request_id]);
    for (const file of fs.readdirSync(keep(w, 'receipts'))) {
      assert.match(file, /^\d{3}-(prepare|start)\.json$/u);
      assert.equal(fs.statSync(keep(w, 'receipts/' + file)).mode & 0o777, 0o600);
    }
  });
}

for (const stopped of [false, true]) {
  test('2j same-release rotation ' + (stopped ? 'starts a stopped unit' : 'restarts a running unit') + ' once with new values only', () => {
    const w = fixture('rotation-' + stopped, { values: true });
    const a = deploy(w, oldValue);
    if (stopped) askStop(w);
    expected(w, newValue);
    newSecrets(w, newValue);
    const before = actions(w).length;
    const rotated = ok(w, 'start');
    assert.equal(rotated.activation, 'same_release');
    assert.equal(current(w), a.build_dir);
    assert.equal(rotated.engine.apply.changed, true);
    assert.deepEqual(actions(w).slice(before), ['--user daemon-reload', '--user ' + (stopped ? 'start ' : 'restart ') + w.unit]);
    assert.deepEqual(events(w, 1), [{ build: a.build_dir, valueDigest: sha256(newValue) }]);
    assert.equal(read(envFile(a.build_dir)), 'ANTHROPIC_API_KEY="' + newValue + '"\n');
  });
}

test('2j same-release stopped identical values: one reload, one gated start, changed and started', () => {
  const w = fixture('identical', { values: true });
  const a = deploy(w, oldValue);
  const inode = fs.statSync(envFile(a.build_dir)).ino;
  askStop(w);
  const before = actions(w).length, activation = ok(w, 'start');
  assert.equal(activation.changed, true);
  assert.equal(activation.engine.apply.changed, true);
  assert.deepEqual(activation.engine.apply.activate.started, [w.unit]);
  assert.deepEqual(activation.started, [w.unit]);
  assert.deepEqual(actions(w).slice(before), ['--user daemon-reload', '--user start ' + w.unit]);
  assert.equal(activation.local_check.loaded, true);
  assert.equal(fs.statSync(envFile(a.build_dir)).ino, inode);
  assert.deepEqual(events(w, 1), [{ build: a.build_dir, valueDigest: sha256(oldValue) }]);
});

test('2j same-release and upgrade check_activation refuse unexpected artifacts before switch and start', () => {
  const w = fixture('bad-artifacts');
  const a = deploy(w), b = variant(w, 'next-model'), edit = r => path.join(r.build_dir, w.unit);
  for (const candidate of [a, b]) {
    if (candidate === a) write(w.decl, w.baseDecl);
    else write(w.decl, { ...w.baseDecl, agent: { ...w.baseDecl.agent, model: 'next-model' } });
    const original = read(edit(candidate));
    assert.match(original, /WantedBy=default.target/u);
    fs.writeFileSync(edit(candidate), original.replace('WantedBy=default.target', 'WantedBy=another.target'));
    const before = actions(w).length;
    const refused = result(run(w, 'start'), 1, 'E_ENGINE');
    assert.match(refused.msg, /requires only WantedBy=default.target/u);
    assert.equal(refused.changed, false);
    assertNoSwitch(w, a, before);
    fs.writeFileSync(edit(candidate), original);
  }
  assert.equal(fs.existsSync(envFile(b.build_dir)), false, 'never wrote the candidate environment');
});

test('2j environment write failure before switch: no start, no current change', () => {
  const w = fixture('write-fails', { values: true });
  const a = deploy(w, oldValue), b = variant(w, 'next-model');
  // Make only the atomic environment-file rename fail, after the opened-file and activation checks passed.
  const preload = path.join(w.tools, 'write-fail.cjs');
  fs.writeFileSync(preload, `const fs = require('node:fs');
const rename = fs.renameSync;
fs.renameSync = (from, to) => {
  if (String(to) === ${JSON.stringify(envFile(b.build_dir))}) throw Object.assign(new Error('fixture write failure'), { code: 'EACCES' });
  return rename(from, to);
};
require('node:module').syncBuiltinESMExports();
`);
  const before = actions(w).length, denied = result(run(w, 'start', { extraEnv: { NODE_OPTIONS: '--require ' + preload } }), 1, 'E_ENGINE');
  assert.equal(denied.changed, false);
  assertNoSwitch(w, a, before);
  assert.equal(fs.existsSync(envFile(b.build_dir)), false);
  assert.equal(ok(w, 'verify --local').request_id, a.request_id);
});

for (const fault of ['reload', 'unit-link write', 'secret-files step', 'exclusive check']) {
  test('2j stopped upgrade restores without a stop after a pre-load ' + fault + ' failure', () => {
    const w = fixture('preload-' + fault.replaceAll(' ', '-'), { values: true });
    const a = deploy(w, oldValue), b = variant(w, 'next-model');
    askStop(w);
    const marker = fake(w, 'injected'), unitLink = path.join(w.paths.unit_dir, w.unit);
    const enableLink = path.join(w.paths.unit_dir, 'default.target.wants', w.unit);
    const envDropin = path.join(w.paths.unit_dir, w.unit + '.d', '90-connectome-env.conf');
    const oldEnvDropin = read(envDropin);
    const oldEnv = read(envFile(a.build_dir));
    let options = {};
    if (fault === 'reload') {
      managerEdit(w, stock => stock.replace('  daemon-reload)\n', '  daemon-reload)\n' +
        '    if [ ! -e "$state_dir/injected" ]; then touch "$state_dir/injected"; exit 1; fi\n'));
    } else {
      const inject = `fs.writeFileSync(${JSON.stringify(marker)}, 'hit'); throw new Error('fixture fault');`;
      const source = fault === 'unit-link write' ? `
const rename = fs.renameSync;
fs.renameSync = (from, to) => {
  if (String(to) === ${JSON.stringify(unitLink)} && fs.readlinkSync(from) === ${JSON.stringify(fragment(w, b.build_dir))}) {
    ${inject}
  }
  return rename(from, to);
};` : fault === 'secret-files step' ? `
// Kitchen doesn't declare secret files. Make the legacy engine step run and fail once in this activation.
const set = Deployment.prototype._set_secret_files;
Deployment.prototype._secret_file_snapshot = () => [new Map(), new Set(['FIXTURE_FILE'])];
Deployment.prototype._set_secret_files = function (...args) {
  if (!fs.existsSync(${JSON.stringify(marker)})) { ${inject} }
  return set.apply(this, args);
};` : `
const exclusive = Deployment.prototype._exclusive_status;
Deployment.prototype._exclusive_status = function (refuse) {
  // Fail persistently once switch begins, even after rollback puts current back.
  if (refuse && (fs.existsSync(${JSON.stringify(marker)}) ||
      fs.readlinkSync(this.current) === ${JSON.stringify(b.build_dir)})) { ${inject} }
  return exclusive.call(this, refuse);
};`;
      options = preload(w, source);
    }
    const before = actions(w).length, failed = result(run(w, 'start', options), 1, 'E_ENGINE');
    assert.ok(fs.existsSync(marker), 'reached the injected fault');
    assert.equal(failed.rollback.confirmed, true);
    assert.equal(failed.rollback.secrets_env, 'removed');
    assert.equal(current(w), a.build_dir);
    for (const link of [unitLink, enableLink]) assert.equal(fs.readlinkSync(link), fragment(w, a.build_dir));
    assert.equal(read(envDropin), oldEnvDropin);
    for (const [property, value] of [
      ['FragmentPath', unitLink], ['EnvironmentFiles', envFile(a.build_dir) + ' (ignore_errors=no)'], ['ActiveState', 'inactive'], ['SubState', 'dead'], ['MainPID', '0'],
    ]) assert.equal(ctl(w, 'show', '-p', property, '--value', w.unit).stdout.trim(), value);
    assert.equal(read(envFile(a.build_dir)), oldEnv);
    assert.equal(fs.existsSync(envFile(b.build_dir)), false);
    assert.deepEqual(actions(w).slice(before), Array(fault === 'reload' ? 2 : 1).fill('--user daemon-reload'));
    assert.deepEqual(events(w, 1), [], 'no Host turn on rollback');
    const after = actions(w).length;
    const next = ok(w, 'start');
    assert.equal(next.activation, 'upgrade');
    assert.equal(current(w), b.build_dir);
    assert.deepEqual(actions(w).slice(after), ['--user daemon-reload', '--user start ' + w.unit]);
    assert.deepEqual(events(w, 1).map(row => row.build), [b.build_dir], 'only the candidate was started');
  });
}

for (const fault of ['foreign fragment', 'unknown SubState', 'unknown MainPID', 'nonzero MainPID']) {
  test('2j pre-load rollback stays unconfirmed without positive previous-stop proof: ' + fault, () => {
    const w = fixture('no-proof-' + fault.replaceAll(' ', '-')), a = deploy(w), b = variant(w, 'next-model');
    askStop(w);
    const [property, response] = fault === 'foreign fragment' ? ['FragmentPath', 'echo /etc/systemd/user/"$unit"; exit 0']
      : fault === 'nonzero MainPID' ? ['MainPID', 'echo 2147483647; exit 0'] : [fault.split(' ')[1], 'exit 1'];
    managerEdit(w, stock => stock.replace('  daemon-reload)\n', '  daemon-reload)\n' +
      '    touch "$state_dir/injected"; exit 1\n').replace(property + ')',
      property + ') if [ -e "$state_dir/injected" ]; then ' + response + '; fi; '));
    const before = actions(w).length, failed = result(run(w, 'start'), 1, 'E_ENGINE');
    assert.equal(failed.rollback.confirmed, false);
    assert.equal(failed.rollback.secrets_env, 'kept_unconfirmed');
    assert.deepEqual(actions(w).slice(before), ['--user daemon-reload']);
    assert.deepEqual(events(w, 1), []);
    assert.equal(current(w), b.build_dir);
    for (const release of [a, b]) assert.ok(fs.existsSync(envFile(release.build_dir)));
  });
}

for (const fault of ['unloaded', 'foreign', 'stale']) {
  test('start gate refuses a manager fragment that is ' + fault + ' after a reported successful reload', () => {
    const w = fixture('loaded-proof-' + fault), a = deploy(w), b = variant(w, 'next-model');
    askStop(w);
    const [property, value] = fault === 'unloaded' ? ['LoadState', 'not-found']
      : fault === 'foreign' ? ['FragmentPath', '/etc/systemd/user/' + w.unit]
      // The real lookup path and both drop-in paths stay identical across releases.
      : ['EnvironmentFiles', envFile(a.build_dir) + ' (ignore_errors=no)'];
    managerEdit(w, stock => stock.replace(property + ')', property + ')\n' +
      '        if [ "$(readlink ' + path.join(w.root, 'current') + ')" = "' + b.build_dir + '" ]; then\n' +
      '          printf "%s\\n" "' + value + '"; return 0\n' +
      '        fi; '));
    const before = actions(w).length, failed = result(run(w, 'start'), 1, 'E_UNIT');
    assert.equal(failed.local_check.detail, 'the manager has not loaded the expected fragment for this start');
    assert.equal(failed.service_manager_start, null);
    assert.deepEqual(actions(w).slice(before), ['--user daemon-reload'], 'no start or stop on unproved identity');
    assert.equal(failed.rollback.confirmed, false);
    assert.ok(fs.existsSync(envFile(a.build_dir)) && fs.existsSync(envFile(b.build_dir)));
  });
}

for (const verb of ['start', 'restart']) {
  test('2j kitchen gate refuses an engine ' + verb + ' of the previous release during stopped rollback', () => {
    const w = fixture('old-' + verb), a = deploy(w), b = variant(w, 'next-model');
    askStop(w);
    unhealthy(w, b.build_dir);
    const options = preload(w, `
const install = Deployment.prototype._install;
Deployment.prototype._install = function (units, oldUnits, build, planned, service, ...rest) {
  install.call(this, units, oldUnits, build, planned, service, ...rest);
  if (service === 'none') {
    // Simulate an engine regression after the restore reload, with the pointer, fragment and uptake all valid.
    this.runner([...this.systemctl, ${JSON.stringify(verb)}, ${JSON.stringify(w.unit)}]);
  }
};`);
    const before = actions(w).length;
    const done = run(w, 'start', options);
    assert.deepEqual(actions(w).slice(before),
      ['--user daemon-reload', '--user start ' + w.unit, '--user stop ' + w.unit, '--user daemon-reload']);
    const refused = result(done, 1, 'E_UNIT');
    assert.match(refused.msg, /cannot start the previous release of a stopped upgrade/u);
    assert.equal(current(w), a.build_dir);
    assert.deepEqual(events(w, 1).map(row => row.build), [b.build_dir]);
  });
}

test('a stopped build upgrade can update the local check after the Kitchen CLI moves', () => {
  const w = fixture('upgrade-moved-cli'), a = ok(w, 'prepare');
  // Both releases use today's format. Only the CLI path and the agent model change.
  const earlier = path.join(w.tools, 'kitchen.mjs');
  fs.copyFileSync(BUNDLE_CLI, earlier);
  const first = result(kitchen(w, node, ['start', '--decl', w.decl], {
    cli: earlier, extraEnv: { XDG_RUNTIME_DIR: path.join(w.scratch, 'xdg') },
  }));
  assert.equal(first.request_id, a.request_id);
  const b = variant(w, 'next-model');
  const verify = result(run(w, 'verify'), 3, 'E_CHECK');
  assert.deepEqual(verify.checks.filter(c => !c.ok).map(c => c.name), ['unit.local_check']);
  const file = dropin(w), saved = path.join(w.home, 'local-check.conf');
  const recorded = () => JSON.parse(read(keep(w, 'local-check.json'))).sha256s;
  askStop(w);
  const oldBody = read(file);
  assert.ok(oldBody.includes(earlier));
  assert.ok(recorded().includes(sha256(oldBody)));
  result(run(w, 'start'), 1, 'E_UNIT_CONFLICT');
  assert.equal(read(file), oldBody);
  fs.renameSync(file, saved);
  const upgraded = ok(w, 'start');
  assert.equal(upgraded.previous, a.build_dir);
  assert.equal(upgraded.request_id, b.request_id);
  assert.equal(upgraded.local_check.loaded, true);
  assert.equal(read(saved), oldBody);
  assert.ok(read(file).includes(BUNDLE_CLI));
  assert.ok(recorded().includes(sha256(read(file))));
  assert.equal(ok(w, 'verify').ok, true);
  assert.equal(ok(w, 'start').activation, 'same_release');
  assert.equal(ok(w, 'remove').confirmed, true);
  assert.equal(fs.existsSync(file), false);
});

test('only a stopped upgrade with a recorded local check can claim an absent drop-in', () => {
  const w = fixture('upgrade-claim'), a = deploy(w);
  variant(w, 'next-model');
  const file = dropin(w), saved = path.join(w.home, 'local-check.conf');
  const record = keep(w, 'local-check.json'), original = read(record);
  const refused = () => {
    const before = actions(w).length;
    result(run(w, 'start'), 1, 'E_UNIT_CONFLICT');
    assertNoSwitch(w, a, before);
  };
  fs.renameSync(file, saved);
  refused(); // Still running.
  assert.equal(fs.existsSync(file), false);
  askStop(w);
  const foreign = '[Service]\nTimeoutStopSec=17\n';
  fs.writeFileSync(file, foreign);
  refused();
  assert.equal(read(file), foreign);
  assert.equal(read(record), original);
  fs.unlinkSync(file);
  fs.unlinkSync(record);
  refused(); // No ownership history.
  assert.equal(fs.existsSync(file), false);
  fs.renameSync(saved, file);
  refused(); // Even the expected bytes cannot be adopted during an upgrade.
  assert.equal(fs.existsSync(record), false);
});

test('2j reports a missing deployed locator without promising start will repair it', () => {
  const w = fixture('missing-locator'), a = deploy(w), before = actions(w).length;
  fs.unlinkSync(keep(w, 'unit-locator'));
  for (const op of ['verify', 'start']) {
    const refused = result(run(w, op), 3, 'E_CHECK');
    const local = refused.checks.find(check => check.name === 'unit.local_check');
    assert.equal(local.ok, false);
    assert.match(local.detail, /no matching locator: start refuses/u);
  }
  assertNoSwitch(w, a, before);
  assert.equal(fs.existsSync(keep(w, 'unit-locator')), false);
});

function failedUpgrade(label, stopped, mutation) {
  const w = fixture(label, { values: true });
  const a = deploy(w, oldValue), b = variant(w, 'next-model'), original = read(envFile(a.build_dir));
  if (stopped) {
    askStop(w);
    fs.writeFileSync(fake(w, 'hold-fragment'), fragment(w, b.build_dir) + '\n');
  }
  unhealthy(w, b.build_dir);
  mutation?.(w, a, b);
  const before = actions(w).length;
  let failed, pid;
  try {
    failed = result(run(w, 'start'), 1, 'E_ENGINE');
    if (stopped) {
      pid = Number(read(path.join(w.tools, 'live-at-health-failure')));
      assert.ok(pid > 1, 'candidate Host was really alive at health failure');
    }
    assert.equal(read(envFile(a.build_dir)), original, 'previous credentials untouched');
    return { w, a, b, failed, actions: actions(w).slice(before), pid, aliveAfter: pid ? alive(pid) : false };
  } finally {
    const file = fake(w, w.unit + '.pid');
    if (fs.existsSync(file)) {
      const started = Number(read(file));
      if (started > 1 && alive(started)) process.kill(started, 'SIGTERM');
    }
  }
}

for (const stopped of [false, true]) {
  test('2j health failure restores the exact previous policy and ' + (stopped ? 'stopped state; live candidate PID is gone' : 'running state'), () => {
    const x = failedUpgrade('rolled-back-' + stopped, stopped), { w, a, b } = x;
    assert.equal(x.failed.rollback.confirmed, true);
    assert.equal(x.failed.rollback.secrets_env, 'removed');
    assert.equal(current(w), a.build_dir);
    assert.equal(ok(w, 'verify --local').request_id, a.request_id);
    assert.equal(ctl(w, 'show', '-p', 'FragmentPath', '--value', w.unit).stdout.trim(), path.join(w.paths.unit_dir, w.unit));
    assert.equal(ctl(w, 'show', '-p', 'ActiveState', '--value', w.unit).stdout.trim(), stopped ? 'inactive' : 'active');
    assert.equal(fs.existsSync(envFile(b.build_dir)), false);
    if (stopped) {
      assert.equal(ctl(w, 'show', '-p', 'MainPID', '--value', w.unit).stdout.trim(), '0');
      assert.equal(ctl(w, 'show', '-p', 'SubState', '--value', w.unit).stdout.trim(), 'dead');
      assert.equal(x.aliveAfter, false);
      assert.deepEqual(x.actions, ['--user daemon-reload', '--user start ' + w.unit, '--user stop ' + w.unit, '--user daemon-reload']);
      assert.deepEqual(events(w, 1).map(row => row.build), [b.build_dir], 'old Host never asked to start');
      assert.equal(fs.existsSync(fake(w, 'rollback-health')), false, 'no running health on a stopped rollback');
      assert.match(read(keep(w, 'systemctl-calls.log')), /stopped-upgrade allowed --user stop /u);
    } else {
      assert.deepEqual(events(w, 1).map(row => row.build), [b.build_dir, a.build_dir]);
    }
  });
}

for (const variant of ['refuses stop', 'claims stop while PID lives', 'foreign fragment', 'previous fragment', 'claims inactive previous fragment']) {
  test('2j unconfirmed stopped rollback retains everything: ' + variant, () => {
    const { w, a, b, failed, actions: calls, aliveAfter } = failedUpgrade(variant.replaceAll(' ', '-'), true, (w, a) => {
      if (variant === 'refuses stop' || variant === 'claims stop while PID lives') {
        managerEdit(w, stock => stock.replace('\n  stop)\n', variant === 'refuses stop' ?
          '\n  stop) exit 1 ;;\n  unreachable)\n' : '\n  stop) echo inactive >"$state_dir/$unit.state"; exit 0 ;;\n  unreachable)\n')
          .replace('MainPID) if', 'MainPID) if [ "$s" = inactive ]; then echo 0; exit 0; fi; if'));
      } else {
        if (variant === 'claims inactive previous fragment') {
          // A successful candidate reload/start must make the pre-load exception ineligible, even if
          // every show property later describes the previous unit as stopped while the candidate lives.
          managerEdit(w, stock => stock.replace('    case "$property" in\n',
            '    if [ -e "$state_dir/health-failed" ]; then\n' +
            '      case "$property" in ActiveState) echo inactive; exit 0 ;; SubState) echo dead; exit 0 ;; MainPID) echo 0; exit 0 ;; esac\n' +
            '    fi\n    case "$property" in\n'));
        }
        const wrong = variant === 'foreign fragment' ? '/etc/systemd/user/' + w.unit : fragment(w, a.build_dir);
        managerEdit(w, stock => stock.replace('FragmentPath) ', 'FragmentPath) if [ -e "$state_dir/health-failed" ]; then echo "' + wrong + '"; exit 0; fi; '));
      }
    });
    assert.equal(failed.rollback.confirmed, false);
    assert.equal(failed.rollback.secrets_env, 'kept_unconfirmed');
    assert.match(failed.rollback.inspect, /systemctl --user status .*readlink/u);
    assert.equal(calls.filter(line => line.startsWith('--user stop')).length, variant.endsWith('fragment') ? 0 : 1);
    assert.equal(aliveAfter, true);
    assert.equal(current(w), b.build_dir, 'no write over an unconfirmed stopped candidate');
    for (const release of [a, b]) assert.ok(fs.existsSync(envFile(release.build_dir)));
  });
}

test('2j kitchen independently refuses cleanup when manager lies after running rollback', () => {
  const { w, a, b, failed } = failedUpgrade('lying-manager', false, w => managerEdit(w,
    stock => stock.replace('FragmentPath) ', 'FragmentPath) if [ -e "$state_dir/rollback-health" ]; then echo /etc/systemd/user/"$unit"; exit 0; fi; ')));
  assert.equal(current(w), a.build_dir, 'engine restored pointer');
  assert.equal(failed.rollback.confirmed, false);
  assert.match(failed.rollback.inspect, /inspect the unit fragment/u);
  assert.equal(failed.rollback.secrets_env, 'kept_unconfirmed');
  for (const release of [a, b]) assert.ok(fs.existsSync(envFile(release.build_dir)));
});

test('2j failed same-build rotation keeps byte-identical old environment', () => {
  const w = fixture('failed-same', { values: true });
  const a = deploy(w, oldValue), file = envFile(a.build_dir), bytes = fs.readFileSync(file);
  newSecrets(w, newValue); // Host still expects old.
  const failed = result(run(w, 'start'), 1, 'E_ENGINE');
  assert.equal(failed.rollback.confirmed, true);
  assert.equal(failed.rollback.secrets_env, 'kept_current');
  assert.deepEqual(fs.readFileSync(file), bytes);
  assert.equal(current(w), a.build_dir);
  assert.equal(ok(w, 'verify --local').request_id, a.request_id);
});

test('2j guard start mode is restart-only; stopped-upgrade can start or stop only its unit', () => {
  const log = path.join(scratch, 'guard.log');
  for (const [mode, verb, unit, status] of [
    ['stopped-upgrade', 'stop', 'b.service', 97], ['stopped-upgrade', 'stop', 'a.service', 0],
    ['start', 'stop', 'a.service', 97], ['start', 'stop', 'b.service', 97], ['start', 'start', 'a.service', 97],
    ['start', 'restart', 'a.service', 0], ['stopped-upgrade', 'start', 'a.service', 0],
    ['stopped-upgrade', 'start', 'b.service', 97],
  ]) assert.equal(spawnSync(guard, [mode, log, 'a.service', '/usr/bin/true', '--user', verb, unit]).status, status);
});

test('2j sweep reports foreign directories and symlinks not_owned, removes only proven noncurrent environment', () => {
  const w = fixture('sweep'), a = deploy(w), b = variant(w, 'next-model');
  const foreign = path.join(path.dirname(a.build_dir), '1'.repeat(64)), linked = path.join(path.dirname(a.build_dir), '2'.repeat(64));
  fs.mkdirSync(foreign, { mode: 0o700 });
  fs.writeFileSync(envFile(foreign), 'not kitchen’s file\n');
  fs.symlinkSync(foreign, linked);
  const cleanup = ok(w, 'start').secrets_cleanup;
  assert.deepEqual(cleanup.not_owned, [path.basename(foreign), path.basename(linked)]);
  assert.deepEqual(cleanup.removed, [a.request_id]);
  assert.equal(read(envFile(foreign)), 'not kitchen’s file\n');
  assert.equal(read(envFile(linked)), 'not kitchen’s file\n');
  assert.equal(current(w), b.build_dir);
  assert.equal(fs.existsSync(envFile(a.build_dir)), false);
});

test('2j N1: next confirmed first start sweeps an earlier unconfirmed first-start environment after hand retirement', () => {
  const w = fixture('hand-retired', { values: true }), a = ok(w, 'prepare');
  newSecrets(w, oldValue);
  unhealthy(w, a.build_dir);
  const manager = path.join(w.tools, 'systemctl'), original = read(manager);
  managerEdit(w, stock => stock.replace('\n  stop)\n', '\n  stop) exit 1 ;;\n  unreachable)\n'));
  const failed = result(run(w, 'start'), 1, 'E_ENGINE');
  assert.equal(failed.rollback.secrets_env, 'kept_unconfirmed');
  const old = envFile(a.build_dir);
  assert.ok(fs.existsSync(old));
  // Hand-retire the surviving unit, leaving all build files, including its environment.
  fs.writeFileSync(manager, original);
  askStop(w);
  fs.unlinkSync(path.join(w.paths.unit_dir, w.unit));
  fs.unlinkSync(path.join(w.paths.unit_dir, 'default.target.wants', w.unit));
  assert.equal(ctl(w, 'daemon-reload').status, 0);
  const b = variant(w, 'new-first');
  const next = ok(w, 'start');
  assert.equal(next.activation, 'first');
  assert.equal(current(w), b.build_dir);
  assert.deepEqual(next.secrets_cleanup.removed, [a.request_id]);
  assert.equal(fs.existsSync(old), false);
});

test('2j N2: each anchored unlink immediately fsyncs the same opened build directory', () => {
  const w = fixture('fsync'), a = deploy(w), b = variant(w, 'next-model');
  const preload = path.join(w.tools, 'sync.cjs'), log = path.join(w.tools, 'sync.log');
  fs.writeFileSync(preload, `const fs = require('node:fs');
const unlink = fs.unlinkSync, sync = fs.fsyncSync;
let pending;
fs.unlinkSync = file => {
  const m = /^\\/proc\\/self\\/fd\\/(\\d+)\\/secrets\\.env$/.exec(file);
  unlink(file);
  if (m) { pending = +m[1]; fs.appendFileSync(${JSON.stringify(log)}, 'unlink ' + fs.readlinkSync('/proc/self/fd/' + pending) + '\\n'); }
};
fs.fsyncSync = fd => {
  if (fd === pending) fs.appendFileSync(${JSON.stringify(log)}, 'fsync ' + fs.readlinkSync('/proc/self/fd/' + fd) + '\\n');
  return sync(fd);
};
require('node:module').syncBuiltinESMExports();
`);
  const out = result(run(w, 'start', { extraEnv: { NODE_OPTIONS: '--require ' + preload } }));
  assert.equal(current(w), b.build_dir);
  assert.deepEqual(out.secrets_cleanup.removed, [a.request_id]);
  assert.equal(read(log), 'unlink ' + a.build_dir + '\nfsync ' + a.build_dir + '\n');
});

test('2j N3: SIGKILL after rollback but before unlink leaves candidate; next confirmed activation heals it', () => {
  const w = fixture('kill-rollback', { values: true }), a = deploy(w, oldValue), b = variant(w, 'unhealthy-next');
  unhealthy(w, b.build_dir);
  const preload = path.join(w.tools, 'kill.cjs');
  fs.writeFileSync(preload, `const fs = require('node:fs');
const unlink = fs.unlinkSync;
fs.unlinkSync = file => {
  if (/^\\/proc\\/self\\/fd\\/\\d+\\/secrets\\.env$/.test(file)) process.kill(process.pid, 'SIGKILL');
  return unlink(file);
};
require('node:module').syncBuiltinESMExports();
`);
  const interrupted = run(w, 'start', { extraEnv: { NODE_OPTIONS: '--require ' + preload } });
  assert.equal(interrupted.status, null);
  assert.equal(interrupted.lines, 0, 'no receipt after SIGKILL');
  assert.equal(current(w), a.build_dir);
  assert.equal(ctl(w, 'show', '-p', 'FragmentPath', '--value', w.unit).stdout.trim(), path.join(w.paths.unit_dir, w.unit));
  assert.equal(ctl(w, 'show', '-p', 'ActiveState', '--value', w.unit).stdout.trim(), 'active');
  assert.ok(fs.existsSync(envFile(b.build_dir)));
  write(w.decl, w.baseDecl);
  const next = ok(w, 'start');
  assert.equal(next.engine.apply.changed, false);
  assert.deepEqual(next.secrets_cleanup.removed, [b.request_id]);
  assert.equal(fs.existsSync(envFile(b.build_dir)), false);
  assert.ok(fs.existsSync(envFile(a.build_dir)));
});

test('2j O4: early engine refusal is privately logged without the opened values', () => {
  const w = fixture('early-refused', { values: true }), a = deploy(w, oldValue);
  const preload = path.join(w.tools, 'mode-race.cjs');
  fs.writeFileSync(preload, `const fs = require('node:fs');
const open = fs.openSync;
fs.openSync = (file, ...args) => {
  if (file === ${JSON.stringify(path.join(w.root, '.deploy-lock'))}) fs.chmodSync(${JSON.stringify(w.paths.secrets_file)}, 0o644);
  return open(file, ...args);
};
require('node:module').syncBuiltinESMExports();
`);
  const before = actions(w).length, logBefore = read(keep(w, 'kitchen.log')).length;
  const failed = run(w, 'start --human', { extraEnv: { NODE_OPTIONS: '--require ' + preload } });
  const denial = result(failed, 1, 'E_ENGINE');
  assert.equal(denial.engine_error_code, 'E_SECRETS_MODE');
  assert.equal(denial.changed, false);
  assertNoSwitch(w, a, before);
  const newLog = read(keep(w, 'kitchen.log')).slice(logBefore);
  assert.match(newLog, /"engine_refused":"E_SECRETS_MODE".*secrets file check failed/u);
  assert.ok(!(newLog + failed.stdout + failed.stderr).includes(oldValue));
});

function plugin(w, treatment) {
  const source = `export function check(r) {
    const result = { protocol: r.protocol, hook: r.hook, checks: [{ name: 'upgrade_fixture', ok: true }] };
    if (r.phase === 'upgrade') {
      const { from, to } = r.transition;
      if (from.id !== 'fixture' || to.id !== 'fixture' || from.version !== 1 || to.version !== 2) throw new Error('wrong transition');
      const treatment = ${JSON.stringify(treatment)};
      if (treatment === 'empty') result.checks = [];
      else if (treatment !== 'irrelevant') {
        result.compatibility = { from: treatment === 'wrong_from' ? 'a'.repeat(64) : from.sha256,
          to: treatment === 'wrong_to' ? 'b'.repeat(64) : to.sha256, compatible: treatment !== 'false', basis: 'fixture' };
        if (treatment === 'red') result.checks[0].ok = false;
      }
    }
    return result;
  }\n`;
  const input = 'compatibility.mjs';
  putObject(w.inputs, input, source);
  return { input, sha256: sha256(source), capabilities: ['check'] };
}
function changedStack(w, treatment, version = 2) {
  const bytes = read(w.objects.bun) + '\n# second stack\n';
  putObject(w.inputs, 'bun', bytes);
  return { ...w.baseDecl, profile: { id: 'fixture', version },
    pins: { ...w.baseDecl.pins, bun: { ...w.baseDecl.pins.bun, sha256: sha256(bytes) } },
    ...(treatment ? { plugin: plugin(w, treatment) } : {}) };
}

test('2j profile upgrades fail closed except for a positive result attributable to both digests', () => {
  const w = fixture('profile', { profile: true }), a = deploy(w);
  const prior = ok(w, 'verify --local').profile;
  const cases = [
    ['empty', 3, 'E_CHECK', /schema/u], ['irrelevant', 3, 'E_CHECK', /schema/u],
    ['wrong_from', 3, 'E_CHECK', /different transition/u], ['wrong_to', 3, 'E_CHECK', /different transition/u],
    ['false', 3, 'E_CHECK', /did not confirm/u], ['red', 3, 'E_CHECK', /red check/u],
    [null, 3, 'E_CHECK', /no compatibility check/u], ['same_version', 2, 'E_DECL', /new profile version/u],
    ['other_id', 3, 'E_CHECK', /agent type/u],
  ];
  for (const [treatment, status, code, msg] of cases) {
    write(w.decl, treatment === 'other_id' ? { ...w.baseDecl, profile: { id: 'different', version: 1 } } :
      treatment === 'same_version' ? changedStack(w, null, 1) : changedStack(w, treatment));
    const named = ok(w, 'prepare'), before = actions(w).length;
    const refused = result(run(w, 'start'), status, code);
    assert.match(refused.msg, msg, String(treatment));
    assert.equal(refused.changed, false);
    if (treatment === null) assert.equal(refused.compatibility, 'unsupported');
    if (treatment === 'other_id') assert.ok(refused.checks.some(check => check.name === 'profile.change' && !check.ok));
    else if (status === 3) assert.ok(refused.checks.some(check => check.name === 'template.compatibility' && !check.ok));
    assertNoSwitch(w, a, before);
    assert.equal(fs.existsSync(envFile(named.build_dir)), false);
  }
  write(w.decl, changedStack(w, 'positive'));
  const b = ok(w, 'prepare'), accepted = ok(w, 'start');
  assert.equal(current(w), b.build_dir);
  assert.notEqual(accepted.profile.sha256, prior.sha256);
  assert.deepEqual(accepted.compatibility, { from: prior.sha256, to: accepted.profile.sha256, compatible: true, basis: 'fixture' });
});

test('2j plugin-only upgrade uses the target plugin and keeps profile, drop-in and state', () => {
  const w = fixture('plugin-only', { profile: true }), a = deploy(w);
  const before = treeInventory(w.paths.store), body = fs.readFileSync(dropin(w));
  write(w.decl, { ...w.baseDecl, plugin: plugin(w, 'positive') });
  const b = ok(w, 'prepare'), next = ok(w, 'start');
  assert.notEqual(a.request_id, b.request_id);
  assert.equal(next.activation, 'upgrade');
  assert.equal(next.compatibility, 'not_required');
  assert.ok(ok(w, 'verify --local').checks.some(check => check.name === 'template.upgrade_fixture'));
  assert.deepEqual(treeInventory(w.paths.store), before);
  assert.deepEqual(fs.readFileSync(dropin(w)), body);
});

function frozenDigest(w, files) {
  return sha256(JSON.stringify({ domain: 'connectome.kitchen-frozen/v1', paths: files, files: files.map(relative => {
    const full = path.join(w.paths.pack, relative), st = fs.statSync(full);
    return { path: relative, mode: st.mode & 0o777, size: String(st.size), sha256: sha256(fs.readFileSync(full)) };
  }) }));
}

test('2j agreement-only change refuses while running, then applies stopped and local verifies the new bytes', () => {
  const w = fixture('agreed', { frozen: true }), a = deploy(w);
  const paths = w.baseDecl.state.pack.frozen;
  fs.appendFileSync(path.join(w.paths.pack, paths[0]), '\noperator revision\n');
  assert.equal(result(run(w, 'verify --local'), 3, 'E_CHECK').request_id, a.request_id);
  const digest = frozenDigest(w, paths);
  write(w.decl, { ...w.baseDecl, agreed: { pack: digest } });
  const inventory = treeInventory(w.paths.pack), b = ok(w, 'prepare'), before = actions(w).length;
  const refused = result(run(w, 'start'), 1, 'E_UNIT');
  assert.deepEqual(refused.agreement_changed, { pack: { from: 'marker', to: digest } });
  assertNoSwitch(w, a, before);
  askStop(w);
  const activated = ok(w, 'start');
  assert.deepEqual(activated.agreement_changed, refused.agreement_changed);
  const local = ok(w, 'verify --local');
  assert.equal(local.request_id, b.request_id);
  assert.match(local.checks.find(c => c.name === 'state.pack.frozen').detail, new RegExp(digest));
  assert.deepEqual(treeInventory(w.paths.pack), inventory, 'no seed write or state migration');
});

test('2j frozen-list change requires both lists and an explicit agreement, accepted stopped', () => {
  const w = fixture('changed-frozen', { frozen: true }), a = deploy(w);
  const next = structuredClone(w.baseDecl), paths = ['meta/extraction-plan.md'];
  next.state.pack.frozen = paths;
  write(w.decl, next);
  const red = result(run(w, 'verify'), 3, 'E_CHECK');
  const digest = frozenDigest(w, paths);
  const check = red.checks.find(check => check.name === 'state.pack.frozen');
  assert.equal(check.ok, false);
  for (const word of ['["meta/purpose.md"]', '["meta/extraction-plan.md"]', digest, 'agree by setting `agreed.pack`'])
    assert.ok(check.detail.includes(word));
  assert.equal(current(w), a.build_dir);
  askStop(w);
  next.agreed = { pack: digest };
  write(w.decl, next);
  ok(w, 'prepare');
  assert.equal(ok(w, 'start').activation, 'upgrade');
  assert.ok(ok(w, 'verify --local').checks.find(check => check.name === 'state.pack.frozen').ok);
});

test('2j README upgrade sequence with fetched template commits, stable digest across a commit, and reuse on return', async () => {
  const { acrossCommits } = await import('../kitchen/upgrade-world.mjs');
  acrossCommits({ scratch: path.join(scratch, 'readme'), driver });
});

test('2j upgrade refuses when reload cannot take up the existing blocking local check', () => {
  const w = fixture('upgrade-uptake'), a = deploy(w), b = variant(w, 'next-model');
  const originalDropin = fs.readFileSync(dropin(w));
  managerEdit(w, stock => stock.replace('NeedDaemonReload)', 'NeedDaemonReload) echo yes ;;\n      unused)'));
  const before = actions(w).length;
  const refused = result(run(w, 'start'), 1, 'E_UNIT');
  assert.match(refused.msg, /cannot take up the existing local check/u);
  assert.deepEqual(actions(w).slice(before), ['--user daemon-reload']);
  assert.equal(current(w), a.build_dir);
  assert.equal(events(w).length, 1);
  assert.equal(fs.existsSync(envFile(b.build_dir)), false);
  assert.deepEqual(fs.readFileSync(dropin(w)), originalDropin);
});

test('2j unconfirmed success never sweeps the previous environment', () => {
  const w = fixture('unconfirmed-success'), a = deploy(w), b = variant(w, 'next-model');
  const log = path.join(w.tools, 'health-calls');
  managerEdit(w, stock => stock.replace('FragmentPath) ', 'FragmentPath) if grep -Fxq ' + b.build_dir + ' ' + log +
    '; then echo /etc/systemd/user/"$unit"; exit 0; fi; '));
  const failed = result(run(w, 'start'), 1, 'E_UNIT');
  assert.match(failed.msg, /activation could not be confirmed/u);
  assert.equal(failed.engine.apply.changed, true, 'engine reported success');
  assert.equal(current(w), b.build_dir);
  assert.equal(failed.secrets_cleanup, undefined);
  for (const build of [a, b]) assert.ok(fs.existsSync(envFile(build.build_dir)));
});
