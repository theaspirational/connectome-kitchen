// Kitchen slice 1: the declaration reader (strict YAML subset and JSON) and its closed schema.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDeclaration, DeclSyntaxError } from '../../dist/kitchen/yaml.js';
import { defaultBun } from '../../dist/kitchen/atomic.js';
import { readOpsDeclaration, DeclError } from '../../dist/kitchen/decl.js';

const validateDeclaration = data => readOpsDeclaration(JSON.stringify(data));
const H = '/var/lib/agents/example';
const hex = (c, n) => (c === '0' || c === 'A' ? c.repeat(n) : ('f' + c).repeat(n / 2));
const DECL = {
  schema: 'connectome.kitchen-agent/v1', name: 'example', user: 'agent', home: H, git: { name: 'Example Agent', email: '12345678+example-agent@users.noreply.github.com' },
  paths: { base: H + '/.local/share/connectome', root: H + '/.local/share/connectome/example', unit_dir: H + '/.config/systemd/user', secrets_file: H + '/.config/connectome-secrets/example.json' },
  inputs: { dir: H + '/inputs' },
  pins: {
    node: { version: '24.14.0', sha256: hex('1', 64) }, bun: { version: '1.4.4', input: 'bun', sha256: hex('2', 64) },
    cook: { commit: hex('3', 40), input: 'cook.bundle', sha256: hex('4', 64) }, host: { commit: hex('5', 40), input: 'host.bundle', sha256: hex('6', 64) },
    packages: { 'agent-framework': { name: '@animalabs/agent-framework', version: '0.34.0', commit: hex('8', 40), input: 'af.tgz', sha256: hex('9', 64) },
      chronicle: { name: '@scope/chronicle', version: '0.5.1', input: 'chronicle.tgz', sha256: hex('a', 64) } },
  },
  externals: { memory: { data: 'pack', commit: hex('7', 40), command: '/opt/okfy/venv/bin/python3', script: '/opt/okfy/okfy_stdio.py', sha256: hex('f', 64) } },
  plugin: { input: 'plugin.mjs', sha256: hex('e', 64), capabilities: ['check', 'state'], readback: ['pack', 'data_dir'] },
  agent: { provider: 'mock', model: 'mock-model', recipe: { input: 'recipe.json', sha256: hex('b', 64) }, secrets: [] },
  state: { pack: { kind: 'git', seed: { input: 'seed.bundle', sha256: hex('c', 64), commit: hex('d', 40) } } },
};
const clone = value => JSON.parse(JSON.stringify(value));
const refused = (change, word) => {
  const decl = clone(DECL);
  change(decl);
  assert.throws(() => validateDeclaration(decl), error => error instanceof DeclError && error.message.includes(word), word);
};

const YAML = `# an example
schema: connectome.kitchen-agent/v1
name: example
user: agent
home: ${H}
git: {name: Example Agent, email: 12345678+example-agent@users.noreply.github.com}
paths:
  base: ${H}/.local/share/connectome
  root: ${H}/.local/share/connectome/example
  unit_dir: ${H}/.config/systemd/user
  secrets_file: ${H}/.config/connectome-secrets/example.json
inputs: {dir: ${H}/inputs}
pins:
  node: {version: 24.14.0, sha256: ${hex('1', 64)}}
  bun: {version: 1.4.4, input: bun, sha256: ${hex('2', 64)}}
  cook: {commit: ${hex('3', 40)}, input: cook.bundle, sha256: ${hex('4', 64)}}
  host: {commit: ${hex('5', 40)}, input: host.bundle, sha256: ${hex('6', 64)}}
  packages:
    agent-framework:
      name: "@animalabs/agent-framework"
      version: 0.34.0
      commit: ${hex('8', 40)}
      input: af.tgz
      sha256: ${hex('9', 64)}
    chronicle: {name: "@scope/chronicle", version: 0.5.1, input: chronicle.tgz, sha256: ${hex('a', 64)}}
externals:
  memory: {data: pack, commit: ${hex('7', 40)}, command: /opt/okfy/venv/bin/python3, script: /opt/okfy/okfy_stdio.py, sha256: ${hex('f', 64)}}
plugin: {input: plugin.mjs, sha256: ${hex('e', 64)}, capabilities: [check, state], readback: [pack, data_dir]}
agent:
  provider: mock
  model: mock-model
  recipe: {input: recipe.json, sha256: ${hex('b', 64)}}
  secrets: []
state:
  pack:
    kind: git
    seed:
      input: seed.bundle
      sha256: ${hex('c', 64)}
      commit: ${hex('d', 40)}
`;

