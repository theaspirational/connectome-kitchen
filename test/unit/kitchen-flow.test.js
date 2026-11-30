// Kitchen slice 1 on a clean world: declaration -> plan -> prepare -> verify -> start -> stop -> readback, and the
// refusals of each step. The CLI runs as a fresh process with a login's environment only, through
// test/kitchen/driver.mjs (the corpus adapter seam and host model; see there). Cook, Bun, the Host, OKFy, Chronicle and
// the service manager are the stand-ins of test/kitchen/world.mjs. scripts/kitchen-e2e.mjs runs the same chain on
// dist/kitchen-0.1.0.mjs itself with a real cook bundle and a real Chronicle.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { privateScratch, world, kitchen, PACK_FILES, git, repinRecipe } from '../kitchen/world.mjs';

const SCRATCH = privateScratch('flow');
const DRIVER = path.resolve('test/kitchen/driver.mjs');
const NODE = process.execPath;
const ACCOUNT = os.userInfo().username;
test.after(() => fs.rmSync(SCRATCH, { recursive: true, force: true }));

// This marker is not credential-shaped; it must reach no file, receipt or log.
const CANARY = 'fixture-only: caller environment marker';
const make = (label, options = {}) => world({ scratch: path.join(SCRATCH, label), node: NODE, account: ACCOUNT, ...options });
const run = (w, ...argv) => kitchen(w, NODE, [...argv, '--decl', w.decl], { driver: DRIVER, extraEnv: { ANTHROPIC_API_KEY: CANARY } });
function ok(result, op) {
  assert.equal(result.lines, 1, op + ': one stdout line');
  assert.equal(result.stderr, '', op + ': nothing on stderr');
  assert.equal(result.receipt.contract, 'connectome.kitchen-cli/v1');
  assert.equal(result.status, 0, op + ': ' + JSON.stringify(result.receipt.core).slice(0, 1500));
  return result.receipt.core;
}
/** Every entry under a directory: type, mode, size, mtime and content digest. */
function inventory(root) {
  const rows = [];
  const walk = relative => {
    const full = path.join(root, relative), info = fs.lstatSync(full, { bigint: true });
    rows.push([relative, info.mode, info.size, info.mtimeNs, info.ino, info.isFile() ? fs.readFileSync(full).toString('base64') : ''].join(' '));
    if (info.isDirectory()) for (const leaf of fs.readdirSync(full).sort()) walk(path.join(relative, leaf));
  };
  walk('.');
  return rows.join('\n');
}
function files(root) {
  const found = [];
  const walk = dir => { for (const leaf of fs.readdirSync(dir)) { const full = path.join(dir, leaf), info = fs.lstatSync(full); if (info.isDirectory()) walk(full); else if (info.isFile()) found.push(full); } };
  walk(root);
  return found;
}
const stop = w => spawnSync(path.join(w.tools, 'systemctl'), ['--user', 'stop', w.unit]);

