// Runtime-only agent secrets reach Cook's lock through cook-only `requirements` of the effective recipe (the copy Cook
// receives), never through the operator's pinned recipe. The stand-in Cook lists credentials as the pinned Cook 33ca463
// does (src/lockfile.ts:163-174 `credentialNames`): recipe `${NAME}` references, the Anthropic pair for any provider but
// openai-codex, and `requirements[].exposeAs` (test/kitchen/stand-in-cook.mjs). Dummy values only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { cookRequirements } from '../../dist/kitchen/ops.js';
import { STDIO, clean, connectorFixtures, expect } from '../kitchen/connector-fixture.mjs';
import { privateScratch, putObject, repinRecipe, sha256, sha256File } from '../kitchen/world.mjs';

const root = privateScratch('cook-requirements');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const { launch, fixture, prepareAndStart } = connectorFixtures(root);

const GATE = { CODEX_GATE_TOKEN: 'fixture-only gate dummy kettle 7101', CODEX_BASE_URL: 'https://gate.example.invalid/codex' };
const cookOnly = names => Object.fromEntries(names.map(name => [name, { exposeAs: name, required: false }]));
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const pinned = w => ({ file: w.objects['recipe.json'], sha256: sha256File(w.objects['recipe.json']), bytes: fs.readFileSync(w.objects['recipe.json']) });

test('cook requirements: the Gate pair reaches the lock as names only; the pinned recipe is untouched', () => {
  const w = fixture('gate', { agent: { provider: 'openai-codex', secrets: GATE }, inventory: Object.keys(GATE) });
  const before = pinned(w);
  const result = prepareAndStart(w);
  const started = expect(result);
  // The operator's pinned object keeps its bytes and has no requirements.
  assert.deepEqual(fs.readFileSync(before.file), before.bytes);
  assert.equal(readJson(before.file).requirements, undefined);
  // The effective recipe Cook received names exactly the Gate pair: the connector names are already `${...}` references.
  const effective = readJson(path.join(started.build_dir, 'cook-recipe.json'));
  assert.deepEqual(effective.requirements, cookOnly(['CODEX_BASE_URL', 'CODEX_GATE_TOKEN']));
  const lock = readJson(path.join(started.build_dir, 'connectome.lock'));
  assert.equal(lock.recipe.sha256, sha256(fs.readFileSync(path.join(started.build_dir, 'cook-recipe.json'))));
  for (const name of [...Object.keys(GATE), 'MCPL_SERVER_TOKEN', ...STDIO.map(server => w.names[server].env)]) assert.ok(lock.credentials.includes(name), name);
  assert.deepEqual(lock.requirements, ['CODEX_BASE_URL', 'CODEX_GATE_TOKEN'].map(name => ({ name, envName: name, origin: 'unresolved' })));
  // The recorded effective recipe is accepted on every later check against the release policy.
  expect(launch(w, ['verify', '--local']));
  const text = result.stdout + result.stderr + fs.readFileSync(path.join(started.build_dir, 'connectome.lock'), 'utf8')
    + fs.readFileSync(path.join(started.build_dir, 'cook-recipe.json'), 'utf8');
  clean(text, 'gate', Object.values(GATE));
});

test('cook requirements: openai-responses adds only its key; an Anthropic route adds nothing and keeps its recipe bytes', () => {
  const openai = fixture('openai', { agent: { provider: 'openai-responses', key: 'fixture-only openai provider dummy 7103' } });
  const o = expect(prepareAndStart(openai));
  assert.deepEqual(readJson(path.join(o.build_dir, 'cook-recipe.json')).requirements, cookOnly(['OPENAI_API_KEY']));
  assert.ok(readJson(path.join(o.build_dir, 'connectome.lock')).credentials.includes('OPENAI_API_KEY'));

  // Cook finds the Anthropic names itself: no block, so an existing deployment's effective recipe and release keep their digest.
  const anthropic = fixture('anthropic', { agent: { provider: 'anthropic', key: 'fixture-only anthropic provider dummy 7104' } });
  const a = expect(prepareAndStart(anthropic));
  const bytes = fs.readFileSync(path.join(a.build_dir, 'cook-recipe.json'));
  assert.equal(JSON.parse(bytes).requirements, undefined);
  assert.ok(readJson(path.join(a.build_dir, 'connectome.lock')).credentials.includes('ANTHROPIC_API_KEY'));
});

