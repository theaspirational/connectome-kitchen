// Connector secrets, the third review: the selected provider route must not change with what is bound (the Codex
// Gate), the Gate's base URL is a route address and not a place for a credential, a token server's token goes only
// in a header, and a file at a managed name is never adopted on the strength of reusable metadata. Fixture:
// test/kitchen/connector-fixture.mjs. Dummy values only: nothing here is a credential.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DeclError, readOpsDeclaration } from '../../dist/kitchen/decl.js';
import { NAMES, STDIO, VALUES, clean, connectorFixtures, expect, recipeServers } from '../kitchen/connector-fixture.mjs';
import { privateScratch } from '../kitchen/world.mjs';

const root = privateScratch('connector-selection');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const { launch, fixture, reports, prepareAndStart } = connectorFixtures(root);

const H = '/var/lib/agents/example', hex = (c, n) => c.repeat(n);
const PINS = {
  node: { version: '24.14.0', sha256: hex('1', 64) }, bun: { version: '1.4.4', input: 'bun', sha256: hex('2', 64) },
  cook: { commit: hex('3', 40), input: 'cook.bundle', sha256: hex('4', 64) }, host: { commit: hex('5', 40), input: 'host.bundle', sha256: hex('6', 64) },
  packages: { 'agent-framework': { name: '@animalabs/agent-framework', version: '0.34.0', commit: hex('8', 40), input: 'af.tgz', sha256: hex('9', 64) },
    chronicle: { name: '@scope/chronicle', version: '0.5.1', input: 'chronicle.tgz', sha256: hex('a', 64) } },
};
const EXTERNALS = { telegram: { commit: hex('7', 40), command: '/opt/okfy/venv/bin/python3', script: '/opt/okfy/okfy_stdio.py', sha256: hex('f', 64) } };
const INSTANCE = {
  schema: 'connectome.kitchen-agent/v1', name: 'example', user: 'agent', home: H,
  paths: { base: H + '/.local/share/connectome', root: H + '/.local/share/connectome/example', unit_dir: H + '/.config/systemd/user', secrets_file: H + '/.config/connectome-secrets/example.json' },
  inputs: { dir: H + '/inputs' },
};
const RECIPE = { input: 'recipe.json', sha256: hex('b', 64) };
const CONNECTORS = { telegram: { files: [{ secret: 'TELEGRAM_BOT_TOKEN', env: 'TELEGRAM_BOT_TOKEN_FILE' }] }, mcpl: { token: 'MCPL_SERVER_TOKEN' } };
const standalone = ({ secrets, connectors = CONNECTORS, clis = false }) => JSON.stringify({ ...INSTANCE, pins: PINS, externals: EXTERNALS,
  ...(connectors && { connector_secrets: connectors }), ...(clis && { agent_clis: { codex: { source: 'system' } } }),
  agent: { provider: 'openai-codex', model: 'codex-example', recipe: RECIPE, secrets } });

const GATE = { CODEX_GATE_TOKEN: 'fixture-only gate dummy kettle 6101', CODEX_BASE_URL: 'https://gate.example.invalid/codex' };
const gateFixture = (label, values = GATE) => fixture(label, { agent: { provider: 'openai-codex', secrets: values }, inventory: Object.keys(GATE) });
/** Prepare, then bind `values` (merged over the fixture's) in the operator's secrets file. */
const bound = (w, values) => {
  expect(launch(w, ['prepare']));
  fs.writeFileSync(w.paths.secrets_file, JSON.stringify({ ...w.values, ...values }) + '\n');
};
const hostRan = w => reports(w).length > 0;

// --- 1. The Codex Gate: selected by what the pinned Host reads, never by a declared name alone. ---

test('gate selection: beside connector secrets, the Gate takes CODEX_GATE_TOKEN and CODEX_BASE_URL together', () => {
  const pair = /agent\.secrets: with connector secrets declared, the Codex Gate takes CODEX_GATE_TOKEN and CODEX_BASE_URL together/u;
  assert.doesNotThrow(() => readOpsDeclaration(standalone({ secrets: ['CODEX_GATE_TOKEN', 'CODEX_BASE_URL'] })));
  for (const secrets of [['CODEX_GATE_TOKEN'], ['CODEX_BASE_URL']])
    for (const clis of [false, true])
      assert.throws(() => readOpsDeclaration(standalone({ secrets, clis })), error => error instanceof DeclError && pair.test(error.message), secrets.join() + (clis ? ' with a CLI policy' : ''));
  // Without connector secrets, the agent route is unchanged.
  assert.doesNotThrow(() => readOpsDeclaration(standalone({ secrets: ['CODEX_GATE_TOKEN'], connectors: null })));
});

