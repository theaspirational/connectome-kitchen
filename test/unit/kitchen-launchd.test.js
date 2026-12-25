// The parts of the macOS service manager that are text: the unit it accepts, the agent it writes, the job it reads.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { invocation, plistText, programArguments, readJob, readStableUnit, STARTING, startingBy } from '../../dist/io/launchd.js';
import { COOK_RUN_ARGS, formerUnitText, unitText } from '../../dist/stable-launch.js';

const launcher = '/Users/a/.local/share/connectome/e2e/launch';

test('only the stable unit as Kitchen writes it is a definition for launchd', () => {
  const text = unitText(launcher, COOK_RUN_ARGS);
  assert.deepEqual(readStableUnit(text), { launcher, args: ['--headless'], seconds: 90 });
  for (const other of ['', formerUnitText(launcher, COOK_RUN_ARGS), text + 'Environment=A=b\n', text.replace('run --headless', 'check'), text.replace(launcher + ' run', '/bin/sh run')])
    assert.equal(readStableUnit(other), null);
});

test('a start is one until its process is the launcher: also while ps cannot read the words of the next program', () => {
  for (const line of ['', '\n', '(Connectome)\n', '(sh)\n', '(xpcproxy)\n', 'xpcproxy connectome-a\n', '/bin/sh -c x ' + STARTING + ' /l 90 /r/launch\n']) assert.equal(startingBy(line), true, line);
  for (const line of ['/bin/bash /r/launch run --headless\n', '/r/builds/a/Connectome.app/Contents/MacOS/Connectome /r/builds/a/app/src/index.ts\n']) assert.equal(startingBy(line), false, line);
});

test('the agent is a property list that holds every word of the start', () => {
  const words = programArguments(readStableUnit(unitText(launcher, COOK_RUN_ARGS)), '/Users/a/Library/Logs/x.log');
  const read = text => JSON.parse(execFileSync('python3', ['-I', '-c', 'import json,plistlib,sys;json.dump(plistlib.loads(sys.stdin.buffer.read()),sys.stdout)'], { input: text, encoding: 'utf8' }));
  const service = read(plistText('connectome-e2e', words, null));
  assert.deepEqual(service.ProgramArguments, words);
  assert.deepEqual([service.Label, service.RunAtLoad, service.KeepAlive, service.ExitTimeOut, service.StartInterval], ['connectome-e2e', true, { SuccessfulExit: false }, 60, undefined]);
  assert.equal(words[0], path.join(path.dirname(launcher), 'Connectome'), 'macOS lists a background item by this word');
  assert.deepEqual(programArguments(readStableUnit(unitText(launcher, COOK_RUN_ARGS)), '/l', '/usr/bin/env').slice(1, 3), words.slice(1, 3));
  assert.deepEqual(words.slice(-5), [STARTING, '/Users/a/Library/Logs/x.log', '90', launcher, '--headless']);
  const timer = read(plistText('b', ['/bin/sh', '-c', 'a && b <c "d"'], '/l', { every: 300 }));
  assert.deepEqual([timer.ProgramArguments[2], timer.StartInterval, timer.KeepAlive, timer.StandardErrorPath], ['a && b <c "d"', 300, undefined, '/l']);
  execFileSync('/bin/sh', ['-n', '-c', words[words.indexOf('-c') + 1]]);
});

// As launchctl of macOS 26.7 prints them.
const printed = (state, rest) => 'gui/501/probe = {\n\tactive count = 1\n\tpath = /Users/a/Library/LaunchAgents/probe.plist\n\ttype = LaunchAgent\n\tstate = ' + state +
  '\n\n\tprogram = /bin/sh\n\targuments = {\n\t\t/bin/sh\n\t\t-c\n\t\techo a\necho b\n\t\t' + launcher + '\n\t}\n\n\tdomain = gui/501 [100002]\n' + rest +
  '\tresource coalition = {\n\t\tID = 886\n\t\tstate = active\n\t}\n}\n';
test('a job is read from the first level of launchctl print', () => {
  const running = readJob(printed('running', '\truns = 1\n\tpid = 1223\n\tlast exit code = (never exited)\n'));
  assert.deepEqual([running.state, running.pid, running.end, running.runs, running.path], ['running', '1223', null, 1, '/Users/a/Library/LaunchAgents/probe.plist']);
  assert.ok(running.args.split('\n').some(line => line.trim() === launcher));
  assert.deepEqual([readJob(printed('not running', '\truns = 1\n\tlast exit code = 0\n')).end, readJob(printed('spawn scheduled', '\truns = 3\n\tlast exit code = 78: EX_CONFIG\n')).end,
    readJob(printed('running', '\truns = 2\n\tpid = 9\n\tlast terminating signal = Terminated: 15\n')).end], ['0', '78: EX_CONFIG', 'Terminated: 15']);
  assert.equal(readJob('Bad request.\nCould not find service "probe" in domain for user gui: 501\n'), null);
});

test('each run of the job has an identity of its own, as retirement compares them', () => {
  const at = 'Thu Dec 24 2026, second 41', ids = [invocation(1, '7', at), invocation(2, '7', at), invocation(1, '8', at), invocation(1, '7', at.replace('41', '42'))];
  assert.equal(new Set(ids).size, 4);
  for (const id of ids) assert.match(id, /^(?!0{32}$)[0-9a-f]{32}$/u);
});
