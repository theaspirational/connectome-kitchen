// launchd between its states, on purpose: a stand-in for launchctl(1) and ps(1) walks a job through the moments that the real one
// passes too fast, or only now and then, to be met by luck: a start whose process is not yet a program, a job that waits for its next
// run (`spawn scheduled`, ten seconds after each end), one that is ending. What `systemctl` says and does there is read from
// src/io/launchd.ts itself, on any system.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { STARTING, unitDirectory } from '../../dist/io/launchd.js';
import { unitText } from '../../dist/stable-launch.js';

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'moments-')));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
const unit = 'connectome-moments.service', label = 'connectome-moments';

// job.json: { now: [moment...], next: [moment...] }. Each `print` shows the first moment and moves on; the last one stays. `next` is
// what a bootstrap loads, `leaving` what is shown after a bootout, null being no job. A moment is { state, pid, end, runs, line }, `line` being what ps says of the process.
const LAUNCHCTL = `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path'), here = path.dirname(process.argv[1]), file = path.join(here, 'job.json');
const [verb, target] = process.argv.slice(2), job = JSON.parse(fs.readFileSync(file, 'utf8')), save = () => fs.writeFileSync(file, JSON.stringify(job));
fs.appendFileSync(path.join(here, 'calls'), verb + '\\n');
if (verb === 'print') {
  if (job.now && job.now[0] === null) { job.now = null; save(); }
  if (!job.now) { process.stderr.write('Could not find service\\n'); process.exit(113); }
  const at = job.now[0], tab = '\\t';
  fs.writeFileSync(path.join(here, 'line'), at.line ?? '');
  if (job.now.length > 1) { job.now.shift(); save(); }
  const plist = path.join(here, 'home/Library/LaunchAgents/${label}.plist');
  process.stdout.write([target + ' = {', tab + 'path = ' + plist, tab + 'state = ' + at.state, '', tab + 'arguments = {', tab + tab + path.join(here, 'launch'), tab + '}', '',
    tab + 'runs = ' + (at.runs ?? 1), ...(at.pid ? [tab + 'pid = ' + at.pid] : []), tab + 'last exit code = ' + (at.end ?? '(never exited)'), '}', ''].join('\\n'));
} else if (verb === 'bootstrap') {
  if (job.now) { process.stderr.write('Bootstrap failed: 5: Input/output error\\n'); process.exit(5); }
  job.now = job.next; save();
} else if (verb === 'bootout') {
  for (const pid of new Set((job.now ?? []).map(each => each.pid).filter(Boolean))) { try { process.kill(pid); } catch {} }
  job.now = job.leaving ?? null; delete job.leaving; save();
}
`;
const PS = '#!/bin/sh\ncat "$(dirname "$0")/line"\n';
const CALL = `import { launchd } from ${JSON.stringify(path.resolve('dist/io/launchd.js'))};
const [here, unit, ...words] = process.argv.slice(1);
process.exit(launchd(here + '/launchctl', ['--user', ...words], unit, { home: here + '/home', ps: here + '/ps' }));`;

let worlds = 0;
function world(job) {
  const here = path.join(scratch, String(++worlds)), home = path.join(here, 'home'), units = unitDirectory(home);
  fs.mkdirSync(path.join(units, 'default.target.wants'), { recursive: true });
  fs.writeFileSync(path.join(units, unit), unitText(path.join(here, 'launch'), ['--headless']));
  fs.symlinkSync(path.join(units, unit), path.join(units, 'default.target.wants', unit));
  fs.writeFileSync(path.join(here, 'launchctl'), LAUNCHCTL, { mode: 0o755 });
  fs.writeFileSync(path.join(here, 'ps'), PS, { mode: 0o755 });
  const put = value => fs.writeFileSync(path.join(here, 'job.json'), JSON.stringify(value));
  const call = (...words) => { const done = spawnSync(process.execPath, ['--input-type=module', '-e', CALL, here, unit, ...words], { encoding: 'utf8' }); return { status: done.status, out: done.stdout.trim(), err: done.stderr }; };
  put({ now: null });
  assert.equal(call('daemon-reload').status, 0);
  put(job);
  const show = () => Object.fromEntries(call('show', '-p', 'ActiveState,SubState,MainPID', unit).out.split('\n').map(line => line.split('=')));
  const gone = () => { fs.unlinkSync(path.join(units, 'default.target.wants', unit)); fs.unlinkSync(path.join(units, unit)); };
  return { call, show, gone, left: () => JSON.parse(fs.readFileSync(path.join(here, 'job.json'), 'utf8')).now, calls: () => fs.readFileSync(path.join(here, 'calls'), 'utf8').split('\n').filter(Boolean) };
}
const processes = [];
test.after(() => { for (const pid of processes) { try { process.kill(pid, 'SIGKILL'); } catch { /* ended */ } } });
/** A process that is not this one's child, so that it is gone, and no zombie, once it was ended. */
const alive = () => { const pid = Number(spawnSync('/bin/sh', ['-c', 'sleep 600 >/dev/null 2>&1 & echo $!'], { encoding: 'utf8' }).stdout); processes.push(pid); return pid; };
const checking = '/bin/sh -c x ' + STARTING + ' /l 90 /r/launch --headless';
/** What ps says of a process that becomes the next program: launchd's own, env(1) by its other name, sh(1), then the start's own words. */
const BECOMING = ['', '(launchd)', 'xpcproxy ' + label, '(xpcproxy)', '(Connectome)', '(env)', '(sh)', checking];

