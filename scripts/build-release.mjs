/**
 * A release of this checkout for one system from an earlier Linux release: the same Host, OKFy, seed, recipe and plugin,
 * byte for byte, with this checkout's Kitchen and connector launchers. For macOS, what a machine must run is exchanged
 * for its darwin-arm64 build of the same version; everything else is the same on both systems.
 *
 *   bun scripts/build-release.mjs <macos-arm64|ubuntu-24.04-x86_64> <unpacked linux release> <new output directory> --setup <file> [--host <checkout> --agent-framework <checkout>] [--telegram <checkout>] [--release <name>]
 *                                                                                                     (after bun run build)
 * - template.yaml's questions, the agent's own name and its first note: from --setup, the template repository's setup.json;
 * - host.gz: with --host and --agent-framework, their committed sources in place of those in the tree. The Host runs from
 *   its TypeScript, so nothing is built; what they depend on has to be what the tree already has;
 * - host.gz (macOS): Chronicle's addon and OpenTUI's library, from the npm tarballs of the versions already in the tree,
 *   each checked against the registry's integrity value;
 * - okfy.gz (macOS): every platform wheel, from PyPI by the digest it publishes, at the same version; requirements.txt then pins it;
 * - shell.gz, telegram.gz: JavaScript on Bun, one package for both systems, with the launchers of connectors/; --telegram
 *   takes a built checkout of telegram-bot-mcpl (dist/) in place of the program in the package;
 * - template.yaml: the packages' digests, a route to Claude by an API key (claude-api), and the next profile version, which
 *   lets `kitchen update` move an agent of the source release to this one;
 * - Kitchen and the package helper from this checkout.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { pack, treeDigest, unpack } from '../dist/kitchen/store.js';
import { zipMember } from '../dist/kitchen/prerequisites.js';

const { values: options, positionals: [platform, ...given] } = parseArgs({ allowPositionals: true, options: { setup: { type: 'string' }, host: { type: 'string' }, 'agent-framework': { type: 'string' }, telegram: { type: 'string' }, release: { type: 'string' } } });
const [source, out] = given.map(word => path.resolve(word)), mac = platform === 'macos-arm64';
if (!out || !options.setup || given.length !== 2 || (!mac && platform !== 'ubuntu-24.04-x86_64')) throw new Error('usage: build-release.mjs <macos-arm64|ubuntu-24.04-x86_64> <unpacked linux release> <new output directory> --setup <file> [--host <checkout> --agent-framework <checkout>] [--telegram <checkout>] [--release <name>]');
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
async function npmFile(name, version, member) {
  const { dist } = JSON.parse(await get('https://registry.npmjs.org/' + name + '/' + version));
  const tgz = await get(dist.tarball);
  must('sha512-' + createHash('sha512').update(tgz).digest('base64') === dist.integrity, name + ' integrity');
  const file = path.join(work, 'npm.tgz'), to = path.join(work, 'npm');
  fs.writeFileSync(file, tgz); fs.rmSync(to, { recursive: true, force: true }); fs.mkdirSync(to);
  execFileSync('tar', ['-xzf', file, '-C', to, 'package/' + member, 'package/package.json']);
  return { bytes: fs.readFileSync(path.join(to, 'package', member)), manifest: fs.readFileSync(path.join(to, 'package/package.json')), integrity: dist.integrity };
}
const isElf = file => { const fd = fs.openSync(file); const b = Buffer.alloc(4); fs.readSync(fd, b); fs.closeSync(fd); return b.equals(Buffer.from('\x7fELF')); };
const versionOf = (tree, name) => JSON.parse(fs.readFileSync(path.join(tree, 'node_modules', name, 'package.json'), 'utf8')).version;

/** The committed `parts` of `checkout` in place of `tree`'s. Its package.json has to be the tree's: the dependencies stay. */
function exchange(checkout, tree, parts) {
  must(git(checkout, 'status', '--porcelain') === '', checkout + ' has uncommitted changes');
  must(fs.readFileSync(path.join(checkout, 'package.json')).equals(fs.readFileSync(path.join(tree, 'package.json'))), checkout + ': package.json differs from the release\'s');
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
must(!options.host === !options['agent-framework'], '--host and --agent-framework go together');
const sources = {};
const host = (mac || options.host) && await repack('host', spec.pins.host, async tree => {
  if (options.host) {
    sources.host = exchange(path.resolve(options.host), tree, ['src', 'extensions', 'scripts', 'tsconfig.json']);
    sources['agent-framework'] = exchange(path.resolve(options['agent-framework']), path.join(tree, 'node_modules/@animalabs/agent-framework'), ['src']);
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
});

const okfyPin = spec.externals.memory.package;
const okfy = mac && await repack('okfy', okfyPin, async tree => {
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
  const text = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, JSON.stringify(venv, null, /^\{\n( +)/u.exec(text)?.[1]) + (text.endsWith('\n') ? '\n' : ''));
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

const next = JSON.parse(template);
for (const [name, { tree_sha256 }] of Object.entries(connectors)) {
  const external = next.externals[name];
  external.sha256 = sha256(fs.readFileSync(path.join(work, name, external.script.split(tree_sha256 + '/')[1])));
}
// Claude by an API key too: the Linux template's only Claude route takes a subscription token.
const routes = next.agent.model_bindings;
if (routes.claude && !Object.values(routes).some(r => r.secrets?.includes('ANTHROPIC_API_KEY')))
  next.agent.model_bindings = Object.fromEntries(Object.entries(routes).flatMap(([id, route]) =>
    id === 'claude' ? [[id, route], ['claude-api', { ...route, secrets: ['ANTHROPIC_API_KEY'] }]] : [[id, route]]));
for (const route of Object.values(next.agent.model_bindings)) if (route.profile) route.profile.version++;
// The questions, in the words of the template's own repository, and what the person's answer to the first one is put into.
const setup = JSON.parse(fs.readFileSync(options.setup, 'utf8')), { state: noted, ...firstNote } = setup.first_note;
next.install = setup.install;
Object.assign(next.parameters, setup.parameters);
next.state[noted].first_note = firstNote;
const recipe = JSON.parse(fs.readFileSync(path.join(media, next.agent.recipe.input), 'utf8'));
for (const binding of setup.bindings) if (!next.agent.bindings.some(old => old.at === binding.at)) {
  must(/^\/[a-z]+$/u.test(binding.at) && typeof recipe[binding.at.slice(1)] === 'string', 'setup binds a slot the recipe does not have: ' + binding.at);
  recipe[binding.at.slice(1)] = null;
  next.agent.bindings.push(binding);
}
const recipeBytes = JSON.stringify(recipe, null, 2) + '\n';
fs.writeFileSync(path.join(media, next.agent.recipe.input), recipeBytes);
next.agent.recipe.sha256 = sha256(recipeBytes);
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
const codexMin = Object.values(spec.agent.model_bindings).map(b => b.agent_clis?.codex?.min_version).find(Boolean);
const minimums = { bun: spec.pins.bun.min_version, python: spec.pins.python.min_version, codex: codexMin };
const withMinimums = text => Object.entries(minimums).reduce((all, [tool, version]) => all.replace(new RegExp('^min_' + tool + '=.*$', 'mu'), 'min_' + tool + '=' + version), text);
put('kitchen-bootstrap.sh', withMinimums(fs.readFileSync(path.join(repo, 'kitchen-bootstrap.sh'), 'utf8')).replace('bundle_sha=UNSET', 'bundle_sha=' + sha256(cli)), 0o755);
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
const from = JSON.parse(fs.readFileSync(path.join(source, 'RELEASE.json'), 'utf8'));
const name = options.release ?? from.release;
// What the first screen of install.sh lists (scripts/build-installer.sh).
const hostTree = path.join(work, 'host');
if (!fs.existsSync(hostTree)) { fs.mkdirSync(hostTree); await unpack(path.join(media, next.pins.host.input), hostTree); }
const versions = Object.fromEntries([['host', '.'], ...['agent-framework', 'context-manager', 'membrane', 'chronicle'].map(id => [id, 'node_modules/@animalabs/' + id])]
  .map(([id, dir]) => [id, JSON.parse(fs.readFileSync(path.join(hostTree, dir, 'package.json'), 'utf8')).version]));
const okfyTree = path.join(work, 'okfy');
if (!fs.existsSync(okfyTree)) { fs.mkdirSync(okfyTree); await unpack(path.join(media, okfyPin.input), okfyTree); }
versions.okfy = files(okfyTree).map(file => /(?:^|\/)okfy-([0-9.]+)-py3-none-any\.whl$/u.exec(file)?.[1]).find(Boolean);
versions.bun = minimums.bun; versions.python = minimums.python.split('.').slice(0, 2).join('.');
must(Object.values(versions).every(Boolean), 'a version is missing: ' + JSON.stringify(versions));
put('RELEASE.json', JSON.stringify({ release: name, platform, versions, channel: 'bundle:main', commit, template_sha256: sha256(template),
  made_from: { platform: from.platform, commit: linux.commit, host: from.sources?.host?.commit ?? spec.pins.host.commit, okfy: spec.externals.memory.commit },
  ...(options.host && { sources }), kitchen: { commit: git(repo, 'rev-parse', 'HEAD'), cli_sha256: sha256(cli) }, ...(host && { host }), ...(okfy && { okfy }), ...connectors }, null, 2) + '\n');
put('SHA256SUMS', files(release).sort().map(name => sha256(fs.readFileSync(path.join(release, name))) + '  ' + name + '\n').join(''));
const archive = 'connectome-agent-' + name + '-' + platform + '.tar.gz';
execFileSync('tar', ['-czf', path.join(out, archive), '-C', out, 'connectome-agent'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
fs.rmSync(work, { recursive: true });
console.log(sha256(fs.readFileSync(path.join(out, archive))) + '  ' + archive);
