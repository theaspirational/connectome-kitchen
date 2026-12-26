// Kitchen slice 1: first-round regression tests.
// The CLI runs as a fresh process through test/kitchen/driver.mjs, as in kitchen-flow.test.js; the unit's
// local check of every start runs dist/kitchen-0.1.0.mjs itself, from the drop-in, under the stand-in service manager.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { OKFY, privateScratch, world, kitchen, repinRecipe, sha256File } from '../kitchen/world.mjs';

const SCRATCH = privateScratch('review1');
const DRIVER = path.resolve('test/kitchen/driver.mjs');
const NODE = process.execPath;
const ACCOUNT = os.userInfo().username;
test.after(() => fs.rmSync(SCRATCH, { recursive: true, force: true }));

const CANARY = 'sk-ant-' + 'kitchenreviewcanary0123456789abcdef';
const make = (label, options = {}) => world({ scratch: path.join(SCRATCH, label), node: NODE, account: ACCOUNT, ...options });
const run = (w, ...argv) => kitchen(w, NODE, [...argv, '--decl', w.decl], { driver: DRIVER, extraEnv: { ANTHROPIC_API_KEY: CANARY } });
function ok(result, op) {
  assert.equal(result.lines, 1, op + ': one stdout line');
  assert.equal(result.status, 0, op + ': ' + JSON.stringify(result.receipt?.core).slice(0, 2000));
  return result.receipt.core;
}
const systemctl = (w, ...args) => spawnSync(path.join(w.tools, 'systemctl'), ['--user', ...args], { env: { ...process.env, HOME: w.home }, encoding: 'utf8' });
const state = w => fs.readFileSync(path.join(w.tools, 'fake-systemd', w.unit + '.state'), 'utf8').trim();
const red = result => (result.receipt.core.checks ?? []).filter(check => !check.ok).map(check => check.name);
/** Rewrites the declaration; with `recipe`, the recipe input too, and its pin. */
function redeclare(w, edit = text => text, recipe = null) {
  if (recipe) repinRecipe(w, JSON.stringify(recipe(JSON.parse(fs.readFileSync(w.objects['recipe.json'], 'utf8')))));
  fs.writeFileSync(w.decl, edit(fs.readFileSync(w.decl, 'utf8')));
}
function started(label, options) {
  const w = make(label, options);
  ok(run(w, 'prepare'), 'prepare');
  ok(run(w, 'start'), 'start');
  return w;
}

test('P1-1: the pack is published with a kernel no-replace rename: a directory that arrives at the path in between is not replaced', () => {
  const w = make('publish-race');
  // A Bun wrapper that first puts an empty directory at the pack path, then makes the call: the reviewer's interleaving.
  const racer = path.join(w.tools, 'bun-racer');
  fs.writeFileSync(racer, '#!/bin/sh\nmkdir "' + w.paths.pack + '"\nexec ' + JSON.stringify(execFileSync('which', ['bun'], { encoding: 'utf8' }).trim()) + ' "$@"\n', { mode: 0o755 });
  redeclare(w, text => text.replace('  git: /usr/bin/git', '  git: /usr/bin/git\n  bun: ' + racer));
  const result = run(w, 'prepare');
  assert.equal(result.status, 1);
  assert.equal(result.receipt.core.error_code, 'E_STATE_EXISTS');
  assert.deepEqual(fs.readdirSync(w.paths.pack), [], 'the directory that arrived is there, empty, not replaced by the clone');
  assert.deepEqual(fs.readdirSync(path.dirname(w.paths.pack)), ['pack'], 'the temporary clone is removed');
  assert.equal(fs.existsSync(path.join(w.root, 'kitchen', 'state', 'pack.json')), false, 'no marker names a pack that was not published');
  assert.equal(fs.existsSync(w.paths.secrets_file), false, 'no secrets file: the pack comes first');
  assert.equal(result.receipt.core.changed, true, 'what was made is reported');
  assert.ok(result.receipt.core.changes.some(change => change.startsWith('directory ')), JSON.stringify(result.receipt.core.changes));

  // Crash recovery (review 2, P1-3): a directory under kitchen's temporary prefix that this root's journal did not
  // record and prove is never removed; it is counted for the operator (test/unit/kitchen-review2.test.js has the rest).
  const v = make('publish-recover');
  fs.mkdirSync(path.join(path.dirname(v.paths.pack), '.pack.kitchen-new-abc123', '.git'), { recursive: true, mode: 0o700 });
  const recovered = ok(run(v, 'prepare'), 'prepare after a crash');
  assert.equal(recovered.state.find(row => row.key === 'pack').recovery.recovered, 0);
  assert.equal(recovered.state.find(row => row.key === 'pack').recovery.uncertain, 1);
  assert.deepEqual(fs.readdirSync(path.dirname(v.paths.pack)).sort(), ['.pack.kitchen-new-abc123', 'pack']);
  // A link of that reserved name is not followed, not removed: left, and counted.
  const x = make('publish-link');
  fs.mkdirSync(path.dirname(x.paths.pack), { recursive: true, mode: 0o700 });
  fs.symlinkSync('/nonexistent', path.join(path.dirname(x.paths.pack), '.pack.kitchen-new-zzz'));
  assert.equal(ok(run(x, 'prepare'), 'prepare beside a link').state.find(row => row.key === 'pack').recovery.uncertain, 1);
  assert.equal(fs.readlinkSync(path.join(path.dirname(x.paths.pack), '.pack.kitchen-new-zzz')), '/nonexistent');
});

