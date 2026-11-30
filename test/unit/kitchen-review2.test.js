// Kitchen slice 1: second-round regression tests.
// The CLI runs as a fresh process through test/kitchen/driver.mjs, as in kitchen-flow.test.js. The sandbox is a fresh
// 0700 directory under the account's home: the unit's own `verify --local` runs with no host model.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { world, kitchen, repinRecipe, sha256File } from '../kitchen/world.mjs';

const SCRATCH = fs.mkdtempSync(path.join(os.homedir(), '.kitchen-test-review2-'));
fs.chmodSync(SCRATCH, 0o700);
test.after(() => fs.rmSync(SCRATCH, { recursive: true, force: true }));
const DRIVER = path.resolve('test/kitchen/driver.mjs');
const NODE = process.execPath;
const ACCOUNT = os.userInfo().username;

const make = (label, options = {}) => world({ scratch: path.join(SCRATCH, label), node: NODE, account: ACCOUNT, ...options });
const run = (w, argv, extraEnv = {}) => kitchen(w, NODE, [...argv, '--decl', w.decl], { driver: DRIVER, extraEnv });
function ok(result, op) {
  assert.equal(result.lines, 1, op + ': one stdout line');
  assert.equal(result.status, 0, op + ': ' + JSON.stringify(result.receipt?.core).slice(0, 3000));
  return result.receipt.core;
}
const systemctl = (w, ...args) => spawnSync(path.join(w.tools, 'systemctl'), ['--user', ...args], { env: { ...process.env, HOME: w.home }, encoding: 'utf8' });
const fake = (w, leaf) => path.join(w.tools, 'fake-systemd', leaf);
const state = w => fs.readFileSync(fake(w, w.unit + '.state'), 'utf8').trim();
const red = result => (result.receipt.core.checks ?? []).filter(check => !check.ok).map(check => check.name);
const journal = w => { try { return fs.readFileSync(fake(w, w.unit + '.journal'), 'utf8'); } catch { return ''; } };
const hostTurns = w => journal(w).split('\n').filter(line => line === 'mock host: one mock turn done').length;
const localRuns = w => journal(w).split('\n').filter(line => line.includes('"local_only":true')).length;
const calls = w => { try { return fs.readFileSync(fake(w, 'calls.log'), 'utf8').trim().split('\n'); } catch { return []; } };
const dropin = w => path.join(w.paths.unit_dir, w.unit + '.d', '50-kitchen-local-check.conf');
/** Rewrites the declaration; with `recipe`, the recipe input too, and its pin. */
function redeclare(w, edit = text => text, recipe = null) {
  if (recipe) repinRecipe(w, JSON.stringify(recipe(JSON.parse(fs.readFileSync(w.objects['recipe.json'], 'utf8')))));
  fs.writeFileSync(w.decl, edit(fs.readFileSync(w.decl, 'utf8')));
}
function started(label, options) {
  const w = make(label, options);
  ok(run(w, ['prepare']), 'prepare');
  ok(run(w, ['start']), 'start');
  return w;
}
const build = w => fs.readlinkSync(path.join(w.root, 'current'));

