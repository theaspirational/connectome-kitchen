#!/usr/bin/env node
// Bundled Kitchen, local Git, in-process fake npm registry, no-IP, and a real PTY.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CODEX_MEMBER } from '../dist/kitchen/cli-pins.js';
import { commit, load, mkdir, templateRepository, write } from '../test/kitchen/fetch-world.mjs';
import { BUNDLE_CLI, ROOT, bindRecipe, git, kitchen, npmArchive, putObject, sha256, world } from '../test/kitchen/world.mjs';

const flags = Object.fromEntries(process.argv.slice(2).flatMap((key, i, args) => i % 2 ? [] : [[key.slice(2), args[i + 1]]]));
for (const name of ['scratch', 'evidence', 'cook-repo']) assert.ok(path.isAbsolute(flags[name]));
const { username } = os.userInfo();
// Checkout modes must not depend on the invoking account's collaborative umask.
process.umask(0o022);
const driver = path.join(ROOT, 'test/kitchen/cli-driver.mjs');
const versionA = '0.172.0', versionB = '0.173.0', versionC = '0.174.1';
const marker = sha256('fixture device access value');
const rotation = sha256('fixture imported refresh value');
const key = sha256('fixture API key delivered via private environment');
const code = 'F4KE-C0DE';
const exclude = new Set();
mkdir(flags.evidence);
const evidence = label => path.join(flags.evidence, label);
const quote = text => "'" + text.replaceAll("'", "'\\''") + "'";
const read = file => fs.readFileSync(file, 'utf8');
const known = name => path.join(flags.scratch, name);

function fakeCodex(version) {
  // Compute the canary at runtime so a scan may include these executable bytes and the native npm archive.
  return `#!${process.execPath}
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
const home = process.env.CODEX_HOME, [mode, method, ...config] = process.argv.slice(2);
if (mode === '--version') {
  if (home !== '/dev/null') process.exit(2);
  console.log('codex-cli ${version}');
  process.exit(0);
}
if (!home || !path.isAbsolute(home) || !/\\/codex-home(?:-[a-z0-9-]+)?$/.test(home) ||
    process.env.OPENAI_API_KEY || fs.statSync(home).mode % 512 !== 448)
  process.exit(3);
const access = createHash('sha256').update('fixture device access value').digest('hex');
const file = path.join(home, 'auth.json');
if (mode === 'login' && config[0] === '-c' && config[1] === 'cli_auth_credentials_store="file"') {
  if (method === '--device-auth') {
    console.error('unexpected credential-looking diagnostic: ' + access);
    console.log('  https://auth.openai.com/codex/device');
    console.log('2. Enter this one-time code (expires in 15 minutes)');
    console.log('  F4KE-' + 'C0DE');
    fs.writeFileSync(file, JSON.stringify({auth_mode:'chatgpt', tokens:{access_token:access, refresh_token:access}}), {mode:0o600});
  } else if (method === 'status') {
    console.log('intentionally noisy status: ' + fs.readFileSync(file, 'utf8'));
    fs.appendFileSync(path.join(home, 'witness'), 'status\\n');
  } else process.exit(4);
} else if (mode === 'app-server') {
  if (!JSON.parse(fs.readFileSync(file, 'utf8')).tokens.access_token) process.exit(5);
  fs.appendFileSync(path.join(home, 'witness'), 'app-server ${version}\\n');
} else process.exit(6);
`;
}

