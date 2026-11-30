import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { PROTOCOL, runPlugin, pluginFailure } from '../../dist/kitchen/plugin.js';
import { parseDeclaration } from '../../dist/kitchen/yaml.js';
import { treeInventory } from '../../dist/kitchen/state.js';
import { bindRecipe, kitchen, PACK_FILES, privateScratch, putObject, world } from '../kitchen/world.mjs';

const tmp = privateScratch('plugins');
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const node = process.execPath, driver = path.resolve('test/kitchen/driver.mjs');
const canary = 'fixture-only-caller-canary';
const fixture = file => fs.readFileSync(new URL('../plugins/' + file + '.mjs', import.meta.url));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const keep = w => path.join(w.root, 'kitchen');
const pluginFile = (w, id) => path.join(keep(w), 'releases', id, 'plugin.mjs');
const read = fs.readFileSync;
const update = (w, edit) => {
  const decl = parseDeclaration(read(w.decl, 'utf8'));
  edit(decl);
  fs.writeFileSync(w.decl, JSON.stringify(decl));
};
const run = (w, args, extraEnv = {}) => kitchen(w, node, [...args, '--decl', w.decl],
  { driver, extraEnv: { FIXTURE_CANARY: canary, ...extraEnv }, stdin: canary });
const local = w => kitchen(w, node, ['verify', '--local', '--locator', path.join(keep(w), 'unit-locator')],
  { extraEnv: { FIXTURE_CANARY: canary }, stdin: canary });
const ctl = (w, action) => {
  const done = spawnSync(path.join(w.tools, 'systemctl'), ['--user', action, w.unit], { encoding: 'utf8', env: { HOME: w.home, PATH: '/usr/bin:/bin' } });
  assert.equal(done.status, 0, done.stdout + done.stderr);
};
function make(label, options = {}) {
  const w = world({ scratch: path.join(tmp, label), node, account: os.userInfo().username, plain: true, ...options });
  bindRecipe(w, true);
  return w;
}
function pin(w, file, capabilities, config = {}, readback = ['data_dir']) {
  const bytes = typeof file === 'string' ? fixture(file) : file;
  const input = 'test-plugin.mjs', sha256 = hash(bytes);
  update(w, d => {
    d.plugin = { input, sha256, capabilities, config,
      ...(capabilities.some(hook => hook !== 'check') ? { readback } : {}),
      ...(capabilities.includes('milestone') ? { milestone: 'reviewed' } : {}) };
  });
  return putObject(w.inputs, input, bytes);
}
function core(result, status = 0) {
  assert.equal(result.status, status, result.stdout || result.stderr);
  assert.equal(result.lines, 1);
  assert.ok(!result.stdout.includes(canary) && !result.stderr.includes(canary));
  return result.receipt.core;
}
const red = receipt => receipt.checks.filter(check => !check.ok);
const failure = (receipt, word) => assert.deepEqual(red(receipt).filter(check => check.name === 'template.plugin'),
  [pluginFailure(word)]);
function deploy(w, stop = true) {
  const prepared = core(run(w, ['prepare']));
  core(run(w, ['start']));
  if (stop) ctl(w, 'stop');
  return prepared;
}
const replacedBytes = (file, bytes) => {
  fs.unlinkSync(file);
  fs.writeFileSync(file, bytes, { mode: 0o400 });
};

const subsets = [[], ['check'], ['state'], ['milestone'], ['check', 'state'], ['check', 'milestone'],
  ['state', 'milestone'], ['check', 'state', 'milestone']];
