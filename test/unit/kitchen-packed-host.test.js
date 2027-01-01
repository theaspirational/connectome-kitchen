// A build of the Host of the template's own: which one is newer, how a template pins it, and the backup after the memory went back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backupUnits, rejoinBackup } from '../../dist/kitchen/backup.js';
import { isNewer } from '../../dist/kitchen/packed-host.js';
import { memoryPlaces } from '../../dist/kitchen/session-memory.js';

test('a build is newer by its number, not by its letters, and the release that npm has is newer than every build of it', () => {
  const order = ['0.32.0', '0.33.0-memory.2', '0.33.0-memory.9', '0.33.0-memory.10', '0.33.0', '0.34.0-memory.1'];
  order.forEach((a, i) => order.forEach((b, j) => assert.equal(isNewer(a, b), i > j, a + ' ' + b)));
});

const git = (dir, ...args) => { const done = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { encoding: 'utf8' }); assert.equal(done.status, 0, args.join(' ') + ': ' + done.stderr); return done.stdout.trim(); };
const commit = (dir, name) => { fs.writeFileSync(path.join(dir, name + '.md'), name + '\n'); git(dir, 'add', name + '.md'); git(dir, 'commit', '-qm', name); return git(dir, 'rev-parse', 'HEAD'); };

/** A memory that went back to `first`, with what was written since aside, and a backup that has some or all of that. */
function world(t, { scheduled = true, sent = 'all' } = {}) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kitchen-backup-'))), repo = path.join(home, 'connectome/mem/memory'), remote = path.join(home, 'backup.git'), units = path.join(home, 'units');
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  for (const dir of [repo, units]) fs.mkdirSync(dir, { recursive: true });
  git(home, 'init', '-q', '--bare', '-b', 'main', remote); git(repo, 'init', '-q', '-b', 'main');
  const first = commit(repo, 'first'), aside = path.join(repo, '.connectome-update/set-aside/0001');
  fs.mkdirSync(path.dirname(aside), { recursive: true });
  spawnSync('cp', ['-a', repo + '/.git', home + '/then']);
  const half = commit(repo, 'second'), last = commit(repo, 'third');
  git(repo, 'branch', 'memory-side'); git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-q', remote, (sent === 'all' ? last : half) + ':refs/heads/main', 'memory-side');
  fs.mkdirSync(aside); fs.renameSync(path.join(repo, '.git'), path.join(aside, '.git')); fs.renameSync(home + '/then', path.join(repo, '.git')); git(repo, 'reset', '-q', '--hard');
  const decl = { home, tools: { git: '/usr/bin/git', systemctl: '/bin/false' }, paths: { data_dir: path.join(home, 'connectome/mem/conversation'), unit_dir: units, root: path.join(home, 'connectome/mem/system') }, state: { memory: { kind: 'git' } } };
  if (scheduled) { const { name } = backupUnits(repo, '', '/usr/bin/git'); fs.mkdirSync(path.join(home, 'Library/LaunchAgents'), { recursive: true }); for (const file of [path.join(units, name + '.timer'), path.join(home, 'Library/LaunchAgents', name + '.plist')]) fs.writeFileSync(file, ''); }
  const at = ref => spawnSync('git', ['-C', remote, 'rev-parse', '-q', '--verify', ref], { encoding: 'utf8' }).stdout.trim();
  return { decl, repo, remote, aside, first, half, last, at };
}

test('after the memory went back its backup goes on from there, and keeps under another name what was written since', t => {
  for (const sent of ['all', 'half']) {
    const { decl, repo, aside, first, last, at } = world(t, { sent });
    const told = rejoinBackup(decl, repo, '0001');
    assert.equal(told.length, 2); assert.ok(told[0].endsWith(aside)); assert.match(told[1], /goes on from the memory as it is now/u);
    assert.deepEqual([at('main'), at('set-aside/0001/main'), at('memory-side')], [first, last, last]);
    // The address came with the newer memory: it is there again, and the next push goes through.
    const next = commit(repo, 'next');
    git(repo, 'push', '-q', 'origin', 'main'); assert.equal(at('main'), next);
    assert.deepEqual(rejoinBackup(decl, repo), [], 'done once');
  }
});

test('a backup that has something else, one that cannot be reached, and a memory with no schedule are left alone', t => {
  const other = world(t), clone = path.join(other.decl.home, 'clone');
  git(other.decl.home, 'clone', '-q', other.remote, clone); const theirs = commit(clone, 'theirs'); git(clone, 'push', '-q', 'origin', 'main');
  rejoinBackup(other.decl, other.repo, '0001'); assert.equal(other.at('main'), theirs);
  const away = world(t); fs.renameSync(away.remote, away.remote + '.away');
  assert.match(rejoinBackup(away.decl, away.repo, '0001')[1], /connectome remote .* when .* can be reached/u);
  const none = world(t, { scheduled: false });
  assert.equal(rejoinBackup(none.decl, none.repo, '0001').length, 1); assert.equal(none.at('main'), none.last); assert.deepEqual(rejoinBackup(none.decl, none.repo), []);
});
