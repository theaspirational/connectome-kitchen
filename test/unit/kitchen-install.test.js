import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DECL_SCHEMA, readTemplateDeclaration, resolveDeclarations, validateInstallAnswer,
  validateInstanceDeclaration, validateResolvedDeclaration, validateTemplateDeclaration } from '../../dist/kitchen/decl.js';
import { KitchenError } from '../../dist/kitchen/errors.js';
import { operationFailure } from '../../dist/kitchen/receipt.js';
import { deployedSecrets, SecretScrubber } from '../../dist/kitchen/secrets.js';
import { collectSecrets } from '../../dist/kitchen/install.js';
import { humanOutcome } from '../../dist/kitchen/human.js';
import { forgetSupersededSecrets } from '../../dist/kitchen/owned-build.js';
import { askAnswer, askBoxes, boundedFor, boxNow, boxUnasked, carriedSettings, droppedSettings, fitted, keptDigests, defaultFor, isBox, limitWords, menuOf, modelLimit, newChoices, offeredFor, offeredToExisting, overModelLimit, unanswered } from '../../dist/kitchen/install-answers.js';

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
      return collectSecrets(file, uid, names, { scrubber: new SecretScrubber(), ui: { note: line => notes.push(line), interview: answers && { confirm: async words => { asked.push(words.split(' ')[0]); return more.yes; }, password: async label => { asked.push(label); return answers.shift(); } } }, ...more })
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
    // A change that was cut off before its build: the build that runs still has the key.
    write({ CODEX_GATE_TOKEN: GATE });
    const root = path.join(dir, 'agent'), build = path.join(root, 'builds/one'); fs.mkdirSync(path.join(build, 'secret-files'), { recursive: true }); fs.symlinkSync('builds/one', path.join(root, 'current'));
    fs.writeFileSync(path.join(build, 'secret-files/TELEGRAM_BOT_TOKEN_FILE'), BOT, { mode: 0o600 });
    fs.writeFileSync(path.join(build, 'secrets.env'), 'CODEX_GATE_TOKEN="a\\"value\\\\of-it"\nTELEGRAM_BOT_TOKEN_FILE="/x"\n', { mode: 0o600 });
    const running = () => deployedSecrets(root, uid, ['CODEX_GATE_TOKEN'], [{ secret: 'TELEGRAM_BOT_TOKEN', env: 'TELEGRAM_BOT_TOKEN_FILE' }]);
    assert.deepEqual(Object.fromEntries(running()), { TELEGRAM_BOT_TOKEN: BOT, CODEX_GATE_TOKEN: 'a"value\\of-it' });
    const cut = await collect(['CODEX_GATE_TOKEN', 'TELEGRAM_BOT_TOKEN'], [], { running });
    assert.deepEqual([cut.outcome, cut.asked], [{ content: JSON.stringify({ CODEX_GATE_TOKEN: GATE, TELEGRAM_BOT_TOKEN: BOT }) + '\n', replaces: true }, []]);
    assert.match(cut.notes[0], /The agent still runs with this one, so it stays: The bot token/u);
    // Keys that came by --secrets-fd are not written down unasked.
    write({});
    const yes = await collect(['TELEGRAM_BOT_TOKEN'], [], { running, yes: true }), no = await collect(['TELEGRAM_BOT_TOKEN'], ['another-value-of-it'], { running, yes: false });
    assert.deepEqual([yes.asked, JSON.parse(yes.outcome.content)], [['Keep'], { TELEGRAM_BOT_TOKEN: BOT }]);
    assert.deepEqual([no.asked.length, JSON.parse(no.outcome.content)], [2, { TELEGRAM_BOT_TOKEN: 'another-value-of-it' }]);
    // What cannot be read is not replaced.
    fs.writeFileSync(file, '{'); assert.equal((await collect(['TELEGRAM_BOT_TOKEN'], [BOT])).error.detail, 'not_json');
    write({ TELEGRAM_BOT_TOKEN: BOT }); fs.chmodSync(file, 0o644); assert.equal((await collect([], [])).error.detail, 'mode');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the keys in superseded builds go: only the files that the record proves, and none of the build that runs', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(process.env.HOME, '.kitchen-test-old-keys-'))), ids = ['a', 'b', 'c'].map(each => each.repeat(64));
  try {
    const at = (id, ...rest) => path.join(root, 'builds', id, ...rest), files = {};
    const put = (file, known = true) => {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); fs.writeFileSync(file, 'value', { mode: 0o600 });
      const info = fs.lstatSync(file, { bigint: true });
      if (known) files[file] = [info.dev, info.ino, info.ctimeNs, info.size].join(':');
    };
    for (const id of ids.slice(0, 2)) { put(at(id, 'secrets.env')); put(at(id, 'secret-files/TOKEN_FILE')); }
    put(at(ids[2], 'secrets.env')); put(at(ids[2], 'secret-files/MINE'), false); put(at(ids[2], 'secret-files/TOKEN_FILE'));
    put(path.join(root, 'elsewhere/secrets.env')); put(at(ids[2], 'app/index.js'));
    fs.appendFileSync(at(ids[2], 'secrets.env'), 'edited');
    fs.mkdirSync(path.join(root, 'state'), { mode: 0o700 });
    fs.writeFileSync(path.join(root, 'state/secrets-model.json'), JSON.stringify({ schema: 'connectome.secrets-model/v1', files }), { mode: 0o600 });
    const said = forgetSupersededSecrets(root, ids[0], process.getuid());
    assert.deepEqual([said.removed.length, said.left], [3, []]);
    assert.deepEqual(fs.readdirSync(at(ids[0])).sort(), ['secret-files', 'secrets.env']);
    assert.deepEqual(fs.readdirSync(at(ids[1])), []);
    assert.deepEqual(fs.readdirSync(at(ids[2])).sort(), ['app', 'secret-files', 'secrets.env']);
    assert.deepEqual(fs.readdirSync(at(ids[2], 'secret-files')), ['MINE']);
    assert.ok(fs.existsSync(path.join(root, 'elsewhere/secrets.env')));
    fs.rmSync(path.join(root, 'state/secrets-model.json')); assert.deepEqual(forgetSupersededSecrets(root, ids[0], process.getuid()), { removed: [], left: [] });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('an agent without a setting is offered what it runs with, not what a new one is offered', () => {
  const template = validateTemplateDeclaration({ ...manifest(), parameters: { ...manifest().parameters, effort: { kind: 'word', default: 'high' } },
    install: { prompts: { 'settings.effort': { label: 'Effort', default: 'medium', required: true } } } }), [one] = template.install.prompts;
  assert.equal(offeredFor(one, { settings: {} }, {}, template, false, true), 'high');
  assert.equal(offeredFor(one, { settings: { effort: 'medium' } }, {}, template, false, true), 'medium');
  assert.equal(offeredFor(one, { settings: { effort: 'high' } }, {}, template, true, false), 'medium');
});

