import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseDeclaration } from '../../dist/kitchen/yaml.js';
import { treeInventory } from '../../dist/kitchen/state.js';
import { bindRecipe, git, kitchen, PACK_FILES, privateScratch, splitTemplate, stageTemplate, world } from '../kitchen/world.mjs';

const scratch = privateScratch('template');
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
const node = process.execPath, driver = path.resolve('test/kitchen/driver.mjs');
const make = (label, options = {}) => world({ scratch: path.join(scratch, label), node, account: os.userInfo().username, ...options });
const run = (w, ...args) => kitchen(w, node, [...args, '--decl', w.decl], { driver });
const load = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
function core(result, status = 0) {
  assert.equal(result.status, status, result.stdout || result.stderr);
  return result.receipt.core;
}
const view = (pin, bytes_verified = true) => ({ ...pin, bytes_verified, commit_observed: 'not observed' });
const release = (w, id) => path.join(w.root, 'kitchen', 'releases', id);
const local = w => kitchen(w, node, ['verify', '--local', '--locator', path.join(w.root, 'kitchen', 'unit-locator')]);
function replaceBytes(file, bytes) {
  fs.chmodSync(file, 0o600);
  fs.writeFileSync(file, bytes);
  fs.chmodSync(file, 0o400);
}

test('2f README-shaped YAML runs plan and prepare; git identity without a Git resource is unused', () => {
  const w = make('readme', { plain: true, name: 'my-agent' });
  const d = parseDeclaration(fs.readFileSync(w.decl, 'utf8'));
  const [templateExample, instanceExample] = [...fs.readFileSync(new URL('../../README.md', import.meta.url), 'utf8')
    .matchAll(/^```yaml\n([\s\S]*?)^```$/gmu)].map(m => m[1]);
  const p = d.pins;
  let template = templateExample;
  for (const [key, pin] of Object.entries({ node: p.node, bun: p.bun, cook: p.cook, host: p.host,
    'agent-framework': p.packages['agent-framework'], recipe: d.agent.recipe })) {
    const prefix = new RegExp('^ +(' + key + ': .*)$', 'mu');
    template = template.replace(prefix, line => line.replace('<64-hex sha256>', pin.sha256)
      .replace('<40-hex commit>', pin.commit).replace('<x.y.z>', pin.version));
  }
  template = template.replace('<you>', 'example').replace('<provider>', 'mock').replace('<default-model>', 'default-model')
    .replace('[PROVIDER_API_KEY]', '[]');
  assert.doesNotMatch(template, /<[^>]+>/u);
  const staged = stageTemplate(w, Buffer.from(template), 'github.com/example/my-agent-template');
  const instanceYaml = instanceExample.replace('<you>', 'example').replace('<40-hex template commit>', staged.pin.commit)
    .replace('<64-hex template digest>', staged.pin.sha256).replace('<account>', d.user).replaceAll('<home>', w.home)
    .replace(w.home + '/kitchen-inputs', w.inputs).replace('<your-chosen-model>', 'my-choice')
    + 'tools:\n  systemctl: ' + d.tools.systemctl + '\n  loginctl: ' + d.tools.loginctl + '\n';
  assert.doesNotMatch(instanceYaml, /<[^>]+>/u);
  fs.writeFileSync(w.decl, instanceYaml);
  const before = treeInventory(w.home);
  const plan = core(run(w, 'plan'));
  assert.deepEqual(treeInventory(w.home), before);
  const prepared = core(run(w, 'prepare'));
  for (const r of [plan, prepared]) {
    assert.deepEqual(r.template, view(staged.pin));
    assert.equal(r.git, 'unused');
    assert.equal(r.request_id, plan.request_id);
  }
  assert.equal(load(path.join(prepared.build_dir, 'cook-recipe.json')).agent.model, 'my-choice');
  assert.equal(fs.existsSync(path.join(w.home, '.gitconfig')), false);
});

