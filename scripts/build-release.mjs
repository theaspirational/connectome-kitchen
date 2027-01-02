/**
 * A release of this checkout for one system from an earlier Linux release: the same connectors and plain dependencies,
 * byte for byte, with this checkout's Kitchen, plugin and connector launchers and the template repository's recipe,
 * questions and seed. For macOS, what a machine must run is exchanged for its darwin-arm64 build of the same version;
 * everything else is the same on both systems.
 *
 *   bun scripts/build-release.mjs <macos-arm64|ubuntu-24.04-x86_64> <unpacked linux release> <new output directory> --template <checkout>
 *     [--host <checkout> --agent-framework <checkout> [--context-manager <checkout>]] [--okfy <checkout>] [--telegram <checkout>] [--release <name>] [--host-build <n>]
 *                                                                                                     (after bun run build)
 * - recipe.json, seed.bundle, those of the other kinds of agent (variants) and template.yaml's settings, what binds them (for each route its own) and questions, the agent's own name and
 *   its first note: from --template, the template's repository (recipe.json, template.yaml and setup.json). A recipe names the Git form's copy of the extension; here it is the Host's;
 * - host.gz: with --host, --agent-framework and --context-manager, their committed sources in place of those in the tree.
 *   The Host runs from its TypeScript, so of it only its web pages (dist/web) are built, with npm. Chronicle is the version of the Host's package-lock.json;
 *   every other dependency has to be in the tree already, in a version that their package.json take;
 * - host.gz is laid out as npm lays out a release of the Host, under the version <the Host's>-memory.<n>: the Host's own updater
 *   takes it as any other. <n> is --host-build, or the profile step: each build that people get needs a higher one.
 * - host.gz (macOS): Chronicle's addon and OpenTUI's library, from the npm tarballs of the versions already in the tree,
 *   each checked against the registry's integrity value;
 * - okfy.gz: with --okfy, the wheels of OKFy and its MCP adapter from that checkout (needs uv); its other dependencies
 *   have to be the ones of the tree;
 * - okfy.gz (macOS): every platform wheel, from PyPI by the digest it publishes, at the same version; requirements.txt then pins it;
 * - shell.gz, telegram.gz: JavaScript on Bun, one package for both systems, with the launchers of connectors/; --telegram
 *   takes a built checkout of telegram-bot-mcpl (dist/) in place of the program in the package;
 * - template.yaml: the packages' digests, a route to Claude by an API key (claude-api), and the next profile version, which
 *   lets `connectome update` move an agent of the source release to this one;
 * - Kitchen, its Bundle Memory plugin and the package helper from this checkout.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { pack, treeDigest, unpack } from '../dist/kitchen/store.js';
import { zipMember } from '../dist/kitchen/prerequisites.js';
import { parseVenvSpec } from '../dist/kitchen/python-venv.js';
import { addConnectors, followRepository, releaseRecipe, releaseVariants } from './release-template.mjs';

const { values: options, positionals: [platform, ...given] } = parseArgs({ allowPositionals: true, options: Object.fromEntries(['template', 'host', 'agent-framework', 'context-manager', 'okfy', 'telegram', 'release', 'profile-step', 'host-build'].map(name => [name, { type: 'string' }])) });
const [source, out] = given.map(word => path.resolve(word)), mac = platform === 'macos-arm64';
if (!out || !options.template || given.length !== 2 || (!mac && platform !== 'ubuntu-24.04-x86_64')) throw new Error('usage: build-release.mjs <macos-arm64|ubuntu-24.04-x86_64> <unpacked linux release> <new output directory> --template <checkout> [--host <checkout> --agent-framework <checkout> [--context-manager <checkout>]] [--okfy <checkout>] [--telegram <checkout>] [--release <name>] [--profile-step <n>] [--host-build <n>]');
// Kitchen takes no other stack under the same profile version, so an agent goes from a trial build to the next one only if that has a higher one:
// how many builds have been given to people since the unpacked release, this one included.
const step = Number(options['profile-step'] ?? 1);
if (!Number.isSafeInteger(step) || step < 1) throw new Error('--profile-step: a whole number from 1');
const hostBuild = Number(options['host-build'] ?? step);
if (!Number.isSafeInteger(hostBuild) || hostBuild < 1) throw new Error('--host-build: a whole number from 1');
const here = path.dirname(fileURLToPath(import.meta.url)), repo = path.resolve(here, '..');
const release = path.join(out, 'connectome-agent'), work = path.join(out, 'work');
fs.mkdirSync(out); fs.mkdirSync(release); fs.mkdirSync(work);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const must = (ok, why) => { if (!ok) throw new Error(why); };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } }).trim();
const get = async url => { const r = await fetch(url); must(r.ok, url + ': ' + r.status); return Buffer.from(await r.arrayBuffer()); };
const files = (dir, rel = '') => fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap(e =>
  e.isDirectory() ? files(dir, path.join(rel, e.name)) : [path.join(rel, e.name)]);

// The release's own checksums first.
for (const row of fs.readFileSync(path.join(source, 'SHA256SUMS'), 'utf8').trim().split('\n')) {
  const [digest, name] = row.split(/ [ *]/u);
  must(sha256(fs.readFileSync(path.join(source, name))) === digest, name + ' does not match SHA256SUMS');
}
const media = path.join(work, 'media');
git(work, 'clone', '-q', '-b', 'main', path.join(source, 'agent.bundle'), media);
const linux = { commit: fs.readFileSync(path.join(source, 'COMMIT'), 'utf8').trim() };
must(git(media, 'rev-parse', 'HEAD') === linux.commit, 'agent.bundle is not at COMMIT');
let template = fs.readFileSync(path.join(media, 'template.yaml'), 'utf8');
const spec = JSON.parse(template);
const HOST = 'node_modules/@animalabs/connectome-host';

/** Repacks `name`.gz after `change(tree)` and returns its new pins. */
async function repack(name, pin, change) {
  const tree = path.join(work, name), archive = path.join(media, pin.input);
  must(sha256(fs.readFileSync(archive)) === pin.sha256, pin.input + ' is not the pinned archive');
  fs.mkdirSync(tree); fs.chmodSync(tree, 0o755);
  await unpack(archive, tree);
  must(treeDigest(tree) === pin.tree_sha256, pin.input + ' is not the pinned tree');
  const changed = await change(tree);
  fs.rmSync(archive);
  const made = await pack(tree, archive);
  for (const [from, to] of [[pin.sha256, made.sha256], [pin.tree_sha256, made.tree_sha256]]) template = template.replaceAll(from, to);
  return { ...made, changed };
}

