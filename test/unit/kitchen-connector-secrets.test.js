// Per-connector secret files and a launch-time MCPL token through the Kitchen CLI declaration (`connector_secrets`).
// Dummy values only: nothing here is a credential.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { credential_shaped } from '../../dist/lock.js';
import { OKFY, bindRecipe, kitchen, privateScratch, repinRecipe, sha256, sha256File, world } from '../kitchen/world.mjs';

const root = privateScratch('connector-secrets');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const node = process.execPath, driver = path.resolve('test/kitchen/driver.mjs');

const DUMMY = {
  TELEGRAM_BOT_TOKEN: 'fixture-only telegram dummy apron 7731',
  TERMINAL_SESSION_TOKEN: 'fixture-only terminal dummy ladle 4412',
  ZULIPRC_CONTENT: '[api]\nemail=fixture-bot@example.invalid\nsite=https://zulip.example.invalid\nnote=fixture-only zulip dummy whisk 5590\n',
  MCPL_SERVER_TOKEN: 'fixture-only mcpl dummy colander 2268',
};
const FILES = [
  ['telegram', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_BOT_TOKEN_FILE'],
  ['terminal', 'TERMINAL_SESSION_TOKEN', 'SESSION_SERVER_TOKEN_FILE'],
  ['zulip', 'ZULIPRC_CONTENT', 'ZULIP_RC_PATH'],
];
const MCPL = 'mcpl';
const ref = name => '${' + name + '}';
const canaries = Object.values(DUMMY).flatMap(value => [value, JSON.stringify(value).slice(1, -1),
  ...value.split('\n').filter(line => line.includes('fixture-only'))]);
const clean = (bytes, label) => {
  for (const value of canaries) assert.ok(!Buffer.from(bytes).includes(value), 'a dummy value leaked into ' + label);
};
const launch = (w, args, options = {}) => kitchen(w, node, [...args, '--decl', w.decl], { driver, ...options });
const expect = (result, status = 0, code = undefined) => {
  assert.equal(result.status, status, (result.stdout || result.stderr).slice(0, 2500));
  if (code) assert.equal(result.receipt.core.error_code, code);
  return result.receipt.core;
};
const NAMED_ENV = /^the recipe binds an environment variable named as a credential/u;
const NAMED_FIELD = /^the recipe sets a field named as a credential/u;
const refuse = (w, message) => {
  const result = launch(w, ['plan']);
  assert.match(expect(result, 1, 'E_RECIPE').msg, message);
  clean(result.stdout + result.stderr, w.scratch);
};
const secretFile = (w, env) => path.join(w.root, 'state', 'secret-files', env);

const baseRecipe = () => ({
  telegram: { command: OKFY.command, args: [OKFY.script], source: { external: true }, env: { TELEGRAM_BOT_TOKEN_FILE: ref('TELEGRAM_BOT_TOKEN_FILE') } },
  terminal: { command: OKFY.command, args: [OKFY.script], source: { external: true }, env: { SESSION_SERVER_TOKEN_FILE: ref('SESSION_SERVER_TOKEN_FILE'), TERM_LABEL: 'desk' } },
  zulip: { command: OKFY.command, args: [OKFY.script], source: { external: true }, env: { ZULIP_RC_PATH: ref('ZULIP_RC_PATH') } },
  [MCPL]: { url: 'ws://mcpl.example.invalid:18765/mcpl', transport: 'websocket', token: ref('MCPL_SERVER_TOKEN'), tokenTransport: 'header', toolPrefix: 'mcpl' },
});
const baseSecrets = () => ({
  telegram: { files: [{ secret: 'TELEGRAM_BOT_TOKEN', env: 'TELEGRAM_BOT_TOKEN_FILE' }] },
  terminal: { files: [{ secret: 'TERMINAL_SESSION_TOKEN', env: 'SESSION_SERVER_TOKEN_FILE' }] },
  zulip: { files: [{ secret: 'ZULIPRC_CONTENT', env: 'ZULIP_RC_PATH' }] },
  [MCPL]: { token: 'MCPL_SERVER_TOKEN' },
});

/**
 * A plain mock agent with three stdio connectors and one websocket MCPL server. `servers` and `secrets` replace the
 * recipe's mcpServers and the declaration's connector_secrets (null omits the block).
 */
function fixture(label, { servers = baseRecipe(), secrets = baseSecrets(), externals = ['telegram', 'terminal', 'zulip'] } = {}) {
  const scratch = path.join(root, label);
  // The stand-in Host checks the delivered environment by digest: the MCPL token directly, the others as file paths.
  const name = 'kitchen-e2e', rootDir = path.join(scratch, 'home/.local/share/connectome', name);
  const extraSlotDigests = { MCPL_SERVER_TOKEN: sha256(DUMMY.MCPL_SERVER_TOKEN) };
  for (const [, , env] of FILES) extraSlotDigests[env] = sha256(path.join(rootDir, 'state', 'secret-files', env));
  const w = world({ scratch, node, account: os.userInfo().username, plain: true, extraSlotDigests });
  bindRecipe(w, true);
  const recipe = JSON.parse(fs.readFileSync(w.objects['recipe.json'], 'utf8'));
  if (servers) recipe.mcpServers = servers;
  repinRecipe(w, JSON.stringify(recipe));
  const lines = [];
  if (externals.length) {
    lines.push('externals:');
    for (const server of externals)
      lines.push('  ' + server + ': {commit: ' + 'e'.repeat(39) + '4' + ', command: ' + OKFY.command + ', script: ' + OKFY.script + ', sha256: ' + sha256File(OKFY.script) + '}');
  }
  if (secrets) {
    lines.push('connector_secrets:');
    for (const [server, entry] of Object.entries(secrets)) {
      const fields = Object.entries(entry).map(([key, value]) => key + ': ' + (Array.isArray(value)
        ? '[' + value.map(record => '{' + Object.entries(record).map(([k, v]) => k + ': ' + JSON.stringify(v)).join(', ') + '}').join(', ') + ']'
        : JSON.stringify(value)));
      lines.push('  ' + server + ': {' + fields.join(', ') + '}');
    }
  }
  fs.appendFileSync(w.decl, lines.join('\n') + '\n');
  assert.equal(w.root, rootDir);
  return w;
}

test('connector secrets: Telegram, terminal and Zulip files plus a websocket MCPL token plan, prepare, verify and start', () => {
  for (const value of Object.values(DUMMY)) assert.equal(credential_shaped(value), false);
  const w = fixture('accept');
  const outputs = [];
  const run = (args, options) => { const result = launch(w, args, options); outputs.push(result.stdout, result.stderr); return result; };
  const plan = expect(run(['plan']));
  assert.equal(plan.secrets_file.values, 'invalid');
  const prepared = expect(run(['prepare']));
  assert.equal(prepared.secrets_file.values, 'descriptor_required');
  fs.writeFileSync(w.paths.secrets_file, JSON.stringify(DUMMY) + '\n');
  const verified = expect(run(['verify']));
  assert.equal(verified.secrets_file.values, 'file');
  const started = expect(run(['start']));
  assert.equal(started.secrets_file.values, 'file');
  expect(run(['verify', '--local']));

  // Each selected connector's file: present, regular, single-link, 0600, agent-owned, the dummy bytes exactly.
  for (const [, secret, env] of FILES) {
    const file = secretFile(w, env), info = fs.lstatSync(file);
    assert.ok(info.isFile());
    assert.equal(info.mode & 0o777, 0o600);
    assert.equal(info.uid, process.geteuid());
    assert.equal(info.nlink, 1);
    assert.equal(fs.readFileSync(file, 'utf8'), DUMMY[secret]);
  }
  assert.deepEqual(fs.readdirSync(path.dirname(secretFile(w, 'X'))).sort(), FILES.map(([, , env]) => env).sort());
  assert.equal(fs.statSync(path.dirname(secretFile(w, 'X'))).mode & 0o777, 0o700);

  // secrets.env: the MCPL token directly, the file-bound names as paths only; no file-bound value, no other name.
  const envFile = path.join(started.build_dir, 'secrets.env');
  const envText = fs.readFileSync(envFile, 'utf8');
  const names = envText.trim().split('\n').map(line => line.slice(0, line.indexOf('='))).sort();
  assert.deepEqual(names, ['MCPL_SERVER_TOKEN', 'SESSION_SERVER_TOKEN_FILE', 'TELEGRAM_BOT_TOKEN_FILE', 'ZULIP_RC_PATH']);
  for (const [, , env] of FILES) assert.ok(envText.includes(env + '="' + secretFile(w, env) + '"\n'));
  for (const secret of ['TELEGRAM_BOT_TOKEN', 'TERMINAL_SESSION_TOKEN', 'ZULIPRC_CONTENT']) assert.ok(!envText.includes(secret + '='));

  // The stand-in Host saw every slot (it exits non-zero on a digest mismatch).
  const journal = fs.readFileSync(path.join(w.tools, 'fake-systemd', w.unit + '.journal'), 'utf8');
  assert.ok(!journal.includes('additional credential slot not delivered'));

  // Canary: receipts, logs, the recipe, the lock, the engine request and every other file hold names and paths only.
  for (const output of outputs) clean(output, 'stdout/stderr');
  const holders = new Set([w.paths.secrets_file, envFile, ...FILES.map(([, , env]) => secretFile(w, env))]);
  const lock = path.join(started.build_dir, 'connectome.lock');
  assert.ok(fs.existsSync(lock));
  const recipeText = fs.readFileSync(w.objects['recipe.json'], 'utf8');
  assert.ok(recipeText.includes(ref('MCPL_SERVER_TOKEN')) && recipeText.includes(ref('TELEGRAM_BOT_TOKEN_FILE')));
  const lockText = fs.readFileSync(lock, 'utf8');
  for (const name of ['MCPL_SERVER_TOKEN', 'TELEGRAM_BOT_TOKEN_FILE']) assert.ok(lockText.includes(name), 'the lock names ' + name);
  let swept = 0;
  (function visit(dir) {
    for (const leaf of fs.readdirSync(dir)) {
      const file = path.join(dir, leaf), info = fs.lstatSync(file);
      if (info.isDirectory()) visit(file);
      else if (info.isFile() && !holders.has(file)) { clean(fs.readFileSync(file), path.relative(w.scratch, file)); swept++; }
    }
  })(w.scratch);
  assert.ok(swept > 20);
  const deployment = JSON.parse(fs.readFileSync(path.join(started.build_dir, 'deployment.json'), 'utf8'));
  assert.deepEqual(deployment.config.secret_files, FILES.map(([, secret, env]) => ({ secret, env })));
  assert.deepEqual(deployment.config.required_secrets, ['MCPL_SERVER_TOKEN']);
});

test('connector secrets: undeclared credential-named env names and fields stay refused', () => {
  const cases = {
    // No connector_secrets at all: the recipe's credential-named env and token are refused as before.
    'no-declaration': [{ secrets: null }, NAMED_ENV],
    // A credential-named env the declaration does not bind, beside a declared one.
    'undeclared-env': [{ servers: { ...baseRecipe(), telegram: { ...baseRecipe().telegram, env: { TELEGRAM_BOT_TOKEN_FILE: ref('TELEGRAM_BOT_TOKEN_FILE'), OTHER_API_TOKEN: ref('OTHER_API_TOKEN') } } } }, NAMED_ENV],
    // A declared env name used by a server it is not bound to.
    'other-server': [{ servers: { ...baseRecipe(), terminal: { ...baseRecipe().terminal, env: { ...baseRecipe().terminal.env, TELEGRAM_BOT_TOKEN_FILE: ref('TELEGRAM_BOT_TOKEN_FILE') } } } }, NAMED_ENV],
    // The bound env must hold exactly its own reference, not a literal path or another name.
    'literal-path': [{ servers: { ...baseRecipe(), telegram: { ...baseRecipe().telegram, env: { TELEGRAM_BOT_TOKEN_FILE: '/tmp/token-file' } } } }, NAMED_ENV],
    'other-reference': [{ servers: { ...baseRecipe(), telegram: { ...baseRecipe().telegram, env: { TELEGRAM_BOT_TOKEN_FILE: ref('ZULIP_RC_PATH') } } } }, NAMED_ENV],
    // An interpolation placeholder anywhere else.
    // No server may take the whole Host environment (and with it the token and the other connectors' paths).
    'inherit': [{ servers: { ...baseRecipe(), zulip: { ...baseRecipe().zulip, inheritEnv: true } } },
      /^with connector secrets declared, no recipe server may inherit the Host environment$/u],
    'placeholder-elsewhere': [{ servers: { ...baseRecipe(), terminal: { ...baseRecipe().terminal, env: { ...baseRecipe().terminal.env, TERM_LABEL: ref('HOME') } } } },
      /^the recipe must be literal: no interpolation placeholders$/u],
  };
  for (const [label, [options, message]] of Object.entries(cases)) refuse(fixture('refuse-' + label, options), message);
});

test('connector secrets: a literal or mismatched MCPL token is refused', () => {
  for (const [label, token] of [['literal', DUMMY.MCPL_SERVER_TOKEN], ['other-name', ref('OTHER_SERVER_TOKEN')], ['embedded', 'Bearer ' + ref('MCPL_SERVER_TOKEN')]]) {
    refuse(fixture('token-' + label, { servers: { ...baseRecipe(), [MCPL]: { ...baseRecipe()[MCPL], token } } }), NAMED_FIELD);
  }
  // A token server must be a websocket url server, not a stdio command.
  const stdio = fixture('token-stdio', { servers: { ...baseRecipe(), [MCPL]: { command: OKFY.command, args: [OKFY.script], token: ref('MCPL_SERVER_TOKEN') } } });
  refuse(stdio, /^a token server is a websocket url server: no command, args, env or source$/u);
  // An undeclared websocket server is still not part of a kitchen recipe.
  const { [MCPL]: _token, ...rest } = baseSecrets();
  refuse(fixture('token-undeclared', { secrets: rest }), NAMED_FIELD);
});

test('connector secrets: a binding for an unselected or unreferencing connector is refused', () => {
  // The bound env name is not referenced by its server's recipe env.
  const unreferenced = baseRecipe();
  delete unreferenced.zulip.env;
  refuse(fixture('unreferenced', { servers: unreferenced }), /^a declared connector secret file must be referenced by its server env$/u);
  // A server the recipe does not select: an external-less file binding is a declaration error.
  assert.match(expect(launch(fixture('unselected-file', { secrets: { ...baseSecrets(), slack: { files: [{ secret: 'SLACK_BOT_TOKEN', env: 'SLACK_BOT_TOKEN_FILE' }] } } }), ['plan']), 2, 'E_DECL').msg,
    /connector_secrets\.slack\.files: secret files go only to a declared external server/u);
  // A token for a server the recipe does not name.
  const { [MCPL]: _server, ...noMcpl } = baseRecipe();
  refuse(fixture('unselected-token', { servers: noMcpl }), /^the recipe must name exactly the declared external and token servers$/u);
});

test('connector secrets: declaration rules', () => {
  const cases = {
    'reserved-env': { telegram: { files: [{ secret: 'TELEGRAM_BOT_TOKEN', env: 'PATH' }] } },
    'reserved-secret': { telegram: { files: [{ secret: 'NODE_OPTIONS', env: 'TELEGRAM_BOT_TOKEN_FILE' }] } },
    'open-record': { telegram: { files: [{ secret: 'TELEGRAM_BOT_TOKEN', env: 'TELEGRAM_BOT_TOKEN_FILE', mode: '0644' }] } },
    'duplicate-env': { ...baseSecrets(), terminal: { files: [{ secret: 'TERMINAL_SESSION_TOKEN', env: 'TELEGRAM_BOT_TOKEN_FILE' }] } },
    'duplicate-secret': { ...baseSecrets(), terminal: { files: [{ secret: 'TELEGRAM_BOT_TOKEN', env: 'SESSION_SERVER_TOKEN_FILE' }] } },
    'env-is-secret': { ...baseSecrets(), terminal: { files: [{ secret: 'TERMINAL_SESSION_TOKEN', env: 'MCPL_SERVER_TOKEN' }] } },
    'empty': { ...baseSecrets(), zulip: {} },
    'token-on-external': { ...baseSecrets(), telegram: { token: 'TELEGRAM_BOT_TOKEN' } },
    'literal-token': { ...baseSecrets(), [MCPL]: { token: DUMMY.MCPL_SERVER_TOKEN } },
  };
  for (const [index, [label, secrets]] of Object.entries(cases).entries()) {
    // Scratch paths stay neutral: a path that reads like a credential is refused on its own.
    const result = launch(fixture('decl-' + index, { secrets }), ['plan']);
    const refused = expect(result, 2, 'E_DECL').msg;
    assert.match(refused, label === 'open-record' ? /^resolved: an unknown key \(the schema is closed\)$/u : /^resolved: connector_secrets\b/u, label + ': ' + refused);
    clean(result.stdout + result.stderr, label);
  }
  // A connector secret name that is also a provider secret is ambiguous.
  const w = fixture('decl-overlap');
  fs.writeFileSync(w.decl, fs.readFileSync(w.decl, 'utf8').replace('provider: mock', 'provider: anthropic').replace(/^  secrets: \[\]$/mu, '  secrets: [MCPL_SERVER_TOKEN]'));
  assert.match(expect(launch(w, ['plan']), 2, 'E_DECL').msg, /^resolved: connector_secrets: /u);
});

test('connector secrets: the secrets file needs every connector name, and a single-line rule stays for direct names', () => {
  const w = fixture('names');
  expect(launch(w, ['prepare']));
  const { TELEGRAM_BOT_TOKEN: _omitted, ...missing } = DUMMY;
  fs.writeFileSync(w.paths.secrets_file, JSON.stringify(missing));
  const red = expect(launch(w, ['verify']), 3, 'E_CHECK').secrets_file;
  assert.equal(red.values, 'invalid');
  assert.equal(red.detail, 'names');
  fs.writeFileSync(w.paths.secrets_file, JSON.stringify({ ...DUMMY, MCPL_SERVER_TOKEN: 'fixture-only\nsplit mcpl dummy' }));
  assert.equal(expect(launch(w, ['verify']), 3, 'E_CHECK').secrets_file.detail, 'value');
  fs.writeFileSync(w.paths.secrets_file, JSON.stringify(DUMMY));
  assert.equal(expect(launch(w, ['verify'])).secrets_file.values, 'file');
});
