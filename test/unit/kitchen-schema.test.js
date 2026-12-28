import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as decl from '../../dist/kitchen/decl.js';
import {parseDeclaration} from '../../dist/kitchen/yaml.js';

const {DECL_SCHEMA, DeclError, readInstanceDeclaration, readTemplateDeclaration, readStandaloneDeclaration,
  validateInstanceDeclaration, validateTemplateDeclaration, validateResolvedDeclaration, mergeDeclarations} = decl;
const home = '/var/lib/example';
const digest = 'a'.repeat(64);
const commit = 'b'.repeat(40);
const pin = (input) => ({input, sha256: digest});
const instance = () => ({
  schema: DECL_SCHEMA,
  extends: {source: 'example.invalid/team/demo.git', commit, sha256: digest},
  name: 'demo', user: 'example', home,
  paths: {base: home + '/releases', root: home + '/releases/demo', unit_dir: home + '/units',
    secrets_file: home + '/secrets/demo.json'},
  inputs: {dir: home + '/inputs'},
});
const template = () => ({
  schema: DECL_SCHEMA,
  pins: {
    node: {version: '24.14.0', sha256: digest},
    bun: {...pin('bin/bun'), version: '1.3.5'},
    cook: {...pin('cook.bundle'), commit},
    host: {...pin('host.bundle'), commit},
    packages: {'agent-framework': {...pin('agent-framework.tgz'), name: '@animalabs/agent-framework', version: '1.2.3', commit}},
  },
  agent: {provider: 'live', model: 'example/default-model', recipe: pin('recipe.json'), secrets: ['PROVIDER_API_KEY']},
});
function standalone() {
  const {extends: _extends, ...fields} = instance();
  return {...template(), ...fields};
}
function refuse(run, layer, at) {
  assert.throws(run, (e) => e instanceof DeclError && e.code === 'E_DECL' && e.layer === layer
    && e.at === at && e.message.includes(layer) && e.message.includes(at));
}
function set(data, pointer, value) {
  const keys = pointer.split('.');
  const key = keys.pop();
  const obj = keys.reduce((node, part) => node[part], data);
  if (value === undefined) delete obj[key];
  else obj[key] = value;
}

test('own keys: every field owned by the other layer is refused at its key', () => {
  const templateFields = {...template(), build: {}, profile: {}, externals: {}, parameters: {}, state: {}, plugin: {}};
  const instanceFields = {...instance(), tools: {}, git: {}, settings: {}, agreed: {}};
  for (const [key, value] of Object.entries(templateFields)) {
    if (key === 'schema' || key === 'agent') continue;
    refuse(() => validateInstanceDeclaration({...instance(), [key]: value}), 'instance', key);
  }
  for (const [key, value] of Object.entries(instanceFields)) {
    if (key === 'schema' || key === 'extends') continue;
    refuse(() => validateTemplateDeclaration({...template(), [key]: value}), 'template', key);
  }
  for (const key of ['provider', 'recipe', 'secrets', 'bindings']) {
    refuse(() => validateInstanceDeclaration({...instance(), agent: {model: 'valid', [key]: 'value-not-for-diagnostics'}}),
      'instance', 'agent.' + key);
  }
});