/** One file of an npm tarball, whose integrity is the registry's. */
const tarballs = {};
async function npmFile(name, version, member) {
  const { dist, tgz } = tarballs[name + version] ??= await (async () => {
    const { dist } = JSON.parse(await get('https://registry.npmjs.org/' + name + '/' + version));
    return { dist, tgz: await get(dist.tarball) };
  })();
  must('sha512-' + createHash('sha512').update(tgz).digest('base64') === dist.integrity, name + ' integrity');
  const file = path.join(work, 'npm.tgz'), to = path.join(work, 'npm');
  fs.writeFileSync(file, tgz); fs.rmSync(to, { recursive: true, force: true }); fs.mkdirSync(to);
  execFileSync('tar', ['-xzf', file, '-C', to, ...new Set(['package/' + member, 'package/package.json'])]);
  return { bytes: fs.readFileSync(path.join(to, 'package', member)), manifest: fs.readFileSync(path.join(to, 'package/package.json')), integrity: dist.integrity };
}
const isElf = file => { const fd = fs.openSync(file); const b = Buffer.alloc(4); fs.readSync(fd, b); fs.closeSync(fd); return b.equals(Buffer.from('\x7fELF')); };
const versionOf = (tree, name) => JSON.parse(fs.readFileSync(path.join(tree, 'node_modules', name, 'package.json'), 'utf8')).version;

