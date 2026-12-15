#!/usr/bin/env node
// The Git-form Host (pins.host: {git, commit, tree}) end to end on a disposable stand:
//
//   kitchen-host-git-e2e.mjs --scratch <absolute new directory under your home> --evidence <absolute directory>
//                            [--network public|none]
//
// A fresh world (test/kitchen/world.mjs: plain agent, mock provider, stand-in cook, Host and user service manager; no
// real systemd unit, no provider call, no network) whose pins.host is rewritten to the Git form of its own synthetic
// Host repository. The declared source is an https URL (https://git.example.invalid/...), which no one serves: a local
// bare repository stands in for it through test/kitchen/driver.mjs and its test-only seam (KITCHEN_TEST_HOST_GIT,
// MainOptions.hostGitSeams). The shipped CLI reads no such variable and refuses any source but https; this is why the run
// goes through the driver (which also starts the corpus adapter seam in place of cook's adapter: see driver.mjs).
//
// Steps: plan (expects only: no fetch, no "verified") -> prepare with a wrong tree (refused, nothing written) ->
// [--network none: prepare refused E_OFFLINE with no copy; kitchen fetch fetches it] -> prepare (fetches and checks the
// commit and tree, hands cook the private repository) -> the pinned Cook's two fetches of the commit from the repository
// cook was given (`fetch --depth=1` into a bare repository; `fetch --tags -- origin <commit>` with full history into a
// checkout, then `rev-parse FETCH_HEAD^{commit}`) -> verify -> start (mock) -> verify after start -> tampered copy: verify red, prepare refused,
// not repaired -> stop (the stand-in manager). Receipts, the declaration and a summary are written to --evidence.
//
// On the stand: build Kitchen under Node v24.14.0 with Bun beside it (atomic publication), `npm run build`, then
//   node scripts/kitchen-host-git-e2e.mjs --scratch "$HOME/kitchen-host-git" --evidence "$PWD/.cache/host-git-evidence"
// and again with --network none on a host where `unshare --map-current-user --net true` works (otherwise prepare
// refuses build.network none with E_OFFLINE before the Host step, which the summary then records). Remove the scratch
// directory once the evidence is reviewed. The exit status is 0 only when every expectation in the summary holds.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { git, kitchen, world } from '../test/kitchen/world.mjs';

const args = Object.fromEntries((() => { const a = process.argv.slice(2), out = []; for (let i = 0; i < a.length; i += 2) out.push([a[i].replace(/^--/u, ''), a[i + 1]]); return out; })());
for (const key of ['scratch', 'evidence']) if (!args[key] || !path.isAbsolute(args[key])) {
  console.error('usage: kitchen-host-git-e2e.mjs --scratch <abs> --evidence <abs> [--network public|none]'); process.exit(2);
}
const network = args.network ?? 'public';
if (!['public', 'none'].includes(network)) { console.error('--network is public or none'); process.exit(2); }
if (fs.existsSync(args.scratch)) { console.error('the scratch directory must not exist'); process.exit(2); }
fs.mkdirSync(args.evidence, { recursive: true });

const DRIVER = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../test/kitchen/driver.mjs');
const URL_ = 'https://git.example.invalid/connectome/connectome-host.git';
const node = process.execPath;
const w = world({ scratch: args.scratch, node, account: os.userInfo().username, plain: true, network, name: 'host-git-e2e' });

// The fixture: a local bare repository of the world's Host, standing in for the https source.
const bare = path.join(w.work, 'connectome-host-source.git');
git(['clone', '--quiet', '--bare', '--no-hardlinks', path.join(w.work, 'host'), bare]);
const commit = git(['--git-dir=' + bare, 'rev-parse', 'main']), tree = git(['--git-dir=' + bare, 'rev-parse', 'main^{tree}']);
const original = fs.readFileSync(w.decl, 'utf8');
const pinLine = t => '  host: {git: ' + URL_ + ', commit: ' + commit + ', tree: ' + t + '}';
const declWith = t => original.replace(/^ {2}host: \{.*\}$/mu, pinLine(t));
fs.writeFileSync(w.decl, declWith(tree));
fs.copyFileSync(w.decl, path.join(args.evidence, 'agent.yaml'));
const repo = path.join(w.paths.base, '.kitchen', 'host-v2', commit + '.git');
const env = { KITCHEN_TEST_HOST_GIT: JSON.stringify({ [URL_]: pathToFileURL(bare).href }) };