test('R2 P1-1: OKFy is an external server through strict cook and activation, with the pack as the engine\'s private data', () => {
  const w = make('external');
  const memory = w.recipe.mcpServers.memory;
  assert.deepEqual(memory.source, { external: true }, 'the fixture recipe marks the OKFy server source.external');
  const prepared = ok(run(w, ['prepare']), 'prepare');
  const lock = JSON.parse(fs.readFileSync(path.join(prepared.build_dir, 'connectome.lock'), 'utf8'));
  assert.deepEqual(lock.external, [{ name: 'memory', command: memory.command }], 'cook\'s closed external row');
  const spec = JSON.parse(fs.readFileSync(path.join(prepared.build_dir, 'deployment.json'), 'utf8'));
  assert.deepEqual(spec.config.external_data_args, [{ server: 'memory', command: memory.command, args: memory.args, path: w.paths.pack, kind: 'dir' }]);
  const cookCalls = fs.readFileSync(path.join(w.root, 'stand-in-cook-calls.jsonl'), 'utf8');
  assert.ok(cookCalls.includes('"--strict"'), 'cook ran with --strict');
  const verified = ok(run(w, ['verify']), 'verify');
  assert.ok(verified.checks.some(check => check.name === 'external.memory.engine' && check.ok), 'the engine\'s external rules, green');
  const start = ok(run(w, ['start']), 'start: the activation checks the external server and the private pack');
  assert.equal(start.engine.apply.changed, true);
  assert.deepEqual(start.engine.apply.activate.external_data_args, spec.config.external_data_args, 'activated with the pack as private data');

  // The engine's rules are not loosened: a pack that is not exactly 0700 is red, and start refuses.
  systemctl(w, 'stop', w.unit);
  fs.chmodSync(w.paths.pack, 0o750);
  const loose = run(w, ['verify']);
  assert.equal(loose.status, 3);
  assert.ok(red(loose).includes('external.memory.engine'), JSON.stringify(red(loose)));
  assert.deepEqual(red(loose).filter(name => !name.startsWith('engine.')), ['state.pack.present', 'external.memory.engine'], 'and the engine itself refuses its plan');
  assert.match(loose.receipt.core.checks.find(check => check.name === 'external.memory.engine').detail, /^E_EXTERNAL_DATA_ARG/u);
  assert.equal(run(w, ['start']).status, 3);
  fs.chmodSync(w.paths.pack, 0o700);

  // A recipe whose memory server is not marked external is refused before the engine (cook --strict would refuse it).
  const v = make('external-unmarked');
  redeclare(v, text => text, recipe => { delete recipe.mcpServers.memory.source; return recipe; });
  const unmarked = run(v, ['plan']);
  assert.equal(unmarked.status, 1);
  assert.equal(unmarked.receipt.core.error_code, 'E_RECIPE');
  // An OKFy script this account owns is not root-maintained: prepare refuses before it writes anything.
  const x = make('external-owned');
  const own = path.join(x.inputs, 'okfy_stdio.py');
  fs.writeFileSync(own, '# not root-maintained\n', { mode: 0o644 });
  const script = x.recipe.mcpServers.memory.args[0];
  redeclare(x, text => text.replace(script, own).replace(sha256File(script), sha256File(own)), recipe => { recipe.mcpServers.memory.args[0] = own; return recipe; });
  const owned = run(x, ['prepare']);
  assert.equal(owned.status, 1);
  assert.equal(owned.receipt.core.error_code, 'E_HOST_PREREQ');
  assert.equal(fs.existsSync(x.paths.pack), false, 'nothing was written');
});

test('R2 P1-2: the local check counts only once the service manager has taken it up; a pending reload is retried, and a stopped unit is not started before', () => {
  const w = started('uptake');
  systemctl(w, 'stop', w.unit);
  // A deployment whose manager has no local check loaded: the drop-in is gone, and the manager reloaded.
  fs.rmSync(dropin(w));
  fs.rmSync(path.join(w.root, 'kitchen', 'local-check.json'), { force: true });
  assert.equal(systemctl(w, 'daemon-reload').status, 0);
  const turns = hostTurns(w), local = localRuns(w);
  // The reload fails: the manager keeps its prior definition.
  fs.writeFileSync(fake(w, 'fail-daemon-reload'), '');
  const first = run(w, ['start']);
  assert.equal(first.status, 1);
  assert.equal(first.receipt.core.error_code, 'E_UNIT');
  assert.equal(state(w), 'inactive', 'the stopped unit was not started');
  assert.equal(hostTurns(w), turns, 'no Host turn');
  assert.equal(fs.existsSync(dropin(w)), true, 'the files are on disk');
  const verified = run(w, ['verify']);
  assert.equal(verified.status, 3, 'matching bytes on disk are not an installed local check');
  assert.deepEqual(red(verified), ['unit.local_check']);
  // The retry asks for the reload again, and starts the unit only once the manager shows the check.
  fs.rmSync(fake(w, 'fail-daemon-reload'));
  const before = calls(w).length;
  const retry = ok(run(w, ['start']), 'retry');
  assert.ok(calls(w).slice(before).includes('--user daemon-reload'), 'the pending reload is asked for');
  assert.deepEqual(retry.service_manager_start, { asked: 'start ' + w.unit, ok: true });
  assert.equal(localRuns(w), local + 1, 'the unit ran the local check');
  assert.equal(hostTurns(w), turns + 1);
  ok(run(w, ['verify']), 'verify');
});

