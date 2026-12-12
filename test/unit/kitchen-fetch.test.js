import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { download, INPUT_LIMIT } from '../../dist/kitchen/download.js';
import { parseDeclaration } from '../../dist/kitchen/yaml.js';
import { git, kitchen, privateScratch, sha256, world } from '../kitchen/world.mjs';
import { commit, fromDir, load, mkdir, object, pin, pins, repo, templateRepository, write } from '../kitchen/fetch-world.mjs';

const scratch = privateScratch('fetch'), node = process.execPath, child = path.resolve('test/kitchen/fetch-driver.mjs');
const driver = path.resolve('test/kitchen/driver.mjs');
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
const exists = fs.existsSync;
const jsonl = file => exists(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
const url = input => 'https://fixture.invalid/' + input;
const goodRecipe = '{"agent":{"provider":null,"model":null}}';
const badRecipe = JSON.stringify({ agent: { provider: null, model: null }, unrelated: 'sk-' + 'synthetic'.repeat(3) });
const oid = 'a'.repeat(40);
const base = input => path.basename(input);
const index = w => path.join(w.inputs, 'SHA256SUMS');
function fixture(label) {
  const home = path.join(scratch, label), inputs = path.join(home, 'cache', 'inputs'), root = path.join(home, 'deploy', 'tiny');
  mkdir(path.dirname(inputs));
  const w = { home, inputs, root, decl: path.join(home, 'agent.yaml'), keep: path.join(root, 'kitchen') };
  const files = { bun: 'bun-data', 'cook.bundle': 'cook-data', 'host.bundle': 'host-data', 'recipe.json': goodRecipe };
  const makePin = input => ({ ...pin(input, files[input]), url: url(input) });
  w.d = { schema: 'connectome.kitchen-agent/v1', name: 'tiny', user: os.userInfo().username, home,
    paths: { base: path.dirname(root), root, unit_dir: home + '/units', secrets_file: home + '/secrets/s.json' },
    inputs: { dir: inputs }, build: { network: 'public' },
    pins: { node: { version: '24.14.0', sha256: 'b'.repeat(64) }, bun: { ...makePin('bun'), version: '1.4.4' },
      cook: { ...makePin('cook.bundle'), commit: oid }, host: { ...makePin('host.bundle'), commit: oid },
      packages: { 'agent-framework': { name: '@animalabs/agent-framework', version: '0.34.0', commit: oid, ...makePin('host.bundle') } } },
    agent: { provider: 'mock', model: 'test-model', recipe: makePin('recipe.json') } };
  w.responses = Object.fromEntries(Object.entries(files).map(([input, text]) => [url(input), { text }]));
  w.files = files;
  write(w.decl, w.d);
  return w;
}
function run(w, options = {}, env = {}, args = ['fetch']) {
  const done = spawnSync(node, [child, ...args, '--decl', w.decl], { encoding: 'utf8', cwd: w.home,
    env: { HOME: w.home, PATH: '/usr/bin:/bin', ...env, FETCH_TEST: JSON.stringify({ responses: w.responses, ...options }) }, timeout: 45_000 });
  assert.ifError(done.error);
  return done;
}
function start(w, options) {
  const process = spawn(node, [child, 'fetch', '--decl', w.decl], { cwd: w.home,
    env: { PATH: '/usr/bin:/bin', HOME: w.home, FETCH_TEST: JSON.stringify({ responses: w.responses, ...options }) },
    stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  process.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  process.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const done = new Promise((resolve, reject) => {
    process.on('error', reject);
    process.on('close', status => resolve({ status, stdout, stderr }));
  });
  return { done, close: () => process.kill() };
}
function read(result, code) {
  assert.equal(result.stdout.trim().split('\n').length, 1, result.stdout);
  const { core, meta } = JSON.parse(result.stdout);
  assert.equal(meta.exit, result.status);
  assert.equal(result.status, code ? ['E_CONTRACT', 'E_DECL'].includes(code) ? 2 : 1 : 0, result.stdout + result.stderr);
  assert.equal(core.error_code, code, result.stdout);
  return core;
}
function snapshot(file) {
  const info = fs.lstatSync(file);
  return [info.dev, info.ino, info.mode, info.isDirectory() ? fs.readdirSync(file).sort()
    .map(name => [name, snapshot(path.join(file, name))]) : info.isSymbolicLink() ? fs.readlinkSync(file) : fs.readFileSync(file, 'hex')];
}
const keep = w => w.keep ?? path.join(w.root, 'kitchen');
const obs = w => {
  const dir = path.join(keep(w), 'observed');
  return path.join(dir, fs.readdirSync(dir)[0]);
};
function sentinel(w) {
  const dir = path.join(path.dirname(w.inputs), '.' + base(w.inputs) + '.kitchen-new-sentinel');
  mkdir(dir);
  fs.writeFileSync(path.join(dir, 'witness'), 'leave this alone!', { mode: 0o640 });
  return dir;
}
function add(w, name, bytes, urlSource = true) {
  const p = { ...pin(name + '.tgz', bytes), ...(urlSource ? { url: url(name + '.tgz') } : {}) };
  w.d.pins.packages[name] = { name, version: '1.2.3', ...p };
  w.responses[p.url] = { text: bytes };
  write(w.decl, w.d);
  return p;
}
function localTiny(w, edit = () => {}) {
  const { pins, build, agent: { model, ...agent }, ...instance } = w.d;
  const template = { schema: w.d.schema, pins, build, agent: { ...agent, model } };
  for (const p of [pins.bun, pins.cook, pins.host, ...Object.values(pins.packages), agent.recipe]) delete p.url;
  const directory = path.join(w.home, 'repository');
  edit(template, w.files);
  const bytes = JSON.stringify(template);
  const ref = { source: directory, commit: repo(directory, { ...w.files, 'template.yaml': bytes }), sha256: sha256(bytes) };
  write(w.decl, { ...instance, agent: { model }, extends: ref });
  return { ref, directory, instance: load(w.decl), template, bytes };
}
function checksums(w) {
  const check = spawnSync('/usr/bin/sha256sum', ['-c', 'SHA256SUMS'], { cwd: w.inputs, encoding: 'utf8' });
  assert.equal(check.status, 0, check.stdout + check.stderr);
  return check.stdout;
}

test('2g README pins from an absent store: template blobs, sha256sum and offline README agent plan (C5d/C44a/C76/C95)', () => {
  const w = world({ scratch: path.join(scratch, 'readme'), node, account: os.userInfo().username, plain: true, name: 'my-agent', liveDigest: sha256('fixture-only') });
  const d = parseDeclaration(fs.readFileSync(w.decl, 'utf8'));
  const [templateExample, instanceExample] = [...fs.readFileSync(new URL('../../README.md', import.meta.url), 'utf8')
    .matchAll(/^\x60\x60\x60yaml\n([\s\S]*?)^\x60\x60\x60$/gmu)].map(m => m[1]);
  let template = templateExample;
  for (const [key, p] of Object.entries({ node: d.pins.node, bun: d.pins.bun, cook: d.pins.cook, host: d.pins.host,
    'agent-framework': d.pins.packages['agent-framework'], recipe: d.agent.recipe })) {
    template = template.replace(new RegExp('^ +' + key + ': .*$', 'mu'), line => line.replace('<64-hex sha256>', p.sha256)
      .replace('<40-hex commit>', p.commit).replace('<x.y.z>', p.version));
  }
  template = template.replace('<you>', 'example').replace('<provider>', 'anthropic').replace('<default-model>', 'default-model');
  assert.doesNotMatch(template, /<[^>]+>/u);
  const directory = path.join(w.work, 'readme-template');
  const declared = parseDeclaration(template);
  const ref = repo(directory, { ...Object.fromEntries(pins(declared).map(p => [p.input, fs.readFileSync(object(w.inputs, p))])), 'template.yaml': template });
  const instance = instanceExample.replace('github.com/<you>/my-agent-template', directory).replace('<40-hex template commit>', ref)
    .replace('<64-hex template digest>', sha256(template)).replace('<account>', d.user).replaceAll('<home>', w.home)
    .replace('<your-chosen-model>', 'my-choice') + 'tools:\n  systemctl: ' + d.tools.systemctl + '\n  loginctl: ' + d.tools.loginctl + '\n';
  assert.doesNotMatch(instance, /<[^>]+>/u);
  const example = parseDeclaration(instance);
  fs.writeFileSync(w.decl, instance);
  fs.rmSync(w.inputs, { recursive: true });
  assert.equal(exists(example.inputs.dir), false);
  mkdir(path.dirname(example.paths.secrets_file));
  fs.writeFileSync(example.paths.secrets_file, '{}\n', { mode: 0o600 });
  const fetched = read(run(w));
  assert.match(fetched.template.commit_observed, /^fetch receipt 1$/u);
  assert.equal(fs.readFileSync(object(example.inputs.dir, { sha256: sha256(template), input: 'template.yaml' }), 'utf8'), template);
  assert.equal(checksums({ inputs: example.inputs.dir }).trim().split('\n').length, pins(declared).length + 1);
  fs.renameSync(directory, directory + '.unreachable');
  const result = kitchen(w, node, ['plan', '--decl', w.decl], { driver });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.receipt.core.template.commit_observed, fetched.template.commit_observed);
  assert.equal(result.receipt.core.template.bytes_verified, true);
});

test('2g absent/existing refusals (bad last digest, uncached credential recipe, no transport) preserve inventory and sibling', () => {
  for (const [label, code] of [['bad-last', 'E_INPUT_DIGEST'], ['credential', 'E_RECIPE'], ['no-transport', 'E_FETCH']]) {
    for (const existing of [false, true]) {
      const w = fixture(label + existing);
      if (existing) { mkdir(w.inputs); read(run(w)); }
      const s = sentinel(w), before = snapshot(s);
      const innocent = path.join(w.home, 'innocent-agent');
      fs.writeFileSync(innocent, 'untouched');
      const untouched = snapshot(innocent);
      const original = existing && snapshot(w.inputs);
      const p = add(w, 'novel', 'new content');
      if (label === 'bad-last') {
        w.d.agent.recipe = { ...pin('recipe.json', 'other'), url: url('recipe.json') };
        w.responses[url('recipe.json')] = { text: goodRecipe };
      }
      if (label === 'credential') {
        w.d.agent.recipe = { ...pin('recipe.json', badRecipe), url: url('recipe.json') };
        w.responses[url('recipe.json')] = { text: badRecipe };
      }
      if (label === 'no-transport') delete w.responses[p.url];
      write(w.decl, w.d);
      const result = run(w), core = read(result, code);
      assert.equal(core.changed, false);
      assert.ok(!result.stdout.includes(badRecipe));
      if (existing) assert.deepEqual(snapshot(w.inputs), original);
      else {
        assert.equal(exists(w.inputs), false);
        assert.equal(exists(w.root), false);
        assert.deepEqual(core.scratch_not_owned, [s]);
      }
      assert.deepEqual(snapshot(innocent), untouched);
      assert.deepEqual(snapshot(s), before);
      assert.deepEqual(fs.readdirSync(path.dirname(w.inputs)).sort(), existing ? [base(s), base(w.inputs)].sort() : [base(s)]);
    }
  }
});

test('2g exactly the third download has a bad digest; no published object and .tmp ends empty', () => {
  const w = fixture('third-download');
  read(run(w));
  const before = snapshot(w.inputs);
  for (const key of ['first', 'second', 'third']) add(w, key, key);
  w.responses[url('third.tgz')] = { text: 'wrong' };
  const log = path.join(w.home, 'downloads');
  assert.equal(read(run(w, { transportLog: log }), 'E_INPUT_DIGEST').changed, false);
  assert.deepEqual(jsonl(log), ['first', 'second', 'third'].map(key => url(key + '.tgz')));
  assert.deepEqual(snapshot(w.inputs), before);
  assert.deepEqual(fs.readdirSync(path.join(w.inputs, '.tmp')), []);
});

test('2g staged copy verifies SHA-256 before publication; two missing sources are reported together', () => {
  const w = fixture('staged');
  for (const p of pins(w.d)) delete p.url;
  const files = { ...w.files };
  delete files['cook.bundle'];
  delete files['host.bundle'];
  fromDir(path.join(w.inputs, 'staged'), files);
  write(w.decl, w.d);
  const before = snapshot(w.inputs);
  const missing = read(run(w), 'E_INPUT_MISSING');
  assert.deepEqual(missing.missing, ['cook.bundle', 'host.bundle']);
  assert.deepEqual(snapshot(w.inputs), before);
  const staged = path.join(w.inputs, 'staged');
  fromDir(staged, { ...w.files, 'recipe.json': 'wrong' });
  assert.equal(read(run(w), 'E_INPUT_DIGEST').changed, false);
  assert.equal(exists(index(w)), false);
  assert.deepEqual(fs.readdirSync(path.join(w.inputs, 'objects')), []);
  fromDir(staged, w.files);
  const original = snapshot(staged);
  read(run(w));
  checksums(w);
  assert.deepEqual(snapshot(staged), original);
  assert.notEqual(fs.statSync(object(w.inputs, w.d.pins.bun)).ino, fs.statSync(path.join(staged, 'bun')).ino);
  assert.equal(fs.statSync(object(w.inputs, w.d.pins.bun)).mode & 0o777, 0o500);
});

test('2g cached recipe role is revalidated, before other objects, index or observation can change', () => {
  const w = fixture('role-cache');
  const template = localTiny(w, (decl, files) => {
    files['opaque/recipe.json'] = badRecipe;
    decl.pins.host = { ...pin('opaque/recipe.json', badRecipe), commit: oid };
  });
  read(run(w));
  const cached = object(w.inputs, pin('recipe.json', badRecipe));
  assert.equal(fs.readFileSync(cached, 'utf8'), badRecipe);
  const before = [snapshot(w.inputs), snapshot(obs(w))];
  const odd = add(w, 'other', 'would be downloaded');
  // D2 uses the same basename and digest, but gives the cached object the agent.recipe role.
  w.d.pins.host = { ...pin('opaque/recipe.json', badRecipe), commit: oid };
  w.d.agent.recipe = pin('recipe.json', badRecipe);
  write(w.decl, w.d);
  assert.equal(read(run(w), 'E_RECIPE').changed, false);
  assert.equal(exists(object(w.inputs, odd)), false);
  assert.deepEqual([snapshot(w.inputs), snapshot(obs(w))], before);
  assert.equal(load(obs(w)).source, template.ref.source);
});

test('2g carry-in: opaque cache hit hashes the descriptor in bounded chunks without a whole-file read', () => {
  const w = fixture('streaming');
  read(run(w));
  const bytes = Buffer.alloc(1 << 20);
  const hash = createHash('sha256');
  for (let j = 0; j < 24; j++) hash.update(bytes);
  const archive = { input: 'large.tgz', sha256: hash.digest('hex') };
  const file = object(w.inputs, archive);
  mkdir(path.dirname(file));
  const fd = fs.openSync(file, 'wx', 0o400);
  fs.ftruncateSync(fd, 24 << 20);
  fs.closeSync(fd);
  w.d.pins.packages.large = { name: 'large', version: '1.2.3', ...archive };
  write(w.decl, w.d);
  const log = path.join(w.home, 'read-sizes');
  read(run(w, { streaming: file, streamLog: log }));
  const reads = jsonl(log);
  assert.ok(reads.length >= 24 * 16 * 2, 'F5 and F9 both stream');
  assert.ok(reads.every(r => r.buffer === 65536 && r.length === 65536));
});

test('2g replay, observation source binding and same-name upgrade with fetch-back unchanged', () => {
  const w = fixture('observe');
  const t = localTiny(w);
  const first = read(run(w)), record = obs(w);
  const before = [snapshot(index(w)), snapshot(record)];
  assert.equal(first.template.commit_observed, 'fetch receipt 1');
  assert.equal(fs.statSync(record).mode & 0o777, 0o400);
  const replay = read(run(w));
  assert.equal(replay.changed, false);
  assert.equal(replay.template.reobserved, true);
  assert.equal(replay.template.commit_observed, first.template.commit_observed);
  assert.deepEqual([snapshot(index(w)), snapshot(record)], before);
  const other = path.join(w.home, 'other-repository');
  git(['clone', '-q', '--no-hardlinks', t.directory, other]);
  write(w.decl, { ...t.instance, extends: { ...t.ref, source: other } });
  const planned = run(w, {}, {}, ['plan']);
  assert.equal(JSON.parse(planned.stdout).core.template.commit_observed, 'not observed'); // unrelated host/engine checks are not under test here
  write(w.decl, t.instance);

  const recipe = goodRecipe.replace('}}', '},"description":"second"}');
  const changed = { ...t.template, agent: { ...t.template.agent, recipe: pin('recipe.json', recipe) } };
  const bytes = JSON.stringify(changed);
  fromDir(t.directory, { 'recipe.json': recipe, 'template.yaml': bytes });
  write(w.decl, { ...t.instance, extends: { ...t.ref, commit: commit(t.directory), sha256: sha256(bytes) } });
  assert.equal(read(run(w)).changed, true);
  assert.equal(fs.readFileSync(object(w.inputs, changed.agent.recipe), 'utf8'), recipe);
  assert.equal(fs.readFileSync(object(w.inputs, t.template.agent.recipe), 'utf8'), goodRecipe);
  checksums(w);
  write(w.decl, t.instance);
  assert.equal(read(run(w)).changed, false);
});

test('2g cached correct bytes do not excuse a missing Git commit or a different manifest blob', () => {
  const w = fixture('cached-correct');
  const t = localTiny(w);
  read(run(w));
  const before = snapshot(w.inputs), observed = snapshot(obs(w));
  const unrelated = path.join(w.home, 'unrelated');
  const different = repo(unrelated, { 'template.yaml': 'wrong' });
  for (const ref of [{ ...t.ref, source: unrelated }, { ...t.ref, source: unrelated, commit: different }]) {
    write(w.decl, { ...t.instance, extends: ref });
    const refusal = read(run(w), 'E_TEMPLATE');
    assert.equal(refusal.template.commit_observed, 'not observed');
    assert.equal(refusal.template.bytes_verified, false);
    assert.equal(refusal.changed, false);
    assert.deepEqual(snapshot(w.inputs), before);
    assert.deepEqual(snapshot(obs(w)), observed);
  }
});

async function until(file) {
  const timeout = AbortSignal.timeout(20_000);
  while (!exists(file)) {
    timeout.throwIfAborted();
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
test('2g carry-in F3: NODE_USE_ENV_PROXY refuses fetch at entry but not plan', () => {
  const w = fixture('node-proxy-at-entry');
  const env = { NODE_USE_ENV_PROXY: '1', HTTPS_PROXY: 'http://localhost:1' };
  const cli = path.resolve('dist/kitchen-0.1.0.mjs');
  const fetch = kitchen(w, node, ['fetch', '--decl', w.decl], { cli, extraEnv: env });
  assert.match(read(fetch, 'E_CONTRACT').msg, /NODE_USE_ENV_PROXY/u);
  assert.equal(exists(w.inputs), false);
  assert.equal(exists(w.root), false);
  const plan = kitchen(w, node, ['plan', '--decl', w.decl], { cli, extraEnv: env });
  const plainPlan = kitchen(w, node, ['plan', '--decl', w.decl], { cli });
  assert.notEqual(plan.receipt.core.error_code, 'E_CONTRACT');
  assert.deepEqual(plan.receipt, plainPlan.receipt);
});

test('2g carry-in F1: Git fetch stderr and blob stdout reset the idle timer; stalled children refuse cleanly', () => {
  for (const stalled of ['none', 'fetch', 'blob']) {
    const w = fixture('git-timeout-' + stalled);
    const t = localTiny(w);
    const wrapper = path.join(w.home, 'git-progress');
    // Metadata and byte contents are real Git. Pace both output channels across a
    // scaled old wall cap, or hold one open with no progress to require a refusal.
    fs.writeFileSync(wrapper, `#!${process.execPath}
const fs=require('node:fs'),cp=require('node:child_process');
const args=process.argv.slice(2),stalled=${JSON.stringify(stalled)};
const wait=ms=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);
if(args.includes('fetch')) {
  if(stalled==='fetch')wait(12000);
  if(stalled==='none')for(let i=0;i<12;i++){fs.writeSync(2,'progress\\n');wait(100);}
} else if(args.at(-3)==='cat-file'&&args.at(-2)==='blob') {
  const data=cp.execFileSync('/usr/bin/git',args);
  if(stalled==='blob'){fs.writeSync(1,data.subarray(0,1));wait(12000);}
  else if(stalled==='none'&&data.subarray(0,9).toString()==='{"schema"') {
    const n=Math.ceil(data.length/12);
    for(let i=0;i<data.length;i+=n){fs.writeSync(1,data.subarray(i,i+n));wait(100);}
    process.exit(0);
  }
}
process.execve('/usr/bin/git',['/usr/bin/git',...args],process.env);
`, { mode: 0o700 });
    write(w.decl, { ...t.instance, tools: { git: wrapper } });
    const start = performance.now();
    const core = read(run(w, { gitIdleMs: 800 }), stalled === 'none' ? undefined : 'E_TEMPLATE');
    const elapsed = performance.now() - start;
    if (stalled === 'none') {
      // ~1.2s of stderr and ~1.2s of stdout, both longer than the scaled old 800ms wall cap.
      assert.ok(elapsed >= 2200, 'both streams were paced');
      assert.match(core.template.commit_observed, /^fetch receipt 1$/u);
      checksums(w);
    } else {
      assert.ok(elapsed < 10_000, 'idle timeout did not wait for simulated 12s stall');
      assert.match(core.msg, stalled === 'fetch' ? /could not fetch the pinned/u : /could not read the Git blob/u);
      assert.equal(core.changed, false);
      assert.equal(exists(w.inputs), false);
      assert.equal(exists(w.root), false);
    }
  }
});

test('2g concurrent absent-store creators: one publication and one clean retry', async () => {
  const w = fixture('concurrent-absent');
  const left = path.join(w.home, 'left'), right = path.join(w.home, 'right'), resume = path.join(w.home, 'resume');
  const a = start(w, { step: 'before-store', action: 'pause', event: left, resume });
  const b = start(w, { step: 'before-store', action: 'pause', event: right, resume });
  try {
    await Promise.all([until(left), until(right)]);
    assert.equal(exists(w.inputs), false);
    fs.writeFileSync(resume, '');
    const results = (await Promise.all([a.done, b.done])).map(result => read(result));
    assert.equal(results.filter(core => core.changed).length, 1);
    assert.deepEqual(fs.readdirSync(path.dirname(w.inputs)), [base(w.inputs)]);
    checksums(w);
  } finally { a.close(); b.close(); }
});

test('2g paused absent-store writer: success and refusal never enter or remove the live scratch', async () => {
  for (const refuse of [false, true]) {
    const w = fixture('paused' + refuse);
    const ready = path.join(w.home, 'ready'), resume = path.join(w.home, 'resume');
    const a = start(w, { step: 'before-store', action: 'pause', event: ready, resume });
    try {
      await until(ready);
      const { working } = load(ready), before = snapshot(working);
      assert.equal(exists(w.inputs), false);
      const s = sentinel(w), sentinelBefore = snapshot(s);
      const b = { ...w, responses: { ...w.responses } };
      if (refuse) b.responses[url('recipe.json')] = { text: 'wrong' };
      const done = read(run(b), refuse ? 'E_INPUT_DIGEST' : undefined);
      assert.deepEqual(done.scratch_not_owned, [working, s].sort());
      assert.equal(exists(w.inputs), !refuse);
      assert.deepEqual(snapshot(working), before);
      assert.deepEqual(snapshot(s), sentinelBefore);
      fs.writeFileSync(resume, '');
      assert.equal(read(await a.done).changed, refuse);
      assert.equal(exists(working), false);
      checksums(w);
    } finally { a.close(); }
  }
});

test('2g existing-store flock serializes declarations sharing input and preserves both sets of index lines', async () => {
  const w = fixture('serialized');
  read(run(w));
  const saved = structuredClone(w.d), ready = path.join(w.home, 'ready'), resume = path.join(w.home, 'resume');
  const left = add(w, 'left', 'first writer');
  const a = start(w, { step: 'F6', action: 'pause', event: ready, resume });
  let b;
  try {
    await until(ready);
    const other = { ...w, d: saved, decl: path.join(w.home, 'other.json') };
    const right = add(other, 'right', 'second writer');
    const log = path.join(w.home, 'other-download');
    b = start(other, { transportLog: log });
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(exists(log), false, 'second writer cannot start transfer before taking flock');
    fs.writeFileSync(resume, '');
    for (const result of await Promise.all([a.done, b.done])) read(result);
    const sum = checksums(w);
    for (const p of [left, right]) assert.ok(sum.includes('/' + p.input + ': OK'));
  } finally { a.close(); b?.close(); }
});

test('2g ancestor, store and verified temporary replacement are refused; never publish further', () => {
  for (const action of ['replace-store', 'replace-ancestor', 'replace-temp']) {
    const w = fixture(action);
    read(run(w));
    const newPin = add(w, 'novel', 'new');
    const core = read(run(w, { step: 'before-object', action }), 'E_INPUT_STORE');
    assert.equal(core.changed, false);
    assert.match(core.msg, /replaced/u);
    assert.equal(exists(object(w.inputs, newPin)), false);
    assert.doesNotMatch(fs.readFileSync(index(w), 'utf8'), /novel/u);
  }
});

test('2g object leaf, digest directory, index links and hardlinked leaves are refused without following', () => {
  for (const kind of ['leaf', 'directory', 'index', 'hard']) {
    const w = fixture('link-' + kind);
    read(run(w));
    const file = kind === 'index' ? index(w) : kind === 'directory' ? path.dirname(object(w.inputs, w.d.pins.bun)) : object(w.inputs, w.d.pins.bun);
    const other = path.join(w.home, 'innocent');
    fs.renameSync(file, other);
    if (kind === 'hard') fs.linkSync(other, file);
    else fs.symlinkSync(other, file);
    const before = snapshot(other);
    assert.equal(read(run(w), 'E_INPUT_STORE').changed, false);
    assert.deepEqual(snapshot(other), before);
  }
});

test('2g crash F4–F8 and rerun: existing stale .tmp recovered, absent scratch and pre-existing sentinel untouched', () => {
  for (const step of ['F4', 'F5', 'F6', 'F7', 'before-store', 'after-object', 'F8']) {
    for (const existing of [true, false]) {
      if (existing && step === 'before-store') continue;
      const w = fixture('crash-' + step + '-' + existing);
      if (existing) { read(run(w)); add(w, 'crash', 'new object'); }
      const s = sentinel(w), before = snapshot(s);
      const event = path.join(w.home, 'event');
      assert.equal(run(w, { action: 'crash', step, event }).status, 99);
      const { working } = jsonl(event)[0];
      const abandoned = !existing && exists(working) ? snapshot(working) : null;
      const done = read(run(w));
      assert.ok(done.scratch_not_owned.includes(s), JSON.stringify(done));
      if (abandoned) {
        assert.ok(done.scratch_not_owned.includes(working));
        assert.deepEqual(snapshot(working), abandoned);
      }
      if (step === 'F8') assert.equal(done.changed, false);
      assert.deepEqual(snapshot(s), before);
      assert.deepEqual(fs.readdirSync(path.join(w.inputs, '.tmp')), []);
      checksums(w);
    }
  }
});

test('2g template Git ignores caller HOME, system/global config, credential helpers, askpass and local hooks', () => {
  const w = fixture('isolation');
  const t = localTiny(w), watch = path.join(w.home, 'canary'), script = path.join(w.home, 'touch-canary');
  fs.writeFileSync(script, '#!/bin/sh\necho touched >>"' + watch + '"\n', { mode: 0o700 });
  const include = path.join(w.home, 'include.cfg');
  fs.writeFileSync(include, '[alias]\n  fetch = !' + script + '\n[core]\n  fsmonitor = ' + script + '\n');
  const config = '[include]\n  path = ' + include + '\n[credential]\n  helper = !' + script + '\n[core]\n  askPass = ' + script + '\n';
  const cfg = ['.gitconfig', 'system.cfg', 'global.cfg'].map(name => path.join(w.home, name));
  for (const file of cfg) fs.writeFileSync(file, config);
  git(['config', 'core.fsmonitor', script], t.directory);
  git(['config', 'core.hooksPath', path.join(w.home, 'hooks')], t.directory);
  mkdir(path.join(w.home, 'hooks'));
  for (const hook of ['post-update', 'reference-transaction', 'pre-upload-pack']) fs.copyFileSync(script, path.join(w.home, 'hooks', hook));
  // Inspect the actual Git subprocess's environment as well as negative canaries.
  const proxy = path.join(w.home, 'git-probe'), log = path.join(w.home, 'git-env');
  fs.writeFileSync(proxy, '#!/bin/sh\n/usr/bin/env | /usr/bin/sort >>"' + log + '"\nexec /usr/bin/git "$@"\n', { mode: 0o700 });
  write(w.decl, { ...t.instance, tools: { git: proxy } });
  read(run(w, {}, { GIT_CONFIG_SYSTEM: cfg[1], GIT_CONFIG_GLOBAL: cfg[2], GIT_ASKPASS: script }));
  const observed = fs.readFileSync(log, 'utf8');
  assert.match(observed, /GIT_CONFIG_NOSYSTEM=1/u);
  assert.match(observed, /GIT_CONFIG_GLOBAL=\/dev\/null/u);
  assert.ok(observed.includes('HOME=' + path.join(w.home, '.fetch-os-tmp', 'kitchen-template-')));
  for (const file of cfg) assert.ok(!observed.includes(file));
  assert.equal(exists(watch), false);
});

test('2g Git tree refuses symlink, symlink ancestor, submodule, tree and oversized blob before cat-file blob', () => {
  for (const kind of ['symlink', 'ancestor', 'submodule', 'tree', 'huge']) {
    const w = fixture('tree-' + kind);
    const input = kind === 'ancestor' ? 'foreign/recipe.json' : 'recipe.json';
    const t = localTiny(w, decl => { decl.agent.recipe.input = input; });
    const target = path.join(t.directory, 'recipe.json');
    fs.rmSync(target);
    if (kind === 'symlink') fs.symlinkSync('bun', target);
    if (kind === 'ancestor') fs.symlinkSync(w.home, path.join(t.directory, 'foreign'));
    if (kind === 'tree') fromDir(t.directory, { 'recipe.json/a': 'contents' });
    if (kind === 'huge') {
      fs.writeFileSync(target, '');
      fs.truncateSync(target, (8 << 20) + 1);
    }
    let bad;
    if (kind !== 'submodule') bad = commit(t.directory);
    else {
      git(['update-index', '--add', '--cacheinfo', '160000,' + t.ref.commit + ',recipe.json'], t.directory);
      git(['commit', '-qm', 'gitlink fixture'], t.directory);
      bad = git(['rev-parse', 'HEAD'], t.directory);
    }
    write(w.decl, { ...t.instance, extends: { ...t.ref, commit: bad } });
    const log = path.join(w.home, 'git-trace');
    assert.equal(read(run(w, { gitLog: log }), 'E_TEMPLATE').changed, false);
    const cats = jsonl(log).filter(argv => argv.includes('cat-file') && argv.includes('blob'));
    assert.equal(cats.length, 1, 'only the manifest was read');
    assert.equal(cats[0].at(-1), git(['rev-parse', 'HEAD:template.yaml'], t.directory));
    assert.equal(exists(w.inputs), false);
  }
});

test('2g HTTPS redirects: http refused, six redirects refused, query allowed, oversized body refused', () => {
  for (const variant of ['http', 'loop', 'query', 'size']) {
    const w = fixture('redirect-' + variant), log = path.join(w.home, 'requests');
    w.responses[url('bun')] = variant === 'size' ? { text: 'tiny', headers: { 'content-length': String((1 << 30) + 1) } }
      : { status: 302, headers: { location: variant === 'http' ? 'http://fixture.invalid/bun' : variant === 'query' ? '/bun?version=1' : '/bun' } };
    w.responses[url('bun') + '?version=1'] = { text: w.files.bun };
    read(run(w, { transportLog: log }), variant === 'query' ? undefined : 'E_FETCH');
    const requests = jsonl(log);
    assert.equal(requests[0], url('bun'));
    if (variant === 'query') assert.equal(requests[1], url('bun') + '?version=1');
    else {
      assert.equal(requests.length, variant === 'loop' ? 6 : 1);
      assert.equal(exists(w.inputs), false);
    }
  }
});

test('2g download enforces 1 GiB on a stream without Content-Length', async () => {
  const block = Buffer.alloc(1 << 20);
  let count = 0, cancelled = false;
  const chunks = download(url('large'), 'large', async () => ({
    status: 200, headers: new Headers(), async cancel() { cancelled = true; },
    body: (async function* () { for (let i = 0; i <= INPUT_LIMIT / block.length; i++) yield block; })(),
  }));
  await assert.rejects(async () => { for await (const chunk of chunks) count += chunk.length; }, { code: 'E_FETCH' });
  assert.equal(count, INPUT_LIMIT);
  assert.equal(cancelled, true);
});

test('2g a conflicting observation is never overwritten or reported as re-observed', () => {
  const w = fixture('conflict'), t = localTiny(w);
  read(run(w));
  const record = obs(w);
  fs.chmodSync(record, 0o600);
  const wrong = load(record);
  wrong.blobs[0].oid = 'd'.repeat(40);
  write(record, wrong);
  fs.chmodSync(record, 0o400);
  const before = [snapshot(w.inputs), snapshot(record)];
  const refusal = read(run(w), 'E_INPUT_STORE');
  assert.equal(refusal.changed, false);
  assert.equal(refusal.template.commit_observed, 'not observed');
  assert.deepEqual([snapshot(w.inputs), snapshot(record)], before);
  assert.equal(load(record).source, t.ref.source);
});

test('2g crash after an observation leaves a numbered checkpoint; replay reuses the record', () => {
  const w = fixture('observation-crash');
  localTiny(w);
  const event = path.join(w.home, 'event'), gitLog = path.join(w.home, 'git-argv');
  assert.equal(run(w, { step: 'F8', action: 'crash', event, gitLog }).status, 99);
  const emptyTemplate = jsonl(gitLog).flat().find(arg => arg.startsWith('--template='));
  const gitScratch = path.dirname(emptyTemplate.slice('--template='.length));
  assert.equal(path.dirname(gitScratch), path.join(w.home, '.fetch-os-tmp'));
  assert.ok(path.basename(gitScratch).startsWith('kitchen-template-'));
  fs.rmSync(gitScratch, { recursive: true }); // process.exit bypassed the fixture run's finally
  const pathToRecord = obs(w), record = snapshot(pathToRecord), kept = path.join(w.keep, 'receipts', '001-fetch.json');
  const checkpoint = snapshot(kept);
  assert.equal(load(kept).core.template.bytes_verified, true);
  assert.equal(load(kept).meta.exit, 1);
  assert.match(load(kept).core.msg, /Git observation checkpoint/u);
  assert.equal(load(pathToRecord).receipt, 1);
  const rerun = run(w), replay = read(rerun);
  assert.equal(replay.changed, false);
  assert.equal(replay.template.commit_observed, 'fetch receipt 1');
  assert.equal(replay.template.reobserved, true);
  assert.deepEqual(snapshot(pathToRecord), record);
  assert.deepEqual(snapshot(kept), checkpoint, 'a later invocation never replaces the crashed checkpoint');
  assert.equal(fs.readFileSync(path.join(w.keep, 'receipts', '002-fetch.json'), 'utf8'), rerun.stdout);
});

test('2g carry-in F4: a successful observation finalizes only its own numbered checkpoint', () => {
  const w = fixture('observation-finalization');
  localTiny(w);
  const result = run(w);
  assert.match(read(result).template.commit_observed, /^fetch receipt 1$/u);
  const directory = path.join(w.keep, 'receipts');
  assert.deepEqual(fs.readdirSync(directory), ['001-fetch.json']);
  assert.equal(fs.readFileSync(path.join(directory, '001-fetch.json'), 'utf8'), result.stdout);
  assert.equal(load(obs(w)).receipt, 1);
});

test('2g each inherited TLS startup flag refuses at fetch entry before Git, scratch or transport', () => {
  for (const [key, value] of [['NODE_OPTIONS', '--no-warnings'], ['NODE_EXTRA_CA_CERTS', '/nonexistent']]) {
    const w = fixture('entry-' + key), t = localTiny(w, template => { template.pins.bun.url = url('bun'); });
    const s = sentinel(w), before = snapshot(s), gitLog = path.join(w.home, 'git-log'), transportLog = path.join(w.home, 'transport-log');
    // The fetch driver redirects this process's Git scratch to this private directory.
    const unitTmp = path.join(w.home, '.fetch-os-tmp');
    const core = read(run(w, { gitLog, transportLog }, { [key]: value }), 'E_CONTRACT');
    assert.ok(core.msg.includes(key));
    assert.equal(exists(gitLog) || exists(transportLog) || exists(w.inputs) || exists(w.root), false);
    assert.equal(exists(unitTmp), false);
    assert.deepEqual(snapshot(s), before);
    assert.equal(t.ref.source, load(w.decl).extends.source);
  }
});

test('2g plan, prepare, verify, start and stopped readback never access a template source or HTTPS transport', () => {
  const w = world({ scratch: path.join(scratch, 'offline-ops'), node, account: os.userInfo().username });
  const t = templateRepository(w);
  const p = path.join(w.tools, 'git-observer'), log = path.join(w.work, 'argv');
  const wrapper = '#!/bin/sh\nprintf "%s\\n" "$*" >>"' + log + '"\nexec /usr/bin/git "$@"\n';
  fs.writeFileSync(p, wrapper, { mode: 0o700 });
  write(w.decl, { ...load(w.decl), tools: { ...load(w.decl).tools, git: p } });
  read(run(w));
  fs.renameSync(t.directory, t.directory + '-gone');
  fs.writeFileSync(log, '');
  for (const op of ['plan', 'prepare', 'verify', 'start', 'readback']) {
    if (op === 'readback') assert.equal(spawnSync(path.join(w.tools, 'systemctl'), ['--user', 'stop', w.unit]).status, 0);
    const transport = path.join(w.work, 'https-called');
    const result = kitchen(w, node, [op, '--decl', w.decl], { driver, extraEnv: { KITCHEN_TEST_DENY_TRANSPORT: transport } });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(exists(transport), false);
  }
  const argv = fs.readFileSync(log, 'utf8');
  assert.ok(argv.includes('fetch') && argv.includes('seed.bundle'), argv);
  assert.doesNotMatch(argv, /https:|file:\/\/|template-source/u);
  const lines = argv.trim().split('\n');
  assert.ok(lines.filter(s => s.includes(' fetch ')).every(s => s.includes(object(w.inputs, t.template.state.pack.seed))), argv);
  assert.ok(lines.filter(s => s.includes(' clone ')).every(s => s.includes(object(w.inputs, t.template.pins.cook))), argv);
});

test('shared externals fetch one archive for two launchers, keep the command resumable and bind the tree', () => {
  const w = fixture('shared-packages'), tree = sha256('example shared tree');
  const root = '/opt/connectome/store/sha256/' + tree;
  const pkg = { ...pin('servers.gz', 'a'.repeat(10_611_183)), tree_sha256: tree };
  const example = localTiny(w, (template, files) => {
    files[pkg.input] = 'a'.repeat(10_611_183);
    const servers = {};
    template.externals = {};
    for (const name of ['alpha', 'beta']) {
      const command = '/usr/bin/node', script = root + '/' + name + '.js';
      template.externals[name] = { command, script, package: pkg, sha256: sha256(name), commit: oid };
      servers[name] = { source: { external: true }, command, args: [script] };
    }
    files['recipe.json'] = JSON.stringify({ ...JSON.parse(goodRecipe), mcpServers: servers });
    template.agent.recipe = pin('recipe.json', files['recipe.json']);
  });
  const result = read(run(w));
  assert.deepEqual(result.shared_packages, [{ tree_sha256: tree, archive_sha256: pkg.sha256, status: 'needs_install' }]);
  assert.equal(result.admin_command, '/usr/bin/cat -- ' + object(w.inputs, pkg) +
    ' | /usr/bin/sudo /usr/local/sbin/kitchen-store install 10611183,' + pkg.sha256 + ',' + tree);
  assert.equal(read(run(w)).admin_command, result.admin_command);
  assert.equal(read(run(w, {}, {}, ['plan']), 'E_HOST_PREREQ').externals.alpha.tree_verified, false);
  assert.equal(fs.statSync(object(w.inputs, pkg)).size, 10_611_183);
  const attempted = run(w, {}, {}, ['install', '--yes']);
  const stopped = read(attempted, 'E_HOST_PREREQ');
  assert.equal(stopped.failed_step, 'packages');
  assert.ok(attempted.stderr.includes(result.admin_command));
  assert.equal(stopped.admin_command, result.admin_command);
  assert.match(stopped.resume, /--decl/u);
  assert.equal(stopped.steps.fetch.status, 0);
  assert.equal(stopped.steps.prepare, undefined);
  const { template, instance } = example;
  delete instance.extends;
  const resolved = { ...instance, ...template };
  resolved.externals.alpha.script = '/usr/local/bin/wrong.js';
  write(w.decl, resolved);
  assert.match(read(run(w), 'E_DECL').msg, /packaged launcher/u);
  resolved.externals.alpha.script = root + '/alpha.js';
  resolved.externals.beta.package = { ...pkg, sha256: sha256('other') };
  write(w.decl, resolved);
  assert.match(read(run(w), 'E_DECL').msg, /conflicting package/u);
});