test('a setting that is on or off is a box beside the connectors, and an agent from before it is asked about it once', async () => {
  const kinds = { shell: { kind: 'toggle', connector: 'shell', default: 'off' }, owner: { kind: 'optional_id', connector: 'telegram', default: 'off' },
    manage: { kind: 'toggle', default: 'off' }, room: { kind: 'integer', default: '1' } };
  const external = { commit, command: '/opt/x/bin/python3', script: '/opt/x/x.py', sha256: hash };
  const template = validateTemplateDeclaration({ ...manifest(), externals: { shell: external, telegram: external }, parameters: kinds,
    install: { prompts: { 'settings.shell': { label: 'Shell access', default: 'off' }, 'settings.owner': { label: 'Your ID', default: 'off' },
      'settings.manage': { label: 'Its own settings', help: 'What it means', default: 'on', askOnUpdate: true, choices: ['off', 'on'] }, 'settings.room': { label: 'Room', default: '1' } } } });
  const { prompts } = template.install, boxes = prompts.filter(prompt => isBox(prompt, template));
  assert.deepEqual(boxes.map(prompt => prompt.key), ['settings.shell', 'settings.owner', 'settings.manage']);
  const shown = []; const interview = { checklist: async (_, items) => { shown.push(items); return items.map(item => item.checked); } };
  assert.deepEqual([...await askBoxes(interview, boxes, template, () => undefined)], [['settings.shell', false], ['settings.owner', false], ['settings.manage', true]]);
  assert.deepEqual(shown[0].map(item => item.label), ['Shell', 'Telegram', 'Its own settings']);
  assert.equal(shown[0][2].detail, 'What it means');
  assert.equal((await askBoxes(interview, boxes, template, () => 'off')).get('settings.manage'), false);
  // Who is offered what: a new agent what the template offers; one that is there what it has, and without an answer what it had without the setting; and nobody anything unseen.
  const manage = boxes[2], now = (settings, starter = false) => boxNow(manage, { settings }, template, starter);
  assert.deepEqual([now({}, true), now({}), now({ manage: 'on' }), now({ manage: 'off' })], [undefined, 'off', 'on', 'off']);
  assert.deepEqual([{}, { manage: 'on' }, { manage: 'nonsense' }].map(settings => boxUnasked(manage, { settings }, template)), ['off', 'on', 'off']);
  assert.equal(unanswered(manage, { ...template, parameters: { ...template.parameters, manage: { kind: 'toggle' } } }), 'off');
  const offered = settings => prompts.filter(prompt => offeredToExisting(prompt, { settings }, template)).map(prompt => prompt.key);
  assert.deepEqual([offered({ shell: 'on' }), offered({ manage: 'off' }), offered({ manage: 'on' })], [['settings.manage'], [], []]);
  assert.match(humanOutcome('update', { status: 0, core: { changed: true, left_off: ['Its own settings'] } }, null).join('\n'), /New, and off for this agent: Its own settings\. .* go through the questions/u);
});