test('R2 P1-3: crash recovery removes only a temporary directory this root journaled and the directory proves; anything else is left for the operator', () => {
  const w = make('recovery');
  const parent = path.dirname(w.paths.pack);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const backup = path.join(parent, '.pack.kitchen-new-manual-backup');
  fs.mkdirSync(backup, { mode: 0o700 });
  fs.writeFileSync(path.join(backup, 'keep.txt'), 'an operator\'s file\n');
  // A prepare that dies just before publication: kill -9 of kitchen from the no-replace rename's python3.
  const killer = path.join(w.tools, 'python3-killer');
  fs.writeFileSync(killer, '#!/bin/sh\nkill -9 $PPID\nsleep 5\n', { mode: 0o755 });
  redeclare(w, text => text.replace('  git: /usr/bin/git', '  git: /usr/bin/git\n  python3: ' + killer));
  const crashed = run(w, ['prepare']);
  assert.notEqual(crashed.status, 0, 'the prepare died');
  assert.equal(fs.existsSync(w.paths.pack), false);
  const leftovers = fs.readdirSync(parent).filter(leaf => leaf !== '.pack.kitchen-new-manual-backup');
  assert.equal(leftovers.length, 1, 'the dead prepare left its temporary directory');
  redeclare(w, text => text.replace('\n  python3: ' + killer, ''));
  const prepared = ok(run(w, ['prepare']), 'prepare after the crash');
  assert.equal(prepared.state.find(row => row.key === 'pack').recovery.recovered, 1, 'the journaled one is recovered');
  assert.equal(prepared.state.find(row => row.key === 'pack').recovery.uncertain, 1, 'the other is counted for the operator');
  assert.deepEqual(fs.readdirSync(parent).sort(), ['.pack.kitchen-new-manual-backup', 'pack']);
  assert.equal(fs.readFileSync(path.join(backup, 'keep.txt'), 'utf8'), 'an operator\'s file\n', 'never removed for its name');
  assert.deepEqual(fs.readdirSync(path.join(w.root, 'kitchen', 'state')).filter(leaf => leaf.endsWith('.pending')), [], 'the journal holds nothing pending');
});

test('R2 P2-4: start refuses an unmanaged drop-in where its own goes, and tells a first claim from an update', () => {
  const w = started('conflict');
  systemctl(w, 'stop', w.unit);
  const operator = '[Service]\nTimeoutStopSec=17\n';
  fs.writeFileSync(dropin(w), operator);
  const refused = run(w, ['start']);
  assert.equal(refused.status, 1);
  assert.equal(refused.receipt.core.error_code, 'E_UNIT_CONFLICT');
  assert.equal(refused.receipt.core.changed, false);
  assert.equal(fs.readFileSync(dropin(w), 'utf8'), operator, 'the operator\'s bytes are kept');
  assert.equal(state(w), 'inactive');
  // A drop-in with exactly kitchen's bytes and no record is kitchen's: claimed, not refused.
  fs.rmSync(dropin(w));
  ok(run(w, ['start']), 'start: a first claim');
  const body = fs.readFileSync(dropin(w), 'utf8');
  fs.rmSync(path.join(w.root, 'kitchen', 'local-check.json'));
  systemctl(w, 'stop', w.unit);
  ok(run(w, ['start']), 'start: kitchen\'s own bytes without a record');
  const record = JSON.parse(fs.readFileSync(path.join(w.root, 'kitchen', 'local-check.json'), 'utf8'));
  assert.deepEqual(record.sha256s, [sha256File(dropin(w))]);
  // An update: a body kitchen published earlier (a CLI or Node path since moved). Review 3 (residual P2): kitchen cannot
  // replace it conditionally and atomically, so it refuses, and the operator moves it aside (docs/kitchen-cli.md).
  systemctl(w, 'stop', w.unit);
  const earlier = body.replace(' verify --local', ' verify --local ') ;
  fs.writeFileSync(dropin(w), earlier);
  fs.writeFileSync(path.join(w.root, 'kitchen', 'local-check.json'), JSON.stringify({ ...record, sha256s: [require_sha(earlier), ...record.sha256s] }));
  const update = run(w, ['start']);
  assert.equal(update.status, 1);
  assert.equal(update.receipt.core.error_code, 'E_UNIT_CONFLICT');
  assert.equal(fs.readFileSync(dropin(w), 'utf8'), earlier, 'not replaced by kitchen');
  fs.renameSync(dropin(w), path.join(SCRATCH, 'conflict-old-local-check.conf'));
  ok(run(w, ['start']), 'start: after the operator moved kitchen\'s earlier drop-in aside');
  assert.equal(fs.readFileSync(dropin(w), 'utf8'), body);
});
const require_sha = text => { const file = path.join(SCRATCH, 'sha-probe'); fs.writeFileSync(file, text); return sha256File(file); };

