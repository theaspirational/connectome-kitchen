// Kitchen's own ops on the stable launcher (src/kitchen/ops.ts; docs/kitchen-cli.md, The stable launcher).
//
// The world is the connector fixture's agent (three stdio connectors with a secret file each, one websocket MCPL server
// with a token: the `connector_secrets` bindings) opted in with `launch: stable` and the test plugin test/plugins/admission.mjs
// (capability host_admission). The fake user manager runs the stable unit's ExecCondition, which is the release's own
// check revision: the real `kitchen launch-check` of the built CLI, which runs the Host-admission runner on the world's Bun
// stand-in (test/kitchen/admission-stand-in.mjs, the Host admission CLI) and then, admitted, the stand-in Host.
//
// Proved here: the opt-in is refused without a Host admission preflight (nothing written); prepare runs B's admission
// (preliminary, recorded; red = not activatable) and touches nothing of the live release A; start activates through the
// engine (one unit file, the launcher, current, admitted); the connector bindings resolve to the release's own
// <build>/secret-files and nothing reads state/secret-files; verify and readback learn current/admitted; a release its
// launch check refuses at start is CHECK_REFUSED, named, and nothing of it or of A starts; a superseded release's
// secrets go only once no start can use it; remove retains every release and admitted.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { connectorFixtures, expect, NAMES, STDIO, VALUES } from '../kitchen/connector-fixture.mjs';
import { git, kitchen, privateScratch, putObject, sha256 } from '../kitchen/world.mjs';
import { spawnSync } from 'node:child_process';
import { launcherText, unitText } from '../../dist/stable-launch.js';
import { launchCheck } from '../../dist/kitchen/launch-check.js';
import { runPlugin, PROTOCOL } from '../../dist/kitchen/plugin.js';
import { lostConversation } from '../../dist/kitchen/conversation.js';
import { OPT_IN_REFUSED } from '../../dist/kitchen/ops.js';
import { realHost } from '../../dist/io/host.js';

const root = privateScratch('stable-launch-ops');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const { launch, fixture, reports, assertIsolated } = connectorFixtures(root);

