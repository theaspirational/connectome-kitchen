// Kitchen slice 1: third-round regression tests.
// The CLI runs as a fresh process through test/kitchen/driver.mjs, as in kitchen-flow.test.js. The sandbox is a fresh
// 0700 directory under the account's home: the unit's own `verify --local` runs with no host model.
//
// The stand-in service manager (test/kitchen/fake-systemctl) models, since this round, what the reviewer modeled: an
// empty `ExecStartPre=` resets the list built so far, for execution and for `show` alike; and a `-` before the command
// ignores its failure (`ignore_errors=yes` in `show`). `show` loads a unit not loaded yet, as a reference does.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { world, kitchen, sha256File, ROOT } from '../kitchen/world.mjs';
import { stoppedBindingGuard } from '../../dist/kitchen/ops.js';
import { locatorPath, readCurrentRelease } from '../../dist/kitchen/release.js';
import { realHost } from '../../dist/io/host.js';

const SCRATCH = fs.mkdtempSync(path.join(os.homedir(), '.kitchen-test-review3-'));
fs.chmodSync(SCRATCH, 0o700);
test.after(() => fs.rmSync(SCRATCH, { recursive: true, force: true }));
const DRIVER = path.resolve('test/kitchen/driver.mjs');
const NODE = process.execPath;
const ACCOUNT = os.userInfo().username;
const VERIFIED_LAUNCHER = 'launcher verified, external server commit expected but not verified';

const make = (label, options = {}) => world({ scratch: path.join(SCRATCH, label), node: NODE, account: ACCOUNT, ...options });
const run = (w, argv, extraEnv = {}) => kitchen(w, NODE, [...argv, '--decl', w.decl], { driver: DRIVER, extraEnv });
function ok(result, op) {
  assert.equal(result.lines, 1, op + ': one stdout line');
  assert.equal(result.status, 0, op + ': ' + JSON.stringify(result.receipt?.core).slice(0, 3000));
  return result.receipt.core;
}
const systemctl = (w, ...args) => spawnSync(path.join(w.tools, 'systemctl'), ['--user', ...args], { env: { ...process.env, HOME: w.home }, encoding: 'utf8' });
const fake = (w, leaf) => path.join(w.tools, 'fake-systemd', leaf);
const state = w => { try { return fs.readFileSync(fake(w, w.unit + '.state'), 'utf8').trim(); } catch { return 'inactive'; } };
const red = result => (result.receipt.core.checks ?? []).filter(check => !check.ok).map(check => check.name);
const journal = w => { try { return fs.readFileSync(fake(w, w.unit + '.journal'), 'utf8'); } catch { return ''; } };
const hostTurns = w => journal(w).split('\n').filter(line => line === 'mock host: one mock turn done').length;
const localRuns = w => journal(w).split('\n').filter(line => line.includes('"local_only":true')).length;
const dropinDir = w => path.join(w.paths.unit_dir, w.unit + '.d');
const dropin = w => path.join(dropinDir(w), '50-kitchen-local-check.conf');
const recordFile = w => path.join(w.root, 'kitchen', 'local-check.json');
const localCheck = result => result.receipt.core.checks.find(check => check.name === 'unit.local_check');
function started(label, options) {
  const w = make(label, options);
  ok(run(w, ['prepare']), 'prepare');
  ok(run(w, ['start']), 'start');
  return w;
}
/** mkdir -p with every directory it makes 0755, whatever the umask: the engine refuses group-writable ancestors. */
function mkdirs(directory) {
  if (fs.existsSync(directory)) return;
  mkdirs(path.dirname(directory));
  fs.mkdirSync(directory);
  fs.chmodSync(directory, 0o755);
}
/** kitchen's own ExecStartPre= line, as the drop-in has it. */
const kitchenLine = w => fs.readFileSync(dropin(w), 'utf8').split('\n').find(line => line.startsWith('ExecStartPre='));

