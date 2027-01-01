/**
 * The same release for Windows, from the unpacked Ubuntu release that scripts/build-release.mjs made:
 *
 *   bun scripts/build-windows.mjs <unpacked ubuntu release> <new output directory> [--build <name>] [--telegram <built checkout>]
 *
 * It holds the recipe, the questions and the seeds of that release byte for byte, and its Host, OKFy and Telegram connector. What a machine
 * must run is exchanged for its Windows build of the same version: Chronicle's addon and OpenTUI's library from npm, and every platform wheel
 * from PyPI, each checked against what the registry says of it. In place of Kitchen's engine, which is made of systemd, launchd, owners and
 * modes, it has src/windows/main.ts, and in place of Shell a connector for PowerShell.
 * Bun and Python are downloaded at the installation, from where their makers put them, and Git where the person wants it (windows/install.ps1).
 * `--build` names it on the person's computer, where several live side by side; without it, by the release.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { treeDigest, unpack } from '../dist/kitchen/store.js';

const { values: options, positionals } = parseArgs({ allowPositionals: true, options: { build: { type: 'string' }, telegram: { type: 'string' } } });
const [source, out] = positionals.map(word => path.resolve(word)), repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (!out || positionals.length !== 2) throw new Error('usage: build-windows.mjs <unpacked ubuntu release> <new output directory> [--build <name>] [--telegram <built checkout>]');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const must = (ok, why) => { if (!ok) throw new Error(why); };
const get = async url => { const r = await fetch(url); must(r.ok, url + ': ' + r.status); return Buffer.from(await r.arrayBuffer()); };
const files = (dir, rel = '') => fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(dir, path.join(rel, e.name)) : [path.join(rel, e.name)]);
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } }).trim();

for (const row of fs.readFileSync(path.join(source, 'SHA256SUMS'), 'utf8').trim().split('\n')) {
  const [digest, name] = row.split(/ [ *]/u);
  must(sha256(fs.readFileSync(path.join(source, name))) === digest, name + ' does not match SHA256SUMS');
}
const release = JSON.parse(fs.readFileSync(path.join(source, 'RELEASE.json'), 'utf8')), build = options.build ?? release.release;
must(release.platform === 'ubuntu-24.04-x86_64', 'not an Ubuntu release');
must(/^[A-Za-z0-9][\w.-]{0,40}$/u.test(build), 'the build\'s name is letters, digits, dots, dashes');
fs.mkdirSync(out);
const work = path.join(out, 'work'), program = path.join(work, 'program'), media = path.join(program, 'media'), fetched = path.join(work, 'media');
fs.mkdirSync(media, { recursive: true });
git(work, 'clone', '-q', '-b', 'main', path.join(source, 'agent.bundle'), fetched);
must(git(fetched, 'rev-parse', 'HEAD') === release.commit, 'agent.bundle is not at the release\'s commit');
const template = fs.readFileSync(path.join(fetched, 'template.yaml')), spec = JSON.parse(template);
must(sha256(template) === release.template_sha256, 'template.yaml is not the release\'s');
fs.writeFileSync(path.join(media, 'template.yaml'), template);
// The recipes and the first pages of each way to remember.
const variants = Object.values(spec.variants?.of ?? {});
for (const pin of [spec.agent.recipe, ...variants.map(each => each.recipe), ...[spec.state, ...variants.map(each => each.seeds)].flatMap(state => Object.values(state ?? {}).map(each => each.seed ?? each))].filter(Boolean)) {
  const bytes = fs.readFileSync(path.join(fetched, pin.input));
  must(sha256(bytes) === pin.sha256, pin.input + ' is not the pinned one');
  fs.writeFileSync(path.join(media, pin.input), bytes);
}
async function tree(name, pin, to) {
  fs.mkdirSync(to, { recursive: true }); fs.chmodSync(to, 0o755);
  must(sha256(fs.readFileSync(path.join(fetched, pin.input))) === pin.sha256, pin.input + ' is not the pinned archive');
  await unpack(path.join(fetched, pin.input), to);
  must(treeDigest(to) === pin.tree_sha256, name + ' is not the pinned tree');
}
/** Files of an npm tarball, whose integrity is the registry's. */
async function npm(name, version, to, wanted) {
  const { dist } = JSON.parse(await get('https://registry.npmjs.org/' + name + '/' + version)), tgz = await get(dist.tarball);
  must('sha512-' + createHash('sha512').update(tgz).digest('base64') === dist.integrity, name + ' integrity');
  const at = path.join(work, 'npm.tgz'), dir = path.join(work, 'npm');
  fs.writeFileSync(at, tgz); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir);
  execFileSync('tar', ['-xzf', at, '-C', dir]);
  const found = files(path.join(dir, 'package')).filter(wanted);
  must(found.length, name + ' has not what was looked for');
  for (const file of found) { fs.mkdirSync(path.dirname(path.join(to, file)), { recursive: true }); fs.copyFileSync(path.join(dir, 'package', file), path.join(to, file)); }
  return dist.integrity;
}
const versionOf = dir => JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version;
const elf = (dir, file) => { const head = fs.readFileSync(path.join(dir, file)).subarray(0, 4); return head.equals(Buffer.from('\x7fELF')); };

