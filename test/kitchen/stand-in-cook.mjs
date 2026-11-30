// Stand-in for Bun as cook's runtime. Test and e2e fixture only: it builds nothing and fetches nothing.
//
// The adapter starts `<runtime> <entrypoint> install <recipe> --out <build> ... --layout <file> --host-dependency
// <name>=<archive>#sha256=<digest> ... --user-unit <unit>` (src/cook.ts). This script takes the place of <runtime>, as
// test/corpus/stand_in_cook.py does for the corpus, and writes what the adapter reads back: a launcher, a user unit and a
// version 2 host lock. It also unpacks the host dependency the Chronicle package (@animalabs/chronicle) into `<build>/app/node_modules`, so that
// the build has the Chronicle that kitchen's readback reads a store copy with, and writes the mock host (MOCK_HOST below)
// that the launcher starts: one mock turn that opens the store under DATA_DIR and records the bundle-memory state the
// Host records on its first start (connectome-host 760d382d extensions/bundle-memory/strategy.ts `defaultState`).
// The unit text, the build id and the cook version are made up here, and say so.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const MOCK_HOST = '__KITCHEN_MOCK_HOST__';
const sha256 = data => createHash('sha256').update(data).digest('hex');

const argv = process.argv.slice(2);
const [, verb, recipePath] = argv;
const options = {};
for (let index = 3; index < argv.length;) {
  const name = argv[index];
  if (['--no-prompts', '--yes', '--strict'].includes(name)) { index++; continue; }
  (options[name] ??= []).push(argv[index + 1]);
  index += 2;
}
if (verb !== 'install') process.exit(2);
const build = options['--out'][0];
const layout = JSON.parse(fs.readFileSync(options['--layout'][0], 'utf8'));
const recipeBytes = fs.readFileSync(recipePath);
const unit = options['--user-unit'][0];

// Pinned cook's source detection (src/source-detector.ts detectSources, detectExternalServers), as far as a stand-in
// can keep it: under --strict an MCP server without a `source` block (and not npx/uvx, not a websocket url) refuses the
// install; a server marked `source: {external: true}` is installed on the host outside cook, must be a stdio command
// with a literal absolute command and absolute path-like args, and is recorded in the lock as {name, command}
// (src/lockfile.ts lockedExternalServers: sorted, deduplicated). The stand-in fetches and builds no other source.
const recipeJson = JSON.parse(recipeBytes.toString('utf8'));
const external = [], unresolved = [], problems = [];
const pathLike = arg => { const value = arg.startsWith('-') ? (arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : '') : arg;
  return value && !/^[a-z][a-z0-9+.-]*:\/\//iu.test(value) && (value.includes('/') || value.startsWith('.') || value.startsWith('~') || /\.(?:[cm]?js|ts|py)$/u.test(value)) ? value : undefined; };
const literal = value => path.isAbsolute(value) && !value.includes('${');
for (const [name, server] of Object.entries(recipeJson.mcpServers ?? {})) {
  if (server?.source && Object.hasOwn(server.source, 'external')) {
    if (!server.command || server.url || !literal(server.command) || (server.args ?? []).some(arg => pathLike(arg) !== undefined && !literal(pathLike(arg)))) problems.push(name);
    else external.push({ name, command: server.command });
    continue;
  }
  if (server?.source) { console.error('stand-in cook: it fetches and builds no source (' + name + ')'); process.exit(1); }
  if (server?.command === 'npx' || server?.command === 'uvx' || (!server?.command && server?.url)) continue;
  unresolved.push(name);
}
if (problems.length) { console.error('MCP server(s) marked source.external are not launchable as installed: ' + problems.join(', ')); process.exit(1); }
if (argv.includes('--strict') && unresolved.length) { console.error("Recipe(s) reference MCP servers without a 'source' block (strict mode): " + unresolved.join(', ')); process.exit(1); }
const lockedExternal = [...new Map(external.map(entry => [JSON.stringify([entry.name, entry.command]), entry])).values()]
  .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.command < b.command ? -1 : a.command > b.command ? 1 : 0));
const node = options['--node-path'][0];

