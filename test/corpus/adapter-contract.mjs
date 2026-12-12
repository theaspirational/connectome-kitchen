import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { parseArgs, isDeepStrictEqual } from 'node:util';
import { ADAPTER_CONTRACT as contract } from '../../dist/cook.js';
import { here, root, names, world, read, lines, snapshot, write, encode, hash } from './world.mjs';
const {
  values: v,
  positionals: [op],
} = parseArgs({
  allowPositionals: true,
  options: {
    node: { type: 'string', default: process.execPath },
    case: { type: 'string', multiple: true },
    seam: { type: 'string' },
    replace: { type: 'boolean' },
  },
});
assert.ok(['check', 'record'].includes(op));
assert.match(contract, /^kitchen-cook-adapter\/[1-9]\d*$/);
const directory = path.join(here, 'adapter-contract'),
  file = path.join(directory, contract.replace('/', '-') + '.golden');
const kept = fs.existsSync(file) ? JSON.parse(read(file)) : null;
const inputs = [
  'adapter-contract.mjs',
  'adapter_seam.mjs',
  'cook.mjs',
  'example.json',
  'example-trial.json',
  'model.mjs',
  'world.mjs',
  'replay-layout.golden',
  'replay-connectome-example.service.golden',
  'replay-cooked.lock.golden',
  'replay-recipe.golden',
  'replay-run.sh.golden',
]
  .map((s) => 'test/corpus/' + s)
  .concat(['test/fixtures/deploy/catalog.json', 'test/fixtures/deploy/example.json', 'test/tar-fixtures.mjs']);
const fixtures = Object.fromEntries(inputs.sort().map((f) => [f, hash(read(path.join(root, f)))]));
function observe(w) {
  const { build, model, root: target, tools, sandbox } = w;
  const state = model.effective.state_dir;
  for (const p of [build, state]) fs.mkdirSync(p, { mode: 0o700, recursive: true });
  const spec = path.join(build, 'deployment.json');
  write(spec, encode(model.spec), 0o600);
  for (const [name, data] of Object.entries(model.files))
    write(path.join(build, name), Buffer.from(data, 'base64'), 0o600);
  const before = snapshot(sandbox);
  const argv = [
    '--spec',
    spec,
    '--out',
    build,
    '--state',
    state,
    '--runtime',
    tools.runtime,
    '--entrypoint',
    tools.entrypoint,
    '--bun-path',
    tools.bun,
    '--node-path',
    tools.node,
  ];
  const seam = v.seam ? path.resolve(v.seam) : path.join(here, 'adapter_seam.mjs');
  const { status, stdout, stderr } = spawnSync(w.node, [seam, ...argv], {
    cwd: build,
    encoding: 'utf8',
    timeout: 300000,
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: w.home, LANG: 'C.UTF-8' },
  });
  const after = snapshot(sandbox);
  const cook_calls = lines(path.join(target, 'cook-calls.jsonl'));
  for (const row of cook_calls)
    for (const key of ['BUN_INSTALL_CACHE_DIR', 'COOK_PASS_ENV']) assert.ok(row.environment_names.includes(key));
  const result = {
    given: { argv, build: Object.fromEntries(Object.entries(before).filter(([p]) => path.dirname(p) === build)) },
    status,
    stdout,
    stderr,
    cook_calls,
    verify_cook_calls: lines(path.join(target, 'verify-cook-calls.jsonl')),
    removed: Object.keys(before).filter((p) => !(p in after)),
    left: Object.fromEntries(
      Object.entries(after).filter(([p, row]) => !isDeepStrictEqual(row, before[p]) && !p.endsWith('cook-calls.jsonl')),
    ),
  };
  return encode(result)
    .replaceAll(sandbox, '{ROOT}')
    .replaceAll(root, '{KITCHEN}')
    .replaceAll(w.id, '{REQUEST}')
    .replaceAll(/\{ROOT\}\/(opt|usr|srv|home|root)\//g, '{ROOT:$1}/');
}
function normalize(a, b) {
  const pattern = /(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/g;
  assert.equal(a.replace(pattern, '#'), b.replace(pattern, '#'));
  const other = b.match(pattern),
    derived = new Map();
  return JSON.parse(
    a.replace(pattern, (word) => {
      if (word === other.shift()) {
        assert.ok(!derived.has(word));
        return word;
      }
      if (!derived.has(word)) derived.set(word, '{sha256:path-derived:' + (derived.size + 1) + '}');
      return derived.get(word);
    }),
  );
}
function compare(a, b, p = '') {
  if (isDeepStrictEqual(a, b)) return [];
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return [p];
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) => {
    const location = p + '/' + k;
    if (!(k in a) || !(k in b)) return [location + ' (only in the ' + (k in a ? 'expected' : 'actual') + ' output)'];
    return compare(a[k], b[k], location);
  });
}
process.umask(0o022);
fs.mkdirSync(path.join(root, '.cache'), { recursive: true });
const tmp = fs.mkdtempSync(path.join(root, '.cache/adapter-'));
const cases = {};
try {
  for (const name of names)
    if (!v.case || v.case.includes(name)) {
      const run = (label) => observe(world(name, path.join(tmp, label, name), v.node));
      cases[name] = normalize(run('a'), run('bb'));
    }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
assert.ok(Object.keys(cases).length);
const unchanged = isDeepStrictEqual(kept?.fixtures, fixtures);
if (op === 'record') {
  assert.ok(!v.case);
  if (v.seam || (kept && !isDeepStrictEqual(cases, kept.cases) && (unchanged || !v.replace))) {
    console.log(
      "REFUSED: the adapter's output is not the one recorded under " +
        contract +
        ', with the cases and stand-ins as they were. Raise the number of ADAPTER_CONTRACT or review updated fixtures.',
    );
    process.exitCode = 1;
  } else fs.writeFileSync(file, JSON.stringify({ contract, fixtures, cases }, null, 1) + '\n');
} else {
  assert.equal(kept?.contract, contract);
  for (const other of fs.readdirSync(directory).filter((f) => f.endsWith('.golden')))
    assert.ok(
      Number(JSON.parse(read(path.join(directory, other))).contract.split('/')[1]) <= Number(contract.split('/')[1]),
    );
  if (!v.case) assert.deepEqual(Object.keys(kept.cases).sort(), names);
  if (!unchanged) {
    console.log('FAIL: fixture digests changed');
    process.exitCode = 1;
  }
  for (const [name, actual] of Object.entries(cases)) {
    const diff = compare(kept.cases[name], actual);
    for (const where of diff.slice(0, 12)) console.log('  ADAPTER ' + name + ' differs at ' + where);
    console.log(
      (diff.length ? 'FAIL ' : 'PASS ') +
        name +
        ": the adapter's output is " +
        (diff.length ? 'NOT ' : '') +
        'the one recorded under ' +
        contract,
    );
    if (diff.length) process.exitCode = 1;
  }
  if (process.exitCode)
    console.log(
      'For adapter changes raise the number of ADAPTER_CONTRACT in src/cook.ts and record under the new name',
    );
}
