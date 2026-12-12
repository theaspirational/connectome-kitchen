import { mutations } from './reader-cases.mjs';
import { parseArgs, promisify } from 'node:util';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
const exec = promisify(execFile);
const root = path.resolve(import.meta.dirname, '../..');
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    only: { type: 'string', multiple: true },
    node: { type: 'string', default: process.execPath },
    workers: { type: 'string', default: '4' },
    out: { type: 'string', default: path.join(root, '.cache/reader-mutants') },
  },
});
const { only, node, out } = values,
  workers = Number(values.workers);
assert.deepEqual(positionals, ['run']);
assert.ok(Number.isSafeInteger(workers) && workers > 0);
const unit = ['port-tar-budgets', 'port-tar-limits', 'port-runtime', 'port-manifest-name'].map(
  (s) => 'test/unit/' + s + '.test.js',
);
assert.equal(new Set(mutations.map((m) => m[0])).size, mutations.length);
for (const [id, file, before, after] of mutations) {
  assert.equal(fs.readFileSync(path.join(root, file), 'utf8').split(before).length, 2, id);
  assert.notEqual(before, after);
}
const cases = mutations.filter(([id]) => !only || only.some((s) => id.startsWith(s)));
assert.ok(cases.length, 'no matching mutations');
fs.mkdirSync(out, { recursive: true });
async function check(cwd) {
  const options = { cwd, timeout: 600000, env: { PATH: process.env.PATH, HOME: process.env.HOME } };
  try {
    await exec(
      node,
      ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json', '--incremental', '--tsBuildInfoFile', '.tsbuildinfo'],
      options,
    );
  } catch (e) {
    if (typeof e.code !== 'number') throw e;
    return { status: 'invalid', compiler: e.stdout.split('\n').slice(0, 2) };
  }
  const failures = [];
  for (const name of unit) {
    try {
      await exec(node, [name], options);
    } catch (e) {
      if (typeof e.code !== 'number') throw e;
      failures.push(name);
    }
  }
  return { status: failures.length ? 'killed' : 'survived', unit_files_failing: failures };
}
const results = [],
  pending = cases.entries();
async function worker() {
  const cwd = fs.mkdtempSync(path.join(out, 'worker-'));
  try {
    fs.symlinkSync(path.join(root, 'node_modules'), path.join(cwd, 'node_modules'));
    fs.mkdirSync(path.join(cwd, '.cache'));
    for (const file of ['package.json', 'tsconfig.json', 'src', ...unit])
      fs.cpSync(path.join(root, file), path.join(cwd, file), { recursive: true });
    assert.equal((await check(cwd)).status, 'survived', 'clean reader failed');
    for (const [index, [id, file, before, after, mutation]] of pending) {
      const target = path.join(cwd, file),
        original = fs.readFileSync(target, 'utf8');
      fs.writeFileSync(
        target,
        original.replace(before, () => after),
      );
      results[index] = { id, file, mutation, ...(await check(cwd)) };
      fs.writeFileSync(target, original);
    }
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}
await Promise.all(Array.from({ length: Math.min(cases.length, workers) }, worker));
fs.writeFileSync(
  path.join(out, 'details.json'),
  JSON.stringify({ node: (await exec(node, ['--version'])).stdout.trim(), results }, null, 1) + '\n',
);
const not_killed = results.filter((r) => r.status !== 'killed').map((r) => r.id);
console.log(
  JSON.stringify({
    mutants: results.length,
    counts: Object.fromEntries(Object.entries(Object.groupBy(results, (r) => r.status)).map(([k, v]) => [k, v.length])),
    not_killed,
  }),
);
process.exitCode = Number(not_killed.length > 0);
