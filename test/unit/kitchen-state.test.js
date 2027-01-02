import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { world, kitchen, privateScratch, putObject, PACK_FILES } from '../kitchen/world.mjs';
import { parseDeclaration } from '../../dist/kitchen/yaml.js';
import { readbackResources, stateChecks, statePreflight } from '../../dist/kitchen/state.js';
import { realHost } from '../../dist/io/host.js';

const scratch = privateScratch('state');
const driver = path.resolve('test/kitchen/driver.mjs');
const make = (name, extra) => world({ scratch: path.join(scratch, name), node: process.execPath, account: os.userInfo().username, ...extra });
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
const hash = value => createHash('sha256').update(value).digest('hex');
const read = w => parseDeclaration(fs.readFileSync(w.decl, 'utf8'));
const update = (w, edit) => {
  const d = read(w);
  edit(d);
  fs.writeFileSync(w.decl, JSON.stringify(d) + '\n');
};
const run = (w, argv, extraEnv = {}) => kitchen(w, process.execPath, [...argv, '--decl', w.decl], { driver, extraEnv });
const prep = (w, extraEnv = {}) => run(w, ['prepare'], extraEnv);
const step = (name, action, key = 'pack', view) => ({ KITCHEN_TEST_STATE_STEP: name, KITCHEN_TEST_STATE_ACTION: action, KITCHEN_TEST_STATE_KEY: key, ...(view ? { KITCHEN_TEST_VIEW: view } : {}) });
const keep = w => path.join(w.root, 'kitchen');
const records = w => path.join(keep(w), 'state');
const marker = (w, key) => path.join(records(w), key + '.json');
const info = p => fs.lstatSync(p, { bigint: true });
const identity = p => [String(info(p).dev), String(info(p).ino)];
const core = (result, status = 0) => {
  assert.equal(result.status, status, result.stdout || result.stderr);
  return result.receipt.core;
};
const noResourcePublished = w => {
  for (const p of [w.paths.pack, w.paths.store, w.paths.secrets_file, path.join(w.root, 'builds'), path.join(keep(w), 'receipts')])
    assert.equal(fs.existsSync(p), false, p);
  for (const p of [w.paths.state, path.dirname(w.paths.store), records(w)])
    if (fs.existsSync(p)) assert.deepEqual(fs.readdirSync(p), [], p);
};
const check = (result, name) => result.receipt?.core.checks?.find(row => row.name === name);
const ctl = (w, ...args) => spawnSync(path.join(w.tools, 'systemctl'), ['--user', ...args], { env: { ...process.env, HOME: w.home }, encoding: 'utf8' });

test('2b plain agent: plan → prepare → verify → start → readback', () => {
  const w = make('plain', { plain: true });
  const plan = core(run(w, ['plan']));
  assert.deepEqual(plan.state.map(x => x.key), ['data_dir']);
  assert.deepEqual(plan.externals, {});
  assert.equal(fs.existsSync(w.root), false);
  const prepared = core(prep(w));
  assert.deepEqual(prepared.state.map(x => x.key), ['data_dir']);
  assert.equal(info(marker(w, 'data_dir')).mode & 0o777n, 0o400n);
  assert.deepEqual(fs.readdirSync(w.paths.store), ['.kitchen-origin']);
  assert.equal(core(run(w, ['verify'])).ok, true);
  assert.equal(core(run(w, ['start', '--mock']), 2).error_code, 'E_CONTRACT');
  core(run(w, ['start']));
  assert.equal(core(run(w, ['readback'])).memory, undefined);
  assert.equal(ctl(w, 'stop', w.unit).status, 0);
  assert.equal(core(run(w, ['readback'])).ok, true);
});

