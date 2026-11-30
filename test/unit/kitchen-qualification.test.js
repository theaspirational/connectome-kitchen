// Synthetic rehearsal only: public CLI/stand-in Cook, Host and manager, no VM.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { adapterContract } from '../../dist/cook.js';
import { external_paths } from '../../dist/deploy.js';
import { realHost } from '../../dist/io/host.js';
import { profileOf } from '../../dist/kitchen/release.js';
import { loads } from '../../dist/pylike/pyjson.js';
import { lowerStandaloneRuntime, verifyStandaloneRuntime } from '../../dist/standalone-stdio.js';
import { git, npmArchive, privateScratch, ROOT, sha256, sha256File, world } from '../kitchen/world.mjs';
import { write } from '../kitchen/fetch-world.mjs';

const read = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const node = process.execPath;
const QUAL = path.join(ROOT, 'qualification');
const protocol = read(path.join(QUAL, 'protocol.json'));
const cases = ['mirror', 'plain', 'memory'];
// A real root-maintained executable for the Kitchen checks; synthetic Host never spawns it.
const launcher = fs.realpathSync('/usr/bin/true');

test('standalone external data exemption requires exact argv, pinned bytes and root-maintained executable', () => {
  const pack = path.join(os.homedir(), 'synthetic-pack');
  const args = ['serve', pack], digest = sha256File(launcher);
  const bind = ({ command = launcher, change = {}, extra = {}, host = realHost } = {}) => external_paths(
    loads(JSON.stringify({ external: [{ name: 'memory', command }] })),
    loads(JSON.stringify({ mcpServers: { memory: { source: { external: true }, command, args, ...extra } } })),
    loads(JSON.stringify([{ server: 'memory', command, args, path: pack, kind: 'dir', launcher_sha256: digest, ...change }])),
    host,
  );
  assert.deepEqual(bind(), [['memory', launcher, false, false], ['memory', pack, true, true]]);
  for (const change of [
    { args: ['--http', 'serve', pack] }, { args: ['/tmp/script.py', ...args] },
    { args: ['serve', pack + '/other'] }, { flag: '--dir' }, { kind: 'file' }, { launcher_sha256: null },
    { launcher_sha256: '0'.repeat(64) },
  ]) assert.throws(() => bind({ change }), { code: 'E_EXTERNAL_DATA_ARG' });
  assert.throws(() => bind({ change: { launcher_sha256: 'a'.repeat(64) } }), { code: 'E_EXTERNAL_COMMAND' });
  for (const extra of [{ env: { PYTHONPATH: '/tmp' } }, { inheritEnv: true }, { transport: 'sse' },
    { protocol: 'mcpl' }, { source: { external: false } }, { args: [...args, '--http'] }]) {
    assert.throws(() => bind({ extra }), { code: 'E_EXTERNAL_DATA_ARG' });
  }
  for (const [file, edit] of [[launcher, { uid: 123 }], [launcher, { mode: 0o100777 }],
    [path.dirname(launcher), { mode: 0o040777 }]]) {
    const host = { ...realHost, lstat: p => p === file ? { ...realHost.lstat(p), ...edit } : realHost.lstat(p) };
    assert.throws(() => bind({ host }), { code: 'E_EXTERNAL_COMMAND' });
  }
});

