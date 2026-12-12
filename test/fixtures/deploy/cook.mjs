// Offline adapter double. Never fetch or run the recipe.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
const [recipe, out, state] = process.argv.slice(2);
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const { config, pins } = read(recipe);
assert.ok(!('memory' in config.modules));
const names = new Set(config.required_secrets ?? []);
for (const entry of [...Object.values(config.connectors), ...Object.values(config.modules)]) {
  assert.ok(entry.enabled ?? true);
  for (const name of entry.required_secrets ?? []) names.add(name);
}
for (const record of config.secret_files ?? []) names.add(record.env);
const root = path.dirname(path.dirname(out));
fs.appendFileSync(path.join(root, 'cook-calls'), path.basename(out) + '\n');
const fail = path.join(root, 'cook-fail-once');
if (fs.existsSync(fail)) {
  fs.unlinkSync(fail);
  fs.writeFileSync(path.join(out, 'partial'), 'incomplete');
  process.exit(1);
}
fs.writeFileSync(path.join(out, 'run.sh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
const file = 'recipe_file' in config ? path.join(out, 'cook-recipe.json') : recipe;
const commit = pins.runtime['connectome-host'],
  credentials = [...names].sort();
const lock = {
  version: 2,
  backend: 'host',
  state: { path: state },
  cook: { version: '0.0.0-test-only' },
  recipe: { path: file, sha256: hash(file) },
  recipePath: file,
  createdAt: '2026-11-09T00:00:00.000Z',
  build: { id: hash(recipe), dir: out },
  connectomeHost: { url: 'https://example.invalid/runtime.git', ref: commit, commit },
  components: [],
  localExtensions: [],
  requirements: credentials.map((name) => ({ name, envName: name, origin: 'process-env' })),
  credentials,
  outputs: [],
  launch: { kind: 'script', script: 'run.sh' },
};
if (file !== recipe) {
  const servers = read(file).mcpServers ?? {};
  const external = Object.keys(servers)
    .sort()
    .filter((k) => servers[k].source?.external !== undefined)
    .map((name) => ({ name, command: servers[name].command }));
  if (external.length) lock.external = external;
}
fs.writeFileSync(path.join(out, 'connectome.lock'), JSON.stringify(lock));
