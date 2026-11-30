import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isBuiltin } from 'node:module';
import { spawnSync } from 'node:child_process';
import { boundary } from '../../dist/kitchen/run-boundary.js';
import { guardArgv } from '../../dist/kitchen/guard.js';
import { Deployment } from '../../dist/deploy.js';
import { loads } from '../../dist/pylike/pyjson.js';
import { bindRecipe, kitchen, privateScratch, ROOT, sha256, world } from '../kitchen/world.mjs';

const node = process.execPath, artifact = path.join(ROOT, 'dist/kitchen-0.1.0.mjs');
const scratch = privateScratch('packaging');
const driver = path.join(ROOT, 'test/kitchen/driver.mjs');
const ready = (label, options = {}) => {
  const w = world({ scratch: path.join(scratch, label), node, account: os.userInfo().username, plain: true, ...options });
  bindRecipe(w, true);
  return w;
};
const receipt = (result, status) => {
  assert.equal(result.status, status, result.stdout + result.stderr);
  assert.equal(result.lines, 1);
  assert.equal(result.receipt.meta.exit, status);
  return result.receipt;
};
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

test('2m packaged gate: no restart without uptake; with uptake starts and runs locked health exactly once', () => {
  // The artifact is literally on its own; neither dist siblings nor a checkout can supply its guard or local check.
  fs.mkdirSync(path.join(ROOT, '.cache'), { recursive: true });
  const install = fs.mkdtempSync(path.join(ROOT, '.cache', 'packaged-gate-'));
  test.after(() => fs.rmSync(install, { recursive: true, force: true }));
  const cli = path.join(install, 'kitchen.mjs');
  fs.copyFileSync(artifact, cli);
  for (const allowed of [false, true]) {
    const w = ready('gate-' + allowed, { observe: true });
    const ran = path.join(w.tools, 'health-runs'), health = path.join(w.tools, 'health');
    fs.writeFileSync(health, '#!/bin/sh\nprintf "%s\n" "$PWD" >>' + ran + '\n', { mode: 0o755 });
    // Only preparation needs the synthetic Cook seam. The activation below is a fresh invocation of the real file.
    const built = receipt(kitchen(w, node, ['prepare', '--decl', w.decl], { driver }), 0).core;
    const lock = JSON.parse(fs.readFileSync(path.join(built.build_dir, 'connectome.lock'), 'utf8'));
    assert.deepEqual(lock.health.command, [health]);
    const manager = path.join(w.tools, 'fake-systemd');
    fs.mkdirSync(manager, { recursive: true });
    if (!allowed) fs.writeFileSync(path.join(manager, 'ignore-local-check'), '');
    const started = receipt(kitchen(w, node, ['start', '--decl', w.decl], { cli }), allowed ? 0 : 1).core;
    const calls = fs.readFileSync(path.join(manager, 'calls.log'), 'utf8').trim().split('\n');
    assert.ok(calls.includes('--user daemon-reload'));
    assert.ok(calls.some(line => line.startsWith('--user show -p ExecStartPre ')));
    const starts = calls.filter(call => /^--user (?:start|restart)\b/u.test(call));
    if (!allowed) {
      assert.deepEqual(starts, []);
      assert.equal(fs.existsSync(ran), false);
      assert.equal(started.error_code, 'E_UNIT');
      assert.match(started.msg, /the unit was not started/u);
    } else {
      assert.deepEqual(starts, ['--user restart ' + w.unit]);
      assert.equal(started.service_manager_start.ok, true);
      assert.equal(started.local_check.loaded, true);
      assert.equal(started.checks.every(c => c.ok), true);
      assert.equal(fs.readFileSync(ran, 'utf8'), built.build_dir + '\n');
      const pre = JSON.parse(fs.readFileSync(path.join(manager, 'prestart.jsonl'), 'utf8').trim());
      assert.equal(pre.status, 0);
      assert.ok(fs.readFileSync(started.local_check.file, 'utf8').includes(' ' + cli + ' verify --local '),
        'the blocking check ran the same installed file');
      assert.equal(fs.readFileSync(path.join(manager, w.unit + '.state'), 'utf8').trim(), 'active');
    }
  }
});

