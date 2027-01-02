// One template for several kinds of an agent: how it remembers is a question of the installer (decl.ts, `variants`).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DECL_SCHEMA, readTemplateDeclaration, resolveDeclarations, selectAgent, templateFor, validateInstanceDeclaration, validateTemplateDeclaration } from '../../dist/kitchen/decl.js';
import { askKind, interview, settlePlaces } from '../../dist/kitchen/install.js';
import { renderRecipe } from '../../dist/kitchen/recipe.js';
import { check, state } from '../../dist/plugins/bundle-memory.mjs';
import { releaseVariants } from '../../scripts/release-template.mjs';

const hash = 'a'.repeat(64), commit = 'b'.repeat(40), pin = { input: 'example', sha256: hash };
const external = data => ({ commit, command: '/opt/x/bin/python3', script: '/opt/x/x.py', sha256: hash, ...(data && { data }) });
const slot = (at, value) => ({ at, value });
const route = (id, bindings) => ({ provider: 'mock', models: [id + '-*'], secrets: [], profile: { id: 'notes', version: 4 }, bindings,
  plugin: { ...pin, capabilities: ['check', 'state', 'host_admission'], readback: ['pack', 'data_dir'], config: { pack: 'pack' } } });
const manifest = change => {
  const it = { schema: DECL_SCHEMA,
    pins: { node: { version: '24.14.0', sha256: hash }, bun: { ...pin, version: '1.5.0' }, cook: { ...pin, commit }, host: { ...pin, commit },
      packages: { 'agent-framework': { ...pin, commit, name: '@animalabs/agent-framework', version: '0.1.0' } } },
    agent: { model: 'one-1', recipe: { input: 'recipe.json', sha256: hash },
      model_bindings: { one: route('one', [slot('/memory/lifetime', 'parameters.size')]), two: route('two', [slot('/memory/lifetime', 'parameters.size'), slot('/agent/effort', 'parameters.size')]) },
      bindings: [slot('/memory/path', 'state.pack'), slot('/memoryless', 'parameters.size'), slot('/agent/size', 'parameters.size')] },
    parameters: { memory: { kind: 'word', default: 'notes' }, size: { kind: 'integer', default: '7' }, title: { kind: 'title', default: 'Agent' } },
    state: { pack: { kind: 'git', seed: { input: 'seed.bundle', sha256: hash, commit } } },
    externals: { memory: external('pack'), shell: external() },
    install: { remote: 'pack', chat: true, prompts: { name: { label: 'Name', required: true },
      'settings.memory': { label: 'How should it remember?', default: 'notes', choices: ['notes', 'both', 'summaries'], labels: ['By notes', 'By both', 'By summaries'], warning: 'Both cost a lot.' },
      'settings.size': { label: 'Size: of notes', help: 'What it means', default: '7' }, 'git.name': { label: 'Author', required: true } } },
    variants: { setting: 'memory', of: {
      both: { recipe: { input: 'both.json', sha256: 'c'.repeat(64) }, profile: 'both', seeds: { pack: { input: 'both.bundle', sha256: 'd'.repeat(64), commit } } },
      summaries: { recipe: { input: 'summaries.json', sha256: 'e'.repeat(64) }, profile: 'summaries', plugin: { config: { pack: false }, readback: ['data_dir'] },
        without: { bindings: ['/memory'], state: ['pack'], externals: ['memory'], prompts: ['git.name'] },
        bindings: [{ at: '/agent/prompt', value: 'parameters.title', text: 'You are {}.' }], prompts: { 'settings.size': { label: 'Size: of all' } } } } } };
  change?.(it, it.variants.of);
  return it;
};
const home = '/fixture/account';
const instance = settings => validateInstanceDeclaration({ schema: DECL_SCHEMA, name: 'example', user: 'example', home, git: { name: 'Example', email: 'example@example.invalid' },
  extends: { source: 'example.invalid/example', commit, sha256: hash }, inputs: { dir: home + '/inputs' }, ...(settings && { settings }),
  paths: { base: home + '/base', root: home + '/base/example', unit_dir: home + '/unit', secrets_file: home + '/secret/values', resources: { pack: home + '/memory' } } });

