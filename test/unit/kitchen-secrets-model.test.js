// The secrets model, Kitchen side (engine side in stable-launch-secrets-model.test.js and stable-launch-secrets-record.test.js).
// Kitchen and the engine write a release's secret files only by creating a new
// file of their own, never overwrite or delete one they did not create in the same operation, and refuse an existing
// file of unknown origin; this holds for stable launch and for an opt-off start after the stable launcher was removed.
// The hold: when it cannot be written, the report says it is NOT set; when it is set, the next restart starts nothing.
// The world is the connector fixture's agent opted in with `launch: stable` (see kitchen-stable-launch.test.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { connectorFixtures, expect, NAMES, STDIO, VALUES } from '../kitchen/connector-fixture.mjs';
import { git, kitchen, privateScratch, putObject, sha256 } from '../kitchen/world.mjs';
import { spawnSync } from 'node:child_process';
import { launcherText, unitText } from '../../dist/stable-launch.js';
import { launchCheck } from '../../dist/kitchen/launch-check.js';
import { runPlugin, PROTOCOL } from '../../dist/kitchen/plugin.js';
import { OPT_IN_REFUSED } from '../../dist/kitchen/ops.js';
import { realHost } from '../../dist/io/host.js';

const root = privateScratch('secrets-model');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const { launch, fixture, reports, assertIsolated } = connectorFixtures(root);

