import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { PROTOCOL } from '../../dist/kitchen/plugin.js';
import { treeInventory } from '../../dist/kitchen/state.js';
import { bytes, checkRequest, unchanged } from '../plugins/conformance.mjs';
import { dnaOf, git, kitchen, PACK_FILES, DNA_FILES, privateScratch, world } from '../kitchen/world.mjs';

process.umask(0o022); // fixtures model the private modes the CLI accepts
const scratch = privateScratch('bundle-plugin');
const real = process.env.KITCHEN_TEST_CHRONICLE;
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
const digest = dnaOf(DNA_FILES);
const release = { request_id: 'a'.repeat(64), policy_sha256: 'b'.repeat(64) };

function packAt(pack) {
  for (const [leaf, body] of Object.entries(PACK_FILES)) {
    const file = path.join(pack, leaf);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, body);
  }
  git(['init', '--quiet', '--initial-branch=main', pack]);
  git(['-C', pack, 'config', 'user.name', 'Example Agent']);
  git(['-C', pack, 'config', 'user.email', 'example@example.invalid']);
}
const mkdir = dir => fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
function readFixture(label, pkg) {
  const home = path.join(scratch, label), pack = path.join(home, 'pack'), data_dir = path.join(home, 'data_dir');
  const build_app = path.join(home, 'app');
  mkdir(data_dir); packAt(pack);
  const dependency = path.join(build_app, 'node_modules', '@animalabs', 'chronicle');
  mkdir(path.dirname(dependency));
  fs.cpSync(pkg, dependency, { recursive: true });
  const restrict = file => {
    const mode = fs.lstatSync(file);
    if (mode.isDirectory()) for (const leaf of fs.readdirSync(file)) restrict(path.join(file, leaf));
    fs.chmodSync(file, mode.mode & 0o755);
  };
  restrict(dependency);
  const copies = { pack, data_dir };
  const state = () => ({ protocol: PROTOCOL, hook: 'state', config: {}, agent: { name: 'fixture', provider: 'mock', model: 'mock-model' },
    copies, build_app, release,
    evidence: Object.fromEntries(Object.entries(copies).map(([key, root]) => [key, { copy_inventory_sha256: treeInventory(root).sha256 }])) });
  return { home, pack, data_dir, build_app, state,
    inspect: () => unchanged(state(), [home, pack, data_dir, build_app], home) };
}