test('closed nested objects in each layer and the resolved declaration reject unknown own keys', () => {
  const richI = {...instance(), tools: {}, git: {name: 'Example', email: 'demo@example.invalid'}, agent: {model: 'demo'}};
  const richT = {...template(), build: {}, profile: {id: 'basic', version: 1},
    parameters: {flavor: {kind: 'word', default: 'plain'}},
    externals: {tool: {command: '/usr/bin/node', script: '/opt/example/server.js', sha256: digest, commit}},
    state: {seeded: {kind: 'git', seed: {...pin('seed.bundle'), commit}}, blank: {kind: 'empty'}},
    plugin: {...pin('check.mjs'), capabilities: ['check'], config: {arbitrary: [1, 'two']}}};
  richT.agent.bindings = [{at: '/extensions/example/flavor', value: 'parameters.flavor'}];
  const cases = [
    [richI, validateInstanceDeclaration, 'instance', ['', 'extends', 'paths', 'tools', 'inputs', 'git', 'agent']],
    [richT, validateTemplateDeclaration, 'template', ['', 'build', 'profile', 'pins', 'pins.node', 'pins.bun', 'pins.cook',
      'pins.host', 'pins.packages.agent-framework', 'agent', 'agent.recipe', 'agent.bindings.0', 'externals.tool',
      'parameters.flavor', 'state.seeded', 'state.seeded.seed', 'state.blank', 'plugin']],
    [mergeDeclarations(richI, richT), validateResolvedDeclaration, 'resolved', ['', 'paths', 'tools', 'agent', 'pins.cook']],
  ];
  for (const [fixture, validate, layer, locations] of cases) {
    for (const location of locations) {
      const data = structuredClone(fixture);
      set(data, location ? location + '.foreign' : 'foreign', 'value-not-for-diagnostics');
      const at = (location ? location + '.' : '') + 'foreign';
      refuse(() => validate(data), layer, at);
    }
  }
  const inherited = Object.assign(Object.create({schema: DECL_SCHEMA}), instance());
  delete inherited.schema;
  refuse(() => validateInstanceDeclaration(inherited), 'instance', 'schema');
  refuse(() => mergeDeclarations(instance(), {...template(), name: 'never-merged'}), 'template', 'name');
  refuse(() => validateResolvedDeclaration({...standalone(), extends: instance().extends}), 'resolved', 'extends');
});

test('schema discriminator is required and equal on each layer and on a standalone', () => {
  for (const [fixture, validate, layer] of [
    [instance, validateInstanceDeclaration, 'instance'], [template, validateTemplateDeclaration, 'template'],
    [standalone, validateResolvedDeclaration, 'resolved'],
  ]) {
    for (const value of [undefined, 'connectome.kitchen-agent/v2', null]) {
      const data = fixture();
      set(data, 'schema', value);
      refuse(() => validate(data), layer, 'schema');
    }
  }
});

test('a template cannot extend another template; an instance carries all three exact template pins', () => {
  refuse(() => validateTemplateDeclaration({...template(), extends: instance().extends}), 'template', 'extends');
  for (const key of ['source', 'commit', 'sha256']) {
    const data = instance();
    delete data.extends[key];
    refuse(() => validateInstanceDeclaration(data), 'instance', 'extends.' + key);
  }
  for (const [key, bad] of [['commit', 'main'], ['sha256', digest.toUpperCase()]]) {
    const data = instance();
    data.extends[key] = bad;
    refuse(() => validateInstanceDeclaration(data), 'instance', 'extends.' + key);
  }
  assert.deepEqual(readInstanceDeclaration(JSON.stringify(instance())).extends, instance().extends);
});

test('both layer readers are strict JSON or YAML and never quote refused syntax', () => {
  for (const [fixture, read, layer] of [
    [instance, readInstanceDeclaration, 'instance'], [template, readTemplateDeclaration, 'template'],
  ]) {
    assert.equal(read(JSON.stringify(fixture())).schema, DECL_SCHEMA);
    for (const invalid of [
      'x: &anchor 1', 'x: *anchor', 'x: !tag name', 'x: 1\nx: 2', 'x: {n: 1, n: 2}',
      'x: yes', 'x: 1e3', 'x: 01', 'x: 0x10', 'x: 12:30', 'x: 2024-01-01',
      'x: |\n  content', '---\nx: 1', 'x:\n\tname: 1', '{"x":{"n":1,"n":2}}', '{"__proto__":{}}',
    ]) {
      assert.throws(() => read(invalid), (e) => e instanceof DeclError && e.code === 'E_DECL' && e.layer === layer
        && e.at === '' && !e.message.includes(invalid), invalid);
    }
  }
});