for (const [index, caps] of subsets.entries()) {
  test('2d capability ' + (caps.join('+') || 'none') + ': conforming sections and malformed-result control', () => {
    const good = make('good-' + index), bad = make('bad-' + index);
    const checks = caps.includes('check'), state = caps.includes('state'), milestone = caps.includes('milestone');
    if (caps.length) pin(good, 'conforming', caps, { note: 'évidence' });
    else {
      // With no declaration a malformed plugin object can be present, but no result can exist and no hook runs.
      putObject(good.inputs, 'test-plugin.mjs', Buffer.from("throw new Error('must not run');"));
      update(bad, d => { d.plugin = { input: 'test-plugin.mjs', sha256: '0'.repeat(64), capabilities: [] }; });
      assert.equal(core(run(bad, ['plan']), 2).error_code, 'E_DECL');
    }
    const plan = core(run(good, ['plan']));
    assert.equal(plan.checks.find(check => check.name === 'template.fixture_a')?.detail, checks ? 'template: utf8_frame_ok' : undefined);
    const installed = deploy(good);
    const report = core(run(good, ['readback']));
    assert.equal(report.readback.config.status, 'ok');
    assert.equal(report.readback.config.request_id, installed.request_id);
    assert.equal(report.readback.config.caller.matches_deployed, true);
    assert.equal(report.readback.running.status, 'stopped');
    assert.equal(report.readback.running.local_check_taken_up, true);
    assert.equal(report.readback.state.status, state ? 'ok' : 'unsupported');
    assert.equal(report.readback.milestone.status, milestone ? 'not_observed' : 'unsupported');
    if (state) assert.deepEqual(report.readback.state.template, { label: 'fixture_a', integer: 7, enabled: true, empty: null });
    if (!caps.length) {
      assert.equal(report.checks.some(check => check.name.startsWith('template.')), false);
      return;
    }
    const badCase = ['unused', 'missing', 'nested', 'wrong_milestone', 'duplicate_check', 'wrong_hook', 'credential', 'extra'][index];
    pin(bad, 'malformed', caps, { case: badCase });
    const word = ({ duplicate_check: 'duplicate', wrong_hook: 'wrong_hook', wrong_milestone: 'wrong_milestone', credential: 'credential_shaped' })[badCase] ?? 'schema';
    if (checks) failure(core(run(bad, ['plan']), 3), word);
    else {
      deploy(bad);
      const back = core(run(bad, ['readback']), 3);
      failure(back, word);
      assert.equal(back.readback.state.status, state ? 'failed' : 'unsupported');
      assert.equal(back.readback.milestone.status, milestone ? (state ? 'not_observed' : 'unknown') : 'unsupported');
      if (milestone && !state) assert.equal(back.readback.milestone.reason, 'unreadable');
    }
  });
}

const rawRequest = (hook, which) => ({
  protocol: PROTOCOL, hook, config: { case: which }, ...(hook === 'check' ? { phase: 'plan' } : {}),
  ...(hook === 'milestone' ? { milestone: 'reviewed', resource: 'data_dir' } : {}),
});
function raw(file, request, timeout) {
  const bytes = fixture(file);
  return runPlugin(node, bytes, hash(bytes), request, undefined, timeout);
}
for (const [which, hook, expected] of [
  ['missing', 'check', 'schema'], ['extra', 'state', 'schema'], ['duplicate_key', 'check', 'duplicate'],
  ['nested', 'state', 'schema'], ['unsafe_number', 'state', 'schema'], ['control', 'check', 'schema'],
  ['duplicate_check', 'check', 'duplicate'], ['reserved_check', 'check', 'schema'], ['wrong_hook', 'check', 'wrong_hook'],
  ['wrong_milestone', 'milestone', 'wrong_milestone'], ['credential', 'state', 'credential_shaped'],
  ['escaped_credential', 'state', 'credential_shaped'], ['two_lines', 'check', 'not_one_line'],
  ['console', 'check', 'not_one_line'], ['not_json', 'check', 'not_json'], ['too_big', 'check', 'output_limit'],
  ['timeout', 'check', 'timeout'], ['exit', 'check', 'exit_status'],
]) {
  test('2d runner refuses ' + which + ' without output disclosure', () => {
    assert.deepEqual(raw('malformed', rawRequest(hook, which), which === 'timeout' ? 300 : undefined), { failure: expected });
  });
}
test('2d a plugin with a relative import fails through template.plugin exit_status', () => {
  const w = make('relative');
  pin(w, 'relative', ['check']);
  failure(core(run(w, ['plan']), 3), 'exit_status');
});