/** A template sized by two limits, with what its models take, as one that came after `context_max`. */
const limitedTemplate = () => {
  const number = (label, value, validation) => ({ label, help: 'What it means', default: value, validation });
  return validateTemplateDeclaration({ ...manifest(), agent: { recipe: manifest().agent.recipe, model: 'big-1', model_bindings: { route: { provider: 'openai-codex', secrets: [],
    models: ['big-1', 'small-1', 'big-*'], limits: { 'big-1': 872000, 'small-1': 272000, 'big-2*': 400000, 'big-2-mini': 200000 } } } },
  parameters: { soft: { kind: 'integer', default: '160000', from: { setting: 'context_max', percent: 60 } }, hard: { kind: 'integer', default: '272000', from: { setting: 'context_max', percent: 100 } },
    pass: { kind: 'word', default: 'no', from: { setting: 'context_max', answer: 'yes' } } },
  install: { prompts: { 'settings.hard': number('Hard limit', '272000', { min: 55000, max: 1000000, model: true }),
    'settings.soft': number('Soft limit', '160000', { min: 10000, max: 500000, below: { setting: 'hard', by: 45000, start: 60 } }),
    'settings.pass': { label: 'May it pass it?', default: 'no', choices: ['no', 'yes'], alone: true } } } });
};

