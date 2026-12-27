// The stand-in Host the stand-in cook installs (test/kitchen/stand-in-cook.mjs). Test and e2e fixture only.
//
// One mock turn and exit: no provider, no network, no model call. It reads its recipe, checks that the pack it names is
// there, opens (or creates) one Chronicle session store under DATA_DIR as the Host's SessionManager lays it out
// (`DATA_DIR/sessions.json`, `DATA_DIR/sessions/<id>`), registers `<namespace>/bundle-memory:okfy-state` and records
// the state the Host's bundle-memory strategy records on a first start (`defaultState`: version 3, gen.0, nothing
// reviewed). Chronicle is the build's own (`<build>/app/node_modules/@animalabs/chronicle`).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';

const build = path.dirname(new URL(import.meta.url).pathname);
const recipe = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const config = recipe.extensions?.['bundle-memory']?.config;
const fixtureDigest = /* fixture digest */ null;
for (const [slot, digest] of Object.entries(/* fixture extra slot digests */ {})) {
  if (createHash('sha256').update(process.env[slot] ?? '').digest('hex') !== digest) {
    console.error('stand-in Host: additional credential slot not delivered');
    process.exit(1);
  }
}
// Connector stand-ins: start each stdio server of the recipe as the pinned Host would (test/kitchen/host-child-env.mjs),
// with a stand-in command that appends to the fixture's report its environment's names (never a value), and which of
// them hold a value the fixture lists for another server (by digest).
const connectorChildren = /* fixture connector children */ null;
if (connectorChildren) {
  const model = await import(connectorChildren.model);
  const reporter = 'import fs from "node:fs"; import { createHash } from "node:crypto";\n' +
    'const [id, out, owners, watched] = process.argv.slice(1), held = JSON.parse(owners);\n' +
    'const names = Object.keys(process.env).sort();\n' +
    'const digest = name => createHash("sha256").update(process.env[name]).digest("hex");\n' +
    'const foreign = names.filter(name => Object.hasOwn(held, digest(name)) && held[digest(name)] !== id);\n' +
    'const digests = Object.fromEntries(JSON.parse(watched).filter(name => Object.hasOwn(process.env, name)).map(name => [name, digest(name)]));\n' +
    'fs.appendFileSync(out, JSON.stringify({ server: id, names, foreign, digests }) + "\\n");\n';
  for (const child of model.stdioChildren(recipe, process.env, process.cwd())) {
    const done = spawnSync(process.execPath, ['--input-type=module', '-e', reporter, child.id, connectorChildren.out, JSON.stringify(connectorChildren.owners),
      JSON.stringify(connectorChildren.watch ?? [])],
      { env: child.env, stdio: 'ignore' });
    if (done.status !== 0) { console.error('stand-in Host: a connector stand-in failed'); process.exit(1); }
  }
}
const tools = path.resolve(build, '../../../../../../..', 'tools');
const watch = path.join(tools, 'host-executions');
const valueDigest = createHash('sha256').update((recipe.agent.provider === 'openai-responses' ? process.env.OPENAI_API_KEY : process.env.ANTHROPIC_API_KEY) ?? '').digest('hex');
let expected = fixtureDigest;
if (fs.existsSync(watch)) {
  fs.appendFileSync(watch, JSON.stringify({ build, valueDigest }) + '\n');
  // The Host's command-line arguments after the recipe (Cook's unit gives run.sh `--headless`), per start.
  fs.appendFileSync(path.join(tools, 'host-args'), JSON.stringify({ build, args: process.argv.slice(3) }) + '\n');
  const file = path.join(tools, 'expect-digest');
  if (fs.existsSync(file)) expected = fs.readFileSync(file, 'utf8').trim();
}
if (expected && recipe.agent.provider === 'openai-codex') {
  // The Codex Gate route: both Gate inputs present as the pinned Host reads them (trimmed, connectome-host 0d316aaa
  // src/codex-subscription-adapter.ts:387-390), so it would not start the local Codex app-server. Their values are
  // checked by digest above (extra slot digests).
  if (!process.env.CODEX_GATE_TOKEN?.trim() || !process.env.CODEX_BASE_URL?.trim() || 'CODEX_HOME' in process.env || 'CODEX_BINARY' in process.env) {
    console.error('stand-in Host: Gate route check failed');
    process.exit(1);
  }
  console.log('stand-in Host: Gate route environment verified');
} else if (expected) {
  if (!['anthropic', 'openai-responses'].includes(recipe.agent.provider) ||
      valueDigest !== expected || 'CODEX_HOME' in process.env || 'CODEX_BINARY' in process.env) {
    console.error('stand-in Host: provider check failed');
    process.exit(1);
  }
  console.log('stand-in Host: provider environment verified');
} else if (recipe.agent.provider === 'openai-codex') {
  const { CODEX_HOME, CODEX_BINARY } = process.env;
  if (!CODEX_HOME || !path.isAbsolute(CODEX_HOME) || (CODEX_BINARY !== undefined && !path.isAbsolute(CODEX_BINARY)))
    throw new Error('stand-in Host: expected an absolute CODEX_HOME, and CODEX_BINARY absolute or absent');
  // Without one the template says that its Host signs in itself.
  const cli = CODEX_BINARY === undefined ? { status: 0 } : spawnSync(CODEX_BINARY, ['app-server'], { stdio: 'ignore', timeout: 5000 });
  if (cli.status !== 0) throw new Error('stand-in Host: app-server failed');
  console.log('stand-in Host: Codex environment and private auth file verified');
} else if (recipe.agent.provider !== 'mock') { console.error('mock host: provider is not mock'); process.exit(1); }
if (!config) {
  console.log('mock host: one plain mock turn done');
  const pidFile = process.env.KITCHEN_FIXTURE_HOST_PID;
  if (pidFile) {
    fs.writeFileSync(pidFile, String(process.pid) + '\n', { flag: 'wx' });
    await new Promise(() => { setInterval(() => {}, 1000); });
  } else {
    // Only the real-manager fixture holds a service open; it also expires if the test is interrupted.
    if (/* fixture hold host */ false) await new Promise(resolve => setTimeout(resolve, 300_000));
    process.exit(0);
  }
}
if (!fs.existsSync(path.join(config.bundlePath, 'dna'))) { console.error('mock host: no pack'); process.exit(1); }
const dataDir = process.env.DATA_DIR;
const { JsStore } = createRequire(path.join(build, 'app', 'package.json'))('@animalabs/chronicle');
const sessions = path.join(dataDir, 'sessions');
const index = path.join(dataDir, 'sessions.json');
fs.mkdirSync(sessions, { recursive: true, mode: 0o700 });
let state = fs.existsSync(index) ? JSON.parse(fs.readFileSync(index, 'utf8')) : { sessions: {}, activeSessionId: null };
if (!state.activeSessionId) {
  const id = 'a0b1c2d3';
  state = { sessions: { [id]: { id, name: 'Session 1', manuallyNamed: false, createdAt: '2026-11-26T00:00:00.000Z', lastAccessedAt: '2026-11-26T00:00:00.000Z' } }, activeSessionId: id };
  fs.writeFileSync(index, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
}
const store = JsStore.openOrCreate({ path: path.join(sessions, state.activeSessionId) });
const stateId = 'agent/bundle-memory:okfy-state';
try {
  try { store.registerState({ id: stateId, strategy: 'snapshot' }); } catch (error) { if (!String(error?.message).startsWith('State already exists')) throw error; }
  if (store.getStateJson(stateId) === null) {
    const gen0 = { gen: 0, tag: 'gen.0', gitCommit: null, coreSha256: createHash('sha256').update('').digest('hex'), reviewedThroughSequence: 0, activatedAt: 0, provenanceCount: 0 };
    store.setStateJson(stateId, { version: 3, dnaSha256: config.dnaSha256, activeFiles: [], anchor: 0, reviewedThroughSequence: 0, activeGeneration: gen0, pendingGeneration: null, generations: [gen0] });
  }
} finally {
  store.close();
}
console.log('mock host: one mock turn done');
