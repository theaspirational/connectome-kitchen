import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { runtimeManifest } from '../../dist/kitchen/runtime-manifest.js';
import { privateScratch, sha256 } from '../kitchen/world.mjs';

import { gzipSync } from 'node:zlib';
import { unpack, installOne } from '../../dist/kitchen/store.js';
const helper = path.resolve('dist/kitchen-store.mjs');
const scratch = privateScratch('packages');
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
const pack = (source, output) => spawnSync(process.execPath, [helper, 'pack', source, output], { encoding: 'utf8' });

test('pack matches the Kitchen manifest across global ordering, Unicode and file modes', () => {
  const root = path.join(scratch, 'tree'), out = path.join(scratch, 'one.gz'), other = path.join(scratch, 'two.gz');
  fs.mkdirSync(root, { mode: 0o755 });
  fs.mkdirSync(root + '/lib', { mode: 0o755 });
  fs.writeFileSync(root + '/lib/код', 'library');
  fs.writeFileSync(root + '/lib-file', 'executable', { mode: 0o755 });
  for (const [file, mode] of [['', 0o755], ['/lib', 0o755], ['/lib/код', 0o644], ['/lib-file', 0o755]])
    fs.chmodSync(root + file, mode);
  const result = pack(root, out);
  assert.equal(result.status, 0, result.stderr);
  const host = { lstat: file => ({ uid: 0, mode: fs.lstatSync(file).mode }) };
  assert.deepEqual(JSON.parse(result.stdout), { input: 'one.gz', sha256: sha256(fs.readFileSync(out)),
    tree_sha256: runtimeManifest(root, host).sha256 });
  fs.utimesSync(root + '/lib-file', new Date(0), new Date(0));
  assert.equal(pack(root, other).status, 0);
  assert.deepEqual(fs.readFileSync(out), fs.readFileSync(other));
  fs.symlinkSync('lib', root + '/alias');
  const bad = path.join(scratch, 'bad.gz');
  assert.notEqual(pack(root, bad).status, 0);
  assert.equal(fs.existsSync(bad), false);
  assert.notEqual(spawnSync(process.execPath, [helper, 'install', 'invalid'], { input: '' }).status, 0);
});

test('the decoder rejects ambiguous paths, unsupported modes and truncated entries', async () => {
  const magic = 'connectome.kitchen-package/v1\n';
  const good = ['test', 420, 1];
  async function check(entries, accept = false) {
    const dir = fs.mkdtempSync(scratch + '/decode-'), archive = dir + '/input.gz';
    fs.writeFileSync(archive, gzipSync(magic + entries.map(e => JSON.stringify(e) + '\nx').join('')));
    if (!accept) return assert.rejects(unpack(archive, dir));
    await unpack(archive, dir);
    assert.equal(fs.readFileSync(dir + '/test', 'utf8'), 'x');
  }
  await check([good], true);
  await check([good, good]);
  for (const name of ['../escape', '/absolute', 'x//y', '.', 'a\n', 'x.pth', '__editable__pkg', 'a/'.repeat(129) + 'b'])
    await check([[name, 420, 1]]);
  for (const [mode, size] of [[0o4755,1],[0o777,1],[420,-2],[420,2],[420,2**33]])
    await check([['test',mode,size]]);
});

test('install validates both pins and reuses a complete tree without replacing existing entries', async () => {
  const bun = execFileSync('which', ['bun'], {encoding:'utf8'}).trim();
  const source = scratch + '/package', store = scratch + '/store', archive = scratch + '/package.gz';
  fs.mkdirSync(source);
  fs.mkdirSync(store);
  fs.mkdirSync(source + '/bin');
  fs.writeFileSync(source + '/bin/empty', '');
  fs.writeFileSync(source + '/bin/agent', Buffer.alloc(260000, 42), {mode:0o755});
  const result = pack(source, archive);
  assert.equal(result.status, 0, result.stderr);
  const pkg = JSON.parse(result.stdout), destination = store + '/' + pkg.tree_sha256;
  const install = async (digest = pkg.sha256, tree = pkg.tree_sha256) => {
    const fd = fs.openSync(archive, 'r');
    try { return await installOne([fs.statSync(archive).size,digest,tree].join(','), store, fd, bun); }
    finally { fs.closeSync(fd); }
  };
  await assert.rejects(install('0'.repeat(64)), /archive digest/);
  await assert.rejects(install(pkg.sha256,'0'.repeat(64)), /tree digest/);
  assert.deepEqual(fs.readdirSync(store), []);
  fs.mkdirSync(destination);
  await assert.rejects(install(), /existing tree/);
  assert.deepEqual(fs.readdirSync(destination), []);
  fs.rmdirSync(destination);
  assert.equal(await install(), 'installed ' + destination);
  const ino = fs.statSync(destination).ino;
  assert.equal(await install(), 'reused ' + destination);
  assert.equal(fs.statSync(destination).ino, ino);
  fs.writeFileSync(destination + '/bin/agent','changed');
  await assert.rejects(install(), /existing tree/);
  assert.equal(fs.readFileSync(destination + '/bin/agent','utf8'),'changed');
  assert.deepEqual(fs.readdirSync(store), [pkg.tree_sha256]);
});

