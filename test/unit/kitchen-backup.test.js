// The scheduled backup of a memory: which branches it sends, and how a schedule of an earlier release gets the same push.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { backupAgent, backupUnits, renewBackups } from '../../dist/kitchen/backup.js';

const MAIN_ALONE = [['refs/heads/main:refs/heads/main']], GIT = '/usr/bin/git';
const git = (...args) => { const done = spawnSync(GIT, args, { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent', GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file' } }); assert.equal(done.status, 0, done.stderr); return done.stdout.trim(); };

function scene(t) {
  const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'kitchen-backup-')); t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const repo = path.join(base, 'memory'), remote = path.join(base, 'backup.git'), url = 'file://' + remote;
  git('init', '--quiet', '--initial-branch=main', repo); git('init', '--quiet', '--bare', '--initial-branch=main', remote);
  const commit = words => git('-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '--quiet', '--allow-empty', '-m', words);
  commit('one'); git('-C', repo, 'remote', 'add', 'origin', url);
  const calls = path.join(base, 'calls'), systemctl = path.join(base, 'systemctl');
  fs.writeFileSync(systemctl, '#!/bin/sh\necho "$*" >> ' + calls + '\n', { mode: 0o755 });
  const units = path.join(base, 'units'), agents = path.join(base, 'Library/LaunchAgents'); fs.mkdirSync(units); fs.mkdirSync(agents, { recursive: true });
  const decl = { home: base, tools: { git: GIT, systemctl }, paths: { root: path.join(base, 'root'), unit_dir: units, data_dir: path.join(base, 'data'), state: base }, state: { memory: { kind: 'git' } } };
  return { base, repo, remote, url, commit, units, agents, decl, calls: () => fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8') : '', there: () => git('-C', remote, 'for-each-ref', '--format=%(refname:short)').split('\n') };
}
/** The words of `ExecStart=`, as systemd reads them: a word in double quotes, or up to a space. No shell, so no pattern is expanded. */
const words = service => [...service.matchAll(/^ExecStart=(.*)$/gmu)].map(([, line]) => line.match(/"[^"]*"|\S+/gu).map(word => word.replace(/^"(.*)"$/u, '$1')));

test('main goes with every memory on a branch of its own, and no other branch; with none of those there it is no failure', t => {
  for (const how of ['systemd', 'launchd']) {
    const w = scene(t), push = () => {
      const { service } = backupUnits(w.repo, w.url, GIT), script = /<string>(umask[^]*?)<\/string>/u.exec(backupAgent(w.base, w.repo, w.url, GIT, '/x').text)[1]
        .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&#39;', "'").replaceAll('&amp;', '&');
      // A oneshot service runs its commands in turn, and ends at the first that fails.
      let done;
      for (const argv of how === 'systemd' ? words(service) : [['/bin/sh', '-c', script, 'kitchen-backup', GIT, w.repo, w.url]]) {
        done = spawnSync(argv[0], argv.slice(1), { encoding: 'utf8', cwd: w.base, env: { PATH: '/usr/bin:/bin', HOME: w.base } });
        if (done.status !== 0) break;
      }
      return done;
    };
    let done = push(); assert.equal(done.status, 0, done.stderr); assert.deepEqual(w.there(), ['main'], how);
    git('-C', w.repo, 'branch', 'memory-rollback-at-16-1'); git('-C', w.repo, 'branch', 'mine');
    git('-C', w.repo, 'checkout', '--quiet', 'memory-rollback-at-16-1'); w.commit('two');
    done = push(); assert.equal(done.status, 0, done.stderr); assert.deepEqual(w.there(), ['main', 'memory-rollback-at-16-1'], how);
    assert.equal(git('-C', w.remote, 'rev-parse', 'memory-rollback-at-16-1'), git('-C', w.repo, 'rev-parse', 'HEAD'));
    // A server that refuses one of them, and with it the whole push: the memory on main is there all the same, and the backup is red.
    fs.writeFileSync(path.join(w.remote, 'hooks/pre-receive'), '#!/bin/sh\nwhile read -r old new ref; do case $ref in refs/heads/memory-*) exit 1;; esac; done\n', { mode: 0o755 });
    w.commit('three'); git('-C', w.repo, 'checkout', '--quiet', 'main'); w.commit('four');
    done = push(); assert.notEqual(done.status, 0, how);
    assert.equal(git('-C', w.remote, 'rev-parse', 'main'), git('-C', w.repo, 'rev-parse', 'main'), how);
  }
});

test('a schedule of an earlier release gets the new push, to the same place; one changed by hand, or to another place, stays as it is', t => {
  for (const mac of [false, true]) {
    const w = scene(t); fs.mkdirSync(w.decl.paths.root); const { name } = backupUnits(w.repo, '', GIT);
    const file = mac ? path.join(w.agents, name + '.plist') : path.join(w.units, name + '.service');
    const text = (url, refs) => mac ? backupAgent(w.base, w.repo, url, GIT, path.join(w.decl.paths.root, 'Connectome memory backup'), refs).text : backupUnits(w.repo, url, GIT, refs).service;
    assert.deepEqual(renewBackups(w.decl, mac), []); // no schedule, and none is made
    assert.equal(fs.existsSync(file), false);
    for (const [other, why] of [[text(w.url, MAIN_ALONE) + '# mine\n', 'by hand'], [text('file:///elsewhere', MAIN_ALONE), 'another place'], [text(w.url), 'new already']]) {
      fs.writeFileSync(file, other, { mode: 0o600 });
      assert.deepEqual(renewBackups(w.decl, mac), [], why); assert.equal(fs.readFileSync(file, 'utf8'), other, why);
    }
    assert.equal(w.calls(), !mac ? '' : 'print gui/' + process.getuid() + '/' + name + '\nbootstrap gui/' + process.getuid() + ' ' + file + '\n'); // the new one alone, which this launchd does not have
    fs.rmSync(path.join(w.base, 'calls'), { force: true });
    fs.writeFileSync(file, text(w.url, MAIN_ALONE), { mode: 0o600 });
    assert.deepEqual(renewBackups(w.decl, mac), [name]);
    assert.equal(fs.readFileSync(file, 'utf8'), text(w.url)); assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.match(w.calls(), mac ? new RegExp('^bootout gui/\\d+/' + name + '\nprint \\S+\nbootstrap gui/\\d+ ' + file + '\n', 'u') : /^--user daemon-reload\n$/u);
    assert.deepEqual(renewBackups(w.decl, mac), []); assert.deepEqual(fs.readdirSync(path.dirname(file)), [path.basename(file)]);
  }
});

test('on a Mac: a schedule that launchd does not take goes back to what it was, and is tried again; one of rc.5 is renewed too', t => {
  const w = scene(t), { name } = backupUnits(w.repo, '', GIT), file = path.join(w.agents, name + '.plist'), program = path.join(w.decl.paths.root, 'Connectome memory backup');
  const before = backupAgent(w.base, w.repo, w.url, GIT, null, MAIN_ALONE).text, state = path.join(w.base, 'loaded'), refuse = path.join(w.base, 'refuse');
  fs.mkdirSync(w.decl.paths.root); fs.writeFileSync(file, before, { mode: 0o600 }); fs.writeFileSync(state, '');
  // As launchctl: a job that is ended is gone a moment later, and none is taken where `refuse` lies.
  fs.writeFileSync(w.decl.tools.systemctl, `#!/bin/sh
case $1 in
  bootout) (sleep 0.5; rm -f ${state}) >/dev/null 2>&1 & ;;
  print) [ -e ${state} ] || exit 113; printf '%s = {\\n\\tpath = x\\n\\tstate = waiting\\n}\\n' "$2" ;;
  bootstrap) [ ! -e ${state} ] && [ ! -e ${refuse} ] || exit 5; : > ${state} ;;
esac
`);
  fs.writeFileSync(refuse, '');
  assert.deepEqual(renewBackups(w.decl, true), []); assert.equal(fs.readFileSync(file, 'utf8'), before);
  fs.rmSync(refuse);
  assert.deepEqual(renewBackups(w.decl, true), [name]);
  assert.equal(fs.readFileSync(file, 'utf8'), backupAgent(w.base, w.repo, w.url, GIT, program).text);
  assert.equal(fs.existsSync(state), true); assert.equal(fs.readlinkSync(program), '/usr/bin/env');
  // Cut off after the file was written: loaded by the next one.
  fs.rmSync(state); assert.deepEqual(renewBackups(w.decl, true), []); assert.equal(fs.existsSync(state), true);
});

test('the push of the releases before: main alone', () => {
  assert.match(backupUnits('/r', 'file:///x', GIT, MAIN_ALONE).service, / push --quiet -- "file:\/\/\/x" refs\/heads\/main:refs\/heads\/main\nStandardOutput=null\n$/u);
  assert.match(backupAgent('/h', '/r', 'file:///x', GIT, '/p', MAIN_ALONE).text, /refs\/heads\/main:refs\/heads\/main &amp;\n/u);
});