const lines = file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
const jsonl = file => lines(file).map(line => JSON.parse(line));
const calls = w => lines(path.join(w.tools, 'fake-systemd', 'calls.log'));
const unitVerbs = list => list.map(line => line.split(' ')[1]).filter(verb => ['start', 'restart', 'stop', 'daemon-reload'].includes(verb));
const admissions = w => jsonl(path.join(w.tools, 'admissions.jsonl'));
const hostRuns = w => jsonl(path.join(w.tools, 'host-executions')).map(run => run.build);
const unitState = w => { try { return fs.readFileSync(path.join(w.tools, 'fake-systemd', w.unit + '.state'), 'utf8').trim(); } catch { return 'inactive'; } };
const current = w => fs.readlinkSync(path.join(w.root, 'current'));
const admitted = w => fs.readFileSync(path.join(w.root, 'admitted'), 'utf8').split('\n')[0];
const hostCommit = w => /^  host: \{commit: ([0-9a-f]{40})/mu.exec(fs.readFileSync(w.decl, 'utf8'))[1];
/** Another release of the same agent: a declared setting the recipe binds, so the effective recipe and the build differ. */
const release = (w, greeting) => {
  const text = fs.readFileSync(w.decl, 'utf8').replace(/^settings: .*\n/mu, '');
  fs.writeFileSync(w.decl, text + 'settings: {greeting: ' + greeting + '}\n');
};
const stableWorld = (label, stable = {}) => {
  const w = fixture(label, { stable });
  fs.writeFileSync(path.join(w.tools, 'host-executions'), '');
  return w;
};
/** The stand-in Host leaves no conversation, so a start that fails says that first (test/unit/kitchen-conversation.test.js). */
const gone = w => lostConversation({ paths: { data_dir: w.paths.store } }, true) + '. ';
const secretsIn = w => fs.writeFileSync(w.paths.secrets_file, JSON.stringify(w.values) + '\n');
/** A new exact Host pin: one more commit of the world's Host repository, its bundle pinned in the declaration. */
const newHostPin = (w, label) => {
  const dir = path.join(w.work, 'host');
  fs.writeFileSync(path.join(dir, 'RELEASE'), label + '\n');
  git(['-C', dir, 'add', '--all']);
  git(['-C', dir, 'commit', '--quiet', '-m', 'host ' + label]);
  const commit = git(['-C', dir, 'rev-parse', 'HEAD']), out = path.join(w.work, 'host-' + label + '.bundle');
  git(['-C', dir, 'bundle', 'create', '--quiet', out, 'main']);
  const bytes = fs.readFileSync(out);
  putObject(w.inputs, 'connectome-host.bundle', bytes);
  const pinned = /^  host: \{commit: [0-9a-f]{40}, input: connectome-host\.bundle, sha256: [0-9a-f]{64}\}$/mu;
  const text = fs.readFileSync(w.decl, 'utf8');
  assert.match(text, pinned);
  fs.writeFileSync(w.decl, text.replace(pinned, '  host: {commit: ' + commit + ', input: connectome-host.bundle, sha256: ' + sha256(bytes) + '}'));
  return commit;
};
const SCRIPT = 'extensions/bundle-memory/scripts/preflight-bundle-memory.ts';

test('opt-in: refused before anything is written unless the plugin declares a Host admission check (no pin is required)', () => {
  const none = fixture('no-preflight', { stable: { plugin: false } });
  for (const op of ['plan', 'prepare']) {
    const core = expect(launch(none, [op]), 2, 'E_DECL');
    assert.ok(core.msg.startsWith(OPT_IN_REFUSED), core.msg);
    assert.match(core.msg, /build verify only, which is not a check of state compatibility/u);
    assert.equal(core.launch.opt_in, 'refused');
  }
  assert.equal(fs.existsSync(none.root), false, 'nothing was written under the root');
  const unsupported = fixture('unsupported-host', { stable: {} });
  fs.writeFileSync(unsupported.decl, fs.readFileSync(unsupported.decl, 'utf8').replace('config: {}', 'config: {unsupported: ' + hostCommit(unsupported) + '}'));
  const core = expect(launch(unsupported, ['prepare']), 2, 'E_DECL');
  assert.match(core.msg, /the agent's plugin names no Host admission check \(script and verdict schema\) for this release$/u);
  assert.equal(fs.existsSync(unsupported.root), false);
});

test('opt-in off (the default): the build-bound unit and its local check, no launcher, no admission, no launch receipt', () => {
  const w = fixture('off');
  expect(launch(w, ['prepare']));
  secretsIn(w);
  const started = expect(launch(w, ['start']));
  assert.equal(started.launch, undefined);
  assert.ok(started.local_check.loaded);
  assert.ok(fs.lstatSync(path.join(w.paths.unit_dir, w.unit)).isSymbolicLink());
  assert.equal(fs.existsSync(path.join(w.root, 'launch')), false);
  assert.equal(fs.existsSync(path.join(w.root, 'admitted')), false);
  assert.ok(fs.existsSync(path.join(w.root, 'state', 'secret-files', NAMES.telegram.env)));
  const verified = expect(launch(w, ['verify']));
  assert.equal(verified.launch, undefined);
  assert.equal(verified.checks.some(check => check.name === 'host.admission' || check.name === 'unit.launch'), false);
  assert.ok(verified.checks.some(check => check.name === 'unit.local_check' && check.ok));
});

let flow, A, B, C;
test('prepare A: Host admission at prepare, recorded and preliminary; nothing is activated', () => {
  flow = stableWorld('flow');
  const core = expect(launch(flow, ['prepare']));
  A = core.build_dir;
  assert.equal(core.launch.stable, true);
  assert.deepEqual(core.launch.check.slice(2), ['launch-check', '--locator', path.join(flow.root, 'kitchen', 'unit-locator')]);
  assert.equal(core.launch.host_admission.ok, true);
  assert.equal(core.launch.host_admission.preliminary, true);
  const record = JSON.parse(fs.readFileSync(core.launch.host_admission.record, 'utf8'));
  assert.equal(record.request_id, path.basename(A));
  assert.equal(record.ok, true);
  const [seen] = admissions(flow);
  assert.equal(seen.cwd, flow.paths.store, 'run in DATA_DIR');
  assert.equal(seen.data_dir, flow.paths.store);
  assert.equal(seen.script, path.join(A, 'app', 'package.json'), 'the build\'s own Host app');
  assert.equal(seen.recipe, path.join(flow.root, 'cook-config', path.basename(A), 'recipes', 'cook-recipe.json'));
  for (const server of STDIO) assert.equal(seen.files[NAMES[server].env], path.join(A, 'secret-files', NAMES[server].env), 'the release\'s own secret file');
  assert.equal(fs.existsSync(path.join(flow.root, 'current')), false);
  assert.equal(fs.existsSync(path.join(flow.paths.unit_dir, flow.unit)), false);
  assert.deepEqual(unitVerbs(calls(flow)), []);
  assert.ok(fs.existsSync(path.join(A, 'check.sha256')) && fs.existsSync(path.join(A, 'launch.env')));
});

test('start A: one unit file and the launcher; the launch check (kitchen launch-check) admits A; secrets are A\'s own', () => {
  secretsIn(flow);
  const core = expect(launch(flow, ['start']));
  const files = { unit: path.join(flow.paths.unit_dir, flow.unit), launcher: path.join(flow.root, 'launch') };
  assert.ok(fs.lstatSync(files.unit).isFile(), 'a unit file of its own, no link into a build');
  assert.equal(fs.readFileSync(files.unit, 'utf8'), unitText(files.launcher, ['--headless']));
  assert.match(fs.readFileSync(files.unit, 'utf8'), /\nExecStart=\S+\/launch run --headless\n/u);
  assert.equal(fs.existsSync(files.unit + '.d'), false, 'no drop-in, no local-check drop-in');
  assert.equal(fs.readFileSync(files.launcher, 'utf8'), launcherText(flow.root));
  assert.equal(current(flow), A);
  assert.equal(admitted(flow), A);
  assert.equal(core.local_check, null);
  assert.equal(core.launch.admitted.release, A);
  assert.equal(core.launch.refusal, null);
  assert.deepEqual(hostRuns(flow), [A]);
  // The Host is started as Cook's unit starts it (run.sh --headless: it serves), not in batch mode (no argument).
  assert.deepEqual(jsonl(path.join(flow.tools, 'host-args')), [{ build: A, args: ['--headless'] }]);
  // The start ran a fresh admission of A (the launch check) with the delivered secrets in A's own files.
  const fresh = admissions(flow).at(-1);
  assert.equal(admissions(flow).length, 2);
  assert.deepEqual(fresh.binding_match, Object.fromEntries(STDIO.map(server => [NAMES[server].env, true])));
  for (const server of STDIO) assert.equal(fs.readFileSync(path.join(A, 'secret-files', NAMES[server].env), 'utf8'), VALUES[server]);
  assert.equal(fs.existsSync(path.join(flow.root, 'state', 'secret-files')), false, 'nothing of an opted-in agent uses state/secret-files');
  assertIsolated(flow, undefined, A);
  const verified = expect(launch(flow, ['verify']));
  for (const name of ['unit.launch', 'host.admission', 'secrets_file']) assert.ok(verified.checks.find(check => check.name === name)?.ok, name);
  assert.equal(verified.checks.some(check => check.name === 'unit.local_check'), false);
  assert.equal(verified.launch.current, A);
  assert.equal(verified.launch.admitted.release, A);
  const read = launch(flow, ['readback']).receipt.core;
  for (const name of ['unit.launch', 'unit.admitted']) assert.ok(read.checks.find(check => check.name === name)?.ok, name);
  assert.equal(read.checks.some(check => check.name === 'unit.link'), false);
  assert.equal(read.readback.running.launch.admitted.release, A);
});

test('prepare B never touches the live release A: no current move, no unit write, no manager call', () => {
  const unit = path.join(flow.paths.unit_dir, flow.unit), before = { unit: fs.readFileSync(unit), ino: fs.statSync(unit).ino, calls: calls(flow).length,
    check: fs.readFileSync(path.join(A, 'check.sha256'), 'utf8'), admitted: fs.readFileSync(path.join(flow.root, 'admitted'), 'utf8') };
  release(flow, 'release-b');
  const core = expect(launch(flow, ['prepare']));
  B = core.build_dir;
  assert.notEqual(B, A);
  assert.equal(core.launch.host_admission.ok, true);
  assert.equal(current(flow), A);
  assert.ok(fs.readFileSync(unit).equals(before.unit));
  assert.equal(fs.statSync(unit).ino, before.ino);
  assert.deepEqual(unitVerbs(calls(flow).slice(before.calls)), [], 'no start, restart, stop or reload');
  assert.equal(fs.readFileSync(path.join(A, 'check.sha256'), 'utf8'), before.check);
  assert.equal(fs.readFileSync(path.join(flow.root, 'admitted'), 'utf8'), before.admitted);
  assert.equal(admissions(flow).at(-1).script, path.join(B, 'app', 'package.json'));
});

test('start B (the update\'s activation): current and admitted name B; none of A\'s secret files is deleted, each is listed', () => {
  fs.rmSync(path.join(flow.tools, 'connector-children.jsonl'), { force: true });
  // The secrets model: Kitchen deletes no file an earlier operation wrote, not even one the
  // engine wrote itself. An operator's note and a replaced file are kept like every other file of A, and listed.
  const note = path.join(A, 'secret-files', 'operator-note'), replaced = path.join(A, 'secret-files', NAMES.telegram.env);
  fs.writeFileSync(note, 'keep me\n', { mode: 0o600 });
  fs.rmSync(replaced);
  fs.writeFileSync(replaced, 'an operator\'s copy\n', { mode: 0o600 });
  assert.equal(fs.existsSync(path.join(A, 'secret-files.identity.json')), false, 'no identity record is kept');
  assert.equal(fs.existsSync(path.join(A, 'secrets.env.identity')), false);
  const files = [path.join(A, 'secrets.env'), ...fs.readdirSync(path.join(A, 'secret-files')).map(leaf => path.join(A, 'secret-files', leaf))].sort();
  const inodes = files.map(file => fs.statSync(file).ino);
  const core = expect(launch(flow, ['start']));
  assert.equal(core.activation, 'upgrade');
  assert.equal(current(flow), B);
  assert.equal(admitted(flow), B);
  assert.deepEqual(hostRuns(flow), [A, B]);
  assert.deepEqual(unitVerbs(calls(flow)).slice(-1), ['restart'], 'the unit is written once: an update restarts, it reloads nothing');
  assert.deepEqual(core.secrets_cleanup.kept, [path.basename(B)]);
  assert.deepEqual(core.secrets_cleanup.removed, []);
  assert.deepEqual(core.secrets_cleanup.left, files);
  assert.deepEqual(files.map(file => fs.statSync(file).ino), inodes, 'every file of A is left as it is');
  assert.equal(fs.readFileSync(note, 'utf8'), 'keep me\n');
  assert.equal(fs.readFileSync(replaced, 'utf8'), 'an operator\'s copy\n');
  assert.ok(fs.existsSync(path.join(A, 'check.sha256')) && fs.readdirSync(path.join(A, 'checks')).length === 1, 'the release itself stays');
  for (const server of STDIO) assert.equal(fs.readFileSync(path.join(B, 'secret-files', NAMES[server].env), 'utf8'), VALUES[server]);
  assertIsolated(flow, undefined, B);
});

test('start C refused by its launch check: CHECK_REFUSED names C; nothing of C or of B starts; current and the unit are left', () => {
  release(flow, 'release-c');
  C = expect(launch(flow, ['prepare'])).build_dir;
  fs.writeFileSync(path.join(flow.tools, 'admission'), 'refuse\n');
  const before = hostRuns(flow).length;
  const result = launch(flow, ['start']);
  assert.equal(result.status, 1, result.stdout);
  const core = result.receipt.core;
  assert.ok(core.msg.startsWith(gone(flow) + 'release ' + path.basename(C) + ': CHECK_REFUSED: '), core.msg);
  assert.equal(core.launch.refusal, 'CHECK_REFUSED');
  assert.equal(core.rollback.confirmed, false);
  assert.match(core.rollback.detail, /^CHECK_REFUSED: /u);
  assert.equal(hostRuns(flow).length, before, 'nothing ran: not C, and B was not started again');
  assert.equal(unitState(flow), 'inactive');
  assert.equal(current(flow), C, 'current is left naming C (the operator decides)');
  assert.ok(fs.existsSync(path.join(C, '.refused')) && !fs.existsSync(path.join(C, '.launched')));
  assert.equal(admissions(flow).at(-1).script, path.join(C, 'app', 'package.json'), 'the refusal is C\'s own check');
  assert.equal(fs.existsSync(path.join(flow.root, 'launch.hold')), false);
  assert.equal(fs.existsSync(path.join(flow.root, 'admitted')), false, 'no admission: the check removes the record first');
  fs.rmSync(path.join(flow.tools, 'admission'));
});

test('remove: the unit file, its wants link and the launcher go; every release, its checks and secrets, and admitted stay', () => {
  const core = expect(launch(flow, ['remove']));
  for (const file of [path.join(flow.paths.unit_dir, flow.unit), path.join(flow.paths.unit_dir, 'default.target.wants', flow.unit),
    path.join(flow.root, 'launch'), path.join(flow.root, 'current')]) assert.equal(fs.existsSync(file), false, file);
  for (const build of [A, B, C]) assert.ok(fs.existsSync(path.join(build, 'check.sha256')), build);
  for (const server of STDIO) assert.ok(fs.existsSync(path.join(B, 'secret-files', NAMES[server].env)));
  assert.deepEqual(core.retained.launch.records, ['admitted', 'launch.nonce', 'launch.hold'].map(leaf => path.join(flow.root, leaf)));
  assert.ok(fs.existsSync(path.join(flow.root, 'launch.nonce')));
});

test('superseded secrets: Kitchen lists them and deletes none, whatever current, admitted and the hold say', async () => {
  const { releaseSecretsLeft } = await import('../../dist/kitchen/owned-build.js');
  const held = path.join(C, 'secret-files', NAMES.telegram.env);
  assert.ok(fs.existsSync(held), 'C (refused at start) still has its own secret files');
  const list = () => releaseSecretsLeft(flow.root, path.basename(B), process.geteuid());
  const first = list();
  assert.deepEqual(first.removed, []);
  assert.ok(first.left.includes(held) && first.left.includes(path.join(C, 'secrets.env')), JSON.stringify(first));
  assert.ok(!first.left.some(file => file.startsWith(B + '/')), 'the started release is not listed');
  fs.symlinkSync(B, path.join(flow.root, 'current'));
  fs.writeFileSync(path.join(flow.root, 'admitted'), B + '\n' + 'f'.repeat(64) + '\n' + '0'.repeat(32) + '\n', { mode: 0o600 });
  assert.deepEqual(list(), first, 'established or not, nothing is deleted');
  assert.ok(fs.existsSync(held));
  assert.ok(fs.existsSync(path.join(C, 'check.sha256')), 'the release itself stays');
});

test('prepare: a red Host admission is recorded and the release is not activatable; start refuses before any change', () => {
  const w = stableWorld('red-at-prepare');
  fs.writeFileSync(path.join(w.tools, 'admission'), 'refuse\n');
  const result = launch(w, ['prepare']);
  const core = expect(result, 3, 'E_CHECK');
  assert.equal(core.msg, 'release ' + core.request_id + ' is prepared, and its Host admission refused (refused: connector-tool-prefix): not activatable');
  assert.equal(core.launch.host_admission.ok, false);
  secretsIn(w);
  const verified = expect(launch(w, ['verify']), 3, 'E_CHECK');
  assert.match(verified.checks.find(check => check.name === 'host.admission').detail, /refused \(refused: connector-tool-prefix\): not activatable$/u);
  const started = expect(launch(w, ['start']), 3, 'E_CHECK');
  assert.match(started.msg, /host\.admission/u);
  assert.equal(fs.existsSync(path.join(w.root, 'current')), false);
  assert.deepEqual(unitVerbs(calls(w)), []);
});

test('prepare: a build whose Host app lacks the named preflight script is not activatable (script-missing)', () => {
  const w = stableWorld('script-missing', { config: { script: 'extensions/bundle-memory/scripts/preflight-bundle-memory.ts' } });
  const core = expect(launch(w, ['prepare']), 3, 'E_CHECK');
  assert.match(core.msg, /refused \(script-missing\): the build's Host has no supported admission preflight: not activatable$/u);
  assert.deepEqual(admissions(w), [], 'nothing was started');
});

test('launch-check: a Host admission past its bound is a refusal (timeout), inside the unit\'s start bound', () => {
  const w = stableWorld('admission-timeout');
  const build = expect(launch(w, ['prepare'])).build_dir;
  secretsIn(w);
  expect(launch(w, ['start']));
  fs.writeFileSync(path.join(w.tools, 'admission'), 'hang\n');
  const above = new Set(); for (let at = path.dirname(w.scratch); ; at = path.dirname(at)) { above.add(at); if (at === '/') break; }
  const host = { ...realHost, lstat: target => above.has(target) ? { mode: fs.constants.S_IFDIR | 0o755, uid: 0, gid: 0 } : realHost.lstat(target) };
  const started = Date.now();
  const result = launchCheck(path.join(w.root, 'kitchen', 'unit-locator'), build, host, undefined, { admissionTimeoutMs: 1500 });
  assert.equal(result.status, 3);
  assert.match(result.core.checks.find(check => check.name === 'host.admission').detail, /refused \(timeout\)/u);
  assert.ok(Date.now() - started < 30_000);
  fs.rmSync(path.join(w.tools, 'admission'));
});

test('launch-check: an opted-in release whose plugin names no preflight is refused, never passed on the build verify alone', () => {
  const w = stableWorld('launch-unnamed');
  const build = expect(launch(w, ['prepare'])).build_dir;
  secretsIn(w);
  expect(launch(w, ['start']));
  const above = new Set(); for (let at = path.dirname(w.scratch); ; at = path.dirname(at)) { above.add(at); if (at === '/') break; }
  const host = { ...realHost, lstat: target => above.has(target) ? { mode: fs.constants.S_IFDIR | 0o755, uid: 0, gid: 0 } : realHost.lstat(target) };
  const result = launchCheck(path.join(w.root, 'kitchen', 'unit-locator'), build, host, undefined, { preflight: () => null });
  assert.equal(result.status, 3);
  assert.equal(result.core.host_admission, 'unnamed');
  assert.match(result.core.checks.find(check => check.name === 'host.admission').detail, /opted in to the stable launcher/u);
});

test('bundle-memory plugin: declares one check (script and verdict schema) for any Host commit; no pin is a key', () => {
  const bytes = fs.readFileSync(path.resolve('dist/plugins/bundle-memory.mjs'));
  const ask = commit => runPlugin(process.execPath, bytes, sha256(bytes), { protocol: PROTOCOL, hook: 'host_admission', config: {}, host: { commit } });
  const named = ask('a7e82f562e0ae68e7e43766d29ae53e6abdde195');
  assert.ok('result' in named, JSON.stringify(named));
  assert.equal(named.result.preflight.script, 'extensions/bundle-memory/scripts/preflight-bundle-memory.ts');
  assert.deepEqual(named.result.preflight.schema.facts.map(([name]) => name),
    ['extensions', 'migrationPending', 'sessionIds', 'notOptedIn', 'memoryConnectors', 'connectors', 'reselects']);
  assert.ok(Object.hasOwn(named.result.preflight.schema.codes['host-isolation'], 'connector-tool-prefix'));
  // Any other pin: the same check is named; the release's own Host app decides.
  for (const commit of ['c'.repeat(40), 'b'.repeat(40)]) assert.deepEqual(ask(commit), named, commit);
});

test('bundle-memory plugin at a new pin (not a7e82f56): a target Host that carries the script is accepted and admitted', () => {
  const w = stableWorld('bundle-memory-new-pin', { plugin: 'bundle-memory', hostScripts: ['extensions/bundle-memory/scripts/preflight-bundle-memory.ts'] });
  assert.notEqual(hostCommit(w), 'a7e82f562e0ae68e7e43766d29ae53e6abdde195');
  const prepared = expect(launch(w, ['prepare']));
  const build = prepared.build_dir;
  assert.equal(prepared.launch.host_admission.ok, true);
  const record = JSON.parse(fs.readFileSync(prepared.launch.host_admission.record, 'utf8'));
  assert.equal(record.script, 'extensions/bundle-memory/scripts/preflight-bundle-memory.ts');
  assert.equal(record.host_commit, hostCommit(w));
  assert.equal(admissions(w).at(-1).script, path.join(build, 'app', 'extensions/bundle-memory/scripts/preflight-bundle-memory.ts'), 'the release\'s own Host app');
  secretsIn(w);
  const started = expect(launch(w, ['start']));
  assert.equal(started.launch.admitted.release, build);
  assert.equal(admitted(w), build);
  assert.equal(admissions(w).length, 2, 'the start\'s own launch check ran the same check again');
  assert.equal(admissions(w).at(-1).script, path.join(build, 'app', 'extensions/bundle-memory/scripts/preflight-bundle-memory.ts'));
  assert.deepEqual(hostRuns(w), [build]);
});

test('bundle-memory plugin: a target Host without the script is refused for the opt-in (script-missing), not on its pin', () => {
  const w = stableWorld('bundle-memory-no-script', { plugin: 'bundle-memory' });
  const core = expect(launch(w, ['prepare']), 3, 'E_CHECK');
  assert.match(core.msg, /refused \(script-missing\): the build's Host has no supported admission preflight: not activatable$/u);
  assert.doesNotMatch(core.msg, /commit|pin/u);
  assert.deepEqual(admissions(w), [], 'nothing was started');
  secretsIn(w);
  expect(launch(w, ['start']), 3, 'E_CHECK');
  assert.equal(fs.existsSync(path.join(w.root, 'current')), false);
  assert.deepEqual(unitVerbs(calls(w)), []);
});

test('plugin protocol: a host_admission answer outside the closed schema is refused', () => {
  const answer = body => {
    const source = Buffer.from('export function host_admission(request) { return ' + JSON.stringify({ protocol: PROTOCOL, hook: 'host_admission', ...body }) + '; }\n');
    return runPlugin(process.execPath, source, sha256(source), { protocol: PROTOCOL, hook: 'host_admission', config: {}, host: { commit: 'a'.repeat(40) } });
  };
  const schema = { facts: [['connectors', 'count']], codes: { recipe: { ok: [[], []] }, 'host-isolation': { ok: [['connectors'], []] } }, errors: [] };
  assert.ok('result' in answer({ preflight: { script: 'scripts/pilot/x.ts', schema } }));
  for (const [label, body] of Object.entries({
    'an absolute script': { preflight: { script: '/x.ts', schema } },
    'a parent segment': { preflight: { script: 'scripts/../x.ts', schema } },
    'an unknown fact': { preflight: { script: 'x.ts', schema: { ...schema, codes: { ...schema.codes, recipe: { ok: [['other'], []] } } } } },
    'no ok code': { preflight: { script: 'x.ts', schema: { ...schema, codes: { ...schema.codes, recipe: { 'recipe-invalid': [[], []] } } } } },
    'a third check': { preflight: { script: 'x.ts', schema: { ...schema, codes: { ...schema.codes, other: { ok: [[], []] } } } } },
    'an extra field': { preflight: null, extra: true },
  })) assert.deepEqual(answer(body), { failure: 'schema' }, label);
});

test('kitchen update on the stable launcher: prepare B (admitted at prepare), activate B; a B its launch check refuses is CHECK_REFUSED', async () => {
  const { releaseWorld } = await import('../kitchen/upgrade-world.mjs');
  const { kitchen } = await import('../kitchen/world.mjs');
  const driver = path.resolve('test/kitchen/driver.mjs');
  const { w, b, t2, commitTemplate } = releaseWorld({ scratch: path.join(root, 'update'), admission: true });
  fs.writeFileSync(path.join(w.tools, 'host-executions'), '');
  const run = (op, extra = []) => kitchen(w, process.execPath, [op, '--decl', w.decl, ...extra], { driver });
  for (const op of ['fetch', 'prepare', 'start']) expect(run(op));
  const A = current(w);
  assert.equal(admitted(w), A);
  // update to B: fetch, transition, declaration, plan, prepare (B's Host admission), verify, start (B's launch check).
  const updated = expect(run('update'));
  assert.deepEqual(updated.target_extends, b);
  assert.equal(updated.activation, 'active');
  const B = updated.steps.start.core.build_dir;
  assert.notEqual(B, A);
  assert.equal(updated.steps.prepare.core.launch.host_admission.ok, true);
  assert.ok(updated.steps.verify.core.checks.find(check => check.name === 'host.admission').ok);
  assert.equal(updated.steps.start.core.launch.admitted.release, B);
  assert.equal(current(w), B);
  assert.deepEqual(hostRuns(w), [A, B]);
  // update to C, whose launch check refuses at start after a green prepare: no rollback, the declaration stays C's.
  const t3 = structuredClone(t2);
  t3.profile.version = 3;
  t3.agent.model = 'third-template-default';
  const c = commitTemplate(t3);
  fs.writeFileSync(path.join(w.tools, 'admission'), 'admit-once\n');
  const refused = run('update');
  assert.equal(refused.status, 1, refused.stdout);
  const core = refused.receipt.core;
  assert.equal(core.failed_step, 'start');
  assert.equal(core.activation, 'check_refused');
  assert.equal(core.declaration, 'target', 'current names C: the declaration is not restored to B\'s');
  assert.deepEqual(JSON.parse(fs.readFileSync(w.decl, 'utf8')).extends, c);
  const start = core.steps.start.core;
  const C = start.build_dir;
  assert.ok(start.msg.startsWith('release ' + path.basename(C) + ': CHECK_REFUSED: '), start.msg);
  assert.equal(start.launch.refusal, 'CHECK_REFUSED');
  assert.equal(current(w), C);
  assert.deepEqual(hostRuns(w), [A, B], 'nothing of C ran, and B was not started again');
  assert.equal(unitState(w), 'inactive');
});

// An operator's replacement of A's secrets.env (in place: the same inode, agent-owned,
// regular, one link) is not the file the engine wrote. Guards against start B deleting it (an inode compared at cleanup only).
test('start B keeps A\'s secrets.env an operator edited in place (same inode), and lists it; no identity record is written', () => {
  const w = stableWorld('env-replaced');
  const a = expect(launch(w, ['prepare'])).build_dir;
  secretsIn(w);
  expect(launch(w, ['start']));
  const env = path.join(a, 'secrets.env');
  const info = fs.lstatSync(env, { bigint: true });
  release(w, 'release-b');
  const b = expect(launch(w, ['prepare'])).build_dir;
  fs.writeFileSync(env, 'OPERATOR_NOTE="kept"\n');
  assert.equal(fs.lstatSync(env, { bigint: true }).ino, info.ino);
  const core = expect(launch(w, ['start']));
  assert.equal(current(w), b);
  assert.equal(fs.readFileSync(env, 'utf8'), 'OPERATOR_NOTE="kept"\n', 'kept');
  assert.ok(core.secrets_cleanup.left.includes(env), JSON.stringify(core.secrets_cleanup));
  for (const build of [a, b]) assert.equal(fs.existsSync(path.join(build, 'secrets.env.identity')), false);
});

// A start of the stopped, deployed release whose restart is cut off by a timeout after
// the Host ran. Guards against reporting "previous deployment restored" with no refusal and no reconciliation.
test('cold start of the deployed release, restart cut off after the Host ran: reconciled, ROLLBACK_REFUSED, never "restored", nothing started again', () => {
  const w = stableWorld('cold-timeout');
  const a = expect(launch(w, ['prepare'])).build_dir;
  secretsIn(w);
  expect(launch(w, ['start']));
  assert.equal(spawnSync(path.join(w.tools, 'systemctl'), ['--user', 'stop', w.unit]).status, 0);
  assert.equal(unitState(w), 'inactive');
  fs.writeFileSync(path.join(w.tools, 'fake-systemd', 'timeout-after-start'), '');
  const before = calls(w).length, runs = hostRuns(w).length;
  const result = launch(w, ['start']);
  assert.equal(result.status, 1, result.stdout);
  const core = result.receipt.core;
  assert.equal(core.activation, 'same_release');
  assert.doesNotMatch(core.msg, /restored/u);
  assert.ok(core.msg.startsWith(gone(w) + 'release ' + path.basename(a) + ': ROLLBACK_REFUSED: '), core.msg);
  assert.equal(core.launch.refusal, 'ROLLBACK_REFUSED');
  assert.equal(core.launch.reconciled.launched, true);
  assert.equal(core.launch.reconciled.admitted_nonce_matches, true);
  assert.equal(core.launch.reconciled.unit_stopped, true);
  assert.equal(core.rollback.confirmed, false);
  assert.deepEqual(unitVerbs(calls(w).slice(before)), ['daemon-reload', 'restart', 'stop'], 'stopped once; nothing started again');
  assert.equal(hostRuns(w).length, runs + 1, 'the Host ran once, by that restart');
  assert.equal(unitState(w), 'inactive');
  assert.equal(current(w), a);
  assert.equal(fs.existsSync(path.join(w.root, 'launch.hold')), false);
});

// The same cold start, with Kitchen's gate refusing before the restart is sent: no restart, so the receipt names no
// restart nonce (service_manager_start null), and with no check begun the unit is back where it was.
test('cold start of the deployed release, Kitchen\'s gate refuses before the restart is sent: no restart nonce in the receipt, back to stopped', () => {
  const w = stableWorld('cold-gate');
  const a = expect(launch(w, ['prepare'])).build_dir;
  secretsIn(w);
  expect(launch(w, ['start']));
  assert.equal(spawnSync(path.join(w.tools, 'systemctl'), ['--user', 'stop', w.unit]).status, 0);
  fs.writeFileSync(path.join(w.tools, 'fake-systemd', 'fail-show-when'), path.join(w.root, 'launch.hold'));
  const before = calls(w).length, runs = hostRuns(w).length;
  const result = launch(w, ['start']);
  assert.equal(result.status, 1, result.stdout);
  const core = result.receipt.core;
  assert.equal(fs.existsSync(path.join(w.tools, 'fake-systemd', 'fail-show-when')), false, 'the gate\'s show failed');
  assert.equal(core.activation, 'same_release');
  assert.match(core.msg, /service-manager gate refused/u, core.msg);
  assert.equal(core.launch.refusal, null, core.msg);
  assert.equal(core.launch.reconciled.nonce, null, 'no restart was sent');
  assert.equal(core.launch.reconciled.unit_stopped, true);
  assert.deepEqual(unitVerbs(calls(w).slice(before)), ['daemon-reload', 'stop'], 'no restart');
  assert.equal(hostRuns(w).length, runs, 'the Host did not run');
  assert.equal(unitState(w), 'inactive');
  assert.equal(current(w), a);
  assert.equal(fs.existsSync(path.join(w.root, 'launch.hold')), false);
});

// A stopped upgrade refused by B's check, after which the manager shows another fragment under the unit's name. The
// engine proves the unit is the candidate's before its stop: it is not, so no stop is sent. That failed proof is no lost
// stop reply: the hold stays and the recovery failed; nothing is judged (no refusal) from the other unit's state.
test('stopped upgrade: B refused, then another fragment under the name: no stop, the hold stays, a failed recovery and no verdict', () => {
  const w = stableWorld('stopped-foreign');
  const a = expect(launch(w, ['prepare'])).build_dir;
  secretsIn(w);
  expect(launch(w, ['start']));
  assert.equal(spawnSync(path.join(w.tools, 'systemctl'), ['--user', 'stop', w.unit]).status, 0);
  release(w, 'release-b');
  const b = expect(launch(w, ['prepare'])).build_dir;
  fs.writeFileSync(path.join(w.tools, 'admission'), 'refuse\n');
  fs.writeFileSync(path.join(w.tools, 'fake-systemd', 'foreign-fragment-when'), path.join(b, '.refused'));
  const before = calls(w).length, runs = hostRuns(w).length;
  const result = launch(w, ['start']);
  assert.equal(result.status, 1, result.stdout);
  const core = result.receipt.core;
  assert.ok(fs.existsSync(path.join(b, '.refused')), 'B\'s check refused it');
  assert.equal(core.launch.refusal, null, core.msg);
  assert.equal(core.launch.reconciled ?? null, null, 'nothing read back from another fragment');
  assert.equal(core.rollback.confirmed, false);
  assert.ok(!unitVerbs(calls(w).slice(before)).includes('stop'), 'no stop sent');
  assert.equal(hostRuns(w).length, runs, 'nothing ran');
  assert.equal(current(w), b);
  assert.ok(a !== b);
  assert.equal(fs.existsSync(path.join(w.root, 'launch.hold')), true, 'held: nothing starts');
  fs.rmSync(path.join(w.tools, 'admission'));
});

test('start B: Kitchen\'s gate refuses before the restart is sent (the manager did not answer): no restart of B, A restored and restarted', () => {
  const w = stableWorld('gate-before-restart');
  const a = expect(launch(w, ['prepare'])).build_dir;
  secretsIn(w);
  expect(launch(w, ['start']));
  release(w, 'release-b');
  const b = expect(launch(w, ['prepare'])).build_dir;
  // The first show once the engine armed its hold (just before its restart) is the gate's: it fails.
  fs.writeFileSync(path.join(w.tools, 'fake-systemd', 'fail-show-when'), path.join(w.root, 'launch.hold'));
  const before = calls(w).length, runs = hostRuns(w).length;
  const result = launch(w, ['start']);
  assert.equal(result.status, 1, result.stdout);
  const core = result.receipt.core;
  assert.equal(fs.existsSync(path.join(w.tools, 'fake-systemd', 'fail-show-when')), false, 'the gate\'s show failed');
  assert.match(core.msg, /service-manager gate refused/u, core.msg);
  assert.equal(core.launch.refusal, null, core.msg);
  assert.equal(core.rollback.confirmed, true, core.rollback.detail);
  assert.deepEqual(unitVerbs(calls(w).slice(before)), ['stop', 'restart'], 'no restart of B was sent; A was stopped, then restarted');
  assert.deepEqual(hostRuns(w).slice(runs), [a], 'nothing of B ran; A runs again');
  assert.equal(current(w), a);
  assert.equal(admitted(w), a);
  assert.equal(unitState(w), 'active');
  assert.ok(!fs.existsSync(path.join(b, '.checking')));
  assert.equal(fs.existsSync(path.join(w.root, 'launch.hold')), false);
});

/** A start with a CommonJS preload (a fault injected into Kitchen's own process): `script` is the preload's source. */
const startWith = (w, label, script) => {
  const shim = path.join(w.tools, label + '.cjs');
  fs.writeFileSync(shim, script);
  return kitchen(w, process.execPath, ['start', '--decl', w.decl], { driver: path.resolve('test/kitchen/driver.mjs'), extraEnv: { NODE_OPTIONS: '--require=' + shim } });
};
/** The hold refuses every start: there, not armed for the nonce `launch.nonce` names; an external restart runs no Host. */
const assertHeld = (w, label) => {
  const hold = path.join(w.root, 'launch.hold'), nonce = path.join(w.root, 'launch.nonce');
  assert.equal(fs.existsSync(hold), true, label + ': the hold is there');
  if (fs.existsSync(nonce)) assert.ok(!fs.readFileSync(hold, 'utf8').startsWith(fs.readFileSync(nonce, 'utf8')), label + ': not armed for the last nonce');
  const runs = hostRuns(w).length;
  spawnSync(path.join(w.tools, 'systemctl'), ['--user', 'restart', w.unit]);
  assert.equal(hostRuns(w).length, runs, label + ': an external restart runs no Host');
};

// A root an earlier Kitchen release installed: its launcher, recorded as owned. The next start of the deployed release
// replaces it, and the save of the ownership record fails once after the new launcher is written. The rollback is
// confirmed only with the record persisted and read back: the root stays manageable (the next start and remove).
test('start replacing the former launcher, the record\'s save fails once after the new launcher is written: restored with the record persisted; the next start and remove go through', () => {
  const w = stableWorld('former-launcher-record');
  const a = expect(launch(w, ['prepare'])).build_dir;
  secretsIn(w);
  expect(launch(w, ['start']));
  const launcher = path.join(w.root, 'launch'), manifestFile = path.join(w.root, 'state', 'ownership.json');
  const nowLauncher = launcherText(w.root), formerLauncher = nowLauncher.replace(' && rm -f -- "$b/.refused"', '');
  fs.writeFileSync(launcher, formerLauncher);
  fs.writeFileSync(manifestFile, fs.readFileSync(manifestFile, 'utf8').replace(sha256(nowLauncher), sha256(formerLauncher)));
  const fired = path.join(w.tools, 'record-fault-fired');
  const result = startWith(w, 'record-fault', `const fs = require('node:fs'), rename = fs.renameSync;
fs.renameSync = (from, to) => {
  if (String(to) === ${JSON.stringify(manifestFile)} && !fs.existsSync(${JSON.stringify(fired)})
    && fs.readFileSync(${JSON.stringify(launcher)}, 'utf8') === ${JSON.stringify(nowLauncher)}) {
    fs.writeFileSync(${JSON.stringify(fired)}, '');
    throw Object.assign(new Error('EIO: injected'), { code: 'EIO', errno: -5, syscall: 'rename' });
  }
  return rename(from, to);
};
`);
  assert.equal(fs.existsSync(fired), true, 'the save failed once');
  assert.equal(result.status, 1, result.stdout);
  const core = result.receipt.core;
  assert.equal(core.rollback.confirmed, true, core.msg);
  assert.match(core.msg, /kitchen confirmed the previous deployment restored/u);
  assert.equal(fs.readFileSync(launcher, 'utf8'), nowLauncher);
  const manifest = fs.readFileSync(manifestFile, 'utf8');
  assert.ok(manifest.includes(sha256(nowLauncher)) && !manifest.includes(sha256(formerLauncher)), 'the record on disk holds the launcher on disk');
  assert.equal(current(w), a);
  assert.equal(unitState(w), 'active');
  expect(launch(w, ['start']));
  expect(launch(w, ['remove']));
  assert.equal(fs.existsSync(launcher), false);
});

// A running upgrade whose restart of B Kitchen's gate refused: the manager shows another fragment under the name once
// the hold is armed. The recovery's stop needs the same proof as a stopped upgrade's: no stop is sent to that unit. A
// failed recovery: no verdict, the hold stays and refuses every start.
test('start B, running: the gate refuses B\'s restart (another fragment under the name): no stop is sent to it, a failed recovery, the hold stays', () => {
  const w = stableWorld('running-foreign');
  expect(launch(w, ['prepare']));
  secretsIn(w);
  expect(launch(w, ['start']));
  release(w, 'release-b');
  const b = expect(launch(w, ['prepare'])).build_dir;
  const trigger = path.join(w.tools, 'fake-systemd', 'foreign-fragment-when');
  fs.writeFileSync(trigger, path.join(w.root, 'launch.hold'));
  const before = calls(w).length, runs = hostRuns(w).length;
  const result = launch(w, ['start']);
  assert.equal(result.status, 1, result.stdout);
  const core = result.receipt.core;
  assert.match(core.msg, /service-manager gate refused/u, core.msg);
  assert.equal(core.launch.refusal, null, core.msg);
  assert.equal(core.launch.reconciled ?? null, null, 'nothing read back from another fragment');
  assert.equal(core.rollback.confirmed, false);
  assert.deepEqual(unitVerbs(calls(w).slice(before)), [], 'no stop sent, nothing started');
  assert.equal(hostRuns(w).length, runs);
  assert.equal(unitState(w), 'active', 'the unit under the name was left as it was');
  assert.equal(current(w), b);
  fs.rmSync(trigger);
  assertHeld(w, 'foreign fragment');
});

// A cold start of the deployed release: once the nonce is written, a same-name unit from another fragment is loaded and
// running, and Kitchen's gate refuses the restart. The recovery's stop needs the same proof as an upgrade's: no stop is
// sent to that unit. A failed recovery: no verdict, nothing read back from it, the hold stays and refuses every start.
test('cold start of the deployed release: the gate refuses the restart (another fragment under the name, running): no stop is sent to it, a failed recovery, the hold stays', () => {
  const w = stableWorld('cold-foreign');
  const a = expect(launch(w, ['prepare'])).build_dir;
  secretsIn(w);
  expect(launch(w, ['start']));
  assert.equal(spawnSync(path.join(w.tools, 'systemctl'), ['--user', 'stop', w.unit]).status, 0);
  const state = path.join(w.tools, 'fake-systemd'), trigger = path.join(state, 'foreign-fragment-when');
  fs.writeFileSync(trigger, path.join(w.root, 'launch.hold'));
  const before = calls(w).length, runs = hostRuns(w).length;
  const result = startWith(w, 'cold-foreign', `const fs = require('node:fs'), rename = fs.renameSync;
fs.renameSync = (from, to) => {
  const result = rename(from, to);
  if (String(to) === ${JSON.stringify(path.join(w.root, 'launch.nonce'))}) fs.writeFileSync(${JSON.stringify(path.join(state, w.unit + '.state'))}, 'active');
  return result;
};
`);
  assert.equal(result.status, 1, result.stdout);
  assert.deepEqual(unitVerbs(calls(w).slice(before)), ['daemon-reload'], 'no stop sent, nothing started');
  assert.equal(unitState(w), 'active', 'the unit under the name was left as it was');
  assert.equal(hostRuns(w).length, runs);
  const core = result.receipt.core;
  assert.equal(core.activation, 'same_release');
  assert.match(core.msg, /service-manager gate refused/u, core.msg);
  assert.equal(core.launch.refusal, null, core.msg);
  assert.equal(core.launch.reconciled ?? null, null, 'nothing read back from another fragment');
  assert.equal(core.rollback.confirmed, false);
  assert.equal(current(w), a);
  fs.rmSync(trigger);
  assertHeld(w, 'foreign fragment');
});

// A first start whose nonce cannot be written (no restart sent): the recovery holds, stops the root's unit (shown as the
// root's), removes current, and takes the install back, which stops the unit again. Once current is removed, a same-name
// unit from another fragment is loaded and running: the second stop needs its own proof, so none is sent to that unit,
// and the rollback is not confirmed; the hold stays. Without the other fragment, the install is taken back as before.
for (const foreign of [false, true]) {
  test('first start, the nonce cannot be written: ' + (foreign
    ? 'another fragment under the name once current is removed: no second stop is sent to it, not confirmed, the hold stays'
    : 'taken back as before (stopped twice, the root\'s unit each time), confirmed'), () => {
    const w = stableWorld('first-' + (foreign ? 'foreign' : 'own'));
    expect(launch(w, ['prepare']));
    secretsIn(w);
    const state = path.join(w.tools, 'fake-systemd'), trigger = path.join(state, 'foreign-fragment-when');
    const before = calls(w).length;
    const result = startWith(w, 'first-' + (foreign ? 'foreign' : 'own'), `const fs = require('node:fs'), rename = fs.renameSync, unlink = fs.unlinkSync;
fs.renameSync = (from, to) => {
  if (String(to) === ${JSON.stringify(path.join(w.root, 'launch.nonce'))}) throw Object.assign(new Error('injected nonce write'), {code: 'EIO'});
  return rename(from, to);
};
fs.unlinkSync = target => {
  const result = unlink(target);
  if (${foreign} && String(target) === ${JSON.stringify(path.join(w.root, 'current'))}) {
    fs.writeFileSync(${JSON.stringify(trigger)}, ${JSON.stringify(path.join(w.root, 'launch.hold'))});
    fs.writeFileSync(${JSON.stringify(path.join(state, w.unit + '.state'))}, 'active');
  }
  return result;
};
`);
    assert.equal(result.status, 1, result.stdout);
    assert.equal(fs.existsSync(trigger), foreign, 'the other fragment appears only in the fault case');
    assert.equal(fs.existsSync(path.join(w.root, 'current')), false, 'current removed');
    assert.deepEqual(hostRuns(w), [], 'no Host ran');
    const core = result.receipt.core;
    assert.equal(core.launch.refusal, null, core.msg);
    if (foreign) {
      assert.deepEqual(unitVerbs(calls(w).slice(before)), ['daemon-reload', 'stop'], 'the root\'s unit stopped once; no stop to the other fragment');
      assert.equal(unitState(w), 'active', 'the unit under the name was left as it was');
      assert.equal(core.rollback.confirmed, false, core.msg);
      fs.rmSync(trigger);
      assertHeld(w, 'foreign fragment');
    } else {
      assert.deepEqual(unitVerbs(calls(w).slice(before)), ['daemon-reload', 'stop', 'stop', 'daemon-reload'], 'as before');
      assert.equal(unitState(w), 'inactive');
      assert.equal(core.rollback.confirmed, true, core.msg);
      assert.equal(fs.existsSync(path.join(w.root, 'launch.hold')), false);
    }
  });
}

// B's nonce cannot be written (no restart of B); the recovery stops the unit and moves current back to A; then Kitchen's
// gate refuses the restart of A that restores it (the manager did not answer). Not confirmed, and the hold the restore
// had armed for A's nonce is a plain hold again: an external restart runs no Host until the operator decides.
test('start B: B\'s nonce cannot be written, then the gate refuses the restart of A that restores it: not confirmed, a plain hold, nothing starts', () => {
  const w = stableWorld('rollback-restart-refused');
  const a = expect(launch(w, ['prepare'])).build_dir;
  secretsIn(w);
  expect(launch(w, ['start']));
  release(w, 'release-b');
  expect(launch(w, ['prepare']));
  const state = path.join(w.tools, 'fake-systemd'), counted = path.join(w.tools, 'nonce-writes');
  const before = calls(w).length, runs = hostRuns(w).length;
  const result = startWith(w, 'nonce-fault', `const fs = require('node:fs'), rename = fs.renameSync;
let count = 0;
fs.renameSync = (from, to) => {
  if (String(to) === ${JSON.stringify(path.join(w.root, 'launch.nonce'))}) {
    fs.writeFileSync(${JSON.stringify(counted)}, String(++count));
    if (count === 1) throw Object.assign(new Error('EIO: injected'), { code: 'EIO', errno: -5, syscall: 'rename' });
    if (count === 2) fs.writeFileSync(${JSON.stringify(path.join(state, 'fail-show-when'))}, ${JSON.stringify(path.join(w.root, 'launch.hold'))});
  }
  return rename(from, to);
};
`);
  assert.equal(fs.readFileSync(counted, 'utf8'), '2', 'B\'s nonce write failed; A\'s was written');
  assert.equal(fs.existsSync(path.join(state, 'fail-show-when')), false, 'the gate\'s show before A\'s restart failed');
  assert.equal(result.status, 1, result.stdout);
  const core = result.receipt.core;
  assert.equal(core.launch.refusal, null, core.msg);
  assert.equal(core.rollback.confirmed, false, core.msg);
  assert.match(core.msg, /kitchen could NOT confirm rollback/u);
  assert.deepEqual(unitVerbs(calls(w).slice(before)), ['stop'], 'no restart of B or A was sent');
  assert.equal(hostRuns(w).length, runs);
  assert.equal(unitState(w), 'inactive');
  assert.equal(current(w), a);
  assertHeld(w, 'failed restore');
});

// No generic pair gate for an opted-in agent: a new exact Host pin carrying the same check is not refused at start
// for want of a plugin compatibility check ("the target has no compatibility check").
test('no pair gate: a new exact Host pin carrying the same check: prepare admits it, start activates it on its own launch check; no pair gate', () => {
  const w = stableWorld('new-host-pin', { plugin: 'bundle-memory', hostScripts: [SCRIPT] });
  const a = expect(launch(w, ['prepare'])).build_dir;
  secretsIn(w);
  expect(launch(w, ['start']));
  const first = hostCommit(w), commit = newHostPin(w, 'b');
  assert.notEqual(commit, first);
  const prepared = expect(launch(w, ['prepare']));
  const b = prepared.build_dir;
  assert.notEqual(b, a);
  assert.equal(prepared.launch.host_admission.ok, true);
  assert.equal(JSON.parse(fs.readFileSync(prepared.launch.host_admission.record, 'utf8')).host_commit, commit);
  const runs = admissions(w).length;
  const started = expect(launch(w, ['start']));
  assert.equal(started.activation, 'upgrade');
  assert.equal(started.compatibility.basis, 'host_admission');
  assert.equal(started.compatibility.decided, true);
  assert.ok(started.checks.find(check => check.name === 'template.compatibility').ok);
  assert.equal(current(w), b);
  assert.equal(admitted(w), b);
  assert.equal(admissions(w).length, runs + 1, 'the start\'s launch check ran the check');
  assert.equal(admissions(w).at(-1).script, path.join(b, 'app', SCRIPT), 'from the target release\'s own Host app');
  assert.deepEqual(hostRuns(w), [a, b]);

  // Not an allow: a new pin whose check does not admit the actual state at start starts nothing (B is not started again).
  newHostPin(w, 'c');
  fs.writeFileSync(path.join(w.tools, 'admission'), 'admit-once\n');
  const c = expect(launch(w, ['prepare'])).build_dir;
  const refused = launch(w, ['start']);
  assert.equal(refused.status, 1, refused.stdout);
  assert.equal(refused.receipt.core.launch.refusal, 'CHECK_REFUSED');
  assert.deepEqual(hostRuns(w), [a, b], 'nothing of C ran');
  assert.equal(unitState(w), 'inactive');
  fs.rmSync(path.join(w.tools, 'admission'));

  // Nor when the target cannot run its check: a new pin whose Host app lacks the script is refused at prepare and start.
  fs.writeFileSync(path.join(w.tools, 'host-app-scripts.json'), '[]');
  newHostPin(w, 'd');
  const missing = expect(launch(w, ['prepare']), 3, 'E_CHECK');
  assert.match(missing.msg, /script-missing/u);
  const calls0 = calls(w).length;
  expect(launch(w, ['start']), 3, 'E_CHECK');
  assert.deepEqual(unitVerbs(calls(w).slice(calls0)), [], 'nothing started');
  assert.equal(current(w), c);
});

test('the opt-off keeps its pair gate: a new Host pin of a build-bound agent still needs a plugin\'s compatibility check', () => {
  const w = fixture('off-new-pin');
  expect(launch(w, ['prepare']));
  secretsIn(w);
  const a = expect(launch(w, ['start'])).build_dir;
  newHostPin(w, 'b');
  expect(launch(w, ['prepare']));
  const refused = expect(launch(w, ['start']), 3, 'E_CHECK');
  assert.equal(refused.msg, gone(w) + 'the target has no compatibility check');
  assert.equal(refused.compatibility, 'unsupported');
  assert.equal(fs.readlinkSync(path.join(w.root, 'current')), a);
});

// No path overwrites or deletes a secrets.env the engine did not create. Guards against selecting A again overwriting A's
// secrets.env an operator had replaced (the switch to B kept it), and a confirmed rollback deleting B's secrets.env replaced meanwhile.
test('re-selecting A whose secrets.env an operator replaced (kept by the switch to B): refused before any change; the file kept', () => {
  const w = stableWorld('env-reselect');
  const a = expect(launch(w, ['prepare'])).build_dir;
  secretsIn(w);
  expect(launch(w, ['start']));
  const declA = fs.readFileSync(w.decl, 'utf8');
  release(w, 'release-b');
  const b = expect(launch(w, ['prepare'])).build_dir;
  // An operator's copy (a new inode) with the same bytes first: the switch to B deletes nothing of A.
  const env = path.join(a, 'secrets.env'), bytes = fs.readFileSync(env);
  fs.rmSync(env);
  fs.writeFileSync(env, bytes, { mode: 0o600 });
  assert.ok(expect(launch(w, ['start'])).secrets_cleanup.left.includes(env));
  fs.writeFileSync(w.decl, declA);
  // An operator's copy with other bytes (the same names). Prepare's plan has no values to compare, but
  // the file is of unknown origin, so the plan refuses it already; the start refuses it too, before any change.
  fs.writeFileSync(env, Buffer.concat([bytes, Buffer.from('OPERATOR_NOTE="kept"\n')]));
  const copy = fs.statSync(env, { bigint: true });
  const before = calls(w).length, runs = hostRuns(w).length;
  const planned = launch(w, ['prepare']);
  assert.notEqual(planned.status, 0, planned.stdout);
  assert.match(planned.receipt.core.msg, /an existing secret file of the release/u, planned.receipt.core.msg);
  const result = launch(w, ['start']);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.receipt.core.msg, /an existing secret file of the release/u);
  assert.ok(result.receipt.core.msg.includes(env), result.receipt.core.msg);
  const now = fs.statSync(env, { bigint: true });
  assert.deepEqual([now.ino, now.ctimeNs], [copy.ino, copy.ctimeNs], 'the operator\'s file kept, never overwritten');
  assert.equal(current(w), b, 'nothing changed');
  assert.equal(admitted(w), b);
  assert.deepEqual(unitVerbs(calls(w).slice(before)), [], 'no manager call');
  assert.equal(hostRuns(w).length, runs);
  assert.equal(unitState(w), 'active');
});

test('a confirmed rollback: the engine removes the files its activation created, and keeps the candidate\'s secrets.env an operator replaced meanwhile', () => {
  const w = stableWorld('env-rollback');
  const a = expect(launch(w, ['prepare'])).build_dir;
  secretsIn(w);
  expect(launch(w, ['start']));
  release(w, 'release-b');
  const b = expect(launch(w, ['prepare'])).build_dir;
  const env = path.join(b, 'secrets.env');
  // B's restart: B's secrets.env (just written and recorded by the engine) is replaced, then the start fails before any
  // check began: the engine restores A, and Kitchen confirms the rollback.
  fs.writeFileSync(path.join(w.tools, 'fake-systemd', 'replace-then-fail'), env);
  const result = launch(w, ['start']);
  assert.equal(result.status, 1, result.stdout);
  const core = result.receipt.core;
  assert.equal(core.rollback.confirmed, true, JSON.stringify(core.rollback));
  assert.equal(current(w), a);
  assert.equal(fs.readFileSync(env, 'utf8'), 'OPERATOR_COPY="kept"\n', 'kept, never deleted');
  assert.equal(core.rollback.secrets_env, 'kept');
  const created = STDIO.map(server => path.join(b, 'secret-files', NAMES[server].env)).sort();
  assert.deepEqual(core.rollback.secret_files_undo, { removed: created, kept: [env], left: [] });
  for (const file of created) assert.equal(fs.existsSync(file), false, 'created by this activation: removed');
  assert.match(core.msg, /secrets\.env: kept \(not created by this activation, kept: /u);
});

// FRESH_CHECK_FAILED is reconciled first: active A with no admission of its current check is restarted for a fresh verdict,
// runs, and then the call times out; that is never reported as FRESH_CHECK_FAILED without reconciliation.
test('FRESH_CHECK_FAILED: the fresh restart ran A, then timed out; reconciled as running, A left running (no stop, no hold)', () => {
  const w = stableWorld('fresh-running');
  const a = expect(launch(w, ['prepare'])).build_dir;
  secretsIn(w);
  expect(launch(w, ['start']));
  fs.rmSync(path.join(w.root, 'admitted'));
  // A live main process for the fake manager to report (the one-turn fake Host has exited).
  fs.writeFileSync(path.join(w.tools, 'fake-systemd', w.unit + '.main-pid'), String(process.pid) + '\n');
  fs.writeFileSync(path.join(w.tools, 'fake-systemd', 'timeout-after-start'), '');
  const before = calls(w).length, runs = hostRuns(w).length;
  const result = launch(w, ['start']);
  fs.rmSync(path.join(w.tools, 'fake-systemd', w.unit + '.main-pid'));
  assert.equal(result.status, 1, result.stdout);
  const core = result.receipt.core;
  assert.ok(core.msg.startsWith(gone(w) + 'release ' + path.basename(a) + ': FRESH_CHECK_FAILED: '), core.msg);
  assert.match(core.msg, /reconciled: the release is running/u);
  assert.equal(core.launch.reconciled?.fresh?.outcome, 'running', JSON.stringify(core.launch));
  assert.equal(core.launch.reconciled.fresh.held, false);
  assert.deepEqual(unitVerbs(calls(w).slice(before)), ['restart'], 'not stopped; nothing started again');
  assert.equal(hostRuns(w).length, runs + 1);
  assert.equal(unitState(w), 'active');
  assert.equal(current(w), a);
  assert.equal(admitted(w), a);
  assert.equal(fs.existsSync(path.join(w.root, 'launch.hold')), false);
});

test('a first start that the check refused is no lost conversation: the reason comes first, and the loss is only a possibility', () => {
  const w = stableWorld('first-refused');
  expect(launch(w, ['prepare']));
  secretsIn(w);
  fs.writeFileSync(path.join(w.tools, 'admission'), 'refuse\n');
  for (const time of ['first', 'second']) {
    const { core } = launch(w, ['start']).receipt;
    assert.match(core.msg, /^release [0-9a-f]{64}: CHECK_REFUSED: /u, time);
    assert.doesNotMatch(core.msg, /the agent's conversation is gone/u, time);
  }
  assert.match(launch(w, ['start']).receipt.core.msg, /\. If this agent has talked with somebody before, its conversation is gone: /u);
  fs.rmSync(path.join(w.tools, 'admission'));
  expect(launch(w, ['start']));
  assert.deepEqual(hostRuns(w).length, 1);
});

test('start of a running agent lifts the hold that a cut update left, and no hold that was set since', () => {
  const w = stableWorld('cut-update');
  expect(launch(w, ['prepare']));
  secretsIn(w);
  expect(launch(w, ['start']));
  const hold = path.join(w.root, 'launch.hold'), at = fs.statSync(path.join(w.root, 'admitted')).mtime;
  fs.writeFileSync(hold, '', { mode: 0o600 });
  expect(launch(w, ['start']));
  assert.equal(fs.existsSync(hold), true, 'set by somebody after the start');
  // As the check of that start leaves it: written after the nonce was read, before the admission.
  fs.utimesSync(path.join(w.root, 'launch.nonce'), at, new Date(at.getTime() - 2000));
  fs.utimesSync(hold, at, new Date(at.getTime() - 1000));
  const before = calls(w).length;
  expect(launch(w, ['start']));
  assert.equal(fs.existsSync(hold), false);
  assert.deepEqual(unitVerbs(calls(w).slice(before)), [], 'the running agent is not restarted');
});

// End to end: the opt-in (launch: stable added to an agent running the build-bound
// unit) is refused by the engine at prepare (E_ENGINE, engine E_DEPLOY_FAILED), not by start (E_UNIT) as the docs said.
// Remove first is the way (docs/kitchen-cli.md, The stable launcher): the unit goes, the build-bound release stays.
test('build-bound to stable: prepare refused by the engine, verify names the bound unit, start changes nothing; remove first works', () => {
  const w = stableWorld('bound-to-stable', {});
  const optIn = fs.readFileSync(w.decl, 'utf8');
  fs.writeFileSync(w.decl, optIn.replace(/^launch: stable\n/mu, ''));
  const a = expect(launch(w, ['prepare'])).build_dir;
  secretsIn(w);
  expect(launch(w, ['start']));
  const link = path.join(w.paths.unit_dir, w.unit);
  assert.ok(fs.lstatSync(link).isSymbolicLink(), 'A runs the build-bound unit');
  fs.writeFileSync(w.decl, optIn);
  const before = calls(w).length;
  const prepared = expect(launch(w, ['prepare']), 1, 'E_ENGINE');
  assert.equal(prepared.engine_error_code, 'E_DEPLOY_FAILED');
  const verified = expect(launch(w, ['verify']), 3, 'E_CHECK');
  assert.match(verified.checks.find(check => check.name === 'unit.launch').detail, /bound to a build/u);
  expect(launch(w, ['start']), 1, 'E_NOT_PREPARED');
  assert.deepEqual(unitVerbs(calls(w).slice(before)), [], 'no start, stop or reload');
  assert.equal(fs.readlinkSync(link), fs.readlinkSync(link), 'the bound unit is left');
  assert.equal(current(w), a);
  expect(launch(w, ['remove']));
  assert.ok(fs.existsSync(a), 'remove keeps the build-bound release');
  const b = expect(launch(w, ['prepare'])).build_dir;
  expect(launch(w, ['start']));
  assert.ok(fs.lstatSync(link).isFile(), 'the stable unit file');
  assert.equal(current(w), b);
  assert.equal(admitted(w), b);
});

// The launch files of a build name the connectome-kitchen that wrote them. A newer one comes to the account with another
// agent; stop and start of this one, which was not touched, then ended at E_NOT_PREPARED.
test('a stopped agent whose launch files another Kitchen release wrote starts again; a running one is left as it is', () => {
  const w = stableWorld('launch-files-of-another');
  const a = expect(launch(w, ['prepare'])).build_dir;
  secretsIn(w);
  expect(launch(w, ['start']));
  const pointerFile = path.join(a, 'check.sha256'), ours = fs.readFileSync(pointerFile, 'utf8');
  const another = () => {
    const text = fs.readFileSync(path.join(a, 'checks', ours.trim()), 'utf8') + '# another release\n';
    const revision = path.join(a, 'checks', sha256(text));
    if (!fs.existsSync(revision)) fs.writeFileSync(revision, text, { mode: 0o500 });
    fs.writeFileSync(pointerFile, sha256(text) + '\n', { mode: 0o600 });
  };
  another();
  expect(launch(w, ['start']), 1, 'E_NOT_PREPARED');
  assert.equal(unitState(w), 'active');
  fs.writeFileSync(pointerFile, ours);
  expect(launch(w, ['remove']));
  another();
  const again = expect(launch(w, ['start']));
  assert.equal(again.build_dir, a, 'the same build');
  assert.equal(fs.readFileSync(pointerFile, 'utf8'), ours);
  assert.equal(unitState(w), 'active');
  // Stopped by the service manager, not by kitchen: the release stays the current one.
  assert.equal(spawnSync(path.join(w.tools, 'systemctl'), ['--user', 'stop', w.unit]).status, 0);
  another();
  expect(launch(w, ['start']));
  assert.equal(fs.readFileSync(pointerFile, 'utf8'), ours);
  assert.equal(unitState(w), 'active');
});

// A stable unit an earlier Kitchen release installed (no UnsetEnvironment=). Update neither repaired it (a no-op at the deployed
// commit; a red verify at a new one) nor said so, and remove regenerated the unit's record instead of matching the one
// installed (E_UNIT_CONFLICT). Update now refuses before any change and names start; remove retires exactly those bytes.
test('a stable unit an earlier Kitchen release wrote (no UnsetEnvironment=): verify and update name start, update changes nothing, remove retires it; foreign bytes are refused', async () => {
  const { releaseWorld } = await import('../kitchen/upgrade-world.mjs');
  const { kitchen } = await import('../kitchen/world.mjs');
  const { formerUnitText } = await import('../../dist/stable-launch.js');
  const driver = path.resolve('test/kitchen/driver.mjs');
  const { w } = releaseWorld({ scratch: path.join(root, 'former-unit'), admission: true });
  fs.writeFileSync(path.join(w.tools, 'host-executions'), '');
  const run = (op, extra = []) => kitchen(w, process.execPath, [op, '--decl', w.decl, ...extra], { driver });
  for (const op of ['fetch', 'prepare', 'start']) expect(run(op));
  const A = current(w), unit = path.join(w.paths.unit_dir, w.unit), launcher = path.join(w.root, 'launch');
  const now = unitText(launcher, ['--headless']), former = formerUnitText(launcher, ['--headless']);
  assert.equal(fs.readFileSync(unit, 'utf8'), now);
  assert.equal(former, now.replace('UnsetEnvironment=MCPL_AGENT_OVERLAY_FILE BASH_ENV SHELLOPTS BASHOPTS PS4\n', ''));
  // As the earlier release left it: the unit file with its bytes, and the ownership record of those bytes.
  const manifestFile = path.join(w.root, 'state', 'ownership.json'), manifest = fs.readFileSync(manifestFile, 'utf8');
  // The manager loaded those bytes (a daemon-reload, as after that release's own start).
  const install = text => {
    fs.writeFileSync(unit, text); fs.writeFileSync(manifestFile, manifest.replace(sha256(now), sha256(text)));
    assert.equal(spawnSync(path.join(w.tools, 'systemctl'), ['--user', 'daemon-reload']).status, 0);
  };
  assert.ok(manifest.includes(sha256(now)));
  install(former);
  const verified = run('verify');
  assert.equal(verified.status, 3);
  const check = verified.receipt.core.checks.find(c => c.name === 'unit.launch');
  assert.equal(check.ok, false);
  assert.match(check.detail, /an earlier connectome-kitchen release wrote.*run connectome start/u);
  const decl = fs.readFileSync(w.decl, 'utf8'), before = calls(w).length;
  for (const extra of [[], ['--to', path.basename(A)]]) {
    const refused = run('update', extra);
    assert.equal(refused.status, 3, refused.stdout);
    assert.equal(refused.receipt.core.error_code, 'E_CHECK');
    assert.match(refused.receipt.core.msg, /^update changes nothing: .*run connectome start/u);
    assert.equal(refused.receipt.core.failed_step, 'deployed');
    assert.equal(refused.receipt.core.changed, false);
  }
  assert.equal(fs.readFileSync(w.decl, 'utf8'), decl, 'the declaration is unchanged');
  assert.equal(current(w), A);
  assert.equal(fs.readFileSync(unit, 'utf8'), former);
  assert.deepEqual(unitVerbs(calls(w).slice(before)), [], 'no manager call changed anything');
  // Other bytes, though recorded, are not the former unit's: refused, nothing stopped.
  install(former + '# foreign\n');
  const foreign = run('remove');
  assert.equal(foreign.receipt.core.error_code, 'E_UNIT_CONFLICT', foreign.stdout);
  assert.equal(unitState(w), 'active');
  assert.ok(fs.existsSync(unit));
  install(former);
  expect(run('remove'));
  for (const file of [unit, path.join(w.paths.unit_dir, 'default.target.wants', w.unit), launcher, path.join(w.root, 'current')])
    assert.equal(fs.existsSync(file), false, file);
});

// The root's launcher an earlier Kitchen release wrote: the same, except that a check does not remove an earlier
// check's `.refused` as it begins. remove regenerated the launcher's record instead of matching the one installed
// (E_UNIT_CONFLICT, current left in place). It retires exactly those bytes, with today's unit or the former one; other
// bytes, though recorded, are still refused.
test('remove retires a stable root an earlier Kitchen release installed: its exact launcher, with today\'s unit or the former one; foreign launcher bytes are refused', async () => {
  const { releaseWorld } = await import('../kitchen/upgrade-world.mjs');
  const { kitchen } = await import('../kitchen/world.mjs');
  const { formerUnitText } = await import('../../dist/stable-launch.js');
  const driver = path.resolve('test/kitchen/driver.mjs');
  for (const withUnit of [false, true]) {
    const { w } = releaseWorld({ scratch: path.join(root, 'former-launcher-' + withUnit), admission: true });
    fs.writeFileSync(path.join(w.tools, 'host-executions'), '');
    const run = (op, extra = []) => kitchen(w, process.execPath, [op, '--decl', w.decl, ...extra], { driver });
    for (const op of ['fetch', 'prepare', 'start']) expect(run(op));
    const unit = path.join(w.paths.unit_dir, w.unit), launcher = path.join(w.root, 'launch');
    const nowLauncher = launcherText(w.root), formerLauncher = nowLauncher.replace(' && rm -f -- "$b/.refused"', '');
    const nowUnit = unitText(launcher, ['--headless']);
    assert.notEqual(formerLauncher, nowLauncher);
    assert.equal(fs.readFileSync(launcher, 'utf8'), nowLauncher);
    // As the earlier release left them: its files, and the ownership records of those bytes.
    const manifestFile = path.join(w.root, 'state', 'ownership.json'), manifest = fs.readFileSync(manifestFile, 'utf8');
    assert.ok(manifest.includes(sha256(nowLauncher)) && manifest.includes(sha256(nowUnit)));
    const install = text => {
      let recorded = manifest.replace(sha256(nowLauncher), sha256(text));
      fs.writeFileSync(launcher, text);
      if (withUnit) {
        fs.writeFileSync(unit, formerUnitText(launcher, ['--headless']));
        recorded = recorded.replace(sha256(nowUnit), sha256(formerUnitText(launcher, ['--headless'])));
      }
      fs.writeFileSync(manifestFile, recorded);
      assert.equal(spawnSync(path.join(w.tools, 'systemctl'), ['--user', 'daemon-reload']).status, 0);
    };
    install(formerLauncher + '# foreign\n');
    const foreign = run('remove');
    assert.equal(foreign.receipt.core.error_code, 'E_UNIT_CONFLICT', foreign.stdout);
    assert.equal(unitState(w), 'active');
    assert.ok(fs.existsSync(launcher) && fs.existsSync(path.join(w.root, 'current')));
    install(formerLauncher);
    const removed = run('remove');
    assert.equal(removed.status, 0, removed.stdout);
    for (const file of [unit, path.join(w.paths.unit_dir, 'default.target.wants', w.unit), launcher, path.join(w.root, 'current')])
      assert.equal(fs.existsSync(file), false, file);
  }
});