const clean = checkout => must(git(checkout, 'status', '--porcelain') === '', checkout + ' has uncommitted changes');
/** The committed `parts` of `checkout` in place of `tree`'s. */
function exchange(checkout, tree, parts) {
  clean(checkout);
  for (const part of parts) {
    fs.rmSync(path.join(tree, part), { recursive: true });
    for (const row of git(checkout, 'ls-tree', '-r', 'HEAD', '--', part).split('\n')) {
      const [, mode, , file] = /^(\d+) (\w+) \w+\t(.+)$/u.exec(row) ?? [], to = path.join(tree, file ?? '');
      must(mode === '100644' || mode === '100755', 'not a plain file: ' + row);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, execFileSync('git', ['cat-file', 'blob', 'HEAD:' + file], { cwd: checkout, maxBuffer: 1 << 28 }));
      fs.chmodSync(to, mode === '100755' ? 0o755 : 0o644);
    }
  }
  return git(checkout, 'rev-parse', 'HEAD');
}
/** What the Host and the stack's packages in `tree` depend on, as `<package> <dependency>`: the range, and the version in the tree. */
const dependencies = tree => new Map(['.', ...fs.readdirSync(path.join(tree, 'node_modules/@animalabs')).map(name => 'node_modules/@animalabs/' + name)].flatMap(dir => {
  const { name, dependencies = {} } = JSON.parse(fs.readFileSync(path.join(tree, dir, 'package.json'), 'utf8'));
  return Object.entries(dependencies).map(([needed, range]) => [name + ' ' + needed, { range, version: fs.existsSync(path.join(tree, 'node_modules', needed)) ? versionOf(tree, needed) : undefined }]);
}));
/** The tree has each of them in a version that is taken. What the source release left out on purpose (discord.js) may stay out. */
function dependenciesHold(tree, before) {
  for (const [key, { range, version }] of dependencies(tree))
    must(version === undefined ? before.has(key) && !before.get(key).version : Bun.semver.satisfies(version, range), key + ' ' + range + ': the tree has ' + (version ?? 'none'));
}
/** The wheels of the committed OKFy in `checkout`, in place of those in `tree`; what else it needs has to be the same. */
function exchangeOkfy(checkout, tree) {
  clean(checkout);
  const from = path.join(work, 'okfy-source'), wheels = path.join(work, 'okfy-wheels'), file = path.join(tree, 'python/venv.json');
  git(work, 'clone', '-q', '--no-hardlinks', checkout, from); git(from, 'checkout', '-q', '--detach', git(checkout, 'rev-parse', 'HEAD'));
  // The version that wrote the wheels published so far: with it the same commit gives the same bytes.
  fs.writeFileSync(path.join(work, 'build.txt'), 'hatchling==1.33.0\n');
  for (const part of ['core', 'adapters/mcp']) execFileSync('uv', ['build', '-q', '--wheel', '--build-constraints', path.join(work, 'build.txt'), '--out-dir', wheels, path.join(from, part)],
    { env: { ...process.env, SOURCE_DATE_EPOCH: git(from, 'log', '-1', '--format=%ct') }, stdio: ['ignore', 'inherit', 'inherit'] });
  const spec = parseVenvSpec(fs.readFileSync(file, 'utf8')), venv = JSON.parse(fs.readFileSync(file, 'utf8')), requirements = path.join(tree, venv.requirements);
  let pinned = fs.readFileSync(requirements, 'utf8');
  const lock = Bun.TOML.parse(fs.readFileSync(path.join(from, 'adapters/mcp/uv.lock'), 'utf8'));
  const made = fs.readdirSync(wheels).filter(name => name.endsWith('.whl')), plain = name => name.toLowerCase().replaceAll('_', '-');
  must(made.length === 2 && Object.keys(spec.tags).length === 1, 'OKFy makes two wheels, for one Python');
  for (const each of pinned.trim().split('\n')) {
    const [, name, version] = /^([\w.-]+)==(\S+) --hash=/u.exec(each) ?? [], locked = lock.package.find(entry => entry.name === plain(name ?? ''));
    must(locked && (locked.source.editable || locked.version === version), 'OKFy locks another version of ' + name + ' than the source release has');
  }
  const [[tag, old]] = Object.entries(venv.tags), now = Object.fromEntries(Object.entries(old).filter(([name]) => !/^okfy(_mcp)?-/u.test(name)));
  for (const name of made) {
    const bytes = fs.readFileSync(path.join(wheels, name)), [dist, version] = name.split('-');
    const members = execFileSync('unzip', ['-Z1', path.join(wheels, name)], { encoding: 'utf8' }).split('\n').filter(each => each && !each.endsWith('/'));
    const [was] = Object.keys(old).filter(each => each.startsWith(dist + '-'));
    fs.rmSync(path.join(tree, venv.wheels, was)); fs.writeFileSync(path.join(tree, venv.wheels, name), bytes);
    now[name] = { dist_info: dist + '-' + version + '.dist-info', files: Object.fromEntries(members.sort().map(each => [each, sha256(zipMember(bytes, each))])), sha256: sha256(bytes) };
    pinned = pinned.replace(new RegExp('^' + dist + '==.*$', 'mu'), dist + '==' + version + ' --hash=sha256:' + sha256(bytes));
  }
  venv.tags = { [tag]: Object.fromEntries(Object.entries(now).sort(([a], [b]) => a < b ? -1 : 1)) };
  writeVenv(file, venv); fs.writeFileSync(requirements, pinned);
  // The Git form of the template takes the extension from here; this release has it in the Host.
  fs.rmSync(path.join(tree, 'extension.git'), { recursive: true, force: true });
  return git(from, 'rev-parse', 'HEAD');
}
/** venv.json, indented as it was. */
function writeVenv(file, venv) {
  const text = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, JSON.stringify(venv, null, /^\{\n( +)/u.exec(text)?.[1]) + (text.endsWith('\n') ? '\n' : ''));
}
/** The Host's web pages (web/), built from the committed sources with the packages that their lock file names; nothing of those runs a script of its own. */
function webPages(checkout, tree) {
  const from = path.join(work, 'web-source'), npm = (...args) => execFileSync('npm', ['--prefix', path.join(from, 'web'), ...args], { cwd: from, stdio: ['ignore', 'ignore', 'inherit'] });
  git(work, 'clone', '-q', '--no-hardlinks', checkout, from); git(from, 'checkout', '-q', '--detach', git(checkout, 'rev-parse', 'HEAD'));
  npm('ci', '--ignore-scripts', '--no-audit', '--no-fund');
  npm('run', 'build');
  const made = path.join(from, 'dist/web'), to = path.join(tree, 'dist/web');
  must(fs.existsSync(path.join(made, 'index.html')), 'the web pages were not built');
  fs.rmSync(to, { recursive: true, force: true });
  for (const file of files(made)) {
    fs.mkdirSync(path.dirname(path.join(to, file)), { recursive: true });
    fs.writeFileSync(path.join(to, file), fs.readFileSync(path.join(made, file)));
    fs.chmodSync(path.join(to, file), 0o644);
  }
  // What of these is in the pages; the build names tailwindcss and its license in the style sheet too.
  webNotices = ['solid-js', 'marked', 'dompurify', 'tailwindcss'].map(name => {
    const dir = path.join(from, 'web/node_modules', name), { version, license } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const texts = fs.readdirSync(dir).filter(leaf => /^licen[cs]e(?:[.-]|$)/iu.test(leaf)).sort().map(leaf => fs.readFileSync(path.join(dir, leaf), 'utf8').trim());
    must(license && texts.length, name + ' has no license');
    return { name, version, license, text: texts.join('\n\n') };
  });
}
let webNotices = [];
must(!options.host === !options['agent-framework'] && (options.host || !options['context-manager']), '--host and --agent-framework go together, and --context-manager with them');
const sources = {};
let hostVersion;
const host = await repack('host', spec.pins.host, async release => {
  // The source release's: the program alone, or laid out as below already.
  const app = path.join(work, 'host-app'), laid = path.join(release, HOST);
  fs.renameSync(fs.existsSync(laid) ? laid : release, app);
  const changed = await hostProgram(app);
  fs.rmSync(release, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(laid), { recursive: true, mode: 0o755 });
  for (let dir = path.dirname(laid); dir !== path.dirname(release); dir = path.dirname(dir)) fs.chmodSync(dir, 0o755);
  const manifest = path.join(app, 'package.json'), text = fs.readFileSync(manifest, 'utf8'), { version } = JSON.parse(text);
  hostVersion = version.replace(/-.*$/u, '') + '-memory.' + hostBuild;
  must(text.split('"version": "' + version + '"').length === 2, 'the Host names its version once');
  fs.writeFileSync(manifest, text.replace('"version": "' + version + '"', '"version": "' + hostVersion + '"'));
  fs.renameSync(app, laid);
  return changed;
});
async function hostProgram(tree) {
  if (options.host) {
    const checkout = path.resolve(options.host), before = dependencies(tree);
    sources.host = exchange(checkout, tree, ['src', 'extensions', 'scripts', 'tsconfig.json', 'package.json']);
    for (const name of ['agent-framework', 'context-manager']) if (options[name])
      sources[name] = exchange(path.resolve(options[name]), path.join(tree, 'node_modules/@animalabs', name), ['src', 'package.json']);
    const { version } = JSON.parse(fs.readFileSync(path.join(checkout, 'package-lock.json'), 'utf8')).packages['node_modules/@animalabs/chronicle'];
    if (version !== versionOf(tree, '@animalabs/chronicle')) {
      const to = path.join(tree, 'node_modules/@animalabs/chronicle');
      for (const leaf of fs.readdirSync(to)) fs.writeFileSync(path.join(to, leaf), (await npmFile('@animalabs/chronicle', version, leaf)).bytes);
      sources.chronicle = 'npm:@animalabs/chronicle@' + version;
    }
    dependenciesHold(tree, before);
    webPages(checkout, tree);
    template = template.replaceAll(spec.pins.host.commit, sources.host);
  }
  if (!mac) return {};
  const chronicle = path.join(tree, 'node_modules/@animalabs/chronicle'), opentui = path.join(tree, 'node_modules/@opentui');
  const changed = {};
  {
    const version = versionOf(tree, '@animalabs/chronicle');
    const { bytes, integrity } = await npmFile('@animalabs/chronicle', version, 'chronicle.darwin-arm64.node');
    fs.rmSync(path.join(chronicle, 'chronicle.linux-x64-gnu.node'));
    fs.writeFileSync(path.join(chronicle, 'chronicle.darwin-arm64.node'), bytes);
    changed['@animalabs/chronicle'] = { version, integrity };
  }
  {
    const version = versionOf(tree, '@opentui/core-linux-x64');
    const { bytes, manifest, integrity } = await npmFile('@opentui/core-darwin-arm64', version, 'libopentui.dylib');
    // The Linux package's other files (its index) are the same in every platform package but for the library's name.
    const from = path.join(opentui, 'core-linux-x64'), to = path.join(opentui, 'core-darwin-arm64');
    fs.mkdirSync(to);
    for (const leaf of files(from)) if (!leaf.endsWith('.so') && leaf !== 'package.json')
      fs.writeFileSync(path.join(to, leaf), fs.readFileSync(path.join(from, leaf), 'utf8').replaceAll('libopentui.so', 'libopentui.dylib'));
    fs.writeFileSync(path.join(to, 'libopentui.dylib'), bytes);
    fs.writeFileSync(path.join(to, 'package.json'), manifest);
    fs.rmSync(from, { recursive: true });
    changed['@opentui/core-darwin-arm64'] = { version, integrity };
  }
  const left = files(tree).filter(file => isElf(path.join(tree, file)));
  must(!left.length, 'Linux binaries are left in the Host: ' + left.join(', '));
  return changed;
}