test('a setting names the kind of the agent, and an agent without an answer is what the template was before', () => {
  const template = validateTemplateDeclaration(manifest()), plain = validateTemplateDeclaration(manifest(it => { delete it.variants; }));
  assert.deepEqual(resolveDeclarations(instance(), template), resolveDeclarations(instance(), plain));
  assert.equal(templateFor(undefined, template), template);
  assert.equal(templateFor({ memory: 'notes' }, template), template);
  assert.deepEqual(readTemplateDeclaration(JSON.stringify(manifest())), template);

  const both = resolveDeclarations(instance({ memory: 'both' }), template);
  assert.deepEqual([both.agent.recipe.input, both.profile, both.state.pack.seed.input, both.plugin.config], ['both.json', { id: 'both', version: 4 }, 'both.bundle', { pack: 'pack' }]);
  assert.deepEqual(both.agent.bindings, resolveDeclarations(instance(), template).agent.bindings);

  const alone = resolveDeclarations(instance({ memory: 'summaries' }), template);
  assert.deepEqual([alone.agent.recipe.input, alone.profile, alone.state, Object.keys(alone.externals), alone.paths.resources], ['summaries.json', { id: 'summaries', version: 4 }, undefined, ['shell'], undefined]);
  assert.deepEqual([alone.plugin.config, alone.plugin.readback, alone.plugin.sha256], [{ pack: false }, ['data_dir'], hash]);
  assert.deepEqual(alone.agent.bindings.map(each => each.at), ['/memoryless', '/agent/size', '/agent/prompt'], 'a slot goes with what holds it, not with a name that only begins like it');
  assert.deepEqual(selectAgent({ model: 'two-1' }, templateFor({ memory: 'summaries' }, template)).agent.bindings.map(each => each.at), ['/memoryless', '/agent/size', '/agent/prompt', '/agent/effort']);
  const { install } = templateFor({ memory: 'summaries' }, template);
  assert.deepEqual([install.remote, install.chat, install.prompts.map(each => each.key)], [undefined, true, ['name', 'settings.memory', 'settings.size']]);
  assert.deepEqual(install.prompts[2], { key: 'settings.size', label: 'Size: of all', help: 'What it means', default: '7', required: false });

  assert.throws(() => resolveDeclarations(instance({ memory: 'other' }), template), /settings\.memory: is one of notes, both, summaries/u);
});

test('words around a value in a recipe: the name of the agent in its system prompt', () => {
  const template = validateTemplateDeclaration(manifest()), decl = resolveDeclarations(instance({ memory: 'summaries', title: "Mac's agent" }), template);
  const recipe = { agent: { prompt: null, size: null }, memoryless: null };
  renderRecipe(recipe, decl);
  assert.deepEqual([recipe.agent.prompt, recipe.agent.size], ["You are Mac's agent.", 7]);
  const text = value => () => validateTemplateDeclaration(manifest((_, of) => { of.summaries.bindings[0].text = value; }));
  for (const wrong of ['nothing', '{} and {}', 'x'.repeat(16_400) + '{}']) assert.throws(text(wrong), /must hold \{\} once/u);
  assert.throws(() => validateTemplateDeclaration(manifest((_, of) => { of.summaries.bindings[0].map = { Agent: 'x' }; })), /text stands alone/u);
});

test('the kinds of an agent are read strictly', () => {
  for (const [change, why] of [
    [it => { it.variants.setting = 'size'; }, /kind word/u],
    [it => { delete it.parameters.memory.default; }, /kind word/u],
    [it => { it.variants.of = {}; }, /must not be empty/u],
    [(_, of) => { of.notes = of.both; }, /the default is the template itself/u],
    [(_, of) => { delete of.both; }, /must offer the default and each/u],
    [(_, of) => { delete of.both.profile; }, /profile/u],
    [(_, of) => { of.both.profile = 'notes'; }, /id of this kind alone/u],
    [(_, of) => { of.both.profile = 'summaries'; }, /id of this kind alone/u],
    [(_, of) => { of.summaries.without.bindings.push('/memry'); }, /fills no slot at \/memry/u],
    [(_, of) => { of.summaries.without.bindings.push(''); }, /the empty pointer/u],
    [(_, of) => { of.summaries.bindings.push(slot('/agent/effort', 'parameters.size')); }, /fills \/agent\/effort twice/u],
    [(_, of) => { of.both.models = ['x']; }, /models/u],
    [(_, of) => { of.both.without = { state: ['other'] }; }, /has no state\.other/u],
    [(_, of) => { of.both.seeds = { other: {} }; }, /names no state resource/u],
    [(_, of) => { of.both.without = { externals: ['memory', 'memory'] }; }, /duplicate|distinct|unique|twice/iu],
    [(_, of) => { delete of.summaries.without.externals; }, /variants\.of\.summaries.*state resource/u],
    [(_, of) => { of.summaries.prompts['settings.size'].min = 5; }, /variants\.of\.summaries/u],
    [it => { it.install.prompts['settings.memory'].labels.pop(); }, /name each of the choices/u],
    [it => { it.install.prompts['settings.memory'].labels[1] = 'By notes'; }, /labels/u],
  ]) assert.throws(() => validateTemplateDeclaration(manifest(change)), why, String(change));
});