const steps = [], expectations = [];
let n = 0;
function step(label, argv, extraEnv = env) {
  const result = kitchen(w, node, [...argv, '--decl', w.decl], { driver: DRIVER, extraEnv });
  const file = String(++n).padStart(2, '0') + '-' + label + '.json';
  fs.writeFileSync(path.join(args.evidence, file), JSON.stringify(result.receipt, null, 2) + '\n');
  const core = result.receipt?.core ?? {};
  const row = { step: label, exit: result.status, error_code: core.error_code ?? null, msg: core.msg ?? null,
    red_checks: Array.isArray(core.checks) ? core.checks.filter(check => !check.ok).map(check => check.name) : [], receipt: file };
  steps.push(row);
  console.log(JSON.stringify(row));
  return core;
}
function expect(name, fn) {
  try { fn(); expectations.push({ name, ok: true }); }
  catch (error) { expectations.push({ name, ok: false, detail: String(error.message).slice(0, 500) }); }
}
function inventory(root) {
  const rows = [];
  const walk = dir => { for (const leaf of fs.readdirSync(dir).sort()) { const full = path.join(dir, leaf), info = fs.lstatSync(full); rows.push(path.relative(root, full) + ' ' + info.mode + ' ' + info.size); if (info.isDirectory()) walk(full); } };
  walk(root);
  return rows.join('\n');
}

// 1. plan: what is expected, nothing fetched, nothing called verified.
const fresh = inventory(w.home);
const plan = step('plan', ['plan']);
expect('plan names the expected commit and tree and says it did not check them', () => {
  assert.equal(plan.host_git.commit_expected, commit);
  assert.equal(plan.host_git.tree_expected, tree);
  assert.equal(plan.host_git.checked, false);
  assert.doesNotMatch(JSON.stringify(plan.host_git), /verif/u);
});
expect('plan fetches and writes nothing', () => assert.equal(inventory(w.home), fresh));

// 2. A wrong tree: refused before anything is written.
fs.writeFileSync(w.decl, declWith('f'.repeat(40)));
const wrong = step('prepare-wrong-tree', ['prepare']);
fs.writeFileSync(w.decl, declWith(tree));
expect('a wrong tree is refused, and nothing is written', () => {
  // With build.network none there is no copy yet: the refusal is E_OFFLINE (the Host's, or the namespace's).
  assert.equal(wrong.error_code, network === 'none' ? 'E_OFFLINE' : 'E_INPUT_DIGEST');
  if (network === 'public') assert.match(wrong.msg, /tree of pins.host.commit is not pins.host.tree/u);
  assert.equal(fs.existsSync(repo), false);
  assert.equal(inventory(w.home), fresh);
});