const host = path.join(program, 'host'), changed = {};
await tree('the Host', spec.pins.host, host);
// Laid out as npm lays out a release of it, which here it is not: each build of connectome has the program itself.
if (fs.existsSync(path.join(host, 'node_modules/@animalabs/connectome-host'))) {
  const laid = path.join(program, 'host.laid');
  fs.renameSync(host, laid); fs.renameSync(path.join(laid, 'node_modules/@animalabs/connectome-host'), host); fs.rmSync(laid, { recursive: true });
}
{
  const chronicle = path.join(host, 'node_modules/@animalabs/chronicle'), version = versionOf(chronicle);
  fs.rmSync(path.join(chronicle, 'chronicle.linux-x64-gnu.node'));
  changed['@animalabs/chronicle@' + version] = await npm('@animalabs/chronicle', version, chronicle, file => file === 'chronicle.win32-x64-msvc.node');
}
{
  const linux = path.join(host, 'node_modules/@opentui/core-linux-x64'), version = versionOf(linux);
  fs.rmSync(linux, { recursive: true });
  changed['@opentui/core-win32-x64@' + version] = await npm('@opentui/core-win32-x64', version, path.join(host, 'node_modules/@opentui/core-win32-x64'), () => true);
}
const telegram = path.join(program, 'telegram');
await tree('the Telegram connector', spec.externals.telegram.package, telegram);
fs.rmSync(path.join(telegram, 'launch-telegram'));
if (options.telegram) { fs.rmSync(path.join(telegram, 'dist/src'), { recursive: true }); fs.cpSync(path.join(options.telegram, 'dist/src'), path.join(telegram, 'dist/src'), { recursive: true }); changed.telegram = git(options.telegram, 'rev-parse', 'HEAD'); }

// OKFy: its own wheels and the plain ones as they are. What is made for a system, and what only Windows needs, comes from PyPI.
const okfy = path.join(work, 'okfy'), wheels = path.join(program, 'wheels'), rows = [];
await tree('OKFy', spec.externals.memory.package, okfy);
fs.mkdirSync(wheels);
const pinned = [...fs.readFileSync(path.join(okfy, 'python/requirements.txt'), 'utf8').matchAll(/^([\w.-]+)==(\S+) --hash=sha256:([0-9a-f]{64})/gmu)].map(([, name, version, hash]) => ({ name, version, hash }));
const given = fs.readdirSync(path.join(okfy, 'python/wheels'));
// Of the packages that the others need on Windows alone: the version of OKFy's own lock file, or the one named here.
for (const { name, version } of [...pinned, { name: 'colorama', version: '0.4.6' }, { name: 'pywin32', version: '311' }]) {
  const plain = given.find(file => file.startsWith(name + '-' + version + '-') && file.endsWith('-any.whl'));
  let file = plain, bytes;
  if (plain) bytes = fs.readFileSync(path.join(okfy, 'python/wheels', plain));
  else {
    const { urls } = JSON.parse(await get('https://pypi.org/pypi/' + name + '/' + version + '/json'));
    const found = urls.find(u => /-(?:cp312-cp312|cp3\d+-abi3)-win_amd64\.whl$/u.test(u.filename)) ?? urls.find(u => /-none-any\.whl$/u.test(u.filename));
    must(found, name + ' ' + version + ': PyPI has no Windows wheel');
    [file, bytes] = [found.filename, await get(found.url)];
    must(sha256(bytes) === found.digests.sha256, file + ' digest');
    changed[file] = found.digests.sha256;
  }
  fs.writeFileSync(path.join(wheels, file), bytes);
  rows.push(name + '==' + version + ' --hash=sha256:' + sha256(bytes));
}
fs.writeFileSync(path.join(wheels, 'requirements.txt'), rows.join('\n') + '\n');
const left = files(program).filter(file => elf(program, file));
must(!left.length, 'Linux programs are left: ' + left.join(', '));