const okfyPin = spec.externals.memory.package;
const okfy = (mac || options.okfy) && await repack('okfy', okfyPin, async tree => {
  if (options.okfy) {
    sources.okfy = exchangeOkfy(path.resolve(options.okfy), tree);
    template = template.replaceAll(spec.externals.memory.commit, sources.okfy);
  }
  if (!mac) return {};
  const file = path.join(tree, 'python/venv.json'), venv = JSON.parse(fs.readFileSync(file, 'utf8')), changed = {};
  let pinned = fs.readFileSync(path.join(tree, venv.requirements), 'utf8');
  for (const [tag, wheels] of Object.entries(venv.tags)) for (const [name, old] of Object.entries(wheels)) {
    if (name.endsWith('-any.whl')) continue;
    const [dist, version, python, abi] = name.split('-');
    const { urls } = JSON.parse(await get('https://pypi.org/pypi/' + dist + '/' + version + '/json'));
    const found = urls.find(u => new RegExp('^' + dist + '-' + version.replaceAll('.', '\\.') + '-' + python + '-' + abi + '-macosx_[0-9_]+_arm64\\.whl$', 'u').test(u.filename));
    must(found, name + ': PyPI has no macOS wheel of this version');
    // A requirements.txt with every platform's digests lists it already; one with only the Linux wheel's gets it instead.
    if (!pinned.includes('sha256:' + found.digests.sha256)) {
      must(pinned.split('sha256:' + old.sha256).length === 2, name + ': requirements.txt does not pin it once');
      pinned = pinned.replace(old.sha256, found.digests.sha256);
    }
    const bytes = await get(found.url);
    must(sha256(bytes) === found.digests.sha256, found.filename + ' digest');
    const list = path.join(work, 'wheel.whl');
    fs.writeFileSync(list, bytes);
    const names = execFileSync('unzip', ['-Z1', list], { encoding: 'utf8' }).split('\n').filter(n => n && !n.endsWith('/') && (n !== old.dist_info + '/RECORD' || n in old.files));
    delete wheels[name];
    wheels[found.filename] = { dist_info: old.dist_info, files: Object.fromEntries(names.map(n => [n, sha256(zipMember(bytes, n))])), sha256: found.digests.sha256 };
    fs.rmSync(path.join(tree, venv.wheels, name));
    fs.writeFileSync(path.join(tree, venv.wheels, found.filename), bytes);
    changed[found.filename] = found.digests.sha256;
  }
  fs.writeFileSync(path.join(tree, venv.requirements), pinned);
  writeVenv(file, venv);
  return changed;
});