test('the two limits of a conversation: bounded by the model and by each other, and a new answer starts at a share', async () => {
  const template = limitedTemplate(), [hard, soft, pass] = template.install.prompts;
  assert.equal(pass.alone, true);
  const limit = model => modelLimit({ agent: { model } }, template);
  assert.deepEqual(['big-1', 'small-1', 'big-2-pro', 'big-2-mini', 'big-9'].map(limit), [872000, 272000, 400000, 200000, undefined]);
  const bounds = (prompt, model, settings = {}) => { const { validation, default: value } = boundedFor(prompt, { agent: { model }, settings }, template); return [validation.max, value]; };
  assert.deepEqual([bounds(hard, 'big-1'), bounds(hard, 'big-2-mini'), bounds(hard, 'big-9')], [[872000, '272000'], [200000, '200000'], [1000000, '272000']]);
  assert.deepEqual([bounds(soft, 'big-1'), bounds(soft, 'big-1', { hard: '200000' }), bounds(soft, 'big-1', { hard: '900000' }), bounds(soft, 'big-1', { hard: '55000' })],
    [[227000, '160000'], [155000, '120000'], [500000, '160000'], [10000, '10000']]);
  // A number that is out of bounds is asked again with the bound, and the model's own limit is said first.
  const said = [], replies = ['300000', '200000'], now = { agent: { model: 'big-2-mini' } }, asked = boundedFor(hard, now, template);
  const ui = { note: text => said.push(text) }, interview = { text: async () => replies.shift() };
  assert.equal(await askAnswer(interview, asked, template, ui, undefined, false, limitWords(asked, now, template)), '200000');
  assert.deepEqual(said, ['What it means', 'big-2-mini takes 200000 tokens in one request at most.', '300000 is too large: the largest that works is 200000. 200000 is a good start.']);
  assert.match(limitWords(hard, { agent: { model: 'big-9' } }, template), /not known here, so stay under what its provider says/u);
  assert.equal(limitWords(soft, now, template), undefined);
  assert.match(limitWords({ ...pass, validation: { model: true } }, { agent: { model: 'big-9' } }, template), /even with a yes it does not/u);
  // May it pass the hard limit? How far a yes goes is said with the number of the model that is picked now.
  const far = (model, of) => limitWords({ ...pass, validation: { model: true } }, { agent: { model }, settings: of === undefined ? {} : { hard: of } }, template);
  assert.equal(far('big-1'), 'With a yes it may go up to the context limit of big-1 at its provider: 872000 tokens. With no it stays under your hard limit: 272000 tokens.');
  assert.equal(far('big-2-pro', '100000'), 'With a yes it may go up to the context limit of big-2-pro at its provider: 400000 tokens. With no it stays under your hard limit: 100000 tokens.');
  for (const [model, of] of [['small-1'], ['big-2-mini', '200000']]) assert.equal(far(model, of), 'Here a yes changes nothing: the hard limit is already the context limit of ' + model + ' at its provider: ' + (of ?? 272000) + ' tokens.');
  template.agent.model_bindings[Object.keys(template.agent.model_bindings)[0]].limits['big-1'] = 1000000;
  assert.match(far('big-1'), /at its provider: 1000000 tokens \(1M\)\. With no/u);
  template.agent.model_bindings[Object.keys(template.agent.model_bindings)[0]].limits['big-1'] = 872000;
  // The soft one stays under what the model leaves of the hard one, and no bound falls below the smallest answer.
  assert.deepEqual([bounds(soft, 'big-2-mini', { hard: '272000' })[0], bounds(soft, 'big-1', { hard: '50000' })[0]], [155000, 10000]);
  // An own answer that only those bounds refuse is offered as the nearest that fits.
  const fit = (prompt, value) => fitted(prompt, boundedFor(prompt, now, template), value, template);
  assert.deepEqual(['272000', '100000', '1200000', '5', 'x', undefined].map(value => fit(hard, value)), ['200000', '100000', '1200000', '5', 'x', undefined]);
  // The file may say more than the model takes, as after a change of the model: that is said, and the file keeps it.
  assert.match(overModelLimit({ ...now, settings: { hard: '272000' } }, template), /big-2-mini takes 200000 .* in place of 272000/u);
  assert.equal(overModelLimit({ agent: { model: 'big-1' }, settings: { hard: '272000' } }, template), undefined);
  assert.equal(overModelLimit({ agent: { model: 'big-9' }, settings: { hard: '900000' } }, template), undefined);
});

