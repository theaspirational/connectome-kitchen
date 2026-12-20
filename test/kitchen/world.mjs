// A clean world for kitchen standalone operations: an empty home, a prepared inputs directory and a declaration. Test and e2e fixture.
//
//   world({ scratch, node, account, cookRepo?, chronicle?, loginctl? })
//
// Everything is made here from nothing, offline, but for two optional real inputs: `cookRepo`, a cook repository that
// holds the reviewed COOK_COMMIT (then the engine's own `verify_cook` holds the cook checkout, and no adapter seam is
// needed), and `chronicle`, the directory of the real Chronicle package (@animalabs/chronicle) (then the stand-in Host writes its state with the real Chronicle
// and readback inspects the resulting copied logs). Without them a synthetic cook repository stands in (the tests then start the corpus adapter
// seam, test/corpus/adapter_seam.mjs) and test/kitchen/fake-chronicle does.
//
// What stands in, and says so in the inputs: Bun (`bun`, a shell wrapper around stand-in-cook.mjs, which builds
// nothing), the Host (`mock-host.mjs`, written into the build by the stand-in cook), OKFy (`OKFY`: a system interpreter
// and a root-owned text file as its script, never run), the host repository and the framework, context-manager and membrane archives (synthetic). The memory
// seed pack is synthetic and has the Host's layout: dna/, core/, notes/, meta/purpose.md, meta/extraction-plan.md,
// protocols/memory.md. No file here holds a token.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { COOK_COMMIT } from '../../dist/cook.js';
import { parseDeclaration } from '../../dist/kitchen/yaml.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '../..');
export const BUNDLE_ENTRY = 'dist/kitchen-0.1.0.mjs';
export const BUNDLE_CLI = path.join(ROOT, BUNDLE_ENTRY);

/** The local check is another CLI invocation; it must not fall back to the dev entry. */
export function assertBundleDropin(file) {
  assert.equal(typeof file, 'string', 'start must name its local-check drop-in');
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  assert.ok(lines.some(line => line.startsWith('ExecStartPre=') &&
    line.includes(` ${process.execPath} ${BUNDLE_CLI} verify --local --locator `)),
    'the local-check drop-in must run ' + BUNDLE_ENTRY);
}

export const sha256 = data => createHash('sha256').update(data).digest('hex');
export const sha256File = file => sha256(fs.readFileSync(file));

const GIT_ENV = { PATH: '/usr/bin:/bin', HOME: '/nonexistent', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', LC_ALL: 'C',
  GIT_AUTHOR_NAME: 'Seed Author', GIT_AUTHOR_EMAIL: 'seed@example.invalid', GIT_AUTHOR_DATE: '2026-11-01T00:00:00Z',
  GIT_COMMITTER_NAME: 'Seed Author', GIT_COMMITTER_EMAIL: 'seed@example.invalid', GIT_COMMITTER_DATE: '2026-11-01T00:00:00Z' };