test('P1-2: the installed unit runs kitchen verify --local before the Host on every start, a restart by the service manager included', () => {
  const w = started('s3');
  const dropin = path.join(w.paths.unit_dir, w.unit + '.d', '50-kitchen-local-check.conf');
  assert.match(fs.readFileSync(dropin, 'utf8'), /^ExecStartPre=\S+ -i HOME=\S+ USER=\S+ LOGNAME=\S+ PATH=\S+ LC_ALL=C \S+ \S+\/dist\/kitchen-0\.1\.0\.mjs verify --local --locator \S+\/kitchen\/unit-locator$/mu);
  assert.ok(fs.readFileSync(path.join(w.tools, 'fake-systemd', w.unit + '.journal'), 'utf8').includes('"local_only":true'), 'the first start ran the local check');
  systemctl(w, 'stop', w.unit);
  // One DNA file changed; the same installed unit, restarted by the service manager: the local check fails it before the Host.
  const dna = path.join(w.paths.pack, 'dna/20-disclosure.md'), before = fs.readFileSync(dna);
  fs.appendFileSync(dna, 'changed\n');
  const journal = path.join(w.tools, 'fake-systemd', w.unit + '.journal');
  const turns = text => text.split('\n').filter(line => line === 'mock host: one mock turn done').length;
  const hostTurns = turns(fs.readFileSync(journal, 'utf8'));
  assert.notEqual(systemctl(w, 'restart', w.unit).status, 0, 'the restart fails');
  assert.equal(state(w), 'failed');
  assert.equal(turns(fs.readFileSync(journal, 'utf8')), hostTurns, 'the Host did not run');
  assert.match(fs.readFileSync(journal, 'utf8'), /not every local check is green: template\.memory\.dna/u);
  fs.writeFileSync(dna, before);
  assert.equal(systemctl(w, 'restart', w.unit).status, 0, 'green again: the restart runs the Host');
  assert.equal(turns(fs.readFileSync(journal, 'utf8')), hostTurns + 1);
  // verify --local itself: no inputs, no engine. It needs only the deployed build and the pack.
  const local = ok(run(w, 'verify', '--local'), 'verify --local');
  assert.equal(local.local_only, true);
  assert.deepEqual(local.checks.filter(check => check.name.startsWith('input.') || check.name === 'engine.prepared'), []);
  // An identity changed in the pack: red as well.
  spawnSync('git', ['-C', w.paths.pack, 'config', '--local', 'user.name', 'Another Agent']);
  assert.equal(run(w, 'verify', '--local').status, 3);
  assert.equal(run(w, 'plan', '--local').receipt.core.error_code, 'E_CONTRACT', '--local belongs to verify');
});

test('P1-3: verify is red for near-miss policy and Memory type members', () => {
  const w = started('membership');
  systemctl(w, 'stop', w.unit);
  for (const [file, from, to] of [['meta/extraction-plan.md', 'Memory, Protocol', 'NotMemory, Protocol'], ['meta/purpose.md', 'core/, notes/', 'archive-core/, archive-notes/']]) {
    const full = path.join(w.paths.pack, file), before = fs.readFileSync(full, 'utf8');
    fs.writeFileSync(full, before.replace(from, to));
    const result = run(w, 'verify');
    assert.equal(result.status, 3, file);
    assert.deepEqual(red(result), [file === 'meta/purpose.md' ? 'template.memory.policy' : 'template.memory.extraction_plan.memory_type']);
    fs.writeFileSync(full, before);
  }
});

