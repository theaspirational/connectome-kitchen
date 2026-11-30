// Kitchen slice 1: rollback regressions. A first start whose activation
// fails, and whose rollback fails too (the manager refuses the engine's stop), leaves `current` gone and the unit and its
// wants link in place. Kitchen must not read the missing `current` as a retired unit: its local check stays on the
// surviving enabled unit. Successful rollback stays covered by
// kitchen-review3.test.js, where kitchen confirms the retirement and removes its drop-in again.
//
// The failures are modeled in the stand-in service manager: this world's copy of the stand-in manager
// fails `show -p ExecStartPre` (the gate cannot confirm uptake, so the engine's restart is refused) and `stop`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { world, kitchen } from '../kitchen/world.mjs';

const SCRATCH = fs.mkdtempSync(path.join(os.homedir(), '.kitchen-test-review4-'));
fs.chmodSync(SCRATCH, 0o700);
test.after(() => fs.rmSync(SCRATCH, { recursive: true, force: true }));
const DRIVER = path.resolve('test/kitchen/driver.mjs');
const NODE = process.execPath;
const ACCOUNT = os.userInfo().username;

const make = label => world({ scratch: path.join(SCRATCH, label), node: NODE, account: ACCOUNT });
const run = (w, argv) => kitchen(w, NODE, [...argv, '--decl', w.decl], { driver: DRIVER });
const systemctl = (w, ...args) => spawnSync(path.join(w.tools, 'systemctl'), ['--user', ...args], { env: { ...process.env, HOME: w.home }, encoding: 'utf8' });
const fake = (w, leaf) => path.join(w.tools, 'fake-systemd', leaf);
const journal = w => { try { return fs.readFileSync(fake(w, w.unit + '.journal'), 'utf8'); } catch { return ''; } };
const hostTurns = w => journal(w).split('\n').filter(line => line === 'mock host: one mock turn done').length;
const localRuns = w => journal(w).split('\n').filter(line => line.includes('"local_only":true')).length;
const dropin = w => path.join(w.paths.unit_dir, w.unit + '.d', '50-kitchen-local-check.conf');
const unitLink = w => path.join(w.paths.unit_dir, w.unit);
const wantsLink = w => path.join(w.paths.unit_dir, 'default.target.wants', w.unit);
const lexists = file => { try { fs.lstatSync(file); return true; } catch { return false; } };

/** A prepared world whose first start failed and whose rollback the manager refused; the manager then recovers. */
function failedRollback(label) {
  const w = make(label);
  const prepared = run(w, ['prepare']);
  assert.equal(prepared.status, 0, 'prepare: ' + JSON.stringify(prepared.receipt?.core).slice(0, 2000));
  const ctl = path.join(w.tools, 'systemctl'), stock = fs.readFileSync(ctl, 'utf8');
  assert.equal(stock.split('\n  stop)\n').length, 2);
  assert.equal(stock.split('      ExecStartPre)\n').length, 2);
  fs.writeFileSync(ctl, stock.replace('\n  stop)\n', '\n  stop) exit 1 ;;\n  unreachable)\n').replace('      ExecStartPre)\n', '      ExecStartPre) exit 1 ;;\n      never-match)\n'));
  const refused = run(w, ['start']);
  fs.writeFileSync(ctl, stock);
  return { w, refused };
}

test('R4 P2: a first start whose rollback stop fails keeps the local check on the surviving enabled unit', () => {
  const { w, refused } = failedRollback('failed-stop');
  const core = refused.receipt.core;
  assert.equal(refused.status, 1, JSON.stringify(core).slice(0, 3000));
  assert.equal(core.error_code, 'E_UNIT');
  assert.equal(core.first_start, true);
  assert.equal(hostTurns(w), 0, 'no Host turn');
  assert.match(String(core.engine?.apply?.msg), /rollback recovery also failed/u, 'the engine\'s rollback failed');
  assert.equal(lexists(path.join(w.root, 'current')), false, 'the engine removed current');
  assert.equal(lexists(unitLink(w)), true, 'the unit survives');
  assert.equal(lexists(wantsLink(w)), true, 'and stays enabled');
  // The P2: the check is not removed on a missing current alone.
  assert.equal(lexists(dropin(w)), true, 'kitchen\'s local check is kept');
  assert.ok(!core.changes.some(change => change.startsWith('local check removed again')), JSON.stringify(core.changes));
  assert.equal(core.rollback?.attempted, true);
  assert.equal(core.rollback?.confirmed, false, JSON.stringify(core.rollback));
  assert.match(core.rollback.detail, /unit link is there/u);
  assert.match(core.rollback.inspect, /systemctl --user status/u);
  assert.equal(core.local_check.kept, true);
  assert.match(core.msg, /could NOT confirm/u);
  assert.match(core.msg, /Inspect the remaining unit/u);
  // Once the manager recovers and reloads, the surviving unit holds kitchen's check as a blocking pre-start command.
  assert.equal(systemctl(w, 'daemon-reload').status, 0);
  const shown = systemctl(w, 'show', '-p', 'ExecStartPre', '--value', w.unit).stdout;
  assert.ok(shown.includes(' ' + NODE + ' ') && shown.includes('verify --local --locator ' + path.join(w.root, 'kitchen', 'unit-locator') + ' ; ignore_errors=no'), shown);
});

test('R4 P2: after the manager recovers, a start of the surviving unit with a red local check is blocked: zero Host turns', () => {
  const { w, refused } = failedRollback('red-after-recovery');
  assert.equal(refused.status, 1);
  assert.equal(hostTurns(w), 0);
  assert.equal(systemctl(w, 'daemon-reload').status, 0);
  // A red local check (the secrets file is gone): the manager's own start of the enabled unit, as on a boot.
  fs.renameSync(w.paths.secrets_file, w.paths.secrets_file + '.away');
  const managerStart = systemctl(w, 'start', w.unit);
  assert.notEqual(managerStart.status, 0, 'the pre-start check fails the start');
  assert.equal(localRuns(w), 1, 'the local check ran');
  assert.equal(hostTurns(w), 0, 'no Host turn');
  // Kitchen's own start refuses as well, before anything starts.
  const start = run(w, ['start']);
  assert.notEqual(start.status, 0, JSON.stringify(start.receipt?.core).slice(0, 2000));
  assert.equal(hostTurns(w), 0, 'still no Host turn');
});
