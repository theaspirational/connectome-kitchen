import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { adapt } from '../../dist/cook.js';
import { Deployment } from '../../dist/deploy.js';
import { checkRecipe, engineRequest, load } from '../../dist/kitchen/ops.js';
import { profileOf, releasePolicy } from '../../dist/kitchen/release.js';
import { readOpsDeclaration } from '../../dist/kitchen/decl.js';
import { parseDeclaration } from '../../dist/kitchen/yaml.js';
import { canonical, dict } from '../../dist/pylike/pydump.js';
import { loads } from '../../dist/pylike/pyjson.js';
import { bindRecipe, kitchen, OKFY, privateScratch, repinRecipe, sha256File, world } from '../kitchen/world.mjs';

const scratch = privateScratch('release');
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
const node = process.execPath, driver = path.resolve('test/kitchen/driver.mjs');
const make = (label, options = {}) => world({ scratch: path.join(scratch, label), node, account: os.userInfo().username, ...options });
const run = (w, args) => kitchen(w, node, [...args, '--decl', w.decl], { driver });
const local = w => kitchen(w, node, ['verify', '--local', '--locator', path.join(keep(w), 'unit-locator')]);
const keep = w => path.join(w.root, 'kitchen');
const releaseDir = (w, id) => path.join(keep(w), 'releases', id);
const read = file => fs.readFileSync(file, 'utf8');
const sha = value => createHash('sha256').update(value).digest('hex');
const update = (w, edit) => {
  const decl = parseDeclaration(read(w.decl));
  edit(decl);
  fs.writeFileSync(w.decl, JSON.stringify(decl));
};
function core(result, status = 0) {
  assert.equal(result.status, status, result.stdout || result.stderr);
  return result.receipt.core;
}
function writeTampered(file, bytes) {
  const mode = fs.statSync(file).mode & 0o777;
  fs.chmodSync(file, 0o600);
  fs.writeFileSync(file, bytes);
  fs.chmodSync(file, mode);
}
function readOnlySpec(w, binding) {
  const home = process.env.HOME;
  try {
    process.env.HOME = w.home;
    const ctx = load(w.decl), body = engineRequest(ctx, checkRecipe(ctx.decl), 'readonly', '/dev/null');
    // Same normalized request, on the policy-free constructor route.
    return new Deployment({ config: body.get('config'), versions: body.get('versions'), base: body.get('base'),
      root: body.get('root'), unit_dir: body.get('unit_dir'), cook_command: binding.cook_identity, check: true });
  } finally { process.env.HOME = home; }
}

