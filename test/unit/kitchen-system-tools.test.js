// The system form of pins.node and pins.bun ({min_version}) and the system Codex CLI policy: Kitchen ships none of
// them, takes the machine's own (PATH, or tools.<name>), and refuses a missing or older one by name with where to get it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { defaultBun } from '../../dist/kitchen/atomic.js';
import { pack } from '../../dist/kitchen/store.js';
import { readTemplateDeclaration } from '../../dist/kitchen/decl.js';
import { bunCheck, runtimeCheck, runtimeCheckName, versionAtLeast, versionCore } from '../../dist/kitchen/system-tools.js';
import { resolveAgentClis, systemCli } from '../../dist/kitchen/agent-cli.js';
import { checkPrerequisites, showFound } from '../../dist/kitchen/prerequisites.js';
import { privateScratch, world, splitTemplate, kitchen, sha256, git } from '../kitchen/world.mjs';
import { repo } from '../kitchen/fetch-world.mjs';

const scratch = privateScratch('system-tools');
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

function script(dir, name, body) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
  const file = path.join(dir, name);
  fs.writeFileSync(file, '#!/bin/sh\n' + body + '\n', { mode: 0o755 });
  return file;
}

test('versions compare numerically on x.y.z, ignoring a prerelease or build suffix', () => {
  assert.equal(versionCore('v24.14.0'), '24.14.0');
  assert.equal(versionCore('1.4.5-canary.1+abc\n'), '1.4.5');
  assert.equal(versionCore('bun'), undefined);
  for (const [got, min, ok] of [['24.14.0', '24.14.0', true], ['24.15.0', '24.14.0', true], ['25.0.0', '24.14.0', true],
    ['24.9.9', '24.14.0', false], ['22.23.5', '24.14.0', false], ['1.10.0', '1.4.4', true], ['1.4.3', '1.4.4', false]])
    assert.equal(versionAtLeast(got, min), ok, got + ' >= ' + min);
});

test('pins.node and pins.bun take a closed system form; the pinned forms stay as they were', () => {
  const w = world({ scratch: path.join(scratch, 'forms'), node: process.execPath, account: os.userInfo().username, plain: true });
  const { template } = splitTemplate(w);
  const parse = (node, bun) => {
    try { return readTemplateDeclaration(JSON.stringify({ ...template, pins: { ...template.pins, node, bun } })).pins; }
    catch (error) { return error.message; }
  };
  assert.deepEqual(parse({ min_version: '24.14.0' }, { min_version: '1.4.4' }),
    { ...readTemplateDeclaration(JSON.stringify(template)).pins, node: { min_version: '24.14.0' }, bun: { min_version: '1.4.4' } });
  assert.match(parse({ min_version: '24' }, { min_version: '1.4.4' }), /pins\.node\.min_version/u);
  assert.match(parse({ min_version: '24.14.0', sha256: 'a'.repeat(64) }, { min_version: '1.4.4' }), /pins\.node/u);
  assert.match(parse({ min_version: '24.14.0' }, { min_version: '1.4.4', input: 'bun' }), /pins\.bun/u);
  assert.match(parse({ version: '24.13.0', sha256: 'a'.repeat(64) }, template.pins.bun), /qualified Node/u);
  assert.equal(typeof parse(template.pins.node, template.pins.bun), 'object');
});