test('an agent keeps the digest that it was made with where the template gives new agents another', () => {
  const [old, now, own] = ['a', 'b', 'c'].map(each => each.repeat(64)), of = value => ({ dna: { kind: 'sha256', default: value }, effort: { kind: 'word', default: value.slice(0, 1) } });
  assert.deepEqual(keptDigests({}, of(old), of(now)), [['dna', old]]);
  // One of its own stands, the same one needs no word, and a new agent, which has no template of before, gets that of now.
  assert.deepEqual([keptDigests({ dna: own }, of(old), of(now)), keptDigests({}, of(now), of(now)), keptDigests({}, undefined, of(now))], [[], [], []]);
  const carried = more => Object.fromEntries(carriedSettings({ layer: {}, parameters: of(old), ...more }, of(now)));
  assert.deepEqual([carried(), carried({ ahead: 'target' }), carried({ same: true }), carried({ layer: { dna: own } })], [{ dna: old }, { dna: old }, {}, {}]);
});

test('an agent from before the two limits has them as shares of its old size, and gets the size back on the way back', () => {
  const now = limitedTemplate().parameters, before = { context_max: { kind: 'integer', default: '160000' }, max_stream: { kind: 'integer', default: '150000' } };
  const carried = (layer, parameters, target, more) => Object.fromEntries(carriedSettings({ layer, parameters, ...more }, target));
  assert.deepEqual(carried({ context_max: '200000' }, before, now), { soft: '120000', hard: '200000', pass: 'yes' });
  assert.deepEqual(carried({}, before, now), { soft: '96000', hard: '160000', pass: 'yes' });
  assert.deepEqual(carried({ soft: '100000', hard: '300000', pass: 'no' }, now, before), { context_max: '300000' });
  assert.deepEqual([carried({ hard: '300000' }, now, now), carried({}, {}, now), carried({ context_max: '1' }, undefined, undefined), carried({ hard: '160000' }, now, before)], [{}, {}, {}, {}]);
  // The default of before is written again where a build that the agent still has was made with it: that very build is the way back.
  assert.deepEqual(carried({ hard: '160000' }, now, before, { earlier: () => [{ hard: '160000' }, { context_max: '160000' }] }), { context_max: '160000' });
  assert.deepEqual(carried({ hard: '160000' }, now, before, { earlier: () => [{ hard: '160000' }, { context_max: '200000' }] }), {});
  // An update that was cut off has written agent.yaml already: nothing in it is written over, and nothing is made up for it.
  const mine = { soft: '100000', hard: '300000', pass: 'no' };
  for (const ahead of ['target', 'other']) assert.deepEqual(carried(mine, before, now, { ahead }), {});
  assert.deepEqual(carried({}, before, now, { ahead: 'target' }), {});
  // Cut off on the way back, and forward again: what the agent that runs has, the "no" too.
  assert.deepEqual(carried({ context_max: '300000' }, now, now, { ahead: 'other', deployed: mine, same: true }), mine);
  // Cut off on the way forward, and back.
  assert.deepEqual(carried(mine, before, before, { ahead: 'other', deployed: { context_max: '200000' }, same: true }), { context_max: '200000' });
  assert.deepEqual(droppedSettings({ layer: mine, parameters: before, ahead: 'other', same: true }, before), ['soft', 'hard', 'pass']);
  assert.deepEqual(carried({ hard: '1' }, now, now, { deployed: mine, same: true }), {});
  // A "no" of before stands when the agent comes back, and what it answered otherwise too.
  assert.equal(carried({}, before, now, { earlier: () => [{}, { pass: 'yes' }, { pass: 'no' }] }).pass, 'no');
  assert.deepEqual([droppedSettings({ layer: { context_max: '1', max_stream: '2', mine: '3' }, parameters: before }, now), droppedSettings({ layer: { context_max: '1', max_stream: '2' } }, now)], [['context_max', 'max_stream'], ['context_max']]);
});