// The connectors' own programs stay, but for --telegram's.
const connectors = {};
for (const name of ['shell', 'telegram']) {
  const pin = spec.externals[name];
  connectors[name] = await repack(name, pin.package, tree => {
    for (const leaf of fs.readdirSync(path.join(repo, 'connectors', name))) {
      const to = path.join(tree, leaf), mode = fs.statSync(to).mode;
      fs.writeFileSync(to, fs.readFileSync(path.join(repo, 'connectors', name, leaf)));
      fs.chmodSync(to, mode);
    }
    if (name === 'telegram' && options.telegram) {
      fs.rmSync(path.join(tree, 'dist/src'), { recursive: true });
      fs.cpSync(path.join(options.telegram, 'dist/src'), path.join(tree, 'dist/src'), { recursive: true });
      const commit = git(options.telegram, 'rev-parse', 'HEAD');
      template = template.replaceAll(pin.commit, commit);
      return { commit };
    }
    return {};
  });
}

// The connectors that are this repository's own, each a package of its folder in connectors/, of what those share and of the npm packages
// that its lock file names, none of which runs a script here. What programs each drives is in its programs.json (src/kitchen/programs.ts).
const setup = JSON.parse(fs.readFileSync(path.join(options.template, 'setup.json'), 'utf8')), ownConnectors = {}, ownNotices = [];
for (const name of Object.keys(setup.connectors ?? {})) {
  const from = path.join(repo, 'connectors', name), tree = path.join(work, name), input = name + '.gz';
  must(/^[a-z]+$/u.test(name) && fs.existsSync(path.join(from, 'launch-' + name)), 'there is no connector ' + name);
  fs.mkdirSync(tree); fs.chmodSync(tree, 0o755);
  for (const dir of [path.join(repo, 'connectors/common'), from]) for (const leaf of fs.readdirSync(dir)) if (leaf !== 'programs.json') {
    must(fs.statSync(path.join(dir, leaf)).isFile() && !fs.existsSync(path.join(tree, leaf)), 'connectors/' + name + ' has two of ' + leaf);
    fs.writeFileSync(path.join(tree, leaf), fs.readFileSync(path.join(dir, leaf)));
    fs.chmodSync(path.join(tree, leaf), leaf === 'launch-' + name ? 0o755 : 0o644);
  }
  if (fs.existsSync(path.join(tree, 'package-lock.json'))) {
    execFileSync('npm', ['ci', '--ignore-scripts', '--omit=optional', '--no-audit', '--no-fund'], { cwd: tree, stdio: ['ignore', 'ignore', 'inherit'] });
    // npm's own notes and links, and scripts that install browsers as root: nothing here uses them.
    for (const part of ['.bin', '.package-lock.json', 'playwright-core/bin']) fs.rmSync(path.join(tree, 'node_modules', part), { recursive: true, force: true });
    for (const file of files(path.join(tree, 'node_modules'))) { const at = path.join(tree, 'node_modules', file); must(fs.lstatSync(at).isFile(), 'not a plain file: ' + file); fs.chmodSync(at, 0o644); }
    for (const manifest of files(tree).filter(file => /^node_modules\/(?:@[^/]+\/)?[^/]+\/package\.json$/u.test(file)).sort()) {
      const { name: part, version, license } = JSON.parse(fs.readFileSync(path.join(tree, manifest), 'utf8')), dir = path.join(tree, path.dirname(manifest));
      const text = fs.readdirSync(dir).filter(leaf => /^(?:licen[cs]e|notice|thirdpartynotices)(?:[.-]|$)/iu.test(leaf)).sort().map(leaf => fs.readFileSync(path.join(dir, leaf), 'utf8').trim()).join('\n\n');
      must(license && text, part + ' has no license');
      ownNotices.push({ archive: input, location: path.dirname(manifest), name: part, version, license, text });
    }
  }
  const made = await pack(tree, path.join(media, input)), base = '/opt/connectome/store/sha256/' + made.tree_sha256 + '/';
  connectors[name] = made;
  ownConnectors[name] = { package: { input, sha256: made.sha256, tree_sha256: made.tree_sha256 }, command: base + 'launch-' + name, script: base + 'server.mjs',
    sha256: sha256(fs.readFileSync(path.join(tree, 'server.mjs'))), commit: git(repo, 'rev-parse', 'HEAD'), programs: JSON.parse(fs.readFileSync(path.join(from, 'programs.json'), 'utf8')) };
}

