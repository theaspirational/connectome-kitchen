/**
 * macOS: a backup schedule of an earlier release, as launchd has it, gets the push of this one, and launchd runs it.
 *   bun test/install/backup-schedule.mjs        (after bun run build)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { backupAgent, backupUnits, renewBackups } from '../../dist/kitchen/backup.js';
import { loginDomain, nameProgram, readJob } from '../../dist/io/launchd.js';

const home = os.homedir(), work = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'backup-')), repo = path.join(work, 'memory'), remote = path.join(work, 'backup.git'), url = 'file://' + remote;
const run = (...words) => spawnSync(words[0], words.slice(1), { encoding: 'utf8' });
const git = (...words) => { const done = run('/usr/bin/git', ...words); assert.equal(done.status, 0, done.stderr); return done.stdout.trim(); };
const commit = words => git('-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', words);
const there = () => git('-C', remote, 'for-each-ref', '--format=%(refname:short)').split('\n').filter(Boolean).join(' ');
const until = (what, sure) => { for (let i = 0; !sure(); i++) { assert.ok(i < 150, 'not in 30 seconds: ' + what); Bun.sleepSync(200); } };
git('init', '-q', '-b', 'main', repo); git('init', '-q', '--bare', '-b', 'main', remote); git('-C', repo, 'remote', 'add', 'origin', url); commit('one');
const decl = { home, tools: { git: '/usr/bin/git', systemctl: '/bin/launchctl' }, paths: { root: path.join(work, 'root'), unit_dir: work, data_dir: path.join(work, 'data'), state: work }, state: { memory: { kind: 'git' } } };
fs.mkdirSync(decl.paths.root);
const program = path.join(decl.paths.root, 'Connectome memory backup'), MAIN_ALONE = [['refs/heads/main:refs/heads/main']];
const { name } = backupUnits(repo, '', '/usr/bin/git'), agents = path.join(home, 'Library/LaunchAgents'), plist = path.join(agents, name + '.plist'), target = loginDomain() + '/' + name;
const job = () => readJob(run('/bin/launchctl', 'print', target).stdout ?? '');
fs.mkdirSync(agents, { recursive: true });
try {
  for (const [release, first] of [['rc.5', null], ['rc.6', program]]) {
    const branch = 'memory-' + release.replace('.', '-');
    if (first) nameProgram(first);
    fs.writeFileSync(plist, backupAgent(home, repo, url, '/usr/bin/git', first, MAIN_ALONE).text, { mode: 0o600 });
    git('-C', repo, 'branch', branch); commit(release);
    assert.equal(run('/bin/launchctl', 'bootstrap', loginDomain(), plist).status, 0, release);
    until('the push of ' + release, () => git('-C', remote, 'for-each-ref', '--format=%(objectname)', 'refs/heads/main') === git('-C', repo, 'rev-parse', 'main'));
    assert.ok(!there().includes(branch), 'main alone before');
    assert.deepEqual(renewBackups(decl), [name], release);
    assert.equal(fs.readFileSync(plist, 'utf8'), backupAgent(home, repo, url, '/usr/bin/git', program).text);
    until('the memory of the other conversation, with ' + release, () => there().includes(branch));
    until('the end of the push', () => job()?.end === '0');
    assert.deepEqual(renewBackups(decl), [], 'once');
    run('/bin/launchctl', 'bootout', target); until('its end', () => job() === null);
  }
  console.log('backup schedule ok:', there());
} finally {
  run('/bin/launchctl', 'bootout', target);
  for (const file of [plist, path.join(home, 'Library/Logs', name + '.log')]) fs.rmSync(file, { force: true });
  fs.rmSync(work, { recursive: true });
}