test('2c adapter main: plan → prepare → start → local, spec/identity/reuse and tamper controls', () => {
  const w = make('adapter');
  bindRecipe(w, false);
  const plan = core(run(w, ['plan']));
  assert.equal(fs.existsSync(w.root), false);
  const prepared = core(run(w, ['prepare']));
  assert.equal(prepared.request_id, plan.request_id);
  assert.equal(prepared.build_dir, path.join(w.root, 'builds', plan.request_id));
  assert.equal(fs.existsSync(path.join(w.root, 'current')), false);
  assert.equal(fs.existsSync(path.join(keep(w), 'unit-locator')), false);
  const specFile = path.join(prepared.build_dir, 'deployment.json');
  const recipeFile = path.join(prepared.build_dir, 'cook-recipe.json');
  const dir = releaseDir(w, plan.request_id);
  const policyFile = path.join(dir, 'policy.json'), bindingFile = path.join(dir, 'binding.json');
  const spec = read(specFile), recipe = read(recipeFile), binding = JSON.parse(read(bindingFile)), policy = JSON.parse(read(policyFile));
  assert.deepEqual(Object.keys(JSON.parse(spec)), ['config', 'pins']);
  const unopted = readOnlySpec(w, binding);
  assert.equal(spec, canonical(unopted.spec));
  assert.equal(unopted.request_id, sha(canonical(dict({ spec: loads(spec), cook: binding.cook_identity }))));
  assert.notEqual(unopted.request_id, prepared.request_id);
  assert.equal(binding.policy_sha256, sha(read(policyFile)));
  assert.equal(binding.policy_sha256, plan.policy_sha256);
  assert.equal(binding.request_id, sha(canonical(dict({ spec: loads(spec), cook: binding.cook_identity, release_policy: binding.policy_sha256 }))));
  assert.equal(binding.request_id, prepared.request_id);
  assert.equal(sha(recipe), policy.recipe_sha256);
  assert.equal(JSON.parse(recipe).description, 'hello');
  assert.equal(JSON.parse(recipe).agent.model, 'mock-model');
  assert.equal(JSON.parse(recipe).mcpServers.memory.args[2], w.paths.pack);
  assert.deepEqual(policy.profile, plan.profile);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['binding.json', 'plugin.mjs', 'policy.json']);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  const effective = JSON.parse(spec).config.recipe_file.path;
  for (const file of [policyFile, bindingFile, effective]) assert.equal(fs.statSync(file).mode & 0o777, 0o400);
  assert.equal(effective, path.join(keep(w), 'recipes', policy.recipe_sha256 + '.json'));
  assert.equal(read(effective), recipe);
  assert.equal(fs.existsSync(path.join(prepared.build_dir, 'binding.json')), false);
  const calls = path.join(w.root, 'verify-cook-calls.jsonl');
  assert.equal(read(calls).trim().split('\n').length, 1, 'ran the real adapter main’s cook-tree seam once');
  const before = [dir, effective].map(file => fs.statSync(file).ino);
  const reused = core(run(w, ['prepare']));
  assert.equal(reused.request_id, plan.request_id);
  assert.equal(reused.changed, false);
  assert.deepEqual([dir, effective].map(file => fs.statSync(file).ino), before);
  assert.equal(read(calls).trim().split('\n').length, 1, 'no adapter on reuse');
  core(run(w, ['start']));
  assert.equal(fs.readlinkSync(path.join(w.root, 'current')), prepared.build_dir);
  assert.equal(fs.statSync(path.join(keep(w), 'unit-locator')).mode & 0o777, 0o400);
  assert.equal(core(local(w)).policy_sha256, plan.policy_sha256);
  for (const [file, bad] of [
    [bindingFile, JSON.stringify({ ...binding, cook_identity: [...binding.cook_identity, 'different'] })],
    [bindingFile, JSON.stringify({ ...binding, policy_sha256: 'd'.repeat(64) })],
    [policyFile, JSON.stringify({ ...policy, recipe_sha256: 'e'.repeat(64) })],
    [specFile, canonical(loads(JSON.stringify({ ...JSON.parse(spec), config: { ...JSON.parse(spec).config, name: 'wrong' } })))],
  ]) {
    const good = read(file);
    writeTampered(file, bad);
    const failed = core(local(w), 3);
    assert.deepEqual(failed.checks.map(check => [check.name, check.ok]), [['unit.release', false]], file);
    writeTampered(file, good);
  }
  writeTampered(recipeFile, recipe.replace('hello', 'tampered'));
  assert.deepEqual(core(local(w), 3).checks.filter(c => !c.ok).map(c => c.name), ['recipe']);
  writeTampered(recipeFile, recipe);
  assert.equal(core(local(w)).ok, true);
  const environment = path.join(prepared.build_dir, 'secrets.env');
  writeTampered(environment, 'UNEXPECTED="fixture"\n');
  assert.deepEqual(core(local(w), 3).checks.filter(c => !c.ok).map(c => c.name), ['secrets.env']);
  writeTampered(environment, '');
  // Negative control through exactly the same adapter main, with everything but its closed spec intact.
  const out = path.join(w.root, 'builds', 'bad-spec');
  fs.mkdirSync(out);
  const badSpec = path.join(out, 'deployment.json');
  fs.writeFileSync(badSpec, JSON.stringify({ ...JSON.parse(spec), release_policy: binding.policy_sha256 }));
  fs.copyFileSync(recipeFile, path.join(out, 'cook-recipe.json'));
  const result = spawnSync(node, ['test/corpus/adapter_seam.mjs', ...binding.cook_identity.slice(1).map(word =>
    ({ '{recipe}': badSpec, '{build_dir}': out, '{state_dir}': w.paths.store })[word] ?? word)], { encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.equal(JSON.parse(result.stderr).error_code, 'E_ADAPTER_INPUT');
  const option = name => binding.cook_identity[binding.cook_identity.indexOf('--' + name) + 1];
  assert.throws(() => adapt(badSpec, out, w.paths.store, option('runtime'), option('entrypoint'), option('bun-path'), option('node-path')),
    /normalized deployment spec required/u);
});

test('2c agreement-only candidate has its own release, and manager restart uses deployed policy without caller or store', () => {
  const w = make('candidate');
  bindRecipe(w, false);
  update(w, d => { d.state.pack.frozen = ['meta/purpose.md']; });
  const deployed = core(run(w, ['prepare']));
  core(run(w, ['start']));
  const unit = path.join(w.paths.unit_dir, w.unit + '.d', '50-kitchen-local-check.conf');
  const dropin = read(unit), locator = read(path.join(keep(w), 'unit-locator'));
  const marker = JSON.parse(read(path.join(keep(w), 'state', 'pack.json')));
  update(w, d => { d.agreed = { pack: marker.frozen.sha256 }; });
  const candidate = core(run(w, ['prepare']));
  assert.notEqual(candidate.request_id, deployed.request_id);
  assert.notEqual(candidate.policy_sha256, deployed.policy_sha256);
  const policy = core(local(w));
  assert.equal(policy.policy_sha256, deployed.policy_sha256);
  const a = JSON.parse(read(path.join(releaseDir(w, deployed.request_id), 'policy.json')));
  const b = JSON.parse(read(path.join(releaseDir(w, candidate.request_id), 'policy.json')));
  const expected = structuredClone(a);
  expected.declaration.agreed = { pack: marker.frozen.sha256 };
  expected.frozen.pack.agreed = marker.frozen.sha256;
  assert.deepEqual(b, expected);
  assert.equal(read(path.join(candidate.build_dir, 'deployment.json')), read(path.join(deployed.build_dir, 'deployment.json')));
  assert.equal(read(unit), dropin);
  assert.equal(read(path.join(keep(w), 'unit-locator')), locator);
  assert.equal(fs.readlinkSync(path.join(w.root, 'current')), deployed.build_dir);
  fs.rmSync(w.decl);
  fs.rmSync(w.inputs, { recursive: true });
  const restart = spawnSync(path.join(w.tools, 'systemctl'), ['--user', 'restart', w.unit], { env: { ...process.env, HOME: w.home }, encoding: 'utf8' });
  assert.equal(restart.status, 0, restart.stderr);
  const journal = read(path.join(w.tools, 'fake-systemd', w.unit + '.journal')).split('\n');
  assert.equal(journal.filter(line => line === 'mock host: one mock turn done').length, 2);
  const pre = journal.filter(line => line.startsWith('{')).map(JSON.parse).filter(r => r.core?.local_only);
  assert.deepEqual(pre.map(r => [r.meta.exit, r.core.request_id, r.core.policy_sha256]),
    [[0, deployed.request_id, deployed.policy_sha256], [0, deployed.request_id, deployed.policy_sha256]]);
});

test('2c foreign release record is refused, never replaced', () => {
  const w = make('foreign');
  const prepared = core(run(w, ['prepare']));
  const file = path.join(releaseDir(w, prepared.request_id), 'policy.json');
  writeTampered(file, '{}');
  const original = fs.statSync(file).ino;
  const result = core(run(w, ['prepare']), 1);
  assert.equal(result.error_code, 'E_STATE_EXISTS');
  assert.equal(result.changed, false);
  assert.equal(read(file), '{}');
  assert.equal(fs.statSync(file).ino, original);
});

const cases = [
  ['missing pointer', d => { d.agent.bindings = [{ at: '/missing', value: 'name' }]; }],
  ['non-null pointer', d => { d.agent.bindings = [{ at: '/description', value: 'name' }]; }],
  ['duplicate pointer', d => { d.agent.bindings = [{ at: '/description', value: 'name' }, { at: '/description', value: 'name' }]; }, r => { r.description = null; }],
  ['non-null model', () => {}, r => { r.agent.model = 'fixed'; }],
  ['duplicate implicit model', d => { d.agent.bindings = [{ at: '/agent/model', value: 'agent.model' }]; }],
  ...['state.missing', 'parameters.missing', 'externals.missing.command', 'externals.missing.script'].map(source =>
    ['undeclared ' + source, d => { d.agent.bindings = [{ at: '/description', value: source }]; }, r => { r.description = null; }]),
  ['parameter without default or setting', d => { d.parameters = { absent: { kind: 'text' } }; }],
  ['a substituted credential field', d => { d.agent.bindings = [{ at: '/agent/apiKey', value: 'name' }]; }, r => { r.agent.apiKey = null; }],
  ['substituted interpolation', d => { d.parameters = { text: { kind: 'text', default: '${NAME}' } }; d.agent.bindings = [{ at: '/description', value: 'parameters.text' }]; }, r => { r.description = null; }],
];
for (const [label, edit, recipeEdit] of cases) {
  test('2c recipe refuses ' + label, () => {
    const w = make('slots', { plain: true, scratch: fs.mkdtempSync(path.join(scratch, 'case-')) });
    if (recipeEdit) { const recipe = JSON.parse(read(w.objects['recipe.json'])); recipeEdit(recipe); repinRecipe(w, JSON.stringify(recipe)); }
    update(w, edit);
    assert.equal(core(run(w, ['plan']), 1).error_code, 'E_RECIPE');
    assert.equal(core(run(w, ['prepare']), 1).error_code, 'E_RECIPE');
    assert.equal(fs.existsSync(w.root), false);
  });
}

test('2c model and setting change the id; independent worlds at identical paths agree, different home differs', () => {
  const one = make('same');
  bindRecipe(one, false);
  const a = core(run(one, ['prepare']));
  const bytes = read(path.join(a.build_dir, 'cook-recipe.json'));
  const original = read(one.decl);
  update(one, d => { d.agent.model = 'another-model'; });
  const model = core(run(one, ['plan'])).request_id;
  fs.writeFileSync(one.decl, original);
  update(one, d => { d.settings = { greeting: 'set by operator' }; });
  const setting = core(run(one, ['prepare']));
  assert.equal(new Set([a.request_id, model, setting.request_id]).size, 3);
  assert.equal(JSON.parse(read(path.join(setting.build_dir, 'cook-recipe.json'))).description, 'set by operator');
  fs.rmSync(one.scratch, { recursive: true });
  const two = make('same');
  bindRecipe(two, false);
  const b = core(run(two, ['prepare']));
  assert.equal(two.home, one.home);
  assert.equal(b.request_id, a.request_id);
  assert.equal(read(path.join(b.build_dir, 'cook-recipe.json')), bytes);
  const other = make('other-home');
  bindRecipe(other, false);
  assert.notEqual(other.home, one.home);
  assert.notEqual(core(run(other, ['plan'])).request_id, a.request_id);
});

test('2c pure policy plugin digest and profile semantics', () => {
  const w = make('profile');
  const decl = readOpsDeclaration(read(w.decl));
  const a = releasePolicy(decl, '1'.repeat(64), { pluginSha256: 'a'.repeat(64) }), b = releasePolicy(decl, '1'.repeat(64), { pluginSha256: 'b'.repeat(64) });
  assert.notEqual(a.sha256, b.sha256);
  assert.deepEqual({ ...a.policy, plugin_sha256: b.policy.plugin_sha256 }, b.policy);
  const profile = profileOf(decl);
  update(w, d => {
    d.build.network = 'none'; d.pins.host.input = 'renamed.bundle'; d.pins.host.url = 'https://example.invalid/mirror';
    d.pins.packages = Object.fromEntries(Object.entries(d.pins.packages).reverse());
  });
  assert.deepEqual(profileOf(readOpsDeclaration(read(w.decl))), profile);
  update(w, d => { d.profile = { id: 'test-profile', version: 3 }; d.pins.host.sha256 = 'f'.repeat(64); });
  const other = profileOf(readOpsDeclaration(read(w.decl)));
  assert.equal(other.id, 'test-profile');
  assert.equal(other.version, 3);
  assert.notEqual(other.sha256, profile.sha256);
});

test('2c named external servers: two non-memory servers through strict cook and local, with truthful receipts', () => {
  const w = make('externals', { plain: true });
  const pinned = { ...OKFY, sha256: sha256File(OKFY.script), commit: 'a'.repeat(40) };
  update(w, d => {
    d.state = { cache: { kind: 'empty' } };
    d.externals = { alpha: { ...pinned, data: 'cache' }, beta: pinned };
    d.agent.bindings = [{ at: '/mcpServers/alpha/args/1', value: 'state.cache' }];
  });
  const server = { ...OKFY, source: { external: true }, args: [OKFY.script] };
  delete server.script;
  repinRecipe(w, JSON.stringify({ ...w.recipe, mcpServers: { alpha: { ...server, args: [OKFY.script, null] }, beta: server } }));
  const prepared = core(run(w, ['prepare']));
  const spec = JSON.parse(read(path.join(prepared.build_dir, 'deployment.json')));
  assert.deepEqual(spec.config.external_data_args, [{ server: 'alpha', command: OKFY.command,
    args: [OKFY.script, path.join(w.paths.state, 'cache')], path: path.join(w.paths.state, 'cache'), kind: 'dir' }]);
  const started = core(run(w, ['start']));
  const checked = core(local(w));
  for (const receipt of [prepared, started, checked]) {
    assert.deepEqual(Object.keys(receipt.externals).sort(), ['alpha', 'beta']);
    for (const name of ['alpha', 'beta']) {
      assert.deepEqual(receipt.externals[name], { command: pinned.command, script: pinned.script, commit: pinned.commit,
        launcher_verified: true, commit_verified: false, provenance: 'launcher verified, external server commit expected but not verified' });
      assert.ok(checked.checks.some(check => check.name === 'host.external.' + name && check.ok));
      assert.ok(checked.checks.some(check => check.name === 'external.' + name + '.engine' && check.ok));
    }
  }
  update(w, d => { d.externals.beta.sha256 = 'f'.repeat(64); });
  const refused = core(run(w, ['prepare']), 1);
  assert.equal(refused.externals.alpha.launcher_verified, true);
  assert.equal(refused.externals.beta.launcher_verified, false);
  assert.match(refused.externals.beta.provenance, /launcher NOT verified.*commit not verified/u);
});

test('2c mock agent with declared secrets refuses E_RECIPE before any write', () => {
  const w = make('secrets');
  update(w, d => { d.agent.secrets = ['FIXTURE_API_KEY']; });
  const before = fs.readdirSync(w.home);
  for (const args of [['plan'], ['prepare'], ['start']]) {
    const result = core(run(w, args), args[0] === 'start' ? 2 : 1);
    assert.equal(result.error_code, args[0] === 'start' ? 'E_SECRETS' : 'E_RECIPE');
    assert.equal(result.changed, false);
    assert.deepEqual(fs.readdirSync(w.home), before);
    assert.equal(fs.existsSync(path.join(keep(w), 'receipts')), false);
  }
});


test('2c escaped pointer and array index bind data_dir and a required setting', () => {
  const w = make('escapes', { plain: true });
  update(w, d => {
    d.agent.bindings = [
      { at: '/fixture/a~0~1/0', value: 'paths.data_dir' },
      { at: '/fixture/a~0~1/1', value: 'parameters.content' },
    ];
    d.parameters = { content: { kind: 'text' } };
    d.settings = { content: '' };
  });
  repinRecipe(w, JSON.stringify({ ...w.recipe, fixture: { 'a~/': [null, null] } }));
  const prepared = core(run(w, ['prepare']));
  assert.deepEqual(JSON.parse(read(path.join(prepared.build_dir, 'cook-recipe.json'))).fixture, { 'a~/': [w.paths.store, ''] });
});

test('2c F1 carry-in: conflicting effective recipe refuses before any resource or release publication', () => {
  const w = make('foreign-recipe');
  bindRecipe(w, false);
  const decl = readOpsDeclaration(read(w.decl));
  const recipe = checkRecipe(decl);
  const parent = path.join(keep(w), 'recipes'), file = path.join(parent, recipe.sha256 + '.json');
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  fs.chmodSync(keep(w), 0o700);
  fs.chmodSync(w.root, 0o700);
  fs.writeFileSync(file, 'partial/foreign', { mode: 0o400 });
  const before = fs.statSync(file);
  const result = core(run(w, ['prepare']), 1);
  assert.equal(result.error_code, 'E_STATE_EXISTS');
  assert.equal(result.changed, false);
  assert.equal(read(file), 'partial/foreign');
  assert.equal(fs.statSync(file).ino, before.ino);
  for (const absent of [w.paths.pack, w.paths.store, w.paths.secrets_file, path.join(w.root, 'builds'),
    ...['releases', 'receipts', '.state-lock'].map(leaf => path.join(keep(w), leaf))]) assert.equal(fs.existsSync(absent), false, absent);
  // Removing the conflict allows a clean retry; equal recipes are reused.
  fs.unlinkSync(file);
  core(run(w, ['prepare']));
  assert.deepEqual(fs.readFileSync(file), recipe.bytes);
  const inode = fs.statSync(file).ino;
  core(run(w, ['prepare']));
  assert.equal(fs.statSync(file).ino, inode);
});

test('2c F1 carry-in: recipe and locator finish in private scratch; short write publishes nothing and racing targets win', async () => {
  const { publishRecipe, publishLocator, recipePath, locatorPath } = await import('../../dist/kitchen/release.js');
  const w = make('atomic-leaves', { plain: true });
  const decl = readOpsDeclaration(read(w.decl)), uid = process.geteuid();
  const recipe = Buffer.from('{"recipe":"fixture"}'), digest = sha(recipe);
  fs.mkdirSync(keep(w), { recursive: true, mode: 0o700 });
  const original = fs.writeFileSync, notes = [];
  for (const [target, publish, conflict] of [
    [recipePath(keep(w), digest), () => publishRecipe(decl.tools.python3, keep(w), recipe, digest, uid, v => notes.push(v)), 'E_STATE_EXISTS'],
    [locatorPath(keep(w)), () => publishLocator(keep(w), decl, uid, v => notes.push(v)), 'E_UNIT_CONFLICT'],
  ]) {
    const scratchWrite = (file, bytes) => {
      assert.equal(fs.existsSync(target), false);
      assert.equal(path.dirname(path.dirname(file)), path.dirname(target));
      assert.match(path.basename(path.dirname(file)), /^\.publish-/);
      assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
      assert.ok(Buffer.isBuffer(bytes));
    };
    try {
      fs.writeFileSync = (file, bytes, options) => {
        scratchWrite(file, bytes);
        original(file, bytes.subarray(0, 1), options);
        throw Object.assign(new Error('injected short write'), { code: 'ENOSPC' });
      };
      assert.throws(publish, { code: 'ENOSPC' });
    } finally { fs.writeFileSync = original; }
    assert.equal(fs.existsSync(target), false);
    assert.ok(fs.readdirSync(path.dirname(target)).every(leaf => !leaf.startsWith('.publish-')));
    let inode;
    try {
      fs.writeFileSync = (file, bytes, options) => {
        scratchWrite(file, bytes);
        original(file, bytes, options);
        original(target, 'racing occupant', { flag: 'wx', mode: 0o400 });
        inode = fs.statSync(target).ino;
      };
      assert.throws(publish, { code: conflict });
    } finally { fs.writeFileSync = original; }
    assert.equal(read(target), 'racing occupant');
    assert.equal(fs.statSync(target).ino, inode);
    assert.deepEqual(notes, []);
    fs.unlinkSync(target);
    publish();
    inode = fs.statSync(target).ino;
    assert.equal(fs.statSync(target).mode & 0o777, 0o400);
    publish();
    assert.equal(fs.statSync(target).ino, inode);
    assert.equal(notes.length, 1);
    notes.length = 0;
  }
});

test('2f F7: verify --local refuses a correctly bound 2d release with a persisted builtin', () => {
  const w = make('legacy-builtin');
  bindRecipe(w, false);
  const prepared = core(run(w, ['prepare']));
  core(run(w, ['start']));
  assert.equal(core(local(w)).request_id, prepared.request_id);

  // 29d3774 recorded the resolved builtin as declaration.builtin, not as plugin.builtin.
  // Reproduce its canonical record and matching request ID, not a mutation that also breaks the binding.
  const oldDir = releaseDir(w, prepared.request_id);
  const { declaration: { plugin: _plugin, ...declaration }, ...policy } = JSON.parse(read(path.join(oldDir, 'policy.json')));
  const oldPolicy = canonical(loads(JSON.stringify({ ...policy, declaration: { ...declaration, builtin: 'bundle-memory' },
    plugin_sha256: null })));
  const policyHash = sha(oldPolicy);
  const spec = read(path.join(prepared.build_dir, 'deployment.json'));
  const binding = JSON.parse(read(path.join(oldDir, 'binding.json')));
  const id = sha(canonical(dict({ spec: loads(spec), cook: binding.cook_identity, release_policy: policyHash })));
  assert.notEqual(id, prepared.request_id);
  const build = path.join(w.root, 'builds', id), release = releaseDir(w, id);
  fs.mkdirSync(build, { mode: 0o700 });
  fs.mkdirSync(release, { mode: 0o700 });
  for (const leaf of ['deployment.json', 'cook-recipe.json', 'secrets.env'])
    fs.copyFileSync(path.join(prepared.build_dir, leaf), path.join(build, leaf));
  fs.writeFileSync(path.join(build, '.prepared'), id, { mode: 0o600 });
  fs.writeFileSync(path.join(release, 'policy.json'), oldPolicy, { mode: 0o400 });
  fs.writeFileSync(path.join(release, 'binding.json'), canonical(loads(JSON.stringify({
    ...binding, request_id: id, policy_sha256: policyHash,
  }))), { mode: 0o400 });
  const current = path.join(w.root, 'current');
  fs.unlinkSync(current);
  fs.symlinkSync(build, current);

  const refused = core(local(w), 3);
  assert.equal(refused.error_code, 'E_CHECK');
  assert.equal(refused.local_only, true);
  assert.deepEqual(refused.checks.map(c => [c.name, c.ok]), [['unit.release', false]]);
  assert.equal(fs.readlinkSync(current), build);
  assert.equal(read(path.join(release, 'policy.json')), oldPolicy);
});

test('2m 2c O1: local verify diagnoses a deployed home outside the effective account home', () => {
  const w = make('account-home', { plain: true });
  bindRecipe(w, true);
  core(run(w, ['prepare']));
  core(run(w, ['start']));
  // Inherited HOME is irrelevant: verify still succeeds under the real effective account.
  const locator = path.join(keep(w), 'unit-locator');
  const args = ['verify', '--local', '--locator', locator];
  assert.equal(core(kitchen(w, node, args, { extraEnv: { HOME: '/nonexistent' } })).ok, true);
  // Control exactly what the account lookup returns, leaving the deployed binding untouched.
  const preload = path.join(w.tools, 'account-home.cjs');
  fs.writeFileSync(preload, "const os = require('node:os');\nconst info = os.userInfo();\n" +
    "os.userInfo = () => ({ ...info, homedir: '/nonexistent' });\n");
  const refused = core(kitchen(w, node, args, { extraEnv: { HOME: w.home, NODE_OPTIONS: '--require ' + preload } }), 3);
  assert.equal(refused.error_code, 'E_CHECK');
  assert.match(refused.msg, /deployed declaration home is not the effective account home/u);
  assert.match(refused.checks[0].detail, /inherited HOME cannot select/u);
});

test('2m verify and start refuse current when only the deployed home is outside the effective account home', () => {
  const { call, deployed, w } = changedAccountHome('current-account-home');
  const calls = path.join(w.tools, 'fake-systemd/calls.log');
  const mutations = () => read(calls).split('\n').filter(line => /^--user (?:daemon-reload|start|restart|stop)\b/u.test(line));
  const before = mutations();
  for (const op of ['verify', 'start']) {
    const refused = core(call(op), 3);
    assert.equal(refused.error_code, 'E_CHECK');
    assert.equal(refused.checks.find(c => c.name === 'engine.prepared').ok, true);
    assert.equal(refused.checks.find(c => c.name === 'engine.current').ok, false);
  }
  assert.deepEqual(mutations(), before);
  assert.equal(fs.readlinkSync(path.join(w.root, 'current')), deployed.build_dir);
});

test('2m readback refuses a deployed binding outside the effective account home even with a valid caller', () => {
  const { call, candidate } = changedAccountHome('readback-account-home');
  const refused = core(call('readback'), 3);
  assert.equal(refused.error_code, 'E_CHECK');
  assert.equal(refused.checks.find(c => c.name === 'unit.release').ok, false);
  assert.equal(refused.readback.config.status, 'red');
  assert.equal(refused.readback.config.request_id, null);
  assert.equal(refused.readback.config.caller.release_id, candidate.request_id);
  assert.equal(refused.current, null);
});

function changedAccountHome(label) {
  const w = make(label, { plain: true });
  bindRecipe(w, true);
  // Start under a broader, valid home. Narrowing it leaves every deployment
  // path (and the prepared old release) in place, but invalidates its home.
  update(w, decl => { decl.home = w.scratch; });
  core(run(w, ['prepare']));
  const deployed = core(run(w, ['start']));
  update(w, decl => { decl.home = w.home; });
  const candidate = core(run(w, ['prepare']));
  assert.notEqual(candidate.request_id, deployed.request_id);
  // The old drop-in names the broader home, so verify is red on that check,
  // independently of whether the deployed binding is accepted.
  assert.deepEqual(core(run(w, ['verify']), 3).checks.filter(c => !c.ok).map(c => c.name), ['unit.local_check']);
  assert.equal(core(run(w, ['readback'])).readback.config.request_id, deployed.request_id);
  const preload = path.join(w.tools, 'account-home.cjs');
  fs.writeFileSync(preload, "const os = require('node:os');\nconst info = os.userInfo();\n" +
    'os.userInfo = () => ({ ...info, homedir: ' + JSON.stringify(w.home) + ' });\n');
  const call = op => kitchen(w, node, [op, '--decl', w.decl], { driver, extraEnv: { NODE_OPTIONS: '--require ' + preload } });
  return { call, candidate, deployed, w };
}
