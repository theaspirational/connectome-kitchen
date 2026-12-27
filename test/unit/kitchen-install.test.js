import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DECL_SCHEMA, readTemplateDeclaration, resolveDeclarations, validateInstallAnswer,
  validateInstanceDeclaration, validateResolvedDeclaration, validateTemplateDeclaration } from '../../dist/kitchen/decl.js';
import { KitchenError } from '../../dist/kitchen/errors.js';
import { operationFailure } from '../../dist/kitchen/receipt.js';
import { SecretScrubber } from '../../dist/kitchen/secrets.js';
import { collectSecrets } from '../../dist/kitchen/install.js';

const hash = 'a'.repeat(64), commit = 'b'.repeat(40);
const pin = { input: 'example', sha256: hash };
const manifest = () => ({
  schema: DECL_SCHEMA,
  pins: { node: { version: '24.14.0', sha256: hash }, bun: { ...pin, version: '1.4.4' },
    cook: { ...pin, commit }, host: { ...pin, commit },
    packages: { 'agent-framework': { ...pin, commit, name: '@animalabs/agent-framework', version: '0.1.0' } } },
  agent: { provider: 'mock', model: 'default-model', recipe: pin },
  parameters: { sample: { kind: 'word', default: 'optional' } },
});
const instance = () => ({
  schema: DECL_SCHEMA, name: 'example', user: 'example', home: '/fixture/account',
  extends: { source: 'example.invalid/example', commit, sha256: hash },
  paths: { base: '/fixture/account/base', root: '/fixture/account/base/example', unit_dir: '/fixture/account/unit',
    secrets_file: '/fixture/account/secret/values' },
  inputs: { dir: '/fixture/account/inputs' },
});

test('shared operation failure keeps externals and logs only unexpected prepare/start errors privately', () => {
  const keep = fs.mkdtempSync(path.join(os.tmpdir(), 'kitchen-operation-failure-'));
  try {
    const log = path.join(keep, 'kitchen.log'), scrubber = new SecretScrubber();
    const external = { command: '/usr/bin/node', script: path.join(keep, 'absent.js'), sha256: hash, commit };
    const ctx = { keep, scrubber, decl: { externals: { fixture: external } } };
    const diagnostic = 'fixture unexpected diagnostic';
    const known = operationFailure(new KitchenError('E_HOST_PREREQ', 'fixture refusal'), 'prepare', ctx);
    assert.equal(known.core.externals.fixture.commit, commit);
    assert.equal(known.core.externals.fixture.launcher_verified, false);
    assert.equal(fs.existsSync(log), false);
    const unexpected = operationFailure(new Error(diagnostic), 'start', ctx);
    assert.equal(unexpected.core.error_code, 'E_FAILED');
    assert.deepEqual(unexpected.core.externals, known.core.externals);
    assert.ok(!JSON.stringify(unexpected).includes(diagnostic));
    const first = fs.readFileSync(log, 'utf8');
    assert.match(JSON.parse(first).unexpected, /fixture unexpected diagnostic/u);
    assert.equal(fs.statSync(log).mode & 0o777, 0o600);
    scrubber.register(diagnostic);
    operationFailure(new Error(diagnostic), 'prepare', ctx);
    operationFailure(new Error('not a mutating operation'), 'plan', ctx);
    assert.equal(fs.readFileSync(log, 'utf8'), first);
  } finally { fs.rmSync(keep, { recursive: true, force: true }); }
});

test('install prompt metadata is accepted only on the template and not merged into release policy', () => {
  const source = manifest();
  const block = `
install:
  prompts:
    agent.model:
      label: Select a model
      help: Pick the small one for this fixture.
      required: true
      default: small
      choices: [small, large]
      validation: {enum: [small, large], pattern: '^[a-z]{4,5}$', minLength: 4, maxLength: 5}
    settings.sample:
      label: Sample name
`;
  const yaml = 'schema: ' + source.schema + '\nagent: ' + '{provider: mock, model: default-model, recipe: {input: example, sha256: ' + hash + '}}\n' +
    'pins:\n  node: {version: 24.14.0, sha256: ' + hash + '}\n' +
    '  bun: {version: 1.4.4, input: example, sha256: ' + hash + '}\n' +
    ['cook', 'host'].map(key => '  ' + key + ': {input: example, sha256: ' + hash + ', commit: ' + commit + '}\n').join('') +
    '  packages:\n    agent-framework: {name: "@animalabs/agent-framework", version: 0.1.0, input: example, sha256: ' + hash +
    ', commit: ' + commit + '}\nparameters: {sample: {kind: word, default: optional}}\n';
  const template = readTemplateDeclaration(yaml + block);
  const [model, setting] = template.install.prompts;
  assert.equal(model.default, 'small');
  assert.equal(model.required, true);
  assert.equal(setting.required, false);
  assert.equal(validateInstallAnswer(model, 'large', template), 'large');
  assert.throws(() => validateInstallAnswer(model, 'other', template), /agent.model: does not satisfy/u);
  assert.throws(() => validateInstallAnswer(setting, 'not a word', template), /settings.sample/u);
  assert.throws(() => validateInstallAnswer(setting, '\u001b[32mOK', template), /single-line/u);
  const raw = instance(), resolved = resolveDeclarations(validateInstanceDeclaration(raw), template);
  assert.deepEqual(resolved, resolveDeclarations(validateInstanceDeclaration(raw), validateTemplateDeclaration(source)));
  assert.throws(() => validateInstanceDeclaration({ ...raw, install: {} }), /install: key belongs to the template/u);
  assert.throws(() => validateResolvedDeclaration({ ...resolved, install: {} }), /install: key is not allowed/u);
});