test('gate selection: a Gate value the pinned Host reads as absent is refused before the Host, value-free', () => {
  // Each is a usable secret value (eight bytes or more, one line) that `trim()` empties: the pinned codexGateAuth would
  // return undefined for the token (the Host then starts the local Codex login) or throw for the base URL.
  const blanks = { spaces: ' '.repeat(8), tabs: '\t \t \t \t ', nbsp: ' '.repeat(4), ideographic: '　'.repeat(3) };
  for (const name of Object.keys(GATE)) {
    for (const [label, blank] of Object.entries(blanks)) {
      const w = gateFixture('gate-blank-' + name.toLowerCase() + '-' + label);
      bound(w, { [name]: blank });
      for (const verb of ['plan', 'prepare', 'start']) {
        const result = launch(w, [verb]);
        assert.notEqual(result.status, 0, name + ' ' + label + ' ' + verb);
        assert.match(JSON.stringify(result.receipt.core), /route/u, name + ' ' + label + ' ' + verb + ' names the route rule');
        clean(result.stdout + result.stderr, verb, Object.values(GATE));
      }
      assert.equal(hostRan(w), false, name + ' ' + label + ': no Host started');
    }
  }
  // Control: the Gate pair as bound starts, and the stand-in Host checks both arrived (by digest) and present.
  const w = gateFixture('gate-control');
  bound(w, {});
  expect(launch(w, ['start']));
  assert.equal(hostRan(w), true);
  expect(launch(w, ['verify', '--local']));
});

test('gate selection: the installed environment check (verify --local, every unit start) refuses a blank Gate value', () => {
  const w = gateFixture('gate-installed');
  bound(w, {});
  const started = expect(launch(w, ['start']));
  const envFile = path.join(started.build_dir, 'secrets.env'), original = fs.readFileSync(envFile, 'utf8');
  for (const name of Object.keys(GATE)) {
    assert.ok(original.includes(name + '="' + GATE[name] + '"'), name);
    fs.writeFileSync(envFile, original.replace(name + '="' + GATE[name] + '"', name + '="' + ' '.repeat(12) + '"'));
    const local = launch(w, ['verify', '--local']);
    const core = expect(local, 3, 'E_CHECK');
    assert.equal(core.checks.find(check => check.name === 'secrets.env')?.ok, false, name);
    clean(local.stdout + local.stderr, name, Object.values(GATE));
  }
  fs.writeFileSync(envFile, original);
  expect(launch(w, ['verify', '--local']));
});

// --- 2. CODEX_BASE_URL: a route address, which Host diagnostics may show whole, never a carrier of a credential. ---

test('gate base URL: userinfo, a query, a fragment or anything but an http(s) address is refused, value-free', () => {
  const refused = {
    userinfo: 'https://fixture-user:fixture-pass@gate.example.invalid/codex', user: 'https://fixture-user@gate.example.invalid/codex',
    query: 'https://gate.example.invalid/codex?key=fixture-query', 'empty-query': 'https://gate.example.invalid/codex?',
    fragment: 'https://gate.example.invalid/codex#fixture-fragment', 'empty-fragment': 'https://gate.example.invalid/codex#',
    relative: 'gate.example.invalid/codex', scheme: 'ftp://gate.example.invalid/codex', space: 'https://gate.example.invalid/co dex',
    backslash: 'https://gate.example.invalid\\@other.example.invalid/codex', padded: ' https://gate.example.invalid/codex ',
  };
  for (const [label, url] of Object.entries(refused)) {
    const w = gateFixture('base-url-' + label);
    bound(w, { CODEX_BASE_URL: url });
    for (const verb of ['plan', 'start']) {
      const result = launch(w, [verb]);
      assert.equal(expect(result, 2, 'E_SECRETS').msg, 'route', label + ' ' + verb);
      clean(result.stdout + result.stderr, label, [url, url.trim(), 'fixture-pass', 'fixture-query', 'fixture-fragment']);
    }
    assert.equal(hostRan(w), false, label + ': no Host started');
  }
  // Controls: a plain https address with a path, and a loopback http one with a port.
  for (const [label, url] of [['https', 'https://gate.example.invalid/codex'], ['loopback', 'http://localhost:18080/codex']]) {
    const w = gateFixture('base-url-ok-' + label, { ...GATE, CODEX_BASE_URL: url });
    bound(w, {});
    expect(launch(w, ['start']));
  }
});