test('standalone runtime lowering removes only Cook metadata and rejects argv drift', t => {
  const root = privateScratch('standalone-runtime');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const build = path.join(root, 'builds', 'req');
  const file = path.join(root, 'cook-config/req/recipes/cook-recipe.json');
  const command = launcher, args = ['serve', path.join(root, 'pack')], external = { external: true };
  const config = { external_data_args: [{ server: 'memory', launcher_sha256: sha256File(launcher) }] };
  assert.equal(adapterContract(loads(JSON.stringify(config))), 'kitchen-cook-adapter/4');
  assert.equal(adapterContract(new Map()), 'kitchen-cook-adapter/3');
  const staged = loads(JSON.stringify({ mcpServers: { memory: { command, args, source: external } } }));
  const cooked = { mcpServers: { memory: { command, args, sourceMeta: external }, other: { sourceMeta: external } } };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const cookOutput = (recipe, override) => {
    fs.writeFileSync(file, JSON.stringify(recipe), { mode: 0o600 });
    return loads(JSON.stringify({ outputs: [{ path: path.relative(build, file), mode: 0o600, sha256: override ?? sha256File(file) }] }));
  };
  const names = ['memory'];
  const badDigest = cookOutput(cooked, 'a'.repeat(64));
  assert.throws(() => lowerStandaloneRuntime(build, staged, names, badDigest), /invalid standalone runtime recipe output/u);
  const badArgs = structuredClone(cooked);
  badArgs.mcpServers.memory.args.push('--http');
  const badLock = cookOutput(badArgs);
  assert.throws(() => lowerStandaloneRuntime(build, staged, names, badLock), /differs from reviewed invocation/u);
  const lock = cookOutput(cooked);
  lowerStandaloneRuntime(build, staged, names, lock);
  assert.deepEqual(read(file), { mcpServers: { memory: { command, args }, other: { sourceMeta: external } } });
  verifyStandaloneRuntime(build, staged, names, lock);
  cookOutput(badArgs);
  assert.throws(() => verifyStandaloneRuntime(build, staged, names), /differs from reviewed invocation/u);
});