test('the installer asks for the kind by the words of the template, and an agent that is installed stays what it is', async () => {
  const template = validateTemplateDeclaration(manifest()), root = fs.mkdtempSync(path.join(os.tmpdir(), 'kinds-')), asked = [], said = [];
  try {
    const ui = { note: line => said.push(line), warning: line => asked.push(line) }, now = { paths: { root } };
    const ask = pick => ({ select: async (label, shown, fallback) => { asked.push([label, shown, fallback]); return pick ?? fallback; } });
    let runs; const to = async (doc, answers, person, starter = false) => { const result = structuredClone(doc); return [(await askKind(doc, result, template, answers, person, ui, starter, () => runs)).agent.recipe.input, result.settings?.memory]; };
    assert.deepEqual(await to(now, {}, ask()), ['recipe.json', 'notes']);
    assert.deepEqual(asked, ['Both cost a lot.', ['How should it remember?', ['By notes', 'By both', 'By summaries'], 'By notes']], 'the warning stands before the choice');
    assert.deepEqual(await to(now, {}, ask('By summaries')), ['summaries.json', 'summaries']);
    assert.deepEqual(await to({ ...now, settings: { memory: 'both' } }, {}, ask()), ['both.json', 'both']);
    const answers = { 'settings.memory': 'both', name: 'x' };
    assert.deepEqual([await to(now, answers), answers], [['both.json', 'both'], { name: 'x' }]);
    assert.deepEqual(await to(now, {}), ['recipe.json', 'notes']);
    await assert.rejects(to(now, { 'settings.memory': 'other' }), /invalid install answer for settings\.memory/u);

    fs.symlinkSync('builds/x', path.join(root, 'current'));
    const before = asked.length;
    assert.deepEqual(await to(now, {}, ask('By both')), ['recipe.json', undefined], 'an agent from before the question');
    await assert.rejects(to({ ...now, settings: { memory: 'summaries' } }, {}, ask()), /in agent\.yaml is summaries, and the agent was installed with notes/u, 'edited by hand');
    runs = 'summaries';
    assert.deepEqual(await to({ ...now, settings: { memory: 'summaries' } }, {}, ask('By both')), ['summaries.json', 'summaries']);
    assert.equal(asked.length, before);
    assert.match(said.at(-1), /^How should it remember: By summaries\. That is chosen when an agent is installed, and stays\.$/u);
    runs = undefined;
    await assert.rejects(to(now, { 'settings.memory': 'both' }), /chosen when an agent is installed.*it stays notes/u);
    assert.deepEqual(await to(now, { 'settings.memory': 'notes' }), ['recipe.json', undefined]);
    assert.deepEqual(await to(now, {}, ask('By both'), true), ['both.json', 'both'], 'a new agent, before it has a name of its own');

    // Cut off after its state was made and before its first start: the state is that of the kind chosen then.
    fs.unlinkSync(path.join(root, 'current')); fs.mkdirSync(path.join(root, 'kitchen/state'), { recursive: true });
    assert.deepEqual(await to({ ...now, settings: { memory: 'both' } }, {}, ask('By summaries')), ['summaries.json', 'summaries']);
    fs.writeFileSync(path.join(root, 'kitchen/state/data_dir.json'), JSON.stringify({ seed_sha256: null }));
    assert.deepEqual(await to({ ...now, settings: { memory: 'both' } }, {}, ask('By summaries')), ['summaries.json', 'summaries'], 'the conversation is the same for each');
    const seed = kind => templateFor({ memory: kind }, template).state.pack.seed.sha256;
    fs.writeFileSync(path.join(root, 'kitchen/state/pack.json'), JSON.stringify({ seed_sha256: seed('both') }));
    assert.deepEqual(await to({ ...now, settings: { memory: 'both' } }, {}, ask('By summaries')), ['both.json', 'both']);
    for (const other of ['summaries', 'notes']) await assert.rejects(to({ ...now, settings: { memory: other } }, {}, ask()), new RegExp('in agent\\.yaml is ' + other + ', and the agent was installed with both', 'u'));
  } finally { fs.rmSync(root, { recursive: true }); }
});