test('2d upgrade-only compatibility is required, closed and typed; no other phase accepts it', () => {
  const from = { id: 'fixture', version: '1', sha256: 'a'.repeat(64) }, to = { ...from, sha256: 'b'.repeat(64) };
  const req = which => ({ ...rawRequest('check', which), phase: 'upgrade', transition: { from, to } });
  assert.deepEqual(raw('malformed', req('compatibility')).result.compatibility,
    { from: from.sha256, to: to.sha256, compatible: true, basis: 'fixture' });
  for (const which of ['normal', 'bad_compatibility']) assert.deepEqual(raw('malformed', req(which)), { failure: 'schema' });
  for (const phase of ['plan', 'prepare', 'verify', 'local'])
    assert.deepEqual(raw('malformed', { ...rawRequest('check', 'compatibility'), phase }), { failure: 'schema' });
});

test('2d plugin input digest mismatch is red and executes no bytes', () => {
  const w = make('wrong-digest'), obj = pin(w, 'conforming', ['check']);
  const sentinel = path.join(w.home, 'plugin-ran');
  replacedBytes(obj, "import fs from 'node:fs'; fs.writeFileSync(" + JSON.stringify(sentinel) + ", 'ran');");
  failure(core(run(w, ['plan']), 3), 'digest');
  failure(core(run(w, ['verify']), 3), 'digest');
  const refused = core(run(w, ['prepare']), 1);
  assert.equal(refused.error_code, 'E_STATE_CHECK');
  failure(refused, 'digest');
  assert.equal(fs.existsSync(sentinel), false);
  assert.equal(fs.existsSync(w.root), false);
});

test('2d plugin-only identity: manager restart uses deployed A after B is prepared; B as A is digest red', () => {
  const w = make('restart');
  pin(w, 'conforming', ['check', 'state', 'milestone']);
  // B need not implement the readback exports because it is never deployed.
  const a = deploy(w);
  const declA = parseDeclaration(read(w.decl, 'utf8'));
  pin(w, 'candidate', ['check', 'state', 'milestone']);
  const declB = parseDeclaration(read(w.decl, 'utf8'));
  assert.deepEqual({ ...declB, plugin: { ...declB.plugin, sha256: declA.plugin.sha256 } }, declA);
  const b = core(run(w, ['prepare']));
  assert.notEqual(a.request_id, b.request_id);
  assert.notEqual(a.policy_sha256, b.policy_sha256);
  const policy = id => JSON.parse(read(path.join(path.dirname(pluginFile(w, id)), 'policy.json'), 'utf8'));
  assert.equal(policy(a.request_id).recipe_sha256, policy(b.request_id).recipe_sha256);
  assert.deepEqual(read(pluginFile(w, a.request_id)), fixture('conforming'));
  assert.deepEqual(read(pluginFile(w, b.request_id)), fixture('candidate'));
  const back = core(run(w, ['readback'])).readback;
  assert.equal(back.config.request_id, a.request_id);
  assert.equal(back.config.caller.release_id, b.request_id);
  assert.equal(back.config.caller.matches_deployed, false);
  assert.equal(back.state.template.label, 'fixture_a');
  fs.rmSync(w.inputs, { recursive: true });
  assert.equal(core(run(w, ['readback'])).readback.config.caller.reason, 'E_INPUT_MISSING');
  ctl(w, 'restart');
  const journal = read(path.join(w.tools, 'fake-systemd', w.unit + '.journal'), 'utf8').split('\n');
  const last = journal.filter(line => line.startsWith('{')).map(JSON.parse).at(-1);
  assert.equal(last.core.request_id, a.request_id);
  assert.equal(last.core.policy_sha256, a.policy_sha256);
  assert.equal(last.meta.exit, 0);
  assert.equal(last.core.checks.find(check => check.name === 'template.fixture_a').detail, 'template: local');
  assert.equal(journal.filter(line => line.includes('one plain mock turn')).length, 2);
  replacedBytes(pluginFile(w, a.request_id), fixture('candidate'));
  assert.deepEqual(red(core(local(w), 3)), [pluginFailure('digest')]);
  ctl(w, 'stop');
  const failed = core(run(w, ['readback']), 3);
  failure(failed, 'digest');
  assert.equal(failed.readback.state.status, 'failed');
  assert.equal(failed.readback.milestone.status, 'unknown');
});