function worldFor(label, { track = true, apiKey = false, provider = 'openai-codex', legacy, slots } = {}) {
  const w = world({ scratch: known(label), node: process.execPath, account: username,
    cookRepo: flags['cook-repo'], chronicle: flags.chronicle, plain: true,
    name: 'cli-fixture', ...(apiKey && { liveDigest: sha256(key) }),
    ...(slots && { extraSlotDigests: Object.fromEntries(slots.map(slot => [slot, sha256(rotation)])) }) });
  bindRecipe(w, true);
  const system = path.join(w.tools, 'codex'), config = path.join(w.scratch, 'registry.json');
  const auth = path.join(w.paths.state, 'codex-home', 'auth.json');
  for (const version of [versionA, versionB]) {
    const content = path.join(w.work, 'native');
    const file = path.join(content, CODEX_MEMBER.slice('package/'.length));
    mkdir(path.dirname(file));
    fs.writeFileSync(file, fakeCodex(version), { mode: 0o755 });
    npmArchive(path.join(w.work, 'native-staging'), path.join(w.scratch, 'codex-' + version + '.tgz'),
      { name: '@openai/codex', version: version + '-linux-x64' }, content);
  }
  const tool = version => { fs.writeFileSync(system, fakeCodex(version), { mode: 0o755 }); };
  tool('0.90.0');
  const registry = (latest, extra = {}) => write(config, { latest, ...extra });
  registry(versionA);
  const t = templateRepository(w, template => {
    template.agent.provider = provider;
    if (provider === 'openai-codex') {
      delete template.agent.secrets;
      template.agent_clis = { codex: track ? { source: 'auto', min_version: versionA, pin: { track: 'latest' } } : { source: 'system' } };
    } else {
      template.agent.model = provider === 'anthropic' ? 'claude-sonnet-4-6' : 'gpt-5.4';
      template.agent.secrets = [provider === 'anthropic' ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY'];
    }
    if (slots) template.agent.secrets = slots;
    if (legacy === 'agent_clis') template.agent_clis = { claude: { source: 'system' } };
    if (legacy === 'tools') template.tools = { claude: '/usr/bin/claude' };
  });
  const decl = load(w.decl);
  if (provider === 'openai-codex') decl.tools.codex = system;
  write(w.decl, decl);
  return { ...w, ref: t.ref, registry, tool, auth, system, beforeRequests: () => read(path.join(w.scratch, 'registry-requests')) };
}

function check(w, op, args = [], { expected = 0, using = driver, label = op, ...options } = {}) {
  const r = kitchen(w, process.execPath, [op, '--decl', w.decl, ...args], { driver: using, ...options });
  assert.equal(r.lines, 1, r.stderr);
  assert.equal(r.status, expected, JSON.stringify({ code: r.receipt?.core.error_code, step: r.receipt?.core.failed_step, msg: r.receipt?.core.msg }));
  write(evidence(label + '.json'), r.receipt);
  fs.writeFileSync(evidence(label + '.stderr'), r.stderr);
  return r.receipt.core;
}

async function terminal(w, label, argv, replies, expected = 0, using = null) {
  const out = evidence(label + '.json');
  const words = [process.execPath, ...(using ? [using, w.scratch] : [BUNDLE_CLI]), ...argv].map(quote).join(' ');
  const cmd = 'before=$(stty -g); ' + words + ' > ' + quote(out) +
    '; rc=$?; [ "$(stty -g)" = "$before" ] || exit 88; exit "$rc"';
  const child = spawn('/usr/bin/script', ['-q', '-f', '-e', '--echo', 'always', '-c', cmd, '/dev/null'], {
    cwd: w.home, env: { PATH: '/usr/bin:/bin', HOME: w.home, USER: username, TERM: 'xterm', NO_COLOR: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin.on('error', () => {});
  let output = '', errors = '', cursor = 0, n = 0;
  child.stdout.on('data', bytes => {
    output += bytes;
    if (n === replies.length) return;
    const [cue, value] = replies[n];
    const at = output.indexOf(cue, cursor);
    if (at >= 0) { n++; cursor = at + cue.length; child.stdin.write(value); }
  });
  child.stderr.on('data', bytes => { errors += bytes; });
  const timer = setTimeout(() => child.kill('SIGKILL'), 45_000);
  let status;
  try { status = await new Promise((resolve, reject) => { child.once('close', resolve); child.once('error', reject); }); }
  finally { clearTimeout(timer); }
  assert.equal(status, expected, fs.existsSync(out) ? JSON.stringify({ code: load(out).core.error_code, step: load(out).core.failed_step, msg: load(out).core.msg }) : 'missing JSON receipt');
  assert.equal(n, replies.length);
  for (const secret of [marker, rotation, key]) assert.ok(!output.includes(secret) && !errors.includes(secret), 'terminal leaked a credential');
  fs.writeFileSync(evidence(label + '.tty'), output + errors);
  return { output, core: load(out).core };
}

function stop(w) {
  assert.equal(spawnSync(w.tools + '/systemctl', ['--user', 'stop', w.unit]).status, 0);
}

const w = worldFor('tracking');
const init = kitchen(w, process.execPath, ['new', 'cli-fixture', '--from', w.ref.source, '--out', path.join(w.home, 'starter.yaml')], { driver });
assert.equal(init.status, 0);
assert.equal(init.receipt.core.cli_pins.codex.version, versionA);

const pinnedA = sha256(fs.readFileSync(path.join(w.scratch, 'codex-' + versionA + '.tgz')));
const installed = await terminal(w, 'device-install', ['install', '--decl', w.decl, '--yes'],
  [['Codex login [device-code] (arrows or number):', '\n']], 0, driver);
assert.ok(installed.output.includes('https://auth.openai.com/codex/device'));
assert.ok(installed.output.includes(code));
assert.ok(installed.output.includes('Codex login status confirmed'));
assert.equal(fs.statSync(path.dirname(w.auth)).mode & 0o777, 0o700);
assert.equal(fs.statSync(w.auth).mode & 0o777, 0o600);
assert.equal(load(w.decl).cli_pins.codex.sha256, pinnedA);
assert.deepEqual(installed.core.steps.plan.core.agent_cli_system_skips, { codex: 'below-minimum' });
assert.deepEqual(installed.core.steps.prepare.core.agent_cli_system_skips, { codex: 'below-minimum' });
assert.ok(load(w.auth).tokens.access_token === marker, 'device login wrote the fixture auth');
assert.equal(read(path.join(path.dirname(w.auth), 'witness')), 'status\napp-server ' + versionA + '\n');
exclude.add(w.auth);
const A = fs.readlinkSync(path.join(w.root, 'current'));
const { agent_clis } = load(path.join(A, 'connectome.lock'));
assert.deepEqual(agent_clis, installed.core.steps.prepare.core.agent_clis);
assert.equal(agent_clis.codex.source, 'pinned');
assert.equal(agent_clis.codex.version, versionA);
assert.equal(agent_clis.codex.sha256, sha256(fs.readFileSync(agent_clis.codex.path)));
assert.equal(agent_clis.codex.reproducible, true);
assert.deepEqual(Object.keys(agent_clis), ['codex']);
const native = fs.readFileSync(agent_clis.codex.path);
fs.chmodSync(agent_clis.codex.path, 0o700);
fs.appendFileSync(agent_clis.codex.path, '\n// tampered bytes\n');
fs.chmodSync(agent_clis.codex.path, 0o500);
const tampered = check(w, 'verify', [], { expected: 3, label: 'pinned-tamper', using: null });
assert.match(tampered.checks.find(c => c.name === 'agent_cli.codex').detail, /does not match/u);
fs.chmodSync(agent_clis.codex.path, 0o700);
fs.writeFileSync(agent_clis.codex.path, native);
fs.chmodSync(agent_clis.codex.path, 0o500);

w.registry(versionB, { offline: true });
let requests = w.beforeRequests();
assert.deepEqual(check(w, 'plan', [], { label: 'plan-offline' }).agent_cli_system_skips, { codex: 'below-minimum' });
assert.deepEqual(check(w, 'prepare', [], { label: 'prepare-offline' }).agent_cli_system_skips, { codex: 'below-minimum' });
check(w, 'verify', [], { label: 'verify-offline' });
assert.equal(w.beforeRequests(), requests, 'no registry during prepare or verify');
// A changed latest dist-tag with invalid integrity must not become a pin.
const original = read(w.decl);
w.registry(versionB, { badIntegrity: true });
check(w, 'update', ['--plan-only'], { expected: 1, label: 'registry-integrity-refused' });
assert.equal(read(w.decl), original);

w.registry(versionB);
const preview = check(w, 'update', ['--plan-only', '--human'], { label: 'tracking-preview' });
assert.deepEqual(preview.cli_diff, [`codex ${versionA} → ${versionB}`]);
assert.equal(read(w.decl), original);
assert.equal(fs.readlinkSync(path.join(w.root, 'current')), A);
const update = check(w, 'update', [], { label: 'tracking-update' });
const B = update.steps.start.core.build_dir;
assert.equal(preview.steps.plan.core.build_dir, B);
assert.notEqual(A, B);
assert.equal(load(w.decl).cli_pins.codex.version, versionB);
assert.equal(load(path.join(B, 'connectome.lock')).agent_clis.codex.version, versionB);

w.registry(versionC, { offline: true });
requests = w.beforeRequests();
const ambiguous = check(w, 'update', ['--to', w.ref.commit], { expected: 2, label: 'ambiguous-rollback' });
assert.ok(ambiguous.retained_build_ids.includes(path.basename(A)));
const rollback = check(w, 'update', ['--to', path.basename(A)], { label: 'pinned-rollback' });
assert.equal(rollback.steps.prepare.core.changed, false, 'reuse the historical build and executable');
assert.equal(fs.readlinkSync(path.join(w.root, 'current')), A);
assert.equal(load(w.decl).cli_pins.codex.sha256, pinnedA);
assert.equal(w.beforeRequests(), requests, 'no registry required for cached rollback');

w.tool(versionC);
w.registry(versionA);
const auto = check(w, 'update', [], { label: 'auto-prefers-system' });
assert.equal(auto.steps.plan.core.agent_cli_system_skips, undefined);
const C = auto.steps.start.core.build_dir;
const system = load(path.join(C, 'connectome.lock')).agent_clis.codex;
assert.deepEqual(system, { path: w.system, source: 'system', version: versionC,
  sha256: sha256(fs.readFileSync(w.system)), reproducible: false });
w.tool('0.175.0');
const drift = check(w, 'verify', [], { expected: 3, label: 'system-drift-verify', using: null });
assert.match(drift.checks.find(c => c.name === 'agent_cli.codex').detail, /system CLI changed/u);
check(w, 'verify', ['--local'], { expected: 3, label: 'system-drift-local', using: null });
const denied = check(w, 'update', ['--to', path.basename(C)], { expected: 3, label: 'system-rollback-refused' });
assert.match(denied.msg, /cannot restore it/u);
assert.equal(fs.readlinkSync(path.join(w.root, 'current')), C);

w.registry(versionC, { offline: true });
check(w, 'update', ['--to', path.basename(A)], { label: 'pinned-rollback-does-not-reselect-system' });
assert.equal(fs.readlinkSync(path.join(w.root, 'current')), A);
check(w, 'verify', [], { label: 'verify-rollback', using: null });
const source = path.join(w.scratch, 'transfer', 'auth.json');
mkdir(path.dirname(source));
fs.writeFileSync(source, JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: rotation, refresh_token: rotation } }),
  { mode: 0o600 });
exclude.add(source);
const login = ['login', '--decl', w.decl];
await terminal(w, 'active-relogin-refused', login, [['Codex login [device-code] (arrows or number):', '\n']], 1);
stop(w);
const imported = await terminal(w, 'login-import', login, [
  ['Codex login [device-code] (arrows or number):', '2\n'],
  ['Import despite the refresh-token sharing risk? [y/N]', 'y\n'],
  ['Absolute path to the source auth.json (hidden):', source + '\n'],
]);
assert.match(imported.output, /single-use/u);
assert.ok(load(w.auth).tokens.refresh_token === rotation, 'imported credential is intact');
assert.equal(imported.core.authenticated, true);
check(w, 'remove', [], { label: 'keep-credentials', using: null });
assert.ok(load(w.auth).tokens.refresh_token === rotation, 'imported credential is intact');
const reinstall = await terminal(w, 'reinstall-kept-login', ['install', '--decl', w.decl, '--yes'], [], 0, driver);
assert.equal(reinstall.core.steps.login.core.authenticated, true);
assert.equal(reinstall.core.steps.login.core.changed, false);
assert.ok(!reinstall.output.includes('Codex login [device-code]'));
assert.ok(load(w.auth).tokens.refresh_token === rotation, 'reinstall reused the login');
// Convert a deployed, active legacy subscription in place. Keep its login and its frozen
// tracking pin even when the registry is unavailable.
const legacyManifest = path.join(w.ref.source, 'template.yaml');
const legacy = load(legacyManifest);
const { recipe: legacyRecipe, provider: legacyProvider, bindings: legacyBindings } = legacy.agent;
const legacyModel = load(path.join(fs.readlinkSync(path.join(w.root, 'current')), 'cook-recipe.json')).agent.model;
const sameRoute = { provider: legacyProvider, models: [legacyModel], secrets: [], agent_clis: legacy.agent_clis };
const { agent_clis: _oldClis, ...otherFields } = legacy;
const addTable = routes => {
  write(legacyManifest, { ...otherFields, agent: { recipe: legacyRecipe, bindings: legacyBindings, model_bindings: routes } });
  return commit(w.ref.source);
};
addTable({
  wrong: { provider: 'openai-responses', models: ['another-model'], secrets: ['OPENAI_API_KEY'], profile: { id: 'different', version: 1 } },
});
const beforeAdoption = read(w.decl), beforeBuild = fs.readlinkSync(path.join(w.root, 'current'));
const mismatch = check(w, 'update', [], { expected: 2, label: 'legacy-adoption-mismatch' });
assert.match(mismatch.msg, /wrong: model, provider, credential slots, CLI policy, plugin profile/u);
assert.equal(read(w.decl), beforeAdoption);
assert.equal(fs.readlinkSync(path.join(w.root, 'current')), beforeBuild);
addTable({ kept: sameRoute, duplicate: sameRoute });
assert.match(check(w, 'update', ['--model', legacyModel], { expected: 2, label: 'legacy-adoption-ambiguous' }).msg,
  /kept, duplicate.*--binding/u);
const sameModel = check(w, 'update', ['--plan-only', '--model', legacyModel, '--binding', 'kept'], { label: 'legacy-adoption-preview' });
assert.deepEqual([sameModel.summary.route.from.binding, sameModel.summary.route.to.binding], ['legacy', 'kept']);
assert.equal(read(w.decl), beforeAdoption);
addTable({ kept: sameRoute, ineligible: { ...sameRoute, secrets: ['GITHUB_TOKEN'] } });
requests = w.beforeRequests();
const authBefore = fs.statSync(w.auth);
const adopted = check(w, 'update', [], { label: 'legacy-adopt' });
assert.equal(adopted.activation, 'active');
assert.equal(adopted.steps.start.core.activation, 'upgrade');
assert.equal(adopted.steps.credentials, undefined);
assert.equal(adopted.steps.login, undefined);
assert.equal(adopted.steps.transition.core.switch_preflight, undefined);
assert.deepEqual([adopted.summary.route.from.binding, adopted.summary.route.to.binding], ['legacy', 'kept']);
const adoptedBuild = fs.readlinkSync(path.join(w.root, 'current'));
const adoptedPolicy = load(path.join(w.root, 'kitchen/releases', path.basename(adoptedBuild), 'policy.json'));
assert.equal(adoptedPolicy.declaration.agent.binding, 'kept');
assert.equal(adoptedPolicy.declaration.paths.secrets_file, w.paths.secrets_file);
assert.equal(load(path.join(adoptedBuild, 'connectome.lock')).agent_binding, 'kept');
assert.equal(load(w.decl).cli_pins.codex.sha256, pinnedA);
assert.equal(w.beforeRequests(), requests, 'adoption preserves the frozen pin without consulting the registry');
assert.equal(fs.statSync(w.auth).ino, authBefore.ino);
assert.equal(fs.statSync(w.auth).mtimeMs, authBefore.mtimeMs);
assert.ok(!fs.existsSync(path.join(w.paths.state, 'codex-home-kept')));
assert.ok(!fs.existsSync(w.paths.secrets_file + '.binding-kept'));
check(w, 'verify', ['--local'], { label: 'adopted-verify-local', using: null });
check(w, 'start', [], { label: 'adopted-start', using: null });
assert.equal(fs.readlinkSync(path.join(w.root, 'current')), adoptedBuild);
const legacyRollback = check(w, 'update', ['--to', path.basename(beforeBuild)], { label: 'legacy-subscription-reverse-adopt' });
assert.deepEqual([legacyRollback.previous_binding, legacyRollback.target_binding], ['kept', 'legacy']);
assert.equal(legacyRollback.activation, 'active');
assert.equal(legacyRollback.steps.login, undefined);
assert.equal(load(w.decl).agent.legacy_storage, undefined);
assert.equal(fs.statSync(w.auth).ino, authBefore.ino);
assert.equal(fs.statSync(w.auth).mtimeMs, authBefore.mtimeMs);
assert.equal(w.beforeRequests(), requests);
check(w, 'remove', [], { label: 'remove-reinstall', using: null });

const api = worldFor('api-key-choice', { apiKey: true });
api.registry(versionA, { offline: true });
fs.unlinkSync(api.system); // This option must not require or execute Codex.
const apiInstall = await terminal(api, 'api-key-install', ['install', '--decl', api.decl, '--yes'], [
  ['Codex login [device-code] (arrows or number):', '3\n'],
  ['Secret OPENAI_API_KEY (hidden):', key + '\n'],
], 0, driver);
assert.ok(!fs.existsSync(path.dirname(api.auth)));
assert.equal(load(api.decl).agent.auth, 'api-key');
assert.equal(load(api.decl).cli_pins, undefined);
assert.equal(check(api, 'update', ['--plan-only'], { label: 'api-key-update' }).agent_clis, undefined);
function assertNoCli(w, installed) {
  const build = fs.readlinkSync(path.join(w.root, 'current'));
  assert.equal(load(path.join(build, 'connectome.lock')).agent_clis, undefined);
  assert.equal(installed.core.cli_pins, undefined);
  assert.equal(installed.core.steps.login, undefined);
  for (const { core } of Object.values(installed.core.steps)) {
    assert.equal(core.agent_clis, undefined);
    assert.equal(core.agent_cli_system_skips, undefined);
  }
  assert.ok(!installed.output.includes('CLI registry pins'));
  assert.ok(!fs.existsSync(path.join(w.scratch, 'registry-requests')));
  assert.ok(!fs.existsSync(path.dirname(w.auth)));
  assert.ok(!fs.existsSync(path.join(w.root, 'kitchen', 'cli')));
  return build;
}
const apiBuild = assertNoCli(api, apiInstall);
assert.equal(load(path.join(apiBuild, 'cook-recipe.json')).agent.provider, 'openai-responses');
assert.ok(load(api.paths.secrets_file).OPENAI_API_KEY === key, 'API key was bound');
exclude.add(api.paths.secrets_file);
exclude.add(path.join(apiBuild, 'secrets.env'));

// An optional independently built 816ea50 bundle exercises the real pre-binding release
// layout. Without it, still exercise the nonempty legacy slot set end-to-end.
const oldApi = worldFor('legacy-api-extra-slots', { apiKey: true, track: false, slots: ['GITHUB_TOKEN'] });
const baseline = flags['baseline-kitchen'];
const oldDecl = load(oldApi.decl);
write(oldApi.decl, { ...oldDecl, agent: { auth: 'api-key' } });
mkdir(path.dirname(oldApi.paths.secrets_file));
fs.writeFileSync(oldApi.paths.secrets_file, JSON.stringify({ GITHUB_TOKEN: rotation, OPENAI_API_KEY: key }), { mode: 0o600 });
exclude.add(oldApi.paths.secrets_file);
// The unit's blocking local check pins the installed executable path. Upgrade
// its bytes in place, as a real replacement of the same installed Kitchen.
const installedKitchen = path.join(oldApi.home, 'kitchen.mjs');
const oldApiCli = { using: null, cli: installedKitchen };
fs.copyFileSync(baseline ?? BUNDLE_CLI, installedKitchen);
const legacyManagerShape = path.join(oldApi.tools, 'fake-systemd', 'report-resolved-fragment');
if (baseline) {
  // Set up the old release with the fake manager that the pre-fix bundle expected.
  mkdir(path.dirname(legacyManagerShape));
  fs.writeFileSync(legacyManagerShape, '');
}
try {
  for (const op of ['fetch', 'prepare', 'start']) check(oldApi, op, [], { ...oldApiCli, label: 'old-api-' + op });
} finally {
  if (baseline) fs.rmSync(legacyManagerShape);
}
fs.copyFileSync(BUNDLE_CLI, installedKitchen);
const oldBuild = fs.readlinkSync(path.join(oldApi.root, 'current'));
if (baseline) assert.equal(load(path.join(oldBuild, 'connectome.lock')).agent_binding, undefined);
const legacyUpdate = check(oldApi, 'update', ['--model', 'gpt-5.4'], { ...oldApiCli, label: 'old-api-update' });
assert.equal(legacyUpdate.activation, 'active');
assert.equal(legacyUpdate.previous_binding, 'legacy-api-key');
assert.equal(legacyUpdate.target_binding, 'legacy-api-key');
const updatedBuild = fs.readlinkSync(path.join(oldApi.root, 'current'));
assert.notEqual(updatedBuild, oldBuild);
check(oldApi, 'start', [], { ...oldApiCli, label: 'old-api-restart' });
const legacyPolicy = load(path.join(oldApi.root, 'kitchen/releases', path.basename(updatedBuild), 'policy.json'));
assert.deepEqual(legacyPolicy.declaration.agent.secrets, ['GITHUB_TOKEN', 'OPENAI_API_KEY']);
for (const build of [oldBuild, updatedBuild]) {
  const env = path.join(build, 'secrets.env');
  exclude.add(env);
  if (fs.existsSync(env)) {
    const effective = read(env);
    assert.ok(effective.split('\n').some(line => line.startsWith('GITHUB_TOKEN=') && line.includes(rotation)));
    assert.ok(effective.split('\n').some(line => line.startsWith('OPENAI_API_KEY=') && line.includes(key)));
  } else assert.equal(build, oldBuild, 'only the superseded environment may be swept');
}
const deployedApiDecl = load(oldApi.decl);
delete oldDecl.agent;
write(oldApi.decl, oldDecl);
assert.match(check(oldApi, 'plan', [], { ...oldApiCli, expected: 2, label: 'legacy-no-switch-table' }).msg,
  /this template has no model table; add one or reinstall/u);

write(oldApi.decl, deployedApiDecl);
const apiManifest = path.join(oldApi.ref.source, 'template.yaml');
const legacyApiTemplate = load(apiManifest);
write(apiManifest, { ...legacyApiTemplate, agent: { ...legacyApiTemplate.agent, secrets: ['OTHER_TOKEN'] } });
const nonEqualCommit = commit(oldApi.ref.source);
const { agent_clis: _apiClis, ...apiTemplate } = legacyApiTemplate;
apiTemplate.agent = { recipe: apiTemplate.agent.recipe, bindings: apiTemplate.agent.bindings, model_bindings: {
  keyed: { provider: 'openai-responses', models: ['gpt-5.4'], secrets: ['OPENAI_API_KEY', 'GITHUB_TOKEN'] },
} };
write(apiManifest, apiTemplate);
commit(oldApi.ref.source);
const apiCredentialsBefore = fs.statSync(oldApi.paths.secrets_file);
const apiAdoption = check(oldApi, 'update', ['--model', 'gpt-5.4'], { ...oldApiCli, label: 'legacy-api-adopt' });
assert.deepEqual([apiAdoption.previous_binding, apiAdoption.target_binding], ['legacy-api-key', 'keyed']);
assert.equal(apiAdoption.steps.credentials, undefined);
assert.equal(apiAdoption.steps.login, undefined);
assert.equal(load(oldApi.decl).agent.auth, undefined);
assert.equal(fs.statSync(oldApi.paths.secrets_file).ino, apiCredentialsBefore.ino);
assert.equal(fs.statSync(oldApi.paths.secrets_file).mtimeMs, apiCredentialsBefore.mtimeMs);
assert.ok(!fs.existsSync(oldApi.paths.secrets_file + '.binding-keyed'));
exclude.add(path.join(fs.readlinkSync(path.join(oldApi.root, 'current')), 'secrets.env'));

const apiAdoptedDecl = read(oldApi.decl);
const apiAdoptedBuild = fs.readlinkSync(path.join(oldApi.root, 'current'));
const apiBuilds = fs.readdirSync(path.join(oldApi.root, 'builds')).sort();
const apiAdoptedEnv = read(path.join(apiAdoptedBuild, 'secrets.env'));
const apiSecretsUnchanged = () => {
  assert.equal(fs.statSync(oldApi.paths.secrets_file).ino, apiCredentialsBefore.ino);
  assert.equal(fs.statSync(oldApi.paths.secrets_file).mtimeMs, apiCredentialsBefore.mtimeMs);
  assert.ok(!fs.existsSync(oldApi.paths.secrets_file + '.binding-keyed'));
};
const badRollback = check(oldApi, 'update', ['--to', nonEqualCommit], { ...oldApiCli, expected: 2, label: 'reverse-adoption-mismatch' });
assert.equal(badRollback.error_code, 'E_DECL');
assert.match(badRollback.msg, /cannot reverse adoption to legacy-api-key; mismatches: credential slots.*use update --to/u);
assert.equal(badRollback.changed, false);
assert.equal(badRollback.activation, 'not_started');
assert.deepEqual(badRollback.changes, []);
assert.equal(read(oldApi.decl), apiAdoptedDecl);
assert.equal(fs.readlinkSync(path.join(oldApi.root, 'current')), apiAdoptedBuild);
assert.deepEqual(fs.readdirSync(path.join(oldApi.root, 'builds')).sort(), apiBuilds);
assert.ok(read(path.join(apiAdoptedBuild, 'secrets.env')) === apiAdoptedEnv, 'effective environment unchanged');
apiSecretsUnchanged();

for (const [kind, target] of [['build', path.basename(updatedBuild)], ['commit', oldApi.ref.commit]]) {
  const reversed = check(oldApi, 'update', ['--to', target], { ...oldApiCli, label: 'legacy-api-reverse-' + kind });
  assert.equal(reversed.activation, 'active');
  assert.deepEqual([reversed.summary.route.from.binding, reversed.summary.route.to.binding], ['keyed', 'legacy-api-key']);
  assert.equal(reversed.steps.credentials, undefined);
  assert.equal(reversed.steps.login, undefined);
  assert.equal(reversed.steps.transition.core.switch_preflight, undefined);
  assert.deepEqual(load(oldApi.decl).agent, { model: 'gpt-5.4', binding: 'legacy-api-key', auth: 'api-key' });
  const build = fs.readlinkSync(path.join(oldApi.root, 'current'));
  if (kind === 'build') assert.equal(build, updatedBuild);
  assert.equal(load(path.join(build, 'connectome.lock')).agent_binding, 'legacy-api-key');
  const env = path.join(build, 'secrets.env');
  exclude.add(env);
  const effective = read(env).split('\n');
  assert.ok(effective.some(line => line.startsWith('GITHUB_TOKEN=') && line.includes(rotation)));
  assert.ok(effective.some(line => line.startsWith('OPENAI_API_KEY=') && line.includes(key)));
  apiSecretsUnchanged();
  const readopted = check(oldApi, 'update', [], { ...oldApiCli, label: 'legacy-api-readopt-after-' + kind });
  assert.equal(readopted.activation, 'active');
  assert.deepEqual([readopted.previous_binding, readopted.target_binding], ['legacy-api-key', 'keyed']);
  assert.equal(load(oldApi.decl).agent.legacy_storage, true);
  assert.equal(fs.readlinkSync(path.join(oldApi.root, 'current')), apiAdoptedBuild);
  apiSecretsUnchanged();
}

for (const [provider, credential] of [['anthropic', 'ANTHROPIC_API_KEY'], ['openai-responses', 'OPENAI_API_KEY']]) {
  const direct = worldFor(provider, { provider, apiKey: true });
  direct.registry(versionA, { offline: true });
  const installed = await terminal(direct, provider + '-install', ['install', '--decl', direct.decl, '--yes'],
    [['Secret ' + credential + ' (hidden):', key + '\n']], 0, driver);
  assert.ok(!installed.output.includes('Codex login'));
  const build = assertNoCli(direct, installed);
  assert.equal(load(path.join(build, 'cook-recipe.json')).agent.provider, provider);
  exclude.add(direct.paths.secrets_file);
  exclude.add(path.join(build, 'secrets.env'));
  const login = await terminal(direct, provider + '-login', ['login', '--decl', direct.decl, '--human'], [], 2);
  assert.equal(login.core.error_code, 'E_CONTRACT');
  assert.match(login.core.msg, /nothing to log into/u);
  assert.ok(!login.output.includes('Codex login ['));
}

for (const legacy of ['agent_clis', 'tools']) {
  const old = worldFor('legacy-' + legacy, { provider: 'anthropic', legacy });
  const result = await terminal(old, 'reject-' + legacy, ['install', '--decl', old.decl, '--yes'], [], 2, driver);
  assert.equal(result.core.error_code, 'E_DECL');
  assert.ok(result.core.msg.includes(legacy + '.claude'));
  assert.match(result.core.msg, /Claude Code isn't used.*only a credential/u);
}
// One manifest offers all three routes. Deliberately use IDs with no relationship to providers.
function multiWorld(label) {
  const w = world({ scratch: known(label), node: process.execPath, account: username,
    cookRepo: flags['cook-repo'], chronicle: flags.chronicle, name: 'cli-fixture', liveDigest: sha256(key) });
  bindRecipe(w, false);
  const file = 'binding-check.mjs';
  const plugin = Buffer.from(`import fs from 'node:fs';
  export const switch_preflight = ({protocol, hook, from, to, config, paths}) => {
    const reply = (status, reason) => ({ protocol, hook, status, reason });
    if (from !== 'messages' || to !== 'responses' || !fs.existsSync(paths.state.pack + '/dna/10-discipline.md'))
      return reply('unknown', 'no state proof');
    try {
      fs.writeFileSync(paths.data_dir + '/switch-write-should-be-denied', 'bad');
      return reply('unknown', 'authoritative state was writable');
    } catch (e) { if (e.code !== 'ERR_ACCESS_DENIED') throw e; }
    const mode = fs.readFileSync(paths.data_dir + '/switch-mode', 'utf8');
    if (mode === 'refused' && config.route === 'messages') return reply('refused', 'unreviewed history fixture');
    if (mode === 'unknown' && config.route === 'responses') return reply('unknown', 'Review status cannot be determined');
    return reply('ok');
  };
  export const check = ({protocol, hook, phase, binding_switch, agent, config}) => ({
    protocol, hook, checks: [{name: phase === 'verify' && binding_switch ? 'route_pair' : 'route',
      ok: agent.binding === config.route && (!binding_switch ||
        (binding_switch.from === 'messages' && binding_switch.to === 'responses' && agent.model !== 'gamma-red'))}]
  });
  export const state = ({protocol, hook, agent}) => ({ protocol, hook, checks: [], values: { route: agent.binding } });`);
  putObject(w.inputs, file, plugin);
  const profile = (route, readback = ['pack']) => ({
    profile: { id: 'witness-' + route, version: 1 },
    plugin: { input: file, sha256: sha256(plugin), capabilities: ['check', 'state', ...(route === 'subscription' ? [] : ['switch_preflight'])], readback, config: { route } },
  });
  const t = templateRepository(w, template => {
    const { recipe, bindings } = template.agent;
    template.state.pack.frozen = ['dna/'];
    delete template.plugin;
    template.agent = { recipe, bindings, model_bindings: {
      messages: { provider: 'anthropic', models: ['alpha', 'shared'], secrets: ['ANTHROPIC_API_KEY'],
        params: { thinking: { budget: 123 } }, switch_from: [], ...profile('messages') },
      subscription: { provider: 'openai-codex', models: ['beta'], secrets: [],
        params: { codex: { effort: 'low' } }, agent_clis: { codex: { source: 'system' } }, ...profile('subscription') },
      responses: { provider: 'openai-responses', models: ['gamma-*', 'shared'], secrets: ['OPENAI_API_KEY'],
        params: { reasoning: { effort: 'medium' } }, switch_from: ['messages'], ...profile('responses', ['pack', 'data_dir']) },
    } };
  });
  const system = path.join(w.tools, 'codex'), decl = load(w.decl);
  fs.writeFileSync(system, fakeCodex(versionA), { mode: 0o755 });
  decl.tools.codex = system;
  delete decl.agent;
  write(w.decl, decl);
  write(path.join(w.scratch, 'registry.json'), { offline: true });
  fs.writeFileSync(path.join(w.tools, 'host-executions'), '');
  const expectDigest = value => fs.writeFileSync(path.join(w.tools, 'expect-digest'), value === null ? '' : sha256(value));
  return { ...w, ref: t.ref, expectDigest, auth: path.join(w.paths.state, 'codex-home-subscription', 'auth.json') };
}
const multi = multiWorld('model-bindings');
multi.expectDigest(key);
const answers = path.join(multi.work, 'answers.json');
for (const [model, message] of [['shared', /messages.*responses/u], ['unknown', /no binding.*anthropic.*openai-codex.*openai-responses/u]]) {
  write(answers, { 'agent.model': model });
  const rejected = await terminal(multi, 'bindings-' + model, ['install', '--decl', multi.decl, '--yes', '--answers', answers], [], 2, driver);
  assert.equal(rejected.core.error_code, 'E_DECL');
  assert.match(rejected.core.msg, message);
  assert.ok(!rejected.output.includes('Bind credentials'));
}
const starter = kitchen(multi, process.execPath, ['new', 'alternate', '--from', multi.ref.source, '--model', 'gamma-2026',
  '--out', path.join(multi.home, 'alternate.yaml')], { driver });
assert.equal(starter.status, 0, starter.stderr);
assert.equal(starter.receipt.core.binding, 'responses');

const gitReplies = [['Git name [Kitchen Fixture Agent]:', '\n'], ['Git email [kitchen-e2e@example.invalid]:', '\n']];
const installMulti = w => ['install', '--decl', w.decl, '--yes'];
const alpha = await terminal(multi, 'binding-messages-install', installMulti(multi),
  [['Agent model [Enter another model ID] (arrows or number):', '1\n'], ...gitReplies, ['Secret ANTHROPIC_API_KEY (hidden):', key + '\n']], 0, driver);
assert.equal(alpha.core.binding, 'messages');
const before = assertNoCli(multi, alpha);
assert.equal(load(path.join(before, 'cook-recipe.json')).agent.provider, 'anthropic');
assert.deepEqual(load(path.join(before, 'cook-recipe.json')).agent.thinking, { budget: 123 });
const oldCreds = multi.paths.secrets_file + '.binding-messages', newCreds = multi.paths.secrets_file + '.binding-responses';
exclude.add(oldCreds);
exclude.add(newCreds);
exclude.add(path.join(before, 'secrets.env'));
assert.ok(load(oldCreds).ANTHROPIC_API_KEY === key);
assert.ok(!fs.existsSync(newCreds) && !fs.existsSync(multi.paths.secrets_file));
const frozen = id => load(path.join(multi.root, 'kitchen/releases', path.basename(id), 'policy.json')).frozen;
const stateIdentity = () => [fs.statSync(multi.paths.pack).ino, fs.statSync(multi.paths.store).ino,
  git(['rev-parse', 'HEAD'], multi.paths.pack), read(path.join(multi.paths.pack, 'dna/10-discipline.md')),
  read(path.join(multi.paths.store, 'sessions.json'))];
const identity = stateIdentity();
const beforeFrozen = frozen(before);
const modelUpdate = (model, ...flags) => ['update', '--decl', multi.decl, '--model', model, ...flags];
const refuse = check(multi, 'update', ['--model', 'beta'], { expected: 2, label: 'switch-hook-missing' });
assert.match(refuse.msg, /target plugin does not declare switch_preflight/u);
assert.equal(refuse.changed, false);
assert.equal(fs.readlinkSync(path.join(multi.root, 'current')), before);
const bindingPreview = check(multi, 'update', ['--plan-only', '--model', 'gamma-2026'], { label: 'binding-preview' });
assert.equal(bindingPreview.summary.route.to.binding, 'responses');
assert.deepEqual(bindingPreview.summary.route.to.slots, ['OPENAI_API_KEY']);
assert.match(check(multi, 'update', ['--plan-only', '--model', 'shared'], { expected: 2, label: 'ambiguous-update' }).msg,
  /several bindings.*messages.*responses/u);
assert.equal(check(multi, 'update', ['--plan-only', '--model', 'shared', '--binding', 'responses'],
  { label: 'explicit-update-binding' }).target_binding, 'responses');
const needStop = check(multi, 'update', ['--model', 'gamma-2026'], { expected: 1, label: 'binding-switch-active' });
assert.equal(needStop.error_code, 'E_UNIT');
assert.ok(!fs.existsSync(newCreds));
stop(multi);
const job = path.join(multi.tools, 'fake-systemd', multi.unit + '.job');
fs.writeFileSync(job, '23\n');
assert.equal(check(multi, 'update', ['--model', 'gamma-2026'], { expected: 1, label: 'binding-switch-busy' }).error_code, 'E_UNIT');
fs.unlinkSync(job);
const switchMode = path.join(multi.paths.store, 'switch-mode');
for (const [mode, reason] of [['refused', 'unreviewed history fixture'], ['unknown', 'Review status cannot be determined']]) {
  fs.writeFileSync(switchMode, mode, { mode: 0o600 });
  const original = read(multi.decl), builds = fs.readdirSync(path.join(multi.root, 'builds')).sort();
  const rejected = check(multi, 'update', ['--model', 'gamma-2026'], { expected: 3, label: 'switch-hook-' + mode });
  assert.equal(rejected.switch_preflight.status, mode);
  assert.equal(rejected.switch_preflight.reason, reason);
  assert.ok(rejected.msg.includes(reason));
  assert.equal(rejected.changed, false);
  assert.deepEqual(rejected.changes, []);
  assert.equal(rejected.steps.credentials, undefined);
  assert.equal(read(multi.decl), original);
  assert.equal(fs.readlinkSync(path.join(multi.root, 'current')), before);
  assert.deepEqual(fs.readdirSync(path.join(multi.root, 'builds')).sort(), builds);
  assert.deepEqual(stateIdentity(), identity);
  assert.ok(!fs.existsSync(newCreds) && !fs.existsSync(path.join(multi.paths.store, 'switch-write-should-be-denied')));
}
fs.writeFileSync(switchMode, 'ok');
const missing = check(multi, 'update', ['--model', 'gamma-2026'], { expected: 2, label: 'binding-switch-no-credentials' });
assert.equal(missing.error_code, 'E_SECRETS');
const cycleBefore = read(multi.decl);
const cycled = check(multi, 'update', ['--model', 'gamma-2026', '--secrets-fd', '0'], {
  expected: 1, label: 'binding-switch-stop-cycle', extraEnv: { KITCHEN_TEST_UPDATE_CYCLE: multi.unit },
  stdin: JSON.stringify({ OPENAI_API_KEY: rotation }),
});
assert.equal(cycled.error_code, 'E_UNIT');
assert.equal(cycled.failed_step, 'start');
assert.equal(cycled.activation, 'not_started');
assert.match(cycled.msg, /connectome-kitchen detected a different stop interval.*operator must keep Review and writers outside the unit cgroup/u);
assert.deepEqual(cycled.steps.transition.core.switch_preflight, [{ side: 'deployed', status: 'ok' }, { side: 'target', status: 'ok' }]);
assert.equal(read(multi.decl), cycleBefore);
assert.equal(fs.readlinkSync(path.join(multi.root, 'current')), before);
assert.ok(load(oldCreds).ANTHROPIC_API_KEY === key);
multi.expectDigest(rotation);
const red = await terminal(multi, 'binding-review-refusal', modelUpdate('gamma-red', '--interactive'), [
  ['Secret OPENAI_API_KEY (hidden):', rotation + '\n'],
], 3, driver);
assert.equal(red.core.failed_step, 'verify');
assert.equal(red.core.steps.start, undefined);
assert.ok(red.core.steps.verify.core.checks.some(c => c.name === 'template.route_pair' && !c.ok));
assert.equal(load(multi.decl).agent.binding, 'messages');
assert.equal(fs.readlinkSync(path.join(multi.root, 'current')), before);
const switched = await terminal(multi, 'binding-switch', modelUpdate('gamma-2026', '--interactive'), [
  ['Secret OPENAI_API_KEY (hidden):', rotation + '\n'],
], 0, driver);
assert.deepEqual([switched.core.previous_binding, switched.core.target_binding], ['messages', 'responses']);
assert.deepEqual(switched.core.steps.transition.core.switch_preflight,
  [{ side: 'deployed', status: 'ok' }, { side: 'target', status: 'ok' }]);
assert.match(switched.output, /Binding switch:.*messages.*responses/u);
assert.ok(!switched.output.includes('Codex login') && !switched.output.includes('Secret ANTHROPIC_API_KEY'));
assert.ok(switched.core.steps.verify.core.checks.some(c => c.name === 'template.route_pair' && c.ok));
const after = fs.readlinkSync(path.join(multi.root, 'current'));
exclude.add(path.join(after, 'secrets.env'));
assert.deepEqual(stateIdentity(), identity);
assert.deepEqual(frozen(after), beforeFrozen);
assert.deepEqual(Object.keys(load(newCreds)), ['OPENAI_API_KEY']);
assert.ok(load(newCreds).OPENAI_API_KEY === rotation && load(oldCreds).ANTHROPIC_API_KEY === key);
assert.equal(load(path.join(after, 'connectome.lock')).agent_binding, 'responses');
const targetRecipe = load(path.join(after, 'cook-recipe.json'));
assert.equal(targetRecipe.agent.provider, 'openai-responses');
assert.deepEqual(targetRecipe.agent.reasoning, { effort: 'medium' });
assert.deepEqual(targetRecipe.extensions, load(path.join(before, 'cook-recipe.json')).extensions);
assert.equal(check(multi, 'update', ['--plan-only'], { label: 'keep-binding' }).target_binding, 'responses');
const disallowed = check(multi, 'update', ['--model', 'alpha'], { expected: 2, label: 'unqualified-switch' });
assert.match(disallowed.msg, /responses → messages.*not allowed/u);
assert.equal(disallowed.changed, false);
stop(multi);
assert.equal(check(multi, 'readback', [], { label: 'binding-readback' }).readback.state.template.route, 'responses');
const lockPath = path.join(after, 'connectome.lock'), goodLock = load(lockPath);
write(lockPath, { ...goodLock, agent_binding: 'unknown-binding' });
assert.match(check(multi, 'update', ['--plan-only'], { expected: 2, label: 'unknown-lock-binding' }).msg, /binding id.*stale or unknown/u);
assert.match(check(multi, 'verify', ['--local'], { expected: 3, label: 'unknown-lock-local' }).msg, /binding id.*stale or unknown/u);
write(lockPath, goodLock);

const responses = multiWorld('model-binding-shared');
responses.expectDigest(key);
const shared = await terminal(responses, 'binding-ambiguous-interactive', installMulti(responses), [
  ['Agent model [Enter another model ID] (arrows or number):', '2\n'], ...gitReplies, ['Model binding (arrows or number):', '2\n'],
  ['Secret OPENAI_API_KEY (hidden):', key + '\n'],
], 0, driver);
assert.equal(shared.core.binding, 'responses');
const sharedBuild = assertNoCli(responses, shared);
exclude.add(responses.paths.secrets_file + '.binding-responses');
exclude.add(path.join(sharedBuild, 'secrets.env'));

const codex = multiWorld('model-binding-codex');
codex.expectDigest(null);
const subscribed = await terminal(codex, 'binding-codex-install', installMulti(codex), [
  ['Agent model [Enter another model ID] (arrows or number):', '3\n'], ...gitReplies, ['Codex login [device-code] (arrows or number):', '\n'],
], 0, driver);
assert.equal(subscribed.core.binding, 'subscription');
assert.ok(!subscribed.output.includes('API key (OpenAI Responses)'));
assert.equal(subscribed.core.steps.login.core.authenticated, true);
const codexBuild = fs.readlinkSync(path.join(codex.root, 'current'));
assert.equal(load(path.join(codexBuild, 'connectome.lock')).agent_clis.codex.source, 'system');
assert.ok(!fs.existsSync(codex.paths.secrets_file + '.binding-messages'));
exclude.add(codex.auth);

let scanned = 0;
function scan(dir, isEvidence) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) { scan(file, isEvidence); continue; }
    if (!entry.isFile() || exclude.has(file)) continue;
    const bytes = fs.readFileSync(file);
    for (const secret of [marker, rotation, key]) assert.ok(!bytes.includes(secret), 'secret canary found outside private files: ' + file);
    if (isEvidence && !file.endsWith('.tty')) assert.ok(!bytes.includes(code), 'device code outside the PTY');
    scanned++;
  }
}
scan(flags.scratch, false);
scan(flags.evidence, true);
write(evidence('summary.json'), { files_scanned: scanned, expected_private_files_excluded: exclude.size, canary_hits: 0 });
console.log('agent CLI fixture passed; ' + scanned + ' files scanned, zero secret canary hits');