test('what the memory keeps is asked with the kind of memory, before the model, and only where that kind has it', async () => {
  const box = (label, menu) => ({ label, choices: ['off', 'on'], default: 'off', ...(menu && { menu }) });
  const template = validateTemplateDeclaration(manifest((it, of) => {
    Object.assign(it.parameters, { facts: { kind: 'toggle', default: 'off' }, rules: { kind: 'toggle', needs: 'facts', default: 'off' }, files: { kind: 'toggle', default: 'off' } });
    it.agent.bindings.push(slot('/memory/facts', 'parameters.facts'), slot('/memory/rules', 'parameters.rules'), slot('/files', 'parameters.files'));
    Object.assign(it.install.prompts, { 'settings.files': box('Files'), 'settings.facts': box('Facts', 'memory'), 'settings.rules': box('Rules', 'memory') });
    of.both.without = { bindings: ['/memory/facts', '/memory/rules'], prompts: ['settings.facts', 'settings.rules'] };
    of.summaries.without.prompts.push('settings.facts', 'settings.rules');
  }));
  const through = async (kind, { starter = true, settings, tick = ['Facts', 'Rules'] } = {}) => {
    const asked = [], ui = { note() {}, warning() {}, interview: {
      select: async (label, shown, fallback) => { asked.push(label); return label.startsWith('How should') ? kind : fallback; }, text: async (label, fallback) => fallback ?? (/mail/u.test(label) ? 'example@example.invalid' : 'Example'), confirm: async () => true,
      checklist: async (label, items) => { asked.push([label, items.map(item => [item.label, item.checked, item.needs])]); return items.map(item => item.checked || tick.includes(item.label)); } } };
    const doc = { name: 'example', home, paths: {}, extends: { source: 'example.invalid/example', commit, sha256: hash }, ...(settings && { settings }) };
    const result = await interview(doc, template, starter, { answers: null, keepAnswers: false }, { ui }, [], undefined, { stands: () => !starter, setting: () => undefined, taken: () => false });
    return { asked, settings: result.settings };
  };
  const first = await through('By notes'), memory = 'What should its memory keep besides its notes?', tools = 'Which tools may the agent use besides its memory?';
  assert.deepEqual(first.asked.slice(0, 3), ['How should it remember?', [memory, [['Facts', false, undefined], ['Rules', false, 0]]], 'How does the agent get to its model?']);
  assert.deepEqual(first.asked.filter(Array.isArray).map(each => each[0]), [memory, tools]);
  assert.deepEqual(first.asked.find(each => each[0] === tools)[1].map(each => each[0]), ['Files']);
  assert.deepEqual([first.settings.facts, first.settings.rules, first.settings.files], ['on', 'on', 'off']);
  for (const kind of ['By both', 'By summaries']) {
    const { asked, settings } = await through(kind);
    assert.deepEqual([asked.filter(Array.isArray).map(each => each[0]), settings.facts, settings.rules], [[tools], undefined, undefined], kind);
  }
  // An agent that is there: what it has is ticked, and the kind is not asked.
  const again = await through(undefined, { starter: false, settings: { facts: 'on' }, tick: [] });
  assert.deepEqual(again.asked[0], [memory, [['Facts', true, undefined], ['Rules', false, 0]]]);
  assert.deepEqual([again.settings.facts, again.settings.rules], ['on', 'off']);
});

