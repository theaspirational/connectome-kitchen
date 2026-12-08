// Opt in on Linux as a non-root account with a live systemd user manager.
// KITCHEN_TEST_REAL_SYSTEMD=1 KITCHEN_TEST_COOK_REPO=/absolute/cook node --test test/unit/kitchen-real-systemd.test.js
// The reviewed Cook checkout is bundled locally; only the fixture's mock Host is run.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { releaseWorld } from '../kitchen/upgrade-world.mjs';
import { BUNDLE_CLI, kitchen, privateScratch } from '../kitchen/world.mjs';
import { write } from '../kitchen/fetch-world.mjs';

test('real user systemd: first start, restart, stop, second start, update', {
  skip: process.env.KITCHEN_TEST_REAL_SYSTEMD !== '1' && 'set KITCHEN_TEST_REAL_SYSTEMD=1 to use the real user manager',
}, t => {
  const uid = process.geteuid?.(), { homedir } = os.userInfo();
  if (process.platform !== 'linux' || !uid) return t.skip('requires a Linux non-root account');
  const runtime = process.env.XDG_RUNTIME_DIR || '/run/user/' + uid;
  const bus = process.env.DBUS_SESSION_BUS_ADDRESS || 'unix:path=' + path.join(runtime, 'bus');
  const extraEnv = { XDG_RUNTIME_DIR: runtime, DBUS_SESSION_BUS_ADDRESS: bus };
  const systemctl = '/usr/bin/systemctl';
  const ctl = (...args) => spawnSync(systemctl, ['--user', ...args], {
    env: { HOME: homedir, PATH: '/usr/bin:/bin', LC_ALL: 'C', ...extraEnv },
    encoding: 'utf8', timeout: 30_000,
  });
  const unitPaths = ctl('show', '-p', 'UnitPath', '--value');
  if (unitPaths.status !== 0) return t.skip('no reachable systemd user manager');
  // Use a standard user data lookup path with private ancestors. Never change the real config
  // directory, the manager environment, or linger.
  const unitDir = path.join(homedir, '.local/share/systemd/user');
  if (!unitPaths.stdout.trim().split(/\s+/u).includes(unitDir))
    return t.skip('the manager does not search ' + unitDir);
  const cookRepo = process.env.KITCHEN_TEST_COOK_REPO;
  assert.ok(cookRepo && path.isAbsolute(cookRepo), 'set KITCHEN_TEST_COOK_REPO to the reviewed Cook repository');
  const name = randomBytes(8).toString('hex').replace(/^./u, 'a');
  const unit = 'kitchen-repro-' + name + '.service';
  const link = path.join(unitDir, unit), wantsDir = path.join(unitDir, 'default.target.wants');
  const wants = path.join(wantsDir, unit), dropins = link + '.d';
  const local = path.join(dropins, '50-kitchen-local-check.conf'), environment = path.join(dropins, '90-connectome-env.conf');
  const exists = file => !!fs.lstatSync(file, { throwIfNoEntry: false });
  for (const file of [link, wants, dropins]) assert.equal(exists(file), false, file);
  const must = (...args) => {
    const result = ctl(...args);
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
    return result.stdout.trim();
  };
  const show = property => must('show', '-p', property, '--value', unit);
  assert.equal(show('LoadState'), 'not-found');
  const createdDirs = [path.dirname(unitDir), unitDir, wantsDir].filter(file => !exists(file));
  const scratch = privateScratch('real-systemd');
  const cli = path.join(scratch, 'kitchen.mjs');
  try {
    // Only change the fixed unit filename prefix in the test copy, so all real manager work is
    // visibly disposable. The checked-in/built product keeps its normal connectome- prefix.
    const bundle = fs.readFileSync(BUNDLE_CLI, 'utf8');
    const unitNames = /'connectome-' (?=[^\n]*\+ '\.service')/gu;
    assert.equal([...bundle.matchAll(unitNames)].length, 6, 'review the fixed unit name sites before running (deploy.ts: the stable unit path is the sixth)');
    fs.writeFileSync(cli, bundle.replace(unitNames, "'kitchen-repro-' "), { flag: 'wx', mode: 0o600 });
    const { w, a, b } = releaseWorld({ scratch, cookRepo, chronicle: process.env.KITCHEN_TEST_CHRONICLE, name, holdHost: true });
    // Independently restrict the real systemctl forwarding to the single disposable name.
    fs.writeFileSync(path.join(w.tools, 'systemctl'), `#!/bin/sh
set -eu
[ "$1" = --user ] || exit 97
case "$2:$#" in
  daemon-reload:2) ;;
  start:3|restart:3|stop:3) [ "$3" = '${unit}' ] || exit 97 ;;
  is-active:4) [ "$3:$4" = '--quiet:${unit}' ] || exit 97 ;;
  show:6) [ "$3" = -p ] && [ "$6" = '${unit}' ] || exit 97
    case "$5" in --all|--value) ;; *) exit 97 ;; esac ;;
  *) exit 97 ;;
esac
exec '${systemctl}' "$@"
`);
    a.instance.home = homedir;
    a.instance.paths.unit_dir = unitDir;
    a.instance.tools.loginctl = path.join(w.tools, 'linger-check-fixture');
    fs.writeFileSync(a.instance.tools.loginctl,
      '#!/bin/sh\n[ "$1" = show-user ] || exit 97\nprintf "yes\\n"\n', { mode: 0o700, flag: 'wx' });
    write(w.decl, { ...a.instance, extends: a.ref });
    t.diagnostic('disposable paths: ' + JSON.stringify({ scratch, link, wants, local, environment, createdDirs }));

    const run = (op, ...args) => {
      const result = kitchen(w, process.execPath, [op, '--decl', w.decl, ...args], { cli, extraEnv });
      if (result.status !== 0) {
        t.diagnostic(must('show', '-p', 'LoadState,FragmentPath,DropInPaths,EnvironmentFiles,NeedDaemonReload,ActiveState,ExecStartPre', '--all', unit));
        const audit = path.join(w.root, 'kitchen/systemctl-calls.log');
        if (exists(audit)) t.diagnostic(fs.readFileSync(audit, 'utf8'));
      }
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.equal(result.lines, 1);
      return result.receipt.core;
    };
    const activeRelease = start => {
      const build = start.build_dir;
      assert.equal(start.local_check.loaded, true);
      assert.equal(start.service_manager_start.ok, true);
      assert.equal(show('ActiveState'), 'active');
      assert.equal(show('LoadState'), 'loaded');
      assert.ok([link, fs.realpathSync(link)].includes(show('FragmentPath')));
      assert.deepEqual(show('DropInPaths').split(/\s+/u), [local, environment]);
      assert.equal(show('EnvironmentFiles'), build + '/secrets.env (ignore_errors=no)');
      assert.equal(show('NeedDaemonReload'), 'no');
      assert.equal(fs.readlinkSync(link), path.join(build, 'managed-units', unit));
      assert.equal(fs.readlinkSync(wants), fs.readlinkSync(link));
      t.diagnostic(link + ' and ' + wants + ' -> ' + fs.readlinkSync(link));
      const invocation = show('InvocationID');
      assert.match(invocation, /^(?!0{32}$)[a-f0-9]{32}$/u);
      return invocation;
    };
    run('fetch');
    run('prepare');
    const first = run('start');
    assert.equal(first.activation, 'first');
    const initial = activeRelease(first);
    t.diagnostic(must('show', '-p', 'FragmentPath,DropInPaths,SourcePath,LoadState,UnitFileState,ActiveState,SubState,MainPID,NeedDaemonReload,EnvironmentFiles,ExecStartPre', '--all', unit));
    must('restart', unit);
    assert.notEqual(activeRelease(first), initial, 'restart created another invocation');
    must('stop', unit);
    assert.equal(show('ActiveState'), 'inactive');
    assert.equal(show('MainPID'), '0');
    const second = run('start');
    assert.equal(second.activation, 'same_release');
    assert.equal(second.service_manager_start.asked, 'start ' + unit);
    assert.equal(second.build_dir, first.build_dir);
    activeRelease(second);
    // Update from a stopped predecessor as well as checking a manager-initiated restart.
    must('stop', unit);
    const update = run('update');
    assert.equal(update.activation, 'active');
    assert.deepEqual(update.target_extends, b);
    const target = update.steps.start.core;
    assert.equal(target.activation, 'upgrade');
    assert.equal(target.service_manager_start.asked, 'start ' + unit);
    assert.notEqual(target.build_dir, first.build_dir);
    activeRelease(target);
    // Exercise Kitchen's own restart path too, by activating A again from a running B.
    const back = run('update', '--to', a.ref.commit);
    assert.equal(back.activation, 'active');
    const restored = back.steps.start.core;
    assert.equal(restored.service_manager_start.asked, 'restart ' + unit);
    assert.equal(restored.build_dir, first.build_dir);
    activeRelease(restored);
  } finally {
    try {
      if ([link, wants, dropins].some(exists)) {
        if (show('LoadState') === 'loaded') {
          const fragment = show('FragmentPath'), target = fs.readlinkSync(link);
          assert.ok(target.startsWith(scratch + '/') && path.basename(target) === unit &&
            (fragment === link || fragment === target), 'cleanup refuses to stop a foreign unit');
          if (show('ActiveState') !== 'inactive') must('stop', unit);
        }
        for (const file of [link, wants, local, environment]) fs.rmSync(file, { force: true });
        if (exists(dropins)) fs.rmdirSync(dropins);
        must('daemon-reload');
      }
      assert.equal(show('LoadState'), 'not-found', 'cleanup must leave no loaded unit');
      for (const dir of createdDirs.reverse()) {
        if (exists(dir) && !fs.readdirSync(dir).length) fs.rmdirSync(dir);
      }
      for (const file of [link, wants, dropins]) assert.equal(exists(file), false, file);
    } finally {
      fs.rmSync(scratch, { force: true, recursive: true });
    }
    assert.equal(exists(scratch), false);
    t.diagnostic('cleanup verified: ' + unit + ' is not-found and its files are gone');
  }
});