test('2b refuses foreign git, empty and data_dir targets including a dangling link', () => {
  for (const [name, target] of [
    ['git-dir', w => w.paths.pack], ['git-link', w => w.paths.pack],
    ['empty-dir', w => path.join(w.paths.state, 'spare')], ['data-dir', w => w.paths.store],
  ]) {
    const w = make(name);
    update(w, d => { d.state.spare = { kind: 'empty' }; });
    const p = target(w);
    fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
    if (name.endsWith('-link')) fs.symlinkSync('/nonexistent', p);
    else fs.mkdirSync(p, { mode: 0o700 });
    const before = identity(p);
    assert.equal(core(prep(w), 1).error_code, 'E_STATE_EXISTS');
    assert.deepEqual(identity(p), before);
    if (!name.endsWith('-link')) assert.deepEqual(fs.readdirSync(p), []);
    assert.equal(fs.existsSync(w.root), false);
  }
});

test('2b second resource occupied: neither resource nor any kitchen infrastructure is written', () => {
  const w = make('occupied-second');
  update(w, d => { d.state.second = { kind: 'empty' }; });
  const second = path.join(w.paths.state, 'second');
  fs.mkdirSync(second, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(second, 'operator'), 'leave me alone');
  assert.equal(core(prep(w), 1).error_code, 'E_STATE_EXISTS');
  assert.deepEqual(fs.readdirSync(w.paths.state), ['second']);
  assert.equal(fs.readFileSync(path.join(second, 'operator'), 'utf8'), 'leave me alone');
  assert.equal(fs.existsSync(w.paths.store), false);
  assert.equal(fs.existsSync(w.root), false);
});

test('2b refuses a symbolic-link ancestor of a target before any write', () => {
  const w = make('ancestor');
  const other = fs.mkdtempSync(path.join(w.home, 'other-'));
  fs.mkdirSync(path.dirname(w.paths.state), { recursive: true, mode: 0o700 });
  fs.symlinkSync(other, w.paths.state);
  assert.equal(core(prep(w), 1).error_code, 'E_HOST_PREREQ');
  assert.deepEqual(fs.readdirSync(other), []);
  assert.equal(fs.existsSync(w.root), false);
});

test('2b one coherent cross-resource check sees all private scratches and can veto all publication', () => {
  const w = make('cross-check');
  update(w, d => { d.state.second = { kind: 'empty' }; });
  const log = path.join(w.scratch, 'check-view');
  const failed = core(prep(w, step('during-check', 'cross-refuse', 'pack', log)), 1);
  assert.equal(failed.error_code, 'E_STATE_CHECK');
  assert.ok(failed.checks.some(x => x.name === 'template.test.cross_resource' && !x.ok));
  const [view] = fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(fs.readFileSync(log, 'utf8').trim().split('\n').length, 1);
  assert.deepEqual(view.fresh, ['pack', 'second', 'data_dir']);
  assert.equal(view.phase, 'prepare');
  for (const key of view.fresh) {
    assert.match(view.paths[key], new RegExp('/\\.' + key + '\\.kitchen-new-[0-9a-f]{32}/resource$'));
    assert.equal(view.observed[key].mode, 0o700);
    assert.equal(view.observed[key].origin, true);
  }
  noResourcePublished(w);
});

for (const moment of ['during-check', 'after-check', 'before-marker', 'after-rename']) {
  for (const action of ['append', 'chmod']) {
    test('2b content lock catches ' + action + ' at ' + moment, () => {
      const w = make(moment + '-' + action);
      const result = core(prep(w, step(moment, action)), 1);
      assert.equal(result.error_code, 'E_STATE_CHECK');
      assert.ok(result.checks.some(x => x.name === 'state.pack.content' && !x.ok));
      if (moment !== 'after-rename') {
        noResourcePublished(w);
      } else {
        assert.ok(result.changes.includes('state.pack ' + w.paths.pack));
        assert.equal(fs.existsSync(marker(w, 'pack')), true);
        assert.equal(fs.existsSync(marker(w, 'data_dir')), false);
        assert.equal(check(run(w, ['verify']), 'state.pack.content').ok, false);
        assert.equal(core(prep(w), 1).error_code, 'E_STATE_CHECK');
        assert.equal(check(run(w, ['verify']), 'state.pack.content').ok, false);
      }
    });
  }
}