test('2f template and handwritten standalone render the same recipe; the template records its implicit binding', () => {
  const w = make('equivalence');
  bindRecipe(w, false);
  const standalone = fs.readFileSync(w.decl);
  const s = core(run(w, 'prepare'));
  const staged = splitTemplate(w);
  const plan = core(run(w, 'plan'));
  const t = core(run(w, 'prepare'));
  assert.equal(t.request_id, plan.request_id);
  assert.notEqual(t.policy_sha256, s.policy_sha256);
  assert.notEqual(t.request_id, s.request_id);
  const policy = id => load(path.join(release(w, id), 'policy.json'));
  const templated = policy(t.request_id);
  assert.equal(templated.declaration.agent.binding, 'legacy');
  delete templated.declaration.agent.binding;
  assert.deepEqual({ ...templated, template: null }, policy(s.request_id));
  assert.equal(policy(s.request_id).template, null);
  assert.deepEqual(policy(t.request_id).template, staged.pin);
  assert.deepEqual(policy(t.request_id).declaration.plugin, staged.template.plugin);
  assert.deepEqual(policy(t.request_id).declaration.pins, staged.template.pins);
  assert.deepEqual(fs.readFileSync(path.join(t.build_dir, 'cook-recipe.json')), fs.readFileSync(path.join(s.build_dir, 'cook-recipe.json')));
  const spec = load(path.join(t.build_dir, 'deployment.json'));
  assert.equal(spec.config.agent_binding, 'legacy');
  assert.equal(load(path.join(t.build_dir, 'connectome.lock')).agent_binding, 'legacy');
  delete spec.config.agent_binding;
  assert.deepEqual(spec, load(path.join(s.build_dir, 'deployment.json')));
  const archived = path.join(release(w, t.request_id), 'template.yaml');
  assert.deepEqual(fs.readFileSync(archived), staged.bytes);
  assert.equal(fs.statSync(archived).mode & 0o7777, 0o400);
  const inode = fs.statSync(archived).ino;
  assert.equal(core(run(w, 'prepare')).changed, false);
  assert.equal(fs.statSync(archived).ino, inode);
  replaceBytes(archived, Buffer.from('changed'));
  assert.equal(core(run(w, 'prepare'), 1).error_code, 'E_STATE_EXISTS');
  assert.equal(fs.readFileSync(archived, 'utf8'), 'changed');
  fs.writeFileSync(w.decl, standalone);
  assert.equal(core(run(w, 'plan')).request_id, s.request_id);
});