test('credential-shaped keys and values are scanned before merge or key checks and never echoed', () => {
  const canary = 'sk-' + 'synthetic'.repeat(3);
  const withCredentials = [
    [validateTemplateDeclaration, {...template(), plugin: {...pin('hook.mjs'), capabilities: ['check'],
      config: {nested: [{key: canary}]}}}, 'template'],
    [validateInstanceDeclaration, {...instance(), settings: {[canary]: 'plain'}}, 'instance'],
    [validateResolvedDeclaration, {...standalone(), profile: {id: canary, version: 1}}, 'resolved'],
    [validateInstanceDeclaration, {...instance(), unexpected: {nested: canary}}, 'instance'],
  ];
  for (const [validate, data, layer] of withCredentials) {
    assert.throws(() => validate(data), (e) => e instanceof DeclError && e.code === 'E_DECL' && e.layer === layer
      && e.message.includes('credential-shaped') && !e.message.includes(canary));
  }
  // Checking both layers before merge catches even a template default that the instance overrides.
  const data = template();
  data.agent.model = canary;
  refuse(() => mergeDeclarations({...instance(), agent: {model: 'safe'}}, data), 'template', 'agent.model');
});

test('relative input grammar is shared by every input pin, including package, seed and plugin', () => {
  const data = {...template(), state: {repo: {kind: 'git', seed: {...pin('seed.bundle'), commit}}},
    plugin: {...pin('hook.mjs'), capabilities: ['check']}};
  const max = Array(3).fill('A'.repeat(127)).concat('B'.repeat(126), 'C').join('/'); // 512 bytes
  for (const at of ['pins.bun.input', 'pins.cook.input', 'pins.host.input', 'pins.packages.agent-framework.input',
    'agent.recipe.input', 'state.repo.seed.input', 'plugin.input']) {
    for (const bad of ['../demo', 'a/../b', './demo', '.git', 'a/.GiT/b', '/a', 'a//b', 'a/', '', 'a\\b',
      'a/a+b', 'a/file name', 'a/' + 'x'.repeat(129), 'a/'.repeat(8) + 'b', max + 'b', 'a/é']) {
      const changed = structuredClone(data);
      set(changed, at, bad);
      refuse(() => validateTemplateDeclaration(changed), 'template', at);
    }
    for (const good of [max, 'A'.repeat(128), 'a/'.repeat(7) + 'b', 'files/a..b-9.json']) {
      const changed = structuredClone(data);
      set(changed, at, good);
      validateTemplateDeclaration(changed);
    }
  }
});

test('template source and input URLs are literal host/path forms without credentials or IPs', () => {
  // Synthetic addresses, matching the convention in check-public.test.js.
  const ipv4 = [127, 0, 0, 1].join('.');
  const ipv6 = '[' + ['2001', 'db8', '', '1'].join(':') + ']';
  for (const bad of ['example.invalid:443/demo', 'user@example.invalid/demo', 'https://example.invalid/demo',
    ipv4 + '/demo', '127.1/demo', '0x7f.1/demo', ipv6 + '/demo', 'Example.invalid/demo',
    'localhost/demo', 'bad-.invalid/demo', 'a..invalid/demo', 'a'.repeat(64) + '.invalid/demo', 'example.invalid',
    'example.invalid/', 'example.invalid//demo', 'example.invalid/../demo', 'example.invalid/demo?q=1',
    'example.invalid/demo#part', 'example.invalid/de%6do', 'example.invalid/de\\mo', 'example.invalid/de mo',
    'example.invalid/' + 'x'.repeat(101), 'example.invalid/' + 'x/'.repeat(8) + 'y',
    '/opt/../demo', '/opt//demo', '/opt/demo/', '/opt/demo repo', '/']) {
    const data = instance();
    data.extends.source = bad;
    refuse(() => validateInstanceDeclaration(data), 'instance', 'extends.source');
  }
  for (const source of ['/var/lib/templates/a-local-repo', 'example.invalid/' + 'a'.repeat(100),
    'example.invalid/' + 'a/'.repeat(7) + 'b']) {
    const data = instance();
    data.extends.source = source;
    assert.equal(validateInstanceDeclaration(data).extends.source, source);
  }
  const data = template();
  for (const url of ['http://example.invalid/bin/bun', 'https://example.invalid:443/bin/bun',
    'https://user@example.invalid/bin/bun', 'https://' + ipv4 + '/bin/bun', 'https://' + ipv6 + '/bin/bun',
    'https://example.invalid/bin/bun?v=1', 'https://example.invalid/bin/bun#v1', 'https://example.invalid',
    'https://example.invalid/', 'https://example.invalid/a b', 'https://example.invalid/a\\b']) {
    data.pins.bun.url = url;
    refuse(() => validateTemplateDeclaration(data), 'template', 'pins.bun.url');
  }
  data.pins.bun.url = 'https://example.invalid/bin/bun';
  assert.equal(validateTemplateDeclaration(data).pins.bun.url, data.pins.bun.url);
  const encoded = '%73%6b%2d' + 'synthetic'.repeat(3);
  data.pins.bun.url = 'https://example.invalid/' + encoded;
  assert.throws(() => validateTemplateDeclaration(data), (e) => e instanceof DeclError && e.code === 'E_DECL'
    && e.layer === 'template' && e.at === 'pins.bun.url' && e.message.includes('credential-shaped') && !e.message.includes(encoded));
});

