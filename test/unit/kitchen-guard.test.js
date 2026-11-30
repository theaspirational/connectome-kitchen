import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { privateScratch, ROOT } from '../kitchen/world.mjs';

test('2m packaged JS guard ports the shell policy in every mode and logs before exec', () => {
  const scratch = privateScratch('guard');
  try {
    const unit = 'a.service', foreign = 'b.service';
    const tool = path.join(scratch, 'manager'), calls = tool + '.calls', cli = path.join(ROOT, 'dist/kitchen-0.1.0.mjs');
    fs.writeFileSync(tool, '#!/bin/sh\nprintf "%s\\n" "$*" >>"$0.calls"\nexit 17\n', { mode: 0o755 });
    const shell = path.join(ROOT, 'scripts/takeover/systemctl-guard');
    const log = path.join(scratch, 'guard.log'), shellLog = log + '.shell';
    const invoke = (program, prefix, mode, file, args) => spawnSync(program, [...prefix, mode, file, unit, tool, ...args]).status;
    const guards = [[process.execPath, [cli, '__guard'], log], [shell, [], shellLog]];
    const requests = [
      [['show', '-p', 'ActiveState', '--value', unit], () => true], [['is-active', '--quiet', foreign], () => true],
      [['daemon-reload'], mode => mode !== 'readonly'], [['restart', unit], mode => !['readonly', 'remove'].includes(mode)],
      [['start', unit], mode => ['first-start', 'stopped-upgrade'].includes(mode)],
      [['stop', unit], mode => ['first-start', 'stopped-upgrade', 'remove'].includes(mode)],
      [['stop', unit, '--quiet'], mode => ['first-start', 'stopped-upgrade'].includes(mode)],
      [['daemon-reload', '--quiet'], mode => !['readonly', 'remove'].includes(mode)],
      ...[['start', foreign], ['restart', foreign], ['restart', unit, foreign], ['stop', foreign], ['restart'], ['stop'],
        ['daemon-reload', unit], [], ...['enable', 'disable', 'reload-or-restart', 'try-restart', 'mask', 'kill',
          'isolate', 'edit', 'link', 'set-property'].map(v => [v, unit])].map(argv => [argv, () => false]),
    ];
    for (const mode of ['readonly', 'start', 'first-start', 'stopped-upgrade', 'remove', 'unknown']) {
      for (const [words, allowed] of requests) {
        const args = ['--user', ...words], expect = mode !== 'unknown' && allowed(mode) ? 17 : 97;
        assert.equal(invoke(process.execPath, [cli, '__guard'], mode, log, args), expect, [mode, ...args].join(' '));
        assert.equal(invoke(shell, [], mode, shellLog, args), expect, 'shell: ' + [mode, ...args].join(' '));
      }
    }
    for (const [args, expect] of [
      [['--user', '', 'restart', unit], 17], // Leading empty words do not set the verb.
      [['--user', 'restart', '', unit], 97],
      [['--user', 'restart', unit, ''], 97],
      [['--user', 'daemon-reload', ''], 97],
      [[''], 97],
      [[], 97],
      [['restart', unit], 17],
    ]) for (const [program, prefix, file] of guards)
      assert.equal(invoke(program, prefix, 'start', file, args), expect, JSON.stringify([program, args]));
    const lines = file => fs.readFileSync(file, 'utf8').trimEnd().split('\n');
    const stripDate = file => lines(file).map(s => s.slice(s.indexOf(' ') + 1));
    assert.deepEqual(stripDate(log), stripDate(shellLog));
    assert.equal(fs.statSync(log).mode & 0o777, 0o600);
    assert.equal(fs.statSync(shellLog).mode & 0o777, 0o600);
    assert.equal(lines(calls).length, 2 * lines(log).filter(line => line.includes(' allowed ')).length);
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
});

test('2m both guards exit 2 on a failed audit append or missing fixed arguments, without exec', () => {
  const scratch = privateScratch('guard-errors');
  try {
    const tool = path.join(scratch, 'manager'), calls = tool + '.calls', log = path.join(scratch, 'audit');
    fs.writeFileSync(tool, '#!/bin/sh\ntouch "$0.calls"\nexit 17\n', { mode: 0o755 });
    const shell = path.join(ROOT, 'scripts/takeover/systemctl-guard');
    const cli = path.join(ROOT, 'dist/kitchen-0.1.0.mjs');
    const commands = [[shell], [process.execPath, cli, '__guard']];
    const statuses = args => commands.map(([program, ...prefix]) => spawnSync(program, [...prefix, ...args]).status);
    const failedAppend = statuses(['start', scratch, 'a.service', tool, '--user', 'restart', 'a.service']);
    const missing = [[], ['start'], ['start', log], ['start', log, 'a.service']].map(statuses);
    assert.equal(fs.existsSync(calls), false, 'no command ran');
    assert.equal(fs.existsSync(log), false, 'missing fixed arguments must fail before audit');
    assert.deepEqual({ failedAppend, missing }, { failedAppend: [2, 2], missing: Array(4).fill([2, 2]) });
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
});

test('2m OB1: both guards audit and return exec errors without a signal on unusable systemctl', () => {
  const scratch = privateScratch('guard-exec');
  try {
    const notExecutable = path.join(scratch, 'not executable');
    fs.writeFileSync(notExecutable, '#!/bin/sh\nexit 17\n', { mode: 0o600 });
    const badInterpreter = path.join(scratch, 'bad-interpreter');
    fs.writeFileSync(badInterpreter, '#!' + path.join(scratch, 'missing-interpreter') + '\nexit 17\n', { mode: 0o700 });
    for (const [target, status] of [[path.join(scratch, 'missing'), 127], [notExecutable, 126],
      [badInterpreter, null], [scratch, 126], ['', null]]) {
      const args = ['start', path.join(scratch, 'audit'), 'a.service', target, '--user', 'restart', 'a.service'];
      const shell = spawnSync(path.join(ROOT, 'scripts/takeover/systemctl-guard'), args);
      assert.equal(shell.signal, null, target);
      if (status !== null) assert.equal(shell.status, status, target);
      else assert.ok([126, 127].includes(shell.status), target); // Shells differ for a missing interpreter or empty command.
      const js = spawnSync(process.execPath, [path.join(ROOT, 'dist/kitchen-0.1.0.mjs'), '__guard', ...args]);
      assert.equal(js.signal, null, target);
      assert.equal(js.status, shell.status, target);
    }
    const lines = fs.readFileSync(path.join(scratch, 'audit'), 'utf8').trimEnd().split('\n');
    assert.equal(lines.length, 10);
    assert.ok(lines.every(line => line.endsWith(' start allowed --user restart a.service')));
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
});