test('P1-4: no refusal echoes an unchecked key or value, on stdout or in the receipt file', () => {
  const w = make('echo');
  const marker = 'sk-ant-' + 'dummyreviewmarker'.repeat(3);
  for (const [label, text] of [['yaml', marker + ': x\n' + marker + ': y\n'], ['json', '{"' + marker + '":1,"' + marker + '":2}'],
    ['unknown', fs.readFileSync(w.decl, 'utf8') + 'zz' + 'dummyreviewmarker'.repeat(3) + ': 1\n'], ['number', 'a: 1.5' + 'dummyreviewmarker'.repeat(2) + '\n']]) {
    const decl = path.join(w.scratch, label + '.decl'), receipt = path.join(w.scratch, label + '.receipt');
    fs.writeFileSync(decl, text);
    const result = kitchen(w, NODE, ['plan', '--decl', decl, '--receipt', receipt], { driver: DRIVER });
    assert.equal(result.status, 2, label);
    assert.doesNotMatch(result.stdout, /dummyreviewmarker/u, label);
    assert.doesNotMatch(fs.readFileSync(receipt, 'utf8'), /dummyreviewmarker/u, label);
  }
  // A pack whose Git configuration holds an unexpected key: the key is not named.
  ok(run(w, 'prepare'), 'prepare');
  spawnSync('git', ['-C', w.paths.pack, 'config', '--local', 'credential.' + 'dummyreviewmarker' + '.helper', 'store']);
  const config = run(w, 'verify');
  assert.equal(config.status, 3);
  assert.doesNotMatch(config.stdout, /dummyreviewmarker/u);
});

test('P1-5: a recipe that binds a token-, key-, secret- or password-named environment variable is refused before the engine', () => {
  for (const [label, env] of [['token', { EXAMPLE_API_TOKEN: 'fixture-value-not-a-secret' }], ['password', { DB_PASSWORD: 'x' }], ['key', { SSH_KEY: '/x' }], ['other-server', null]]) {
    const w = make('recipe-' + label);
    redeclare(w, undefined, recipe => {
      if (env) recipe.mcpServers.memory.env = { PATH: '/usr/bin:/bin', ...env };
      else recipe.mcpServers.other = { command: '/bin/true', env: { GITHUB_TOKEN: 'not-shaped' } };
      return recipe;
    });
    for (const op of ['plan', 'prepare']) {
      const result = run(w, op);
      assert.equal(result.status, 1, label + ' ' + op);
      assert.equal(result.receipt.core.error_code, 'E_RECIPE', label + ' ' + op);
      assert.doesNotMatch(result.stdout, /EXAMPLE_API_TOKEN|DB_PASSWORD|SSH_KEY|GITHUB_TOKEN|fixture-value/u);
    }
    assert.deepEqual(fs.readdirSync(w.home), ['inputs'], label + ': nothing was written, no cook-recipe.json');
  }
  // A recipe field named as a secret with text in it is refused too; a token count is not.
  const v = make('recipe-field');
  redeclare(v, undefined, recipe => { recipe.agent.apiKey = 'abc'; return recipe; });
  assert.equal(run(v, 'plan').receipt.core.error_code, 'E_RECIPE');
});

test('P1-6 and P2: readback reads the store only with positive evidence of a stopped unit, from a checked copy, and a session it cannot open is red', () => {
  const w = started('readback');
  systemctl(w, 'stop', w.unit);
  ok(run(w, 'readback'), 'readback when stopped');
  const stateFile = path.join(w.tools, 'fake-systemd', w.unit + '.state');
  // Neither running nor stopped: red, and the store is not read.
  fs.writeFileSync(stateFile, 'maintenance\n');
  const odd = run(w, 'readback');
  assert.equal(odd.status, 3);
  assert.equal(odd.receipt.core.readback.state.status, 'not_read');
  // Refreshing is a running unit: not read.
  fs.writeFileSync(stateFile, 'refreshing\n');
  assert.equal(run(w, 'readback').receipt.core.readback.state.status, 'not_read');
  fs.writeFileSync(stateFile, 'inactive\n');
  // The unit starts while the store is copied: a service manager that says stopped once, and active from then on.
  const real = path.join(w.tools, 'systemctl'), flip = path.join(w.tools, 'systemctl-flip');
  fs.writeFileSync(flip, '#!/bin/sh\ncount="$(dirname "$0")/flip-count"\nn=$(cat "$count" 2>/dev/null || echo 0); n=$((n + 1)); echo $n >"$count"\n'
    + 'if [ "$n" -gt 6 ] && [ "$2" = show ]; then echo inactive >"$(dirname "$0")/fake-systemd/' + w.unit + '.state.flip"; case "$4" in ActiveState) echo active; exit 0 ;; SubState) echo running; exit 0 ;; MainPID) echo 4242; exit 0 ;; esac; fi\n'
    + 'exec "' + real + '" "$@"\n', { mode: 0o755 });
  // Readback must use the deployed tools, not a changed caller declaration.
  const saved = real + '-saved';
  fs.renameSync(real, saved);
  fs.writeFileSync(real, fs.readFileSync(flip, 'utf8').replace('exec "' + real + '"', 'exec "' + saved + '"'), { mode: 0o755 });
  const flipped = run(w, 'readback');
  assert.equal(flipped.status, 3);
  assert.equal(flipped.receipt.core.readback.state.status, 'failed');
  assert.match(flipped.receipt.core.checks.find(check => check.name === 'readback.copy').detail, /left the stopped state/u);
  fs.renameSync(saved, real);
  // A session store that Chronicle cannot open: red, not an empty boundary.
  const session = path.join(w.paths.store, 'sessions', 'a0b1c2d3'), kept = session + '.kept';
  fs.renameSync(session, kept);
  fs.mkdirSync(session, { mode: 0o700 });
  const lost = run(w, 'readback');
  assert.equal(lost.status, 3);
  assert.deepEqual(red(lost), ['conversation', 'template.memory.store.sessions']);
  fs.rmdirSync(session);
  fs.renameSync(kept, session);
  ok(run(w, 'readback'), 'readback again');
});

