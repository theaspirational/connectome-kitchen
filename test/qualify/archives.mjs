import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
function run(program, args) {
  const done = spawnSync(program, args, {encoding: 'utf8', timeout: 300000});
  assert.equal(done.status, 0, done.error?.message ?? done.stderr + (done.signal ?? ''));
  return done.stdout;
}

export function fixtures(kind) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kitchen-archive-'));
  test.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const output = run('python3', ['-IB', path.join(here, kind + '_fixtures.py'), dir]);
  return {file: name => path.join(dir, name + '.tgz'), counts: output && JSON.parse(output)};
}

export function probe(operation, file, {oldSpace, raised, rss} = {}) {
  const flags = oldSpace ? ['--max-old-space-size=' + oldSpace] : [];
  const args = file ? [operation, file, ...(raised ? [String(raised)] : [])] : [];
  const result = JSON.parse(run(process.execPath, [...flags, path.join(here, 'archive-probe.mjs'), ...args]));
  if (rss) assert.ok(result.rss <= rss, file + ' used ' + result.rss + ' MiB');
  return result;
}

export function checkManifest(file, accepted, options) {
  const result = probe('manifest', file, options);
  if (accepted) assert.deepEqual(result.manifest, {name: 'example-package', version: '1.0.0'});
  else assert.equal(result.error, 'unreadable archive or manifest');
}
