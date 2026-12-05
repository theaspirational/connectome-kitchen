// Connector secrets (`connector_secrets`), the second review's boundaries: names the pinned Host and agent-framework
// read for another purpose, agent slots beside connector secrets, the children's complete environment, the websocket
// dial a token server gets, and a file at a managed name that the engine cannot prove its own. Fixture:
// test/kitchen/connector-fixture.mjs. Dummy values only: nothing here is a credential.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DeclError, mergeDeclarations, readOpsDeclaration } from '../../dist/kitchen/decl.js';
import { DISCORD_BASELINE_NAME, placedReactionBaseline, stdioChildren } from '../kitchen/host-child-env.mjs';
import { NAMES, STDIO, VALUES, clean, connectorFixtures, expect, recipeServers } from '../kitchen/connector-fixture.mjs';
import { privateScratch, sha256 } from '../kitchen/world.mjs';

const root = privateScratch('connector-boundaries');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const { launch, secretFile, fixture, reports, prepareAndStart, assertIsolated } = connectorFixtures(root);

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
const routes = ({ env = 'TELEGRAM_BOT_TOKEN_FILE', token = 'MCPL_SERVER_TOKEN', secret = 'TELEGRAM_BOT_TOKEN' } = {}) =>
  ({ telegram: { files: [{ secret, env }] }, mcpl: { token } });
/** A standalone declaration: one external with a secret file, one token server, and the given agent route. */
const standalone = ({ provider = 'mock', secrets = [], connectors = routes() } = {}) => JSON.stringify({ ...INSTANCE, pins: PINS,
  externals: EXTERNALS, ...(connectors && { connector_secrets: connectors }),
  agent: { provider, model: 'example-model', recipe: RECIPE, secrets } });
const accepted = (text, label) => assert.doesNotThrow(() => readOpsDeclaration(text), label);
const refusedAs = (text, pattern, label) => assert.throws(() => readOpsDeclaration(text),
  error => error instanceof DeclError && pattern.test(error.message), label);

// --- 1. Names the pinned Host or framework read from the process environment for their own purpose. ---

/** Each with what reads it at the pin; none is in the framework's default child allowlist. */
const HOST_CONSUMERS = {
  // connectome-host 0d316aaa src/index.ts:966 -> src/codex-subscription-adapter.ts:387-396: the provider's gate credential.
  CODEX_GATE_TOKEN: 'codexGateAuth(process.env)',
  // src/index.ts:358 -> src/gate-options.ts:18-31: the wake gate's privileged-user list path.
  SLEEP_PRIVILEGED_FILE: 'gateOptionsFor(..., process.env)',
  // src/failure-hint.ts:26-30 reads it; src/index.ts:1011-1019 hands Bedrock the whole AWS_* namespace.
  AWS_SESSION_TOKEN: 'failureHint / the Bedrock adapter', AWS_PROFILE: 'the Bedrock adapter (AWS_*)', AWS_REGION: 'the Bedrock adapter (AWS_*)',
  // src/gate-telemetry.ts:117 gateTelemetryHeaders(process.env, ...), src/index.ts:1072.
  GATE_TELEMETRY: 'gateTelemetryHeaders(process.env)',
  // src/update/update.ts:81-82 (setup env or process.env).
  NO_UPDATE_NOTIFIER: 'the update notice',
  // src/index.ts:894: any (https?|all)_proxy name.
  ALL_PROXY: 'the Pilot Review proxy check',
  // agent-framework aa134e75 src/framework.ts:11434 (and others), :35093, src/api/mcp-server.ts:13.
  DEBUG_CONTEXT: 'framework context logging', SUPPRESS_INFERENCE_FAILED_MARKER: 'framework inference-failure marker',
  AGENT_FRAMEWORK_WS_URL: 'the framework MCP bridge',
  // agent-framework src/framework.ts:36748-36770, :37385-37414: set over every legacy stdio child's env.
  DISCORD_SUPPRESSED_REACTIONS_BASELINE: 'the framework reaction baseline',
  // The Anthropic SDK of the pinned membrane reads ANTHROPIC_* (connectome-host bun.lock:28,30).
  ANTHROPIC_LOG: 'the Anthropic SDK',
  // src/codex-subscription-adapter.ts:236-245: the local Codex app-server gets the Host's whole environment.
  CODEX_API_KEY: 'the Codex app-server',
};