test('2b collision after first publish reports only published state and a retry uses the same inode', () => {
  const w = make('collision');
  update(w, d => { d.state.second = { kind: 'empty' }; });
  const second = path.join(w.paths.state, 'second');
  const viewFile = path.join(w.scratch, 'view');
  const failed = core(prep(w, step('marker', 'collision', 'second', viewFile)), 1);
  assert.equal(failed.error_code, 'E_STATE_EXISTS');
  assert.deepEqual(failed.changes.filter(x => x.startsWith('state.')), ['state.pack ' + w.paths.pack]);
  const receipts = path.join(keep(w), 'receipts');
  assert.deepEqual(fs.readdirSync(receipts), ['001-prepare.json'], 'F1: the first failed prepare still published pack');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(receipts, '001-prepare.json'))).core, failed);
  assert.equal(fs.readFileSync(path.join(second, 'foreign'), 'utf8'), 'untouched');
  assert.equal(fs.existsSync(marker(w, 'second')), false);
  assert.deepEqual(fs.readdirSync(records(w)), ['pack.json']);
  const first = JSON.parse(fs.readFileSync(marker(w, 'pack'), 'utf8'));
  assert.deepEqual([first.dev, first.ino], identity(w.paths.pack));
  fs.renameSync(second, second + '-saved');
  const retry = core(prep(w, step('observe', '', 'pack', viewFile)));
  assert.deepEqual(retry.state.map(row => [row.key, row.created]), [['pack', false], ['second', true], ['data_dir', true]]);
  const [initial, continued] = fs.readFileSync(viewFile, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(initial.paths.pack.startsWith(w.paths.state + '/.pack.kitchen-new-'), true);
  assert.deepEqual([initial.observed.pack.dev, initial.observed.pack.ino], [first.dev, first.ino]);
  assert.equal(continued.paths.pack, w.paths.pack);
  assert.deepEqual(continued.fresh, ['second', 'data_dir']);
  assert.deepEqual([first.dev, first.ino], identity(w.paths.pack));
  assert.deepEqual(fs.readdirSync(second), ['.kitchen-origin']);
});

for (const moment of ['journal', 'scratch', 'initialized', 'inventory', 'during-check', 'after-check', 'before-marker', 'marker', 'after-rename', 'published']) {
  test('2b recovers interruption at ' + moment, () => {
    const w = make('crash-' + moment);
    const crashed = prep(w, step(moment, 'crash'));
    assert.equal(crashed.status, 99, crashed.stdout);
    assert.equal(fs.existsSync(path.join(keep(w), 'receipts')), false);
    const published = moment === 'after-rename' || moment === 'published';
    const before = published ? identity(w.paths.pack) : null;
    assert.equal(fs.existsSync(w.paths.pack), published);
    assert.equal(fs.existsSync(marker(w, 'pack')), moment === 'marker' || published);
    const manual = path.join(w.paths.state, '.pack.kitchen-new-operator');
    fs.mkdirSync(manual, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(manual, 'keep'), 'operator');
    const recovered = core(prep(w));
    assert.equal(recovered.state[0].created, !published);
    if (before) assert.deepEqual(identity(w.paths.pack), before);
    assert.deepEqual(fs.readdirSync(records(w)).sort(), ['data_dir.json', 'pack.json']);
    assert.deepEqual(fs.readdirSync(w.paths.state).sort(), ['.pack.kitchen-new-operator', 'pack']);
    assert.equal(fs.readFileSync(path.join(manual, 'keep'), 'utf8'), 'operator');
  });
}

test('2b a crash before the scratch nonce leaves the unproved directory alone', () => {
  const w = make('unproved-scratch');
  assert.equal(prep(w, step('scratch-created', 'crash')).status, 99);
  const left = fs.readdirSync(w.paths.state).find(name => name.startsWith('.pack.kitchen-new-'));
  assert.ok(left);
  const directory = path.join(w.paths.state, left);
  const before = identity(directory);
  const control = core(prep(w));
  assert.equal(control.state.find(row => row.key === 'pack').recovery.uncertain, 1);
  assert.equal(control.state.find(row => row.key === 'pack').recovery.recovered, 0);
  assert.deepEqual(identity(directory), before);
});

