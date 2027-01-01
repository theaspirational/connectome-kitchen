// A tree that is put together from pinned archives (src/kitchen/assemble.ts), and a template read out of a Git bundle without Git.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { assemble, ASSEMBLY_SCHEMA, readAssembly, tarFiles } from '../../dist/kitchen/assemble.js';
import { readBundle } from '../../dist/kitchen/git-bundle.js';
import { treeDigest } from '../../dist/kitchen/store.js';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'assemble-'));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
let made = 0;
const folder = () => { const dir = path.join(scratch, String(made++)); fs.mkdirSync(dir); return dir; };

function header(name, size, type, mode) {
  const block = Buffer.alloc(512), put = (text, at) => block.write(text, at, 'latin1');
  put(name, 0); put(mode.toString(8).padStart(7, '0'), 100); put(size.toString(8).padStart(11, '0'), 124); put('        ', 148); put(type, 156); put('ustar\x0000', 257);
  put(block.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0') + '\0 ', 148);
  return block;
}
/** entries: [name, text, {type, mode}] */
const tgz = entries => gzipSync(Buffer.concat([...entries.flatMap(([name, text = '', { type = '0', mode = 0o644 } = {}]) => {
  const body = Buffer.from(text), pad = Buffer.alloc((512 - body.length % 512) % 512);
  if (name.length <= 100) return [header(name, body.length, type, mode), body, pad];
  const record = ' path=' + name + '\n'; let length = record.length; while (String(length).length + record.length !== length) length = String(length).length + record.length;
  const pax = Buffer.from(length + record);
  return [header('PaxHeader', pax.length, 'x', 0o644), pax, Buffer.alloc((512 - pax.length % 512) % 512), header(name.slice(0, 100), body.length, type, mode), body, pad];
}), Buffer.alloc(1024)]));
const sha512 = bytes => createHash('sha512').update(bytes).digest('base64');
const web = files => async url => { const bytes = files[url.pathname.slice(1)]; return { status: bytes ? 200 : 404, headers: new Headers(), body: bytes && (async function* () { yield bytes; })(), cancel: async () => {} }; };
const listOf = (parts, files = []) => readAssembly(Buffer.from(JSON.stringify({ schema: ASSEMBLY_SCHEMA, parts, files })));
const at = name => 'https://registry.example/' + name;

test('the parts and texts make one tree, the same whatever archive GitHub makes of a part', async () => {
  const long = 'package/' + 'deep/'.repeat(25) + 'x.js', main = tgz([['package/', '', { type: '5' }], ['package/run.js', 'run', { mode: 0o755 }], [long, 'long'], ['package/docs/a.md', 'left out']]);
  const inner = tgz([['repo-abc/src/i.js', 'inner'], ['repo-abc/link', '', { type: '2' }], ['repo-abc/README.md', 'read']]), again = tgz([['repo-other/README.md', 'read'], ['repo-other/src/i.js', 'inner']]);
  const alone = folder(); fs.mkdirSync(path.join(alone, 'src')); fs.chmodSync(alone, 0o755); fs.chmodSync(path.join(alone, 'src'), 0o755);
  for (const [name, text] of [['src/i.js', 'inner'], ['README.md', 'read']]) { fs.writeFileSync(path.join(alone, name), text); fs.chmodSync(path.join(alone, name), 0o644); }
  const list = listOf([{ path: '', url: at('main.tgz'), sha512: sha512(main), only: ['run.js', 'deep'] }, { path: 'node_modules/@x/inner', url: at('inner.tgz'), tree_sha256: treeDigest(alone), only: ['src', 'README.md'] }], [{ path: 'own/note.txt', text: 'note' }]);
  const [one, two] = [folder(), folder()];
  await assemble(list, one, web({ 'main.tgz': main, 'inner.tgz': inner }));
  await assemble(list, two, web({ 'main.tgz': main, 'inner.tgz': again }));
  assert.equal(treeDigest(one), treeDigest(two));
  assert.deepEqual(fs.readdirSync(one).sort(), ['deep', 'node_modules', 'own', 'run.js']);
  assert.equal(fs.statSync(path.join(one, 'run.js')).mode & 0o777, 0o755);
  assert.equal(fs.readFileSync(path.join(one, long.slice('package/'.length)), 'utf8'), 'long');
  assert.deepEqual(fs.readdirSync(path.join(one, 'node_modules/@x/inner')).sort(), ['README.md', 'src']);
});

test('other bytes, other files, a link, a way out of the tree and one name for two are refused', async () => {
  const good = tgz([['p/a.js', 'a']]), refused = async (parts, files, code, words, texts) =>
    assert.rejects(assemble(listOf(parts, texts), folder(), web(files)), error => { assert.equal(error.code, code, error.detail); assert.match(error.detail, words); return true; });
  const digest = sha512(good);
  await refused([{ path: '', url: at('x.tgz'), sha512: digest }], { 'x.tgz': tgz([['p/a.js', 'b']]) }, 'E_INPUT_DIGEST', /not the bytes/u);
  await refused([{ path: '', url: at('x.tgz'), tree_sha256: '0'.repeat(64) }], { 'x.tgz': good }, 'E_INPUT_DIGEST', /not the files/u);
  await refused([{ path: '', url: at('gone.tgz'), sha512: digest }], {}, 'E_FETCH', /gone\.tgz/u);
  await refused([{ path: '', url: at('x.tgz'), sha512: digest, only: ['b'] }], { 'x.tgz': good }, 'E_TEMPLATE', /nothing of what is wanted/u);
  await refused([{ path: '', url: at('x.tgz'), sha512: digest }], { 'x.tgz': good }, 'E_TEMPLATE', /A\.js and a\.js have one name/u, [{ path: 'A.js', text: '' }]);
  for (const entry of [['p/a', '', { type: '2' }], ['p/a', '', { type: '1' }], ['p/../../a', 'x'], ['p/a\\b', 'x']]) {
    const bytes = tgz([entry]);
    await refused([{ path: '', url: at('x.tgz'), sha512: sha512(bytes) }], { 'x.tgz': bytes }, entry[2] ? 'E_INPUT_DIGEST' : 'E_TEMPLATE', entry[2] ? /not a plain file/u : /not a path inside/u);
  }
  assert.throws(() => [...tarFiles(gzipSync(header('p/a', 5000, '0', 0o644)), () => true)], /short tar/u);
});

test('the list is closed: no part without a digest, no address but https, no path that leaves the tree', () => {
  const part = { path: '', url: at('x.tgz'), sha512: sha512(Buffer.from('')) };
  assert.equal(listOf([part]).parts.length, 1);
  for (const [change, words] of [[{ sha512: undefined }, /no digest/u], [{ url: 'http://x.example/a' }, /https/u], [{ url: 'https://x.example/a?token=1' }, /https/u], [{ path: '../a' }, /inside the tree/u],
    [{ path: '/a' }, /inside the tree/u], [{ only: ['a/../b'] }, /inside the tree/u], [{ run: 'x' }, /other fields/u]])
    assert.throws(() => listOf([{ ...part, ...change }]), error => error.code === 'E_TEMPLATE' && words.test(error.detail));
  assert.throws(() => listOf([]), /1 to 1000/u);
});

test('a Git bundle is read without Git: its refs, and the files of a commit, packed as differences or not', () => {
  const repo = folder(), git = (...args) => { const done = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' }); assert.equal(done.status, 0, done.stderr); return done.stdout.trim(); };
  git('init', '-q', '-b', 'channel');
  const lines = Array.from({ length: 4000 }, (_, i) => 'line ' + i * 7919), write = () => { fs.mkdirSync(path.join(repo, 'sub'), { recursive: true }); fs.writeFileSync(path.join(repo, 'sub/big.txt'), lines.join('\n')); };
  write(); fs.symlinkSync('sub/big.txt', path.join(repo, 'link')); git('add', '-A'); git('commit', '-qm', 'one');
  const first = git('rev-parse', 'HEAD');
  lines[2000] = 'changed'; write(); git('commit', '-qam', 'two'); git('repack', '-adfq');
  const second = git('rev-parse', 'HEAD'), file = path.join(repo, 'x.bundle');
  git('bundle', 'create', '-q', file, 'channel');
  const bundle = readBundle(file);
  assert.equal(bundle.refs.get('refs/heads/channel'), second);
  assert.ok(bundle.has(first) && bundle.has(second) && !bundle.has('0'.repeat(40)));
  assert.equal(bundle.file(second, 'sub/big.txt').data.toString(), lines.join('\n'));
  assert.match(bundle.file(first, 'sub/big.txt').data.toString(), /line 15838000/u);
  for (const none of ['link', 'sub', 'sub/none', 'none/big.txt']) assert.equal(bundle.file(second, none), undefined, none);
  // A bundle that builds on what its reader has, a cut one and a changed one are none.
  git('bundle', 'create', '-q', path.join(repo, 'part.bundle'), first + '..channel');
  const bytes = fs.readFileSync(file), wrong = Buffer.from(bytes); wrong[bytes.length - 100] ^= 1;
  fs.writeFileSync(path.join(repo, 'cut.bundle'), bytes.subarray(0, bytes.length - 30)); fs.writeFileSync(path.join(repo, 'wrong.bundle'), wrong);
  for (const name of ['part', 'cut', 'wrong']) assert.throws(() => readBundle(path.join(repo, name + '.bundle')), /not a complete Git bundle/u, name);
});