test('a cleanly inactive unit with no saved stop interval gets actionable guidance', () => {
  const w = started('no-stop-timestamp');
  assert.equal(systemctl(w, 'stop', w.unit).status, 0);
  const deployed = readCurrentRelease(locatorPath(path.join(w.root, 'kitchen')), process.getuid(), realHost);
  const guard = () => stoppedBindingGuard({ decl: deployed.decl, unit: w.unit }, deployed);
  const recheck = guard();
  fs.writeFileSync(fake(w, 'zero-stop-timestamp'), '');
  for (const check of [guard, recheck]) {
    assert.throws(check, { code: 'E_UNIT',
      message: /must stay enabled and must have stopped at least once since the user manager started/u });
  }
});

test('R3 P1: a first start whose local check the manager does not take up is refused before the restart: no Host turn', () => {
  const w = make('first-reset');
  ok(run(w, ['prepare']), 'prepare');
  // An operator's later drop-in that resets the pre-start list (systemd.service(5): an empty assignment).
  mkdirs(dropinDir(w));
  const operator = '[Service]\nExecStartPre=\n';
  fs.writeFileSync(path.join(dropinDir(w), '99-operator.conf'), operator);
  for (const attempt of ['first', 'retry']) {
    const refused = run(w, ['start']);
    assert.equal(hostTurns(w), 0, attempt + ': no Host turn ran');
    assert.equal(localRuns(w), 0, attempt + ': nothing ran at all');
    assert.notEqual(state(w), 'active', attempt + ': the unit is not running');
    assert.equal(refused.status, 1, attempt + ': ' + JSON.stringify(refused.receipt.core).slice(0, 2000));
    assert.equal(refused.receipt.core.error_code, 'E_UNIT', attempt);
    assert.equal(refused.receipt.core.first_start, true);
    assert.match(refused.receipt.core.msg, /no Host turn/u);
    assert.equal(fs.existsSync(path.join(w.root, 'current')), false, attempt + ': the engine took the first install back');
    assert.equal(fs.existsSync(path.join(w.paths.unit_dir, w.unit)), false, attempt + ': no unit link');
    assert.equal(fs.existsSync(dropin(w)), false, attempt + ': kitchen\'s drop-in removed again');
    assert.equal(fs.readFileSync(path.join(dropinDir(w), '99-operator.conf'), 'utf8'), operator, attempt + ': the operator\'s drop-in is kept');
    const calls = fs.readFileSync(fake(w, 'calls.log'), 'utf8');
    assert.ok(!calls.includes('restart ' + w.unit), attempt + ': the engine\'s restart never reached the manager');
  }
  // Without the reset, the same first start runs the local check before the Host.
  fs.rmSync(path.join(dropinDir(w), '99-operator.conf'));
  const start = ok(run(w, ['start']), 'start');
  assert.equal(start.local_check.loaded, true);
  assert.equal(hostTurns(w), 1);
  assert.equal(localRuns(w), 1);
  const lines = journal(w).split('\n');
  assert.ok(lines.findIndex(line => line.includes('"local_only":true')) < lines.indexOf('mock host: one mock turn done'), 'the local check ran first');
});

