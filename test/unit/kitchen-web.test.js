// The agent's Web UI: the toggle that turns the Host's module on, the password that Kitchen makes, the port of each agent,
// and the way in, which is shown at a terminal only and only once the agent itself answers there.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DECL_SCHEMA, directSecretNames, madeSecretNames, resolveDeclarations, secretNames, validateInstanceDeclaration, validateTemplateDeclaration, webUi } from '../../dist/kitchen/decl.js';
import { validatePinnedRecipe } from '../../dist/kitchen/ops.js';
import { collectSecrets } from '../../dist/kitchen/install.js';
import { openKitchenUI } from '../../dist/kitchen/prompt.js';
import { renderRecipe } from '../../dist/kitchen/recipe.js';
import { SecretScrubber } from '../../dist/kitchen/secrets.js';
import { choosePort, listener, makePassword, showWeb } from '../../dist/kitchen/web.js';

const hash = 'a'.repeat(64), commit = 'b'.repeat(40), pin = { input: 'example', sha256: hash };
const parameters = { web: { kind: 'toggle', module: 'webui', default: 'off' }, web_host: { kind: 'word', default: '127.0.0.1' }, web_port: { kind: 'port', default: '7340' } };
const bindings = [{ at: '/modules/webui/host', value: 'parameters.web_host' }, { at: '/modules/webui/port', value: 'parameters.web_port' }];
const module_secrets = { webui: { username: 'admin', password: 'WEBUI_PASSWORD' } };
const template = (more = {}, agent = {}) => ({ schema: DECL_SCHEMA,
  pins: { node: { version: '24.14.0', sha256: hash }, bun: { ...pin, version: '1.4.4' }, cook: { ...pin, commit }, host: { ...pin, commit },
    packages: { 'agent-framework': { ...pin, commit, name: '@animalabs/agent-framework', version: '0.1.0' } } },
  agent: { provider: 'mock', model: 'default-model', recipe: pin, bindings, ...agent }, parameters, module_secrets, ...more });
const instance = settings => ({ schema: DECL_SCHEMA, name: 'example', user: 'example', home: '/fixture/account', extends: { source: 'example.invalid/example', commit, sha256: hash },
  paths: { base: '/fixture/account/base', root: '/fixture/account/base/example', unit_dir: '/fixture/account/unit', secrets_file: '/fixture/account/secret/values' },
  inputs: { dir: '/fixture/account/inputs' }, ...(settings && { settings }) });
const resolved = (settings, given = template()) => resolveDeclarations(validateInstanceDeclaration(instance(settings)), validateTemplateDeclaration(given));
const recipe = () => ({ agent: {}, modules: { history: true, webui: { host: null, port: null, basicAuth: { username: 'admin', password: '${WEBUI_PASSWORD}' } } } });

test('off, the module is false in the recipe and there is no password; on, it listens where the settings say', () => {
  const off = resolved(undefined), without = recipe();
  assert.deepEqual([off.module_secrets, secretNames(off), webUi(off), off.agent.bindings], [undefined, [], null, []]);
  renderRecipe(without, off);
  assert.deepEqual(without.modules, { history: true, webui: false });
  assert.deepEqual(resolved({ web: 'off', web_port: '7999' }).module_secrets, undefined);

  const on = resolved({ web: 'on', web_port: '7341' }), page = recipe();
  assert.deepEqual([directSecretNames(on), madeSecretNames(on)], [['WEBUI_PASSWORD'], ['WEBUI_PASSWORD']]);
  assert.deepEqual(webUi(on), { host: '127.0.0.1', port: 7341, setting: 'web_port', username: 'admin', secret: 'WEBUI_PASSWORD' });
  renderRecipe(page, on);
  assert.deepEqual(page.modules.webui, { host: '127.0.0.1', port: 7341, basicAuth: { username: 'admin', password: '${WEBUI_PASSWORD}' } });
  assert.equal(webUi(resolved({ web: 'on', web_host: '0.0.0.0' })).host, '0.0.0.0');
});