test('2d replacing the deployed plugin copy during a hook leaves the executing stdin bytes unchanged', () => {
  const w = make('replace-in-hook');
  const replacement = path.join(w.home, 'replacement.mjs');
  pin(w, 'replace-copy', ['check'], { releaseParent: path.join(keep(w), 'releases'), replacement });
  const prep = core(run(w, ['prepare']));
  const file = pluginFile(w, prep.request_id);
  fs.writeFileSync(replacement, fixture('candidate'), { mode: 0o400 });
  core(run(w, ['start']));
  const journal = read(path.join(w.tools, 'fake-systemd', w.unit + '.journal'), 'utf8').split('\n');
  const hook = JSON.parse(journal.find(line => line.startsWith('{')));
  assert.equal(hook.meta.exit, 0);
  assert.ok(hook.core.checks.some(check => check.name === 'template.original_bytes' && check.ok));
  assert.deepEqual(read(file), fixture('candidate'));
  assert.deepEqual(red(core(local(w), 3)), [pluginFailure('digest')]);
});

test('2d C47: plan with a plugin writes nothing in root, home, object store or its private TMPDIR', () => {
  const w = make('no-write');
  pin(w, 'conforming', ['check'], { note: 'café' });
  // A private TMPDIR isolates this test from other processes on the host.
  const temp = path.join(w.scratch, 'plan-tmp');
  fs.mkdirSync(temp, { mode: 0o700 });
  const snapshot = root => fs.existsSync(root) ? treeInventory(root) : null;
  const all = () => [w.root, w.home, w.inputs, temp].map(snapshot);
  const before = all(), plan = core(run(w, ['plan'], { TMPDIR: temp }));
  assert.deepEqual(all(), before);
  assert.equal(plan.changed, false);
  assert.match(plan.request_id, /^[0-9a-f]{64}$/);
  assert.ok(plan.inputs.some(row => row.key === 'plugin' && row.ok));
  assert.ok(plan.host.some(check => check.name === 'host.node' && check.ok));
  assert.equal(plan.state.find(resource => resource.key === 'data_dir').would, 'create');
});

