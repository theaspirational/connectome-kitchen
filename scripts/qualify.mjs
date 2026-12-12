#!/usr/bin/env node
// Run the same archive and unit checks on each supported reader runtime.
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

const root = path.dirname(import.meta.dirname);
const { values } = parseArgs({
  options: { node: { type: 'string', multiple: true }, 'log-dir': { type: 'string' }, help: { type: 'boolean' } },
});
if (values.help) {
  console.log('node scripts/qualify.mjs --node PATH [--node PATH ...] [--log-dir DIR]');
  process.exit(0);
}
const nodes = values.node ?? (process.env.KITCHEN_QUALIFY_NODES ?? '').split(path.delimiter).filter(Boolean);
const reader = fs.readFileSync(path.join(root, 'src/pylike/tarfile.ts'), 'utf8');
const list = /^export const STEPWISE_RUNTIMES: readonly string\[\] = \[([^\]]+)\];$/m.exec(reader)?.[1];
if (!list) throw Error('Cannot read STEPWISE_RUNTIMES');
const required = [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort();
const binaries = new Map();
for (const name of nodes) {
  const file = fs.realpathSync(name);
  const version = execFileSync(file, ['--version'], { encoding: 'utf8' }).trim().replace(/^v/, '');
  if (!binaries.has(version)) binaries.set(version, file);
}
const versions = [...binaries.keys()].sort();
if (!required.length || versions.join() !== required.join()) {
  console.error(
    'qualify needs one Node binary for each verified version (' +
      required.join(', ') +
      '). Pass --node for each, or set KITCHEN_QUALIFY_NODES.',
  );
  process.exit(2);
}
const logs = path.resolve(values['log-dir'] ?? path.join(root, '.cache/qualify'));
fs.mkdirSync(logs, { recursive: true });
function digest() {
  const hash = createHash('sha256'),
    dir = path.join(root, 'dist');
  for (const file of fs.readdirSync(dir, { recursive: true }).sort()) {
    const target = path.join(dir, file);
    if (fs.statSync(target).isFile())
      hash.update('dist/' + file + '\0').update(createHash('sha256').update(fs.readFileSync(target)).digest());
  }
  return hash.digest('hex');
}
const started = performance.now(),
  steps = [],
  dist_sha256 = {};
const elapsed = (start) => Math.round((performance.now() - start) / 100) / 10;
const tests = (name) =>
  fs
    .readdirSync(path.join(root, 'test', name))
    .filter((f) => f.endsWith('.test.js'))
    .sort()
    .map((f) => 'test/' + name + '/' + f);
for (const version of versions) {
  const node = binaries.get(version);
  const env = { ...process.env, PATH: path.dirname(node) + path.delimiter + process.env.PATH };
  for (const [step, command, ...args] of [
    ['typecheck', 'npm', 'run', 'typecheck'],
    ['build', 'npm', 'run', 'build'],
    ['unit', node, '--test', ...tests('unit')],
    ['boundary', node, '--test', ...tests('qualify')],
  ]) {
    const start = performance.now(),
      fd = fs.openSync(path.join(logs, step + '-node-' + version + '.log'), 'w');
    let result;
    try {
      result = spawnSync(command, args, { cwd: root, env, stdio: ['ignore', fd, fd] });
    } finally {
      fs.closeSync(fd);
    }
    const exit = result.status ?? 1,
      seconds = elapsed(start);
    steps.push({ node: version, step, exit, seconds });
    console.log('node', version, step, 'exit=' + exit, seconds + 's');
    if (step === 'build' && !exit) dist_sha256[version] = digest();
  }
}
const same = Object.keys(dist_sha256).length === versions.length && new Set(Object.values(dist_sha256)).size === 1;
const passed = same && steps.every((s) => s.exit === 0);
console.log(
  JSON.stringify({
    nodes: versions,
    steps,
    compiled_output_is_the_same_under_every_node: same,
    dist_sha256,
    seconds: elapsed(started),
    logs,
    passed,
  }),
);
process.exitCode = Number(!passed);