test('the password stands in the recipe as the declared reference only', () => {
  const on = resolved({ web: 'on' }), check = (password, decl = on) => validatePinnedRecipe(Buffer.from(JSON.stringify({ ...recipe(), modules: { webui: { basicAuth: { username: 'admin', password } } } })), decl);
  assert.doesNotThrow(() => check('${WEBUI_PASSWORD}'));
  for (const password of ['written-out-password', '${OTHER_PASSWORD}', 'x${WEBUI_PASSWORD}']) assert.throws(() => check(password), error => /recipe/u.test(error.detail) && !error.detail.includes(password));
  // Off, the module goes before the rules look at it.
  assert.doesNotThrow(() => check('${WEBUI_PASSWORD}', resolved(undefined)));
});

test('what a template may declare', () => {
  const refused = (given, why, settings = { web: 'on' }) => assert.throws(() => resolved(settings, given), why);
  refused(template({ parameters: { ...parameters, web: { kind: 'word', module: 'webui' } } }), /takes a toggle of its own/u);
  refused(template({ parameters: { ...parameters, web: { kind: 'toggle', module: 'lessons' } } }), /module/u);
  refused(template({ parameters: { ...parameters, other: { kind: 'toggle', module: 'webui' } } }), /has one toggle/u);
  refused(template({ module_secrets: { lessons: module_secrets.webui } }), /module_secrets/u);
  for (const password of ['NODE_X', 'PATH', 'ANTHROPIC_API_KEY', 'lower']) refused(template({ module_secrets: { webui: { username: 'admin', password } } }), /the name of its secret/u);
  refused(template({}, { secrets: ['WEBUI_PASSWORD'] }), /needs a name of its own/u);
  refused(template({}, { bindings: [bindings[0]] }), /its host and its port bound to settings/u);
  refused(template({ parameters: { ...parameters, web_port: { kind: 'integer', default: '7340' } } }), /one of kind port/u);
  for (const web_host of ['127.0.0.1:7340', 'http://localhost']) refused(template(), /settings\.web_host.*without a port/u, { web: 'on', web_host });
  assert.equal(webUi(resolved({ web: 'on', web_host: '2001:db8::1' })).host, '2001:db8::1');
  for (const web_port of ['80', '65536', '0', 'x']) refused(template(), /web_port|integer/u, { web: 'on', web_port });
});