const app = path.join(build, 'app');
fs.mkdirSync(path.join(app, 'node_modules'), { recursive: true });
fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'connectome-host-stand-in', private: true, type: 'module' }) + '\n');
const dependencies = [];
for (const value of options['--host-dependency'] ?? []) {
  const cut = value.indexOf('=');
  const name = value.slice(0, cut), rest = value.slice(cut + 1);
  const archive = rest.slice(0, rest.lastIndexOf('#sha256=')), digest = rest.slice(rest.lastIndexOf('#sha256=') + 8);
  const listing = spawnSync('tar', ['-xzOf', archive, 'package/package.json'], { encoding: 'utf8' });
  const version = JSON.parse(listing.stdout).version;
  const snapshot = path.join(build, 'host-dependencies', path.basename(archive));
  fs.mkdirSync(path.dirname(snapshot), { recursive: true });
  fs.copyFileSync(archive, snapshot);
  if (name === '@animalabs/chronicle') {
    const target = path.join(app, 'node_modules', '@animalabs', 'chronicle');
    fs.mkdirSync(target, { recursive: true });
    const done = spawnSync('tar', ['-xzf', archive, '-C', target, '--strip-components=1'], { stdio: 'ignore' });
    if (done.status !== 0) process.exit(1);
  }
  dependencies.push({ name, version, sha256: digest, size: fs.statSync(archive).size, originalRange: '^' + version, snapshot,
    packageJsonDelta: { direct: { section: 'dependencies', name, before: '^' + version, after: 'file:' + snapshot },
      override: { section: 'overrides', name, before: null, after: 'file:' + snapshot } } });
}

fs.writeFileSync(path.join(build, 'mock-host.mjs'), MOCK_HOST);
fs.writeFileSync(path.join(build, 'run.sh'), '#!/bin/sh\n# stand-in launcher: one mock turn of the stand-in host, then exit\nset -eu\numask 077\n' +
  'export DATA_DIR=\'' + layout.state + '\'\nexport WORKSPACE_DIR=\'' + layout.workspace + '\'\ncd \'' + layout.state + '\'\n' +
  'exec \'' + node + '\' \'' + path.join(build, 'mock-host.mjs') + '\' \'' + recipePath + '\'\n');
fs.chmodSync(path.join(build, 'run.sh'), 0o755);
fs.writeFileSync(path.join(build, unit), '[Unit]\nDescription=Connectome agent (stand-in cook)\n[Service]\nType=simple\nWorkingDirectory=' + layout.state +
  '\nExecStart=' + path.join(build, 'run.sh') + '\nRestart=on-failure\n[Install]\nWantedBy=default.target\n');
// Match the pinned cook's Anthropic name inventory (prompts.ts and lockfile.ts).
// Extra fixture slots are fixed in the stand-in, never inferred from the engine request.
const providerNames = recipeJson.agent.provider === 'anthropic' ? ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'] : recipeJson.agent.provider === 'openai-responses' ? ['OPENAI_API_KEY'] : [];
const names = [...new Set([...providerNames, ...(/* fixture extra slot names */ [])])];
const healthTool = path.resolve(build, '../../../../../../..', 'tools', 'health');
const outputs = [{ path: 'run.sh', mode: 0o755, sha256: sha256(fs.readFileSync(path.join(build, 'run.sh'))) }];
if (lockedExternal.some(({ name }) => recipeJson.mcpServers[name].args?.[0] === 'serve')) {
  // Match the reviewed Cook's source demotion and split runtime recipe output.
  const lowered = { ...recipeJson, mcpServers: Object.fromEntries(Object.entries(recipeJson.mcpServers)
    .map(([name, { source, ...entry }]) => [name, source === undefined ? entry : { ...entry, sourceMeta: source }])) };
  const file = path.join(layout.config, 'recipes', 'cook-recipe.json');
  const bytes = JSON.stringify(lowered, null, 2) + '\n';
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, bytes, { mode: 0o600 });
  outputs.push({ path: path.relative(build, file), mode: 0o600, sha256: sha256(bytes) });
}
const lock = {
  version: 2, backend: 'host', cook: { version: '0.0.0-stand-in' },
  recipe: { path: recipePath, sha256: sha256(recipeBytes) }, recipePath, createdAt: '2026-11-26T00:00:00.000Z',
  build: { id: sha256(recipeBytes), dir: build },
  connectomeHost: { url: options['--ch-repo'][0], ref: options['--ch-ref'][0], commit: options['--ch-ref'][0] },
  components: [], localExtensions: [],
  requirements: [], credentials: names,
  outputs,
  launch: { kind: 'script', script: 'run.sh', userUnit: unit }, layout, state: { path: layout.state },
  ...(dependencies.length ? { hostDependencies: dependencies } : {}),
  ...(fs.existsSync(healthTool) ? { health: { command: [healthTool] } } : {}),
  ...(lockedExternal.length ? { external: lockedExternal } : {}),
};
fs.writeFileSync(path.join(build, 'connectome.lock'), JSON.stringify(lock, null, 2) + '\n');
fs.appendFileSync(path.join(path.dirname(path.dirname(build)), 'stand-in-cook-calls.jsonl'), JSON.stringify({ argv, environment_names: Object.keys(process.env).sort() }) + '\n');