test('pins need exact versions, commits and lowercase digests in closed records', () => {
  for (const [at, bad] of [
    ['pins.node.version', '24.14.1'], ['pins.bun.version', '^1.2.3'], ['pins.bun.version', '1.x'],
    ['pins.bun.version', '1.2.3-rc.1'], ['pins.bun.version', '01.2.3'],
    ['pins.packages.agent-framework.version', '~1.2.3'], ['pins.packages.agent-framework.version', 'latest'],
    ['pins.packages.agent-framework.name', 'other-package'], ['pins.packages.agent-framework.commit', 'main'],
    ['pins.cook.commit', 'main'], ['pins.host.commit', '0'.repeat(40)], ['pins.host.commit', 'B'.repeat(40)],
    ['pins.bun.sha256', undefined], ['pins.node.sha256', digest.toUpperCase()], ['agent.recipe.sha256', 'a'.repeat(63)],
  ]) {
    const data = template();
    set(data, at, bad);
    refuse(() => validateTemplateDeclaration(data), 'template', at);
  }
  const data = template();
  data.pins.host_packages = pin('closure.tar');
  refuse(() => validateTemplateDeclaration(data), 'template', 'pins.host_packages');
  delete data.pins.host_packages;
  data.pins.okfy = {};
  refuse(() => validateTemplateDeclaration(data), 'template', 'pins.okfy');
});

test('identifiers, absolute paths, record shapes and parameter kinds are checked', () => {
  for (const [at, bad] of [
    ['name', '1demo'], ['name', 'a'.repeat(32)], ['name', 'Demo'], ['user', 'Example'],
    ['home', 'home/example'], ['paths.base', home + '/a/../b'], ['paths.root', home + '/releases/other'],
    ['paths.unit_dir', home + '//units'], ['paths.secrets_file', home + '/secrets/*.json'],
    ['paths.data_dir', home + '/data/'], ['paths.state', home + '/state/.'], ['inputs.dir', home + '/input space'],
    ['tools.git', 'git'], ['tools.env', null], ['git.email', 'not-an-address'],
  ]) {
    const data = {...instance(), tools: {}, git: {name: 'Example', email: 'demo@example.invalid'}};
    set(data, at, bad);
    refuse(() => validateInstanceDeclaration(data), 'instance', at);
  }
  for (const [at, bad] of [
    ['build.network', 'all'], ['profile.id', 'not a word'], ['profile.version', 0], ['profile.version', 1.5],
    ['agent.provider', 'with space'], ['agent.model', 'a'.repeat(129)], ['agent.recipe', null],
    ['parameters.flavor.kind', 'any'], ['parameters.flavor.default', 'with space'], ['parameters.memo.default', 'a\nb'],
    ['parameters.memo.default', 'x'.repeat(1025)], ['parameters.content.default', digest.toUpperCase()],
    ['agent.bindings.0.at', 'not/a/pointer'], ['agent.bindings.0.at', '/bad~escape'],
    ['agent.bindings.0.value', 'home'], ['agent.bindings.0.value', 'externals.server.data'],
    ['externals.tool.script', 'relative/script'], ['state.blank.kind', 'unknown'],
  ]) {
    const data = {...template(), build: {}, profile: {id: 'basic', version: 1},
      parameters: {flavor: {kind: 'word'}, memo: {kind: 'text'}, content: {kind: 'sha256'}},
      externals: {tool: {command: '/usr/bin/node', script: '/opt/example/server.js', sha256: digest, commit}},
      state: {blank: {kind: 'empty'}}};
    data.agent.bindings = [{at: '/x', value: 'name'}];
    set(data, at, bad);
    refuse(() => validateTemplateDeclaration(data), 'template', at);
  }
  for (const slot of [{value: 'name', folder: 'x'}, {value: 'paths.data_dir', folder: '../x'}, {value: 'paths.data_dir', folder: 'x', filename: 'x'}]) {
    const data = template();
    data.agent.bindings = [{at: '/x', ...slot}];
    refuse(() => validateTemplateDeclaration(data), 'template', slot.folder === '../x' ? 'agent.bindings.0.folder' : 'agent.bindings.0');
  }
  refuse(() => validateTemplateDeclaration({...template(), parameters: {'bad-name': {kind: 'word'}}}),
    'template', 'parameters.bad-name');
  refuse(() => validateTemplateDeclaration({...template(), externals: {'a/b': {}}}), 'template', 'externals.?');
});