test('a declaration goes through plan, prepare, verify, a mock start and readback, with no token anywhere', () => {
  const w = make('chain');
  assert.equal(fs.existsSync(path.join(w.home, '.gitconfig')), false, 'the premise: no ~/.gitconfig');
  const plan = ok(run(w, 'plan'), 'plan');
  assert.equal(fs.readdirSync(w.home).length, 1, 'plan writes nothing');
  assert.match(plan.request_id, /^[0-9a-f]{64}$/u);
  assert.equal(plan.state.find(row => row.key === 'pack').would, 'create');
  assert.deepEqual(plan.network, { declared: 'public', made_with: null, isolated: null, built: false, record: 'not built', offline: false, label: 'first build may fetch public dependencies from their registries (B26); it is not an offline build' });

  const prepare = ok(run(w, 'prepare'), 'prepare');
  assert.equal(prepare.request_id, plan.request_id, 'plan names the build prepare makes');
  assert.equal(prepare.changed, true);
  assert.deepEqual(prepare.state.find(row => row.key === 'pack'), { key: 'pack', kind: 'git', path: w.paths.pack,
    created: true, recovery: { recovered: 0, uncertain: 0 } });
  assert.equal(plan.state.find(row => row.key === 'pack').seed_commit, w.seedCommit);
  assert.equal(prepare.network.made_with, 'public');
  assert.equal(prepare.network.offline, false);
  assert.equal(git(['-C', w.paths.pack, 'config', '--local', 'user.email']), 'kitchen-e2e@example.invalid', 'the declared identity is in the new pack\'s .git/config');
  assert.equal(git(['-C', w.paths.pack, 'rev-parse', 'HEAD']), w.seedCommit);
  assert.equal(git(['-C', w.paths.pack, 'for-each-ref', '--format=%(refname)']), 'refs/heads/main', 'no seed refs, no remote');
  assert.equal(fs.existsSync(path.join(w.home, '.gitconfig')), false, 'nothing global was written');
  assert.equal(fs.statSync(w.paths.store).mode & 0o777, 0o700);
  assert.equal(fs.readFileSync(w.paths.secrets_file, 'utf8'), '{}\n');

  const verify = ok(run(w, 'verify'), 'verify');
  const names = verify.checks.map(check => check.name);
  for (const name of ['template.memory.dna', 'template.memory.policy', 'template.memory.extraction_plan.memory_type', 'template.memory.git_identity', 'host.linger', 'engine.prepared'])
    assert.ok(names.includes(name), name);
  assert.ok(verify.checks.every(check => check.ok));

  const start = ok(run(w, 'start'), 'start');
  assert.equal(start.first_start, true);
  assert.equal(start.changed, true);
  assert.equal(fs.readlinkSync(path.join(w.root, 'current')), start.build_dir);
  const calls = fs.readFileSync(path.join(w.tools, 'fake-systemd/calls.log'), 'utf8').trim().split('\n');
  const shown = ['DropInPaths', 'ExecStartPre', 'NeedDaemonReload'].map(property => '--user show -p ' + property + ' --value ' + w.unit);
  // The engine's restart runs only after the manager, reloaded, shows the local check taken up.
  const state = '--user show -p ActiveState,SubState,MainPID,UnitFileState,LoadState,FragmentPath,DropInPaths,EnvironmentFiles,NeedDaemonReload --all ' + w.unit;
  assert.deepEqual(calls, ['--user daemon-reload', ...shown, state, '--user restart ' + w.unit, '--user is-active --quiet ' + w.unit, state, ...shown],
    'the local check is confirmed taken up between the engine\'s daemon-reload and its restart, and once more after');

  // Running: readback reports, and does not open or copy the store.
  const busy = ok(run(w, 'readback'), 'readback while running');
  assert.equal(busy.readback.state.status, 'not_read');

  stop(w);
  const liveBefore = inventory(w.paths.store);
  const back = ok(run(w, 'readback'), 'readback');
  assert.equal(inventory(w.paths.store), liveBefore, 'the live store is not touched: not opened (the fake Chronicle writes on open), not copied over');
  assert.equal(back.readback.state.status, 'ok');
  assert.equal(back.readback.milestone.status, 'unsupported');
  assert.deepEqual(back.readback.state.template, {
    sessionCount: 1, loggedReviewSlots: 1, loggedVersion: 3, loggedDnaSha256: w.dna, loggedAnchor: 0,
    loggedReviewedThroughSequence: 0, activeGen: 0, activeTag: 'gen.0', activeGitCommit: null, activeThrough: 0,
    pendingGen: null, packDnaSha256: w.dna,
  });
  assert.equal(JSON.parse(fs.readFileSync(path.join(w.paths.store, 'sessions/a0b1c2d3/fake-chronicle.json'), 'utf8')).opens, 1, 'opened once, by the mock host only');
  assert.deepEqual(fs.readdirSync(path.join(w.root, 'kitchen')).filter(leaf => leaf.startsWith('readback-')), [], 'the copy is removed');

  // Run twice: nothing to do.
  const again = ok(run(w, 'prepare'), 'prepare again');
  assert.equal(again.changed, false);
  assert.equal(again.state.find(row => row.key === 'pack').created, false);
  ok(run(w, 'verify'), 'verify again');

  // No token anywhere: not in any file the world holds, nor in any receipt.
  for (const file of files(w.scratch)) assert.ok(!fs.readFileSync(file).includes(CANARY), file);
  const receipts = fs.readdirSync(path.join(w.root, 'kitchen/receipts'));
  assert.deepEqual(receipts, ['001-prepare.json', '002-start.json', '003-prepare.json']);
});