test('what the two limits are made of is read strictly', () => {
  const read = change => validateTemplateDeclaration({ ...manifest(), ...change });
  const parameter = from => read({ parameters: { hard: { kind: 'integer', from }, word: { kind: 'word' } } });
  assert.deepEqual(parameter({ setting: 'old', percent: 60 }).parameters.hard.from, { setting: 'old', percent: 60 });
  for (const from of [{ setting: 'old' }, { setting: 'old', percent: 60, answer: '1' }, { setting: 'old', percent: 0 }, { setting: 'old', percent: 101 }, { setting: 'old', answer: 'yes' }, { percent: 5 }])
    assert.throws(() => parameter(from), JSON.stringify(from));
  assert.throws(() => read({ parameters: { word: { kind: 'word', from: { setting: 'old', percent: 60 } } } }), /belongs to an integer/u);
  const prompt = validation => read({ parameters: { hard: { kind: 'integer' }, soft: { kind: 'integer' }, word: { kind: 'word' } }, install: { prompts: { 'settings.soft': { label: 'Q', validation } } } });
  for (const validation of [{ model: false }, { below: { setting: 'word', by: 1, start: 60 } }, { below: { setting: 'none', by: 1, start: 60 } }, { below: { setting: 'hard', by: 1, start: 101 } }, { below: { setting: 'hard', by: 1 } }])
    assert.throws(() => prompt(validation), JSON.stringify(validation));
  const route = limits => read({ agent: { recipe: manifest().agent.recipe, model_bindings: { route: { provider: 'openai-codex', secrets: [], models: ['big-*', 'one'], limits } } } });
  assert.equal(route({ 'big-1': 5, 'one': 6 }).agent.model_bindings.route.limits.one, 6);
  for (const limits of [{ other: 5 }, { one: 0 }, { one: '5' }, { one: 1.5 }]) assert.throws(() => route(limits), JSON.stringify(limits));
});

test('a tool that works only with another one waits for it, and an update names what is new without turning it on', async () => {
  const parameters = { lessons: { kind: 'toggle', default: 'off' }, recall: { kind: 'toggle', needs: 'lessons', module: 'retrieval', default: 'off' }, wakes: { kind: 'toggle', default: 'on' },
    manage: { kind: 'toggle', default: 'off' }, room: { kind: 'integer', default: '1' } };
  const prompts = { 'settings.lessons': { label: 'Lessons: short rules', default: 'on' }, 'settings.recall': { label: 'Lesson recall: brings them', default: 'off' },
    'settings.wakes': { label: 'Reminders: wakes by itself', default: 'on' }, 'settings.manage': { label: 'Its own settings', default: 'on', askOnUpdate: true }, 'settings.room': { label: 'Room', default: '1' } };
  const read = (change = {}, asked = {}) => validateTemplateDeclaration({ ...manifest(), parameters: { ...parameters, ...change }, install: { prompts: { ...prompts, ...asked } } });
  const template = read(), boxes = template.install.prompts.filter(prompt => isBox(prompt, template));
  let shown;
  await askBoxes({ checklist: async (label, items) => { shown = [label, ...items]; return items.map(item => item.checked); } }, boxes, template, () => undefined);
  assert.match(shown[0], /tools/u);
  assert.deepEqual(shown.slice(1).map(item => [item.checked, item.needs]), [[true, undefined], [false, 0], [true, undefined], [true, undefined]]);
  // What an agent had before the update is not new, what is on without an answer is not off, what it is asked about is not only named, and a number is no choice.
  assert.deepEqual(newChoices({}, template), ['Lessons', 'Lesson recall']);
  assert.deepEqual(newChoices({ lessons: {} }, template), ['Lesson recall']);
  assert.deepEqual(boxes.filter(prompt => offeredToExisting(prompt, {}, template)).map(prompt => prompt.key), ['settings.manage']);
  assert.match(humanOutcome('update', { status: 0, core: { changed: true, new_choices: ['Lessons', 'Lesson recall'] } }, null).join('\n'), /off until you turn them on: Lessons, Lesson recall\. To choose, run the install command again/u);
  for (const [change, why] of [[{ recall: { kind: 'toggle', needs: 'nothing' } }, /needs a toggle that stands on its own/u], [{ recall: { kind: 'toggle', needs: 'room' } }, /needs a toggle/u],
    [{ recall: { kind: 'toggle', needs: 'lessons', default: 'on' } }, /on by default and what it needs is not/u], [{ room: { kind: 'integer', needs: 'lessons' } }, /only a toggle or a word needs/u]])
    assert.throws(() => read(change), why);
  // The lists: a box waits only for one of its own list.
  const label = 'X', menu = 'connectors';
  // One that is not asked about cannot be waited for: a template from before this rule is read as it was.
  const { 'settings.lessons': _asked, ...rest } = prompts, alone = validateTemplateDeclaration({ ...manifest(), parameters, install: { prompts: rest } });
  await askBoxes({ checklist: async (_, items) => { shown = items; return items.map(item => item.checked); } }, alone.install.prompts.filter(prompt => isBox(prompt, alone)), alone, () => undefined);
  assert.deepEqual(shown.map(item => item.needs), [undefined, undefined, undefined]);
  assert.equal(read({}, { 'settings.wakes': { label, menu } }).install.prompts.filter(prompt => menuOf(prompt) === menu).length, 1);
  assert.equal(read({}, { 'settings.lessons': { label, menu }, 'settings.recall': { label, menu } }).install.prompts.length, 5);
  for (const [asked, why] of [[{ 'settings.lessons': { label, menu } }, /on the same list/u], [{ 'settings.recall': { label, menu } }, /on the same list/u], [{ 'settings.room': { label, menu } }, /on or off/u],
    [{ 'settings.wakes': { label, menu: 'more' } }, /connectors or tools/u], [{ 'settings.room': { label, askOnUpdate: true } }, /belongs to a toggle/u], [{ 'settings.wakes': { label, askOnUpdate: false } }, /must be true/u]])
    assert.throws(() => read({}, asked), why);
});

