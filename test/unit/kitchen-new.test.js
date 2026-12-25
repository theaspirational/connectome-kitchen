import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readTemplateDeclaration, readInstanceDeclaration, resolveDeclarations } from '../../dist/kitchen/decl.js';
import { parseDeclaration } from '../../dist/kitchen/yaml.js';
import { load as loadResolved } from '../../dist/kitchen/ops.js';
import { bindRecipe, kitchen, privateScratch, world } from '../kitchen/world.mjs';
import { commit, mkdir, templateRepository, write } from '../kitchen/fetch-world.mjs';
import { spawnSync } from 'node:child_process';

const scratch = privateScratch('new'), node = process.execPath, driver = path.resolve('test/kitchen/new-driver.mjs');
const planDriver = path.resolve('test/kitchen/driver.mjs'), fetchDriver = path.resolve('test/kitchen/fetch-driver.mjs');
const account = os.userInfo().username;
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
function fixture(label, plain = false) {
  const w = world({ scratch: path.join(scratch, label), node, account, plain });
  bindRecipe(w, plain);
  const t = templateRepository(w, template => {
    if (plain) template.state = { scratch: { kind: 'empty' } };
  });
  const temp = path.join(w.work, 'tmp'), log = path.join(w.work, 'git-argv.jsonl');
  mkdir(temp);
  const run = (argv, code) => {
    const p = spawnSync(node, [driver, w.home, temp, log, 'new', ...argv], { cwd: w.home,
      env: { HOME: '/not-the-effective-home', PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout: 20_000 });
    assert.ifError(p.error);
    const receipt = read({ ...p, receipt: JSON.parse(p.stdout) }, code, code === 'E_CONTRACT' ? null : 'new');
    assert.deepEqual(fs.readdirSync(temp), []);
    return { core: receipt.core, human: p.stderr };
  };
  return { w, t, log, run };
}
function read(p, code, op) {
  assert.equal(p.stdout.trim().split('\n').length, 1);
  assert.equal(p.receipt.op, op);
  assert.equal(p.status, !code ? 0 : ['E_CONTRACT', 'E_DECL'].includes(code) ? 2 : 1, p.stdout + p.stderr);
  assert.equal(p.receipt.meta.exit, p.status);
  assert.equal(p.receipt.core.error_code, code);
  return p.receipt;
}
function inventory(dir) {
  return Object.fromEntries(fs.readdirSync(dir).sort().map(leaf => {
    const file = path.join(dir, leaf), info = fs.lstatSync(file);
    return [leaf, [info.ino, info.mode, info.isDirectory() ? inventory(file) :
      info.isSymbolicLink() ? fs.readlinkSync(file) : fs.readFileSync(file, 'hex')]];
  }));
}
const words = (t, name = 'new-agent') => [name, '--from', t.directory];
const defaultOut = w => path.join(w.home, 'connectome/new-agent/agent.yaml');
const tofu = /Trust on first use: compare this commit and digest .* before running fetch or plan; plan runs the template's plugin/u;

test('2h --commit pins the exact older commit and digest; new adds only the agent\'s folder, with agent.yaml, to the home', () => {
  const { w, t, log, run } = fixture('commit');
  // HEAD deliberately differs: even its manifest bytes are not the pinned bytes.
  fs.appendFileSync(path.join(t.directory, 'template.yaml'), 'not a valid manifest\n');
  assert.notEqual(commit(t.directory), t.ref.commit);
  fs.writeFileSync(path.join(w.home, 'keep'), 'never modify this', { mode: 0o640 });
  const before = inventory(w.home);
  const { core, human } = run([...words(t), '--commit', t.ref.commit, '--human']);
  assert.deepEqual(core.template, { ...t.ref, bytes_verified: true, commit_observed: 'not observed' });
  assert.equal(core.warning, undefined);
  assert.match(human, new RegExp(t.ref.commit, 'u'));
  assert.match(human, new RegExp(t.ref.sha256, 'u'));
  assert.doesNotMatch(human, /trust on first use/iu);
  assert.doesNotMatch(fs.readFileSync(log, 'utf8'), /"ls-remote"/u);
  const after = inventory(w.home), out = defaultOut(w);
  for (const added of ['connectome', 'connectome/new-agent', 'connectome/new-agent/system', 'connectome/new-agent/agent.yaml']) delete after[added];
  assert.deepEqual(after, before);
  assert.equal(fs.statSync(out).mode & 0o777, 0o600);
  assert.deepEqual(core.changes, ['declaration ' + out]);
  const instance = parseDeclaration(fs.readFileSync(out, 'utf8'));
  assert.deepEqual(instance.extends, t.ref);
  assert.deepEqual(Object.keys(instance).sort(), ['extends', 'git', 'home', 'inputs', 'name', 'paths', 'schema', 'user']);
  assert.equal(instance.user, account);
  assert.ok(w.home.startsWith(os.userInfo().homedir + '/'));
  assert.equal(instance.home, w.home, 'O5: a private account subtree is a valid deployment home');
  assert.equal(instance.paths.root, w.home + '/connectome/new-agent/system/program/new-agent');
  assert.equal(instance.inputs.dir, w.home + '/connectome/new-agent/system/downloads');
  assert.match(fs.readFileSync(out, 'utf8'), /^# Instance fields:.*\n# git .*agent\.model/mu);
});

test('2h HEAD uses ls-remote and gives commit, digest and TOFU wording in JSON and --human; non-Git state has no git block', () => {
  const { w, t, log, run } = fixture('head', true);
  const out = path.join(w.home, 'starter.yaml');
  const { core, human } = run([...words(t), '--out', out, '--human']);
  assert.deepEqual(core.template, { ...t.ref, bytes_verified: true, commit_observed: 'not observed' });
  assert.match(core.warning, tofu);
  assert.match(human, tofu);
  assert.ok(human.includes(t.ref.commit) && human.includes(t.ref.sha256));
  assert.match(fs.readFileSync(log, 'utf8'), /"ls-remote".*"HEAD"/u);
  assert.equal(fs.existsSync(defaultOut(w)), false);
  assert.equal(Object.hasOwn(readInstanceDeclaration(fs.readFileSync(out, 'utf8')), 'git'), false);
});

test('2h existing file and dangling symlink are E_DECL_EXISTS without Git, writes or replacement', () => {
  const { w, t, log, run } = fixture('exists');
  const out = defaultOut(w), dangling = path.join(w.home, 'dangling');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, 'operator bytes', { mode: 0o640 });
  fs.symlinkSync('not-present', dangling);
  const before = inventory(w.home);
  for (const flags of [[], ['--out', dangling]]) assert.equal(run([...words(t), ...flags], 'E_DECL_EXISTS').core.changed, false);
  assert.deepEqual(inventory(w.home), before);
  assert.equal(fs.existsSync(log), false);
});

test('2h invalid name, source with port or user, relative --out and noncommit refused before Git', () => {
  const { w, t, log, run } = fixture('bad-args');
  const before = inventory(w.home);
  for (const [argv, code, pointer] of [
    [words(t, 'Invalid/Name'), 'E_DECL', /name:/u],
    [['good', '--from', 'example.invalid:443/repo'], 'E_DECL', /extends.source:/u],
    [['good', '--from', 'user@example.invalid/repo'], 'E_DECL', /extends.source:/u],
    [[...words(t), '--out', 'relative.yaml'], 'E_CONTRACT', /--out/u],
    [[...words(t), '--commit', 'main'], 'E_DECL', /extends.commit:/u],
  ]) assert.match(run(argv, code).core.msg, pointer);
  assert.deepEqual(inventory(w.home), before);
  assert.equal(fs.existsSync(log), false);
});

test('2h new rejects an invalid template layer without creating a declaration', () => {
  const { w, t, run } = fixture('invalid-layer');
  write(path.join(t.directory, 'template.yaml'), { ...t.template, name: 'not-owned-by-template' });
  commit(t.directory);
  assert.match(run(words(t), 'E_DECL').core.msg, /template: name: key belongs to the instance layer/u);
  assert.equal(fs.existsSync(defaultOut(w)), false);
});

test('2h starter parses; plan refuses git.email until edits, then fetch and plan inherit all template pins', () => {
  const { w, t, log, run } = fixture('edits');
  // new reads only template.yaml: the plugin, state seed and other inputs are not even looked up.
  run(words(t));
  const reads = fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(reads.filter(args => args.includes('ls-tree')).map(args => args.at(-1)), ['template.yaml']);
  const out = defaultOut(w), raw = parseDeclaration(fs.readFileSync(out, 'utf8'));
  assert.equal(raw.git.email, 'EDIT-ME');
  assert.equal('pins' in raw, false);
  assert.match(read(kitchen(w, node, ['plan', '--decl', out]), 'E_DECL', 'plan').core.msg, /git.email:/u);
  const edited = { ...raw, name: 'edited', user: account, home: w.home, paths: {
    ...t.instance.paths, root: t.instance.paths.base + '/edited', secrets_file: w.home + '/edited-credentials/secrets.json',
  }, tools: t.instance.tools, git: { name: 'Edited Agent', email: 'edited@example.invalid' },
  agent: { model: 'edited-model' } };
  mkdir(path.dirname(edited.paths.secrets_file));
  fs.writeFileSync(edited.paths.secrets_file, '{}\n', { mode: 0o600 });
  write(out, edited);
  const fetched = read(kitchen(w, node, ['fetch', '--decl', out], { cli: fetchDriver }), undefined, 'fetch');
  assert.match(fetched.core.template.commit_observed, /^fetch receipt 1$/u);
  fs.renameSync(t.directory, t.directory + '.offline');
  const plan = read(kitchen(w, node, ['plan', '--decl', out], { driver: planDriver }), undefined, 'plan');
  assert.equal(plan.core.template.commit_observed, fetched.core.template.commit_observed);
  const resolved = loadResolved(out).decl;
  const template = readTemplateDeclaration(t.bytes.toString());
  assert.deepEqual(resolved, resolveDeclarations(readInstanceDeclaration(fs.readFileSync(out, 'utf8')), template));
  assert.deepEqual(resolved.pins, template.pins);
  assert.deepEqual(resolved.agent.recipe, template.agent.recipe);
  assert.deepEqual(resolved.state, template.state);
  assert.deepEqual(resolved.plugin, template.plugin);
  assert.equal(resolved.agent.model, edited.agent.model);
});

test('a local clone can advertise both HEAD and a different refs/remotes/origin/HEAD', () => {
  const { w, t, run } = fixture('clone-head', true);
  const clone = path.join(w.work, 'clone');
  const cloned = spawnSync('git', ['clone', '--quiet', '--', t.directory, clone], { encoding: 'utf8' });
  assert.equal(cloned.status, 0, cloned.stderr);
  fs.writeFileSync(path.join(clone, 'README.md'), 'Updated local template\n');
  const local = commit(clone);
  assert.notEqual(local, t.ref.commit);
  const { core } = run(['new-agent', '--from', clone]);
  assert.equal(core.template.commit, local);
});