const next = JSON.parse(template);
Object.assign(next.pins.host, { version: hostVersion, packed: true });
// One that an earlier release had, and this one has not.
for (const name of Object.keys(next.externals)) if (!connectors[name] && name !== 'memory') throw new Error('the source release has a connector that nothing here builds: ' + name);
Object.assign(next.externals, ownConnectors);
for (const [name, { tree_sha256 }] of Object.entries(connectors)) {
  const external = next.externals[name];
  external.sha256 = sha256(fs.readFileSync(path.join(work, name, external.script.split(tree_sha256 + '/')[1])));
}
// Claude by an API key too: the Linux template's only Claude route takes a subscription token.
const routes = next.agent.model_bindings;
if (routes.claude && !Object.values(routes).some(r => r.secrets?.includes('ANTHROPIC_API_KEY')))
  next.agent.model_bindings = Object.fromEntries(Object.entries(routes).flatMap(([id, route]) =>
    id === 'claude' ? [['claude-api', { ...structuredClone(route), secrets: ['ANTHROPIC_API_KEY'] }], [id, route]] : [[id, route]]));
// The API key first: it is what Anthropic offers for an agent like this one.
{ const { claude, 'claude-api': api, ...rest } = next.agent.model_bindings, first = Object.keys(next.agent.model_bindings)[0];
  next.agent.model_bindings = { [first]: next.agent.model_bindings[first], ...(api && { 'claude-api': api }), ...(claude && { claude }), ...rest }; }
// The person's own gateway for Claude too: the template has that way for GPT alone.
const ways = next.agent.model_bindings;
if (ways.claude && Object.values(ways).some(r => r.secrets?.includes('CODEX_GATE_TOKEN')) && !Object.values(ways).some(r => r.secrets?.includes('CLAUDE_GATE_TOKEN')))
  ways['gate-claude'] = { ...structuredClone(ways.claude), secrets: ['CLAUDE_GATE_URL', 'CLAUDE_GATE_TOKEN'] };