test('Kitchen makes the password: nobody is asked, one that is there stays, and it goes with the page', async () => {
  const dir = fs.mkdtempSync(path.join(process.env.HOME, '.kitchen-test-web-')), file = path.join(dir, 'keys.json'), uid = process.getuid(), made = ['WEBUI_PASSWORD'];
  try {
    const write = value => fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
    const collect = async (names, more = {}) => {
      const asked = [], notes = [], scrubber = new SecretScrubber();
      const outcome = await collectSecrets(file, uid, names, { scrubber, made, ui: { note: line => notes.push(line), interview: { confirm: async () => assert.fail('asked'), password: async label => { asked.push(label); return 'value-of-the-test'; } } }, ...more });
      return { outcome, asked, notes, scrubber, stored: outcome.content && JSON.parse(outcome.content) };
    };
    // A new agent, then one whose model needs a key too.
    const first = await collect(made);
    assert.match(first.stored.WEBUI_PASSWORD, /^(?:[a-z2-9]{5}-){3}[a-z2-9]{5}$/u);
    assert.deepEqual([first.asked, first.outcome.replaces], [[], undefined]);
    assert.ok(first.scrubber.unsafe('it is ' + first.stored.WEBUI_PASSWORD));
    const both = await collect(['ANTHROPIC_AUTH_TOKEN', ...made]);
    assert.deepEqual([both.asked.length, Object.keys(both.stored)], [1, ['ANTHROPIC_AUTH_TOKEN', 'WEBUI_PASSWORD']]);
    // Turned on later, with and without a terminal, over an empty file and over one with a key.
    write({});
    for (const more of [{}, { ui: undefined }, { ui: { inputUnavailable: true, note() {} } }]) assert.deepEqual(Object.keys((await collect(made, more)).stored), made);
    write({ ANTHROPIC_AUTH_TOKEN: 'key-of-the-test' });
    const later = await collect(['ANTHROPIC_AUTH_TOKEN', ...made], { ui: undefined });
    assert.deepEqual([later.stored.ANTHROPIC_AUTH_TOKEN, later.outcome.replaces], ['key-of-the-test', true]);
    // What is there stays, the person's own as well; what the agent runs with too.
    write({ WEBUI_PASSWORD: 'a password of my own' });
    assert.deepEqual((await collect(made)).outcome, { existing: true });
    assert.equal((await collect(['ANTHROPIC_AUTH_TOKEN', ...made])).stored.WEBUI_PASSWORD, 'a password of my own');
    write({ ANTHROPIC_AUTH_TOKEN: 'key-of-the-test' });
    assert.equal((await collect(['ANTHROPIC_AUTH_TOKEN', ...made], { running: () => new Map([['WEBUI_PASSWORD', 'the one it runs with']]) })).stored.WEBUI_PASSWORD, 'the one it runs with');
    // The keys by --secrets-fd: Kitchen writes none down and makes none, and says what is missing.
    await assert.rejects(collect(['ANTHROPIC_AUTH_TOKEN', ...made], { descriptor: new Map([['ANTHROPIC_AUTH_TOKEN', 'key-of-the-test']]) }), error => /--secrets-fd have none for its Web UI.*WEBUI_PASSWORD/u.test(error.detail));
    // Turned off.
    write({ ANTHROPIC_AUTH_TOKEN: 'key-of-the-test', WEBUI_PASSWORD: 'a password of my own' });
    const off = await collect(['ANTHROPIC_AUTH_TOKEN'], { made: [] });
    assert.deepEqual([off.stored, off.notes], [{ ANTHROPIC_AUTH_TOKEN: 'key-of-the-test' }, ['No longer needed, so it is deleted: The password of its Web UI (WEBUI_PASSWORD)']]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  assert.equal(new Set(Array.from({ length: 200 }, makePassword)).size, 200);
});

const listening = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const closed = server => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });

test('a port of its own: the template\'s, or the next that is free; one in the settings stays; off, none is chosen', async () => {
  const other = net.createServer(), port = await listening(other);
  try {
    const given = first => validateTemplateDeclaration(template({ parameters: { ...parameters, web_port: { kind: 'port', default: String(first) } } }));
    const chosen = async (settings, first = port) => { const doc = { settings }; await choosePort(doc, given(first), undefined); return doc.settings.web_port; };
    assert.equal(await chosen({ web: 'off' }), undefined);
    assert.equal(await chosen({}), undefined);
    assert.equal(await chosen({ web: 'on', web_port: String(port) }), String(port));
    const next = Number(await chosen({ web: 'on' }));
    assert.ok(next > port && next < port + 100, next + ' after ' + port);
    // Another address than this computer has: the Host says so when it starts.
    assert.ok(Number(await chosen({ web: 'on', web_host: '192.0.2.7' })) > port);
  } finally { await closed(other); }
});