test('cook requirements: an empty operator block is filled; a declared one is still refused', () => {
  const empty = fixture('empty-block', { agent: { provider: 'openai-codex', secrets: GATE }, inventory: Object.keys(GATE), extra: { requirements: {} } });
  const e = expect(prepareAndStart(empty));
  assert.deepEqual(readJson(path.join(e.build_dir, 'cook-recipe.json')).requirements, cookOnly(['CODEX_BASE_URL', 'CODEX_GATE_TOKEN']));
  assert.deepEqual(readJson(empty.objects['recipe.json']).requirements, {});

  const declared = fixture('declared-block', { agent: { provider: 'openai-codex', secrets: GATE }, inventory: Object.keys(GATE) });
  for (const block of [cookOnly(['CODEX_GATE_TOKEN']), { CODEX_GATE_TOKEN: { exposeAs: 'CODEX_GATE_TOKEN', required: true } }, cookOnly(['CODEX_BASE_URL', 'CODEX_GATE_TOKEN'])]) {
    const recipe = readJson(declared.objects['recipe.json']);
    repinRecipe(declared, JSON.stringify({ ...recipe, requirements: block }));
    const refused = launch(declared, ['plan']);
    assert.equal(refused.status, 1);
    assert.equal(refused.receipt.core.error_code, 'E_RECIPE');
    assert.match(refused.receipt.core.msg, /^the recipe must not declare secret requirements/u);
  }
});