test('R2 P2-5: each completed effect is recorded when it happens; a start that was asked for and failed is not "unit started"', () => {
  const w = started('effects');
  systemctl(w, 'stop', w.unit);
  // A deployment with no drop-in yet; its directory refuses publication after ownership is recorded.
  fs.rmSync(dropin(w));
  fs.rmSync(path.join(w.root, 'kitchen', 'local-check.json'), { force: true });
  const directory = path.dirname(dropin(w));
  fs.chmodSync(directory, 0o555);
  let result;
  try { result = run(w, ['start']); } finally { fs.chmodSync(directory, 0o755); }
  assert.equal(result.status, 1);
  assert.equal(result.receipt.core.changed, true);
  assert.ok(result.receipt.core.changes.some(change => change.startsWith('ownership record ')), JSON.stringify(result.receipt.core.changes));
  assert.ok(!result.receipt.core.changes.some(change => change.startsWith('local check ')));
  // A restart the manager refuses: asked for, failed, and not reported as started.
  fs.writeFileSync(fake(w, 'fail-start'), '');
  const failed = run(w, ['start']);
  fs.rmSync(fake(w, 'fail-start'));
  assert.equal(failed.status, 1);
  assert.equal(failed.receipt.core.error_code, 'E_UNIT');
  assert.equal(failed.receipt.core.service_manager_start.ok, false);
  assert.ok(failed.receipt.core.changes.includes('unit start requested'), JSON.stringify(failed.receipt.core.changes));
  assert.ok(!failed.receipt.core.changes.includes('unit started'), JSON.stringify(failed.receipt.core.changes));
});

test('R2 P2-7: an offline declaration is checked again under the kitchen lock, and again on an engine cache hit', () => {
  // A preload: the namespace probe succeeds (no cook may run through it), and the build's marker becomes visible at the
  // Nth flock, the kitchen lock (1) or the engine's (2): another prepare finished meanwhile.
  const preload = path.join(SCRATCH, 'network-race.cjs');
  fs.writeFileSync(preload, [
    "const cp = require('node:child_process'), fs = require('node:fs'); const original = cp.spawnSync; let locks = 0; const simulate = process.env.SIMULATE_BUILD, raceAt = Number(process.env.RACE_AT), marker = process.env.RACE_MARKER;",
    'cp.spawnSync = function (file, args, ...rest) {',
    "  if (file === '/usr/bin/unshare' && args.join(' ') === '--map-current-user --net -- /bin/true') return { status: 0, stdout: '', stderr: '' };",
    "  if (file === '/usr/bin/unshare') {",
    "    if (!simulate) throw new Error('no cook in this probe');",
    "    return original.call(this, args[3], args.slice(4), ...rest); // fixture only: adapter runs with offline inputs",
    "  }",
    "  if (file === '/usr/bin/flock' && ++locks === raceAt && fs.existsSync(marker + '.pending')) fs.renameSync(marker + '.pending', marker);",
    '  return original.call(this, file, args, ...rest);',
    '};',
    "require('node:module').syncBuiltinESMExports();",
  ].join('\n'));
  for (const at of [1, 2]) {
    const w = make('race-' + at);
    redeclare(w, text => text.replace('network: public', 'network: none'));
    const prepared = ok(run(w, ['prepare'], { NODE_OPTIONS: '--require ' + preload, SIMULATE_BUILD: '1' }), 'prepare with simulated isolation');
    fs.rmSync(path.join(w.root, 'kitchen', 'builds', prepared.request_id + '.json'));
    const marker = path.join(prepared.build_dir, '.prepared');
    fs.renameSync(marker, marker + '.pending');
    const raced = run(w, ['prepare'], { NODE_OPTIONS: '--require ' + preload, RACE_AT: String(at), RACE_MARKER: marker });
    assert.equal(fs.existsSync(marker), true, 'the build became visible during the prepare');
    assert.equal(raced.status, 1, 'at flock ' + at + ': ' + JSON.stringify(raced.receipt?.core).slice(0, 600));
    assert.equal(raced.receipt.core.error_code, 'E_OFFLINE');
  }
});