test('2b absent resource with an unjournaled marker is foreign, not recovered', () => {
  const w = make('foreign-marker');
  core(prep(w));
  fs.renameSync(w.paths.pack, w.paths.pack + '-saved');
  const before = fs.readFileSync(marker(w, 'pack'), 'utf8');
  assert.equal(core(prep(w), 1).error_code, 'E_STATE_EXISTS');
  assert.equal(fs.readFileSync(marker(w, 'pack'), 'utf8'), before);
  assert.equal(fs.existsSync(w.paths.pack), false);
});

test('a directory put back at its path from a backup is still this kitchen\'s; one without its nonce, or a link, is not', () => {
  const root = path.join(scratch, 'put-back'), data = path.join(root, 'data'), record = path.join(root, 'kitchen/state/data_dir.json');
  const nonce = 'a'.repeat(32), empty = hash('[]');
  for (const dir of [path.dirname(record), data]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(data, '.kitchen-origin'), nonce + '\n', { mode: 0o400 });
  const [dev, ino] = identity(data);
  fs.writeFileSync(record, JSON.stringify({ schema: 'connectome.kitchen-state/v1', key: 'data_dir', kind: 'data_dir', path: data, dev, ino,
    nonce, seed_sha256: null, seed_commit: null, frozen: { paths: [], list_sha256: empty, sha256: empty } }) + '\n', { mode: 0o400 });
  const decl = { paths: { root, data_dir: data } }, uid = process.geteuid();
  const origin = () => stateChecks(decl, uid, realHost).find(row => row.name === 'state.data_dir.origin').ok;
  // readback opens no live file, so it proves the nonce on a copy only.
  const resource = () => readbackResources(decl, uid, realHost).find(row => row.key === 'data_dir'), read = () => resource().check.ok;
  const copied = () => resource().verifyCopy(data).find(row => row.name === 'state.data_dir.origin')?.ok;
  const admitted = () => { try { statePreflight(decl, uid, realHost); return true; } catch (error) { assert.equal(error.code, 'E_STATE_EXISTS'); return false; } };
  assert.deepEqual([origin(), admitted(), read(), copied()], [true, true, true, true]);
  // As an unpacked archive: other inodes, every file as it was.
  fs.renameSync(data, data + '-lost');
  assert.equal(spawnSync('cp', ['-a', data + '-lost', data]).status, 0);
  assert.notDeepEqual(identity(data), [dev, ino]);
  assert.deepEqual([origin(), admitted(), read(), copied()], [true, true, true, true]);
  fs.chmodSync(path.join(data, '.kitchen-origin'), 0o600);
  fs.writeFileSync(path.join(data, '.kitchen-origin'), 'b'.repeat(32) + '\n');
  fs.chmodSync(path.join(data, '.kitchen-origin'), 0o400);
  assert.deepEqual([origin(), admitted(), read(), copied()], [false, false, true, false]);
  fs.rmSync(data, { recursive: true });
  fs.symlinkSync(data + '-lost', data);
  assert.deepEqual([origin(), admitted(), read(), copied()], [false, false, false, undefined]);
});

const frozenRel = 'meta/purpose.md';
function frozenDigest(w, list, files) {
  return hash(JSON.stringify({ domain: 'connectome.kitchen-frozen/v1', paths: list, files: files.map(p => {
    const full = path.join(w.paths.pack, p);
    return { path: p, mode: Number(info(full).mode & 0o777n), size: String(info(full).size), sha256: hash(fs.readFileSync(full)) };
  }) }));
}
const frozenWorld = name => {
  const w = make(name, { packFiles: { ...PACK_FILES, 'frozen/nested/rule': 'seed rule\n' } });
  update(w, d => { d.state.pack.frozen = ['meta/purpose.md', 'frozen/']; });
  core(prep(w));
  return w;
};

