import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { privateScratch, world, kitchen, BUNDLE_CLI } from '../kitchen/world.mjs';
import { load } from '../../dist/kitchen/ops.js';
import { remote, remoteAddress } from '../../dist/kitchen/remote.js';

const github = 'github.com';
const scratch = privateScratch('foreground');
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
function agent(label, plain) {
  const w = world({
    scratch: path.join(scratch, label),
    node: process.execPath,
    account: os.userInfo().username,
    plain,
  });
  fs.appendFileSync(w.decl, '\nlaunch: tui\n');
  for (const name of ['loginctl', 'sudo', 'systemctl']) fs.unlinkSync(path.join(w.tools, name));
  return w;
}
function execute(w, cmd, expected = 0) {
  const result = kitchen(w, process.execPath, [cmd, '--decl', w.decl], {
    driver: path.resolve('test/kitchen/driver.mjs'),
  });
  assert.equal(result.status, expected, JSON.stringify(result.receipt?.core ?? result.stderr).slice(0, 1200));
  return result.receipt.core;
}

test('TUI plan, prepare, verify and chat need no manager, use the terminal and do not activate a unit', () => {
  const w = agent('local', true);
  execute(w, 'plan');
  const prepared = execute(w, 'prepare');
  execute(w, 'verify');
  assert.equal(execute(w, 'start', 2).error_code, 'E_CONTRACT');
  assert.equal(execute(w, 'chat', 2).error_code, 'E_CONTRACT');
  const file = path.join(prepared.build_dir, 'run.sh');
  fs.writeFileSync(
    file,
    'set -eu\ntest -t 0 && test -t 1 && test -t 2 || exit 5\ntest "$#" -eq 0\ntest -z "${INHERITED_TEST-}"\necho "CHAT_OK $DATA_DIR"\n',
  );
  const interactive = () =>
    spawnSync('script', ['-qec', [process.execPath, BUNDLE_CLI, 'chat', '--decl', w.decl].join(' '), '/dev/null'], {
      env: { PATH: '/usr/bin:/bin', INHERITED_TEST: 'hidden' },
      input: '',
      encoding: 'utf8',
      timeout: 20000,
    });
  const result = interactive();
  assert.equal(result.status, 0, result.stdout);
  assert.ok(result.stdout.includes('CHAT_OK ' + w.paths.store));
  assert.equal(fs.existsSync(path.join(w.root, 'current')), false);
  assert.equal(fs.existsSync(path.join(w.paths.unit_dir, w.unit)), false);
  fs.mkdirSync(w.paths.unit_dir, { recursive: true });
  fs.writeFileSync(path.join(w.paths.unit_dir, w.unit), '');
  assert.match(interactive().stdout, /E_UNIT_CONFLICT/u);
});

test('remote accepts GitHub shortcuts and safe full URLs and rejects inline credentials', () => {
  assert.equal(remoteAddress('team/notes'), 'git@' + github + ':team/notes.git');
  for (const url of [
    'https://example.invalid/group/notes.git',
    'ssh://git@example.invalid:2222/group/notes',
    'git@example.invalid:team/notes.git',
  ])
    assert.equal(remoteAddress(url), url);
  for (const url of [
    'https://me:password@example.invalid/x/y',
    'https://me@example.invalid/x/y',
    '/tmp/backup',
    '-v',
    'http://example.invalid/a/b',
    'https://example.invalid/../x',
    'team/notes?query',
    'ext::echo arg',
  ])
    assert.equal(remoteAddress(url), null);
});

test('optional remote skips, prompts again, preserves origin and never pushes', async () => {
  const w = agent('remote', false);
  execute(w, 'prepare');
  const lines = [],
    values = ['', '-v', 'owner/repo'];
  const ctx = load(w.decl);
  const ui = {
    section() {},
    failure() {},
    success() {},
    note: (s) => lines.push(s),
    interview: { text: async () => values.shift() },
  };
  const git = (...args) => execFileSync('git', ['-C', w.paths.pack, ...args], { encoding: 'utf8' }).trim();
  assert.equal((await remote(ctx, ui)).core.origin, 'skipped');
  assert.equal(git('remote'), '');
  assert.equal((await remote(ctx, ui)).core.origin, 'added');
  assert.ok(lines.some((line) => line.includes('push -u origin main')));
  assert.equal((await remote(ctx, ui)).core.origin, 'existing');
  assert.equal(git('remote', 'get-url', 'origin'), 'git@' + github + ':owner/repo.git');
  execute(w, 'verify');
  execute(w, 'prepare');
  assert.equal(git('branch', '-r'), '');
});