test('host consumers: a connector token or file destination may not take a name the pinned Host or framework reads', () => {
  accepted(standalone(), 'control');
  for (const [name, reader] of Object.entries(HOST_CONSUMERS)) {
    refusedAs(standalone({ connectors: routes({ token: name }) }), /the token name is one the Host passes to every connector or reads itself/u, name + ' as a token: ' + reader);
    refusedAs(standalone({ connectors: routes({ env: name }) }), /the env name is one the Host passes to every connector or reads itself/u, name + ' as a file destination: ' + reader);
    // A file's source name never enters the Host environment: it only names what the engine writes into the file.
    accepted(standalone({ connectors: routes({ secret: name }) }), name + ' as a file source');
  }
});

test('host consumers: the public plan refuses the reviewed Host-consumed token names, value-free', () => {
  for (const name of ['CODEX_GATE_TOKEN', 'SLEEP_PRIVILEGED_FILE', 'AWS_SESSION_TOKEN']) {
    const w = fixture('host-' + name.toLowerCase(), { names: { ...NAMES, mcpl: name } });
    const plan = launch(w, ['plan']);
    clean(plan.stdout + plan.stderr, name);
    assert.match(expect(plan, 2, 'E_DECL').msg, /the token name is one the Host passes to every connector or reads itself$/u, name);
  }
});

// --- 2. Direct agent slots beside connector secrets. ---