test('state key reservations, frozen path grammar and the git seed shape', () => {
  for (const key of ['data_dir', 'kitchen', 'builds', 'state', 'current', 'inputs', 'tmp', 'x_y', '0x', 'x'.repeat(33)]) {
    refuse(() => validateTemplateDeclaration({...template(), state: {[key]: {kind: 'empty'}}}), 'template', 'state.' + key);
    refuse(() => validateInstanceDeclaration({...instance(), agreed: {[key]: digest}}), 'instance', 'agreed.' + key);
  }
  refuse(() => validateTemplateDeclaration({...template(), state: {repo: {kind: 'git'}}}), 'template', 'state.repo.seed');
  refuse(() => validateTemplateDeclaration({...template(), state: {repo: {kind: 'empty', seed: pin('seed')}}}),
    'template', 'state.repo.seed');
  for (const entry of ['.kitchen-origin', '.git/config', '../file', '/file', 'a//b', 'a//']) {
    refuse(() => validateTemplateDeclaration({...template(), state: {repo: {kind: 'empty', frozen: [entry]}}}),
      'template', 'state.repo.frozen.0');
  }
  for (const entries of [['file', 'file'], ['dir/', 'dir/file'], ['dir/file', 'dir/'], ['dir', 'dir/'], ['dir', 'dir/file']]) {
    refuse(() => validateTemplateDeclaration({...template(), state: {repo: {kind: 'empty', frozen: entries}}}),
      'template', 'state.repo.frozen.1');
  }
  const atLimit = Array.from({length: 64}, (_, i) => 'file-' + i);
  validateTemplateDeclaration({...template(), state: {['x'.repeat(32)]: {kind: 'empty', frozen: ['docs/', 'docs-backup', 'file']}}});
  validateTemplateDeclaration({...template(), state: {repo: {kind: 'empty', frozen: atLimit}}});
  refuse(() => validateTemplateDeclaration({...template(), state: {repo: {kind: 'empty', frozen: [...atLimit, 'extra']}}}),
    'template', 'state.repo.frozen');
});

test('logical secret name grammar and every reserved name or prefix', () => {
  const reserved = `PATH HOME USER LOGNAME SHELL PWD OLDPWD SHLVL TERM TZ TMPDIR LANG IFS ENV BASH_ENV PS4 DATA_DIR
    WORKSPACE_DIR MAINPID MANAGERPID INVOCATION_ID JOURNAL_STREAM NOTIFY_SOCKET CREDENTIALS_DIRECTORY RUNTIME_DIRECTORY
    STATE_DIRECTORY CACHE_DIRECTORY LOGS_DIRECTORY CONFIGURATION_DIRECTORY`.trim().split(/\s+/);
  const prefixes = 'LC_ XDG_ DBUS_ SYSTEMD_ LISTEN_ WATCHDOG_ NODE_ BUN_ NPM_ LD_ GIT_ SSH_ CONNECTOME_ KITCHEN_'.split(' ');
  for (const name of [...reserved, ...prefixes, ...prefixes.map(s => s + 'EXAMPLE'), 'lowercase', '9KEY', 'A-B',
    'A'.repeat(65), 'EXAMPLE\n', '', 5]) {
    const data = template();
    data.agent.secrets = [name];
    refuse(() => validateTemplateDeclaration(data), 'template', 'agent.secrets.0');
  }
  const data = template();
  data.agent.secrets = ['EXAMPLE', 'EXAMPLE'];
  refuse(() => validateTemplateDeclaration(data), 'template', 'agent.secrets.1');
  data.agent.secrets = ['_EXAMPLE', 'A'.repeat(64)];
  assert.deepEqual(validateTemplateDeclaration(data).agent.secrets, data.agent.secrets);
});