test('the place of the memory in agent.yaml follows the kind of a new agent, and one that its person chose stays', () => {
  const template = validateTemplateDeclaration(manifest()), starter = { paths: { state: '/a/sign-in', resources: { pack: '/a/memory' } } };
  const to = (places, kind, state = '/a/sign-in') => { const doc = { paths: { root: '/a', state, ...(places && { resources: places }) } }; settlePlaces(doc, template, templateFor({ memory: kind }, template), starter); return doc.paths.resources; };
  assert.deepEqual([to({ pack: '/b' }, 'summaries'), to(undefined, 'both'), to(undefined, 'notes'), to({ pack: '/b' }, 'both'), to(undefined, 'notes', '/elsewhere')],
    [undefined, { pack: '/a/memory' }, { pack: '/a/memory' }, { pack: '/b' }, undefined]);
});

test('the checks of an agent without a pack: summaries alone, and nothing of the memory in its recipe', () => {
  const ask = change => { const request = { config: { pack: false }, phase: 'verify', git: null, paths: { state: {} }, externals: {}, unit_env: {},
    recipe: { agent: { strategy: { type: 'autobiographical' }, systemPrompt: 'x' }, mcpServers: { shell: {} } } }; change?.(request); return check(request).checks; };
  assert.deepEqual(ask().map(each => [each.name, each.ok]), [['memory.recipe', true]]);
  for (const change of [r => { r.recipe.agent.strategy.type = 'bundle-memory'; }, r => { r.recipe.mcpServers.memory = {}; }, r => { r.recipe.extensions = { 'bundle-memory': {} }; }, r => { r.externals.memory = {}; },
    r => { delete r.recipe.agent.strategy; }]) assert.equal(ask(change)[0].ok, false);
  assert.equal(ask(r => { r.config = {}; })[0].ok, false, 'an agent that has a pack');
  const looked = config => state({ config, copies: { data_dir: '/nonexistent' }, build_app: '/nonexistent' }).checks.map(each => each.name);
  assert.deepEqual([looked({ pack: false }).length, looked({}).at(-1)], [1, 'memory.pack_snapshot'], 'no pack is looked for');
});

test('a release has the recipes and seeds of every kind, with the name of the agent where no note holds it', () => {
  const sha = bytes => createHash('sha256').update(bytes).digest('hex'), files = {
    'both.json': JSON.stringify({ name: 'x', agent: { name: 'y', systemPrompt: '' }, extensions: { 'bundle-memory': { path: 'index.ts', source: { url: 'z' } } } }),
    'summaries.json': JSON.stringify({ name: 'x', agent: { name: 'y', systemPrompt: 'Be kind.' } }), 'both.bundle': 'bytes' };
  const pinned = input => ({ input, sha256: sha(files[input]) }), written = {};
  const kept = { variants: { setting: 'memory', of: { both: { recipe: pinned('both.json'), profile: 'both', seeds: { pack: { ...pinned('both.bundle'), commit } } }, summaries: { recipe: pinned('summaries.json'), profile: 'summaries' } } } };
  const setup = { bindings: [slot('/name', 'parameters.title'), slot('/agent/name', 'parameters.title')], name_in_prompt: { variant: 'summaries', parameter: 'title', text: 'You are {}.' } };
  const { of } = releaseVariants(kept, setup, input => Buffer.from(files[input]), (input, bytes) => { written[input] = bytes; });
  assert.deepEqual(Object.keys(written).sort(), ['both.bundle', 'both.json', 'summaries.json']);
  assert.deepEqual(JSON.parse(written['both.json']), { name: null, agent: { name: null, systemPrompt: '' }, extensions: { 'bundle-memory': { path: 'extensions/bundle-memory/index.ts' } } });
  assert.deepEqual([JSON.parse(written['summaries.json']).agent.systemPrompt, of.summaries.bindings], [null, [{ at: '/agent/systemPrompt', value: 'parameters.title', text: 'You are {}.\n\nBe kind.' }]]);
  for (const each of Object.values(of)) assert.equal(each.recipe.sha256, sha(written[each.recipe.input]));
  files['both.bundle'] = 'changed';
  assert.throws(() => releaseVariants(kept, setup, input => Buffer.from(files[input]), () => {}), /both\.bundle of the template repository/u);
});