test('2m run boundary forwards only its guard, exact adapter, and a build-specific lock argv with that cwd', () => {
  const prefix = guardArgv('a.service', '/usr/bin/systemctl', 'start', '/dev/null');
  const adapter = [node, artifact, '--spec', '/one/deployment.json', '--out', '/one'];
  const oldHealth = ['/tool/health', 'old'], nextHealth = ['/tool/health', 'new'];
  const permit = { guard: prefix, adapter: { argv: adapter, cwd: '/one' },
    health: new Map([['/one', nextHealth], ['/two', oldHealth]]) };
  const seen = [], gated = [];
  const run = boundary(permit, (argv, opts) => seen.push([argv, opts.cwd, opts.stdin]), (verb, invoke) => { gated.push(verb); invoke(); });
  for (const [argv, opts] of [
    [['/bin/true'], {}], [[...prefix, 'restart', 'b.service'], {}],
    [[...prefix, '--system', 'restart', 'a.service'], {}],
    [[...prefix.slice(0, -2), '/bin/true', '--user', 'restart', 'a.service'], {}],
    [adapter, { cwd: '/one' }], [adapter, { adapter: true, cwd: '/two' }],
    [[...adapter, '--extra'], { adapter: true, cwd: '/one' }],
    [nextHealth, { cwd: '/two' }], [oldHealth, { cwd: '/one' }],
    [nextHealth, {}], [nextHealth, { cwd: '/one', adapter: true }],
    [[...nextHealth, 'extra'], { cwd: '/one' }],
  ]) assert.throws(() => run(argv, opts), /outside the run boundary/u, JSON.stringify([argv, opts]));
  assert.deepEqual(seen, []);
  const start = [...prefix, 'restart', 'a.service'];
  run(start);
  run(adapter, { adapter: true, cwd: '/one' });
  run(nextHealth, { cwd: '/one' });
  run(oldHealth, { cwd: '/two' });
  assert.deepEqual(gated, ['restart']);
  assert.deepEqual(seen, [[start, undefined, 'ignore'], [adapter, '/one', 'ignore'],
    [nextHealth, '/one', 'ignore'], [oldHealth, '/two', 'ignore']]);
});

test('2m packaged start refuses health argv with an extra word before it runs', () => {
  const w = ready('boundary', { observe: true });
  const ran = path.join(w.tools, 'health-runs'), health = path.join(w.tools, 'health');
  fs.writeFileSync(health, '#!/bin/sh\nprintf "%s\\n" "$*" >>"' + ran + '"\n', { mode: 0o755 });
  const built = receipt(kitchen(w, node, ['prepare', '--decl', w.decl], { driver }), 0).core;
  const lock = JSON.parse(fs.readFileSync(path.join(built.build_dir, 'connectome.lock'), 'utf8'));
  assert.deepEqual(lock.health.command, [health]);
  // Patch the same packaged Deployment instance the CLI invokes, not dev ESM.
  const preload = path.join(w.tools, 'boundary.mjs');
  const probe = path.join(w.tools, 'boundary-error');
  fs.writeFileSync(preload, `import fs from 'node:fs';
import { Deployment } from ${JSON.stringify(artifact)};
Deployment.prototype._health = function (_units, _lock, build) {
  try { return this.runner(${JSON.stringify([health, 'extra'])}, { cwd: build }); }
  catch (error) { fs.writeFileSync(${JSON.stringify(probe)}, error.message); throw error; }
};
`);
  const started = receipt(kitchen(w, node, ['start', '--decl', w.decl],
    { driver, extraEnv: { NODE_OPTIONS: '--import ' + preload } }), 1).core;
  assert.equal(started.error_code, 'E_ENGINE');
  assert.match(fs.readFileSync(probe, 'utf8'), /outside the run boundary/u);
  assert.equal(fs.existsSync(ran), false, 'health argv never reached the executable');
});

test('2m guard argv is not part of the engine request identity', () => {
  const w = ready('identity');
  const capture = path.join(w.tools, 'requests.jsonl');
  const p = receipt(kitchen(w, node, ['prepare', '--decl', w.decl], { driver, extraEnv: { KITCHEN_TEST_CAPTURE: capture } }), 0);
  const body = fs.readFileSync(capture, 'utf8').trim().split('\n').map(line => JSON.parse(line)).find(row => row.request).request.request;
  const binding = JSON.parse(fs.readFileSync(path.join(w.root, 'kitchen/releases', p.core.request_id, 'binding.json'), 'utf8'));
  const request = systemctl => {
    const args = loads(JSON.stringify({ ...body, systemctl }));
    return new Deployment({ root: args.get('root'), unit_dir: args.get('unit_dir'), config: args.get('config'),
      versions: args.get('versions'), cook_command: binding.cook_identity,
      release_policy: binding.policy_sha256, systemctl: args.get('systemctl') }).request_id;
  };
  assert.equal(request(body.systemctl), p.core.request_id);
  assert.equal(request(guardArgv(w.unit, '/bin/false', 'stopped-upgrade', '/dev/null')), p.core.request_id);
});