test('the runtime check: Kitchen runs on Bun at 1.4.4 or newer (and the template\'s Bun minimum); Node only for a template naming it', () => {
  const bun = { min_version: '1.4.4' };
  if (process.versions.bun) {
    assert.equal(runtimeCheckName(), 'host.runtime');
    const ok = runtimeCheck({ pins: { bun } });
    assert.equal(ok.ok, true, ok.detail);
    assert.match(ok.detail, /^Bun [0-9.]+ at .*, at least 1\.4\.4$/u);
    // pins.node, in either form, does not say what runs Kitchen any more.
    assert.equal(runtimeCheck({ pins: { bun, node: { version: '24.14.0', sha256: 'f'.repeat(64) } } }).ok, true);
    const old = runtimeCheck({ pins: { bun: { min_version: '99.0.0' } } });
    assert.equal(old.ok, false);
    assert.match(old.detail, /^Bun 99\.0\.0 or newer is required to run connectome-kitchen; this is Bun .* at .*\. Install Bun from https:\/\/bun\.com and run kitchen-bootstrap\.sh again/u);
    // The Git form runs Kitchen on Node: its engine and Cook adapter read package archives with a reader verified on Node only.
    const git = runtimeCheck({ pins: { bun, node: { min_version: '24.14.0' }, cook: {} } });
    assert.equal(git.ok, false);
    assert.match(git.detail, /^the Git form builds with Cook, whose package archives connectome-kitchen reads on Node 22\.23\.3 or 24\.14\.0 only; this is Bun .*Install Node 24\.14\.0 from https:\/\/nodejs\.org\/en\/download and run kitchen-bootstrap\.sh with KITCHEN_NODE=<its path>.*or use the offline release archive$/u);
  } else {
    assert.equal(runtimeCheckName(), 'host.node');
    const none = runtimeCheck({ pins: { bun } });
    assert.equal(none.ok, false);
    assert.match(none.detail, /^connectome-kitchen runs on Bun 1\.4\.4 or newer; this is Node .* Install Bun from https:\/\/bun\.com and run kitchen-bootstrap\.sh again/u);
    const ok = runtimeCheck({ pins: { bun, node: { min_version: process.versions.node } } });
    assert.equal(ok.ok, true, ok.detail);
    const old = runtimeCheck({ pins: { bun, node: { min_version: '99.0.0' } } });
    assert.match(old.detail, /^Node 99\.0\.0 or newer is required to run connectome-kitchen on Node; this is Node .*kitchen-bootstrap\.sh again so the kitchen launcher uses Bun/u);
    assert.equal(runtimeCheck({ pins: { bun, node: { version: '24.14.0', sha256: 'f'.repeat(64) } } }).ok, false);
  }
});

