// One Kitchen operation at a time per agent. Prepare, start (activate, reapply) and
// update (switch, rollback) hold the agent's kitchen lock for the whole op; a second op that finds it held says why it
// waits, on stderr, and does nothing until the first ends (it used to wait silently).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { world, kitchen } from '../kitchen/world.mjs';

const SCRATCH = fs.mkdtempSync(path.join(os.homedir(), '.kitchen-test-lock-'));
fs.chmodSync(SCRATCH, 0o700);
test.after(() => fs.rmSync(SCRATCH, { recursive: true, force: true }));
const DRIVER = path.resolve('test/kitchen/driver.mjs');
const NODE = process.execPath;
const run = (w, argv) => kitchen(w, NODE, [...argv, '--decl', w.decl], { driver: DRIVER });
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

test('a second Kitchen operation on one agent says why it waits for the kitchen lock, and runs only once it is free', async () => {
  const w = world({ scratch: path.join(SCRATCH, 'lock'), node: NODE, account: os.userInfo().username });
  const first = run(w, ['prepare']);
  assert.equal(first.status, 0, JSON.stringify(first.receipt?.core).slice(0, 2000));
  const lock = path.join(w.root, 'kitchen', '.state-lock'), ready = path.join(SCRATCH, 'holder-ready'), ended = path.join(SCRATCH, 'holder-ended');
  assert.ok(fs.existsSync(lock));
  // Another Kitchen operation holds the agent's lock for 2 s (the same flock Kitchen takes).
  // It writes the time (ms) it ends just before flock releases the lock.
  const holder = spawn('/usr/bin/flock', ['--exclusive', lock, '/bin/sh', '-c', 'printf ready > "$1"; sleep 2; date +%s%3N > "$2"', 'holder', ready, ended], { stdio: 'ignore' });
  const exited = new Promise(resolve => holder.on('exit', resolve));
  for (let i = 0; i < 500 && !fs.existsSync(ready); i++) await pause(10);
  assert.ok(fs.existsSync(ready), 'the holder took the lock');
  const second = run(w, ['prepare']);
  const done = Date.now();
  await exited;
  const freed = Number(fs.readFileSync(ended, 'utf8'));
  assert.equal(second.status, 0, JSON.stringify(second.receipt?.core).slice(0, 2000));
  assert.ok(done >= freed, 'the second operation finished only after the first released the lock');
  assert.match(second.stderr, /another connectome-kitchen operation on this agent .* holds its kitchen lock; this one waits for it to finish/u);
  assert.ok(second.stderr.includes(lock), second.stderr);
  // Uncontended, nothing is said.
  const third = run(w, ['prepare']);
  assert.equal(third.status, 0);
  assert.doesNotMatch(third.stderr, /kitchen lock/u);
});