execFileSync('bun', ['build', path.join(repo, 'src/windows/main.ts'), '--target', 'bun', '--outfile', path.join(program, 'connectome.mjs')], { cwd: repo, stdio: ['ignore', 'ignore', 'inherit'] });
fs.copyFileSync(path.join(repo, 'windows/powershell-server.mjs'), path.join(program, 'powershell-server.mjs'));
fs.writeFileSync(path.join(program, 'empty.toml'), '');
// build.json is written by the installer, last, with these fields: a build without it is an installation that was cut.
fs.writeFileSync(path.join(program, 'release.json'), JSON.stringify({ version: build, release: release.release, commit: release.commit, template_sha256: release.template_sha256, versions: release.versions,
  sources: release.sources, kitchen: git(repo, 'rev-parse', 'HEAD'), changed }, null, 2) + '\n');
// What a person's folder adds to these is under 90 letters, and Windows takes 259 in all.
const long = files(program).filter(file => file.length > 165);
must(!long.length, 'names too long for Windows: ' + long.join(', '));

const given2 = path.join(out, 'connectome-agent'), archive = path.join(given2, 'program.zip');
fs.mkdirSync(given2);
const zip = (cwd, to, ...what) => execFileSync('python3', ['-I', '-c', `
import os, sys, zipfile
out, names = sys.argv[1], []
for top in sys.argv[2:]:
    if os.path.isfile(top): names.append(top)
    for dir, subs, leaves in os.walk(top):
        names += [os.path.join(dir, leaf) for leaf in leaves]
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for name in sorted(names):
        info = zipfile.ZipInfo(name.replace(os.sep, '/').removeprefix('./'), (2026, 1, 1, 0, 0, 0)); info.compress_type = zipfile.ZIP_DEFLATED; info.external_attr = 0o644 << 16
        with open(name, 'rb') as f: z.writestr(info, f.read())
`, to, ...what], { cwd, stdio: 'inherit' });
zip(program, archive, '.');
let installer = fs.readFileSync(path.join(repo, 'windows/install.ps1'), 'utf8');
for (const [mark, value] of Object.entries({ '@VERSION@': build, '@RELEASE@': release.release, '@PROGRAM@': sha256(fs.readFileSync(archive)) })) { must(installer.split(mark).length === 2, mark); installer = installer.replace(mark, value); }
must(/^[\x00-\x7f]*$/u.test(installer), 'install.ps1 is not plain ASCII, which Windows PowerShell 5.1 would misread');
fs.writeFileSync(path.join(given2, 'install.ps1'), installer);
fs.copyFileSync(path.join(repo, 'windows/Install.cmd'), path.join(given2, 'Install.cmd'));
fs.cpSync(path.join(source, 'licenses'), path.join(given2, 'licenses'), { recursive: true });
fs.copyFileSync(path.join(repo, 'windows/README.txt'), path.join(given2, 'README.txt'));
const name = 'connectome-agent-' + release.release + '-windows-x64.zip';
zip(out, path.join(out, name), 'connectome-agent');
fs.rmSync(work, { recursive: true });
console.log(name, sha256(fs.readFileSync(path.join(out, name))), fs.statSync(path.join(out, name)).size);