test('prepare refuses an existing pack, an empty directory included, and never writes it', () => {
  const w = make('occupied');
  fs.mkdirSync(w.paths.pack, { recursive: true, mode: 0o755 });
  const empty = run(w, 'prepare');
  assert.equal(empty.status, 1);
  assert.equal(empty.receipt.core.error_code, 'E_STATE_EXISTS');
  assert.deepEqual(fs.readdirSync(w.paths.pack), [], 'the empty directory stays empty');
  assert.equal(fs.existsSync(w.root), false, 'refused before the first write: no root, lock, log or receipt');
  assert.equal(fs.existsSync(w.paths.secrets_file), false, 'and no secrets file');
  assert.equal(fs.existsSync(path.join(w.root, 'builds')), false, 'nothing was built');
  assert.deepEqual(fs.readdirSync(path.dirname(w.paths.pack)), ['pack'], 'no temporary clone is left');

  // An existing pack: a clone of the seed, at its seed commit, with an identity. Not adopted, not checked out, not reset.
  fs.rmSync(w.paths.pack, { recursive: true });
  git(['clone', '--quiet', w.objects['memory-seed.bundle'], w.paths.pack]);
  git(['-C', w.paths.pack, 'config', 'user.name', 'Existing'], '/');
  git(['-C', w.paths.pack, 'config', 'user.email', 'existing@example.invalid'], '/');
  const before = inventory(w.paths.pack);
  const existing = run(w, 'prepare');
  assert.equal(existing.status, 1);
  assert.equal(existing.receipt.core.error_code, 'E_STATE_EXISTS');
  assert.equal(inventory(w.paths.pack), before, 'the existing pack is byte for byte as it was');
  // A dangling link is occupied too.
  // And a pack path under a group-writable directory is refused before anything is written.
  const loose = make('loose');
  fs.mkdirSync(path.dirname(loose.paths.pack), { recursive: true, mode: 0o755 });
  fs.chmodSync(path.dirname(loose.paths.pack), 0o775);
  const writable = run(loose, 'prepare');
  assert.equal(writable.receipt.core.error_code, 'E_HOST_PREREQ');
  assert.deepEqual(fs.readdirSync(path.dirname(loose.paths.pack)), []);
  assert.equal(fs.existsSync(loose.root), false, 'nothing was written');
  fs.rmSync(w.paths.pack, { recursive: true });
  fs.symlinkSync('/nonexistent', w.paths.pack);
  assert.equal(run(w, 'prepare').receipt.core.error_code, 'E_STATE_EXISTS');
});

test('a seed pack whose DNA, policy or Memory type is wrong is refused, and nothing is left at the pack path', () => {
  const cases = [
    ['dna', { packFiles: { ...PACK_FILES, 'dna/20-disclosure.md': 'Changed.\n' } }, 'template.memory.dna'],
    ['policy', { packFiles: { ...PACK_FILES, 'meta/purpose.md': '---\nwrite_policy: proposals\ndirect:\n  prefixes: [core/]\n---\n' } }, 'template.memory.policy'],
    ['memory-type', { packFiles: { ...PACK_FILES, 'meta/extraction-plan.md': '---\ntypes: [Protocol]\n---\n' } }, 'template.memory.extraction_plan.memory_type'],
  ];
  for (const [label, options, code] of cases) {
    const w = make('seed-' + label, options);
    const result = run(w, 'prepare');
    assert.equal(result.status, 1, label);
    assert.equal(result.receipt.core.error_code, 'E_STATE_CHECK', label);
    assert.ok(result.receipt.core.checks.some(check => check.name === code && !check.ok));
    assert.equal(fs.existsSync(w.paths.pack), false, label + ': nothing at the pack path');
    assert.equal(fs.existsSync(w.paths.state), false, label + ': no temporary clone is left');
    assert.match(result.receipt.core.msg, new RegExp(code.replaceAll('.', '\\.')));
    for (const file of [w.paths.store, w.paths.secrets_file, path.join(w.root, 'builds'),
      ...['releases', 'recipes', 'receipts'].map(leaf => path.join(w.root, 'kitchen', leaf))])
      assert.equal(fs.existsSync(file), false, label + ': not published: ' + file);
  }
});