test('install block is closed; target ownership, constraints, defaults and terminal-safe text are checked', () => {
  const withPrompt = (key, value) => validateTemplateDeclaration({ ...manifest(), install: { prompts: { [key]: value } } });
  for (const key of ['schema', 'user', 'extends.source', 'pins.node.sha256', 'agent.provider', 'agent.secrets',
    'paths.root', 'paths.unknown', 'plugin.input', 'settings.unknown', 'agreed.pack', 'tools.unknown']) {
    assert.throws(() => withPrompt(key, { label: 'Question' }), /not a promptable instance key/u);
  }
  for (const bad of [{ label: 'Fake secret', secret: true }, { label: '' }, { label: 'Escape\x1b[2J' },
    { label: 'Line\nTwo' }, { label: '\u202eSpoof' }, { label: 'Q', required: 'true' },
    { label: 'Q', help: 32 }, { label: 'Q', default: null }, { label: 'Q', choices: [] },
    { label: 'Q', choices: ['one', 'one'] }, { label: 'Q', choices: ['one', 2] },
    { label: 'Q', default: 'unlisted', choices: ['one'] }, { label: 'Q', validation: { minLength: 9, maxLength: 3 } },
    { label: 'Q', default: 'one', validation: { enum: ['two'] } },
    { label: 'Q', choices: ['he'], validation: { pattern: 'hi' } },
    { label: 'Q', validation: { pattern: '^(a+)+$' } }, { label: 'Q', validation: { pattern: 'a*b*' } },
    { label: 'Q', validation: { pattern: '[9-0]' } }, { label: 'Q', validation: { flags: 'i' } }]) {
    assert.throws(() => withPrompt('name', bad), /template: install.prompts.name/u);
  }
  for (const name of ['relative/path', '/outside/../inside', '/fixture/x/']) {
    assert.throws(() => withPrompt('paths.base', { label: 'Q', default: name }), /default: does not meet/u);
  }
  assert.throws(() => withPrompt('tools.git', { label: 'Q', default: '/usr/bin/git' }), /entered explicitly/u);
  assert.throws(() => validateTemplateDeclaration({ ...manifest(), install: { prompts: {}, secrets: [] } }), /install.secrets/u);
  assert.throws(() => readTemplateDeclaration(JSON.stringify(manifest()).slice(0, -1) + ',"install":{"prompts":{"name":{},"name":{}}}}'), /duplicate key/u);
  const template = withPrompt('home', { label: 'Home', default: '/outside' });
  const raw = instance();
  assert.throws(() => resolveDeclarations(validateInstanceDeclaration({ ...raw, home: template.install.prompts[0].default }), template),
    /must lie strictly inside home/u);
});

test('a connector turned on or off later: the keys that stay are kept, the new one is asked for, the other goes', async () => {
  const dir = fs.mkdtempSync(path.join(process.env.HOME, '.kitchen-test-keys-')), file = path.join(dir, 'keys.json'), uid = process.getuid();
  try {
    const write = value => fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
    const collect = (names, answers, more = {}) => {
      const asked = [], notes = [];
      return collectSecrets(file, uid, names, { scrubber: new SecretScrubber(), ui: { note: line => notes.push(line), interview: answers && { password: async label => { asked.push(label); return answers.shift(); } } }, ...more })
        .then(outcome => ({ outcome, asked, notes }), error => ({ error, asked, notes }));
    };
    const GATE = 'gate-value-of-the-test', BOT = 'bot-value-of-the-test';
    write({ CODEX_GATE_TOKEN: GATE });
    const on = await collect(['CODEX_GATE_TOKEN', 'TELEGRAM_BOT_TOKEN'], ['short', BOT]);
    assert.deepEqual(on.outcome, { content: JSON.stringify({ CODEX_GATE_TOKEN: GATE, TELEGRAM_BOT_TOKEN: BOT }) + '\n', replaces: true });
    assert.deepEqual(on.asked, ['The bot token from @BotFather (TELEGRAM_BOT_TOKEN)', 'The bot token from @BotFather (TELEGRAM_BOT_TOKEN)']);
    write({ CODEX_GATE_TOKEN: GATE, TELEGRAM_BOT_TOKEN: BOT });
    assert.deepEqual((await collect(['CODEX_GATE_TOKEN', 'TELEGRAM_BOT_TOKEN'], [])).outcome, { existing: true });
    // Without a terminal too: nothing is asked.
    const off = await collect(['CODEX_GATE_TOKEN'], undefined);
    assert.deepEqual(off.outcome, { content: JSON.stringify({ CODEX_GATE_TOKEN: GATE }) + '\n', replaces: true });
    assert.deepEqual(off.notes, ['No longer needed, so it is deleted: The bot token from @BotFather (TELEGRAM_BOT_TOKEN)']);
    assert.deepEqual((await collect([], undefined)).outcome, { content: '{}\n', replaces: true });
    // An agent whose model needs no key has an empty file.
    write({});
    assert.deepEqual((await collect(['TELEGRAM_BOT_TOKEN'], [BOT])).outcome, { content: JSON.stringify({ TELEGRAM_BOT_TOKEN: BOT }) + '\n', replaces: true });
    assert.match((await collect(['TELEGRAM_BOT_TOKEN'], undefined)).error.detail, /names/u);
    assert.deepEqual((await collect(['TELEGRAM_BOT_TOKEN'], undefined, { descriptor: new Map([['TELEGRAM_BOT_TOKEN', BOT]]) })).outcome, { existing: true });
    // What cannot be read is not replaced.
    fs.writeFileSync(file, '{'); assert.equal((await collect(['TELEGRAM_BOT_TOKEN'], [BOT])).error.detail, 'not_json');
    write({ TELEGRAM_BOT_TOKEN: BOT }); fs.chmodSync(file, 0o644); assert.equal((await collect([], [])).error.detail, 'mode');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