test('gate base URL: the installed environment check refuses a base URL that carries a query', () => {
  const w = gateFixture('base-url-installed');
  bound(w, {});
  const started = expect(launch(w, ['start']));
  const envFile = path.join(started.build_dir, 'secrets.env'), original = fs.readFileSync(envFile, 'utf8');
  const line = 'CODEX_BASE_URL="' + GATE.CODEX_BASE_URL + '"';
  assert.ok(original.includes(line));
  fs.writeFileSync(envFile, original.replace(line, 'CODEX_BASE_URL="' + GATE.CODEX_BASE_URL + '?key=fixture-query"'));
  const local = launch(w, ['verify', '--local']);
  assert.equal(expect(local, 3, 'E_CHECK').checks.find(check => check.name === 'secrets.env')?.ok, false);
  clean(local.stdout + local.stderr, 'verify --local', ['fixture-query']);
  fs.writeFileSync(envFile, original);
  expect(launch(w, ['verify', '--local']));
});

// --- 3. A token server's token goes in a header, never in the url, under the pinned framework's dial. ---

test('token transport: the effective mode must be header; any other mode, or one the framework refuses, is refused value-free', () => {
  const rule = /^a token server sends its token as a header only, so it needs tokenTransport header and a url without a token parameter$/u;
  const base = recipeServers(NAMES).mcpl;
  const { tokenTransport: _mode, ...absent } = base;
  const cases = {
    // agent-framework aa134e75 src/mcpl/protocol-family.ts:805-811 and src/mcpl/transport.ts:975-978: absent, null
    // and 'query' put the token in the url's `token` parameter.
    absent, null: { ...base, tokenTransport: null }, query: { ...base, tokenTransport: 'query' },
    // Neither mode: the framework refuses it.
    false: { ...base, tokenTransport: false }, empty: { ...base, tokenTransport: '' }, capital: { ...base, tokenTransport: 'Header' },
    other: { ...base, tokenTransport: 'fixture-mode-word' }, number: { ...base, tokenTransport: 1 }, object: { ...base, tokenTransport: {} },
    // Header mode with a url `token` parameter of its own: the framework refuses it. Such a url is also a
    // credential-shaped recipe value, which the recipe scan refuses first (the transport rule checks it again).
    'url-token': { ...base, url: 'ws://mcpl.example.invalid:18765/mcpl?token=fixture-url-word' },
    'url-token-empty': { ...base, url: 'ws://mcpl.example.invalid:18765/mcpl?room=desk&token=' },
  };
  for (const [label, mcpl] of Object.entries(cases)) {
    const result = launch(fixture('transport-mode-' + label, { servers: { ...recipeServers(NAMES), mcpl } }), ['plan']);
    const msg = expect(result, 1, 'E_RECIPE').msg;
    if (label.startsWith('url-token')) assert.equal(msg, 'the recipe holds a credential-shaped value: tokens never belong in a recipe');
    else assert.match(msg, rule, label);
    clean(result.stdout + result.stderr, label, ['fixture-mode-word', 'fixture-url-word']);
  }
  // Control: header mode, and an unrelated query parameter.
  expect(launch(fixture('transport-mode-header'), ['plan']));
  expect(launch(fixture('transport-mode-query-param', { servers: { ...recipeServers(NAMES), mcpl: { ...base, url: base.url + '?room=desk' } } }), ['plan']));
});

test('token transport: a token value a header cannot carry as configured is refused before the Host, value-free', () => {
  // agent-framework aa134e75 src/mcpl/protocol-family.ts:717-722, :833-835: printable ASCII, no space at either end.
  for (const [label, value] of [['leading', ' fixture-only token 7101'], ['trailing', 'fixture-only token 7102 '],
    ['non-ascii', 'fixture-only tökén 7103'], ['tab', 'fixture-only\ttoken 7104']]) {
    const w = fixture('token-value-' + label);
    bound(w, { [NAMES.mcpl]: value });
    for (const verb of ['plan', 'start']) {
      const result = launch(w, [verb]);
      assert.equal(expect(result, 2, 'E_SECRETS').msg, 'route', label + ' ' + verb);
      clean(result.stdout + result.stderr, label, [value, value.trim()]);
    }
    assert.equal(hostRan(w), false, label + ': no Host started');
  }
});

// --- 4. Secret files: never adopted on reusable metadata; remove keeps them, and the next start refuses them. ---

const secretDir = w => path.join(w.root, 'state', 'secret-files');
const identityRecord = w => path.join(w.root, 'state', 'secret-files.identity.json');
const leaves = w => fs.existsSync(secretDir(w)) ? Object.fromEntries(fs.readdirSync(secretDir(w)).sort().map(name => [name, fs.readFileSync(path.join(secretDir(w), name), 'utf8')])) : {};
const KEPT = /^connector secret files are present that no deployed release proves the engine wrote \(remove keeps them\); inspect and delete them under the state directory's secret-files, then start again; not repaired$/u;