test('2f local and stopped readback use the deployed template and plugin after a caller edit and template removal', () => {
  const w = make('deployed');
  bindRecipe(w, false);
  const staged = splitTemplate(w);
  const beforePlan = treeInventory(w.home);
  assert.ok(core(run(w, 'plan')).checks.some(c => c.name === 'template.memory.pack' && c.ok));
  assert.deepEqual(treeInventory(w.home), beforePlan);
  const unrelated = path.join(w.home, 'existing');
  fs.mkdirSync(unrelated, { mode: 0o700 });
  fs.writeFileSync(path.join(unrelated, 'sentinel'), 'leave alone', { mode: 0o600 });
  const inputs = treeInventory(w.inputs), existing = treeInventory(unrelated);
  const prepared = core(run(w, 'prepare'));
  assert.deepEqual(treeInventory(w.inputs), inputs);
  assert.deepEqual(treeInventory(unrelated), existing);
  assert.equal(fs.existsSync(path.join(w.home, '.gitconfig')), false);
  assert.equal(git(['-C', w.paths.pack, 'rev-parse', 'HEAD']), w.seedCommit);
  for (const [leaf, expected] of Object.entries(PACK_FILES)) assert.equal(fs.readFileSync(path.join(w.paths.pack, leaf), 'utf8'), expected);
  for (const op of [prepared, core(run(w, 'verify')), core(run(w, 'start')), core(local(w))])
    assert.ok(op.checks.some(c => c.name === 'template.memory.dna' && c.ok));
  assert.equal(spawnSync(path.join(w.tools, 'systemctl'), ['--user', 'stop', w.unit]).status, 0);
  const inventory = () => [w.paths.pack, w.paths.store].map(root => treeInventory(root));
  const initial = inventory();
  const back = () => {
    const r = core(run(w, 'readback')).readback;
    assert.equal(r.config.status, 'ok');
    assert.equal(r.config.request_id, prepared.request_id);
    assert.equal(r.config.policy_sha256, prepared.policy_sha256);
    assert.equal(r.config.recipe_sha256, load(path.join(release(w, prepared.request_id), 'policy.json')).recipe_sha256);
    assert.deepEqual(r.config.template, view(staged.pin));
    assert.ok(r.config.lock && r.config.pins);
    assert.equal(r.state.status, 'ok');
    assert.equal(r.state.template.loggedReviewSlots, 1);
    assert.equal(r.milestone.status, 'unsupported');
    assert.deepEqual(inventory(), initial);
    assert.deepEqual(treeInventory(unrelated), existing);
    return r.config.caller;
  };
  assert.deepEqual(back(), { release_id: prepared.request_id, matches_deployed: true });
  write(w.decl, { ...staged.instance, agent: { model: 'changed' }, tools: { systemctl: '/nonexistent/systemctl' } });
  const caller = back();
  assert.equal(caller.matches_deployed, false);
  assert.notEqual(caller.release_id, prepared.request_id);
  fs.rmSync(staged.file);
  for (const r of [core(local(w)), core(run(w, 'verify', '--local'))]) {
    assert.equal(r.request_id, prepared.request_id);
    assert.deepEqual(r.template, view(staged.pin));
  }
  assert.deepEqual(back(), { release_id: null, matches_deployed: null, reason: 'E_INPUT_MISSING' });
  const archived = path.join(release(w, prepared.request_id), 'template.yaml');
  replaceBytes(archived, Buffer.from('wrong archive'));
  assert.deepEqual(core(local(w), 3).checks.map(c => [c.name, c.ok]), [['unit.release', false]]);
  assert.equal(core(run(w, 'readback'), 3).readback.config.status, 'red');
});

test('2f extends object must be present, exact, private and link-free (no source lookup)', () => {
  const w = make('input');
  const staged = splitTemplate(w);
  const { file, bytes } = staged;
  // No repository exists, and the offline source is never queried.
  const pin = { ...staged.pin, source: path.join(w.scratch, 'absent-source') };
  write(w.decl, { ...staged.instance, extends: pin });
  assert.deepEqual(core(run(w, 'plan')).template, view(pin));
  const fail = (code, inspectHome = true) => {
    const before = inspectHome && treeInventory(w.home);
    for (const op of ['plan', 'prepare', 'verify', 'start']) {
      const r = core(run(w, op), 1);
      assert.equal(r.error_code, code);
      assert.match(r.msg, /^extends:/u);
      assert.deepEqual(r.template, view(pin, false));
      assert.equal(r.changed, false);
    }
    if (inspectHome) assert.deepEqual(treeInventory(w.home), before);
    assert.equal(fs.existsSync(w.root), false);
  };
  fs.rmSync(file);
  fail('E_INPUT_MISSING');
  fs.writeFileSync(file, 'different', { mode: 0o400 });
  fail('E_INPUT_DIGEST');
  fs.chmodSync(file, 0o644);
  fs.writeFileSync(file, bytes);
  fail('E_INPUT_DIGEST');
  fs.rmSync(file);
  const alias = path.join(w.scratch, 'alias');
  fs.writeFileSync(alias, bytes, { mode: 0o400 });
  fs.symlinkSync(alias, file);
  fail('E_INPUT_DIGEST', false);
  assert.equal(fs.readlinkSync(file), alias);
});

