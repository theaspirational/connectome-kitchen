// `kitchen launch-check --locator <file> <build>`, the per-build check the stable launcher runs
// (src/kitchen/launch-check.ts). It is Kitchen's local build verify of the build it is given, plus the Host admission
// where the build's Host has a supported preflight; it starts no Kitchen command, and `verify --local` starts no check.
// The world is the connector fixture's mock agent, prepared and started by the stand-in Cook and Host.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BUILD_VERIFY_ONLY, launchCheck, launchCheckArgv } from '../../dist/kitchen/launch-check.js';
import { realHost } from '../../dist/io/host.js';
import { connectorFixtures, expect } from '../kitchen/connector-fixture.mjs';
import { kitchen, privateScratch } from '../kitchen/world.mjs';

const root = privateScratch('launch-check');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const { launch, fixture, prepareAndStart } = connectorFixtures(root);
const node = process.execPath, driver = path.resolve('test/kitchen/driver.mjs');
const check = (w, ...args) => kitchen(w, node, ['launch-check', ...args], { driver });
const locatorOf = w => path.join(w.root, 'kitchen', 'unit-locator');

let world, build;
test.before(() => {
  world = fixture('started');
  build = expect(prepareAndStart(world)).build_dir;
});

test('launch-check: the given build passes the build verify; without a Host preflight it says build verify only', () => {
  const result = check(world, '--locator', locatorOf(world), build);
  const core = expect(result);
  assert.equal(core.build, build);
  assert.equal(core.host_admission, 'none');
  assert.equal(core.scope, BUILD_VERIFY_ONLY);
  assert.match(core.scope, /not a check of state compatibility/u);
  assert.equal(core.current, undefined, 'the launched build, not whatever current names now');
  for (const name of ['unit.release', 'recipe', 'secrets.env', 'secret_files']) assert.ok(core.checks.some(c => c.name === name && c.ok), name);
  assert.equal(core.checks.some(c => c.name === 'host.admission'), false);
});

test('launch-check: a red build check exits non-zero (3); so does a path that is not a build of the locator\'s root', () => {
  const recipe = path.join(build, 'cook-recipe.json'), bytes = fs.readFileSync(recipe);
  try {
    fs.writeFileSync(recipe, Buffer.concat([bytes, Buffer.from(' ')]));
    const result = check(world, '--locator', locatorOf(world), build);
    assert.equal(result.status, 3, result.stdout);
    assert.equal(result.receipt.core.error_code, 'E_CHECK');
    assert.equal(result.receipt.core.checks.find(c => c.name === 'recipe').ok, false);
  } finally { fs.writeFileSync(recipe, bytes); }
  const elsewhere = check(world, '--locator', locatorOf(world), path.join(root, 'started'));
  assert.equal(elsewhere.status, 3);
  assert.equal(elsewhere.receipt.core.checks[0].name, 'unit.release');
  const bad = check(world, '--locator', locatorOf(world), build, '--local');
  assert.equal(bad.status, 2, bad.stdout);
  assert.equal(bad.receipt.core.error_code, 'E_CONTRACT');
});

test('no recursion: verify --local and launch-check run no check, and the check Kitchen hands the engine is not verify --local', () => {
  const tripwire = path.join(root, 'tripwire');
  const file = path.join(build, 'check');
  fs.writeFileSync(file, '#!/bin/sh\necho ran >>' + tripwire + '\nexit 0\n', { mode: 0o700 });
  try {
    expect(launch(world, ['verify', '--local']));
    expect(check(world, '--locator', locatorOf(world), build));
    assert.equal(fs.existsSync(tripwire), false, 'a check was started');
  } finally { fs.rmSync(file, { force: true }); }
  const argv = launchCheckArgv(path.join(world.root, 'kitchen'));
  // [runtime, (Bun's --no-install --no-env-file --config=/dev/null), CLI, ...]
  assert.equal(argv[0], process.execPath);
  assert.deepEqual(argv.slice(-3), ['launch-check', '--locator', locatorOf(world)]);
  assert.ok(!argv.includes('verify') && !argv.includes('--local'));
});

test('launch-check: with a Host preflight, the step-1 runner gets the build\'s own Bun, app, data dir, runtime recipe and the launcher env', () => {
  // In process, with the driver's model of the directories above the sandbox.
  const above = new Set(); for (let at = path.dirname(world.scratch); ; at = path.dirname(at)) { above.add(at); if (at === '/') break; }
  const host = { ...realHost, lstat: target => above.has(target) ? { mode: fs.constants.S_IFDIR | 0o755, uid: 0, gid: 0 } : realHost.lstat(target) };
  const schema = { facts: [], codes: { recipe: { ok: [[], []] }, 'host-isolation': { ok: [[], []] } }, errors: [] };
  const requests = [];
  const run = verdict => launchCheck(locatorOf(world), build, host, undefined, {
    preflight: () => ({ script: 'scripts/pilot/preflight.ts', schema }),
    env: { RELEASE_ENV: 'from the launcher' },
    admit: request => { requests.push(request); return verdict; },
  });
  const passed = run({ ok: true, status: 0, checks: [] });
  assert.equal(passed.status, 0, JSON.stringify(passed.core.checks?.filter(c => !c.ok)));
  assert.equal(passed.core.host_admission, 'run');
  assert.equal(passed.core.scope, undefined);
  assert.ok(passed.core.checks.find(c => c.name === 'host.admission').ok);
  const [request] = requests;
  const id = path.basename(build);
  assert.equal(request.script, 'scripts/pilot/preflight.ts');
  assert.equal(request.recipe, path.join(world.root, 'cook-config', id, 'recipes', 'cook-recipe.json'));
  assert.ok(request.app === build || request.app.startsWith(build + '/'), request.app);
  assert.equal(request.env.RELEASE_ENV, 'from the launcher');
  assert.ok(path.isAbsolute(request.bun) && path.isAbsolute(request.dataDir));
  const refused = run({ ok: false, reason: 'refused', status: 1, codes: ['recipe-invalid'], checks: [] });
  assert.equal(refused.status, 3);
  assert.equal(refused.core.error_code, 'E_CHECK');
  assert.match(refused.core.checks.find(c => c.name === 'host.admission').detail, /refused \(refused: recipe-invalid\)/u);
  assert.equal(os.userInfo().uid, process.geteuid());
});
