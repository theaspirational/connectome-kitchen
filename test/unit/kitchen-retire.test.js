import {offline} from '../kitchen/offline.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { parseDeclaration } from '../../dist/kitchen/yaml.js';
import { bindRecipe, kitchen, privateScratch, ROOT, sha256, splitTemplate, world } from '../kitchen/world.mjs';

const scratch = privateScratch('retire'), node = process.execPath;
const driver = path.join(ROOT, 'test/kitchen/driver.mjs');
const applyDriver = path.join(ROOT, 'test/kitchen/retire-apply.mjs');
const guard = path.join(ROOT, 'scripts/takeover/systemctl-guard');
const fallback = process.env.KITCHEN_TEST_2K_BASE_ENGINE;
const read = file => fs.readFileSync(file, 'utf8');
const exists = file => { try { fs.lstatSync(file); return true; } catch (e) { assert.equal(e.code, 'ENOENT'); return false; } };
const json = file => JSON.parse(read(file));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value) + '\n');
const keep = (w, file) => path.join(w.root, 'kitchen', file);
const manager = w => path.join(w.tools, 'fake-systemd');
const unitFile = w => path.join(w.paths.unit_dir, w.unit);
const names = ['wants', 'unit', 'env', 'current', 'local', 'record', 'locator'];
const artifacts = w => ({
  wants: path.join(w.paths.unit_dir, 'default.target.wants', w.unit),
  unit: unitFile(w), env: unitFile(w) + '.d/90-connectome-env.conf', current: path.join(w.root, 'current'),
  local: unitFile(w) + '.d/50-kitchen-local-check.conf', record: keep(w, 'local-check.json'), locator: keep(w, 'unit-locator'),
});
const manifest = w => path.join(w.root, 'state', 'ownership.json');
const actions = w => read(path.join(manager(w), 'calls.log')).trim().split('\n').filter(line => /^--user (start|restart|stop|daemon-reload)\b/u.test(line));
const stopped = w => '--user stop ' + w.unit;
const ctl = (w, ...args) => {
  const result = spawnSync(path.join(w.tools, 'systemctl'), ['--user', ...args], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
};
const show = (w, property) => ctl(w, 'show', '-p', property, '--value', w.unit);
const run = (w, op, options = {}) => kitchen(w, node, [op, '--decl', w.decl], { driver, ...options });
function core(result, status = 0, code) {
  const output = result.stdout + result.stderr;
  assert.equal(result.status, status, output);
  assert.equal(result.lines, 1, output);
  assert.equal(result.receipt.meta.exit, status, output);
  assert.equal(result.receipt.core.error_code, code, output);
  return result.receipt.core;
}
const ok = (w, op, options) => core(run(w, op, options));
const refused = (w, options) => core(run(w, 'remove', options), 1, 'E_UNIT_CONFLICT');
const fault = spec => ({ extraEnv: { KITCHEN_TEST_RETIRE_FAULT: JSON.stringify(spec) } });
const snap = file => !exists(file) ? null : fs.lstatSync(file).isSymbolicLink() ? ['symlink', fs.readlinkSync(file)]
  : ['file', fs.lstatSync(file).mode & 0o7777, sha256(fs.readFileSync(file))];
const snapshot = w => Object.fromEntries([...Object.entries(artifacts(w)), ['manifest', manifest(w)],
  ['journal', keep(w, 'retire.json')], ['step', keep(w, 'retire-step')]].map(([key, file]) => [key, snap(file)]));

function fixture(label, { live = false, layered = false, capture = false } = {}) {
  const w = world({ scratch: path.join(scratch, label), node, account: os.userInfo().username,
    plain: !live, liveDigest: live ? sha256('fixture-only: retirement apron') : null });
  bindRecipe(w, !live);
  if (layered) w.template = splitTemplate(w);
  w.prepared = ok(w, 'prepare');
  if (live) write(w.paths.secrets_file, { ANTHROPIC_API_KEY: 'fixture-only: retirement apron' });
  const file = path.join(w.work, 'engine-record.jsonl');
  const started = ok(w, 'start', capture ? { extraEnv: { KITCHEN_TEST_CAPTURE: file } } : {});
  assert.equal(started.request_id, w.prepared.request_id);
  if (capture) {
    w.request = path.join(w.work, 'apply-request.json');
    const last = read(file).trim().split('\n').map(JSON.parse).filter(line => line.request?.command === 'apply').at(-1);
    // The raw-engine comparison uses the same manager, without borrowing the wrapper for Kitchen start mode.
    last.request.request.systemctl = [path.join(w.tools, 'systemctl'), '--user'];
    write(w.request, last.request);
  }
  return w;
}

function crash(w, point, at) {
  const got = run(w, 'remove', fault({ point, ...(at ? { at: artifacts(w)[at] } : {}) }));
  assert.equal(got.status, 99, got.stdout + got.stderr);
  const journal = keep(w, 'retire.json');
  assert.equal(fs.statSync(journal).mode & 0o7777, 0o400);
  assert.equal(json(journal).unit, w.unit);
}
function done(w) {
  for (const file of [...Object.values(artifacts(w)), keep(w, 'retire.json'), keep(w, 'retire-step')])
    assert.equal(exists(file), false, file);
  assert.equal(show(w, 'LoadState'), 'not-found');
}
function resume(w, expectedActions = ['--user daemon-reload']) {
  const mark = actions(w).length;
  const res = ok(w, 'remove');
  assert.equal(res.classification, 'partial');
  assert.equal(res.confirmed, true);
  assert.deepEqual(res.remaining, []);
  assert.deepEqual(actions(w).slice(mark), expectedActions);
  done(w);
  return res;
}
function refuseNoEffects(w) {
  const before = snapshot(w), n = actions(w).length;
  const result = refused(w);
  assert.equal(result.changed, false);
  assert.deepEqual(snapshot(w), before);
  assert.deepEqual(actions(w).slice(n), []);
  return result;
}

test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

test('2k remove twice has a stable absent core, then starts the retained build as first', () => {
  const w = fixture('twice');
  const before = actions(w).length;
  const first = ok(w, 'remove');
  assert.deepEqual([first.classification, first.changed, first.stopped, first.confirmed], ['deployed', true, true, true]);
  assert.deepEqual(actions(w).slice(before), [stopped(w), '--user daemon-reload']);
  done(w);
  const second = ok(w, 'remove'), third = ok(w, 'remove');
  assert.deepEqual([second.classification, second.changed, second.changes], ['absent', false, []]);
  assert.deepEqual(second, third);
  assert.deepEqual(actions(w).slice(before), [stopped(w), '--user daemon-reload']);
  assert.ok(fs.readdirSync(keep(w, 'receipts')).some(file => /^\d+-remove.json$/u.test(file)));
  const reused = ok(w, 'prepare');
  assert.equal(reused.build_dir, w.prepared.build_dir);
  assert.match(read(path.join(reused.build_dir, '.prepared')), /^[0-9a-f]{64}$/u);
  const restarted = ok(w, 'start');
  assert.equal(restarted.activation, 'first');
  assert.equal(restarted.request_id, w.prepared.request_id);
  assert.deepEqual(actions(w).slice(-2), ['--user daemon-reload', '--user restart ' + w.unit]);
});

for (const how of ['other fragment', 'foreign file at the link']) {
  test('2k refuses an unmanaged active same-name unit without stop: ' + how, () => {
    const w = fixture(how.replaceAll(' ', '-'));
    if (how === 'other fragment') {
      const file = path.join(manager(w), 'loaded', w.unit, 'fragment');
      fs.writeFileSync(file, '/etc/systemd/user/' + w.unit + '\n');
    } else {
      fs.unlinkSync(unitFile(w));
      fs.writeFileSync(unitFile(w), '[Service]\nExecStart=/bin/true\n');
      ctl(w, 'daemon-reload');
    }
    assert.equal(show(w, 'ActiveState'), 'active');
    refuseNoEffects(w);
  });
}
test('2k an absent fresh declaration leaves no deployment root and can copy a receipt', () => {
  const w = world({ scratch: path.join(scratch, 'fresh'), node, account: os.userInfo().username, plain: true });
  const receipt = path.join(w.scratch, 'result.json');
  const result = kitchen(w, node, ['remove', '--decl', w.decl, '--receipt', receipt, '--human'], { driver });
  assert.equal(core(result).classification, 'absent');
  assert.deepEqual(result.receipt, json(receipt));
  assert.match(result.stderr, /connectome remove: exit 0/u);
  assert.equal(exists(w.root), false);
});

test('2k a deployment already removed by hand is absent, without a stop', () => {
  const w = fixture('manual');
  ctl(w, 'stop', w.unit);
  for (const file of Object.values(artifacts(w))) fs.unlinkSync(file);
  ctl(w, 'daemon-reload');
  const n = actions(w).length, before = snapshot(w);
  assert.deepEqual([ok(w, 'remove').classification, actions(w).length], ['absent', n]);
  assert.deepEqual(snapshot(w), before, 'absence does not rewrite the hand-retired manifest');
});
for (const artifact of ['env', 'local', 'record', 'locator', 'current', 'wants']) {
  test('2k modified artifact fails the preflight before stop: ' + artifact, () => {
    const w = fixture('modified-' + artifact);
    foreign(artifacts(w)[artifact], artifact);
    assert.equal(show(w, 'ActiveState'), 'active');
    refuseNoEffects(w);
    assert.equal(exists(keep(w, 'retire.json')), false);
  });
}
test('2k late artifact conflict reports the stop, keeps the rest and refuses on retry', () => {
  const w = fixture('late');
  const files = artifacts(w), before = snapshot(w), n = actions(w).length;
  const red = refused(w, fault({ point: 'after-stop', replace: files.env }));
  assert.equal(red.stopped, true);
  assert.equal(red.changed, true);
  assert.ok(red.changes.includes('stopped ' + w.unit));
  assert.deepEqual(red.remaining.sort(), Object.values(files).sort());
  assert.deepEqual(actions(w).slice(n), [stopped(w)]);
  for (const key of names.filter(key => key !== 'env')) assert.deepEqual(snap(files[key]), before[key]);
  assert.match(read(files.env), /foreign change/u);
  const retry = refuseNoEffects(w);
  assert.equal(retry.classification, 'partial');
});

const points = [['after-stop'], ['artifact-removed', 'env'], ['artifact-removed', 'current']];
for (const [point, at] of points) {
  test('2k interrupted retirement completes from partial: ' + [point, at].filter(Boolean).join(' '), () => {
    const w = fixture('crash-' + point + '-' + at);
    crash(w, point, at);
    assert.equal(show(w, 'ActiveState'), 'inactive');
    resume(w);
  });
}

const gap = ['env', 'current', 'unit', 'wants'];
const copies = (w, label) => {
  const target = path.join(w.work, label);
  fs.mkdirSync(target);
  // Preserve the identity of the retained live state outside the deployment root: verify --local checks its inode.
  // Only copies of deployment/manager state are candidates for the engine's effects in this fixture.
  const states = [w.root, w.paths.unit_dir, manager(w)];
  const copy = (from, to) => {
    const done = spawnSync('/bin/cp', ['-a', '--reflink=auto', '--', from, to], { encoding: 'utf8' });
    assert.equal(done.status, 0, done.stderr);
  };
  for (const [i, live] of states.entries()) copy(live, path.join(target, String(i)));
  return () => {
    for (const [i, live] of states.entries()) {
      fs.rmSync(live, { recursive: true, force: true });
      copy(path.join(target, String(i)), live);
    }
  };
};
const apply = (w, source = path.join(ROOT, 'dist'), action = 'apply') => {
  const done = spawnSync(node, [applyDriver, source, w.request, w.prepared.policy_sha256, action], { encoding: 'utf8' });
  return { status: done.status, receipt: JSON.parse(done.stdout || 'null'), stderr: done.stderr };
};
for (const artifact of gap) {
  test('2k unlink/manifest gap resumes; phase-less apply keeps the eb3eba2 rule: ' + artifact, () => {
    const w = fixture('gap-' + artifact, { capture: true });
    crash(w, 'unlinked', artifact);
    assert.equal(exists(artifacts(w)[artifact]), false);
    assert.ok(json(manifest(w)).entries.some(e => e.path === artifacts(w)[artifact]), 'crash actually hit the gap');
    const installCopy = copies(w, 'interrupted');
    const interrupted = snapshot(w), before = actions(w).length;
    installCopy();
    assert.deepEqual(snapshot(w), interrupted);
    const current = apply(w), currentState = snapshot(w), currentActions = actions(w).slice(before);
    if (fallback) {
      installCopy();
      assert.deepEqual(snapshot(w), interrupted);
      const baseline = apply(w, fallback);
      assert.equal(baseline.receipt.meta.kitchen, '0.0.0-incubation');
      assert.equal(current.receipt.meta.kitchen, '0.1.0');
      baseline.receipt.meta.kitchen = current.receipt.meta.kitchen;
      assert.deepEqual(baseline, current, 'apply receipt (apart from the package version) and status against a separately rebuilt eb3eba2 engine');
      assert.deepEqual(snapshot(w), currentState);
      assert.deepEqual(actions(w).slice(before), currentActions);
    }
    if (artifact === 'env' || artifact === 'current') {
      assert.equal(current.status, 1, JSON.stringify(current));
      assert.equal(current.receipt.core.error_code, 'E_DEPLOY_FAILED');
      assert.equal(current.receipt.core.phase, 'prepare');
      assert.deepEqual(currentState, interrupted);
      assert.deepEqual(currentActions, []);
    } else {
      assert.equal(current.status, 0, JSON.stringify(current));
      assert.ok(current.receipt.core.prepare && current.receipt.core.activate, 'phase-less apply still does both');
      assert.deepEqual(currentState[artifact], interrupted[artifact] === null
        ? ['symlink', path.join(w.prepared.build_dir, 'managed-units', w.unit)] : interrupted[artifact]);
    }
    installCopy();
    resume(w);
  });
}

test('2k missing current and stale FragmentPath reloads and confirms, never stops again', () => {
  const w = fixture('stale');
  const fragment = show(w, 'FragmentPath');
  crash(w, 'removed');
  assert.equal(exists(artifacts(w).current), false);
  assert.equal(exists(artifacts(w).unit), false);
  assert.equal(show(w, 'FragmentPath'), fragment);
  assert.equal(show(w, 'NeedDaemonReload'), 'yes');
  resume(w);
});
test('2k a start after the stopped checkpoint fails closed with no second stop', () => {
  const w = fixture('post-stop-start');
  crash(w, 'unlinked', 'wants');
  ctl(w, 'start', w.unit); // current and the full unit definition still work at this boundary
  assert.equal(show(w, 'ActiveState'), 'active');
  assert.equal(refuseNoEffects(w).classification, 'partial');
});
for (const reload of [true, false]) {
  test('2k pre-stopped resume vetoes an added foreign drop-in ' + (reload ? 'with reload' : 'without reload'), () => {
    const w = fixture('foreign-dropin-' + reload);
    const same = ['FragmentPath', 'ActiveState', 'MainPID', 'InvocationID'].map(p => show(w, p));
    crash(w, 'journaled');
    const stranger = unitFile(w) + '.d/60-foreign.conf';
    fs.writeFileSync(stranger, '[Service]\n');
    if (reload) ctl(w, 'daemon-reload');
    assert.deepEqual(['FragmentPath', 'ActiveState', 'MainPID', 'InvocationID'].map(p => show(w, p)), same);
    assert.equal(show(w, 'NeedDaemonReload'), reload ? 'no' : 'yes');
    assert.equal(show(w, 'DropInPaths').split(' ').includes(stranger), reload);
    assert.equal(refuseNoEffects(w).classification, 'partial');
    assert.equal(read(stranger), '[Service]\n');
  });
}
test('2k pre-stopped resume vetoes a different InvocationID and MainPID, same configuration', () => {
  const w = fixture('changed-invocation');
  crash(w, 'journaled');
  const properties = ['FragmentPath', 'DropInPaths', 'InvocationID', 'MainPID'];
  const before = properties.map(p => show(w, p));
  ctl(w, 'restart', w.unit);
  const after = properties.map(p => show(w, p));
  assert.deepEqual(after.slice(0, 2), before.slice(0, 2));
  assert.notEqual(after[2], before[2]);
  assert.notEqual(after[3], before[3]);
  assert.equal(show(w, 'NeedDaemonReload'), 'no');
  assert.equal(refuseNoEffects(w).classification, 'partial');
});
test('2k pre-stopped resume vetoes an invocation when R1 was inactive', () => {
  const w = fixture('was-inactive');
  ctl(w, 'stop', w.unit);
  crash(w, 'journaled');
  assert.equal(json(keep(w, 'retire.json')).manager.ActiveState, 'inactive');
  ctl(w, 'start', w.unit);
  assert.equal(refuseNoEffects(w).classification, 'partial');
});
test('2k pre-stopped resume of the same invocation sends exactly one guarded stop', () => {
  const w = fixture('same-invocation');
  const n = actions(w).length;
  crash(w, 'journaled');
  assert.deepEqual(actions(w).slice(n), []);
  const saved = json(keep(w, 'retire.json'));
  assert.equal(saved.manager.InvocationID, show(w, 'InvocationID'));
  assert.equal(saved.manager.MainPID, show(w, 'MainPID'));
  assert.deepEqual([...saved.engine, ...saved.kitchen].map(e => e.path).sort(), Object.values(artifacts(w)).sort());
  const result = resume(w, [stopped(w), '--user daemon-reload']);
  const guardLog = read(keep(w, 'systemctl-calls.log'));
  assert.equal(guardLog.split('\n').filter(line => line.endsWith(' remove allowed ' + stopped(w))).length, 1);
  assert.equal(result.stopped, true);
});

function foreign(file, kind) {
  if (exists(file)) fs.unlinkSync(file);
  if (['wants', 'unit', 'current'].includes(kind)) fs.symlinkSync('/different-foreign-target', file);
  else fs.writeFileSync(file, 'foreign bytes\n', { mode: kind === 'locator' ? 0o400 : 0o600 });
}
const allPoints = [['journaled'], ['after-stop'], ...gap.map(at => ['unlinked', at]),
  ...gap.map(at => ['artifact-removed', at]), ['removed'], ['reloaded']];
for (const [point, at] of allPoints) {
  test('2k foreign bytes at recovery point ' + [point, at].filter(Boolean).join(' / ') + ' keep every remaining artifact', async t => {
    const w = fixture('foreign-' + point + '-' + at);
    crash(w, point, at);
    const restore = copies(w, 'crashed');
    for (const artifact of names) await t.test('foreign ' + artifact, () => {
      restore();
      foreign(artifacts(w)[artifact], artifact);
      const red = refuseNoEffects(w);
      assert.equal(red.classification, 'partial');
      assert.ok(red.remaining.includes(artifacts(w)[artifact]));
      assert.ok(exists(keep(w, 'retire.json')));
    });
  });
}

test('2k resume removes an exact journaled artifact recreated after its manifest entry was dropped', () => {
  const w = fixture('matching-returned');
  const file = artifacts(w).env, original = fs.readFileSync(file);
  crash(w, 'reloaded');
  assert.ok(!json(manifest(w)).entries.some(e => e.path === file));
  fs.writeFileSync(file, original, { mode: 0o600 });
  resume(w);
});
test('2k resume never tolerates unrelated absent manifest rows or a differing record in the unlink gap', () => {
  const w = fixture('manifest-proof');
  const file = artifacts(w).env;
  crash(w, 'unlinked', 'env');
  const original = read(manifest(w)), entries = JSON.parse(original);
  entries.entries.find(e => e.path === file).sha256 = 'c'.repeat(64);
  write(manifest(w), entries);
  refuseNoEffects(w);
  fs.writeFileSync(manifest(w), original);
  const builtUnit = path.join(w.prepared.build_dir, 'managed-units', w.unit);
  const contents = fs.readFileSync(builtUnit);
  fs.unlinkSync(builtUnit);
  refuseNoEffects(w);
  fs.writeFileSync(builtUnit, contents, { mode: 0o644 });
  resume(w);
});
test('2k a foreign artifact kind after the unlink gap is preserved, never removed recursively', () => {
  const w = fixture('foreign-kind');
  crash(w, 'unlinked', 'env');
  const file = artifacts(w).env, n = actions(w).length;
  fs.mkdirSync(file);
  fs.writeFileSync(path.join(file, 'foreign'), 'preserve');
  const red = refused(w);
  assert.equal(red.classification, 'partial');
  assert.equal(red.changed, false);
  assert.ok(red.remaining.includes(file));
  assert.equal(read(path.join(file, 'foreign')), 'preserve');
  assert.ok(exists(artifacts(w).local) && exists(keep(w, 'retire.json')));
  assert.deepEqual(actions(w).slice(n), []);
});
test('2k a crash after the final progress deletion completes without authorizing a stop', () => {
  const w = fixture('final-checkpoint-gap');
  crash(w, 'reloaded');
  for (const key of ['local', 'locator', 'record']) fs.unlinkSync(artifacts(w)[key]);
  fs.rmdirSync(path.dirname(artifacts(w).local));
  fs.unlinkSync(keep(w, 'retire-step'));
  resume(w, []);
});
test('2k a reloaded journal can finish a crash during the local drop-in rename-aside', () => {
  const w = fixture('local-aside');
  crash(w, 'reloaded');
  const file = artifacts(w).local;
  fs.renameSync(file, path.join(path.dirname(file), '.' + path.basename(file) + '.retiring'));
  resume(w, []);
  assert.equal(exists(path.dirname(file)), false);
});

test('2k the .d directory survives engine retirement and is removed after the local drop-in', () => {
  const w = fixture('dropin-dir');
  const { local, env } = artifacts(w), dir = path.dirname(local);
  crash(w, 'reloaded');
  assert.equal(exists(env), false);
  assert.equal(exists(local), true);
  assert.ok(fs.statSync(dir).isDirectory());
  const recovered = resume(w, []);
  assert.ok(recovered.changes.indexOf('removed ' + local) < recovered.changes.indexOf('removed ' + dir));
  assert.equal(exists(dir), false);
});
test('2k retire has its own engine dispatch; phase-less apply is both; retire phase is a contract error; Command names retire', () => {
  const w = fixture('contract', { capture: true });
  assert.match(read(path.join(ROOT, 'src/contract.ts')), /export type Command = [^;]*'retire'/u);
  const valid = apply(w);
  assert.equal(valid.status, 0, JSON.stringify(valid));
  assert.ok(valid.receipt.core.prepare && valid.receipt.core.activate);
  const bad = apply(w, undefined, 'retire-with-phase');
  assert.deepEqual(bad, { status: 2, receipt: { error_code: 'E_CONTRACT' }, stderr: '' });
  // Standalone engine retire works on its own artifacts without the CLI's in-process ownership policy.
  for (const key of ['local', 'record', 'locator']) fs.unlinkSync(artifacts(w)[key]);
  ctl(w, 'daemon-reload');
  const before = actions(w).length, retired = apply(w, undefined, 'retire');
  assert.equal(retired.status, 0, JSON.stringify(retired));
  assert.equal(retired.receipt.command, 'retire');
  assert.equal(retired.receipt.core.classification, 'deployed');
  assert.equal(retired.receipt.core.prepare, undefined);
  assert.equal(retired.receipt.core.activate, undefined);
  assert.deepEqual(actions(w).slice(before), [stopped(w), '--user daemon-reload']);
  done(w);
});
test('2k remove has no remote access: throwing fetch/net/tls, recording git, missing template, no IP', () => {
  const w = fixture('no-remote', { layered: true });
  fs.unlinkSync(w.template.file);
  const net = path.join(w.tools, 'unexpected-network'), git = path.join(w.tools, 'unexpected-git');
  const record = path.join(w.tools, 'git');
  fs.writeFileSync(record, '#!/bin/sh\nprintf "%s\\n" "$@" >>' + git + '\nexit 99\n', { mode: 0o700 });
  write(w.decl, { ...w.template.instance, tools: { ...w.template.instance.tools, git: record } });
  const result = spawnSync(offline[0], [...offline.slice(1), node, driver,
    w.scratch, 'remove', '--decl', w.decl], {
    env: { KITCHEN_TEST_RETIRE_NET: net, KITCHEN_TEST_RETIRE_GIT_DIR: w.tools, PATH: w.tools + ':/usr/bin:/bin' },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(exists(net), false);
  assert.equal(exists(git), false);
  done(w);
});
test('2k unconfirmed retirement keeps local check and locator when the stand-in says active', () => {
  const w = fixture('unconfirmed');
  const managerScript = path.join(w.tools, 'systemctl');
  fs.writeFileSync(managerScript, read(managerScript).replace('    exit 0 ;;\n  restart|start)', `    [ -f "$loaded/${w.unit}/fragment" ] || echo active >"$state_dir/${w.unit}.state"
    exit 0 ;;
  restart|start)`));
  const { local, locator } = artifacts(w), before = [snap(local), snap(locator)], n = actions(w).length;
  const got = core(run(w, 'remove'), 1, 'E_UNIT');
  assert.equal(got.stopped, true);
  assert.equal(got.confirmed, false);
  assert.deepEqual(got.remaining.sort(), [local, locator, artifacts(w).record].sort());
  assert.deepEqual([snap(local), snap(locator)], before);
  assert.ok(exists(keep(w, 'retire.json')));
  assert.deepEqual(actions(w).slice(n), [stopped(w), '--user daemon-reload']);
  assert.equal(refuseNoEffects(w).classification, 'partial');
});
test('2k retained inventories are unchanged, including secrets.env and non-unit engine state', () => {
  const w = fixture('inventories', { live: true });
  const plan = parseDeclaration(read(w.decl));
  const state = path.dirname(manifest(w));
  const other = path.join(state, 'keep-me');
  fs.writeFileSync(other, 'non-unit engine state');
  const inventories = [path.join(w.root, 'builds'), plan.paths.data_dir, plan.paths.state, w.paths.pack, w.inputs,
    path.join(plan.paths.base, '.kitchen', 'cook', plan.pins.cook.commit), keep(w, 'state')];
  // Retained engine/cook trees may contain non-private modes or links; inventory them without following any links.
  const inventory = root => {
    const info = fs.lstatSync(root, { bigint: true });
    return [info.mode, info.ino, info.mtimeNs, info.ctimeNs,
      info.isDirectory() ? fs.readdirSync(root).sort().map(leaf => [leaf, inventory(path.join(root, leaf))]) : snap(root)];
  };
  const before = inventories.map(inventory), untouchedState = inventory(other);
  const secrets = [snap(w.paths.secrets_file), snap(path.join(w.prepared.build_dir, 'secrets.env'))];
  const entries = json(manifest(w)).entries.filter(e => !Object.values(artifacts(w)).includes(e.path));
  const unrelated = path.join(w.paths.unit_dir, 'unrelated.service'), outsider = unitFile(w) + '.d/keep.txt';
  fs.writeFileSync(unrelated, 'foreign unit, not ours');
  fs.writeFileSync(outsider, 'not a drop-in; leave it');
  const got = ok(w, 'remove');
  assert.deepEqual(inventories.map(inventory), before);
  assert.deepEqual([snap(w.paths.secrets_file), snap(path.join(w.prepared.build_dir, 'secrets.env'))], secrets);
  assert.deepEqual(fs.readdirSync(state).sort(), ['keep-me', 'ownership.json']);
  assert.deepEqual(inventory(other), untouchedState);
  assert.deepEqual(json(manifest(w)).entries, entries, 'only unit and pointer manifest entries retired');
  assert.equal(read(unrelated), 'foreign unit, not ours');
  assert.equal(read(outsider), 'not a drop-in; leave it');
  assert.deepEqual(got.retained.resources, [w.paths.pack]);
  assert.equal(got.retained.store, w.inputs);
});
test('2k shell guard remove allows show and reload and only this stop, not restart/start/another stop', () => {
  const w = fixture('guard');
  const log = path.join(w.tools, 'remove-guard.log');
  const call = (...args) => spawnSync(guard, ['remove', log, w.unit, path.join(w.tools, 'systemctl'), '--user', ...args], { encoding: 'utf8' });
  const observed = call('show', '-p', 'InvocationID,NeedDaemonReload', '--all', w.unit);
  assert.equal(observed.status, 0);
  assert.match(observed.stdout, /^InvocationID=[0-9a-f]{32}\nNeedDaemonReload=no\n$/u);
  const n = actions(w).length;
  for (const args of [['stop', 'another.service'], ['stop', w.unit, 'another.service'], ['restart', w.unit], ['start', w.unit], ['enable', w.unit]])
    assert.equal(call(...args).status, 97, args.join(' '));
  assert.deepEqual(actions(w).slice(n), []);
  assert.equal(call('is-active', w.unit).status, 0);
  assert.equal(call('stop', w.unit).status, 0);
  assert.equal(call('daemon-reload').status, 0);
  assert.deepEqual(actions(w).slice(n), [stopped(w), '--user daemon-reload']);
});

function lowerPriority(w) {
  const file = path.join(manager(w), 'lower-priority', w.unit);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '[Service]\nExecStart=/bin/true\n');
  return file;
}

test('2m F1: an inactive same-name foreign fragment without our artifacts is absent', () => {
  const w = world({ scratch: path.join(scratch, 'foreign-absent'), node, account: os.userInfo().username, plain: true });
  const file = lowerPriority(w);
  assert.equal(show(w, 'FragmentPath'), file);
  assert.equal(show(w, 'ActiveState'), 'inactive');
  const n = actions(w).length;
  const first = ok(w, 'remove');
  assert.equal(first.classification, 'absent');
  assert.equal(first.changed, false);
  assert.equal(first.confirmed, true);
  assert.deepEqual(ok(w, 'remove'), first);
  assert.deepEqual(actions(w).slice(n), []);
  assert.equal(exists(w.root), false);
  assert.equal(exists(file), true);
});

test('2m F1: retirement confirms ours after reload uncovers an inactive same-name foreign fragment', () => {
  const w = fixture('foreign-uncovered');
  const file = lowerPriority(w);
  const before = snap(file), n = actions(w).length;
  assert.notEqual(show(w, 'FragmentPath'), file);
  const retired = ok(w, 'remove');
  assert.equal(retired.confirmed, true);
  assert.equal(retired.classification, 'deployed');
  assert.deepEqual(actions(w).slice(n), [stopped(w), '--user daemon-reload']);
  assert.equal(show(w, 'FragmentPath'), file);
  assert.equal(show(w, 'ActiveState'), 'inactive');
  assert.deepEqual(snap(file), before);
  for (const leaf of [...Object.values(artifacts(w)), keep(w, 'retire.json'), keep(w, 'retire-step')])
    assert.equal(exists(leaf), false, leaf);
  assert.equal(ok(w, 'remove').classification, 'absent');
});

test('2m F2: resume vetoes a MainPID-only change with the same InvocationID', () => {
  const w = fixture('changed-main-pid-only');
  crash(w, 'journaled');
  const invocation = show(w, 'InvocationID'), pid = Number(show(w, 'MainPID'));
  assert.ok(pid > 1);
  fs.writeFileSync(path.join(manager(w), w.unit + '.main-pid'), String(pid - 1) + '\n');
  assert.equal(show(w, 'InvocationID'), invocation);
  assert.equal(show(w, 'MainPID'), String(pid - 1));
  assert.equal(show(w, 'NeedDaemonReload'), 'no');
  assert.equal(refuseNoEffects(w).classification, 'partial');
});

test('2m F3: a torn initial journal is named, kept, and has an explicit manual recovery step', () => {
  const w = fixture('torn-journal');
  const journal = keep(w, 'retire.json');
  fs.writeFileSync(journal, '{"version":1,', { mode: 0o400 });
  const result = refuseNoEffects(w);
  assert.equal(result.classification, 'partial');
  assert.deepEqual(result.remaining, [journal]);
  assert.ok(result.recovery.includes(journal) && result.recovery.includes(keep(w, 'retire-step')));
  assert.match(result.recovery, /no retirement effects occurred.*move it aside and retry connectome remove/u);
  assert.equal(show(w, 'ActiveState'), 'active');
});

for (const marker of ['retire.json', 'retire-step']) {
  test('2m F4: start refuses pending ' + marker + ' without manager mutations', () => {
    const w = fixture('pending-' + marker);
    fs.writeFileSync(keep(w, marker), 'pending\n', { mode: 0o400 });
    const n = actions(w).length, before = snapshot(w);
    const result = core(run(w, 'start'), 1, 'E_UNIT_CONFLICT');
    assert.equal(result.changed, false);
    assert.match(result.msg, /retirement is pending/u);
    assert.deepEqual(actions(w).slice(n), []);
    assert.deepEqual(snapshot(w), before);
  });
}
