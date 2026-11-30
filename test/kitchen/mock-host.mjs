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
const tools = path.resolve(build, '../../../../../../..', 'tools');
const watch = path.join(tools, 'host-executions');
const valueDigest = createHash('sha256').update((recipe.agent.provider === 'openai-responses' ? process.env.OPENAI_API_KEY : process.env.ANTHROPIC_API_KEY) ?? '').digest('hex');
let expected = fixtureDigest;
if (fs.existsSync(watch)) {
  fs.appendFileSync(watch, JSON.stringify({ build, valueDigest }) + '\n');
  const file = path.join(tools, 'expect-digest');
  if (fs.existsSync(file)) expected = fs.readFileSync(file, 'utf8').trim();
}
if (expected) {
  if (!['anthropic', 'openai-responses'].includes(recipe.agent.provider) ||
      valueDigest !== expected || 'CODEX_HOME' in process.env || 'CODEX_BINARY' in process.env) {
    console.error('stand-in Host: provider check failed');
    process.exit(1);
  }
  console.log('stand-in Host: provider environment verified');
} else if (recipe.agent.provider === 'openai-codex') {
  const { CODEX_HOME, CODEX_BINARY } = process.env;
  if (!CODEX_HOME || !CODEX_BINARY || !path.isAbsolute(CODEX_HOME) || !path.isAbsolute(CODEX_BINARY))
    throw new Error('stand-in Host: expected absolute CODEX_HOME and CODEX_BINARY');
  const cli = spawnSync(CODEX_BINARY, ['app-server'], { stdio: 'ignore', timeout: 5000 });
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