test('a start is over when its launch check has spoken, whatever launchd and ps say in between', () => {
  const pid = alive(), starting = BECOMING.map(line => ({ state: 'running', pid, line }));
  for (const [first, before] of [['at once', []], ['after a wait of launchd', [{ state: 'spawn scheduled' }, { state: 'spawn scheduled' }]], ['after a moment without a process', [{ state: 'not running' }]]]) {
    const at = world({ now: null, next: [...before, ...starting, { state: 'running', pid, line: '/bin/bash /r/launch run --headless' }] });
    assert.deepEqual([at.call('restart', unit).status, at.left().length], [0, 1], first + ': it returned before the check had spoken');
    assert.equal(at.call('is-active', '--quiet', unit).status, 0, first);
  }
});

test('a start that its check refuses, and one whose process dies, are told apart', () => {
  const pid = alive(), starting = [{ state: 'running', pid, line: '(sh)' }, { state: 'running', pid, line: checking }];
  const refused = world({ now: null, next: [...starting, { state: 'not running', end: '0' }] });
  assert.equal(refused.call('restart', unit).status, 0, 'skipped, as systemd reports a failed condition');
  assert.deepEqual(refused.show(), { ActiveState: 'inactive', SubState: 'dead', MainPID: '0' });
  const died = world({ now: null, next: [...starting, { state: 'spawn scheduled', end: '1' }] }), done = died.call('restart', unit);
  assert.deepEqual([done.status, /ended while it started: 1/u.test(done.err)], [1, true]);
});

test('a job between two runs is starting again by itself, neither running nor stopped, and says so', () => {
  const w = world({ now: [{ state: 'spawn scheduled', end: '9', runs: 3 }] });
  assert.deepEqual(w.show(), { ActiveState: 'activating', SubState: 'auto-restart', MainPID: '0' });
  assert.equal(w.call('is-active', '--quiet', unit).status, 3);
});

test('a unit that is gone is forgotten once its job has ended, and not while it runs', () => {
  for (const [name, now, status] of [['refused by its check', { state: 'not running', end: '0' }, 'not-found'], ['ended with an error', { state: 'not running', end: '78: EX_CONFIG' }, 'not-found'], ['running', { state: 'running', pid: alive(), line: 'bun /r/app/src/index.ts' }, 'loaded']]) {
    const w = world({ now: [now] });
    w.gone();
    assert.equal(w.call('daemon-reload').status, 0, name);
    assert.equal(w.call('show', '-p', 'LoadState', '--value', unit).out, status, name);
    assert.equal(w.left() === null, status === 'not-found', name);
  }
});

test('stop and restart take a job in every one of its states', () => {
  const states = { 'between two runs': [{ state: 'spawn scheduled', end: '9' }], 'refused by its check': [{ state: 'not running', end: '0' }] };
  for (const line of ['', '(sh)', checking]) states['starting: ' + line] = [{ state: 'running', line, own: true }];
  states.running = [{ state: 'running', line: 'bun /r/app/src/index.ts', own: true }];
  for (const [name, moments] of Object.entries(states)) for (const verb of ['stop', 'restart']) {
    const mine = alive(), now = moments.map(({ own, ...each }) => ({ ...each, ...(own && { pid: mine }) }));
    // It is still shown for a moment after it was told to end.
    const w = world({ now, leaving: [{ state: 'SIGTERMed', ...(now[0].pid && { pid: mine }) }, { state: 'not running', end: '15' }, null], next: [{ state: 'running', pid: alive(), line: '(sh)' }, { state: 'running', pid: alive(), line: 'bun /r/app/src/index.ts' }] });
    const done = w.call(verb, unit);
    assert.equal(done.status, 0, name + ', ' + verb + ': ' + done.err);
    assert.equal(w.left() === null, verb === 'stop', name + ', ' + verb);
  }
});