test('P1-6: the snapshot is kitchen\'s own byte copy: a link in the store is refused on the descriptor, and the copy holds none', async () => {
  const { treeInventory, snapshot } = await import('../../dist/kitchen/state.js');
  const root = path.join(SCRATCH, 'inventory');
  fs.mkdirSync(path.join(root, 'a'), { recursive: true, mode: 0o700 });
  fs.chmodSync(root, 0o700);
  fs.writeFileSync(path.join(root, 'a', 'f'), 'x', { mode: 0o644 });
  const before = treeInventory(root);
  fs.symlinkSync('/nonexistent', path.join(root, 'a', 'l'));
  assert.throws(() => treeInventory(root), error => error.code === 'E_DATA_DIR');
  fs.rmSync(path.join(root, 'a', 'l'));
  assert.equal(treeInventory(root).content, before.content);
  // Same content, another tree: the content digest is equal, the metadata digest is not.
  snapshot(root, root + '-copy', process.geteuid());
  assert.equal(treeInventory(root + '-copy').content, before.content);
  assert.notEqual(treeInventory(root + '-copy').sha256, before.sha256);
});

test('P2: start on a stopped, verified deployment starts it without cooking again', () => {
  const w = started('restart');
  systemctl(w, 'stop', w.unit);
  const builds = fs.readdirSync(path.join(w.root, 'builds'));
  const again = ok(run(w, 'start'), 'start after stop');
  assert.equal(again.first_start, false);
  assert.deepEqual(again.service_manager_start, { asked: 'start ' + w.unit, ok: true });
  assert.equal(again.engine.apply.changed, true, 'starting a stopped unit is a change');
  assert.deepEqual(again.started, [w.unit]);
  assert.equal(state(w), 'active');
  assert.deepEqual(fs.readdirSync(path.join(w.root, 'builds')), builds, 'no new build');
  // Running: start asks the service manager for nothing more.
  const calls = fs.readFileSync(path.join(w.tools, 'fake-systemd/calls.log'), 'utf8');
  ok(run(w, 'start'), 'start while running');
  assert.equal(fs.readFileSync(path.join(w.tools, 'fake-systemd/calls.log'), 'utf8').split('\n').filter(line => /^--user (?:start|restart) /u.test(line)).length,
    calls.split('\n').filter(line => /^--user (?:start|restart) /u.test(line)).length);
});

test('P2: network provenance is per build and observed; plan reads the build record', () => {
  const w = make('network');
  ok(run(w, 'prepare'), 'prepare');
  const records = path.join(w.root, 'kitchen', 'builds');
  const [record] = fs.readdirSync(records);
  const made = JSON.parse(fs.readFileSync(path.join(records, record), 'utf8'));
  assert.deepEqual({ requested: made.requested, isolated: made.isolated }, { requested: 'public', isolated: false });
  redeclare(w, text => text.replace('network: public', 'network: none'));
  const planned = run(w, 'plan');
  assert.equal(planned.status, 0);
  assert.notEqual(planned.receipt.core.request_id, made.request_id);
  assert.equal(planned.receipt.core.network.offline, false);
  assert.equal(planned.receipt.core.network.record, 'not built');
  redeclare(w, text => text.replace('network: none', 'network: public'));
  // An engine cache hit writes no record: a build without one is never relabelled by the declaration.
  fs.rmSync(records, { recursive: true });
  ok(run(w, 'prepare'), 'prepare again (cache hit)');
  assert.equal(fs.existsSync(records), false);

});