test('the YAML subset and JSON read the same declaration, and it validates with the documented defaults', () => {
  const fromYaml = parseDeclaration(YAML), fromJson = parseDeclaration(JSON.stringify(DECL, null, 2));
  assert.deepEqual(fromYaml, fromJson);
  const decl = validateDeclaration(fromYaml);
  assert.equal(decl.agent.provider, 'mock');
  assert.equal(decl.build.network, 'public');
  assert.deepEqual(decl.tools, { systemctl: '/usr/bin/systemctl', loginctl: '/usr/bin/loginctl', git: '/usr/bin/git', sudo: '/usr/bin/sudo', bun: defaultBun(), env: '/usr/bin/env' });
  // The identity is declared, never defaulted.
  assert.deepEqual(decl.git, { name: 'Example Agent', email: '12345678+example-agent@users.noreply.github.com' });
  assert.equal(decl.pins.packages.chronicle.commit, undefined);
});

test('the YAML subset refuses what YAML readers disagree on, with the line', () => {
  for (const [text, word] of [
    ['a: yes', 'YAML 1.1'], ['a: On', 'YAML 1.1'], ['a: 1.5', 'number'], ['a: 1e3', 'number'], ['a: 0x1f', 'number'], ['a: 0b1010', 'number'], ['a: 0o17', 'number'], ['a: 0777', 'number'], ['a: .inf', 'number'],
    ['a: &x b', 'anchors'], ['a: *x', 'anchors'], ['a: !!str b', 'anchors'], ['a: |\n  b', 'block scalars'], ['a: >\n  b', 'block scalars'],
    ['<<: {a: b}', 'merge'], ['? a\n: b', 'complex'], ['---\na: b', 'document markers'], ['a: b\n...', 'document markers'], ['%YAML 1.2\na: b', 'directives'],
    ['a: b\na: c', 'duplicate'], ['a: {b: 1, b: 2}', 'duplicate'], ['a:\n\tb: c', 'tabs'], ['a: b: c', 'quote'], ['a:', 'without a value'],
    ['a: 123456789012345678901234567890', 'safe range'], ['a: "unterminated', 'unterminated'], ['a: "\\x41"', 'JSON escapes'],
    ['a:\n  b: 1\n c: 2', 'indentation'], ['a: 12:30', 'YAML 1.1'], ['a: 2024-01-01', 'YAML 1.1'], ['a: ,x', 'cannot start'],
    ['__proto__: 2', 'not be __proto__'], ['a: {__proto__: {b: 1}}', 'not be __proto__'], ['a:\n  constructor: 1', 'not be __proto__'], ['a: [1, 2', 'flow'], ['\ufeffa: b', 'byte order mark'], ['', 'empty'],
  ]) {
    assert.throws(() => parseDeclaration(text), error => error instanceof DeclSyntaxError && error.message.includes(word), JSON.stringify(text) + ' -> ' + word);
  }
  assert.throws(() => parseDeclaration('{"a": 1, "a": 2}'), /duplicate/u);
  assert.throws(() => parseDeclaration('{"a": 1.5}'), /integers/u);
  assert.throws(() => parseDeclaration('{"__proto__": {"b": 1}}'), /not accepted/u);
  // A sha256 or commit that only starts like a numeral is text in every reader (about 1 in 256 random digests starts
  // with 0b, and one did fail a fixture declaration): it is read plain, and so are words like 0xyz.
  for (const word of ['0b3f' + 'a'.repeat(60), '0o9' + 'c'.repeat(61), '0x' + 'g'.repeat(62), '0b12', '0xyz'])
    assert.deepEqual(parseDeclaration('a: ' + word + '\nb: {c: ' + word + '}'), { a: word, b: { c: word } }, word);
  // A quote inside a plain scalar opens nothing: the comment after it is a comment.
  assert.deepEqual(parseDeclaration("a: x-'b # c'"), { a: "x-'b" });
  assert.deepEqual(parseDeclaration("a: 'it''s # not a comment'  # a comment\nb: ~\nc: [x, 'y', \"z\", {k: v}]\nd:\n- 1\n- e: f\n  g: true\n"),
    { a: "it's # not a comment", b: null, c: ['x', 'y', 'z', { k: 'v' }], d: [1, { e: 'f', g: true }] });
});