test('2f closed layer/merged validation and strict JSON/YAML refuse before writes; instances cannot drop or name the plugin', () => {
  const w = make('refusals');
  const staged = splitTemplate(w);
  const { instance, template } = staged;
  const templateOnly = ['profile', 'build', 'pins', 'externals', 'parameters', 'state', 'plugin'];
  const instanceOnly = ['extends', 'name', 'user', 'home', 'paths', 'tools', 'inputs', 'git', 'settings', 'agreed'];
  const edits = [
    ...templateOnly.map(key => ['instance: ' + key, { ...instance, [key]: null }, template]),
    ...instanceOnly.map(key => ['template: ' + key, instance, { ...template, [key]: null }]),
    ...['provider', 'recipe', 'secrets', 'bindings'].map(key => ['instance: agent.' + key,
      { ...instance, agent: { ...instance.agent, [key]: template.agent[key] ?? null } }, template]),
    ['instance: plugin', { ...instance, plugin: template.plugin }, template],
    ['instance: an unknown key', { ...instance, paths: { ...instance.paths, unrecognizedfixture: '/unused' } }, template],
    ['template: an unknown key', instance, { ...template, pins: { ...template.pins, bun: { ...template.pins.bun, unrecognizedfixture: null } } }],
    ['template: pins.bun.version', instance, { ...template, pins: { ...template.pins, bun: { ...template.pins.bun, version: '^1.4.4' } } }],
    ['template: agent.recipe.sha256', instance, { ...template, agent: { ...template.agent, recipe: { input: 'recipe.json' } } }],
    ['resolved: settings.absent', { ...instance, settings: { absent: 'valid' } }, template],
    ['resolved: agreed.absent', { ...instance, agreed: { absent: 'a'.repeat(64) } }, template],
    ['resolved: git', { ...instance, git: undefined }, template],
  ];
  const canary = 'sk-' + 'synthetic'.repeat(3);
  edits.push(['template: agent.model', instance, { ...template, agent: { ...template.agent, model: canary } }]);
  edits.push(['instance: agent.model', { ...instance, agent: { model: canary } }, template]);
  for (const [pointer, i, t] of edits) {
    const pin = stageTemplate(w, Buffer.from(JSON.stringify(t))).pin;
    write(w.decl, { ...i, extends: pin });
    refuse(pointer);
  }
  for (const invalid of ['extra: &anchor a', 'extra: !tag a', 'extra: on', 'extra: a\nextra: b', '{"schema":"x","schema":"y"}']) {
    // Exercise a caller with an extends pin rather than just a malformed standalone fragment.
    const { source, commit, sha256 } = instance.extends;
    const text = invalid.startsWith('{') ? JSON.stringify(instance).slice(0, -1) + ',"name":"duplicate"}' :
      'schema: ' + instance.schema + '\nextends: {source: ' + source + ', commit: ' + commit + ', sha256: ' + sha256 + '}\n' + invalid;
    fs.writeFileSync(w.decl, text);
    refuse('resolved:');
    write(w.decl, { ...instance, extends: stageTemplate(w, Buffer.from(invalid)).pin });
    refuse('template:');
  }
  function refuse(pointer) {
    const before = treeInventory(w.home);
    for (const op of ['plan', 'prepare']) {
      const result = run(w, op), r = core(result, 2);
      assert.equal(r.error_code, 'E_DECL');
      assert.ok(r.msg.startsWith(pointer), r.msg);
      assert.equal(r.changed, false);
      assert.ok(!result.stdout.includes(canary) && !result.stderr.includes(canary));
      assert.ok(!result.stdout.includes('unrecognizedfixture') && !result.stderr.includes('unrecognizedfixture'));
    }
    assert.deepEqual(treeInventory(w.home), before);
    assert.equal(fs.existsSync(w.root), false);
  }
});

test('2i O2/O4: template objects accept 0400 and 0500; caller and template BOM are refused', () => {
  const w = make('mode-bom');
  bindRecipe(w, false);
  const staged = splitTemplate(w);
  fs.chmodSync(staged.file, 0o500);
  core(run(w, 'plan'));
  fs.chmodSync(staged.file, 0o400);
  core(run(w, 'plan'));
  const instance = fs.readFileSync(w.decl, 'utf8');
  fs.writeFileSync(w.decl, '\ufeff' + instance);
  assert.match(core(run(w, 'plan'), 2).msg, /byte order mark/u);
  const bom = stageTemplate(w, Buffer.concat([Buffer.from('\ufeff'), staged.bytes]));
  fs.writeFileSync(w.decl, instance.replace(staged.pin.sha256, bom.pin.sha256));
  assert.match(core(run(w, 'plan'), 2).msg, /byte order mark/u);
});