export function git(args, cwd = '/') {
  const done = spawnSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8' });
  if (done.status !== 0) throw new Error('git ' + args.join(' ') + ': ' + done.stderr);
  return done.stdout.trim();
}
function write(file, content, mode = 0o644) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  fs.chmodSync(file, mode);
}
/** A repository of `files`, one commit on `main`; returns its directory and commit. */
function repository(directory, files) {
  fs.mkdirSync(directory, { recursive: true });
  git(['init', '--quiet', '--initial-branch=main', directory]);
  for (const [name, content] of Object.entries(files)) write(path.join(directory, name), content.text ?? content, content.mode ?? 0o644);
  git(['-C', directory, 'add', '--all']);
  git(['-C', directory, 'commit', '--quiet', '-m', 'seed']);
  return git(['-C', directory, 'rev-parse', 'HEAD']);
}
function bundle(directory, ref, out) {
  git(['-C', directory, 'bundle', 'create', '--quiet', out, ref]);
  return out;
}
/** An npm-pack archive: `package/` with a package.json, deterministic bytes. */
export function npmArchive(staging, out, manifest, extra = null) {
  const pkg = path.join(staging, 'package');
  fs.rmSync(staging, { recursive: true, force: true });
  if (extra) fs.cpSync(extra, pkg, { recursive: true });
  else fs.mkdirSync(pkg, { recursive: true });
  if (!extra) write(path.join(pkg, 'index.js'), '// synthetic package for kitchen fixtures\n');
  if (manifest) write(path.join(pkg, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  const tar = spawnSync('tar', ['--sort=name', '--mtime=@0', '--owner=0', '--group=0', '--numeric-owner', '-C', staging, '-cf', '-', 'package'], { maxBuffer: 1 << 30 });
  if (tar.status !== 0) throw new Error('tar failed');
  const gzip = spawnSync('gzip', ['-n', '-9'], { input: tar.stdout, maxBuffer: 1 << 30 });
  if (gzip.status !== 0) throw new Error('gzip failed');
  fs.writeFileSync(out, gzip.stdout);
  fs.rmSync(staging, { recursive: true, force: true });
  return out;
}

// The Git form runs Kitchen on Node (its archive reader is verified on Node only; src/kitchen/system-tools.ts). When the
// suite runs on Bun, Git-form fixtures run Kitchen on the machine's Node and pin it; prebuilt releases run it on Bun.
export const ADAPTER_NODE = process.versions.bun === undefined ? undefined
  : [...(process.env.PATH ?? '').split(':').filter(dir => path.isAbsolute(dir)), '/usr/local/bin', '/usr/bin'].map(dir => path.join(dir, 'node'))
    .find(file => { try { return fs.statSync(file).isFile(); } catch { return false; } });

// A mock start never executes the external. Exercise the interpreter form with
// a root-maintained executable and an inert, non-executable system file.
export const OKFY = (() => {
  const command = ['/usr/local/bin/node', '/usr/bin/node', '/usr/local/bin/bun', '/usr/bin/python3']
    .find(file => fs.existsSync(file) && fs.statSync(file).uid === 0);
  const script = ['/usr/share/common-licenses/Apache-2.0', '/usr/share/common-licenses/GPL-3', '/usr/lib/os-release'].find(file => fs.existsSync(file));
  const info = fs.statSync(script);
  if (!command || info.uid !== 0 || (info.mode & 0o133) !== 0) throw new Error('need a root-owned interpreter and read-only fixture');
  return { command, script };
})();

export const DNA_FILES = {
  'dna/10-discipline.md': '---\ntype: Protocol\ntitle: Discipline\n---\nKeep to the facts you were given. Synthetic DNA for kitchen fixtures.\n',
  'dna/20-disclosure.md': 'Say what you do not know. Synthetic DNA for kitchen fixtures.\n',
};
export const PACK_FILES = {
  ...DNA_FILES,
  'core/identity.md': '---\ntype: Memory\ntitle: Identity\n---\nA synthetic agent of the kitchen fixtures.\n',
  'notes/.keep': '',
  'meta/purpose.md': '---\ntitle: Purpose\nwrite_policy: proposals\ndirect:\n  prefixes: [core/, notes/]\n---\nThe synthetic pack of the kitchen fixtures.\n',
  'meta/extraction-plan.md': '---\ntitle: Extraction plan\ntypes: [Memory, Protocol]\n---\nWhat Review may write.\n',
  'protocols/memory.md': '---\ntype: Protocol\ntitle: Memory\n---\nHow memory is reviewed.\n',
};

export function world({ scratch, node, account, cookRepo = null, chronicle = null, loginctl = null, name = 'kitchen-e2e', network = 'public', packFiles = PACK_FILES, declDna = DNA_FILES, plain = false, liveDigest = null, extraSlotDigests = {}, connectorOwners = null, connectorWatch = [], observe = false, holdHost = false, gitIdentity = { name: 'Kitchen Fixture Agent', email: 'kitchen-e2e@example.invalid' }, seed = null }) {
  fs.mkdirSync(scratch, { recursive: true, mode: 0o700 });
  fs.chmodSync(scratch, 0o700);
  const home = path.join(scratch, 'home'), work = path.join(scratch, 'work'), tools = path.join(scratch, 'tools');
  const inputs = path.join(home, 'inputs'), source = path.join(work, 'inputs');
  for (const directory of [home, inputs, source, work, tools, path.join(scratch, 'xdg')]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 });

  // The memory seed pack, the host repository and cook: Git bundles.
  // `seed: {bundle, commit}`: an existing seed bundle (branch main), used byte for byte instead of the synthetic one.
  let seedCommit;
  if (seed) { fs.copyFileSync(seed.bundle, path.join(source, 'memory-seed.bundle')); seedCommit = seed.commit; }
  else {
    seedCommit = repository(path.join(work, 'seed'), packFiles);
    bundle(path.join(work, 'seed'), 'main', path.join(source, 'memory-seed.bundle'));
  }
  const hostCommit = repository(path.join(work, 'host'), { 'README.md': 'Synthetic connectome-host stand-in for kitchen fixtures. It is never built.\n' });
  bundle(path.join(work, 'host'), 'main', path.join(source, 'connectome-host.bundle'));
  let cookCommit;
  if (cookRepo) {
    git(['clone', '--quiet', '--bare', '--no-hardlinks', cookRepo, path.join(work, 'cook.git')]);
    git(['-C', path.join(work, 'cook.git'), 'update-ref', 'refs/heads/kitchen-pin', COOK_COMMIT]);
    bundle(path.join(work, 'cook.git'), 'refs/heads/kitchen-pin', path.join(source, 'cook.bundle'));
    cookCommit = COOK_COMMIT;
  } else {
    cookCommit = repository(path.join(work, 'cook'), { 'bin/cook': { text: '#!/bin/sh\necho synthetic cook >&2\nexit 1\n', mode: 0o755 }, 'README.md': 'Synthetic cook.\n' });
    bundle(path.join(work, 'cook'), 'main', path.join(source, 'cook.bundle'));
  }

  // Host npm dependencies: the framework, context-manager and membrane synthetic, Chronicle real or fake.
  const commits = { af: 'a'.repeat(39) + '1', cm: 'c'.repeat(39) + '2', membrane: 'd'.repeat(39) + '3' };
  const scope = '@' + 'animalabs';
  npmArchive(path.join(work, 'pkg'), path.join(source, 'agent-framework.tgz'), { name: scope + '/agent-framework', version: '0.34.0', gitHead: commits.af });
  npmArchive(path.join(work, 'pkg'), path.join(source, 'context-manager.tgz'), { name: scope + '/context-manager', version: '0.27.0', gitHead: commits.cm });
  npmArchive(path.join(work, 'pkg'), path.join(source, 'membrane.tgz'), { name: scope + '/membrane', version: '0.10.4', gitHead: commits.membrane });
  const chronicleDir = chronicle ?? path.join(HERE, 'fake-chronicle');
  npmArchive(path.join(work, 'pkg'), path.join(source, 'chronicle.tgz'), null, chronicleDir);
  const chronicleVersion = JSON.parse(fs.readFileSync(path.join(chronicleDir, 'package.json'), 'utf8')).version;

  // The stand-ins: Bun (cook's runtime), OKFy's launcher.
  const mockHost = fs.readFileSync(path.join(HERE, 'mock-host.mjs'), 'utf8')
    .replace('/* fixture hold host */ false', String(holdHost))
    .replace('/* fixture digest */ null', JSON.stringify(liveDigest))
    .replace('/* fixture extra slot digests */ {}', JSON.stringify(extraSlotDigests))
    // With `connectorOwners` (value digest -> the one server that may hold it, or null), the stand-in Host starts each
    // stdio server as connector stand-ins that report their environment names to tools/connector-children.jsonl.
    // `connectorWatch` names the variables whose value digests each stand-in reports too (a digest, never a value).
    .replace('/* fixture connector children */ null', JSON.stringify(connectorOwners && { owners: connectorOwners, watch: connectorWatch,
      model: pathToFileURL(path.join(HERE, 'host-child-env.mjs')).href, out: path.join(tools, 'connector-children.jsonl') }));
  const standIn = fs.readFileSync(path.join(HERE, 'stand-in-cook.mjs'), 'utf8')
    .replace("'__KITCHEN_MOCK_HOST__'", JSON.stringify(mockHost))
    .replace("'__KITCHEN_TOOLS__'", JSON.stringify(tools));
  // Run as the Host admission CLI (`--admission-only`), it is test/kitchen/admission-stand-in.mjs instead.
  write(path.join(source, 'bun'), '#!/bin/sh\n# Stand-in for Bun as cook\'s runtime (kitchen fixture): it builds nothing and fetches nothing.\n' +
    'case " $* " in *" --admission-only "*) exec \'' + node + '\' \'' + path.join(HERE, 'admission-stand-in.mjs') + '\' \'' + tools + '\' "$@" ;; esac\nnode=\nprev=\n' +
    'for arg in "$@"; do [ "$prev" = --node-path ] && node=$arg; prev=$arg; done\nexec "$node" --input-type=module - "$@" <<\'KITCHEN_STAND_IN_COOK\'\n' + standIn + '\nKITCHEN_STAND_IN_COOK\n', 0o755);
  // OKFy is installed on the host outside cook, as the engine runs an external server with private data: a
  // root-maintained interpreter and a root-maintained, non-executable script. The fixture has no OKFy: it pins a
  // root-maintained text file of this host as the script (OKFY.script), which a mock start never runs.

  const paths = {
    base: path.join(home, '.local/share/connectome'), unit_dir: path.join(home, '.config/systemd/user'),
    secrets_file: path.join(home, '.config/connectome-secrets', name + '.json'),
    state: path.join(home, '.local/share/connectome-state', name), store: path.join(home, '.local/state/connectome', name),
  };
  paths.pack = path.join(paths.state, 'pack');
  const dna = dnaOf(declDna);
  const recipe = {
    name: 'Kitchen fixture agent', description: 'Synthetic bundle-memory agent of the kitchen fixtures (mock provider).',
    agent: { name: 'KitchenFixture', model: null, systemPrompt: '', strategy: { type: 'bundle-memory', maxMessageTokens: 10000 }, provider: null,
      mock: { echoMode: false, defaultResponse: 'Synthetic host turn complete.' } },
    extensions: { 'bundle-memory': { kind: 'strategy', path: '../../../extensions/bundle-memory/index.ts',
      config: { bundlePath: paths.pack, dnaPath: 'dna', coreDir: 'core', notesDir: 'notes', dnaSha256: dna } } },
    modules: { history: true, workspace: false, instructions: false },
    mcpServers: { memory: { command: OKFY.command, args: [OKFY.script, 'serve', paths.pack], source: { external: true }, toolPrefix: 'memory',
      enabledTools: ['okfy_show', 'okfy_overview', 'okfy_query', 'okfy_write', 'okfy_propose', 'okfy_history'] } },
  };
  if (plain) {
    delete recipe.extensions;
    delete recipe.mcpServers;
    delete recipe.agent.strategy;
    recipe.description = 'Synthetic plain agent with no plugin or external server.';
  }
  write(path.join(source, 'recipe.json'), JSON.stringify(recipe, null, 2) + '\n');

  // The service manager stand-in, for tests and the e2e: a fake user manager that runs no service.
  write(path.join(tools, 'systemctl'), fs.readFileSync(path.join(HERE, 'fake-systemctl'), 'utf8')
    .replace('__UNIT_DIR__', "'" + paths.unit_dir + "'").replace('__NODE__', "'" + node + "'")
    .replace('__UNIT_CHILD__', "'" + path.join(HERE, 'unit-child.mjs') + "'")
    .replace('__OBSERVE__', observe ? 'yes' : 'no'), 0o755);
  if (observe) {
    const capture = record => '#!/bin/sh\nexec ' + node + ' ' + path.join(HERE, 'observe.mjs') + ' ' + path.join(tools, record) + ' "$@"\n';
    write(path.join(tools, 'health'), capture('health.jsonl'), 0o755);
  }
  write(path.join(tools, 'sudo'), '#!/bin/sh\nset -eu\nprintf "%s\\n" "$*" >>"$0.calls"\n[ "$1" = -n ]\nshift\nexec "$@"\n', 0o755);
  if (loginctl === null) {
    write(path.join(tools, 'loginctl'), '#!/bin/sh\n# Stand-in for loginctl (kitchen fixture): Linger as the file beside it says; enable-linger sets it.\n' +
      'if [ "$1" = enable-linger ]; then echo yes >"$(dirname "$0")/linger"; exit 0; fi\ncat "$(dirname "$0")/linger"\n', 0o755);
    write(path.join(tools, 'linger'), 'yes\n');
  }
  if (!plain) fs.copyFileSync(path.join(ROOT, 'dist/plugins/bundle-memory.mjs'), path.join(source, 'bundle-memory.mjs'));
  const objects = {};
  for (const file of fs.readdirSync(source)) {
    if (plain && file === 'memory-seed.bundle') continue;
    objects[file] = putObject(inputs, file, fs.readFileSync(path.join(source, file)));
  }
  const pin = file => path.basename(path.dirname(objects[file]));
  const declaration = [
    '# A kitchen standalone declaration (connectome.kitchen-agent/v1), written by test/kitchen/world.mjs.',
    'schema: connectome.kitchen-agent/v1',
    'name: ' + name, 'user: ' + account, 'home: ' + home,
    'paths:', '  base: ' + paths.base, '  root: ' + paths.base + '/' + name, '  unit_dir: ' + paths.unit_dir, '  secrets_file: ' + paths.secrets_file, '  state: ' + paths.state, '  data_dir: ' + paths.store,
    'tools:', '  systemctl: ' + path.join(tools, 'systemctl'), '  sudo: ' + path.join(tools, 'sudo'), '  loginctl: ' + (loginctl ?? path.join(tools, 'loginctl')), '  git: /usr/bin/git',
    'inputs:', '  dir: ' + inputs,
    'build:', '  network: ' + network,
    ...(!plain && gitIdentity ? ['git: {name: "' + gitIdentity.name + '", email: ' + gitIdentity.email + '}   # written to the new pack\'s .git/config only'] : []),
    'pins:',
    '  node: {version: 24.14.0, sha256: ' + sha256File(ADAPTER_NODE ?? node) + '}',
    '  bun: {version: 1.4.4, input: bun, sha256: ' + pin('bun') + '}   # a stand-in',
    '  cook: {commit: ' + cookCommit + ', input: cook.bundle, sha256: ' + pin('cook.bundle') + '}',
    '  host: {commit: ' + hostCommit + ', input: connectome-host.bundle, sha256: ' + pin('connectome-host.bundle') + '}',
    '  packages:',
    '    agent-framework: {name: "' + scope + '/agent-framework", version: 0.34.0, commit: ' + commits.af + ', input: agent-framework.tgz, sha256: ' + pin('agent-framework.tgz') + '}',
    '    context-manager: {name: "' + scope + '/context-manager", version: 0.27.0, commit: ' + commits.cm + ', input: context-manager.tgz, sha256: ' + pin('context-manager.tgz') + '}',
    '    membrane:',
    '      name: "' + scope + '/membrane"', '      version: 0.10.4', '      commit: ' + commits.membrane, '      input: membrane.tgz', '      sha256: ' + pin('membrane.tgz'),
    '    chronicle: {name: "' + scope + '/chronicle", version: ' + chronicleVersion + ', input: chronicle.tgz, sha256: ' + pin('chronicle.tgz') + '}',
    'agent:', '  provider: ' + (liveDigest ? 'anthropic' : 'mock'), '  model: mock-model', '  recipe: {input: recipe.json, sha256: ' + pin('recipe.json') + '}', '  secrets: ' + (liveDigest ? '[ANTHROPIC_API_KEY]' : '[]'),
    ...(!plain ? [
      'state:', '  pack:', '    kind: git',
      '    seed: {input: memory-seed.bundle, sha256: ' + pin('memory-seed.bundle') + ', commit: ' + seedCommit + '}',
      'externals:', '  memory: {commit: ' + 'e'.repeat(39) + '4' + ', command: ' + OKFY.command + ', script: ' + OKFY.script + ', sha256: ' + sha256File(OKFY.script) + ', data: pack}',
      'plugin: {input: bundle-memory.mjs, sha256: ' + pin('bundle-memory.mjs') + ', capabilities: [check, state], readback: [pack, data_dir]}',
    ] : []), '',
  ].join('\n');
  const decl = path.join(scratch, 'agent.yaml');
  write(decl, declaration, 0o600);
  return { scratch, home, inputs, objects, tools, work, decl, paths, root: paths.base + '/' + name, name, unit: 'connectome-' + name + '.service', seedCommit, cookCommit, dna, recipe };
}

/**
 * A private sandbox for a kitchen test: a fresh 0700 directory directly under the account's home, removed by the
 * caller. The unit's own `verify --local` runs with no host model, and the engine's private-data rule for the pack
 * (check_external_data_arg) refuses group/other-writable ancestors, which a checkout may well have.
 */
export function privateScratch(label) {
  const directory = fs.mkdtempSync(path.join(os.homedir(), '.kitchen-test-' + label + '-'));
  fs.chmodSync(directory, 0o700);
  return directory;
}

/** The DNA digest of `dna/` files, computed here independently of the plugin (same manifest encoding). */
export function dnaOf(files) {
  const entries = Object.entries(files).filter(([name]) => name.startsWith('dna/')).sort(([a], [b]) => (a < b ? -1 : 1));
  const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  const hash = createHash('sha256').update('connectome.bundle-memory.dna.manifest.v1\0').update(u32(entries.length));
  for (const [name, text] of entries) {
    const id = Buffer.from(name, 'ascii'), bytes = Buffer.from(text, 'utf8');
    hash.update(u32(id.length)).update(id).update(u32(bytes.length)).update(bytes);
  }
  return hash.digest('hex');
}

/** Whether a CLI call is about a prebuilt release (an offline bundle install, or a declaration extending one). */
function prebuiltCall(argv) {
  if (argv.includes('--bundle') || argv.some(word => word.startsWith('bundle:'))) return true;
  const at = argv.indexOf('--decl');
  if (at < 0) return false;
  try { return /source["']?\s*:\s*["']?bundle:/u.test(fs.readFileSync(argv[at + 1], 'utf8')); } catch { return false; }
}

/** Runs the CLI as a fresh process with only the environment a clean account login gives. */
export function kitchen(w, node, argv, { cli = BUNDLE_CLI, driver = null, extraEnv = {}, stdin = undefined, stdio = undefined, shell = null } = {}) {
  const account = os.userInfo().username;
  const env = { HOME: w.home, USER: account, LOGNAME: account, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR ?? '', ...extraEnv };
  if (process.versions.bun !== undefined && node === process.execPath && ADAPTER_NODE && !prebuiltCall(argv)) node = ADAPTER_NODE;
  const words = [node, ...(driver ? [driver, w.scratch, ...argv] : [cli, ...argv])];
  const done = spawnSync(shell ? '/bin/sh' : words[0], shell ? ['-c', shell, 'fixture', ...words] : words.slice(1),
    { env, input: stdin, stdio, encoding: 'utf8', cwd: w.home, maxBuffer: 64 << 20 });
  const lines = (done.stdout ?? '').split('\n').filter(Boolean);
  let receipt = null;
  try { receipt = JSON.parse(lines.at(-1) ?? 'null'); } catch { /* none */ }
  return { status: done.status, stdout: done.stdout ?? '', stderr: done.stderr ?? '', lines: lines.length, receipt, env };
}

/** Fixtures for offline-reader tests can populate objects without using fetch. */
export function putObject(store, input, bytes) {
  const file = path.join(store, 'objects', sha256(bytes), path.basename(input));
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    write(file, bytes, input === 'bun' ? 0o500 : 0o400);
  }
  return file;
}
export function repinRecipe(w, bytes) {
  const old = sha256File(w.objects['recipe.json']);
  const file = putObject(w.inputs, 'recipe.json', bytes);
  fs.writeFileSync(w.decl, fs.readFileSync(w.decl, 'utf8').replace(old, sha256File(file)));
  w.objects['recipe.json'] = file;
}

export function stageTemplate(w, bytes, source = 'example.invalid/team/template') {
  const file = putObject(w.inputs, 'template.yaml', bytes);
  return { file, pin: { source, commit: 'b'.repeat(40), sha256: sha256File(file) } };
}

/** Split the fixture into disjoint layers; the template is a hand-staged JSON document (also valid YAML). */
export function splitTemplate(w) {
  const { schema, name, user, home, paths, tools, inputs, git, settings, agreed, launch, agent, ...owned } =
    parseDeclaration(fs.readFileSync(w.decl, 'utf8'));
  const { model, ...fixed } = agent;
  const template = { schema, ...owned, agent: { ...fixed, model: 'template-default' } };
  const bytes = Buffer.from(JSON.stringify(template, null, 2) + '\n');
  const { file, pin } = stageTemplate(w, bytes);
  const instance = { schema, extends: pin, name, user, home, paths, tools, inputs, git, settings, agreed, launch, agent: { model } };
  fs.writeFileSync(w.decl, JSON.stringify(instance, null, 2) + '\n');
  return { file, pin, template, bytes, instance };
}


// A template recipe with no instance-specific paths, model or setting baked into the pin.
export function bindRecipe(w, plain) {
  const recipe = structuredClone(w.recipe);
  recipe.name = null;
  recipe.description = null;
  const bindings = [
    '    - {at: /name, value: name}',
    '    - {at: /description, value: parameters.greeting}',
  ];
  if (!plain) {
    recipe.extensions['bundle-memory'].config.bundlePath = null;
    const server = recipe.mcpServers.memory;
    server.command = server.args[0] = server.args[2] = null;
    bindings.push(
      '    - {at: /extensions/bundle-memory/config/bundlePath, value: state.pack}',
      '    - {at: /mcpServers/memory/command, value: externals.memory.command}',
      '    - {at: /mcpServers/memory/args/0, value: externals.memory.script}',
      '    - {at: /mcpServers/memory/args/2, value: state.pack}',
    );
  }
  repinRecipe(w, JSON.stringify(recipe));
  const decl = fs.readFileSync(w.decl, 'utf8').replace(/^  secrets: .*$/mu, line => line + '\n  bindings:\n' + bindings.join('\n'));
  fs.writeFileSync(w.decl, decl + 'parameters: {greeting: {kind: text, default: hello}}\n');
}