test('the way in is shown once the agent itself answers there, and a browser is offered only at the screen', async () => {
  const PASSWORD = 'k7mpa-x3rtq-9wfhd-e2vbn', keep = fs.mkdtempSync(path.join(process.env.HOME, '.kitchen-test-page-'));
  const seen = [];
  const page = http.createServer((request, response) => { seen.push(request.headers.authorization); response.statusCode = request.headers.authorization === 'Basic ' + Buffer.from('admin:' + PASSWORD).toString('base64') ? 200 : 401; response.end('page'); });
  const port = await listening(page), file = path.join(keep, 'keys.json');
  try {
    fs.chmodSync(keep, 0o700); fs.writeFileSync(file, JSON.stringify({ WEBUI_PASSWORD: PASSWORD }), { mode: 0o600 });
    // An agent that runs only in its terminal has its keys in the file, and no service to ask.
    const decl = settings => { const d = resolved({ web: 'on', web_port: String(port), ...settings }); return { ...d, launch: 'tui', paths: { ...d.paths, secrets_file: file } }; };
    const show = async (settings, seams = {}, ui = {}) => {
      const said = [], opened = [], scrubber = new SecretScrubber();
      const outcome = await showWeb({ decl: decl(settings), uid: process.getuid(), scrubber, keep, unit: 'connectome-example.service' }, path.join(keep, 'agent.yaml'),
        { section: text => said.push(text), note: text => said.push(text), plain: text => said.push(text), spinner: () => () => {}, credentials: rows => said.push(...rows.map(row => row.join(' '))), ...ui },
        { atTheScreen: () => true, openBrowser: url => { opened.push(url); return true; }, ...seams }).catch(error => ({ error }));
      return { outcome, said, opened, scrubber };
    };
    const shown = await show({});
    assert.deepEqual(shown.said.slice(0, 4), ['Its Web UI', 'Web UI: http://127.0.0.1:' + port, 'Login: admin', 'Password: ' + PASSWORD]);
    assert.match(shown.said[4], /while the chat with the agent is open/u);
    assert.ok(shown.scrubber.unsafe(PASSWORD) && !JSON.stringify(shown.outcome).includes(PASSWORD));
    // Without a terminal the password is not said, and off there is nothing to say.
    const quiet = await show({}, {}, { credentials: undefined });
    assert.deepEqual([quiet.said, JSON.stringify(quiet.outcome).includes(PASSWORD)], [[], false]);
    assert.match((await show({ web: 'off' })).outcome.error.detail, /its Web UI is off\. To turn it on/u);
    // From another computer: the command that leads the page there.
    const remote = await show({ web_host: '0.0.0.0' }, { atTheScreen: () => false });
    assert.equal(remote.said[1], 'Web UI: http://127.0.0.1:' + port);
    assert.ok(remote.said.some(line => /others in your network can reach it too.*unencrypted/u.test(line)));
    assert.match(remote.said.at(-1), new RegExp('^  ssh -L ' + port + ':127\\.0\\.0\\.1:' + port + ' \\S+@', 'u'));
    // At one address of a network the way through SSH ends at the person's own computer, not at that address.
    const lan = await show({ web_host: '192.0.2.5' }, { atTheScreen: () => false });
    assert.ok(lan.said.some(line => line.endsWith('and open http://127.0.0.1:' + port + ':')));
    assert.match(lan.said.at(-1), new RegExp('^  ssh -L ' + port + ':192\\.0\\.2\\.5:' + port + ' ', 'u'));
    assert.equal((await show({ web_host: '2001:db8::1' })).said[1], 'Web UI: http://[2001:db8::1]:' + port);
    assert.deepEqual([seen, remote.opened], [[], []]);
  } finally { await closed(page); fs.rmSync(keep, { recursive: true, force: true }); }
});

test('the page is the agent\'s only where its own process listens', async () => {
  const mine = net.createServer(), port = await listening(mine), other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  try {
    assert.equal(listener(String(process.pid), port), true);
    assert.equal(listener(String(other.pid), port), false);
    assert.equal(listener('999999999', port), false);
  } finally { other.kill(); await closed(mine); }
  assert.equal(listener(String(process.pid), port), false);
});

test('only a terminal gets the lines with the password', () => {
  assert.equal(openKitchenUI(new SecretScrubber(), true).credentials, undefined); // the test runner has none
});