test('R3 P1: the stand-in manager models an empty ExecStartPre= and a "-" prefix for execution and show alike', () => {
  const w = started('fake-model');
  systemctl(w, 'stop', w.unit);
  const line = kitchenLine(w);
  fs.writeFileSync(path.join(dropinDir(w), '99-operator.conf'), '[Service]\nExecStartPre=\nExecStartPre=-' + line.slice('ExecStartPre='.length) + '\n');
  systemctl(w, 'daemon-reload');
  const shown = systemctl(w, 'show', '-p', 'ExecStartPre', '--value', w.unit).stdout;
  assert.equal((shown.match(/\{ path=/gu) ?? []).length, 1, 'the reset left one record: ' + shown);
  assert.match(shown, /ignore_errors=yes/u);
  // Executed with its failure ignored: a red local check (no secrets file) does not fail this start.
  fs.renameSync(w.paths.secrets_file, w.paths.secrets_file + '.away');
  const turns = hostTurns(w);
  assert.equal(systemctl(w, 'restart', w.unit).status, 0, 'the failing, ignored pre-start does not fail the start');
  assert.equal(hostTurns(w), turns + 1);
  fs.renameSync(w.paths.secrets_file + '.away', w.paths.secrets_file);
});

test('R3 P2: uptake requires kitchen\'s command as a blocking record (ignore_errors=no), and reads the records structurally', async () => {
  const w = started('blocking');
  ok(run(w, ['verify']), 'verify, before');
  // A later operator drop-in keeps kitchen's argv, but with its failure ignored: the same argv, not blocking.
  const line = kitchenLine(w);
  fs.writeFileSync(path.join(dropinDir(w), '99-operator.conf'), '[Service]\nExecStartPre=\nExecStartPre=-' + line.slice('ExecStartPre='.length) + '\n');
  systemctl(w, 'daemon-reload');
  const shown = systemctl(w, 'show', '-p', 'ExecStartPre', '--value', w.unit).stdout;
  assert.ok(shown.includes('argv[]=' + line.slice('ExecStartPre='.length) + ' ;'), 'the manager shows kitchen\'s argv');
  const verify = run(w, ['verify']);
  assert.equal(verify.status, 3);
  assert.deepEqual(red(verify), ['unit.local_check']);
  assert.match(localCheck(verify).detail, /ignore_errors=yes/u);
  // A stopped unit is not started on that definition.
  systemctl(w, 'stop', w.unit);
  const turns = hostTurns(w);
  const start = run(w, ['start']);
  assert.equal(start.status, 1);
  assert.equal(start.receipt.core.error_code, 'E_UNIT');
  assert.equal(hostTurns(w), turns, 'no Host turn');
  // The record parser: whitespace is not significant; an unreadable shape is not taken up (fail closed).
  const { execRecords } = await import(path.join(ROOT, 'dist/kitchen/ops.js'));
  const record = '{ path=/n ; argv[]=/n a b ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }';
  assert.deepEqual(execRecords(record + ' ' + record.replace('=no', '=yes')), [{ path: '/n', argv: '/n a b', ignore_errors: 'no' }, { path: '/n', argv: '/n a b', ignore_errors: 'yes' }]);
  assert.deepEqual(execRecords('{path=/n;argv[]=/n a b;ignore_errors=no}'), [{ path: '/n', argv: '/n a b', ignore_errors: 'no' }]);
  assert.deepEqual(execRecords(''), []);
  for (const bad of ['{ path=/n ; argv[]=/n a ; b ; ignore_errors=no }', '{ path=/n ; argv[]=/n }', 'path=/n argv[]=/n', '{ path=/n ; argv[]=/n { x } ; ignore_errors=no }', '{ path=/n ; argv[]=/n ; ignore_errors=maybe }'])
    assert.equal(execRecords(bad), null, bad);
  // The separator variant the reviewer tried is read, not stranded.
  fs.rmSync(path.join(dropinDir(w), '99-operator.conf'));
  systemctl(w, 'daemon-reload');
  const ctl = path.join(w.tools, 'systemctl'), body = fs.readFileSync(ctl, 'utf8');
  fs.writeFileSync(ctl, body.replace('argv[]=$line ;', 'argv[]=$line;'));
  ok(run(w, ['verify']), 'verify, separator without the space');
  fs.writeFileSync(ctl, body.replace('ignore_errors=$ignore', 'ignore_errors=yes'));
  const yes = run(w, ['verify']);
  assert.equal(yes.status, 3, 'the reviewer\'s probe: the same argv reported ignore_errors=yes');
  assert.match(localCheck(yes).detail, /ignore_errors=yes/u);
  fs.writeFileSync(ctl, body);
});

test('R3 P2: an unverified OKFy launcher is never labelled verified, on every receipt, refusals included', () => {
  const w = make('okfy-bad');
  const text = fs.readFileSync(w.decl, 'utf8'), right = sha256File(w.recipe.mcpServers.memory.args[0]);
  fs.writeFileSync(w.decl, text.replace(right, '0b3f' + 'f'.repeat(60)));
  const unverified = (result, op) => {
    const okfy = result.receipt.core.externals.memory;
    assert.ok(okfy, op + ': names OKFy: ' + JSON.stringify(result.receipt.core).slice(0, 1500));
    assert.equal(okfy.launcher_verified, false, op);
    assert.equal(okfy.commit_verified, false, op);
    assert.notEqual(okfy.provenance, VERIFIED_LAUNCHER, op + ': the verified-launcher label is only for a verified launcher');
    assert.match(okfy.provenance, /launcher NOT verified/u, op);
  };
  const planned = ok(run(w, ['plan']), 'plan');
  unverified({ receipt: { core: planned } }, 'plan');
  unverified(run(w, ['prepare']), 'prepare');
  const verify = run(w, ['verify']);
  assert.equal(verify.status, 3);
  unverified(verify, 'verify');
  const start = run(w, ['start']);
  assert.equal(start.receipt.core.error_code, 'E_NOT_PREPARED');
  unverified(start, 'start refused because the launcher refusal prevented preparation');
  // A thrown refusal names it too: an occupied pack path on a fresh root.
  const other = make('okfy-bad-thrown');
  fs.writeFileSync(other.decl, fs.readFileSync(other.decl, 'utf8').replace(right, '0b3f' + 'f'.repeat(60)));
  mkdirs(other.paths.pack);
  const refused = run(other, ['prepare']);
  assert.equal(refused.receipt.core.error_code, 'E_STATE_EXISTS');
  unverified(refused, 'prepare refused');
  const notPrepared = run(other, ['start']);
  assert.equal(notPrepared.receipt.core.error_code, 'E_NOT_PREPARED');
  unverified(notPrepared, 'start refused');
  // With the pinned bytes: the exact verified-launcher label, on success and on a refusal alike.
  const good = make('okfy-good');
  assert.equal(ok(run(good, ['plan']), 'plan').externals.memory.provenance, VERIFIED_LAUNCHER);
  const goodRefused = run(good, ['start']);
  assert.equal(goodRefused.receipt.core.error_code, 'E_NOT_PREPARED');
  assert.equal(goodRefused.receipt.core.externals.memory.launcher_verified, true);
  assert.equal(goodRefused.receipt.core.externals.memory.provenance, VERIFIED_LAUNCHER);
});

test('R3 P2: the documented fresh deployment runs as written, is backup-safe, and keeps the operator\'s drop-ins', () => {
  const w = started('fresh');
  const operator = '[Service]\nEnvironment=OPERATOR_NOTE=kept\n';
  fs.writeFileSync(path.join(dropinDir(w), '60-operator.conf'), operator);
  systemctl(w, 'daemon-reload');
  // The old pack has memory of its own (a commit beyond the seed), and the store a file.
  fs.writeFileSync(path.join(w.paths.pack, 'notes', 'old.md'), 'old memory\n');
  const git = (...args) => spawnSync('git', ['-C', w.paths.pack, ...args], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: w.home, GIT_CONFIG_NOSYSTEM: '1' } });
  git('add', '--all'); git('commit', '--quiet', '-m', 'old memory');
  const oldHead = git('rev-parse', 'HEAD').stdout.trim();
  fs.writeFileSync(path.join(w.paths.store, 'old-session'), 'x');
  // The documented block, extracted from docs/kitchen-cli.md and run as it is written there.
  const docs = fs.readFileSync(path.join(ROOT, 'docs/kitchen-cli.md'), 'utf8');
  const block = /```sh\n(# kitchen: fresh-deployment procedure[^]*?)```/u.exec(docs)?.[1];
  assert.ok(block, 'the docs hold the procedure');
  const backup = path.join(w.home, 'kitchen-backup');
  const done = spawnSync('/bin/sh', ['-c', block], { encoding: 'utf8', env: { PATH: w.tools + ':/usr/bin:/bin', HOME: w.home,
    UNIT: w.unit, UNIT_DIR: w.paths.unit_dir, ROOT: w.root, PACK: w.paths.pack, STORE: w.paths.store, BACKUP: backup } });
  assert.equal(done.status, 0, done.stderr);
  // The backup holds the whole old deployment; nothing was deleted.
  assert.equal(spawnSync('git', ['-C', path.join(backup, 'pack'), 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim(), oldHead, 'the old pack, with its memory');
  assert.equal(fs.readFileSync(path.join(backup, 'store', 'old-session'), 'utf8'), 'x');
  assert.ok(fs.existsSync(path.join(backup, 'root', 'kitchen', 'state', 'pack.json')), 'the ownership marker went with the root');
  assert.ok(fs.lstatSync(path.join(backup, 'unit', w.unit)).isSymbolicLink());
  assert.ok(fs.existsSync(path.join(backup, 'unit', 'dropins', '50-kitchen-local-check.conf')));
  assert.ok(fs.existsSync(path.join(backup, 'unit', 'dropins', '90-connectome-env.conf')));
  assert.equal(fs.readFileSync(path.join(dropinDir(w), '60-operator.conf'), 'utf8'), operator, 'the operator\'s drop-in stays');
  // The fresh deployment.
  const prepared = ok(run(w, ['prepare']), 'prepare after the procedure');
  assert.equal(prepared.state.find(row => row.key === 'pack').created, true, 'a new pack from the seed');
  assert.equal(git('rev-parse', 'HEAD').stdout.trim(), w.seedCommit);
  ok(run(w, ['verify']), 'verify');
  const start = ok(run(w, ['start']), 'start');
  assert.equal(start.first_start, true);
  ok(run(w, ['verify']), 'verify after');
  assert.equal(fs.readFileSync(path.join(dropinDir(w), '60-operator.conf'), 'utf8'), operator, 'still the operator\'s');
  assert.equal(fs.existsSync(path.join(w.paths.store, 'old-session')), false, 'a new store');
  // And the documented failure mode: the root alone removed leaves a pack no marker names.
  const v = started('fresh-root-only');
  systemctl(v, 'stop', v.unit);
  fs.rmSync(path.join(v.paths.unit_dir, v.unit)); fs.rmSync(path.join(v.paths.unit_dir, 'default.target.wants', v.unit)); fs.rmSync(dropinDir(v), { recursive: true });
  fs.rmSync(v.root, { recursive: true });
  assert.equal(run(v, ['prepare']).receipt.core.error_code, 'E_STATE_EXISTS', 'as the docs say: the pack must be moved too');
});

test('R3 P3: writing the ownership record is an effect of start, also when the publication fails after it', () => {
  const w = started('record');
  // The adoption case: the identical drop-in on a running unit, no record.
  fs.rmSync(recordFile(w));
  const adopted = ok(run(w, ['start']), 'start: adoption');
  assert.ok(fs.existsSync(recordFile(w)));
  assert.equal(adopted.changed, true);
  assert.ok(adopted.changes.includes('ownership record ' + recordFile(w)), JSON.stringify(adopted.changes));
  // Nothing to write: no such change.
  const again = ok(run(w, ['start']), 'start: unchanged');
  assert.ok(!again.changes.some(change => change.startsWith('ownership record ')), JSON.stringify(again.changes));
  // A first claim whose publication fails after the record was written.
  systemctl(w, 'stop', w.unit);
  fs.rmSync(dropin(w));
  fs.rmSync(recordFile(w));
  fs.chmodSync(dropinDir(w), 0o555);
  let failed;
  try { failed = run(w, ['start']); } finally { fs.chmodSync(dropinDir(w), 0o755); }
  assert.equal(failed.status, 1);
  assert.ok(fs.existsSync(recordFile(w)), 'the record was written');
  assert.ok(failed.receipt.core.changes.includes('ownership record ' + recordFile(w)), JSON.stringify(failed.receipt.core.changes));
});

test('R3 P3: a prepare that reuses a published pack or cook checkout recovers journaled scratch, and counts foreign ones', async () => {
  const w = make('postpublish');
  const crash = kitchen(w, NODE, ['prepare', '--decl', w.decl], { driver: DRIVER,
    extraEnv: { KITCHEN_TEST_STATE_STEP: 'after-rename', KITCHEN_TEST_STATE_ACTION: 'crash' } });
  assert.equal(crash.status, 99);
  const { journaledScratch, scratchJournal } = await import(path.join(ROOT, 'dist/kitchen/state.js'));
  const decl = { paths: { root: w.root } };
  const parent = path.dirname(w.paths.pack);
  const packScratch = path.join(parent, fs.readdirSync(parent).find(leaf => leaf.startsWith('.pack.kitchen-new-')));
  const first = ok(run(w, ['prepare']), 'prepare recovers published pack');
  assert.equal(first.state.find(row => row.key === 'pack').recovery.recovered, 1);
  assert.equal(fs.existsSync(packScratch), false);
  const cookParent = path.dirname(first.cook.path);
  const cook = journaledScratch(decl, cookParent, '.' + w.cookCommit.slice(0, 12) + '.kitchen-new-', 'cook checkout');
  const foreign = path.join(parent, '.pack.kitchen-new-operator');
  fs.mkdirSync(foreign);
  fs.writeFileSync(path.join(foreign, 'keep.txt'), 'mine\n');
  const again = ok(run(w, ['prepare']), 'prepare again');
  assert.equal(again.state.find(row => row.key === 'pack').created, false);
  assert.equal(again.state.find(row => row.key === 'pack').recovery.uncertain, 1, 'the foreign directory is counted');
  assert.equal(again.cook.created, false);
  assert.equal(again.cook.recovered_temporary, 1, 'the cook\'s journaled scratch');
  assert.equal(fs.existsSync(cook.dir), false);
  assert.equal(fs.readFileSync(path.join(foreign, 'keep.txt'), 'utf8'), 'mine\n', 'never removed for its name');
  assert.deepEqual(fs.readdirSync(scratchJournal(decl)), [], 'the journal holds nothing pending');
  assert.ok(again.changes.some(change => /^removed 1 temporary cook checkout/u.test(change)), JSON.stringify(again.changes));
  // And on the next one, the foreign directory is still counted.
  assert.equal(ok(run(w, ['prepare']), 'prepare a third time').state.find(row => row.key === 'pack').recovery.uncertain, 1);
});

test('R3 residual P2: kitchen never replaces a drop-in body, its own earlier one included; the operator updates it', () => {
  const w = started('update');
  systemctl(w, 'stop', w.unit);
  const body = fs.readFileSync(dropin(w), 'utf8');
  const earlier = body.replace(' verify --local', ' verify  --local');
  fs.writeFileSync(dropin(w), earlier);
  const record = JSON.parse(fs.readFileSync(recordFile(w), 'utf8'));
  fs.writeFileSync(recordFile(w), JSON.stringify({ ...record, sha256s: [sha256File(dropin(w)), ...record.sha256s] }));
  const recordBytes = fs.readFileSync(recordFile(w));
  const refused = run(w, ['start']);
  assert.equal(fs.readFileSync(dropin(w), 'utf8'), earlier, 'not replaced');
  assert.ok(fs.readFileSync(recordFile(w)).equals(recordBytes), 'nothing written');
  assert.equal(refused.status, 1);
  assert.equal(refused.receipt.core.error_code, 'E_UNIT_CONFLICT');
  assert.equal(refused.receipt.core.changed, false);
  const verify = run(w, ['verify']);
  assert.equal(verify.status, 3);
  assert.match(localCheck(verify).detail, /does not replace it/u);
  assert.equal(state(w), 'inactive');
  // The documented operator update: stopped, checked against the record, moved out, then start.
  assert.ok(JSON.parse(fs.readFileSync(recordFile(w), 'utf8')).sha256s.includes(sha256File(dropin(w))));
  fs.renameSync(dropin(w), path.join(w.home, 'old-local-check.conf'));
  ok(run(w, ['start']), 'start after the operator\'s update');
  assert.equal(fs.readFileSync(dropin(w), 'utf8'), body);
  ok(run(w, ['verify']), 'verify');
});
