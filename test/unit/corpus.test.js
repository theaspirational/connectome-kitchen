import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';

test('takeover reuses the current build across Kitchen install locations', () => {
  const result = spawnSync('python3', [
    '-B', 'test/corpus/corpus.py', 'check', '--corpus', 'synthetic', '--node', process.execPath,
  ], {encoding: 'utf8', timeout: 300000});
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const passed = result.stdout.trim().split('\n').map(line => /^PASS ([^:]+):/u.exec(line)?.[1]);
  assert.deepEqual(passed, ['example', 'example-replay', 'example-trial']);
});
