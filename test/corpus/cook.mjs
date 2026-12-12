// Offline Cook double. The replay case independently checks adapter arguments against a captured synthetic lock.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
const read = (f) => fs.readFileSync(f, 'utf8');
const json = (f) => JSON.parse(read(f));
const hash = (data) => createHash('sha256').update(data).digest('hex');
const [sandbox, replay, entry, verb, recipePath, ...args] = process.argv.slice(2);
assert.equal(verb, 'install');
const options = {};
for (let i = 0; i < args.length; i++) {
  const key = args[i];
  if (!['--no-prompts', '--yes', '--strict'].includes(key)) (options[key] ??= []).push(args[++i]);
}
const value = (k) => options['--' + k][0],
  build = value('out'),
  unit = value('user-unit');
const out = (name) => path.join(build, name);
const save = (name, data, mode) => {
  fs.writeFileSync(out(name), data);
  fs.chmodSync(out(name), mode);
};
const log = path.join(path.dirname(path.dirname(build)), 'cook-calls.jsonl');
fs.appendFileSync(
  log,
  JSON.stringify({
    argv: [process.argv[1], entry, verb, recipePath, ...args],
    cwd: process.cwd(),
    environment_names: Object.keys(process.env).sort(),
  }) + '\n',
);
const digest = hash(read(recipePath)),
  layout = json(value('layout'));
const deps = (options['--host-dependency'] ?? []).map((word) => {
  const [, name, archive, sha256] = /^([^=]+)=(.*)#sha256=(.*)$/.exec(word);
  const bytes = fs.readFileSync(archive);
  assert.equal(hash(bytes), sha256);
  const data = gunzipSync(bytes);
  const version = JSON.parse(data.subarray(512, data.indexOf(0, 512)).toString()).version;
  return { name, version, archive, sha256, size: bytes.length };
});
if (replay === 'replay') {
  const fixture = (name) =>
    read(path.join(import.meta.dirname, 'replay-' + name + '.golden'))
      .replaceAll(/\{ROOT:(\w+)\}/g, sandbox + '/$1')
      .replaceAll('{REQUEST}', path.basename(build));
  const lock = JSON.parse(fixture('cooked.lock'));
  assert.equal(lock.recipePath, recipePath);
  assert.equal(lock.build.dir, build);
  assert.equal(lock.connectomeHost.url, value('ch-repo'));
  assert.equal(lock.connectomeHost.commit, value('ch-ref'));
  for (const name of ['bun', 'node']) assert.equal(lock.engines[name].path, value(name + '-path'));
  assert.deepEqual(lock.layout, layout);
  assert.equal(lock.launch.script, out('run.sh'));
  assert.equal(lock.launch.userUnit, out(unit));
  assert.deepEqual(
    lock.hostDependencies.map((d) => d.name),
    deps.map((d) => d.name),
  );
  fs.mkdirSync(out('host-inputs'), { mode: 0o700 });
  for (const [i, d] of deps.entries()) {
    const row = lock.hostDependencies[i];
    assert.deepEqual([row.sha256, row.size, row.snapshot], [d.sha256, d.size, out('host-inputs/' + d.sha256 + '.tgz')]);
    fs.copyFileSync(d.archive, row.snapshot);
    fs.chmodSync(row.snapshot, 0o400);
  }
  const recipe = JSON.parse(fixture('recipe'));
  assert.equal(read(recipePath), JSON.stringify(recipe, null, 2) + '\n');
  lock.recipe.sha256 = digest;
  for (const row of lock.outputs) {
    if (row.path.endsWith('/cook-recipe.json')) assert.equal(row.sha256, hash('synthetic host recipe'));
    else {
      assert.ok([unit, 'run.sh'].includes(row.path));
      const data = fixture(row.path);
      save(row.path, data, row.mode);
      row.sha256 = hash(data);
    }
  }
  save('.cook-layout.json', fixture('layout'), 0o600);
  save('connectome.lock', JSON.stringify(lock, null, 2) + '\n', 0o600);
} else {
  const recipe = json(recipePath),
    { config } = json(out('deployment.json'));
  const launcher = '#!/bin/sh\n# stand-in launcher: the corpus starts nothing\nexit 0\n';
  save('run.sh', launcher, 0o755);
  save(
    unit,
    '[Unit]\nDescription=Connectome agent (stand-in cook)\n[Service]\nType=simple\nWorkingDirectory=' +
      layout.state +
      '\nExecStart=' +
      out('run.sh') +
      '\nRestart=on-failure\n[Install]\nWantedBy=default.target\n',
    0o644,
  );
  const names = new Set(config.required_secrets ?? []);
  for (const r of config.secret_files ?? []) names.add(r.env);
  for (const [name, r] of Object.entries(recipe.requirements ?? {})) names.add(r?.exposeAs ?? name);
  const credentials = [...names].sort();
  const lock = {
    version: 2,
    backend: 'host',
    cook: { version: '0.0.0-stand-in' },
    recipe: { path: recipePath, sha256: digest },
    recipePath,
    createdAt: '2026-11-15T00:00:00.000Z',
    build: { id: digest, dir: build },
    connectomeHost: { url: value('ch-repo'), ref: value('ch-ref'), commit: value('ch-ref') },
    components: [],
    localExtensions: [],
    requirements: credentials.map((name) => ({ name, envName: name, origin: 'process-env' })),
    credentials,
    outputs: [{ path: 'run.sh', mode: 0o755, sha256: hash(launcher) }],
    launch: { kind: 'script', script: 'run.sh', userUnit: unit },
    layout,
    state: { path: layout.state },
  };
  const servers = recipe.mcpServers ?? {};
  const external = Object.keys(servers)
    .sort()
    .filter((k) => servers[k].source?.external !== undefined)
    .map((name) => ({ name, command: servers[name].command }));
  if (external.length) lock.external = external;
  if (deps.length)
    lock.hostDependencies = deps.map(({ name, version, archive, sha256, size }) => {
      const snapshot = out('host-dependencies/' + path.basename(archive)),
        originalRange = '^' + version;
      return {
        name,
        version,
        sha256,
        size,
        originalRange,
        snapshot,
        packageJsonDelta: {
          direct: { section: 'dependencies', name, before: originalRange, after: 'file:' + snapshot },
          override: { section: 'overrides', name, before: null, after: 'file:' + snapshot },
        },
      };
    });
  const sorted = (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v;
  save('connectome.lock', JSON.stringify(lock, sorted, 2) + '\n', 0o644);
}