for (const route of Object.values(next.agent.model_bindings)) if (route.profile) route.profile.version += step;
// The plugin that knows this release's Host.
const plugin = fs.readFileSync(path.join(repo, 'dist/plugins/bundle-memory.mjs'));
for (const route of Object.values(next.agent.model_bindings)) {
  fs.writeFileSync(path.join(media, route.plugin.input), plugin);
  route.plugin.sha256 = sha256(plugin);
}
// The settings, the slots of the recipe that they fill, and what the models take, as the template's own repository has them.
const kept = JSON.parse(fs.readFileSync(path.join(options.template, 'template.yaml'), 'utf8'));
// The questions, in the words of the template's own repository, and what the person's answer to the first one is put into.
const { state: noted, ...firstNote } = setup.first_note;
followRepository(next, kept, setup);
addConnectors(next, setup, ownConnectors);
next.install = setup.install;
next.state[noted].first_note = firstNote;
// What a new agent knows on its first day, from the template's repository too. An agent that is there keeps its memory: an update never writes into it.
for (const [key, { seed, frozen }] of Object.entries(kept.state)) {
  if (!seed) continue;
  // What of it may not change is the seed's too.
  if (frozen) next.state[key].frozen = frozen; else delete next.state[key].frozen;
  const bytes = fs.readFileSync(path.join(options.template, seed.input));
  must(sha256(bytes) === seed.sha256, seed.input + ' of the template repository is not the one that its template.yaml names');
  fs.writeFileSync(path.join(media, seed.input), bytes);
  next.state[key].seed = seed;
}
const recipe = releaseRecipe(JSON.parse(fs.readFileSync(path.join(options.template, 'recipe.json'), 'utf8')), setup);
for (const binding of setup.bindings) if (!next.agent.bindings.some(old => old.at === binding.at)) next.agent.bindings.push(binding);
const recipeBytes = JSON.stringify(recipe, null, 2) + '\n';
fs.writeFileSync(path.join(media, next.agent.recipe.input), recipeBytes);
next.agent.recipe.sha256 = sha256(recipeBytes);
// The other kinds of agent: how it remembers is one question of the installer.
if (kept.variants) next.variants = releaseVariants(kept, setup, input => fs.readFileSync(path.join(options.template, input)), (input, bytes) => fs.writeFileSync(path.join(media, input), bytes));
else delete next.variants;
template = JSON.stringify(next, null, 2) + '\n';
fs.writeFileSync(path.join(media, 'template.yaml'), template);

// A history of its own: the release's one commit. The bundle carries nothing of the Linux archives.
fs.rmSync(path.join(media, '.git'), { recursive: true });
git(media, 'init', '-q', '-b', 'main');
git(media, 'add', '-A');
const when = git(path.join(work), 'clone', '-q', '--bare', path.join(source, 'agent.bundle'), 'linux.git') || git(path.join(work, 'linux.git'), 'log', '-1', '--format=%cI', linux.commit);
execFileSync('git', ['-c', 'user.name=Connectome Kitchen', '-c', 'user.email=kitchen@invalid', 'commit', '-q', '-m', platform + ' media from ' + linux.commit],
  { cwd: media, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } });
const commit = git(media, 'rev-parse', 'HEAD');
git(media, 'bundle', 'create', '-q', path.join(release, 'agent.bundle'), 'main');

const cli = fs.readFileSync(path.join(repo, 'dist/kitchen-0.1.0.mjs'));
const put = (name, bytes, mode = 0o644) => fs.writeFileSync(path.join(release, name), bytes, { mode });
put('kitchen-0.1.0.mjs', cli);
const minimums = { bun: spec.pins.bun.min_version, python: spec.pins.python.min_version };
const withMinimums = text => Object.entries(minimums).reduce((all, [tool, version]) => all.replace(new RegExp('^min_' + tool + '=.*$', 'mu'), 'min_' + tool + '=' + version), text);
put('kitchen-bootstrap.sh', withMinimums(fs.readFileSync(path.join(repo, 'kitchen-bootstrap.sh'), 'utf8')).replace('bundle_sha=UNSET', 'bundle_sha=' + sha256(cli)).replace('built=UNSET', 'built=' + git(repo, 'log', '-1', '--format=%ct')), 0o755);
put('kitchen-store.mjs', fs.readFileSync(path.join(repo, 'dist/kitchen-store.mjs')));
const own = path.join(here, mac ? 'macos' : 'ubuntu');
if (!mac) for (const helper of ['kitchen-store', 'kitchen-store.mjs']) must(fs.readFileSync(path.join(own, 'install-prerequisites.sh'), 'utf8').includes(sha256(fs.readFileSync(path.join(source, helper)))),
  'scripts/ubuntu/install-prerequisites.sh does not know the ' + helper + ' of the source release, which it is to replace');
