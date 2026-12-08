// Connector secret routing as the started connectors see it (`connector_secrets`): which environment each stdio
// connector actually gets from the pinned Host, and the checks that keep one connector's token or file path from
// another. The stand-in Host starts every stdio server of the recipe as connector stand-ins with the environment the
// pinned Host and agent-framework would give them (test/kitchen/host-child-env.mjs); each reports its environment's
// names, never a value. Dummy values only: nothing here is a credential.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as decls from '../../dist/kitchen/decl.js';
import { UNSET_NAMES } from '../../dist/stable-launch.js';
import { CHILD_ENV_ALLOWLIST } from '../kitchen/host-child-env.mjs';
import { NAMES, STDIO, VALUES, clean, connectorFixtures, expect, recipeServers, ref } from '../kitchen/connector-fixture.mjs';
import { OKFY, privateScratch } from '../kitchen/world.mjs';

const { readOpsDeclaration, DeclError } = decls;
const root = privateScratch('connector-routing');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const { launch, secretFile, fixture, reports, prepareAndStart, assertIsolated } = connectorFixtures(root);

test('connector routing: the started stdio connectors get their own path and no foreign token or path', () => {
  const plainRun = fixture('isolated');
  const started = expect(prepareAndStart(plainRun));
  assertIsolated(plainRun);
  expect(launch(plainRun, ['verify', '--local']));
  clean(fs.readFileSync(path.join(plainRun.tools, 'connector-children.jsonl')), 'the connector reports');

  // A Host server file in the working directory that names no recipe server does not change the routing.
  const withFile = fixture('isolated-server-file');
  expect(launch(withFile, ['prepare']));
  // The data directory (prepare makes it) is the Host's working directory.
  fs.writeFileSync(path.join(withFile.paths.store, 'mcpl-servers.json'),
    JSON.stringify({ mcplServers: { 'other-tool': { command: '/bin/true', inheritEnv: true } } }) + '\n', { mode: 0o600 });
  fs.writeFileSync(withFile.paths.secrets_file, JSON.stringify(withFile.values) + '\n');
  const check = expect(launch(withFile, ['verify'])).checks.find(entry => entry.name === 'host.mcpl_servers');
  assert.deepEqual(check, { name: 'host.mcpl_servers', ok: true, detail: 'the Host server file defines no recipe server' });
  expect(launch(withFile, ['start']));
  assertIsolated(withFile);
  assert.ok(started.build_dir);
});

test('connector routing: a token or file env name that the Host passes to every stdio child is refused', () => {
  // A direct token as DISPLAY, a file path as HTTPS_PROXY: both are in the Host's environment, and the framework hands
  // those names to every stdio child whatever its recipe env says.
  const cases = {
    'token-display': { ...NAMES, mcpl: 'DISPLAY' },
    'path-proxy': { ...NAMES, terminal: { secret: 'TERMINAL_SESSION_TOKEN', env: 'HTTPS_PROXY' } },
  };
  for (const [label, names] of Object.entries(cases)) {
    const w = fixture('collide-' + label, { names });
    const plan = launch(w, ['plan']);
    clean(plan.stdout + plan.stderr, label);
    if (plan.status === 0) {
      // Accepted: then the started children show where the value goes.
      expect(prepareAndStart(w));
      assertIsolated(w);
    }
    assert.match(expect(plan, 2, 'E_DECL').msg, /^resolved: connector_secrets\.\S+: the (?:token|env) name is one the Host passes to every connector or reads itself$/u, label);
  }
});