const lines = file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
const jsonl = file => lines(file).map(line => JSON.parse(line));
const calls = w => lines(path.join(w.tools, 'fake-systemd', 'calls.log'));
const unitVerbs = list => list.map(line => line.split(' ')[1]).filter(verb => ['start', 'restart', 'stop', 'daemon-reload'].includes(verb));
const admissions = w => jsonl(path.join(w.tools, 'admissions.jsonl'));
const hostRuns = w => jsonl(path.join(w.tools, 'host-executions')).map(run => run.build);
const unitState = w => { try { return fs.readFileSync(path.join(w.tools, 'fake-systemd', w.unit + '.state'), 'utf8').trim(); } catch { return 'inactive'; } };
const current = w => fs.readlinkSync(path.join(w.root, 'current'));
const admitted = w => fs.readFileSync(path.join(w.root, 'admitted'), 'utf8').split('\n')[0];
const hostCommit = w => /^  host: \{commit: ([0-9a-f]{40})/mu.exec(fs.readFileSync(w.decl, 'utf8'))[1];
/** Another release of the same agent: a declared setting the recipe binds, so the effective recipe and the build differ. */
const release = (w, greeting) => {
  const text = fs.readFileSync(w.decl, 'utf8').replace(/^settings: .*\n/mu, '');
  fs.writeFileSync(w.decl, text + 'settings: {greeting: ' + greeting + '}\n');
};
const stableWorld = (label, stable = {}) => {
  const w = fixture(label, { stable });
  fs.writeFileSync(path.join(w.tools, 'host-executions'), '');
  return w;
};
const secretsIn = w => fs.writeFileSync(w.paths.secrets_file, JSON.stringify(w.values) + '\n');
/** A new exact Host pin: one more commit of the world's Host repository, its bundle pinned in the declaration. */
const newHostPin = (w, label) => {
  const dir = path.join(w.work, 'host');
  fs.writeFileSync(path.join(dir, 'RELEASE'), label + '\n');
  git(['-C', dir, 'add', '--all']);
  git(['-C', dir, 'commit', '--quiet', '-m', 'host ' + label]);
  const commit = git(['-C', dir, 'rev-parse', 'HEAD']), out = path.join(w.work, 'host-' + label + '.bundle');
  git(['-C', dir, 'bundle', 'create', '--quiet', out, 'main']);
  const bytes = fs.readFileSync(out);
  putObject(w.inputs, 'connectome-host.bundle', bytes);
  const pinned = /^  host: \{commit: [0-9a-f]{40}, input: connectome-host\.bundle, sha256: [0-9a-f]{64}\}$/mu;
  const text = fs.readFileSync(w.decl, 'utf8');
  assert.match(text, pinned);
  fs.writeFileSync(w.decl, text.replace(pinned, '  host: {commit: ' + commit + ', input: connectome-host.bundle, sha256: ' + sha256(bytes) + '}'));
  return commit;
};
const SCRIPT = 'extensions/bundle-memory/scripts/preflight-bundle-memory.ts';

const ctlTrace = (w, number, act) => {
  // The fake manager, wrapped: on its call `number` (1-based), `act` (shell) runs after the call is logged.
  const ctl = path.join(w.tools, 'systemctl'), tally = path.join(w.tools, 'call-tally');
  fs.writeFileSync(ctl, fs.readFileSync(ctl, 'utf8').replace('set -eu', 'set -eu\nn=$(cat ' + tally + ' 2>/dev/null || echo 0); n=$((n+1)); echo $n > ' + tally
    + '; if [ $n = ' + number + ' ]; then ' + act + '; fi'));
};

test('1. start B: an operator file created at B/secrets.env during the final manager show is never overwritten; start refuses, A is untouched', () => {
  const w = stableWorld('callback');
  const a = expect(launch(w, ['prepare'])).build_dir;
  secretsIn(w);
  expect(launch(w, ['start']));
  release(w, 'release-b');
  const b = expect(launch(w, ['prepare'])).build_dir, env = path.join(b, 'secrets.env');
  const before = calls(w).length, runs = hostRuns(w).length;
  // The third manager call of start is the last show before the engine writes.
  ctlTrace(w, 3, 'printf "operator\\n" > ' + env + '; chmod 600 ' + env);
  const result = launch(w, ['start']);
  assert.notEqual(result.status, 0, result.stdout);
  assert.equal(fs.readFileSync(env, 'utf8'), 'operator\n', 'kept, never overwritten');
  assert.match(result.receipt.core.msg, /existing secret file/u, result.receipt.core.msg);
  assert.equal(current(w), a);
  assert.deepEqual(unitVerbs(calls(w).slice(before)), [], 'A is neither stopped nor restarted');
  assert.equal(hostRuns(w).length, runs);
  assert.equal(unitState(w), 'active');
  assert.equal(fs.existsSync(path.join(b, 'secret-files')), false, 'nothing of B was left behind');
});

test('2. stable remove, then an opt-off start of a new release: A\'s replaced secrets.env is never deleted', () => {
  const w = stableWorld('mixed', { plugin: 'bundle-memory', hostScripts: [SCRIPT] });
  const a = expect(launch(w, ['prepare'])).build_dir;
  secretsIn(w);
  expect(launch(w, ['start']));
  const env = path.join(a, 'secrets.env');
  fs.rmSync(env);
  fs.writeFileSync(env, 'operator\n', { mode: 0o600 });
  expect(launch(w, ['remove']));
  assert.equal(fs.readFileSync(env, 'utf8'), 'operator\n');
  fs.writeFileSync(w.decl, fs.readFileSync(w.decl, 'utf8').replace('launch: stable\n', ''));
  release(w, 'opt-off');
  expect(launch(w, ['prepare']));
  const core = expect(launch(w, ['start']));
  assert.equal(fs.readFileSync(env, 'utf8'), 'operator\n', 'an opt-off start in a root that held a stable release deletes no secret file');
  assert.ok(core.secrets_cleanup.left.includes(env), JSON.stringify(core.secrets_cleanup));
  assert.deepEqual(core.secrets_cleanup.removed, []);
});

test('3. start B after A: Kitchen deletes none of A\'s secret files (an earlier operation wrote them); they are listed for the operator', () => {
  const w = stableWorld('left');
  const a = expect(launch(w, ['prepare'])).build_dir;
  secretsIn(w);
  expect(launch(w, ['start']));
  const files = [path.join(a, 'secrets.env'), ...STDIO.map(server => path.join(a, 'secret-files', NAMES[server].env))];
  const inodes = files.map(file => fs.statSync(file).ino);
  release(w, 'release-b');
  const b = expect(launch(w, ['prepare'])).build_dir;
  const core = expect(launch(w, ['start']));
  assert.equal(current(w), b);
  assert.deepEqual(files.map(file => fs.statSync(file).ino), inodes, 'every file of A is left as it is');
  assert.deepEqual(core.secrets_cleanup.removed, []);
  assert.deepEqual(core.secrets_cleanup.left, [...files].sort());
});

test('4. rotated secrets on the active release: refused before any change, naming the files; nothing is overwritten', () => {
  const w = stableWorld('rotate');
  const a = expect(launch(w, ['prepare'])).build_dir;
  secretsIn(w);
  expect(launch(w, ['start']));
  const env = path.join(a, 'secrets.env'), ino = fs.statSync(env).ino, bytes = fs.readFileSync(env);
  const name = Object.keys(w.values)[0];
  fs.writeFileSync(w.paths.secrets_file, JSON.stringify({ ...w.values, [name]: w.values[name] + '-rotated' }) + '\n');
  const before = calls(w).length;
  const result = launch(w, ['start']);
  assert.notEqual(result.status, 0, result.stdout);
  assert.match(result.receipt.core.msg, /existing secret file/u, result.receipt.core.msg);
  assert.equal(fs.statSync(env).ino, ino);
  assert.ok(fs.readFileSync(env).equals(bytes));
  assert.deepEqual(unitVerbs(calls(w).slice(before)), []);
  assert.equal(unitState(w), 'active');
});

test('5. FRESH_CHECK_FAILED uncertain and the root unwritable: the hold is set before the restart, so the next manager restart runs no Host', () => {
  const w = stableWorld('hold');
  expect(launch(w, ['prepare']));
  secretsIn(w);
  expect(launch(w, ['start']));
  fs.rmSync(path.join(w.root, 'admitted'));
  fs.writeFileSync(path.join(w.tools, 'fake-systemd', 'timeout-after-start'), '');
  const ctl = path.join(w.tools, 'systemctl');
  // The restart runs to its end, then the root can no longer be written, then the call fails.
  fs.writeFileSync(ctl, fs.readFileSync(ctl, 'utf8').replace('rm -f "$state_dir/timeout-after-start"; exit 1',
    'rm -f "$state_dir/timeout-after-start"; chmod 500 ' + w.root + '; exit 1'));
  let result;
  try { result = launch(w, ['start']); } finally { fs.chmodSync(w.root, 0o700); }
  const core = result.receipt.core, fresh = core.launch?.reconciled?.fresh;
  assert.equal(result.status, 1, result.stdout);
  assert.ok(fresh, JSON.stringify(core.launch));
  assert.equal(fresh.outcome, 'uncertain');
  assert.equal(fresh.held, true, 'the check took the armed hold before it ran anything');
  assert.match(core.msg, /the launch hold is set/u);
  assert.doesNotMatch(core.msg, /NOT set/u);
  assert.ok(fs.existsSync(path.join(w.root, 'launch.hold')));
  const runs = hostRuns(w).length;
  spawnSync(ctl, ['--user', 'restart', w.unit]);
  assert.equal(hostRuns(w).length, runs, 'the next manager restart starts no Host');
});

// The origin record (`state/secrets-model.json`, never removed): a root that held a stable release stays under the model,
// an existing secret file is used only if the record names its inode, and a doubtful tree is left in place and named.
test('6. after stable → opt-off, pruning the old launch metadata and clearing the shared secret files does not turn the sweep back on: B\'s replaced secrets.env stays', () => {
  const w = stableWorld('prune', { plugin: 'bundle-memory', hostScripts: [SCRIPT] });
  const a = expect(launch(w, ['prepare'])).build_dir;
  secretsIn(w);
  expect(launch(w, ['start']));
  expect(launch(w, ['remove']));
  fs.writeFileSync(w.decl, fs.readFileSync(w.decl, 'utf8').replace('launch: stable\n', ''));
  release(w, 'opt-off');
  expect(launch(w, ['prepare']));
  expect(launch(w, ['start']));
  const b = current(w), env = path.join(b, 'secrets.env');
  for (const leaf of ['launch.env', 'check.sha256', 'checks']) fs.rmSync(path.join(a, leaf), { recursive: true, force: true });
  fs.renameSync(env, env + '.old');
  fs.writeFileSync(env, 'operator-new', { mode: 0o600 });
  fs.rmSync(path.join(w.root, 'state', 'secret-files'), { recursive: true });
  release(w, 'release-c');
  expect(launch(w, ['prepare']));
  const core = expect(launch(w, ['start']));
  assert.equal(fs.readFileSync(env, 'utf8'), 'operator-new', 'no sweep deletes a secret file this operation did not create');
  assert.ok(core.secrets_cleanup.left.includes(env), JSON.stringify(core.secrets_cleanup));
  assert.deepEqual(core.secrets_cleanup.removed, []);
});

test('7. a byte-identical operator copy of the active release\'s secrets.env (unknown origin) is refused, named and kept; A is untouched', () => {
  const w = stableWorld('copy');
  const a = expect(launch(w, ['prepare'])).build_dir;
  secretsIn(w);
  expect(launch(w, ['start']));
  const env = path.join(a, 'secrets.env'), bytes = fs.readFileSync(env);
  fs.rmSync(env);
  fs.writeFileSync(env, bytes, { mode: 0o600 });
  const ino = fs.statSync(env).ino, before = calls(w).length;
  const result = launch(w, ['start']);
  assert.notEqual(result.status, 0, result.stdout);
  assert.match(result.receipt.core.msg, /existing secret file/u, result.receipt.core.msg);
  assert.ok(result.receipt.core.msg.includes(env), result.receipt.core.msg);
  assert.equal(fs.statSync(env).ino, ino);
  assert.deepEqual(unitVerbs(calls(w).slice(before)), []);
  assert.equal(unitState(w), 'active');
});

test('8. prepare of a release whose unprepared build holds secret files: the doubtful tree is left in place and named for separate cleanup', () => {
  const w = stableWorld('discard');
  const a = expect(launch(w, ['prepare'])).build_dir;
  secretsIn(w);
  expect(launch(w, ['start']));
  const declA = fs.readFileSync(w.decl, 'utf8');
  release(w, 'release-b');
  expect(launch(w, ['prepare']));
  expect(launch(w, ['start']));
  // A: superseded, neither current nor admitted, its marker gone (an interrupted rebuild); its secret files stay.
  fs.rmSync(path.join(a, '.prepared'));
  const entries = fs.readdirSync(a).sort(), env = path.join(a, 'secrets.env'), ino = fs.statSync(env).ino;
  fs.writeFileSync(w.decl, declA);
  const result = launch(w, ['prepare']);
  assert.notEqual(result.status, 0, result.stdout);
  assert.match(result.receipt.core.msg, /left in place for separate cleanup: /u, result.receipt.core.msg);
  assert.ok(result.receipt.core.msg.includes(a), result.receipt.core.msg);
  assert.deepEqual(fs.readdirSync(a).sort(), entries, 'the tree is left in place');
  assert.equal(fs.statSync(env).ino, ino);
});

// A failure before the rollback begins carries its undo's report.

test('9. the origin record\'s write fails after B\'s secret files were created: the undo leaves B\'s secret-files directory, which holds an operator\'s file, and Kitchen names it', () => {
  const w = stableWorld('record-fault');
  const a = expect(launch(w, ['prepare'])).build_dir;
  secretsIn(w);
  expect(launch(w, ['start']));
  release(w, 'release-b');
  const b = expect(launch(w, ['prepare'])).build_dir, directory = path.join(b, 'secret-files');
  const before = calls(w).length;
  const result = kitchen(w, process.execPath, ['start', '--decl', w.decl],
    { driver: path.resolve('test/kitchen/driver.mjs'), extraEnv: { KITCHEN_TEST_MODEL_WRITE_FAULT: '1' } });
  assert.notEqual(result.status, 0, result.stdout);
  const msg = result.receipt.core.msg;
  assert.match(msg, /left in place for separate cleanup/u, msg);
  assert.ok(msg.includes(directory), msg);
  assert.deepEqual(fs.readdirSync(directory), ['OPERATOR_NOTE'], 'B\'s own files are undone; the operator\'s file and its directory stay');
  assert.equal(fs.existsSync(path.join(b, 'secrets.env')), false);
  assert.equal(current(w), a);
  assert.deepEqual(unitVerbs(calls(w).slice(before)), [], 'A is neither stopped nor restarted');
  assert.equal(unitState(w), 'active');
});