put('kitchen-store', fs.readFileSync(path.join(mac ? own : here, 'kitchen-store')), 0o755);
put('install-prerequisites.sh', withMinimums(fs.readFileSync(path.join(own, 'install-prerequisites.sh'), 'utf8')), 0o755);
if (!mac) put('install-bun.sh', fs.readFileSync(path.join(repo, 'scripts/install-bun.sh')));
put('README.md', fs.readFileSync(path.join(own, 'README.md')));
put('COMMIT', commit + '\n');
// What install-prerequisites.sh hands to the package helper: name, then size, archive digest and tree digest.
const shared = Object.values(next.externals).map(external => external.package);
put('PACKAGES', shared.map(pin => pin.input + ' ' + [fs.statSync(path.join(media, pin.input)).size, pin.sha256, pin.tree_sha256].join(',') + '\n').join(''));
fs.cpSync(path.join(source, 'licenses'), path.join(release, 'licenses'), { recursive: true });
if (webNotices.length) {
  const text = '# The Web UI\n\nThe pages in dist/web of host.gz are built from the Host\'s own web/ and hold parts of these packages.\n' +
    webNotices.map(each => '\n## ' + each.name + ' ' + each.version + ' (' + each.license + ')\n\n' + each.text + '\n').join('');
  put('licenses/LICENSES-WebUI.md', text);
  const file = path.join(release, 'licenses/inventory.json'), inventory = JSON.parse(fs.readFileSync(file, 'utf8'));
  inventory.components = [...inventory.components.filter(each => each.location !== 'dist/web'), ...webNotices.map(({ name, version, license }) =>
    ({ archive: 'host.gz', location: 'dist/web', name, version, license, notices: { 'licenses/LICENSES-WebUI.md': sha256(text) } }))];
  fs.writeFileSync(file, JSON.stringify(inventory, null, 2) + '\n');
}
if (ownNotices.length) {
  const text = '# The browser and Computer Use\n\nThese npm packages are in the packages of the two connectors. The browser itself and the program that works in windows are not in this release: who turns one on gets it from its maker.\n' +
    ownNotices.map(each => '\n## ' + each.name + ' ' + each.version + ' (' + each.license + ')\n\n' + each.text + '\n').join('');
  put('licenses/LICENSES-connectors.md', text);
  const file = path.join(release, 'licenses/inventory.json'), inventory = JSON.parse(fs.readFileSync(file, 'utf8')), own = new Set(ownNotices.map(each => each.archive));
  inventory.components = [...inventory.components.filter(each => !own.has(each.archive)), ...ownNotices.map(({ text: _text, ...each }) => ({ ...each, notices: { 'licenses/LICENSES-connectors.md': sha256(text) } }))];
  fs.writeFileSync(file, JSON.stringify(inventory, null, 2) + '\n');
}
const from = JSON.parse(fs.readFileSync(path.join(source, 'RELEASE.json'), 'utf8'));
const name = options.release ?? from.release;
// What the first screen of install.sh lists (scripts/build-installer.sh).
const hostTree = path.join(work, 'host', HOST);
const versions = Object.fromEntries([['host', '.'], ...['agent-framework', 'context-manager', 'membrane', 'chronicle'].map(id => [id, 'node_modules/@animalabs/' + id])]
  .map(([id, dir]) => [id, JSON.parse(fs.readFileSync(path.join(hostTree, dir, 'package.json'), 'utf8')).version.replace(/-.*$/u, '')]));
const okfyTree = path.join(work, 'okfy');
if (!fs.existsSync(okfyTree)) { fs.mkdirSync(okfyTree); await unpack(path.join(media, okfyPin.input), okfyTree); }
versions.okfy = files(okfyTree).map(file => /(?:^|\/)okfy-([0-9.]+)-py3-none-any\.whl$/u.exec(file)?.[1]).find(Boolean);
versions.bun = minimums.bun; versions.python = minimums.python.split('.').slice(0, 2).join('.');
must(Object.values(versions).every(Boolean), 'a version is missing: ' + JSON.stringify(versions));
put('RELEASE.json', JSON.stringify({ release: name, platform, versions, channel: 'bundle:main', commit, template_sha256: sha256(template),
  repository: 'theaspirational/connectome-bundle-memory-agent-template', // where connectome update looks for the next one (src/kitchen/newest.ts)
  made_from: { platform: from.platform, commit: linux.commit, host: from.sources?.host?.commit ?? spec.pins.host.commit, okfy: spec.externals.memory.commit },
  ...(Object.keys(sources).length && { sources }), kitchen: { commit: git(repo, 'rev-parse', 'HEAD'), cli_sha256: sha256(cli) }, ...(host && { host }), ...(okfy && { okfy }), ...connectors }, null, 2) + '\n');
put('SHA256SUMS', files(release).sort().map(name => sha256(fs.readFileSync(path.join(release, name))) + '  ' + name + '\n').join(''));
const archive = 'connectome-agent-' + name + '-' + platform + '.tar.gz';
execFileSync('tar', ['-czf', path.join(out, archive), '-C', out, 'connectome-agent'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
fs.rmSync(work, { recursive: true });
console.log(sha256(fs.readFileSync(path.join(out, archive))) + '  ' + archive);