test('connector routing: kitchen reserves exactly the pinned framework default child environment', () => {
  assert.deepEqual([...decls.HOST_CHILD_ENV ?? []], CHILD_ENV_ALLOWLIST);
  const H = '/var/lib/agents/example', hex = (c, n) => c.repeat(n);
  const decl = names => ({
    schema: 'connectome.kitchen-agent/v1', name: 'example', user: 'agent', home: H,
    paths: { base: H + '/.local/share/connectome', root: H + '/.local/share/connectome/example', unit_dir: H + '/.config/systemd/user', secrets_file: H + '/.config/connectome-secrets/example.json' },
    inputs: { dir: H + '/inputs' },
    pins: {
      node: { version: '24.14.0', sha256: hex('1', 64) }, bun: { version: '1.4.4', input: 'bun', sha256: hex('2', 64) },
      cook: { commit: hex('3', 40), input: 'cook.bundle', sha256: hex('4', 64) }, host: { commit: hex('5', 40), input: 'host.bundle', sha256: hex('6', 64) },
      packages: { 'agent-framework': { name: '@animalabs/agent-framework', version: '0.34.0', commit: hex('8', 40), input: 'af.tgz', sha256: hex('9', 64) },
        chronicle: { name: '@scope/chronicle', version: '0.5.1', input: 'chronicle.tgz', sha256: hex('a', 64) } },
    },
    externals: { telegram: { commit: hex('7', 40), command: '/opt/okfy/venv/bin/python3', script: '/opt/okfy/okfy_stdio.py', sha256: hex('f', 64) } },
    connector_secrets: { telegram: { files: [{ secret: 'TELEGRAM_BOT_TOKEN', env: names.env }] }, mcpl: { token: names.token } },
    agent: { provider: 'mock', model: 'mock-model', recipe: { input: 'recipe.json', sha256: hex('b', 64) }, secrets: [] },
  });
  assert.doesNotThrow(() => readOpsDeclaration(JSON.stringify(decl({ env: 'TELEGRAM_BOT_TOKEN_FILE', token: 'MCPL_SERVER_TOKEN' }))));
  const refused = names => assert.throws(() => readOpsDeclaration(JSON.stringify(decl(names))), DeclError, JSON.stringify(names));
  for (const name of [...CHILD_ENV_ALLOWLIST, 'LC_ALL', 'LC_FIXTURE', 'AGENT_TIMEZONE', 'MCPL_AGENT_OVERLAY_FILE', 'ANTHROPIC_BASE_URL']) {
    refused({ env: name, token: 'MCPL_SERVER_TOKEN' });
    refused({ env: 'TELEGRAM_BOT_TOKEN_FILE', token: name });
  }
  // The names the stable unit unsets (UnsetEnvironment=) would come back through secrets.env, which the
  // launcher sources with `set -a` after systemd's filter: a token named BASHOPTS reached the Host. Reserved for every
  // secret and environment name (a token, a file's env and secret name, an agent secret), whatever the launch mode.
  for (const name of UNSET_NAMES) {
    refused({ env: name, token: 'MCPL_SERVER_TOKEN' });
    refused({ env: 'TELEGRAM_BOT_TOKEN_FILE', token: name });
    const file = decl({ env: 'TELEGRAM_BOT_TOKEN_FILE', token: 'MCPL_SERVER_TOKEN' });
    file.connector_secrets.telegram.files[0].secret = name;
    assert.throws(() => readOpsDeclaration(JSON.stringify(file)), /reserved secret name/u, name);
    const agent = decl({ env: 'TELEGRAM_BOT_TOKEN_FILE', token: 'MCPL_SERVER_TOKEN' });
    agent.connector_secrets = undefined; agent.agent.secrets = [name];
    assert.throws(() => readOpsDeclaration(JSON.stringify(agent)), /reserved secret name/u, name);
  }
});

test('connector routing: a recipe member whose key segments merely join to a declared path is still refused', () => {
  // One key that holds NUL characters where the declared path has segment boundaries, at the recipe's top level.
  const declared = ['mcpServers', 'telegram', 'env', NAMES.telegram.env];
  const w = fixture('nul-key', { extra: { [declared.join('\u0000')]: ref(NAMES.telegram.env) } });
  assert.ok(fs.readFileSync(w.objects['recipe.json'], 'utf8').includes('\\u0000'));
  const result = launch(w, ['plan']);
  assert.match(expect(result, 1, 'E_RECIPE').msg, /^the recipe (?:binds an environment variable|sets a field) named as a credential|^the recipe must be literal/u);
});