test('2b seed frozen manifest, pre-start agreement, mutable edit and runtime local-check block', () => {
  const w = frozenWorld('frozen');
  const list = ['frozen/', frozenRel], files = ['frozen/nested/rule', frozenRel];
  const seed = frozenDigest(w, list, files), record = JSON.parse(fs.readFileSync(marker(w, 'pack'), 'utf8'));
  assert.deepEqual(record.frozen, { paths: list, list_sha256: hash(JSON.stringify(list)), sha256: seed });
  assert.equal(record.seed_commit, w.seedCommit);
  assert.equal(record.seed_sha256, path.basename(path.dirname(w.objects['memory-seed.bundle'])));
  fs.appendFileSync(path.join(w.paths.pack, 'notes/.keep'), 'mutable');
  assert.equal(check(run(w, ['verify']), 'state.pack.frozen').detail, 'agreed frozen digest ' + seed);
  const rule = path.join(w.paths.pack, files[0]);
  fs.appendFileSync(rule, 'operator pre-start edit');
  const edited = frozenDigest(w, list, files), red = check(run(w, ['verify']), 'state.pack.frozen');
  assert.equal(red.ok, false);
  assert.ok(red.detail.includes(seed) && red.detail.includes(edited));
  update(w, d => { d.agreed = { pack: edited }; });
  assert.equal(check(run(w, ['verify']), 'state.pack.frozen').ok, true);
  core(prep(w)); // the new agreement is a separate release
  core(run(w, ['start']));
  assert.equal(ctl(w, 'stop', w.unit).status, 0);
  fs.appendFileSync(rule, 'runtime edit');
  const checkLocal = run(w, ['verify', '--local']);
  core(checkLocal, 3);
  assert.equal(check(checkLocal, 'state.pack.frozen').ok, false);
  const journal = path.join(w.tools, 'fake-systemd', w.unit + '.journal');
  const hostTurns = () => fs.readFileSync(journal, 'utf8').split('\n').filter(line => line === 'mock host: one mock turn done').length;
  const before = hostTurns();
  assert.equal(before, 1);
  assert.notEqual(ctl(w, 'restart', w.unit).status, 0);
  assert.equal(hostTurns(), before);
  update(w, d => { d.agreed.pack = frozenDigest(w, list, files); });
  const candidate = core(prep(w));
  assert.equal(core(run(w, ['start'])).request_id, candidate.request_id);
  assert.equal(hostTurns(), before + 1, 'accepting a new agreement while stopped starts the new release');
});

test('2b a changed frozen list requires an explicit agreement with both lists and current digest', () => {
  const w = frozenWorld('frozen-list');
  update(w, d => { d.state.pack.frozen = [frozenRel]; });
  const digest = frozenDigest(w, [frozenRel], [frozenRel]);
  const red = check(run(w, ['verify']), 'state.pack.frozen');
  assert.equal(red.ok, false);
  for (const words of ['["frozen/","meta/purpose.md"]', '["meta/purpose.md"]', digest, 'agree by setting `agreed.pack`'])
    assert.ok(red.detail.includes(words), red.detail);
  update(w, d => { d.agreed = { pack: digest }; });
  assert.equal(check(run(w, ['verify']), 'state.pack.frozen').ok, true);
});

test('2b a template that freezes nothing any more leaves a resource with the list that it was made with', () => {
  const w = frozenWorld('frozen-none');
  update(w, d => { delete d.state.pack.frozen; });
  assert.equal(check(run(w, ['verify']), 'state.pack.frozen').ok, true);
  core(prep(w));
  fs.appendFileSync(path.join(w.paths.pack, 'frozen/nested/rule'), 'an edit');
  assert.equal(check(run(w, ['verify']), 'state.pack.frozen').ok, false);
});