test('the schema is closed and every pin is exact', () => {
  validateDeclaration(clone(DECL));
  refused(d => { d.extra = 1; }, 'key is not allowed');
  refused(d => { d.pins.cook.extra = 1; }, 'pins.cook.extra');
  refused(d => { delete d.externals.memory.sha256; }, 'externals.memory.sha256: missing key');
  refused(d => { delete d.state.pack.seed; }, 'state.pack.seed: missing key');
  refused(d => { d.schema = 'connectome.kitchen-agent/v2'; }, 'schema');
  refused(d => { d.pins.cook.commit = 'main'; }, 'full 40-hex commit');
  refused(d => { d.pins.host.commit = hex('0', 40); }, 'all-zero');
  refused(d => { d.pins.cook.sha256 = hex('A', 64); }, 'lowercase');
  refused(d => { d.pins.packages['agent-framework'].version = '^0.34.0'; }, 'exact x.y.z');
  refused(d => { d.pins.packages['agent-framework'].commit = null; }, 'commit');
  refused(d => { delete d.pins.packages['agent-framework']; }, 'agent-framework');
  refused(d => { d.pins.node.version = '24.15.0'; }, '24.14.0');
  refused(d => { d.pins.bun.input = '../bun'; }, 'canonical relative path');
  assert.doesNotThrow(() => validateDeclaration({...DECL, pins: {...DECL.pins, bun: {...DECL.pins.bun, input: 'sub/bun'}}}));
  refused(d => { d.state.pack.seed.sha256 = 'sha256:' + hex('e', 64); }, '64-hex');
});

test('git.name and git.email are required: no default identity', () => {
  refused(d => { delete d.git; }, 'git: required');
  refused(d => { d.git = { name: 'Example Agent' }; }, 'git.email: missing key');
  refused(d => { d.git = { email: 'a@example.invalid' }; }, 'git.name: missing key');
  refused(d => { d.git = { name: 'Example Agent', email: 'not an address' }; }, 'email');
  refused(d => { d.state.pack.identity = { name: 'x', email: 'x@example.invalid' }; }, 'state.pack.identity');
});

test('the standalone reader rejects both legacy mode and the removed builtin form', () => {
  refused(d => { d.agent.mode = 'live'; }, 'slice-1 cutover');
  refused(d => { d.plugin.builtin = 'bundle-memory'; }, 'plugin.builtin');
  refused(d => { d.plugin.input = '../check.mjs'; }, 'plugin.input');
});

test('no credential-shaped value anywhere, and URLs are recorded only when credential-free https', () => {
  const token = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
  refused(d => { d.state.pack.seed.url = 'https://' + token + '@example.invalid/seed.git'; }, 'credential-shaped');
  refused(d => { d.name = token; }, 'credential-shaped');
  refused(d => { d.git = { name: 'x', email: 'a@b.invalid', [token]: 1 }; }, 'credential-shaped');
  refused(d => { d.state.pack.seed.url = 'http://example.invalid/seed.git'; }, 'https');
  refused(d => { d.state.pack.seed.url = 'https://user:pass@example.invalid/seed.git'; }, 'credential-shaped');
});

test('paths are canonical, inside home and separate from each other', () => {
  refused(d => { d.paths.root = H + '/.local/share/connectome/other'; }, 'paths.base + "/" + name');
  refused(d => { d.paths.state = '/var/lib/other/pack'; }, 'inside home');
  refused(d => { d.paths.state = H; }, 'inside home');
  refused(d => { d.paths.state = H + '/memory/../pack'; }, 'canonical');
  refused(d => { d.paths.state = H + '/memory/pack/'; }, 'canonical');
  refused(d => { d.paths.state = H + '/memory pack'; }, 'absolute path');
  refused(d => { d.paths.data_dir = H + '/.local/share/connectome-state/example/store'; }, 'separate');
  refused(d => { d.paths.data_dir = d.paths.root + '/state-dir'; }, 'separate');
  refused(d => { d.paths.state = d.paths.base + '/pack'; }, 'separate');
  refused(d => { d.inputs.dir = H + '/.local/share/connectome-state'; }, 'separate');
  refused(d => { d.paths.secrets_file = H + '/.config/systemd/user/x.json'; }, 'separate');
});