for (const hasHead of [true, false]) test(`VM kit stages and rehearses both templates with a ${hasHead ? 'gitHead' : 'commitless'} framework archive`, { timeout: 180_000 }, t => {
  const savedUmask = process.umask(0o077);
  t.after(() => process.umask(savedUmask));
  const root = privateScratch('qualification');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const kit = path.join(root, 'kit');
  const home = path.join(root, 'home');
  for (const dir of [home, path.join(root, 'xdg'), path.join(root, 'tools')]) fs.mkdirSync(dir, { mode: 0o700 });
  fs.writeFileSync(path.join(root, 'tools/host-executions'), '');
  const run = (exe, args, options = {}) => {
    const p = spawnSync(exe, args, { encoding: 'utf8', cwd: root, maxBuffer: 8 << 20, ...options });
    if (p.error) throw p.error;
    return p;
  };

  const worlds = Object.fromEntries(cases.map(c => [c,
    world({ scratch: path.join(root, c), node, account: os.userInfo().username, plain: c !== 'memory', observe: true })]));
  const w = worlds.memory;
  const tools = Object.fromEntries(cases.map(c => {
    const manager = path.join(worlds[c].tools, 'systemctl');
    fs.writeFileSync(manager, fs.readFileSync(manager, 'utf8').replace(worlds[c].paths.unit_dir, path.join(home, '.config/systemd/user')));
    fs.writeFileSync(path.join(worlds[c].tools, 'linger'), 'no\n');
    return [c, worlds[c].tools];
  }));
  write(path.join(root, 'test.json'), { tools, node, driver: path.join(ROOT, 'test/kitchen/driver.mjs') });

  const nodeDir = 'node-v24.14.0-linux-x64';
  fs.mkdirSync(path.join(root, nodeDir, 'bin'), { recursive: true });
  fs.copyFileSync(node, path.join(root, nodeDir, 'bin/node'));
  assert.equal(run('/usr/bin/tar', ['-cJf', nodeDir + '.tar.xz', nodeDir], { env: { ...process.env, XZ_OPT: '-1' } }).status, 0);

  const framework = path.join(root, 'framework.tgz');
  const head = 'a'.repeat(39) + '1';
  const manifest = { name: '@animalabs/agent-framework', version: '0.30.0', ...(hasHead ? { gitHead: head } : {}) };
  npmArchive(path.join(root, 'pkg'), framework, manifest);
  const sri = 'sha512-' + createHash('sha512').update(fs.readFileSync(framework)).digest('base64');
  const host = path.join(w.work, 'host');
  const extension = path.join(host, 'extensions/bundle-memory');
  fs.mkdirSync(extension, { recursive: true });
  fs.writeFileSync(path.join(extension, 'index.ts'), 'export function register() {}\n');
  git(['-C', host, 'add', 'extensions']);
  git(['-C', host, 'commit', '-qm', 'Fixture Host extension']);
  const stage = (out, ...extra) => run('/usr/bin/python3', ['-IB', path.join(ROOT, 'test/kitchen/qualification-stage.py'),
    w.cookCommit, git(['-C', host, 'rev-parse', 'HEAD']), '--out', out, '--node-tar', nodeDir + '.tar.xz',
    '--cook-repo', path.join(w.work, 'cook'), '--host-repo', host, '--bun-a', w.objects.bun,
    '--agent-framework', framework, '--memory-seed-repo', path.join(w.work, 'seed'),
    '--okfy-launcher', launcher, '--vm-okfy-launcher', launcher,
    ...['context-manager', 'membrane', 'chronicle'].flatMap(name => ['--' + name, w.objects[name + '.tgz']]), ...extra]);
  if (!hasHead) {
    const rejected = path.join(root, 'rejected');
    for (const wrong of ['sha256-' + sri.slice(7), 'sha512-' + Buffer.alloc(64).toString('base64')]) {
      const p = stage(rejected, '--agent-framework-integrity', wrong);
      assert.equal(p.status, 1, p.stderr);
      assert.match(p.stderr, /agent-framework integrity must be canonical sha512 SRI matching the archive/u);
      assert.ok(!fs.existsSync(rejected));
    }
    for (const gitHead of [null, '0'.repeat(40)]) {
      npmArchive(path.join(root, 'pkg'), framework, { ...manifest, gitHead });
      const invalidHead = stage(rejected);
      assert.equal(invalidHead.status, 1, invalidHead.stderr);
      assert.match(invalidHead.stderr, /invalid supplied digest or commit/u);
      assert.ok(!fs.existsSync(rejected));
    }
    npmArchive(path.join(root, 'pkg'), framework, manifest);
    const sha256Only = path.join(root, 'sha256-only');
    const p = stage(sha256Only);
    assert.equal(p.status, 0, p.stderr);
    const pin = read(path.join(sha256Only, 'inputs.json')).packages['agent-framework'];
    assert.equal(pin.kind, 'artifact');
    assert.equal(pin.sha256, sha256File(framework));
    assert.ok(!Object.hasOwn(pin, 'integrity') && !Object.hasOwn(pin, 'commit'));
    fs.rmSync(sha256Only, { recursive: true });
  }
  const staged = stage(kit, ...(hasHead ? [] : ['--agent-framework-integrity', sri]));
  assert.equal(staged.status, 0, staged.stderr);
  assert.equal(run('/usr/bin/sha256sum', ['--strict', '-c', '--status', 'SHA256SUMS'], { cwd: kit }).status, 0);
  if (hasHead) {
    const repeat = path.join(root, 'second-kit');
    const p = stage(repeat, '--canary-bank', path.join(kit, 'canaries.json'));
    assert.equal(p.status, 0, p.stderr);
    assert.equal(run('/usr/bin/sha256sum', ['--strict', '-c', '--status', 'SHA256SUMS'], { cwd: repeat }).status, 0);
    assert.deepEqual(fs.readFileSync(path.join(kit, 'SHA256SUMS')), fs.readFileSync(path.join(repeat, 'SHA256SUMS')));
    fs.rmSync(repeat, { recursive: true });
  }
  const meta = read(path.join(kit, 'inputs.json'));
  const pin = { input: 'agent-framework.tgz', name: manifest.name, version: manifest.version, sha256: sha256File(framework),
    ...(hasHead ? { commit: head } : {}) };
  assert.deepEqual(meta.packages['agent-framework'], { ...pin, kind: hasHead ? 'git_commit' : 'artifact',
    ...(hasHead ? {} : { integrity: sri, provenance: 'registry artifact, commit not verifiable' }) });
  for (const [target, ref] of [['plain', meta.templates.plain], ['plain', meta.b], ['memory', meta.templates.memory]]) {
    const show = file => git(['--git-dir', path.join(kit, target + '.git'), 'show', ref.commit + ':' + file]);
    // Inspect the actual template emitted by staging, not a rebuilt fixture pin.
    const template = JSON.parse(show('template.yaml'));
    assert.deepEqual(template.pins.packages['agent-framework'], pin);
    if (target === 'plain') assert.deepEqual(profileOf(template), meta.profiles[0]);
    else {
      const extensionRepo = path.join(kit, 'memory-extension.git');
      assert.ok(!fs.existsSync(path.join(extensionRepo, 'FETCH_HEAD')));
      assert.deepEqual(template.externals.memory, { command: launcher, sha256: sha256File(launcher), commit: meta.okfy.commit, data: 'pack' });
      const ext = JSON.parse(show('recipe.json')).extensions['bundle-memory'];
      assert.deepEqual(ext.source, { url: null, ref: git(['--git-dir', extensionRepo, 'rev-parse', 'HEAD']) });
      assert.equal(ext.path, 'index.ts');
      assert.equal(git(['--git-dir', extensionRepo, 'rev-parse', ext.source.ref + '^{tree}']),
        git(['-C', host, 'rev-parse', 'HEAD:extensions/bundle-memory']));
      assert.ok(template.agent.bindings.some(b => b.at === '/extensions/bundle-memory/source/url' && b.value === 'parameters.extension_repo'));
    }
  }
  const bank = fs.readFileSync(path.join(kit, 'canaries.json'));
  fs.unlinkSync(path.join(kit, 'canaries.json')); // The operator retains the bank and sends it only on stdin.
  const targets = JSON.parse(bank);
  const digest = c => sha256(targets[c]);

  const report = () => run(node, ['report.mjs', 'results/'], { cwd: kit });
  const step = (op, args = [], pass = true) => {
    const p = run('/usr/bin/python3', ['-IB', path.join(ROOT, 'test/kitchen/qualification-world.py'), kit, op, ...args], { input: bank });
    for (const secret of Object.values(targets)) {
      assert.ok(!p.stdout.includes(secret));
      assert.ok(!p.stderr.includes(secret));
    }
    const target = cases.includes(args[0]) ? args[0] + '-' : '';
    const row = read(path.join(kit, 'results', target + op + '.json'));
    const diagnostic = p.status === (pass === false ? 1 : 0) ? '' : JSON.stringify([row, ...row.evidence.filter(f => f.endsWith('.json')).map(f => read(path.join(kit, 'results', f)))]);
    assert.equal(p.status, pass === false ? 1 : 0, diagnostic);
    assert.equal(row.pass, pass, JSON.stringify(row));
    assert.equal(row.mode, 'synthetic');
    if (op === 'live-key') assert.equal(p.stdout.trim(), 'match');
    return row;
  };
  const call = (op, c) => {
    const override = path.join(root, 'tools/expect-digest');
    if (c && op !== 'live-key') fs.writeFileSync(override, digest(c));
    return step(op, c ? [c] : []);
  };
  step('setup');
  step('bootstrap', [], false); // require the initial addressed reachability witness
  fs.writeFileSync(path.join(root, 'public'), '');
  step('public-window', ['--attest']);
  fs.unlinkSync(path.join(root, 'public'));
  step('bootstrap');
  for (const c of cases) for (const op of ['new', 'edit', 'secrets-file', 'fetch']) call(op, c);
  fs.writeFileSync(path.join(root, 'public'), '');
  step('public-window', ['--attest']);
  for (const op of ['plan', 'prepare', 'verify', 'start', 'live-key', 'idle-replay']) call(op, 'mirror');

  fs.unlinkSync(path.join(root, 'public'));
  step('cut-network', ['--attest']);
  // Short negative reachability/order witness before results exist.
  assert.match(report().stdout, /memory-prepare.*UNTESTED/u);
  for (const c of ['plain', 'memory'])
    for (const op of ['plan', 'prepare', 'verify', 'start', 'live-key', 'idle-replay']) call(op, c);
  for (const c of ['plain', 'memory']) {
    const agent = path.join(home, '.local/share/connectome', 'qual-' + c);
    const deployed = fs.realpathSync(path.join(agent, 'current'));
    if (c === 'memory') {
      const recipe = read(path.join(deployed, 'cook-recipe.json'));
      assert.equal(recipe.extensions['bundle-memory'].source.url, path.join(kit, 'memory-extension.git'));
      const pack = recipe.extensions['bundle-memory'].config.bundlePath;
      assert.ok(path.isAbsolute(pack));
      assert.equal(recipe.mcpServers.memory.command, launcher);
      assert.deepEqual(recipe.mcpServers.memory.args, ['serve', pack]);
      const spec = read(path.join(deployed, 'deployment.json'));
      assert.deepEqual(spec.config.external_data_args, [{ server: 'memory', command: launcher, args: ['serve', pack],
        path: pack, kind: 'dir', launcher_sha256: sha256File(launcher) }]);
      const external = read(path.join(kit, 'results/memory-start.json'));
      const startReceipt = external.evidence.find(p => p.endsWith('/start.json'));
      const reported = read(path.join(kit, 'results', startReceipt)).core.externals.memory;
      assert.equal(reported.launcher_verified, true);
      assert.equal(reported.commit_verified, false);
      assert.equal(reported.command, launcher);
      assert.ok(!Object.hasOwn(reported, 'script'));
    }
    const runtime = read(path.join(deployed, 'deployment.json')).pins.runtime;
    assert.equal(Object.hasOwn(runtime, 'agent-framework'), hasHead);
    if (hasHead) assert.equal(runtime['agent-framework'], head);
    const lock = read(path.join(deployed, 'connectome.lock'));
    if (c === 'memory') {
      const file = path.join(lock.layout.config, 'recipes/cook-recipe.json');
      const { source, ...expected } = read(path.join(deployed, 'cook-recipe.json')).mcpServers.memory;
      assert.deepEqual(source, { external: true });
      assert.deepEqual(read(file).mcpServers.memory, expected);
      assert.equal(lock.outputs.find(row => row.path === path.relative(deployed, file)).sha256, sha256File(file));
    }
    const dependency = lock.hostDependencies.find(d => d.name === manifest.name);
    assert.equal(dependency.sha256, pin.sha256);
    assert.equal(dependency.provenance.kind, hasHead ? 'git_commit' : 'artifact');
    assert.equal(dependency.provenance.commit_verifiable, hasHead);
    assert.equal(Object.hasOwn(dependency.provenance, 'commit'), hasHead);
  }
  step('host-probe', [], null);
  for (const c of cases) call('restart', c);
  fs.writeFileSync(path.join(root, 'tools/expect-digest'), digest('memory'));
  step('red-frozen');

  // A model-only boot (no real systemd, journal or /proc/MainPID).
  fs.writeFileSync(path.join(root, 'boot'), 'synthetic-A');
  step('pre-reboot');
  for (const c of cases) call('restart', c);
  fs.writeFileSync(path.join(root, 'boot'), 'synthetic-B');
  step('post-reboot');
  for (const c of cases) call('stop-readback', c);

  fs.writeFileSync(path.join(root, 'public'), '');
  step('public-window', ['--attest', '--approval', 'test-only']);
  fs.writeFileSync(path.join(root, 'tools/expect-digest'), digest('plain'));
  step('update', ['--approval', 'test-only']);
  fs.unlinkSync(path.join(root, 'public'));
  step('cut-network', ['--attest']);
  step('update-back');
  // Mirror was stopped, but the two authorized copies still exist.
  assert.equal(step('file-mode-scan').exit_codes['scan-stop-plain'], 0);
  fs.writeFileSync(path.join(root, 'tools/expect-digest'), digest('memory'));
  step('rotation');
  step('remove-remove-start');
  const leak = path.join(home, 'unexpected.bin');
  fs.writeFileSync(leak, Buffer.concat([Buffer.alloc(256 * 1024 - 8), Buffer.from(targets.memory)]));
  const red = step('canary-scan', [], false);
  assert.deepEqual(read(path.join(kit, 'results', red.evidence.find(p => p.endsWith('/files.json')))).unexpected_hits, [leak]);
  fs.unlinkSync(leak);
  assert.equal(step('canary-scan').exit_codes['scan-stop-memory'], 0);

  const result = report();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /synthetic rehearsal \(not qualification\)/u);
  assert.match(result.stdout, /canary-scan: FAIL/u);
  if (hasHead) {
    assert.ok(result.stdout.includes('commit ' + head));
    assert.doesNotMatch(result.stdout, /commit not verifiable/u);
  } else {
    assert.match(result.stdout, /Framework provenance: registry artifact, commit not verifiable/u);
    assert.ok(result.stdout.includes('integrity ' + sri));
  }
  for (const secret of Object.values(targets)) assert.ok(!result.stdout.includes(secret));
  const missing = protocol.filter(([step]) => !fs.existsSync(path.join(kit, 'results', step + '.json')) &&
    !cases.every(c => fs.existsSync(path.join(kit, 'results', c + '-' + step + '.json'))));
  assert.deepEqual(missing, []);
});