test('writable paths must be strictly in home and separated pairwise except root in base', () => {
  const slots = ['paths.base', 'paths.unit_dir', 'paths.secrets_file', 'paths.data_dir', 'paths.state', 'inputs.dir'];
  const fixture = () => ({...standalone(), paths: {...instance().paths, state: home + '/state-resources', data_dir: home + '/data'}});
  const put = (data, key, dir) => {
    set(data, key, key === 'paths.secrets_file' ? dir + '/demo.json' : dir);
    if (key === 'paths.base') data.paths.root = dir + '/demo';
  };
  for (const key of slots) for (const dir of [home, home + '-other', '/var/example']) {
    const data = fixture();
    put(data, key, dir);
    refuse(() => validateResolvedDeclaration(data), 'resolved', key);
  }
  // Test touches in either direction (including equality) among all independently configurable destinations.
  for (const [index, first] of slots.entries()) {
    for (const second of slots.slice(index + 1)) {
      for (const [a, b] of [['/one', '/one'], ['/one', '/one/nested'], ['/one/nested', '/one']]) {
        const data = fixture();
        put(data, first, home + a);
        put(data, second, home + b);
        refuse(() => validateResolvedDeclaration(data), 'resolved', second);
      }
    }
  }
  const data = {...standalone(), state: {blank: {kind: 'empty'}}};
  data.inputs.dir = home + '/.local/share/connectome-state/demo/blank/child';
  refuse(() => validateResolvedDeclaration(data), 'resolved', 'inputs.dir');
  data.inputs.dir = home + '/.local/share/connectome-state/demo-other';
  const resolved = validateResolvedDeclaration(data);
  assert.equal(resolved.paths.state, home + '/.local/share/connectome-state/demo');
  assert.equal(resolved.paths.data_dir, home + '/.local/state/connectome/demo');
  assert.equal(resolved.paths.root, home + '/releases/demo');
});

test('plugin capability combinations, readback names and milestone declarations', () => {
  const data = {...template(), state: {repo: {kind: 'empty'}}};
  validateTemplateDeclaration(data); // no plugin
  const combinations = [
    [['check'], {}, null],
    [['state'], {readback: ['repo']}, null],
    [['milestone'], {readback: ['data_dir'], milestone: 'reviewed'}, null],
    [['check', 'state'], {readback: ['repo']}, null],
    [['check', 'milestone'], {readback: ['data_dir'], milestone: 'reviewed'}, null],
    [['state', 'milestone'], {readback: ['repo', 'data_dir'], milestone: 'reviewed'}, null],
    [['check', 'state', 'milestone'], {readback: ['repo', 'data_dir'], milestone: 'reviewed'}, null],
    [[], {}, 'capabilities'],
    [['check', 'check'], {}, 'capabilities.1'],
    [['other'], {}, 'capabilities.0'],
    [['state'], {}, 'readback'],
    [['milestone'], {milestone: 'reviewed'}, 'readback'],
    [['state'], {readback: []}, 'readback'],
    [['check', 'milestone'], {readback: ['repo']}, 'milestone'],
    [['check'], {readback: ['data_dir']}, 'readback'],
    [['check'], {milestone: 'reviewed'}, 'milestone'],
    [['state'], {readback: ['undeclared']}, 'readback.0'],
    [['state'], {readback: ['data_dir', 'data_dir']}, 'readback.1'],
    [['milestone'], {milestone: 'not a word', readback: ['data_dir']}, 'milestone'],
  ];
  for (const [capabilities, fields, bad] of combinations) {
    data.plugin = {...pin('hook.mjs'), capabilities, ...fields};
    if (bad) refuse(() => validateTemplateDeclaration(data), 'template', 'plugin.' + bad);
    else assert.deepEqual(validateTemplateDeclaration(data).plugin, data.plugin);
  }
});