test('verify checks before any model call, and start refuses on anything that is not green', () => {
  const w = make('gate');
  const early = run(w, 'start');
  assert.equal(early.status, 1);
  assert.equal(early.receipt.core.error_code, 'E_NOT_PREPARED');
  ok(run(w, 'prepare'), 'prepare');

  // Verify checks linger; prepare fixes it with the fixture sudo, even for mock.
  fs.writeFileSync(path.join(w.tools, 'linger'), 'no\n');
  const lingerless = run(w, 'verify');
  assert.equal(lingerless.status, 3);
  assert.deepEqual(lingerless.receipt.core.checks.filter(check => !check.ok).map(check => check.name), ['host.linger']);
  assert.equal(run(w, 'start').status, 3, 'start refuses while linger is off');
  const planned = ok(run(w, 'plan'), 'plan without linger');
  const sudo = path.join(w.tools, 'sudo'), log = sudo + '.calls';
  const command = [sudo, '-n', path.join(w.tools, 'loginctl'), 'enable-linger', ACCOUNT];
  assert.deepEqual(planned.linger, { state: 'no', step: { op: 'prepare', command, run: 'when prepare preflight is green' } });
  assert.equal(fs.existsSync(log), false);
  const recorded = ok(run(w, 'prepare'), 'prepare without linger');
  assert.deepEqual(recorded.linger, { state_before: 'no', command, ran: true, state_after: 'yes' });
  assert.equal(fs.readFileSync(path.join(w.tools, 'linger'), 'utf8'), 'yes\n');
  assert.equal(fs.readFileSync(log, 'utf8').trim(), command.slice(1).join(' '));
  assert.deepEqual(ok(run(w, 'plan'), 'plan with linger').linger, { state: 'yes', step: null });

  // Remove the pack's identity: there is no ~/.gitconfig, so OKFy's commits would fail. verify is red, start installs nothing.
  git(['-C', w.paths.pack, 'config', '--local', '--unset', 'user.name']);
  const red = run(w, 'verify');
  assert.equal(red.status, 3);
  assert.deepEqual(red.receipt.core.checks.filter(check => !check.ok).map(check => check.name), ['state.pack.git_identity', 'template.memory.git_identity']);
  const refused = run(w, 'start');
  assert.equal(refused.status, 3);
  assert.equal(refused.receipt.core.first_code, 'E_STATE_CHECK');
  assert.equal(fs.existsSync(path.join(w.root, 'current')), false);
  assert.equal(fs.existsSync(path.join(w.paths.unit_dir, w.unit)), false);
  assert.equal(fs.existsSync(path.join(w.tools, 'fake-systemd/calls.log')), false, 'the service manager was not asked to do anything');

  // A changed DNA file after prepare: red too.
  git(['-C', w.paths.pack, 'config', '--local', 'user.name', 'Kitchen Fixture Agent']);
  fs.appendFileSync(path.join(w.paths.pack, 'dna/20-disclosure.md'), 'tampered\n');
  const badDna = run(w, 'verify');
  assert.equal(badDna.status, 3);
  assert.deepEqual(badDna.receipt.core.checks.filter(check => !check.ok).map(check => check.name), ['template.memory.dna']);
  const blocked = run(w, 'start');
  assert.equal(blocked.status, 3);
  assert.deepEqual(blocked.receipt.core.checks.filter(check => !check.ok).map(check => check.name), ['template.memory.dna']);
  assert.equal(fs.existsSync(path.join(w.root, 'current')), false);
  assert.equal(fs.existsSync(path.join(w.tools, 'fake-systemd/calls.log')), false);
});