test('connector routing: verify --local compares each file path exactly and checks the files without reading them', () => {
  const w = fixture('local-check');
  const started = expect(prepareAndStart(w));
  const envFile = path.join(started.build_dir, 'secrets.env'), original = fs.readFileSync(envFile, 'utf8');
  const local = () => launch(w, ['verify', '--local']);
  const red = (result, name) => {
    const core = expect(result, 3, 'E_CHECK');
    assert.equal(core.checks.find(check => check.name === name)?.ok, false, name);
    clean(result.stdout + result.stderr, name);
  };
  expect(local());
  // Telegram's path changed to the terminal's file: the next Host start would hand Telegram the terminal credential.
  const telegram = secretFile(w, NAMES.telegram.env), terminal = secretFile(w, NAMES.terminal.env);
  fs.writeFileSync(envFile, original.replace(NAMES.telegram.env + '="' + telegram + '"', NAMES.telegram.env + '="' + terminal + '"'));
  assert.notEqual(fs.readFileSync(envFile, 'utf8'), original);
  red(local(), 'secrets.env');
  fs.writeFileSync(envFile, original);
  expect(local());
  // The files themselves: readable by others, a link, or in an open directory.
  fs.chmodSync(telegram, 0o644);
  red(local(), 'secret_files');
  fs.chmodSync(telegram, 0o600);
  const aside = telegram + '.aside';
  fs.renameSync(telegram, aside);
  fs.symlinkSync(aside, telegram);
  red(local(), 'secret_files');
  fs.unlinkSync(telegram);
  fs.renameSync(aside, telegram);
  expect(local());
  fs.chmodSync(path.dirname(telegram), 0o750);
  red(local(), 'secret_files');
  fs.chmodSync(path.dirname(telegram), 0o700);
  expect(local());
});

test('connector routing: start after remove of the same prepared release, and only proven files are reconciled', () => {
  const w = fixture('restart');
  expect(prepareAndStart(w));
  const files = STDIO.map(server => secretFile(w, w.names[server].env));
  expect(launch(w, ['remove']));
  // Retirement keeps the secret files (nothing proves each is still the engine's) and drops their identity record
  // (documented); the next start refuses them, and starts once the operator has deleted them.
  for (const file of files) assert.ok(fs.existsSync(file));
  expect(launch(w, ['start']), 1, 'E_ENGINE');
  fs.rmSync(path.dirname(files[0]), { recursive: true });
  expect(launch(w, ['start']));
  for (const [index, server] of STDIO.entries()) assert.equal(fs.readFileSync(files[index], 'utf8'), VALUES[server]);
  expect(launch(w, ['verify', '--local']));
  // While deployed, a file the deployed release does not name is never adopted, nor deleted.
  const stray = secretFile(w, 'STRAY_FIXTURE_FILE');
  fs.writeFileSync(stray, 'fixture-only stray bytes\n', { mode: 0o600 });
  const refused = launch(w, ['start']);
  expect(refused, 1, 'E_ENGINE');
  assert.ok(fs.existsSync(stray));
  fs.unlinkSync(stray);
  expect(launch(w, ['start']));
  expect(launch(w, ['verify', '--local']));
});

test('connector routing: a token server takes only the websocket transport and a url the runtime reads as one', () => {
  const refuse = (label, mcpl, message) => {
    const result = launch(fixture('transport-' + label, { servers: { ...recipeServers(NAMES), mcpl: { ...recipeServers(NAMES).mcpl, ...mcpl } } }), ['plan']);
    assert.match(expect(result, 1, 'E_RECIPE').msg, message, label);
  };
  const TRANSPORT = /^a token server takes only the websocket transport$/u;
  const URL_RULE = /^a token server needs a ws:\/\/ or wss:\/\/ url without user information$/u;
  refuse('stdio', { transport: 'stdio' }, TRANSPORT);
  refuse('http', { transport: 'http' }, TRANSPORT);
  // Port out of range: no URL the runtime can parse.
  refuse('port', { url: 'wss://mcpl.example.invalid:99999/mcpl' }, URL_RULE);
  // A backslash is a path separator to the WHATWG parser for ws: and wss:.
  refuse('backslash', { url: 'ws://mcpl.example.invalid\\@other.example.invalid/mcpl' }, URL_RULE);
  // No transport at all is the websocket one by the url.
  const { transport: _transport, ...implicit } = recipeServers(NAMES).mcpl;
  expect(launch(fixture('transport-implicit', { servers: { ...recipeServers(NAMES), mcpl: implicit } }), ['plan']));
});