test('P2: a numbered receipt that cannot be kept fails the op; a late failure reports what it changed, and writes no secrets file', () => {
  const w = make('receipts');
  ok(run(w, 'prepare'), 'prepare');
  const folder = path.join(w.root, 'kitchen', 'receipts');
  const count = fs.readdirSync(folder).length;
  fs.chmodSync(folder, 0o500);
  try {
    const result = run(w, 'prepare');
    assert.equal(result.status, 1);
    assert.equal(result.lines, 1);
    assert.equal(result.receipt.core.error_code, 'E_RECEIPT');
    assert.equal(result.receipt.core.kept_receipt, 'not written');
    assert.equal(result.receipt.meta.exit, 1);
    assert.equal(fs.readdirSync(folder).length, count);
  } finally { fs.chmodSync(folder, 0o700); }
  // An absent seed commit, on a clean home: exit 1, and the receipt says what was made; no secrets file.
  const v = make('late');
  redeclare(v, text => text.replace('commit: ' + v.seedCommit + '}', 'commit: ' + 'a'.repeat(40) + '}'));
  const late = run(v, 'prepare');
  assert.equal(late.status, 1);
  assert.equal(late.receipt.core.error_code, 'E_STATE_SEED');
  assert.equal(late.receipt.core.changed, true);
  assert.ok(late.receipt.core.changes.length > 0);
  assert.equal(fs.existsSync(v.paths.secrets_file), false);
  assert.equal(fs.existsSync(v.paths.pack), false);
});

test('P2: the OKFy launcher is bound to its pinned bytes; the commit is recorded, not claimed', () => {
  const w = make('okfy');
  ok(run(w, 'prepare'), 'prepare');
  const green = ok(run(w, 'verify'), 'verify');
  assert.match(green.checks.find(check => check.name === 'external.memory.launcher').detail, /^launcher verified, external server commit expected but not verified: /u);
  // The script is the host's (root-owned): the declaration pins other bytes instead.
  redeclare(w, text => text.replace(sha256File(OKFY.script), 'f'.repeat(64)));
  const changed = run(w, 'verify');
  assert.equal(changed.status, 3);
  assert.deepEqual(red(changed), ['engine.prepared', 'external.memory.launcher']);
});

test('P2: verify\'s identity check is the declared identity through OKFy\'s PATH, on the CLI', () => {
  const w = make('identity');
  ok(run(w, 'prepare'), 'prepare');
  spawnSync('git', ['-C', w.paths.pack, 'config', '--local', 'user.name', 'Another Agent']);
  const result = run(w, 'verify');
  assert.equal(result.status, 3);
  assert.deepEqual(red(result), ['state.pack.git_identity', 'template.memory.git_identity']);
  assert.doesNotMatch(result.stdout, /Another Agent/u);
  spawnSync('git', ['-C', w.paths.pack, 'config', '--local', 'user.name', 'Kitchen Fixture Agent']);
  ok(run(w, 'verify'), 'verify');
  // The recipe gives the memory server a PATH with no git.
  const empty = path.join(w.scratch, 'empty-bin');
  fs.mkdirSync(empty);
  redeclare(w, undefined, recipe => { recipe.mcpServers.memory.env = { PATH: empty }; return recipe; });
  const noGit = run(w, 'verify');
  assert.ok(red(noGit).includes('template.memory.git_identity'), JSON.stringify(red(noGit)));
});

test('P1-4: no message kitchen writes is itself credential-shaped (the receipt guard would withhold it)', async () => {
  const { credential_shaped } = await import('../../dist/lock.js');
  const found = [];
  for (const leaf of fs.readdirSync('dist/kitchen').filter(name => name.endsWith('.js'))) {
    const text = fs.readFileSync(path.join('dist/kitchen', leaf), 'utf8');
    for (const match of text.matchAll(/'((?:[^'\\\n]|\\.)*)'/gu)) if (match[1].includes(' ') && credential_shaped(match[1])) found.push(leaf + ': ' + match[1]);
  }
  assert.deepEqual(found, []);
  // A provider-shaped value in the recipe is refused, and not echoed by the refusal.
  const w = make('guard');
  const recipe = w.objects['recipe.json'];
  repinRecipe(w, fs.readFileSync(recipe, 'utf8').replace('"model": null', '"model": null, "kind": "' + 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4' + '"'));
  const result = run(w, 'plan');
  assert.equal(result.receipt.core.error_code, 'E_RECIPE');
  assert.doesNotMatch(result.stdout, /ghp_/u);
});