test('2m adapter mode is selected by first-word --spec only', () => {
  const invoke = (entry, argv) => spawnSync(node, [entry, ...argv], { encoding: 'utf8', env: {} });
  const spec = ['--spec', '/nonexistent'];
  const adapter = invoke(path.join(ROOT, 'dist/cook-adapter.js'), spec), packaged = invoke(artifact, spec);
  assert.notEqual(adapter.status, 0);
  assert.equal(packaged.stdout, '');
  assert.equal(packaged.stderr.trim().split('\n').length, 1);
  assert.deepEqual([packaged.status, packaged.stderr], [adapter.status, adapter.stderr]);
  for (const argv of [['--spec=/nonexistent'], ['plan', ...spec], ['version', ...spec]]) {
    const cli = invoke(artifact, argv);
    assert.equal(cli.status, 2);
    assert.equal(cli.stderr, '');
    assert.equal(JSON.parse(cli.stdout).core.error_code, 'E_CONTRACT');
  }
});

test('2m C13e/C142d: JS dist uses only local ESM and node builtins; bundle imports only node builtins', () => {
  const files = fs.readdirSync('dist', { recursive: true }).filter(name => /\.m?js$/u.test(name));
  const scan = spawnSync(node, ['--experimental-vm-modules', '--disable-warning=ExperimentalWarning', '--input-type=module',
    '-e', `
      import { readFileSync } from 'node:fs';
      import { SourceTextModule } from 'node:vm';
      console.log(JSON.stringify(Object.fromEntries(process.argv.slice(1).map(file =>
        [file, new SourceTextModule(readFileSync(file, 'utf8')).moduleRequests.map(request => request.specifier)]))));
    `, ...files.map(leaf => path.join('dist', leaf))], { encoding: 'utf8' });
  assert.equal(scan.status, 0, scan.stderr);
  const builtins = name => name.startsWith('node:') && isBuiltin(name);
  const imports = JSON.parse(scan.stdout);
  const bundled = imports[path.relative(ROOT, artifact)];
  assert.ok(bundled.length >= 10);
  assert.ok(bundled.every(builtins));
  for (const [leaf, specs] of Object.entries(imports)) for (const spec of specs)
    assert.ok(spec.startsWith('./') || spec.startsWith('../') || builtins(spec), leaf + ': ' + spec);
});

test('2m C136d: the packaged declaration CLI refuses effective UID zero before creating anything', () => {
  const w = ready('root');
  const preload = path.join(w.tools, 'uid.cjs');
  fs.writeFileSync(preload, 'process.geteuid = () => 0;\n');
  const result = receipt(kitchen(w, node, ['plan', '--decl', w.decl], { extraEnv: { NODE_OPTIONS: '--require ' + preload } }), 1);
  assert.equal(result.core.error_code, 'E_HOST_PREREQ');
  assert.match(result.core.msg, /never runs as root/u);
  assert.equal(fs.existsSync(w.root), false);
});

test('2m C142a: packaged plan recognizes Linux x64 and refuses a wrong Node executable pin', () => {
  const w = ready('node-pin');
  const plan = receipt(kitchen(w, node, ['plan', '--decl', w.decl]), 0);
  assert.deepEqual(plan.core.host.find(c => c.name === 'host.platform'), { name: 'host.platform', ok: true, detail: 'linux x64' });
  assert.match(plan.core.host.find(c => c.name === 'host.node').detail, /v24\.14\.0, the pinned executable/u);
  const text = fs.readFileSync(w.decl, 'utf8');
  fs.writeFileSync(w.decl, text.replace(/(node: \{version: 24\.14\.0, sha256: )[0-9a-f]{64}/u, '$1' + 'f'.repeat(64)));
  const red = receipt(kitchen(w, node, ['prepare', '--decl', w.decl]), 1);
  assert.equal(red.core.error_code, 'E_HOST_PREREQ');
  assert.match(JSON.stringify(red.core), /not the pinned executable/u);
});

test('2m C142a: packaged archive reader refuses a runtime outside its verified list', () => {
  const w = ready('archive-runtime');
  const preload = path.join(w.tools, 'runtime.cjs');
  fs.writeFileSync(preload, "Object.defineProperty(process.versions, 'node', { value: '24.0.0' });\n");
  const red = receipt(kitchen(w, node, ['prepare', '--decl', w.decl], { extraEnv: { NODE_OPTIONS: '--require ' + preload } }), 1);
  assert.equal(red.core.error_code, 'E_ENGINE');
  const log = fs.readFileSync(path.join(w.root, 'kitchen/kitchen.log'), 'utf8');
  assert.match(log, /stepwise gzip reader is verified on Node/u);
});