test('legacy merge records its implicit binding and preserves the model and settings overrides', () => {
  const i = {...instance(), settings: {flavor: 'custom'}, agent: {model: 'operator/model'}};
  const t = {...template(), parameters: {flavor: {kind: 'word', default: 'vanilla'}, memo: {kind: 'text', default: ''}},
    state: {repo: {kind: 'git', seed: {...pin('assets/seed.bundle'), commit}}}};
  const git = {name: 'Example Agent', email: 'demo@example.invalid'};
  refuse(() => mergeDeclarations(i, t), 'resolved', 'git');
  i.git = git;
  i.agreed = {repo: digest};
  const snapshots = structuredClone([i, t]);
  const result = mergeDeclarations(Object.freeze(i), Object.freeze(t));
  assert.deepEqual([i, t], snapshots);
  assert.equal(result.schema, DECL_SCHEMA);
  assert.ok(!Object.hasOwn(result, 'extends'));
  assert.deepEqual(result.agent, {...t.agent, model: i.agent.model, binding: 'legacy'});
  assert.equal(result.agent.provider, 'live');
  assert.deepEqual(result.parameters, t.parameters);
  assert.deepEqual(result.settings, i.settings);
  assert.deepEqual(result.agreed, i.agreed);
  assert.deepEqual(result.git, git);
  assert.equal(result.tools.env, '/usr/bin/env');
  assert.equal(result.build.network, 'public');
  assert.equal(mergeDeclarations({...i, agent: {}}, t).agent.model, t.agent.model);
  const missingModel = structuredClone(t);
  delete missingModel.agent.model;
  assert.equal(mergeDeclarations(i, missingModel).agent.model, i.agent.model);
  refuse(() => mergeDeclarations({...i, agent: {}}, missingModel), 'resolved', 'agent.model');
  refuse(() => mergeDeclarations({...i, settings: {flavor: 'has space'}}, t), 'resolved', 'settings.flavor');
  refuse(() => mergeDeclarations({...i, settings: {unknown: 'valid'}}, t), 'resolved', 'settings.unknown');
  refuse(() => mergeDeclarations({...i, agreed: {unknown: digest}}, t), 'resolved', 'agreed.unknown');
  assert.deepEqual(readStandaloneDeclaration(JSON.stringify(standalone())), validateResolvedDeclaration(standalone()));
});

test('slice-1 memory and mode report the first removed key and name the fresh-deployment cutover', () => {
  const cases = [
    [{schema: DECL_SCHEMA, memory: {}, agent: {mode: 'mock'}}, 'memory'],
    [{schema: DECL_SCHEMA, agent: {mode: 'mock'}, memory: {}}, 'agent.mode'],
    [{...standalone(), memory: {}}, 'memory'],
  ];
  for (const [data, at] of cases) {
    assert.throws(() => validateResolvedDeclaration(data), (e) => e instanceof DeclError && e.code === 'E_DECL'
      && e.layer === 'resolved' && e.at === at && /cutover.*retire.*deploy afresh/u.test(e.message));
  }
});