test('2e stop precedence and O16 resource binding: running opens no live file; manager silence, unsafe copy, observed/absent/unverified evidence', () => {
  const w = make('precedence');
  addPack(w);
  pin(w, 'conforming', ['state', 'milestone'], {}, ['data_dir', 'pack']);
  const started = deploy(w, false);
  const rec = path.join(w.paths.store, 'record.json');
  const running = core(run(w, ['readback'], { KITCHEN_TEST_NO_OPEN: JSON.stringify([w.paths.store, w.paths.state]) }));
  assert.equal(running.readback.running.status, 'running');
  assert.equal(running.readback.state.status, 'not_read');
  assert.equal(running.readback.milestone.status, 'not_read');
  ctl(w, 'stop');
  const manager = path.join(w.tools, 'systemctl'), saved = manager + '.saved';
  fs.renameSync(manager, saved);
  fs.writeFileSync(manager, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const silent = core(run(w, ['readback']), 3);
  assert.equal(silent.readback.state.status, 'not_read');
  assert.equal(silent.readback.milestone.status, 'not_read');
  assert.ok(red(silent).some(check => check.name === 'unit.answered'));
  fs.renameSync(saved, manager);
  const absent = core(run(w, ['readback']));
  assert.equal(absent.readback.milestone.status, 'not_observed');
  assert.equal(absent.readback.milestone.evidence.record, null);
  fs.symlinkSync('/nonexistent', rec);
  const unsafe = core(run(w, ['readback']), 3);
  assert.equal(unsafe.readback.state.status, 'failed');
  assert.equal(unsafe.readback.milestone.status, 'unknown');
  assert.equal(unsafe.readback.milestone.reason, 'unreadable');
  assert.ok(red(unsafe).some(check => check.name === 'readback.copy'));
  fs.unlinkSync(rec);
  fs.writeFileSync(rec, '{}', { mode: 0o000 });
  const unreadable = core(run(w, ['readback']), 3);
  assert.equal(unreadable.readback.state.status, 'failed');
  assert.equal(unreadable.readback.milestone.status, 'unknown');
  assert.equal(unreadable.readback.milestone.reason, 'unreadable');
  assert.ok(red(unreadable).some(check => check.name === 'readback.copy'));
  fs.unlinkSync(rec);
  const record = { requestId: started.request_id, policySha: started.policy_sha256, resource: 'data_dir', generation: 1, through: 8 };
  fs.writeFileSync(rec, JSON.stringify(record), { mode: 0o600 });
  // Opposite evidence in the other copy; the hook must read 'data_dir' as kitchen requested, not this.
  fs.writeFileSync(path.join(w.paths.pack, 'record.json'), JSON.stringify({ ...record, resource: 'pack', through: 99 }), { mode: 0o600 });
  const before = [w.paths.pack, w.paths.store].map(root => treeInventory(root));
  const observed = core(run(w, ['readback'])).readback.milestone;
  assert.equal(observed.status, 'observed');
  assert.equal(observed.fields.reviewedThroughSequence, 8);
  assert.equal(observed.evidence.resource, 'data_dir');
  assert.equal(observed.evidence.release.request_id, started.request_id);
  assert.equal(observed.evidence.release.policy_sha256, started.policy_sha256);
  assert.match(observed.evidence.copy_inventory_sha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(observed.evidence.record, record);
  assert.deepEqual([w.paths.pack, w.paths.store].map(root => treeInventory(root)), before);
  for (const [body, reason] of [
    ['{bad', 'malformed'], [JSON.stringify({ ...record, generation: 0 }), 'stale'],
    [JSON.stringify({ ...record, policySha: 'd'.repeat(64) }), 'wrong_release'],
    [JSON.stringify({ ...record, resource: 'different' }), 'wrong_resource'],
  ]) {
    fs.writeFileSync(rec, body);
    const section = core(run(w, ['readback'])).readback.milestone;
    assert.equal(section.status, 'unknown');
    assert.equal(section.reason, reason);
  }
});

for (const hook of ['state', 'milestone']) test('2d a ' + hook + ' hook changing any copy yields copy_changed and no milestone evidence', () => {
  const w = make('mutates-' + hook);
  pin(w, 'conforming', ['state', 'milestone'], { mutate: hook });
  deploy(w);
  const before = treeInventory(w.paths.store);
  const back = core(run(w, ['readback']), 3);
  failure(back, 'copy_changed');
  assert.equal(back.readback.state.status, 'failed');
  assert.equal(back.readback.milestone.status, 'unknown');
  assert.equal(back.readback.milestone.reason, 'unreadable');
  assert.equal(back.readback.milestone.evidence, null);
  assert.deepEqual(treeInventory(w.paths.store), before);
  assert.ok(fs.readdirSync(keep(w)).every(name => !name.startsWith('readback-')));
});

function addPack(w, frozen = []) {
  update(w, d => {
    d.git = { name: 'Fixture Agent', email: 'fixture@example.invalid' };
    const seed = read(path.join(w.work, 'inputs', 'memory-seed.bundle'));
    putObject(w.inputs, 'memory-seed.bundle', seed);
    d.state = { pack: { kind: 'git',
      seed: { input: 'memory-seed.bundle', sha256: hash(seed), commit: w.seedCommit },
      frozen } };
  });
}

test('2d readback copies preserve modes 0644 and 0755, and mode-only frozen drift is red', () => {
  const w = make('modes', { packFiles: { ...PACK_FILES, 'notes/regular': { text: 'same', mode: 0o644 },
    'notes/executable': { text: 'same', mode: 0o755 } } });
  addPack(w, ['notes/regular', 'notes/executable']);
  pin(w, 'conforming', ['state'], {}, ['pack']);
  deploy(w, false);
  const busy = core(run(w, ['readback'], { KITCHEN_TEST_NO_OPEN: JSON.stringify([w.paths.store, w.paths.state]) }));
  assert.equal(busy.readback.state.status, 'not_read');
  assert.ok(!busy.readback.state.kitchen.some(check => check.name.endsWith('.frozen')));
  ctl(w, 'stop');
  const found = core(run(w, ['readback'])).readback.state;
  assert.equal(found.status, 'ok');
  assert.equal(found.template.regularMode, 0o644);
  assert.equal(found.template.executableMode, 0o755);
  const frozen = found.kitchen.find(check => check.name === 'state.pack.frozen');
  const live = core(run(w, ['verify'])).checks.find(check => check.name === 'state.pack.frozen');
  assert.deepEqual(frozen, live);
  fs.chmodSync(path.join(w.paths.pack, 'notes/executable'), 0o644);
  const drift = core(run(w, ['readback']), 3);
  assert.equal(drift.readback.state.status, 'red');
  assert.ok(red(drift).some(check => check.name === 'state.pack.frozen' && check.detail.includes('frozen digest mismatch')));
});

test('2d red prepare hook refuses all new resources, with check name and code; verify exits 0/3 (C53)', () => {
  const w = make('prepare-red');
  update(w, d => { d.state = { left: { kind: 'empty' }, right: { kind: 'empty' } }; });
  pin(w, 'conforming', ['check'], { redPhase: 'prepare' });
  core(run(w, ['plan']));
  const bad = core(run(w, ['prepare']), 1);
  assert.equal(bad.error_code, 'E_STATE_CHECK');
  assert.ok((bad.changes ?? []).every(change => change === 'directory ' + keep(w)));
  assert.deepEqual(red(bad), [{ name: 'template.fixture_a', ok: false, detail: 'template: prepare', code: 'fixture_refusal' }]);
  assert.match(bad.msg, /template\.fixture_a \(fixture_refusal\)/);
  for (const file of [w.paths.store, w.paths.secrets_file, path.join(w.paths.state, 'left'), path.join(w.paths.state, 'right'),
    ...['releases', 'recipes', 'receipts'].map(leaf => path.join(keep(w), leaf)), path.join(w.root, 'builds')])
    assert.equal(fs.existsSync(file), false, file);
  pin(w, 'conforming', ['check']);
  core(run(w, ['prepare']));
  assert.equal(core(run(w, ['verify'])).ok, true);
  fs.writeFileSync(path.join(w.paths.store, 'red-check'), '');
  assert.equal(red(core(run(w, ['verify']), 3))[0].name, 'template.fixture_a');
});


test('2d unsafe build_app is red before readback hooks can run', () => {
  const w = make('unsafe-build-app');
  pin(w, 'conforming', ['state', 'milestone']);
  const built = deploy(w);
  fs.chmodSync(path.join(built.build_dir, 'app'), 0o775);
  const back = core(run(w, ['readback']), 3);
  assert.ok(red(back).some(check => check.name === 'readback.copy'));
  assert.equal(back.readback.state.status, 'failed');
  assert.equal(back.readback.milestone.status, 'unknown');
  assert.equal(back.readback.state.template, undefined);
});

test('2e an unpinned running Node yields node_pin, without invoking the deployed plugin', () => {
  const w = make('different-node');
  pin(w, 'conforming', ['check', 'state', 'milestone']);
  deploy(w);
  // Appending a byte to this ELF leaves the version and execution unchanged but differs from the pinned digest.
  const other = path.join(w.tools, 'other-node');
  fs.copyFileSync(node, other);
  fs.chmodSync(other, 0o700);
  fs.appendFileSync(other, Buffer.of(0));
  assert.equal(spawnSync(other, ['--version'], { encoding: 'utf8' }).stdout.trim(), process.version);
  const localResult = core(kitchen(w, other, ['verify', '--local', '--locator', path.join(keep(w), 'unit-locator')]), 3);
  assert.deepEqual(red(localResult), [pluginFailure('node_pin')]);
  const back = core(kitchen(w, other, ['readback', '--decl', w.decl], { driver }), 3);
  failure(back, 'node_pin');
  assert.ok(red(back).some(check => check.name === 'unit.local_check'));
  assert.equal(back.readback.state.status, 'failed');
  assert.equal(back.readback.milestone.status, 'unknown');
  assert.equal(back.readback.milestone.evidence, null);
});

test('2e missing pinned plugin in plan is digest red (exit 3), not a missing non-plugin input refusal', () => {
  const w = make('missing-plugin');
  fs.unlinkSync(pin(w, 'conforming', ['check']));
  const plan = core(run(w, ['plan']), 3);
  failure(plan, 'digest');
  assert.equal(plan.error_code, 'E_CHECK');
  assert.equal(plan.inputs.find(row => row.key === 'plugin').error_code, 'E_INPUT_MISSING');
  fs.unlinkSync(w.objects['recipe.json']);
  assert.equal(core(run(w, ['plan']), 1).error_code, 'E_INPUT_MISSING');
});
