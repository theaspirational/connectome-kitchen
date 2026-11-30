import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { spawn, spawnSync } from 'node:child_process';
import { bindRecipe, privateScratch, ROOT, world } from '../kitchen/world.mjs';
import { load, templateRepository, write } from '../kitchen/fetch-world.mjs';

const node = process.execPath, cli = path.join(ROOT, 'dist/kitchen-0.1.0.mjs');
const login = { HOME: os.userInfo().homedir, PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const scratch = privateScratch('startup');
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

test('2j F-A: repeated Node system-CA startups refuse deterministically for every op, with no fd-0 race', () => {
  const decl = path.join(scratch, 'nonexistent-decl');
  const operations = [
    ['version'], ['new', 'fixture', '--from', 'example.invalid/team/template'],
    ...['fetch', 'plan', 'prepare', 'verify', 'start', 'readback', 'remove'].map(op => [op, '--decl', decl]),
    ['verify', '--local', '--locator', decl],
  ];
  for (let i = 0; i < 5 * operations.length; i++) {
    const result = spawnSync(node, [cli, ...operations[i % operations.length]], {
      env: { ...login, NODE_OPTIONS: '--use-system-ca' }, encoding: 'utf8', timeout: 5000,
    });
    assert.equal(result.status, 2, result.stdout + result.stderr);
    const receipt = JSON.parse(result.stdout);
    assert.equal(receipt.core.error_code, 'E_CONTRACT');
    assert.match(receipt.core.msg, /Node system-CA startup/u);
    assert.equal(receipt.core.changed, false);
    assert.equal(result.stderr, '');
  }
  for (const [flags, env] of [[['--use-system-ca'], login], [[], { ...login, NODE_USE_SYSTEM_CA: '1' }]]) {
    const denied = spawnSync(node, [...flags, cli, 'version'], { env, encoding: 'utf8', timeout: 5000 });
    assert.equal(denied.status, 2);
    assert.equal(JSON.parse(denied.stdout).core.error_code, 'E_CONTRACT');
  }
  assert.equal(spawnSync(node, [cli, 'version'], { env: login, timeout: 5000 }).status, 0);
});

for (const [signal, status, signum] of [['SIGINT', 130, 2], ['SIGTERM', 143, 15]]) {
  test('2j F-B: ' + signal + ' reaches detached Git and its helper, then removes Git scratch, with no retry', async () => {
    const w = world({ scratch: path.join(scratch, signal), node, account: os.userInfo().username, plain: true });
    bindRecipe(w, true);
    templateRepository(w);
    const ready = path.join(w.tools, 'git-ready'), signals = path.join(w.tools, 'git-signals');
    const git = path.join(w.tools, 'wait-git');
    fs.writeFileSync(git, `#!/usr/bin/python3
import json, os, signal, subprocess, sys
def record(who, n):
    with open(${JSON.stringify(signals)}, 'a') as f:
        f.write(who + ' ' + str(n) + '\\n')
def helper(n, frame):
    record('helper', n)
    sys.exit(0)
if 'helper' in sys.argv:
    signal.signal(signal.SIGINT, helper)
    signal.signal(signal.SIGTERM, helper)
    with open(${JSON.stringify(ready)} + '.new', 'w') as f:
        json.dump({'pid': os.getpid(), 'group': os.getpgrp(), 'cwd': os.getcwd()}, f)
    os.rename(${JSON.stringify(ready)} + '.new', ${JSON.stringify(ready)})
    while True:
        signal.pause()
if 'fetch' not in sys.argv:
    os.execv('/usr/bin/git', ['/usr/bin/git', *sys.argv[1:]])
signal.signal(signal.SIGINT, lambda n, f: record('git', n))
signal.signal(signal.SIGTERM, lambda n, f: record('git', n))
subprocess.Popen([sys.executable, __file__, 'helper']).wait()
sys.exit(1)
`, { mode: 0o700 });
    const decl = load(w.decl);
    write(w.decl, { ...decl, tools: { ...decl.tools, git } });
    const gitLog = path.join(w.tools, 'git-argv');
    const child = spawn(node, [path.join(ROOT, 'test/kitchen/fetch-driver.mjs'), 'fetch', '--decl', w.decl], {
      env: { ...login, FETCH_TEST: JSON.stringify({ gitLog, gitIdleMs: 20_000 }) }, cwd: w.home, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const closed = once(child, 'close');
    let out = '', err = '', info;
    child.stdout.setEncoding('utf8').on('data', chunk => { out += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { err += chunk; });
    const timeout = AbortSignal.timeout(15_000);
    try {
      while (!fs.existsSync(ready)) await delay(20, null, { signal: timeout });
      info = load(ready);
      assert.notEqual(info.group, child.pid);
      assert.ok(info.cwd.includes('/.fetch-os-tmp/kitchen-template-'));
      child.kill(signal);
      const finished = await Promise.race([closed, delay(5000, 'timeout', { ref: false })]);
      assert.deepEqual(finished, [status, null], out + err);
      assert.equal(JSON.parse(out).core.error_code, 'E_TEMPLATE');
      assert.deepEqual(fs.readFileSync(signals, 'utf8').trim().split('\n').sort(), ['git ' + signum, 'helper ' + signum]);
      for (const pid of [info.group, info.pid]) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
      assert.equal(fs.existsSync(path.dirname(info.cwd)), false);
      const calls = fs.readFileSync(gitLog, 'utf8').trim().split('\n').map(JSON.parse);
      assert.equal(calls.filter(argv => argv.includes('fetch')).length, 1, 'no fallback/retry on interruption');
      assert.equal(fs.existsSync(w.root), false);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      if (info) try { process.kill(-info.group, 'SIGKILL'); } catch (error) { assert.equal(error.code, 'ESRCH'); }
      await closed;
    }
  });
}