test('agent CLI policies and frozen tracking pins are distinct closed declaration fields', async () => {
  const { offersCodexLogin, validateTemplateDeclaration, validateInstanceDeclaration, resolveDeclarations } = await import('../../dist/kitchen/decl.js');
  const { schema, name, user, home, git, paths, inputs, ...fixed } = clone(DECL);
  const pin = { version: '0.172.0', sha256: hex('a', 64) };
  const template = { schema, ...fixed, agent: { ...fixed.agent, provider: 'openai-codex', secrets: ['GITHUB_TOKEN'] },
    agent_clis: { codex: { source: 'auto', min_version: '0.172.0', pin: { track: 'latest' } } } };
  const instance = { schema, name, user, home, git, paths, inputs, extends: {
    source: 'example.invalid/demo/template', commit: hex('e', 40), sha256: hex('f', 64),
  }, tools: { codex: '/usr/local/bin/codex' } };
  const t = validateTemplateDeclaration(template);
  assert.throws(() => resolveDeclarations(validateInstanceDeclaration(instance), t), /track: latest needs a frozen pin/u);
  const resolved = resolveDeclarations(validateInstanceDeclaration({ ...instance, cli_pins: { codex: pin } }), t);
  assert.deepEqual(resolved.agent_clis.codex.pin, pin);
  assert.equal(resolved.tools.codex, '/usr/local/bin/codex');
  const hasDeclError = (pointer, message) => error => error.code === 'E_DECL' && error.at === pointer && message.test(error.message);
  const noClaude = pointer => hasDeclError(pointer, /Claude Code isn't used.*only a credential/u);
  assert.throws(() => validateInstanceDeclaration({ ...instance, cli_pins: { claude: pin } }), noClaude('cli_pins.claude'));
  assert.throws(() => validateInstanceDeclaration({ ...instance, tools: { claude: '/usr/bin/claude' } }), noClaude('tools.claude'));
  assert.throws(() => validateDeclaration({ ...DECL, agent_clis: { claude: { source: 'system' } } }), noClaude('agent_clis.claude'));
  assert.throws(() => validateTemplateDeclaration({ ...template, tools: { claude: '/usr/bin/claude' } }), noClaude('tools.claude'));

  for (const provider of ['anthropic', 'openai-responses']) {
    assert.throws(() => validateTemplateDeclaration({ ...template, agent: { ...template.agent, provider } }),
      hasDeclError('agent_clis.codex', /only valid for a local openai-codex subscription/u));
  }
  const implicit = resolveDeclarations(validateInstanceDeclaration({ ...instance, agent: { model: 'claude-sonnet-4-6' }, cli_pins: { codex: pin } }), t);
  assert.equal(implicit.agent.binding, 'legacy');
  assert.equal(implicit.agent.provider, 'openai-codex'); // No provider inference from a model ID.
  const api = resolveDeclarations(validateInstanceDeclaration({ ...instance, agent: { auth: 'api-key' } }), t);
  assert.equal(api.agent.provider, 'openai-responses');
  assert.equal(api.agent.binding, 'legacy-api-key');
  assert.deepEqual(api.agent.secrets, ['GITHUB_TOKEN', 'OPENAI_API_KEY']);
  const withKey = validateTemplateDeclaration({ ...template, agent: { ...template.agent, secrets: ['GITHUB_TOKEN', 'OPENAI_API_KEY'] } });
  assert.deepEqual(resolveDeclarations(validateInstanceDeclaration({ ...instance, agent: { auth: 'api-key' } }), withKey).agent.secrets,
    ['GITHUB_TOKEN', 'OPENAI_API_KEY']);
  assert.equal(api.agent_clis, undefined);
  assert.equal(api.tools.codex, undefined);
  // The Host signs in itself: no policy, and a path that an earlier release wrote down for its CLI is left out.
  const { agent_clis: _policy, ...plain } = template, own = resolveDeclarations(validateInstanceDeclaration(instance), validateTemplateDeclaration(plain));
  assert.equal(offersCodexLogin(own), true);
  assert.deepEqual([own.agent_clis, own.tools.codex], [undefined, undefined]);
  assert.throws(() => validateInstanceDeclaration({ ...instance, agent_clis: template.agent_clis }), /template layer/u);
  assert.throws(() => validateTemplateDeclaration({ ...template, agent_clis: { codex: { source: 'auto', pin } } }), /required for auto/u);
  assert.throws(() => validateTemplateDeclaration({ ...template, agent_clis: { codex: { source: 'system', pin } } }), /not allowed for system/u);
  assert.throws(() => validateTemplateDeclaration({ ...template, agent_clis: { codex: { source: 'pinned', pin: { ...pin, version: '^0.172.0' } } } }), /exact/u);
  assert.throws(() => validateTemplateDeclaration({ ...template, state: { 'codex-home': { kind: 'empty' } } }), /reserved state key/u);
  assert.throws(() => validateTemplateDeclaration({ ...template, agent: { ...template.agent, secrets: ['CODEX_HOME'] } }), /reserved secret/u);
});

test('model binding tables are closed; exact IDs and literal prefixes have equal, case-sensitive priority', async () => {
  const { validateTemplateDeclaration, selectAgent } = await import('../../dist/kitchen/decl.js');
  const source = { schema: DECL.schema, pins: DECL.pins, agent: { recipe: DECL.agent.recipe, model_bindings: {
    first: { provider: 'anthropic', models: ['xyz-*'], secrets: ['ANTHROPIC_API_KEY'], plugin: {
      ...DECL.plugin, capabilities: ['check'], readback: undefined,
    } },
    second: { provider: 'openai-responses', models: ['xyz-model'], secrets: ['OPENAI_API_KEY'] },
  } } };
  const template = validateTemplateDeclaration(clone(source));
  assert.equal(selectAgent({ model: 'xyz-any' }, template).plugin.sha256, DECL.plugin.sha256);
  assert.throws(() => selectAgent({ model: 'xyz-model' }, template), /first.*second/u);
  assert.throws(() => selectAgent({ model: 'XYZ-model' }, template), /no binding matches/u);
  assert.throws(() => selectAgent({ model: 'xyz-any', binding: 'second' }, template), /does not allow/u);
  assert.throws(() => selectAgent({ model: 'xyz-any', binding: 'unknown' }, template), /unknown binding/u);
  assert.throws(() => selectAgent({ model: 'xyz-any', auth: 'api-key' }, template), /choose the openai-responses model binding/u);
  assert.equal(selectAgent({ model: 'xyz-model', binding: 'second' }, template).plugin, undefined);
  const mutate = (fields, expected) => {
    const declaration = clone(source);
    Object.assign(declaration.agent.model_bindings.second, fields);
    assert.throws(() => validateTemplateDeclaration(declaration), expected);
  };
  mutate({ models: ['xyz-*-suffix'] }, /must be a word/u);
  mutate({ models: ['*'] }, /must be a word/u);
  mutate({ params: { model: 'override' } }, /cannot override/u);
  mutate({ agent_clis: { codex: { source: 'system' } } }, /only valid for a local openai-codex/u);
  mutate({ switch_from: ['second'] }, /cannot name itself/u);
});

test('a retained OKFy interpreter pin round-trips only in the stored policy and template readers', async () => {
  const { readStoredDeclaration, readStoredTemplate, readTemplateDeclaration } = await import('../../dist/kitchen/decl.js');
  const current = validateDeclaration(clone(DECL));
  const okfy = { runtime: '/opt/example', python: '/opt/example/bin/python3.12', command: '/opt/example/bin/okfy',
    sha256: hex('7', 64), commit: hex('6', 40) };
  current.state.pack.init = { okfy };
  const { mintInScratch } = await import('../../dist/kitchen/okfy-init.js');
  assert.throws(() => mintInScratch('pack', current.state.pack.init), /retained interpreter pin cannot initialize/u);
  const { name, user, home, git, paths, inputs, tools, ...fixed } = current;
  for (const [object, stored, offered] of [[current, readStoredDeclaration, readOpsDeclaration],
    [fixed, readStoredTemplate, readTemplateDeclaration]]) {
    const bytes = JSON.stringify(object);
    assert.deepEqual(stored(bytes).state.pack.init, { okfy });
    assert.throws(() => offered(bytes), /python: key is not allowed/u);
    for (const bad of [{ python: '/usr/bin/python3' }, { command: '/opt/example-other/bin/okfy' },
      { venv: '/opt/new' }, { command: '/opt/example/../other' }, { sha256: 'unknown' }]) {
      const altered = clone(object);
      Object.assign(altered.state.pack.init.okfy, bad);
      assert.throws(() => stored(JSON.stringify(altered)), DeclError);
    }
    const mixed = clone(object);
    mixed.pins.python = { min_version: '3.12.0', tags: ['cp312'] };
    assert.throws(() => stored(JSON.stringify(mixed)), /python: key is not allowed/u);
    const pin = mixed.state.pack.init.okfy;
    delete pin.python;
    pin.venv = '/opt/new-venv';
    assert.deepEqual(stored(JSON.stringify(mixed)), offered(JSON.stringify(mixed)));
    delete mixed.pins.python;
    assert.throws(() => stored(JSON.stringify(mixed)), DeclError);
  }
  assert.deepEqual(readStoredDeclaration(JSON.stringify(current)), current);
});