test('the Bun check: tools.bun at the minimum or newer; a missing, unversioned or older Bun is refused with bun.com', () => {
  const dir = fs.mkdtempSync(path.join(scratch, 'bun-'));
  const check = (bun, min = '1.4.4') => bunCheck({ pins: { bun: { min_version: min } }, tools: { bun } });
  const real = defaultBun();
  const version = versionCore(spawnSync(real, ['--version'], { encoding: 'utf8' }).stdout);
  const good = check(real, version);
  assert.equal(good.ok, true, good.detail);
  const remedy = /Install Bun from https:\/\/bun\.com \(it must be on PATH, or set tools\.bun/u;
  for (const [bun, words] of [[path.join(dir, 'absent'), /no executable Bun at/u], [script(dir, 'mute', 'exit 3'), /does not report a Bun version/u],
    [script(dir, 'old', 'echo 1.1.0'), /is Bun 1\.1\.0/u]]) {
    const result = check(bun);
    assert.equal(result.ok, false);
    assert.match(result.detail, /^Bun 1\.4\.4 or newer is required to run the Host; /u);
    assert.match(result.detail, words);
    assert.match(result.detail, remedy);
  }
  assert.equal(check(script(dir, 'new', 'echo 1.5.0-canary.2')).ok, true);
  assert.equal(bunCheck({ pins: { bun: { input: 'bun', sha256: 'a'.repeat(64), version: '1.4.4' } }, tools: { bun: real } }), null);
});

test('the default Bun is the first bun on an absolute PATH entry, then the fixed and installer locations', () => {
  if (process.geteuid() === 0) return assert.equal(defaultBun(), '/usr/local/bin/bun');
  const dir = fs.mkdtempSync(path.join(scratch, 'path-'));
  const first = script(path.join(dir, 'a'), 'bun', 'echo 1.4.4'), second = script(path.join(dir, 'b'), 'bun', 'echo 1.4.4');
  assert.equal(defaultBun({ PATH: 'a:' + path.dirname(first) + ':' + path.dirname(second) }), first);
  assert.equal(defaultBun({ PATH: path.join(dir, 'none') + ':' + path.dirname(second) }), second);
  const home = path.join(dir, 'home'), installed = script(path.join(home, '.bun', 'bin'), 'bun', 'echo 1.4.4');
  const fallback = defaultBun({ PATH: path.join(dir, 'none'), HOME: home });
  assert.ok(fallback === installed || fallback === '/usr/local/bin/bun' || fallback === path.join(path.dirname(process.execPath), 'bun'), fallback);
});

test('Codex: a system policy finds codex on PATH, refuses a missing or older one by name, and a non-Codex route needs none', async () => {
  const dir = fs.mkdtempSync(path.join(scratch, 'codex-')), bin = path.join(dir, 'bin');
  const keep = path.join(dir, 'keep'), uid = process.geteuid();
  const decl = (provider = 'openai-codex', secrets = [], tools = {}) => ({ name: 'demo', user: os.userInfo().username, home: dir,
    paths: { state: path.join(dir, 'state'), root: dir }, tools,
    agent: { provider, secrets, binding: 'codex' }, agent_clis: { codex: { source: 'system', min_version: '0.177.4' } } });
  const remedy = /Install it from https:\/\/www\.npmjs\.com\/package\/@openai\/codex \(bun add -g @openai\/codex, or npm install -g @openai\/codex\) so that `codex` is on PATH, or set tools\.codex/u;
  // This process's PATH has no codex (Kitchen reads the PATH it was started with: src/kitchen/account-path.ts).
  if (!(process.env.PATH ?? '').split(':').some(d => fs.existsSync(path.join(d, 'codex'))) && !fs.existsSync('/usr/local/bin/codex') && !fs.existsSync('/usr/bin/codex'))
    await assert.rejects(resolveAgentClis(decl(), uid, keep, {}), error => {
      assert.equal(error.code, 'E_HOST_PREREQ');
      assert.match(error.message, /the Codex CLI 0\.177\.4 or newer is required for the local Codex subscription route \(codex\): none was found on PATH/u);
      assert.match(error.message, remedy);
      return true;
    });
  // Claude, and the Codex Gate, use no local Codex CLI: nothing is required of the machine.
  assert.deepEqual(await resolveAgentClis({ ...decl('anthropic', ['ANTHROPIC_AUTH_TOKEN']), agent_clis: undefined }, uid, keep, {}), {});
  assert.deepEqual(await resolveAgentClis({ ...decl('openai-codex', ['CODEX_GATE_TOKEN', 'CODEX_BASE_URL']), agent_clis: undefined }, uid, keep, {}), {});
  const old = script(path.join(dir, 'old'), 'codex', 'echo "codex-cli 0.120.0"');
  await assert.rejects(resolveAgentClis(decl('openai-codex', [], { codex: old }), uid, keep, {}),
    error => /0\.177\.4 or newer is required .*: .*\/codex is 0\.120\.0 \(tools\.codex: /u.test(error.message) && remedy.test(error.message));
  const codex = script(bin, 'codex', 'echo "codex-cli 0.180.1"');
  const facts = await resolveAgentClis(decl('openai-codex', [], { codex }), uid, keep, {});
  assert.deepEqual({ ...facts.codex, sha256: undefined }, { path: codex, version: '0.180.1', sha256: undefined, source: 'system', reproducible: false });
  // With no tools.codex, the PATH the process was started with is searched, before the fixed system directories.
  const probe = path.join(dir, 'probe.mjs');
  fs.writeFileSync(probe, 'import { systemCli } from ' + JSON.stringify(path.resolve('dist/kitchen/agent-cli.js')) + ';\n' +
    'console.log(systemCli("codex", JSON.parse(process.argv[2]), process.geteuid(), "0.177.4")?.path ?? "none");\n');
  const found = spawnSync(process.execPath, [probe, JSON.stringify(decl())], { env: { PATH: 'relative:' + bin + ':/usr/bin:/bin', HOME: dir }, encoding: 'utf8' });
  assert.equal(found.stdout.trim(), codex, found.stderr);
});

test('Codex: the npm wrapper is followed to its native executable, nested (npm) or hoisted beside it (Bun\'s global install)', () => {
  const dir = fs.mkdtempSync(path.join(scratch, 'codex-layout-'));
  const member = 'vendor/x86_64-unknown-linux-musl/bin/codex';
  const decl = codex => ({ name: 'demo', user: os.userInfo().username, home: dir, paths: { state: path.join(dir, 'state'), root: dir },
    tools: { codex }, agent: { provider: 'openai-codex', secrets: [], binding: 'codex' } });
  const layout = (label, nested) => {
    const modules = path.join(dir, label, 'node_modules');
    const wrapper = path.join(modules, '@openai/codex/bin/codex.js');
    const native = nested ? path.join(modules, '@openai/codex/node_modules/@openai/codex-linux-x64', member) : path.join(modules, '@openai/codex-linux-x64', member);
    fs.mkdirSync(path.dirname(wrapper), { recursive: true });
    fs.writeFileSync(wrapper, '#!/usr/bin/env node\nthrow new Error("the wrapper needs Node and is never run");\n', { mode: 0o755 });
    script(path.dirname(native), 'codex', 'echo "codex-cli 0.177.4"');
    const link = path.join(dir, label, 'bin', 'codex');
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(path.relative(path.dirname(link), wrapper), link);
    return { link, native };
  };
  for (const [label, nested] of [['npm', true], ['bun', false]]) {
    const { link, native } = layout(label, nested);
    const fact = systemCli('codex', decl(link), process.geteuid(), '0.177.4');
    assert.equal(fact?.path, native, label);
    assert.equal(fact.version, '0.177.4');
  }
});

// The packaged CLI against a prebuilt release whose template ships no Bun: the build copies the machine's Bun.
// Kitchen runs on Bun and a prebuilt release names no Node; a suite that runs Kitchen on Node still needs pins.node.
const NODE_PIN = process.versions.bun ? undefined : { min_version: '24.14.0' };
async function systemRelease(label, { node = NODE_PIN, bun = { min_version: '1.4.4' }, prompts = {} } = {}) {
  const base = fs.mkdtempSync(path.join(scratch, label + '-'));
  const w = world({ scratch: path.join(base, 'w'), node: process.execPath, account: os.userInfo().username, plain: true });
  const { template } = splitTemplate(w);
  const app = path.join(base, 'app'), source = path.join(base, 'repo');
  const bundle = path.join(base, 'agent.bundle'), archive = path.join(base, 'host.gz');
  fs.mkdirSync(path.join(app, 'src'), { recursive: true });
  fs.writeFileSync(path.join(app, 'src/index.ts'), 'console.log("fixture");');
  const host = { commit: template.pins.host.commit, ...await pack(app, archive) };
  template.pins = { ...(node && { node }), bun, host };
  template.install = { prompts: { home: { label: 'Home', required: true }, ...prompts } };
  delete template.build;
  const manifest = JSON.stringify(template);
  const commit = repo(source, { 'template.yaml': manifest, 'recipe.json': fs.readFileSync(w.objects['recipe.json']), 'host.gz': fs.readFileSync(archive) });
  git(['bundle', 'create', bundle, 'main'], source);
  fs.rmSync(source, { recursive: true });
  const install = (answers, extraEnv = {}) => {
    const file = path.join(base, 'answers.json'), directory = path.join(w.home, 'fresh-demo');
    fs.writeFileSync(file, JSON.stringify({ home: w.home, ...answers }));
    return { directory, result: kitchen(w, process.execPath, ['install', '--tui', '--from', 'bundle:main', '--commit', commit,
      '--bundle', bundle, '--dir', directory, '--answers', file, '--yes'], {
      shell: 'exec /usr/bin/python3 -I "' + path.resolve('test/kitchen/offline.py') + '" "$@"', extraEnv }) };
  };
  return { w, base, manifest, commit, install };
}

test('offline install with a system Node and Bun: no Bun in the release, the build runs a copy of the machine Bun', async () => {
  const r = await systemRelease('system-ok');
  const { directory, result } = r.install({});
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const decl = JSON.parse(fs.readFileSync(path.join(directory, 'agent.yaml')));
  assert.deepEqual(decl.extends, { source: 'bundle:main', commit: r.commit, sha256: sha256(r.manifest) });
  // The Bun found at install is written into the declaration: a later PATH does not move the agent to another Bun.
  assert.equal(decl.tools.bun, fs.realpathSync(decl.tools.bun));
  assert.equal(sha256(fs.readFileSync(decl.tools.bun)), sha256(fs.readFileSync(path.join(decl.paths.root, 'builds',
    fs.readdirSync(path.join(decl.paths.root, 'builds'))[0], 'bun'))));
  const host = result.receipt.core.steps.prepare.core.host ?? result.receipt.core.steps.plan?.core.host;
  const names = (host ?? []).map(check => check.name);
  if (host) for (const name of [runtimeCheckName(), 'host.bun']) assert.ok(names.includes(name), names.join());
  const builds = path.join(decl.paths.root, 'builds'), [build] = fs.readdirSync(builds);
  const copy = path.join(builds, build, 'bun'), lock = JSON.parse(fs.readFileSync(path.join(builds, build, 'connectome.lock')));
  assert.equal(fs.statSync(copy).mode & 0o7777, 0o500);
  assert.equal(lock.runtimeBun.sha256, sha256(fs.readFileSync(copy)));
  assert.match(lock.runtimeBun.version, /^[0-9]+\.[0-9]+\.[0-9]+$/u);
  assert.match(fs.readFileSync(path.join(builds, build, 'run.sh'), 'utf8'), new RegExp("exec '" + copy + "' --no-install"));
  const verify = kitchen(r.w, process.execPath, ['verify', '--decl', path.join(directory, 'agent.yaml'), '--local'],
    { shell: 'exec /usr/bin/python3 -I "' + path.resolve('test/kitchen/offline.py') + '" "$@"' });
  assert.ok(![...(verify.receipt?.core.checks ?? [])].some(check => !check.ok && /bun|node/u.test(check.name)), verify.stdout);
});

test('offline install refuses a too-old system Bun or Node before writing a build, naming the tool and where to get it', async () => {
  const bun = await systemRelease('system-old-bun', { bun: { min_version: '99.0.0' } });
  const refusedBun = bun.install({}).result;
  assert.notEqual(refusedBun.status, 0, refusedBun.stdout);
  const text = JSON.stringify(refusedBun.receipt);
  assert.match(text, /E_HOST_PREREQ/u);
  // On Bun, Kitchen itself needs the template's Bun minimum too, and says so first.
  assert.match(text, process.versions.bun ? /Bun 99\.0\.0 or newer is required to run connectome-kitchen; this is Bun [0-9.]+ at [^"]*\. Install Bun from https:\/\/bun\.com/u
    : /Bun 99\.0\.0 or newer is required to run the Host; [^"]* is Bun [0-9.]+\. Install Bun from https:\/\/bun\.com/u);
  const node = await systemRelease('system-old-node', { node: { min_version: '99.0.0' } });
  const refusedNode = node.install({}).result;
  if (process.versions.bun) {
    // A prebuilt release needs no Node, whatever pins.node says: Kitchen runs on Bun and no Cook adapter runs.
    assert.doesNotMatch(JSON.stringify(refusedNode.receipt), /Node 99\.0\.0/u, refusedNode.stdout);
    assert.equal(refusedNode.status, 0, refusedNode.stdout + refusedNode.stderr);
  } else {
    assert.notEqual(refusedNode.status, 0, refusedNode.stdout);
    assert.match(JSON.stringify(refusedNode.receipt), /Node 99\.0\.0 or newer is required to run connectome-kitchen on Node; this is Node [0-9.]+ at [^"]*\. Run kitchen-bootstrap\.sh again/u);
  }
  for (const r of process.versions.bun ? [bun] : [bun, node]) {
    const root = path.join(r.w.home, 'fresh-demo');
    assert.ok(!fs.existsSync(path.join(root, 'builds')) || fs.readdirSync(path.join(root, 'builds')).length === 0);
  }
});

test('offline install refuses a too-old Bun first on PATH before it writes the declaration', async () => {
  const r = await systemRelease('system-path-bun');
  const old = script(path.join(r.base, 'old-bin'), 'bun', 'echo 1.1.0');
  const { directory, result } = r.install({}, { PATH: path.dirname(old) + ':/usr/bin:/bin' });
  assert.notEqual(result.status, 0, result.stdout);
  assert.match(JSON.stringify(result.receipt), new RegExp('E_HOST_PREREQ.*Bun 1\\.4\\.4 or newer is required to run the Host; ' + old + ' is Bun 1\\.1\\.0'));
  assert.equal(fs.existsSync(path.join(directory, 'agent.yaml')), false);
});

test('Codex: one that is too old is shown with its version, its place and what is needed', () => {
  const dir = fs.mkdtempSync(path.join(scratch, 'codex-old-')), old = script(dir, 'codex', 'echo "codex-cli 0.120.0"'), notes = [];
  const need = min => ({ scope: 'agent', codex: { min, required: true }, tools: { codex: old } });
  const found = checkPrerequisites(need('0.177.4'));
  assert.deepEqual([found[0].state, found[0].version, found[0].path, found[0].installable], ['old', '0.120.0', old, true]);
  showFound({ note: line => notes.push(line) }, [...found, ...checkPrerequisites(need('0.120.0')),
    // Kitchen's own Bun is the old one here, not the one of this row.
    { tool: 'bun', title: 'Bun', minimum: '1.4.4', required: true, state: 'old', installable: true, version: '1.5.0', path: '/usr/local/bin/bun', detail: 'connectome-kitchen runs on Bun 1.3.0' }]);
  assert.deepEqual(notes, ['✖ Codex CLI: the one here is 0.120.0 (' + old + '), and the agent needs 0.177.4 or newer', '✔ Codex CLI 0.120.0 at ' + old, '✖ Bun: connectome-kitchen runs on Bun 1.3.0']);
});