test('an input that is not the pinned bytes is refused before the engine reads anything', () => {
  const w = make('digest');
  const file = w.objects['membrane.tgz'];
  fs.chmodSync(file, 0o600);
  fs.appendFileSync(file, 'x');
  fs.chmodSync(file, 0o400);
  for (const op of ['plan', 'prepare']) {
    const result = run(w, op);
    assert.equal(result.status, 1);
    assert.equal(result.receipt.core.error_code, 'E_INPUT_DIGEST');
  }
  assert.deepEqual(fs.readdirSync(w.home), ['inputs'], 'nothing was written');
});

test('an offline build is called offline only where it is enforced', () => {
  const w = make('offline', { network: 'none' });
  const isolated = spawnSync('/usr/bin/unshare', ['--map-current-user', '--net', '--', '/bin/true']).status === 0;
  const result = run(w, 'prepare');
  if (isolated) {
    assert.equal(result.status, 0);
    assert.equal(result.receipt.core.network.offline, true);
  } else {
    assert.equal(result.status, 1);
    assert.equal(result.receipt.core.error_code, 'E_OFFLINE');
    assert.deepEqual(fs.readdirSync(w.home), ['inputs'], 'nothing was written');
  }
});

test('the declaration must be for this account; inherited HOME is ignored', () => {
  const w = make('account');
  ok(kitchen(w, NODE, ['plan', '--decl', w.decl], { driver: DRIVER, extraEnv: { HOME: '/dev/null' } }), 'plan');
  fs.writeFileSync(w.decl, fs.readFileSync(w.decl, 'utf8').replace('user: ' + ACCOUNT, 'user: other-fixture-account'));
  assert.equal(run(w, 'plan').receipt.core.error_code, 'E_DECL');
});

test('linger only after prepare preflight; failed sudo refuses without publishing', () => {
  const w = make('linger');
  const sudo = path.join(w.tools, 'sudo');
  fs.writeFileSync(sudo, '#!/bin/sh\ntouch "$0.called"\nexit 1\n', { mode: 0o755 });
  fs.writeFileSync(path.join(w.tools, 'linger'), 'no\n');
  const object = w.objects['recipe.json'];
  fs.chmodSync(object, 0o600);
  assert.equal(run(w, 'prepare').receipt.core.error_code, 'E_INPUT_DIGEST');
  assert.equal(fs.existsSync(sudo + '.called'), false);
  fs.chmodSync(object, 0o400);
  const failure = run(w, 'prepare');
  assert.equal(failure.status, 2);
  assert.equal(failure.receipt.core.error_code, 'E_SUDO');
  assert.equal(fs.existsSync(sudo + '.called'), true);
  assert.equal(fs.existsSync(w.root), false);
});

test('git.name and git.email are required, and go into the new pack only, never the environment\'s config', () => {
  const none = make('no-identity', { gitIdentity: null });
  for (const op of ['plan', 'prepare']) {
    const refused = run(none, op);
    assert.equal(refused.status, 2, op);
    assert.equal(refused.receipt.core.error_code, 'E_DECL');
    assert.match(refused.receipt.core.msg, /git: required/u);
  }
  assert.deepEqual(fs.readdirSync(none.home), ['inputs'], 'nothing was written');
  // An identity in the account's own ~/.gitconfig does not replace the declared one, and is left byte for byte.
  const w = make('home-identity');
  const home = '[user]\n\tname = Home User\n\temail = home@example.invalid\n';
  fs.writeFileSync(path.join(w.home, '.gitconfig'), home);
  const prepared = ok(run(w, 'prepare'), 'prepare');
  assert.ok(prepared.checks.some(check => check.name === 'template.memory.git_identity' && check.ok));
  assert.equal(git(['-C', w.paths.pack, 'config', '--local', 'user.email']), 'kitchen-e2e@example.invalid');
  assert.equal(fs.readFileSync(path.join(w.home, '.gitconfig'), 'utf8'), home);
  assert.deepEqual(fs.readdirSync(w.home).sort(), ['.config', '.gitconfig', '.local', 'inputs']);
});