test('VM observers parse systemd 255 captures and audit actual mode-0000 files', t => {
  const scratch = privateScratch('qual-observers');
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const p = spawnSync('/usr/bin/python3', ['-B', path.join(ROOT, 'test/kitchen/qualification-observers.py'), scratch],
    { encoding: 'utf8' });
  assert.equal(p.status, 0, p.stdout + p.stderr);
  t.diagnostic((p.stdout + p.stderr).trim());
});

test('report distinguishes an O6 public retry from a passing strict offline Prepare', t => {
  const results = privateScratch('qual-o6-results');
  t.after(() => fs.rmSync(results, { recursive: true, force: true }));
  const attempt = (target, id, network, pass, deviation) => {
    const label = target + '-prepare';
    const relative = path.join('attempts', label, id);
    const leaf = path.join(results, relative);
    fs.mkdirSync(leaf, { recursive: true });
    write(path.join(leaf, 'build-before.json'), { fresh: true });
    const evidence = [path.join(relative, 'build-before.json')];
    if (deviation) {
      write(path.join(leaf, 'deviation.json'), deviation);
      evidence.push(path.join(relative, 'deviation.json'));
    }
    const result = { step: label, item: 'prepare', criterion: protocol.find(([name]) => name === 'prepare')[2],
      mode: 'synthetic', utc: '2026-11-28T09:00:00Z', network, pass, evidence,
      reason: pass ? null : 'unexpected CLI exit: prepare', exit_codes: { prepare: pass ? 0 : 3 } };
    write(path.join(leaf, 'result.json'), result);
    write(path.join(results, label + '.json'), result);
  };
  attempt('plain', '01', 'off', false);
  attempt('plain', '02', 'public', true, { limit: 'O6 public prepare', approval: 'fixture-owner-approval' });
  attempt('memory', '01', 'off', true);
  const p = spawnSync(node, [path.join(QUAL, 'report.mjs'), results], { encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
  assert.match(p.stdout, /strict offline-after-fetch public prepare path was not demonstrated/u);
  assert.match(p.stdout, /\| plain-prepare \|[^\n]+\| PASS \(O6 public retry\) \| public \|/u);
  assert.match(p.stdout, /\| memory-prepare \|[^\n]+\| PASS \| off \|/u);
  assert.match(p.stdout, /plain-prepare: FAIL; off; unexpected CLI exit: prepare/u);
  assert.match(p.stdout, /plain-prepare: PASS \(O6 public retry\); public; O6 public prepare; approval: fixture-owner-approval/u);
  assert.match(p.stdout, /\| post-reboot \|[^\n]+\| UNTESTED \|/u);
});

test('runbook q rejects unsafe approval locally before invoking SSH', t => {
  const scratch = privateScratch('qual-q');
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const readme = fs.readFileSync(path.join(QUAL, 'README.md'), 'utf8');
  const q = /^q\(\) \(\n[\s\S]+?^\)$/mu.exec(readme)?.[0];
  assert.ok(q);
  fs.writeFileSync(path.join(scratch, 'canaries.json'), '{}');
  const run = (...args) => spawnSync('/bin/sh',
    ['-c', 'ssh() { printf "%s\\n" "$@"; }\n' + q + '\nq "$@"', 'q-test', ...args],
    { env: { VM: 'fixture', SEALED: scratch }, encoding: 'utf8' });
  const accepted = run('public-window', '--attest', '--approval', 'DECISION-1.x_y');
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.match(accepted.stdout, /--approval DECISION-1\.x_y/u);
  for (const args of [[], [''], ['a'.repeat(65)], ['x; :'], ['x\ny'], ['$(false)']]) {
    const refused = run('public-window', '--attest', '--approval', ...args);
    assert.equal(refused.status, 2);
    assert.equal(refused.stdout, ''); // no SSH invocation
  }
});