test('both README YAML examples parse, validate in their own layer, and merge with a non-empty secret list', () => {
  const markdown = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
  const examples = [...markdown.matchAll(/^```yaml\n([\s\S]*?)^```$/gm)].map((match) => match[1]);
  assert.equal(examples.length, 2);
  const replacements = {
    'you': 'example', '64-hex sha256': digest, 'x.y.z': '1.2.3', '40-hex commit': commit,
    'provider': 'live', 'default-model': 'example/template-model', '40-hex template commit': commit,
    '64-hex template digest': digest, 'account': 'example', 'home': home, 'your-chosen-model': 'example/operator-model',
  };
  const [templateYaml, instanceYaml] = examples.map((example) => example.replace(/<([^>]+)>/g, (_, key) => {
    assert.ok(Object.hasOwn(replacements, key), key);
    return replacements[key];
  }));
  assert.equal(readTemplateDeclaration(templateYaml).agent.model, 'example/template-model');
  assert.equal(readInstanceDeclaration(instanceYaml).extends.sha256, digest);
  const resolved = mergeDeclarations(parseDeclaration(instanceYaml), parseDeclaration(templateYaml));
  assert.equal(resolved.agent.model, 'example/operator-model');
  assert.equal(resolved.agent.provider, 'live');
  assert.deepEqual(resolved.agent.secrets, ['PROVIDER_API_KEY']);
  assert.equal(resolved.git.name, 'My Agent');
  assert.deepEqual(resolved, validateResolvedDeclaration(resolved));
});

test('prebuilt Host is a separate, closed pin and cannot silently replace a Git template', () => {
  const agent = instance(), t = template();
  const { cook, packages, host } = t.pins;
  delete t.pins.cook;
  delete t.pins.packages;
  t.pins.host = { ...host, tree_sha256: digest };
  assert.throws(() => mergeDeclarations(agent, t), /bundle source/u);
  agent.extends.source = 'bundle:demo';
  const d = mergeDeclarations(agent, t);
  assert.equal(d.pins.cook, undefined);
  assert.equal(d.build.network, 'none');
  assert.throws(() => mergeDeclarations(agent, template()), /prebuilt Host/u);
  for (const extra of [{ cook }, { packages }, { host }, { host: { ...t.pins.host, tree_sha256: 'bad' } },
    { host: { ...t.pins.host, git: 'https://example.invalid/repo' } }])
    assert.throws(() => validateTemplateDeclaration({ ...t, pins: { ...t.pins, ...extra } }), DeclError);
  assert.throws(() => validateTemplateDeclaration({ ...t, build: { network: 'public' } }), DeclError);
});

test('install.launch: stable is a prebuilt release default that needs a Host admission plugin; Git templates refuse it', () => {
  const admission = { ...pin('plugin.mjs'), capabilities: ['check', 'host_admission'] };
  const prebuilt = () => {
    const t = template();
    delete t.pins.cook;
    delete t.pins.packages;
    t.pins.host = { ...t.pins.host, tree_sha256: digest };
    return { ...t, plugin: admission, install: { launch: 'stable', prompts: {} } };
  };
  assert.equal(validateTemplateDeclaration(prebuilt()).install.launch, 'stable');
  // A Cook (Git) template: refused, as before this default existed; its tui default is unchanged.
  assert.throws(() => validateTemplateDeclaration({ ...template(), plugin: admission, install: { launch: 'stable', prompts: {} } }),
    err => err instanceof DeclError && /prebuilt Host/u.test(err.message));
  assert.equal(validateTemplateDeclaration({ ...template(), install: { launch: 'tui', prompts: {} } }).install.launch, 'tui');
  for (const plugin of [undefined, { ...admission, capabilities: ['check'] }]) {
    const t = prebuilt();
    if (plugin) t.plugin = plugin; else delete t.plugin;
    assert.throws(() => validateTemplateDeclaration(t), err => err instanceof DeclError && /host_admission/u.test(err.message));
  }
  // An explicit model table: every route's plugin must name the check.
  const routes = plugins => {
    const { agent, plugin: _plugin, ...t } = prebuilt();
    return { ...t, agent: { recipe: agent.recipe, model: 'example/default-model', model_bindings: Object.fromEntries(plugins.map((plugin, i) =>
      ['route-' + i, { provider: 'live', models: ['example/' + (i ? 'other' : 'default-model')], secrets: [], ...(plugin && { plugin }) }])) } };
  };
  assert.equal(validateTemplateDeclaration(routes([admission, admission])).install.launch, 'stable');
  assert.throws(() => validateTemplateDeclaration(routes([admission, undefined])), /host_admission/u);
  assert.throws(() => validateTemplateDeclaration({ ...prebuilt(), install: { launch: 'service', prompts: {} } }), DeclError);
});