test('review fixes: a linked store, a token in the recipe, a non-empty mock secrets file, a lost nonce, an unwritable --receipt, a changed network', () => {
  const w = make('fixes');
  ok(run(w, 'prepare'), 'prepare');
  ok(run(w, 'start'), 'start');
  stop(w);
  // The store is a link to elsewhere: readback reads nothing and says why.
  const real = w.paths.store + '.real';
  fs.renameSync(w.paths.store, real);
  fs.symlinkSync(real, w.paths.store);
  const linked = run(w, 'readback');
  assert.equal(linked.status, 3);
  assert.equal(linked.receipt.core.readback.state.status, 'failed');
  assert.match(linked.receipt.core.checks.find(check => check.name === 'readback.copy').detail, /not a real directory/u);
  assert.ok(linked.receipt.core.checks.some(check => check.name === 'readback.copy' && !check.ok));
  fs.rmSync(w.paths.store); fs.renameSync(real, w.paths.store);
  // A link inside the store: not copied, not read.
  fs.symlinkSync('/nonexistent', path.join(w.paths.store, 'sessions', 'a0b1c2d3', 'link'));
  assert.match(run(w, 'readback').receipt.core.checks.find(check => check.name === 'readback.copy').detail, /symbolic link/u);
  fs.rmSync(path.join(w.paths.store, 'sessions', 'a0b1c2d3', 'link'));
  ok(run(w, 'readback'), 'readback after the link is gone');
  // A non-empty secrets file in mock mode is red, and names nothing.
  fs.writeFileSync(w.paths.secrets_file, '{"' + 'ANTHROPIC_API_KEY": "x"}\n');
  const secrets = run(w, 'verify');
  assert.equal(secrets.status, 3);
  assert.doesNotMatch(secrets.stdout, /ANTHROPIC_API_KEY/u);
  fs.writeFileSync(w.paths.secrets_file, '{}\n');
  // --receipt that cannot be written: exit 1, and the receipt says 1.
  const lost = kitchen(w, NODE, ['verify', '--decl', w.decl, '--receipt', path.join(w.scratch, 'missing-dir', 'r.json')], { driver: DRIVER });
  assert.equal(lost.status, 1);
  assert.equal(lost.receipt.meta.exit, 1);
  assert.equal(lost.receipt.core.receipt_file, 'not written');
  // The declaration now says build.network: none for a build made with public: not called offline.
  fs.writeFileSync(w.decl, fs.readFileSync(w.decl, 'utf8').replace('network: public', 'network: none'));
  const offline = run(w, 'verify');
  assert.equal(offline.status, 3);
  // The network choice is in the candidate policy, not in the deployed unit locator.
  assert.deepEqual(offline.receipt.core.checks.filter(check => !check.ok).map(check => check.name), ['engine.prepared', 'build.network']);
  assert.equal(offline.receipt.core.network.offline, false);
  assert.equal(ok(run(w, 'verify', '--local'), 'deployed local check').ok, true);
  fs.writeFileSync(w.decl, fs.readFileSync(w.decl, 'utf8').replace('network: none', 'network: public'));
  // The nonce in the pack's .git is gone: the pack is no longer known as this kitchen's, and prepare refuses it.
  fs.rmSync(path.join(w.paths.pack, '.git', 'kitchen-origin'));
  assert.equal(run(w, 'prepare').receipt.core.error_code, 'E_STATE_EXISTS');
});

test('review fixes: a recipe with a credential-shaped value is refused before anything is written', () => {
  const w = make('recipe-token');
  const recipe = JSON.parse(fs.readFileSync(w.objects['recipe.json'], 'utf8'));
  recipe.mcpServers.memory.env = { GITHUB_TOKEN: 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8' };
  repinRecipe(w, JSON.stringify(recipe));
  const result = run(w, 'prepare');
  assert.equal(result.status, 1);
  assert.equal(result.receipt.core.error_code, 'E_RECIPE');
  assert.doesNotMatch(result.stdout, /ghp_/u);
  assert.deepEqual(fs.readdirSync(w.home), ['inputs']);
});