test('remove keeps the secret files and drops their identity record; the next start refuses them until the operator deletes them', () => {
  const w = fixture('remove-keeps');
  expect(prepareAndStart(w));
  const before = leaves(w);
  assert.deepEqual(Object.keys(before), STDIO.map(server => NAMES[server].env).sort());
  assert.ok(fs.existsSync(identityRecord(w)));
  const removed = expect(launch(w, ['remove']));
  assert.equal(removed.retained.secret_files, secretDir(w));
  assert.deepEqual(leaves(w), before, 'remove deletes no secret file');
  assert.equal(fs.existsSync(identityRecord(w)), false, 'nothing retains authority over the managed names');
  const started = reports(w).length;
  assert.match(expect(launch(w, ['plan']), 1, 'E_ENGINE').msg, KEPT, 'plan says what start will refuse');
  const refused = launch(w, ['start']);
  assert.match(expect(refused, 1, 'E_ENGINE').msg, KEPT);
  clean(refused.stdout + refused.stderr, 'the refusal');
  assert.deepEqual(leaves(w), before, 'start overwrites and deletes nothing');
  assert.equal(reports(w).length, started, 'no Host started');
  // The documented manual step: inspect, then delete the files; the next start writes them from the secrets source.
  fs.rmSync(secretDir(w), { recursive: true });
  expect(launch(w, ['start']));
  for (const server of STDIO) assert.equal(leaves(w)[NAMES[server].env], VALUES[server]);
  expect(launch(w, ['verify', '--local']));
});

test('an operator file at a managed name survives remove and the following start, and a start while deployed', () => {
  const w = fixture('operator-file');
  expect(prepareAndStart(w));
  const dest = path.join(secretDir(w), NAMES.terminal.env), operator = 'independently created private fixture\n';
  // Unlinked and created again at the same name, as fast as a process can (the inode may be reused).
  fs.unlinkSync(dest);
  fs.writeFileSync(dest, operator, { mode: 0o600, flag: 'wx' });
  const deployed = launch(w, ['start']);
  expect(deployed, 1, 'E_ENGINE');
  assert.equal(fs.readFileSync(dest, 'utf8'), operator, 'a start while deployed does not overwrite it');
  expect(launch(w, ['remove']));
  assert.equal(fs.readFileSync(dest, 'utf8'), operator, 'remove keeps it');
  const after = launch(w, ['start']);
  assert.match(expect(after, 1, 'E_ENGINE').msg, KEPT);
  assert.equal(fs.readFileSync(dest, 'utf8'), operator, 'the next start does not overwrite it');
  for (const server of ['telegram', 'zulip']) assert.equal(leaves(w)[NAMES[server].env], VALUES[server], server + ' kept as it was');
});

test('within an activation the engine still rotates and rolls back its own files', () => {
  const key = 'fixture-only provider dummy 8101';
  const w = fixture('rotate', { agent: { provider: 'anthropic', key, secrets: {} } });
  // A first start that fails its Host check: the files this activation wrote are removed again, and nothing is kept.
  expect(launch(w, ['prepare']));
  fs.writeFileSync(w.paths.secrets_file, JSON.stringify({ ...w.values, ANTHROPIC_API_KEY: 'fixture-only wrong dummy 8102' }) + '\n');
  const first = launch(w, ['start']);
  assert.equal(first.status, 1);
  assert.equal(first.receipt.core.rollback?.confirmed, true);
  assert.deepEqual(leaves(w), {}, 'the failed first activation removed the files it wrote');
  assert.equal(fs.existsSync(identityRecord(w)), false);
  fs.writeFileSync(w.paths.secrets_file, JSON.stringify(w.values) + '\n');
  expect(launch(w, ['start']));
  // Same-release rotation of a connector value: written; a failed check rolls the old bytes back; a good one keeps them.
  const rotated = 'fixture-only terminal rotated dummy 8103';
  fs.writeFileSync(w.paths.secrets_file, JSON.stringify({ ...w.values, ANTHROPIC_API_KEY: 'fixture-only wrong dummy 8104', [NAMES.terminal.secret]: rotated }) + '\n');
  const failed = launch(w, ['start']);
  assert.equal(failed.status, 1);
  assert.equal(failed.receipt.core.rollback?.confirmed, true);
  assert.equal(leaves(w)[NAMES.terminal.env], VALUES.terminal, 'the old bytes are restored');
  fs.writeFileSync(w.paths.secrets_file, JSON.stringify({ ...w.values, [NAMES.terminal.secret]: rotated }) + '\n');
  expect(launch(w, ['start']));
  assert.equal(leaves(w)[NAMES.terminal.env], rotated);
  expect(launch(w, ['verify', '--local']));
});