test('the author of the memory is offered under the name of the agent', () => {
  const prompt = (key, value) => ({ ...manifest(), parameters: { ...manifest().parameters, called: { kind: 'title', default: 'Agent' } }, install: { prompts: { [key]: { label: 'Author', default: value, required: true } } } });
  const read = (key, value) => { const template = validateTemplateDeclaration(prompt(key, value)); return [template, template.install.prompts[0]]; };
  const offered = (key, value, title, name) => { const [template, one] = read(key, value); return defaultFor(one, { name, settings: { called: title } }, template); };
  assert.equal(offered('git.name', '{title} agent', 'Mac', 'mac'), 'Mac agent');
  assert.equal(offered('git.name', '{title} agent', 'My second Mac', 'my-second-mac'), 'My second Mac agent');
  assert.equal(offered('git.name', '{title} agent', 'Мій Mac', 'mii-mac'), 'mii-mac agent');
  assert.equal(offered('git.name', '{title} agent', 'My agent', 'my-agent'), 'My agent');
  assert.equal(offered('git.name', '{title} agent', '日本', 'agent'), 'agent');
  assert.equal(offered('git.email', '{name}@agent.noreply', 'My second Mac', 'my-second-mac'), 'my-second-mac@agent.noreply');
  assert.equal(offered('git.email', 'agent@example.invalid', 'Mac', 'mac'), 'agent@example.invalid');
  const [template, one] = read('git.name', '{title} agent'), was = { name: 'mac', settings: { called: 'Mac' }, git: { name: 'Mac agent' } }, now = { ...was, settings: { called: 'Nova' } };
  assert.equal(offeredFor(one, was, now, template, false, false), 'Nova agent'); // cut off before anything ran, and called something else now
  assert.equal(offeredFor(one, was, now, template, false, true), 'Mac agent');
  assert.equal(offeredFor(one, { ...was, git: { name: 'Vasyl' } }, now, template, false, false), 'Vasyl');
  assert.equal(offeredFor(one, was, now, template, true, false), 'Nova agent');
  assert.throws(() => read('git.email', '{title} at home'), /does not meet/u);
  assert.throws(() => read('git.name', '{other} agent'), /does not meet/u);
});