test('R2 P3-8: one exit-precedence rule, in the code and the docs, the receipt failures included', async () => {
  const { EXIT_PRECEDENCE } = await import('../../dist/kitchen/errors.js');
  assert.equal(typeof EXIT_PRECEDENCE, 'string');
  assert.ok(fs.readFileSync('docs/kitchen-cli.md', 'utf8').includes(EXIT_PRECEDENCE), 'docs/kitchen-cli.md states the rule word for word');
  const w = started('exit');
  systemctl(w, 'stop', w.unit);
  // A check is red (3) and the numbered receipt cannot be kept: the op's own status and code come first.
  fs.writeFileSync(w.paths.secrets_file, '{"FIXTURE": "unexpected"}');
  const receipts = path.join(w.root, 'kitchen', 'receipts');
  fs.chmodSync(receipts, 0o500);
  let both;
  try { both = run(w, ['start']); } finally { fs.chmodSync(receipts, 0o700); }
  assert.equal(both.status, 2);
  assert.equal(both.receipt.core.error_code, 'E_SECRETS');
  assert.equal(both.receipt.core.receipt_error_code, 'E_RECEIPT');
  assert.equal(both.receipt.meta.exit, 2);
  // A successful op whose --receipt copy cannot be written: 0 becomes 1, with E_RECEIPT as its code.
  fs.writeFileSync(w.paths.secrets_file, '{}');
  const unwritable = path.join(SCRATCH, 'no-receipts');
  fs.mkdirSync(unwritable, { mode: 0o500 });
  const late = run(w, ['verify', '--receipt', path.join(unwritable, 'r.json')]);
  assert.equal(late.status, 1);
  assert.equal(late.receipt.core.error_code, 'E_RECEIPT');
  assert.equal(late.receipt.core.receipt_file, 'not written');
});

test('R2 P3-9: the receipt tells a build whose provenance record is missing from one that is not built', () => {
  const w = make('provenance');
  assert.equal(ok(run(w, ['plan']), 'plan').network.record, 'not built');
  const prepared = ok(run(w, ['prepare']), 'prepare');
  assert.equal(prepared.network.record, 'present');
  fs.rmSync(path.join(w.root, 'kitchen', 'builds'), { recursive: true });
  const network = ok(run(w, ['verify']), 'verify').network;
  assert.equal(network.built, true, 'the build is there');
  assert.equal(network.record, 'missing');
  assert.equal(network.offline, false);
});

test('R2 P2-6: every receipt that names OKFy says "launcher verified, external server commit expected but not verified", word for word', async () => {
  const PHRASE = 'launcher verified, external server commit expected but not verified';
  assert.ok(fs.readFileSync('docs/kitchen-cli.md', 'utf8').includes('**' + PHRASE + '**'), 'the docs say it word for word');
  const w = make('okfy-provenance');
  const commit = 'e'.repeat(39) + '4';
  const cores = { plan: ok(run(w, ['plan']), 'plan'), prepare: ok(run(w, ['prepare']), 'prepare'), verify: ok(run(w, ['verify']), 'verify'),
    start: ok(run(w, ['start']), 'start'), local: ok(run(w, ['verify', '--local']), 'verify --local') };
  for (const [op, core] of Object.entries(cores)) {
    assert.equal(core.externals.memory?.provenance, PHRASE, op);
    assert.equal(core.externals.memory.commit, commit, op);
    assert.equal(core.externals.memory.launcher_verified, true, op);
    assert.equal(core.externals.memory.commit_verified, false, op);
    assert.doesNotMatch(JSON.stringify(core), /OKFy at |commit verified/u, op);
  }
  // Other bytes pinned: the launcher is not verified, and the receipt says so beside the same statement.
  redeclare(w, text => text.replace(sha256File(w.recipe.mcpServers.memory.args[0]), 'f'.repeat(64)));
  const red = run(w, ['verify']);
  assert.equal(red.status, 3);
  assert.equal(red.receipt.core.externals.memory.launcher_verified, false);
});