test('cook requirements: only names Cook would not find itself', () => {
  const decl = (provider, secrets, connector_secrets) => ({ agent: { provider, secrets }, connector_secrets });
  const files = { zulip: { files: [{ secret: 'ZULIPRC_CONTENT', env: 'ZULIP_RC_PATH' }] }, mcpl: { token: 'MCPL_SERVER_TOKEN' } };
  const recipe = (provider, extra = {}) => ({ agent: { provider }, mcpServers: { zulip: { env: { ZULIP_RC_PATH: '${ZULIP_RC_PATH}' } }, mcpl: { token: '${MCPL_SERVER_TOKEN:-x}' } }, ...extra });
  // References (both forms, Cook's pattern) and the Anthropic pair for a non-codex provider are found by Cook; a file's
  // secret name is never delivered, only its env name.
  assert.deepEqual(cookRequirements(decl('openai-codex', ['CODEX_GATE_TOKEN', 'CODEX_BASE_URL'], files), recipe('openai-codex')),
    cookOnly(['CODEX_BASE_URL', 'CODEX_GATE_TOKEN']));
  assert.deepEqual(cookRequirements(decl('anthropic', ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL'], files), recipe('anthropic')), cookOnly(['ANTHROPIC_BASE_URL']));
  assert.deepEqual(cookRequirements(decl('openai-codex', ['ANTHROPIC_API_KEY'], undefined), recipe('openai-codex')), cookOnly(['ANTHROPIC_API_KEY']));
  // A reference only inside the requirements block does not count: the block is never its own evidence.
  assert.deepEqual(cookRequirements(decl('openai-codex', ['CODEX_GATE_TOKEN', 'CODEX_BASE_URL'], undefined),
    recipe('openai-codex', { requirements: { X: { prompt: '${CODEX_GATE_TOKEN}' } } })), cookOnly(['CODEX_BASE_URL', 'CODEX_GATE_TOKEN']));
});

// Cook 33ca463 walks the parent and then each `modules.fleet.children[].recipe` (src/walker.ts:49-87) and merges
// `requirements` over all of them by key, the first `exposeAs` winning (src/requirements.ts:76-103, parent first). Kitchen
// reads no child recipe, so it adds nothing to a parent that names children: a child's requirement keeps its meaning.
// Review 6's witness: the child's CODEX_GATE_TOKEN key exposes CHILD_PATH.
const childTree = (label, requirements) => {
  const w = fixture(label, { agent: { provider: 'openai-codex', secrets: GATE }, inventory: Object.keys(GATE) });
  const child = path.join(root, label, 'child-recipe.json');
  const childBytes = JSON.stringify({ name: 'child', agent: { provider: 'openai-codex', model: 'gpt-5.1-codex' }, requirements }) + '\n';
  fs.writeFileSync(child, childBytes, { mode: 0o600 });
  const recipe = readJson(w.objects['recipe.json']);
  repinRecipe(w, JSON.stringify({ ...recipe, modules: { ...recipe.modules, fleet: { children: [{ name: 'child', recipe: child }] } } }));
  return { w, child, childBytes };
};
// A stand-in Cook that records a wrong recipe digest in its lock (any other lock defect would do): R7's control.
const wrongDigestCook = w => {
  const old = w.objects.bun, source = fs.readFileSync(old, 'utf8');
  const changed = source.replace('recipe: { path: recipePath, sha256: sha256(recipeBytes) }', "recipe: { path: recipePath, sha256: '0'.repeat(64) }");
  assert.notEqual(changed, source);
  const bun = putObject(w.inputs, 'bun', Buffer.from(changed));
  fs.writeFileSync(w.decl, fs.readFileSync(w.decl, 'utf8').replace(sha256File(old), sha256File(bun)));
};
const builtLock = w => readJson(path.join(fs.readdirSync(path.join(w.root, 'builds')).map(id => path.join(w.root, 'builds', id))
  .find(dir => fs.existsSync(path.join(dir, 'connectome.lock'))), 'connectome.lock'));
const GENERIC_PREPARE = 'the engine refused or failed in prepare';
const CHILD_GATE_KEY = { CODEX_GATE_TOKEN: { exposeAs: 'CHILD_PATH', required: false } };

test('cook requirements: a walked child keeps its requirement; a name no walked recipe declares is refused at prepare', () => {
  const { w, child, childBytes } = childTree('child-collision', CHILD_GATE_KEY);
  const before = pinned(w);
  expect(launch(w, ['plan']));
  const refused = launch(w, ['prepare']);
  const core = expect(refused, 1, 'E_RECIPE');
  assert.equal(core.msg, 'the recipe names fleet child recipes (modules.fleet.children), which Cook walks and connectome-kitchen does not: connectome-kitchen declares no runtime-only agent secret to Cook for such a recipe tree, and the lock Cook made omits one; connector_secrets with runtime-only agent secrets is unsupported with child recipes unless a walked recipe declares each name');
  assert.equal(core.engine_error_code, 'E_LOCK_INVALID');
  // Nothing was added, and the child's key still exposes its own name in what Cook resolved.
  const build = fs.readdirSync(path.join(w.root, 'builds')).map(id => path.join(w.root, 'builds', id))
    .find(dir => fs.existsSync(path.join(dir, 'cook-recipe.json')));
  assert.notEqual(build, undefined, 'the refused build is kept for inspection');
  assert.equal(readJson(path.join(build, 'cook-recipe.json')).requirements, undefined);
  const lock = readJson(path.join(build, 'connectome.lock'));
  assert.deepEqual(lock.requirements, [{ name: 'CODEX_GATE_TOKEN', envName: 'CHILD_PATH', origin: 'unresolved' }]);
  assert.ok(lock.credentials.includes('CHILD_PATH') && !lock.credentials.includes('CODEX_GATE_TOKEN') && !lock.credentials.includes('CODEX_BASE_URL'));
  assert.equal(fs.readFileSync(child, 'utf8'), childBytes);
  assert.deepEqual(fs.readFileSync(before.file), before.bytes);
  clean(refused.stdout + refused.stderr, 'child-collision', Object.values(GATE));
});

test('cook requirements: with every name declared by a walked child, nothing is added and the child names stay in the lock', () => {
  const { w, child, childBytes } = childTree('child-declares', { ...CHILD_GATE_KEY,
    childGate: { exposeAs: 'CODEX_GATE_TOKEN', required: false }, childBase: { exposeAs: 'CODEX_BASE_URL', required: false } });
  const started = expect(prepareAndStart(w));
  assert.equal(readJson(path.join(started.build_dir, 'cook-recipe.json')).requirements, undefined);
  const lock = readJson(path.join(started.build_dir, 'connectome.lock'));
  for (const name of ['CHILD_PATH', ...Object.keys(GATE), 'MCPL_SERVER_TOKEN', ...STDIO.map(server => w.names[server].env)]) assert.ok(lock.credentials.includes(name), name);
  assert.deepEqual(lock.requirements, [['CODEX_GATE_TOKEN', 'CHILD_PATH'], ['childGate', 'CODEX_GATE_TOKEN'], ['childBase', 'CODEX_BASE_URL']]
    .map(([name, envName]) => ({ name, envName, origin: 'unresolved' })));
  assert.equal(fs.readFileSync(child, 'utf8'), childBytes);
  expect(launch(w, ['verify', '--local']));
});

test('cook requirements: nothing is added to a recipe naming child recipes, whether or not its fleet is enabled', () => {
  const decl = { agent: { provider: 'openai-codex', secrets: ['CODEX_GATE_TOKEN', 'CODEX_BASE_URL'] } };
  const codex = modules => ({ agent: { provider: 'openai-codex' }, ...(modules && { modules }) });
  for (const fleet of [{ children: [{ name: 'c', recipe: 'child.json' }] }, { enabled: false, children: [{ name: 'c', recipe: 'child.json' }] }, { children: null }, { children: {} }])
    assert.deepEqual(cookRequirements(decl, codex({ fleet })), {}, JSON.stringify(fleet));
  // Cook walks only the parent: no fleet, no children, an empty list, or fleet as a boolean.
  for (const modules of [undefined, {}, { fleet: true }, { fleet: {} }, { fleet: { children: [] } }])
    assert.deepEqual(cookRequirements(decl, codex(modules)), cookOnly(['CODEX_BASE_URL', 'CODEX_GATE_TOKEN']), JSON.stringify(modules));
});

test('cook requirements: a lock refused for another defect is not reported as an omitted name', () => {
  // Every name is in the lock (a walked child declares the Gate pair), but the lock records a wrong recipe digest.
  const { w } = childTree('child-wrong-digest', { ...CHILD_GATE_KEY,
    childGate: { exposeAs: 'CODEX_GATE_TOKEN', required: false }, childBase: { exposeAs: 'CODEX_BASE_URL', required: false } });
  wrongDigestCook(w);
  expect(launch(w, ['plan']));
  const refused = launch(w, ['prepare']);
  const core = expect(refused, 1, 'E_ENGINE');
  assert.equal(core.msg, GENERIC_PREPARE);
  assert.equal(core.engine_error_code, 'E_LOCK_INVALID');
  const lock = builtLock(w);
  assert.equal(lock.recipe.sha256, '0'.repeat(64));
  for (const name of ['CHILD_PATH', ...Object.keys(GATE), 'MCPL_SERVER_TOKEN', ...STDIO.map(server => w.names[server].env)]) assert.ok(lock.credentials.includes(name), name);
  clean(refused.stdout + refused.stderr, 'child-wrong-digest', Object.values(GATE));

  // With a name genuinely omitted as well, the omission is established from the lock and said.
  const omitted = childTree('child-wrong-digest-omits', CHILD_GATE_KEY).w;
  wrongDigestCook(omitted);
  const both = expect(launch(omitted, ['prepare']), 1, 'E_RECIPE');
  assert.match(both.msg, /the lock Cook made omits one/u);
  assert.equal(both.engine_error_code, 'E_LOCK_INVALID');

  // A flat recipe's lock refusal is the engine's, as before.
  const flat = fixture('flat-wrong-digest', { agent: { provider: 'openai-codex', secrets: GATE }, inventory: Object.keys(GATE) });
  wrongDigestCook(flat);
  const f = expect(launch(flat, ['prepare']), 1, 'E_ENGINE');
  assert.equal(f.msg, GENERIC_PREPARE);
  assert.equal(f.engine_error_code, 'E_LOCK_INVALID');
});