test('atomic publication never follows or replaces a dangling destination', async () => {
  const { renameNoReplace } = await import('../../dist/kitchen/state.js');
  const bun = execFileSync('which', ['bun'], {encoding: 'utf8'}).trim();
  const from = scratch + '/candidate', to = scratch + '/dangling';
  fs.writeFileSync(from, 'candidate');
  fs.symlinkSync('absent', to);
  assert.equal(renameNoReplace(bun, from, to), 'exists');
  assert.equal(fs.readlinkSync(to), 'absent');
  assert.equal(fs.readFileSync(from, 'utf8'), 'candidate');
  fs.unlinkSync(to);
  assert.throws(() => renameNoReplace('/nonexistent/bun', from, to), {code:'E_HOST_PREREQ'});
  assert.equal(fs.existsSync(to), false);
  assert.equal(renameNoReplace(bun, from, to), 'renamed');
  assert.equal(fs.readFileSync(to, 'utf8'), 'candidate');
});

test('the administrator launcher runs the helper on a root-controlled Bun only, and passes its arguments through', () => {
  // A copy of scripts/kitchen-store whose fixed paths point at this checkout: the Bun candidates and the bundle.
  const text = fs.readFileSync(path.resolve('scripts/kitchen-store'), 'utf8');
  assert.match(text, /^for bun in \/usr\/local\/bin\/bun \/usr\/bin\/bun; do/mu, 'the launcher searches the fixed system paths only');
  assert.doesNotMatch(text, /\bnode\b/u, 'the launcher runs no Node');
  const launcher = (bun, name) => {
    const file = path.join(scratch, name);
    fs.writeFileSync(file, text.replace('for bun in /usr/local/bin/bun /usr/bin/bun;', 'for bun in ' + bun + ';')
      .replace('/usr/local/libexec/kitchen-store.mjs', helper), { mode: 0o755 });
    return file;
  };
  // A Bun the running account owns is not root-controlled.
  const own = path.join(scratch, 'own-bin', 'bun');
  fs.mkdirSync(path.dirname(own), { recursive: true });
  fs.copyFileSync(process.execPath, own); fs.chmodSync(own, 0o755);
  if (process.geteuid() !== 0) {
    const refused = spawnSync('/bin/sh', [launcher(own, 'launcher-own'), 'install', '1,a,b'], { encoding: 'utf8', input: '' });
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /kitchen-store: .*bun is not root-controlled/u);
  }
  // A root-controlled Bun at a system path runs the helper with every argument (the helper's own refusal shows them).
  const system = ['/usr/local/bin/bun', '/usr/bin/bun'].find(file => {
    try { return fs.statSync(file).uid === 0 && spawnSync(file, ['--version']).status === 0; } catch { return false; }
  });
  if (system && process.geteuid() !== 0) {
    const passed = spawnSync('/bin/sh', [launcher(system, 'launcher-system'), 'install', '--python', '/usr/bin/python3', '1,a,b'], { encoding: 'utf8', input: '' });
    assert.equal(passed.status, 1, passed.stderr);
    assert.equal(passed.stderr, 'kitchen-store: install requires root\n');
    const usage = spawnSync('/bin/sh', [launcher(system, 'launcher-usage')], { encoding: 'utf8', input: '' });
    assert.match(usage.stderr, /usage: kitchen-store pack SOURCE OUTPUT/u);
  }
});