test('agent slots: with connector secrets, an agent secret may not be a child-passed or another route\'s Host name', () => {
  const refusal = /agent\.secrets\.\d+: with connector secrets declared, an agent secret may not be a name the Host passes to every connector or reads for another purpose/u;
  // Names every stdio child receives, and Host inputs of a route other than the selected one.
  for (const [provider, name] of [['anthropic', 'DISPLAY'], ['anthropic', 'HTTPS_PROXY'], ['anthropic', 'AGENT_TIMEZONE'],
    ['anthropic', DISCORD_BASELINE_NAME], ['openai-responses', 'ANTHROPIC_BASE_URL'],
    ['anthropic', 'OPENAI_API_KEY'], ['anthropic', 'CODEX_GATE_TOKEN'], ['openai-responses', 'SLEEP_PRIVILEGED_FILE'],
    ['anthropic', 'AWS_SESSION_TOKEN'], ['mock', 'ANTHROPIC_API_KEY'], ['openai-codex', 'OPENAI_BASE_URL']]) {
    // The Codex gate route (a local Codex login needs a CLI policy, which is beside the point here).
    const secrets = provider === 'openai-codex' ? ['CODEX_GATE_TOKEN', name] : [name];
    refusedAs(standalone({ provider, secrets }), refusal, provider + ' ' + name);
    // Without connector secrets the agent route is unchanged.
    accepted(standalone({ provider, secrets, connectors: null }), provider + ' ' + name + ' without connector secrets');
  }
  // The selected route's own inputs, and a name no Host or framework code reads.
  for (const [provider, names] of [['anthropic', ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN']],
    ['openai-responses', ['OPENAI_API_KEY', 'OPENAI_BASE_URL']], ['openai-codex', ['CODEX_GATE_TOKEN', 'CODEX_BASE_URL']],
    ['openai-compatible', ['OPENAI_COMPATIBLE_API_KEY']], ['openrouter', ['OPENROUTER_API_KEY']],
    ['bedrock', ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_REGION', 'BEDROCK_BASE_URL']],
    ['anthropic', ['GITHUB_TOKEN']]]) accepted(standalone({ provider, secrets: names }), provider + ' ' + names.join(','));
  // The same name as a connector's secret, file destination or token stays refused as a duplicate.
  for (const name of ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_BOT_TOKEN_FILE', 'MCPL_SERVER_TOKEN'])
    refusedAs(standalone({ provider: 'anthropic', secrets: ['ANTHROPIC_API_KEY', name] }), /a connector secret or environment name is also an agent secret/u, name);
});

test('agent slots: the selected model binding\'s provider decides, through the resolved declaration', () => {
  const template = bindings => ({ schema: INSTANCE.schema, pins: PINS, externals: EXTERNALS, connector_secrets: routes(),
    agent: { recipe: RECIPE, model_bindings: bindings } });
  const instance = (model, binding) => ({ ...INSTANCE, extends: { source: 'example.invalid/demo/template', commit: hex('e', 40), sha256: hex('f', 64) },
    agent: { model, ...(binding && { binding }) } });
  const table = {
    claude: { provider: 'anthropic', models: ['claude-*'], secrets: ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL'] },
    gpt: { provider: 'openai-responses', models: ['gpt-*'], secrets: ['OPENAI_API_KEY'] },
    gate: { provider: 'openai-codex', models: ['codex-*'], secrets: ['CODEX_GATE_TOKEN', 'CODEX_BASE_URL'] },
  };
  for (const model of ['claude-example', 'gpt-example', 'codex-example']) {
    const resolved = mergeDeclarations(instance(model), template(table));
    assert.ok(resolved.connector_secrets && resolved.agent.secrets.length, model);
  }
  const refusal = error => error instanceof DeclError && error.layer === 'resolved' && /agent\.secrets\.1: with connector secrets declared/u.test(error.message);
  // A binding that carries the other route's endpoint, or a name every child receives.
  assert.throws(() => mergeDeclarations(instance('gpt-example'), template({ ...table, gpt: { ...table.gpt, secrets: ['OPENAI_API_KEY', 'ANTHROPIC_BASE_URL'] } })), refusal);
  assert.throws(() => mergeDeclarations(instance('claude-example'), template({ ...table, claude: { ...table.claude, secrets: ['ANTHROPIC_API_KEY', 'DISPLAY'] } })), refusal);
  // Only the selected binding is the route: an unselected binding's names are its own provider's.
  assert.ok(mergeDeclarations(instance('claude-example'), template({ ...table, gpt: { ...table.gpt, secrets: ['OPENAI_API_KEY', 'OPENAI_BASE_URL'] } })));
  // The implicit api-key route adds OPENAI_API_KEY to an openai-responses agent: its own input.
  const legacy = { schema: INSTANCE.schema, pins: PINS, externals: EXTERNALS, connector_secrets: routes(),
    agent: { provider: 'openai-codex', model: 'codex-example', recipe: RECIPE, secrets: ['GITHUB_TOKEN'] },
    agent_clis: { codex: { source: 'system' } } };
  const api = mergeDeclarations({ ...instance(undefined), agent: { auth: 'api-key' }, tools: { codex: '/usr/local/bin/codex' } }, legacy);
  assert.deepEqual([api.agent.provider, api.agent.secrets], ['openai-responses', ['GITHUB_TOKEN', 'OPENAI_API_KEY']]);
});

test('agent slots: the public plan refuses the reviewed collisions beside connector secrets', () => {
  for (const name of ['DISPLAY', 'AGENT_TIMEZONE']) {
    const w = fixture('agent-' + name.toLowerCase(), { agent: { provider: 'anthropic', key: 'fixture-only provider dummy 1001', secrets: { [name]: 'fixture-only agent dummy 1002' } } });
    assert.match(expect(launch(w, ['plan']), 2, 'E_DECL').msg, /agent\.secrets\.1: with connector secrets declared/u, name);
  }
  const base = fixture('agent-base-url-openai', { agent: { provider: 'openai-responses', key: 'fixture-only provider dummy 1003', secrets: { ANTHROPIC_BASE_URL: 'https://gate.example.invalid' } } });
  assert.match(expect(launch(base, ['plan']), 2, 'E_DECL').msg, /agent\.secrets\.1: with connector secrets declared/u);
});

test('agent slots: a provider input reaches the provider and no stdio connector child', () => {
  // Each route's key arrives as the stand-in Host's provider key (it refuses to start otherwise), and a further agent
  // slot in the Cook inventory arrives in the Host environment; no stdio child holds either value under any name.
  const cases = {
    anthropic: { provider: 'anthropic', key: 'fixture-only anthropic provider dummy 2001', secrets: { ANTHROPIC_BASE_URL: 'https://gate.example.invalid/fixture-2002' }, inventory: ['ANTHROPIC_BASE_URL'] },
    openai: { provider: 'openai-responses', key: 'fixture-only openai provider dummy 2003', secrets: { PRIVATE_AGENT_FIXTURE: 'fixture-only agent dummy 2004' }, inventory: ['PRIVATE_AGENT_FIXTURE'] },
  };
  for (const [label, { inventory, ...agent }] of Object.entries(cases)) {
    const w = fixture('provider-' + label, { agent, inventory });
    // The stand-in Host exits 1 unless the provider key's digest and each inventory slot's digest match: a start that
    // succeeds delivered them.
    const result = prepareAndStart(w);
    expect(result);
    const seen = assertIsolated(w);
    for (const { server, digests } of seen)
      for (const value of Object.values(w.agentValues)) assert.ok(!Object.values(digests).includes(sha256(value)), label + ': ' + server);
    clean(result.stdout + result.stderr, label, Object.values(w.agentValues));
  }
});

// --- 3. The children's complete environment, executed from the pinned framework and Host. ---

test('child environment: the pinned legacy stdio getter, Host timezone and allowlist compose each child\'s env', () => {
  const recipe = { agent: {}, mcpServers: {
    plain: { command: '/bin/true', env: { OWN_FILE: '${OWN_FILE}' } },
    declared: { command: '/bin/true', env: { [DISCORD_BASELINE_NAME]: ':white_check_mark:' } },
    blank: { command: '/bin/true', env: { [DISCORD_BASELINE_NAME]: ' , ' } },
    inherits: { command: '/bin/true', inheritEnv: true },
    dialed: { url: 'ws://mcpl.example.invalid/mcpl', token: '${TOKEN_NAME}' },
  } };
  const host = { PATH: '/usr/bin', DISPLAY: ':0', OWN_FILE: '/run/own', TOKEN_NAME: 'fixture-only token 3001', AGENT_TIMEZONE: 'Europe/Paris',
    PRIVATE_AGENT_FIXTURE: 'fixture-only agent 3002', [DISCORD_BASELINE_NAME]: '🙂' };
  const children = Object.fromEntries(stdioChildren(recipe, host, '/nonexistent-cwd').map(child => [child.id, child.env]));
  assert.deepEqual(Object.keys(children).sort(), ['blank', 'declared', 'inherits', 'plain']);
  const fallback = placedReactionBaseline();
  assert.match(fallback, /🛑/u);
  assert.deepEqual(children.plain, { PATH: '/usr/bin', DISPLAY: ':0', OWN_FILE: '/run/own', AGENT_TIMEZONE: 'Europe/Paris', [DISCORD_BASELINE_NAME]: fallback });
  assert.equal(children.declared[DISCORD_BASELINE_NAME], ':white_check_mark:');
  // A value without tokens counts as unset: the protective default replaces it, and the Host's own value is never read.
  assert.equal(children.blank[DISCORD_BASELINE_NAME], fallback);
  // Only full inheritance reads the Host's value, and takes everything else with it.
  assert.equal(children.inherits[DISCORD_BASELINE_NAME], '🙂');
  assert.equal(children.inherits.PRIVATE_AGENT_FIXTURE, host.PRIVATE_AGENT_FIXTURE);
  // The recipe's timezone comes first; an invalid zone stops the Host.
  assert.equal(stdioChildren({ ...recipe, agent: { timezone: 'Asia/Tokyo' } }, host, '/nonexistent-cwd')[0].env.AGENT_TIMEZONE, 'Asia/Tokyo');
  assert.throws(() => stdioChildren(recipe, { ...host, AGENT_TIMEZONE: 'Not/AZone' }, '/nonexistent-cwd'), /Invalid IANA time zone/u);
});

test('child environment: every started child gets the exact value of its own path and the framework\'s baseline', () => {
  const w = fixture('complete-env');
  expect(prepareAndStart(w));
  const seen = assertIsolated(w);
  for (const { server, names, digests } of seen) {
    assert.ok(names.includes(DISCORD_BASELINE_NAME), server + ' has the reaction baseline');
    assert.equal(digests[DISCORD_BASELINE_NAME], sha256(placedReactionBaseline()), server + ' has the protective default');
    assert.ok(names.includes('AGENT_TIMEZONE'), server);
    // Not another connector's path under its own name: the digest of exactly its own file's path.
    for (const other of STDIO) if (other !== server) assert.equal(digests[w.names[other].env], undefined, server + ' has ' + other + '\'s name');
  }
});

// --- 4. The websocket dial a token server gets. ---

test('websocket gate: a token server refuses a fragment, a protocol, a required credential and an access audience', () => {
  const rule = /^a token server dials its url with its declared token only: no fragment, protocol, credentialRequired or access$/u;
  const refuse = (label, mcpl) => {
    const result = launch(fixture('dial-' + label, { servers: { ...recipeServers(NAMES), mcpl: { ...recipeServers(NAMES).mcpl, ...mcpl } } }), ['plan']);
    assert.match(expect(result, 1, 'E_RECIPE').msg, rule, label);
    assert.ok(!(result.stdout + result.stderr).includes('fixture-fragment') && !(result.stdout + result.stderr).includes('fixture-audience'), label + ' is value-free');
  };
  refuse('fragment', { url: 'ws://mcpl.example.invalid:18765/mcpl#fixture-fragment' });
  refuse('empty-fragment', { url: 'ws://mcpl.example.invalid:18765/mcpl#' });
  refuse('protocol-modern', { protocol: 'modern' });
  refuse('protocol-legacy', { protocol: 'legacy' });
  refuse('strict', { credentialRequired: true });
  refuse('access', { access: 'fixture-audience' });
  // Controls: an explicit false requirement, and the plain server.
  expect(launch(fixture('dial-not-required', { servers: { ...recipeServers(NAMES), mcpl: { ...recipeServers(NAMES).mcpl, credentialRequired: false } } }), ['plan']));
  expect(launch(fixture('dial-plain'), ['plan']));
});

// --- 5. A file at a managed name that the engine cannot prove it wrote. ---

test('start after remove: a file an operator put at a managed name is refused and left as it is', () => {
  const w = fixture('replaced');
  expect(prepareAndStart(w));
  expect(launch(w, ['remove']));
  const dest = secretFile(w, NAMES.terminal.env), held = path.join(w.scratch, 'held-original');
  fs.renameSync(dest, held);
  const operator = 'independently created private fixture\n';
  fs.writeFileSync(dest, operator, { mode: 0o600, flag: 'wx' });
  const refused = launch(w, ['start']);
  expect(refused, 1, 'E_ENGINE');
  clean(refused.stdout + refused.stderr, 'the refusal');
  assert.equal(fs.readFileSync(dest, 'utf8'), operator, 'not overwritten');
  assert.equal(fs.readFileSync(held, 'utf8'), VALUES.terminal);
  // Unlinked and created again at the same name (which may reuse the inode): still not the engine's file.
  fs.unlinkSync(dest);
  fs.writeFileSync(dest, operator, { mode: 0o600, flag: 'wx' });
  expect(launch(w, ['start']), 1, 'E_ENGINE');
  assert.equal(fs.readFileSync(dest, 'utf8'), operator, 'not overwritten');
  // Even the engine's own file moved back: after remove nothing proves any file there is the engine's.
  fs.unlinkSync(dest);
  fs.renameSync(held, dest);
  expect(launch(w, ['start']), 1, 'E_ENGINE');
  assert.equal(fs.readFileSync(dest, 'utf8'), VALUES.terminal);
  // The operator's way out (documented): delete the kept files; the start writes them again from the secrets source.
  fs.rmSync(path.dirname(dest), { recursive: true });
  fs.rmSync(path.join(w.tools, 'connector-children.jsonl'));
  expect(launch(w, ['start']));
  for (const server of STDIO) assert.equal(fs.readFileSync(secretFile(w, NAMES[server].env), 'utf8'), VALUES[server]);
  expect(launch(w, ['verify', '--local']));
  assertIsolated(w);
});

test('start after remove: a retained build\'s secrets.env grants nothing either', () => {
  const w = fixture('no-env-proof');
  const started = expect(prepareAndStart(w));
  expect(launch(w, ['remove']));
  // The retired build's unit environment holds the old direct values and paths; it is never evidence of ownership.
  assert.ok(fs.existsSync(path.join(started.build_dir, 'secrets.env')));
  expect(launch(w, ['start']), 1, 'E_ENGINE');
  for (const server of STDIO) assert.equal(fs.readFileSync(secretFile(w, NAMES[server].env), 'utf8'), VALUES[server]);
  fs.rmSync(path.join(started.build_dir, 'secrets.env'), { force: true });
  fs.rmSync(path.dirname(secretFile(w, NAMES.terminal.env)), { recursive: true });
  expect(launch(w, ['start']));
  for (const server of STDIO) assert.equal(fs.readFileSync(secretFile(w, NAMES[server].env), 'utf8'), VALUES[server]);
  assert.deepEqual(reports(w).filter(report => report.foreign.length), []);
});
