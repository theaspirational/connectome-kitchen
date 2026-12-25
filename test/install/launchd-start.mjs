/**
 * macOS: every line of ps(1) that a job's process has from launchd's first moment to its launcher reads as a start.
 *   bun test/install/launchd-start.mjs        (after bun run build)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loginDomain, nameProgram, named, plistText, programArguments, readJob, startingBy } from '../../dist/io/launchd.js';

const work = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'start-')), launcher = path.join(work, 'launch'), label = 'connectome-start-test';
fs.writeFileSync(launcher, '#!/bin/sh\n[ "$1" = check ] && exec sleep 0.2\nexec sleep 9\n', { mode: 0o755 });
const unit = { launcher, args: ['--headless'], seconds: 20 }, plist = path.join(work, label + '.plist'), target = loginDomain() + '/' + label;
nameProgram(named(unit));
fs.writeFileSync(plist, plistText(label, programArguments(unit, path.join(work, 'log')), null), { mode: 0o644 });
const run = (...words) => spawnSync(words[0], words.slice(1), { encoding: 'utf8' });
const shapes = new Map();
for (let round = 0; round < 25; round++) {
  assert.equal(run('/bin/launchctl', 'bootstrap', loginDomain(), plist).status, 0);
  let pid = null;
  while (!pid) pid = readJob(run('/bin/launchctl', 'print', target).stdout)?.pid ?? null;
  for (let line = ''; !/^sleep 9/u.test(line);) {
    line = run('/bin/ps', '-ww', '-o', 'command=', '-p', pid).stdout;
    const shape = line.trim().split(' ')[0].split('/').at(-1), admitted = line.includes(launcher + ' run') || /^sleep 9/u.test(line);
    shapes.set(shape, (shapes.get(shape) ?? 0) + 1);
    assert.ok(admitted || startingBy(line), 'read as running: ' + JSON.stringify(line.slice(0, 200)));
  }
  run('/bin/launchctl', 'bootout', target);
  while (run('/bin/launchctl', 'print', target).status === 0);
}
console.log('starts ok', Object.fromEntries(shapes));
fs.rmSync(work, { recursive: true });