test('2e emitted plugin is a single ESM file with only node: static imports and one createRequire call', () => {
  assert.deepEqual(fs.readdirSync(new URL('../../dist/plugins/', import.meta.url)), ['bundle-memory.mjs']);
  const code = bytes.toString('utf8');
  const specifiers = [...code.matchAll(/^\s*import\s+(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]/gmu)].map(match => match[1]);
  assert.ok(specifiers.length > 0 && specifiers.every(name => name.startsWith('node:')), specifiers.join(' '));
  assert.equal([...code.matchAll(/\bcreateRequire\s*\(/gu)].length, 1);
  assert.match(code, /createRequire\(path\.join\(buildApp, 'package\.json'\)\)\(dependency\)/u);
  assert.match(code, /path\.join\(buildApp, 'node_modules', '@animalabs', 'chronicle'\)/u);
  assert.doesNotMatch(code, /\bimport\s*\(/u);
  assert.doesNotMatch(code, /\bexport\s+function\s+milestone\b/u);
});

// The 2e grep rule (docs/plans/slice-2.md): no file under src/ names bundle-memory, OKFy, Chronicle or DNA. One documented
// exception (docs/kitchen-cli.md "State init" and the slice-2 note): the opt-in fresh-pack initialisation
// `state.<key>.init.okfy` may name OKFy, and only here: its module (whole file, OKFy only), its import and single call
// site in the state path, the schema fields of init.okfy, the three E_STATE_INIT_* descriptions, and in `kitchen adopt`
// the check of a filled memory by the same pinned OKFy with its answer, and the ref OKFy sets at a first Review. Spans are
// exact lines, each allowed once; any other mention, or any bundle-memory, Chronicle or DNA mention anywhere, fails.
// src/windows/main.ts is not under the rule: it is the program of one release for Windows, with that release's Host, Python
// and OKFy in it, and not the engine, which stays the same for every template.
const GUARD = 'bundle.?memory|okfy|chronicle|dna';
const OTHER_NAMES = /bundle.?memory|chronicle|dna/iu;
const OKFY_MODULE = 'src/kitchen/okfy-init.ts', WINDOWS = 'src/windows/main.ts';
const OKFY_SPANS = {
  "src/kitchen/state.ts": [
    "import { markerInitValid, mintInScratch, recordedUid, type MarkerInit } from './okfy-init.js';",
    "        // OKFy mints the bundle_uid (state.<key>.init.okfy, src/kitchen/okfy-init.ts): a fresh target only, inside this",
  ],
  "src/kitchen/decl.ts": [
    " * `init: {okfy: {runtime, venv, command, sha256, commit}}`: the pinned OKFy CLI mints the pack's bundle_uid at the",
    " * first prepare of a fresh target only (src/kitchen/okfy-init.ts). `runtime` is a root-maintained package tree with",
    "  const record = closed(value, at, ['okfy']);",
    "  const pointer = join(at, 'okfy'), pin = closed(record.okfy, pointer, ['runtime', storedPython ? 'python' : 'venv', 'command', 'sha256', 'commit']);",
    "    return { okfy: { ...fields, python } };",
    "  return { okfy: { ...fields, venv } };",
  ],
  "src/kitchen/adopt.ts": [
    "import { pageErrors } from './okfy-init.js';",
    "  if (run(target.path, 'rev-parse', '--verify', '--quiet', 'refs/okfy/epoch').status === 0)",
    "  const wrong = pageErrors(target.key, target.init?.okfy, memory, ctx.host ?? realHost) ?? [];",
    "  if (wrong.length) refuse('OKFy finds ' + wrong.length + ' page(s) of the filled memory wrong: ' + wrong.slice(0, 20).join('; '));",
  ],
  "src/kitchen/errors.ts": [
    "  E_STATE_INIT_PIN: 'the OKFy runtime of a state init is not the pinned, root-maintained tree; OKFy was not run and nothing was published',",
    "  E_STATE_INIT_REFUSED: 'OKFy refused the seed before writing (see okfy_code); the scratch was discarded and nothing was published',",
    "  E_STATE_INIT_UNCONFIRMED: 'OKFy\\'s effect on the scratch is unconfirmed; the scratch was discarded and nothing was published; rerun prepare',",
  ],
};
/** The guard's findings under `root`/src: every hit the exception does not cover. */
function guardHits(root) {
  const result = spawnSync('grep', ['-rniE', GUARD, 'src'], { cwd: root, encoding: 'utf8' });
  assert.ok(result.status === 0 || result.status === 1, result.stderr);
  const budget = new Map(Object.entries(OKFY_SPANS).map(([file, lines]) => [file, [...lines]]));
  return result.stdout.split('\n').filter(Boolean).filter(hit => {
    const [, file, text] = /^([^:]+):[0-9]+:(.*)$/su.exec(hit);
    if (file === WINDOWS) return false;
    if (OTHER_NAMES.test(text)) return true;
    if (file === OKFY_MODULE) return false;
    const left = budget.get(file), at = left ? left.indexOf(text) : -1;
    if (at < 0) return true;
    left.splice(at, 1);
    return false;
  });
}

test('2e grep: no bundle-memory, OKFy, Chronicle or DNA names under src/ outside the one documented exception', () => {
  assert.deepEqual(guardHits(path.resolve('.')), []);
  // The allowlist names no stale span: each line is there exactly once.
  for (const [file, lines] of Object.entries(OKFY_SPANS)) {
    const text = fs.readFileSync(file, 'utf8').split('\n');
    for (const line of lines) assert.equal(text.filter(other => other === line).length, 1, file + ': ' + line);
  }
  assert.ok(fs.statSync(OKFY_MODULE).isFile());
});

test('2e grep control: a new mention outside the exception still fails the guard', () => {
  const copy = fs.mkdtempSync(path.join(scratch, 'grep-control-'));
  fs.cpSync('src', path.join(copy, 'src'), { recursive: true });
  assert.deepEqual(guardHits(copy), []);
  const cases = [
    ['src/kitchen/ops.ts', '// calls okfy directly\n'],
    ['src/kitchen/new-agent-type.ts', 'export const store = "chronicle";\n'],
    ['src/kitchen/state.ts', OKFY_SPANS['src/kitchen/state.ts'][1] + '\n'],
    ['src/kitchen/okfy-init.ts', '// the DNA manifest\n'],
    ['src/kitchen/decl.ts', '// bundle-memory knows best\n'],
  ];
  for (const [file, line] of cases) {
    const full = path.join(copy, file), before = fs.existsSync(full) ? fs.readFileSync(full) : null;
    fs.appendFileSync(full, line);
    const hits = guardHits(copy);
    assert.equal(hits.length, 1, file + ': ' + JSON.stringify(hits));
    assert.ok(hits[0].startsWith(file + ':'), hits[0]);
    if (before === null) fs.rmSync(full); else fs.writeFileSync(full, before);
  }
  assert.deepEqual(guardHits(copy), []);
});

test('2f F5: the plugin YAML subset matches the core subset apart from exports', () => {
  const core = fs.readFileSync(new URL('../../src/kitchen/yaml.ts', import.meta.url), 'utf8');
  const plugin = fs.readFileSync(new URL('../../plugins/bundle-memory.ts', import.meta.url), 'utf8');
  const subset = (text, rulesEnd, yamlEnd) => {
    // The standalone plugin omits the core's JSON reader. Compare the shared type, error, token rules
    // and YAML implementation, not the JSON adapter or the functions following the vendored block.
    const types = text.indexOf('type Json =');
    const rules = text.indexOf('const KEY =');
    const begin = text.indexOf('interface Line ');
    const endRules = text.indexOf(rulesEnd);
    const endYaml = yamlEnd ? text.indexOf(yamlEnd) : text.length;
    assert.ok(types >= 0 && rules > types && endRules > rules && begin >= endRules && endYaml > begin);
    return [text.slice(types, endRules), text.slice(begin, endYaml)].map(part => part.trimEnd().replace(/^export /gmu, ''));
  };
  assert.deepEqual(subset(plugin, 'interface Line ', '\nfunction directory('), subset(core, '/** Reads a declaration'));
});

test('2e check conformance: plan, prepare scratch, verify, local and upgrade write no paths', () => {
  const home = path.join(scratch, 'check-world'), pack = path.join(home, 'pack'), dataDir = path.join(home, 'data_dir');
  mkdir(dataDir); packAt(pack);
  const request = phase => checkRequest(pack, { phase, home, dataDir, dna: digest, ...(phase === 'prepare' ? { livePack: path.join(home, 'future-pack') } : {}) });
  for (const phase of ['plan', 'prepare', 'verify', 'local', 'upgrade']) {
    const req = request(phase);
    if (phase === 'upgrade') req.transition = { from: { sha256: 'f'.repeat(64) }, to: { sha256: 'e'.repeat(64) } };
    const result = unchanged(req, [home, pack, dataDir]);
    assert.equal(result.checks.length, 4, phase);
    assert.ok(result.checks.every(check => check.ok), JSON.stringify(result));
    if (phase === 'upgrade') assert.deepEqual(result.compatibility, { from: 'f'.repeat(64), to: 'e'.repeat(64), compatible: false, basis: 'not_assessed' });
  }
  const absent = path.join(home, 'missing');
  const future = unchanged(checkRequest(absent, { phase: 'plan', home, dataDir, dna: digest }), [home, absent, dataDir]);
  assert.deepEqual(future.checks.map(({ name, ok }) => [name, ok]), [['memory.pack', true]]);
  const wrong = request('prepare');
  wrong.recipe.extensions['bundle-memory'].config.bundlePath += '-different';
  assert.deepEqual(unchanged(wrong, [home, pack, dataDir]).checks.map(({ name, ok }) => [name, ok]), [['memory.recipe', false]]);
});

for (const [label, pkg] of [
  ['stand-in', path.resolve('test/kitchen/fake-chronicle')], ['real', real],
]) test('2e state conformance with ' + label + ' Chronicle: copy inventories unchanged; boundary metadata only', {
  skip: pkg ? false : 'set KITCHEN_TEST_CHRONICLE to the local real package directory',
}, () => {
  const fixture = readFixture(label, pkg);
  assert.deepEqual(fixture.inspect().values, { sessionCount: 0, loggedReviewSlots: 0, packDnaSha256: digest });
  const { JsStore } = createRequire(path.join(fixture.build_app, 'package.json'))('@animalabs/chronicle');
  const session = path.join(fixture.data_dir, 'sessions', 'fixture-session');
  mkdir(path.dirname(session));
  const id = 'agent/bundle-memory:okfy-state';
  const active = { gen: 0, tag: 'gen.0', reviewedThroughSequence: 0, gitCommit: null, coreSha256: 'c'.repeat(64) };
  const pending = { gen: 1, tag: 'gen.1', reviewedThroughSequence: 2, gitCommit: 'd'.repeat(40),
    coreSha256: 'e'.repeat(64), sharedNote: { id: 'notes/not-projected', sha256: 'e'.repeat(64) } };
  const store = JsStore.openOrCreate({ path: session });
  try {
    store.registerState({ id, strategy: 'snapshot' });
    const initial = { version: 3, dnaSha256: digest, anchor: 0, reviewedThroughSequence: 0, activeGeneration: active,
      pendingGeneration: null, generations: [active], activeFiles: [{ content: 'unprojected core fixture text' }] };
    store.setStateJson(id, initial);
    store.setStateJson(id, { ...initial, anchor: 1, reviewedThroughSequence: 2, pendingGeneration: pending });
  } finally { store.close(); }
  const checked = fixture.inspect();
  assert.ok(checked.checks.every(check => check.ok), JSON.stringify(checked));
  assert.deepEqual(checked.values, { sessionCount: 1, loggedReviewSlots: 1, loggedVersion: 3, loggedDnaSha256: digest,
    loggedAnchor: 1, loggedReviewedThroughSequence: 2, activeGen: 0, activeTag: 'gen.0', activeGitCommit: null, activeThrough: 0,
    pendingGen: 1, pendingTag: 'gen.1', pendingGitCommit: 'd'.repeat(40), pendingThrough: 2, packDnaSha256: digest });

  // A core that a Gap Review changed waits for the next window with nothing newly reviewed: both boundaries are equal.
  const again = JsStore.openOrCreate({ path: session });
  try {
    const both = { ...active, reviewedThroughSequence: 2 };
    again.setStateJson(id, { version: 3, dnaSha256: digest, anchor: 1, reviewedThroughSequence: 2, activeGeneration: both,
      pendingGeneration: pending, generations: [both], activeFiles: [] });
  } finally { again.close(); }
  const equal = fixture.inspect();
  assert.ok(equal.checks.every(check => check.ok), JSON.stringify(equal));
  assert.deepEqual([equal.values.activeThrough, equal.values.pendingThrough], [2, 2]);

  // A torn tail is not repaired or treated as an empty log. Inventory includes the corrupt bytes.
  const log = path.join(session, 'records.log'), end = fs.statSync(log).size;
  fs.appendFileSync(log, Buffer.from('REC\0'));
  const torn = fixture.inspect();
  assert.ok(torn.checks.some(check => check.name === 'memory.store.sessions' && !check.ok));
  assert.equal(torn.values.loggedReviewSlots, undefined);
  fs.truncateSync(log, end);
  const fd = fs.openSync(log, 'r+');
  try { fs.writeSync(fd, Buffer.from([2]), 0, 1, 4); } finally { fs.closeSync(fd); }
  assert.equal(fixture.inspect().checks.find(check => check.name === 'memory.store.sessions').ok, false, 'unknown frame version stays red');
});

test('2f F1/F3: large real Chronicle log is green and Host-sized commits survive projection', {
  skip: real ? false : 'set KITCHEN_TEST_CHRONICLE to the local real package directory',
}, () => {
  const fixture = readFixture('large-real', real);
  const { JsStore } = createRequire(path.join(fixture.build_app, 'package.json'))('@animalabs/chronicle');
  const session = path.join(fixture.data_dir, 'sessions', 'large');
  mkdir(path.dirname(session));
  const id = 'agent/bundle-memory:okfy-state';
  const boundary = { version: 3, dnaSha256: digest, anchor: 0, reviewedThroughSequence: 0, pendingGeneration: null,
    activeGeneration: { gen: 2, tag: 'gen.2', reviewedThroughSequence: 0, gitCommit: 'd'.repeat(64) } };
  const log = path.join(session, 'records.log');
  const store = JsStore.openOrCreate({ path: session });
  try {
    store.registerState({ id, strategy: 'snapshot' });
    const activeFiles = [{ content: 'a'.repeat(9 << 20) }];
    for (let i = 0; i < 8; i++) store.setStateJson(id, { ...boundary, activeFiles });
  } finally { store.close(); }
  assert.ok(fs.statSync(log).size > (64 << 20));
  const result = fixture.inspect();
  assert.ok(result.checks.every(check => check.ok), JSON.stringify(result.checks));
  assert.equal(result.values.activeGitCommit, 'd'.repeat(64));
  assert.equal(result.values.loggedReviewSlots, 1);
  assert.equal(result.values.activeGen, 2);
  assert.doesNotMatch(JSON.stringify(result.values), /activeFiles/u);

  const reopened = JsStore.openOrCreate({ path: session });
  try {
    reopened.setStateJson(id, { ...boundary, version: 2 }); // could be superseded by the oversized head
    reopened.setStateJson(id, { ...boundary, activeFiles: [{ content: 'b'.repeat(17 << 20) }] });
  } finally { reopened.close(); }
  const budget = fixture.inspect();
  assert.ok(budget.checks.every(check => check.ok), JSON.stringify(budget.checks));
  assert.equal(budget.checks.find(check => check.name === 'memory.store.sessions').code, 'inspection_budget');
  assert.deepEqual(budget.values, {});
  const oversizedEnd = fs.statSync(log).size;
  const afterOversized = JsStore.openOrCreate({ path: session });
  try { afterOversized.setStateJson(id, { ...boundary, version: 2 }); }
  finally { afterOversized.close(); }
  const later = fixture.inspect();
  assert.equal(later.checks.find(check => check.name === 'memory.store.sessions').ok, false,
    'F1-a: oversized frame cannot supersede a later damaged Review head');
  fs.truncateSync(log, oversizedEnd);
  const fd = fs.openSync(log, 'r+');
  try {
    const at = fs.fstatSync(fd).size - 1, byte = Buffer.alloc(1);
    fs.readSync(fd, byte, 0, 1, at);
    byte[0] ^= 1; // corrupt the CRC of the oversized frame, which must still be read and checked
    fs.writeSync(fd, byte, 0, 1, at);
  } finally { fs.closeSync(fd); }
  const damaged = fixture.inspect();
  assert.equal(damaged.checks.find(check => check.name === 'memory.store.sessions').ok, false);
  assert.equal(damaged.values.loggedReviewSlots, undefined);
});

test('2e shipped plugin reads pack and store copies only after stop; a group-writable build_app ancestor stops readback', () => {
  const w = world({ scratch: path.join(scratch, 'cli'), node: process.execPath, account: os.userInfo().username });
  const driver = path.resolve('test/kitchen/driver.mjs');
  const run = (args, extraEnv) => kitchen(w, process.execPath, [...args, '--decl', w.decl], { driver, extraEnv });
  const ok = result => {
    assert.equal(result.status, 0, result.stdout || result.stderr);
    return result.receipt.core;
  };
  const build = ok(run(['prepare'])).build_dir;
  ok(run(['start']));
  const beforeStop = ok(run(['readback'], { KITCHEN_TEST_NO_OPEN: JSON.stringify([w.paths.pack, w.paths.store]) }));
  assert.equal(beforeStop.readback.state.status, 'not_read');
  assert.equal(beforeStop.readback.state.template, undefined);
  const stop = spawnSync(path.join(w.tools, 'systemctl'), ['--user', 'stop', w.unit]);
  assert.equal(stop.status, 0);
  const roots = [w.paths.pack, w.paths.store], before = roots.map(root => treeInventory(root));
  const copy = ok(run(['readback']));
  assert.equal(copy.readback.state.status, 'ok');
  assert.equal(copy.readback.state.template.packDnaSha256, w.dna);
  assert.equal(copy.readback.state.template.loggedReviewSlots, 1);
  assert.equal(copy.readback.milestone.status, 'unsupported');
  assert.equal(copy.readback.milestone.evidence, null);
  assert.deepEqual(roots.map(root => treeInventory(root)), before);

  // Change only an ancestor of build_app, not build_app itself or the lock/recipe/plugin.
  const ancestor = path.join(build, 'host-install');
  mkdir(ancestor);
  const nestedApp = path.join(ancestor, 'app');
  fs.renameSync(path.join(build, 'app'), nestedApp);
  const lockFile = path.join(build, 'connectome.lock'), lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
  lock.connectomeHost.path = nestedApp;
  fs.writeFileSync(lockFile, JSON.stringify(lock));
  assert.equal(ok(run(['readback'])).readback.state.status, 'ok');
  fs.chmodSync(ancestor, 0o775);
  const blocked = run(['readback']);
  assert.equal(blocked.status, 3, blocked.stdout || blocked.stderr);
  const core = blocked.receipt.core;
  assert.ok(core.checks.some(check => check.name === 'readback.copy' && !check.ok), JSON.stringify(core.checks));
  assert.equal(core.readback.config.status, 'ok', 'release binding and lock still valid');
  assert.equal(core.readback.state.status, 'failed');
  assert.equal(core.readback.state.template, undefined);
  assert.equal(core.readback.milestone.status, 'unsupported');
  assert.deepEqual(roots.map(root => treeInventory(root)), before);
});

test('2i O1: one buffered read spans many tiny Chronicle frames', async () => {
  const fixture = readFixture('buffered-reader', path.resolve('test/kitchen/fake-chronicle'));
  const session = path.join(fixture.data_dir, 'sessions', 'many');
  mkdir(session);
  fs.writeFileSync(path.join(session, 'MANIFEST'), Buffer.from('5253540001', 'hex'));
  const record = Buffer.alloc(54); // one opaque byte, zero section counts and CRC32 of zero byte
  record.write('REC\0'); record[4] = 1;
  record.writeBigUInt64LE(1n, 22);
  record.writeUInt16LE(0, 38);
  record.writeUInt32LE(1, 41);
  record.writeUInt32LE(0xd202ef8d, 50);
  const frames = [];
  for (let i = 1n; i <= 8192n; i++) {
    record.writeBigUInt64LE(i, 6);
    record.writeBigUInt64LE(i, 14);
    frames.push(Buffer.from(record));
  }
  fs.writeFileSync(path.join(session, 'records.log'), Buffer.concat(frames));
  const { state } = await import('../../dist/plugins/bundle-memory.mjs');
  const original = fs.readSync;
  let reads = 0;
  const request = fixture.state();
  try {
    fs.readSync = (...args) => { reads++; return original(...args); };
    const result = state(request);
    assert.equal(result.checks.find(check => check.name === 'memory.store.sessions').ok, true);
    assert.equal(result.values.sessionCount, 1);
  } finally { fs.readSync = original; }
  assert.ok(reads < 100, 'readahead should avoid a syscall for every frame field; reads=' + reads);
});