// 3. build.network none: no copy, a refusal; kitchen fetch is the explicit network step.
let namespaces = null;
if (network === 'none') {
  const refused = step('prepare-offline-no-copy', ['prepare']);
  namespaces = !/network namespace of its own/u.test(refused.msg ?? '');
  expect('with build.network none and no copy, prepare refuses (E_OFFLINE)', () => {
    assert.equal(refused.error_code, 'E_OFFLINE');
    // Where the host can isolate cook, the refusal is the Host's: no fetched copy, and fetch named as the way.
    if (namespaces) assert.match(refused.msg, /pins\.host\.git: build\.network is none, and the agent's store has no fetched copy/u);
    assert.equal(fs.existsSync(repo), false);
    assert.equal(inventory(w.home), fresh);
  });
  const fetched = step('fetch', ['fetch']);
  expect('kitchen fetch fetches and checks the Git-form Host', () => {
    assert.equal(fetched.host_git.fetched, true);
    assert.equal(fetched.host_git.verified, true);
  });
}

// 4. prepare: the private repository, checked, is what cook gets.
const prepared = step('prepare', ['prepare']);
const canBuild = network === 'public' || namespaces === true;
if (canBuild) {
  expect('prepare names the build plan named, fetched (or reused) and checked the Host', () => {
    assert.equal(prepared.request_id, plan.request_id);
    assert.equal(prepared.host_git.verified, true);
    assert.equal(prepared.host_git.fetched, network === 'public');
    assert.equal(prepared.host_git.path, repo);
  });
  expect('cook was handed the private repository and the pinned commit, never the declared source', () => {
    const calls = fs.readFileSync(path.join(w.root, 'stand-in-cook-calls.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const argv = calls.at(-1).argv;
    assert.equal(argv[argv.indexOf('--ch-repo') + 1], repo);
    assert.equal(argv[argv.indexOf('--ch-ref') + 1], commit);
  });
  expect('a cook-like shallow fetch of the commit from that repository gives the pinned tree', () => {
    const probe = path.join(w.work, 'cook-probe.git');
    git(['init', '--quiet', '--bare', probe]);
    git(['--git-dir=' + probe, 'fetch', '--quiet', '--depth=1', '--', repo, commit]);
    assert.equal(git(['--git-dir=' + probe, 'rev-parse', commit + '^{tree}']), tree);
  });
  expect('a cook-like full-history fetch (host-dependency preflight) resolves FETCH_HEAD to the commit; the copy is not shallow', () => {
    assert.equal(git(['--git-dir=' + repo, 'rev-parse', '--is-shallow-repository']), 'false');
    const checkout = path.join(w.work, 'cook-probe-source');
    git(['init', '--quiet', checkout]);
    git(['-C', checkout, 'remote', 'add', 'origin', repo]);
    git(['-C', checkout, 'fetch', '--quiet', '--tags', '--', 'origin', commit]);
    assert.equal(git(['-C', checkout, 'rev-parse', 'FETCH_HEAD^{commit}']), commit);
    assert.equal(git(['-C', checkout, 'rev-parse', commit + '^{tree}']), tree);
  });
  expect('the private repository has one branch at the commit, no remote, and only private single-name files', () => {
    assert.equal(git(['--git-dir=' + repo, 'for-each-ref', '--format=%(refname) %(objectname)']), 'refs/heads/kitchen-host ' + commit);
    assert.equal(spawnSync('git', ['--git-dir=' + repo, 'config', '--get-regexp', '^remote\\.']).stdout.length, 0);
    const walk = dir => { for (const leaf of fs.readdirSync(dir)) { const full = path.join(dir, leaf), info = fs.lstatSync(full);
      assert.equal(info.isSymbolicLink(), false); assert.equal(info.mode & 0o077, 0, full); if (info.isFile()) assert.equal(info.nlink, 1, full); if (info.isDirectory()) walk(full); } };
    walk(repo);
  });

  // 5. verify, start (mock), verify again.
  const verified = step('verify', ['verify']);
  expect('verify checks the private copy now, without the network, and is green', () => {
    assert.equal(verified.checks.find(check => check.name === 'input.pins.host').ok, true);
    assert.equal(verified.ok, true);
  });
  const started = step('start', ['start'], {});
  expect('start (mock provider) is green with no seam source given (no fetch at start)', () => assert.equal(started.error_code ?? null, null));
  const after = step('verify-after-start', ['verify'], {});
  expect('verify after start is green', () => assert.equal(after.ok, true));

  // 6. A tampered copy: red at verify, refused at prepare, not repaired.
  const stop = spawnSync(path.join(w.tools, 'systemctl'), ['--user', 'stop', w.unit]);
  steps.push({ step: 'stop', exit: stop.status, note: 'the stand-in service manager' });
  const head = fs.readFileSync(path.join(repo, 'refs/heads/kitchen-host'));
  fs.writeFileSync(path.join(repo, 'refs/heads/kitchen-host'), tree + '\n');
  const tampered = step('verify-tampered', ['verify'], {});
  const refusedTampered = step('prepare-tampered', ['prepare'], {});
  expect('a tampered copy is red at verify and refused at prepare, and not repaired', () => {
    assert.equal(tampered.checks.find(check => check.name === 'input.pins.host').ok, false);
    assert.equal(refusedTampered.error_code, 'E_INPUT_DIGEST');
    assert.match(refusedTampered.msg, /not repaired/u);
    assert.equal(fs.readFileSync(path.join(repo, 'refs/heads/kitchen-host'), 'utf8'), tree + '\n');
  });
  fs.writeFileSync(path.join(repo, 'refs/heads/kitchen-host'), head);
  const restored = step('verify-restored', ['verify'], {});
  expect('restored, verify is green again', () => assert.equal(restored.ok, true));
} else {
  expect('without network namespaces, prepare refuses build.network none before the Host step', () => assert.equal(prepared.error_code, 'E_OFFLINE'));
}

const summary = { schema: 'connectome.kitchen-host-git-e2e/v1', at: new Date().toISOString(), node: process.version, network,
  network_namespaces: namespaces, declared_source: URL_, fixture_source: '<scratch>/work/connectome-host-source.git (file://, test seam only)',
  commit, tree, private_repository: '<paths.base>/.kitchen/host-v2/' + commit + '.git',
  stand_ins: 'test/kitchen/world.mjs (plain agent, mock provider, stand-in cook and Host, fake user service manager); driver.mjs adapter seam',
  steps, expectations, ok: expectations.every(row => row.ok) };
fs.writeFileSync(path.join(args.evidence, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify({ ok: summary.ok, failed: expectations.filter(row => !row.ok) }));
process.exit(summary.ok ? 0 : 1);