test('connector routing: a Host server file that defines a recipe server fails closed', () => {
  const w = fixture('server-file');
  expect(launch(w, ['prepare']));
  fs.writeFileSync(w.paths.secrets_file, JSON.stringify(w.values) + '\n');
  const file = path.join(w.paths.store, 'mcpl-servers.json');
  // A same-id entry: the Host takes this server from the file, with the file's env and its inheritEnv.
  fs.writeFileSync(file, JSON.stringify({ mcplServers: { telegram: { command: OKFY.command, args: [OKFY.script], inheritEnv: true } } }) + '\n', { mode: 0o600 });
  const result = launch(w, ['start']);
  if (result.status === 0) assertIsolated(w);
  const core = expect(result, 3, 'E_CHECK');
  assert.deepEqual(core.checks.find(check => check.name === 'host.mcpl_servers'),
    { name: 'host.mcpl_servers', ok: false, detail: 'the Host server file defines a recipe server, which would replace its connector secret routing' });
  assert.deepEqual(reports(w), [], 'no connector started');
  // Not strict JSON: cannot be shown to define no recipe server.
  fs.writeFileSync(file, '{ // a comment\n "mcplServers": {} }\n');
  assert.equal(expect(launch(w, ['verify']), 3, 'E_CHECK').checks.find(check => check.name === 'host.mcpl_servers').ok, false);
  fs.unlinkSync(file);
  expect(launch(w, ['start']));
  assertIsolated(w);
  // Written after start: the local check before the next Host start refuses it too.
  fs.writeFileSync(file, JSON.stringify({ mcplServers: { mcpl: { command: '/bin/true' } } }) + '\n', { mode: 0o600 });
  assert.equal(expect(launch(w, ['verify', '--local']), 3, 'E_CHECK').checks.find(check => check.name === 'host.mcpl_servers').ok, false);
});

test('connector routing: a token named BASHOPTS is refused at plan, and a release prepared with it is refused before its secrets.env', () => {
  // The stable unit unsets BASHOPTS, but secrets.env gave it back to run.sh's bash and the Host.
  for (const name of ['BASHOPTS', 'SHELLOPTS']) {
    const w = fixture('unset-' + name.toLowerCase(), { names: { ...NAMES, mcpl: name }, stable: {} });
    assert.match(expect(launch(w, ['plan']), 2, 'E_DECL').msg, /reserved secret name/u);
  }
  // As one prepared before the rule: the declaration names the token BASHOPTS once the release exists.
  const w = fixture('unset-prepared', { stable: {} });
  const build = expect(launch(w, ['prepare'])).build_dir;
  fs.writeFileSync(w.decl, fs.readFileSync(w.decl, 'utf8').replace('{token: ' + NAMES.mcpl + '}', '{token: BASHOPTS}'));
  fs.writeFileSync(w.paths.secrets_file, JSON.stringify({ ...w.values, BASHOPTS: VALUES.mcpl }) + '\n');
  for (const verb of ['start', 'update', 'verify']) assert.match(expect(launch(w, [verb]), 2, 'E_DECL').msg, /reserved secret name/u, verb);
  assert.equal(fs.existsSync(path.join(build, 'secrets.env')), false, 'no secrets.env written');
  assert.equal(fs.existsSync(path.join(w.root, 'current')), false, 'nothing activated');
  assert.deepEqual(reports(w), [], 'no connector or Host started');
});

test('connector routing: a started deployment whose declaration names BASHOPTS is removed with that declaration; the unit goes', () => {
  // The reservation refuses activation only, never retirement. A deployment an earlier Kitchen release installed with a
  // token named BASHOPTS is retired with its unchanged declaration; prepare and start of it stay refused.
  const w = fixture('unset-remove', { stable: {} });
  expect(prepareAndStart(w));
  fs.writeFileSync(w.decl, fs.readFileSync(w.decl, 'utf8').replace('{token: ' + NAMES.mcpl + '}', '{token: BASHOPTS}'));
  fs.writeFileSync(w.paths.secrets_file, JSON.stringify({ ...w.values, BASHOPTS: VALUES.mcpl }) + '\n');
  for (const verb of ['prepare', 'start']) assert.match(expect(launch(w, [verb]), 2, 'E_DECL').msg, /reserved secret name/u, verb);
  const unit = path.join(w.paths.unit_dir, 'connectome-kitchen-e2e.service');
  assert.ok(fs.existsSync(unit), 'installed');
  expect(launch(w, ['remove']));
  for (const file of [unit, path.join(w.paths.unit_dir, 'default.target.wants', 'connectome-kitchen-e2e.service'), path.join(w.root, 'launch')])
    assert.equal(fs.existsSync(file), false, file);
  // Only the names the stable unit unsets are let through to retirement; another reserved name is still refused.
  fs.writeFileSync(w.decl, fs.readFileSync(w.decl, 'utf8').replace('{token: BASHOPTS}', '{token: IFS}'));
  assert.match(expect(launch(w, ['remove']), 2, 'E_DECL').msg, /reserved secret name/u);
});