for (const kind of ['link', 'hard link', 'intermediate link', 'missing named file']) {
  test('2b frozen walk refuses ' + kind, () => {
    const w = frozenWorld('frozen-' + kind.replaceAll(' ', '-'));
    const file = path.join(w.paths.pack, 'frozen/nested/rule');
    if (kind === 'link') {
      fs.renameSync(file, file + '-saved'); fs.symlinkSync(file + '-saved', file);
    } else if (kind === 'hard link') {
      fs.linkSync(file, path.join(w.paths.pack, 'alias'));
    } else if (kind === 'intermediate link') {
      const dir = path.dirname(file);
      fs.renameSync(dir, dir + '-saved'); fs.symlinkSync(dir + '-saved', dir);
    } else fs.unlinkSync(path.join(w.paths.pack, frozenRel));
    assert.equal(check(run(w, ['verify']), 'state.pack.frozen').ok, false);
  });
}

test('2b O11: bad input, path and secrets-file mode are refused before even probing linger', () => {
  for (const failure of ['input', 'path', 'secrets']) {
    const w = make('linger-' + failure);
    const sudo = path.join(w.tools, 'sudo'), log = path.join(w.tools, 'loginctl-called');
    fs.writeFileSync(sudo, '#!/bin/sh\ntouch "$0.called"\n', { mode: 0o755 });
    fs.writeFileSync(path.join(w.tools, 'loginctl'), '#!/bin/sh\ntouch ' + log + '\necho no\n');
    update(w, d => { d.tools.sudo = sudo; });
    const code = { input: 'E_INPUT_MISSING', path: 'E_HOST_PREREQ', secrets: 'E_SECRETS' }[failure];
    if (failure === 'input') fs.unlinkSync(w.objects.bun);
    if (failure === 'path') {
      fs.mkdirSync(path.dirname(w.paths.state), { recursive: true });
      fs.symlinkSync('/nonexistent', w.paths.state);
    }
    if (failure === 'secrets') {
      fs.mkdirSync(path.dirname(w.paths.secrets_file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(w.paths.secrets_file, '{}\n', { mode: 0o644 });
    }
    const result = core(prep(w), failure === 'secrets' ? 2 : 1);
    assert.equal(result.error_code, code);
    assert.equal(fs.existsSync(sudo + '.called'), false);
    assert.equal(fs.existsSync(log), false);
    assert.equal(fs.existsSync(w.root), false);
  }
});

test('2b object reader refuses link, wrong mode, two links, wrong digest, and linked digest directory', () => {
  for (const name of ['link', 'mode', 'two-links', 'wrong-digest', 'linked-parent', 'bun-not-executable']) {
    const w = make('object-' + name, { plain: true });
    const file = name === 'bun-not-executable' ? w.objects.bun : w.objects['recipe.json'];
    if (name === 'link') {
      fs.renameSync(file, file + '-saved'); fs.symlinkSync(file + '-saved', file);
    } else if (name === 'mode') fs.chmodSync(file, 0o600);
    else if (name === 'two-links') fs.linkSync(file, path.join(w.work, 'alias'));
    else if (name === 'linked-parent') {
      const parent = path.dirname(file);
      fs.renameSync(parent, parent + '-saved'); fs.symlinkSync(parent + '-saved', parent);
    } else if (name === 'bun-not-executable') fs.chmodSync(file, 0o400);
    else {
      fs.chmodSync(file, 0o600); fs.appendFileSync(file, 'changed'); fs.chmodSync(file, 0o400);
    }
    assert.equal(core(run(w, ['plan']), 1).error_code, 'E_INPUT_DIGEST');
    assert.equal(core(prep(w), 1).error_code, 'E_INPUT_DIGEST');
    assert.equal(fs.existsSync(w.root), false);
  }
});

test('2b hashes every declared object, ignoring SHA256SUMS, staged files and slice-1 names', () => {
  const w = make('all-inputs');
  const keys = ['pins.bun', 'pins.cook', 'pins.host', 'pins.packages.agent-framework', 'pins.packages.context-manager', 'pins.packages.membrane',
    'pins.packages.chronicle', 'agent.recipe', 'state.pack.seed', 'plugin'];
  fs.mkdirSync(path.join(w.inputs, 'staged'));
  fs.writeFileSync(path.join(w.inputs, 'SHA256SUMS'), 'intentionally not an index\n');
  assert.deepEqual(core(run(w, ['plan'])).inputs.map(x => x.key), keys);
  for (const [input, obj] of Object.entries(w.objects)) {
    fs.renameSync(obj, obj + '-saved');
    fs.copyFileSync(obj + '-saved', path.join(w.inputs, path.basename(obj)));
    fs.copyFileSync(obj + '-saved', path.join(w.inputs, 'staged', path.basename(obj)));
    const pluginMissing = input === 'bundle-memory.mjs';
    const absent = core(run(w, ['plan']), pluginMissing ? 3 : 1);
    assert.equal(absent.error_code, pluginMissing ? 'E_CHECK' : 'E_INPUT_MISSING');
    assert.equal(absent.inputs.filter(x => !x.ok).length, 1);
    fs.renameSync(obj + '-saved', obj);
  }
  const plain = make('plugin-input', { plain: true });
  const plug = putObject(plain.inputs, 'nested/check.mjs',
    'export const check = request => ({ protocol: request.protocol, hook: "check", checks: [] });\n');
  update(plain, d => { d.plugin = { input: 'nested/check.mjs', sha256: path.basename(path.dirname(plug)), capabilities: ['check'] }; });
  assert.equal(core(run(plain, ['plan'])).inputs.find(row => row.key === 'plugin').ok, true);
  fs.unlinkSync(plug);
  const missing = core(run(plain, ['plan']), 3);
  assert.equal(missing.error_code, 'E_CHECK');
  assert.equal(missing.inputs.find(row => row.key === 'plugin').error_code, 'E_INPUT_MISSING');
  assert.equal(fs.existsSync(plain.root), false);
});

test('2b/2d verify and start recheck the object store; deployed readback and verify --local survive missing caller inputs', () => {
  const w = make('late-input', { plain: true });
  core(prep(w));
  core(run(w, ['start']));
  assert.equal(ctl(w, 'stop', w.unit).status, 0);
  fs.chmodSync(w.objects['membrane.tgz'], 0o600);
  assert.equal(check(run(w, ['verify']), 'input.pins.packages.membrane').ok, false);
  const start = run(w, ['start']);
  assert.equal(core(start, 3).error_code, 'E_CHECK');
  assert.equal(check(start, 'input.pins.packages.membrane').ok, false);
  const config = core(run(w, ['readback'])).readback.config;
  assert.equal(config.status, 'ok');
  assert.deepEqual(config.caller, { release_id: null, matches_deployed: null, reason: 'E_INPUT_DIGEST' });
  assert.equal(core(run(w, ['verify', '--local'])).ok, true);
});

test('2b cutover refuses a slice-1 root without a write on every op', () => {
  const w = make('cutover');
  fs.mkdirSync(path.join(keep(w), 'receipts'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(keep(w), 'memory.json'), '{"schema":"connectome.kitchen-memory/v1"}\n');
  const before = info(keep(w)), file = path.join(keep(w), 'operator-receipt.json');
  for (const op of [['plan'], ['prepare'], ['verify'], ['verify', '--local'], ['start'], ['readback']]) {
    const refused = core(run(w, [...op, '--receipt', file]), 2);
    assert.equal(refused.error_code, 'E_DECL');
    assert.match(refused.msg, /slice-1.*fresh root/u);
    assert.equal(refused.changed, false);
  }
  assert.equal(info(keep(w)).mtimeNs, before.mtimeNs);
  assert.deepEqual(fs.readdirSync(keep(w)).sort(), ['memory.json', 'receipts']);
  assert.deepEqual(fs.readdirSync(path.join(keep(w), 'receipts')), []);
});
