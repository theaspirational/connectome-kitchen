// Kitchen slice 1: the bundle-memory checks of a pack.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { call, checkRequest } from '../plugins/conformance.mjs';
import { checkGitConfigClean } from '../../dist/kitchen/state.js';
import { DNA_FILES, PACK_FILES, dnaOf, git } from '../kitchen/world.mjs';

const SCRATCH = path.resolve('.cache/kitchen-memory-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
let n = 0;
function tree(files, links = {}) {
  const root = path.join(SCRATCH, 'case-' + ++n);
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  }
  fs.mkdirSync(path.join(root, 'dna'), { recursive: true });
  for (const [name, target] of Object.entries(links)) fs.symlinkSync(target, path.join(root, name));
  return root;
}

function check(root, name, options) {
  const dotgit = path.join(root, '.git');
  if (!fs.existsSync(dotgit)) git(['init', '--quiet', '--initial-branch=main', root]);
  return call(checkRequest(root, options)).checks.find(row => row.name === name);
}
const checkPolicy = root => check(root, 'memory.policy');
const checkMemoryType = root => check(root, 'memory.extraction_plan.memory_type');

// Computed by the Host's own `readDnaManifest` (connectome-host 760d382d extensions/bundle-memory/dna-manifest.ts, run
// with Bun 1.4.4 on the same bytes). The Host's sample DNA
// (recipes/pilots/bundle-memory/dna/) gives 83831b3a…, the pin of its sample recipe, on both implementations.
const HOST_VECTORS = [
  [DNA_FILES, 'e633a44be8786425eb4eee1feca734fc0842a774962a7a9a3594daa7a857abf9'],
  [{ 'dna/01-a.md': '---\r\ntitle: A\r\n---\r\nbody\r\n', 'dna/02-b.md': 'x\r\n' }, '0ebe6c8d4d1cfcedc9bc703cbaef8400669ee524bb053df43220388b99bda108'],
  [{ 'dna/05-u.md': 'Grüße — ünïcödé ✓\n' }, 'b5f18bf4cb27586d9d9888ccddc578fdf5206c4b40a3459a4de6b2bdd1464806'],
  [{ 'dna/99-z-y.md': 'only\n' }, 'aedc64de52a4c5bea22f15e97515d04e1ee8fbdbe00f73c7e114d81516c1370f'],
];

test('the DNA digest is the Host\'s manifest digest (scripts/pilot/dna-digest.ts), not a Git tree hash', () => {
  for (const [files, digest] of HOST_VECTORS) {
    const root = tree({ ...files, 'core/x.md': 'core is not DNA ' + n + '\n' });
    assert.equal(check(root, 'memory.dna', { dna: digest }).ok, true);
    assert.equal(dnaOf(files), digest);
  }
  // core/ is not covered: another core gives the same DNA.
  assert.equal(check(tree({ ...DNA_FILES, 'core/y.md': 'other\n' }), 'memory.dna', { dna: HOST_VECTORS[0][1] }).ok, true);
});

test('the DNA layout refusals are the Host\'s, code for code', () => {
  const code = root => check(root, 'memory.dna').code ?? 'accepted';
  assert.equal(code(tree({ 'dna/1-a.md': 'x\n' })), 'layout');
  assert.equal(code(tree({ 'dna/10-a.md': 'x\n', 'dna/10-b.md': 'y\n' })), 'layout');
  assert.equal(code(tree({ 'dna/10-a.md': '﻿x\n' })), 'layout');
  assert.equal(code(tree({ 'dna/10-a.md': '   \n' })), 'empty');
  assert.equal(code(tree({ 'dna/10-a.md': 'x\n', 'DNA.md': 'x\n' })), 'layout');
  assert.equal(code(tree({ 'dna/10-a.md': '---\ntype: yes\n---\nx\n' })), 'layout');
  assert.equal(code(tree({ 'dna/10-a.md': '---\ntitle: T\n---\n' })), 'empty');
  assert.equal(code(tree({ 'dna/10-a.md': 'a\0b\n' })), 'layout');
  assert.equal(code(tree({ 'target.md': 'x\n' }, { 'dna/10-a.md': '../target.md' })), 'link');
  const hard = tree({ 'dna/10-a.md': 'x\n' });
  fs.linkSync(path.join(hard, 'dna/10-a.md'), path.join(hard, 'other.md'));
  assert.equal(code(hard), 'link');
  const linked = tree({ 'real/dna/10-a.md': 'x\n' });
  fs.rmSync(path.join(linked, 'dna'), { recursive: true });
  fs.symlinkSync('real/dna', path.join(linked, 'dna'));
  assert.equal(code(linked), 'link');
});

test('the OKFy policy is the frontmatter of meta/purpose.md, and Memory is declared in meta/extraction-plan.md', () => {
  assert.equal(checkPolicy(tree(PACK_FILES)).ok, true);
  assert.equal(checkMemoryType(tree(PACK_FILES)).ok, true);
  const purpose = text => tree({ ...PACK_FILES, 'meta/purpose.md': text });
  assert.equal(checkPolicy(purpose('---\nwrite_policy: proposals\ndirect:\n  prefixes:\n    - core/\n    - notes/\n---\n')).ok, true);
  assert.match(checkPolicy(purpose('---\nwrite_policy: proposals\ndirect:\n  prefixes: [core/]\n---\n')).detail, /core\/ and notes\//u);
  assert.match(checkPolicy(purpose('---\nwrite_policy: proposals\ndirect:\n  prefixes: [core/, notes/]\n  types: [Memory]\n---\n')).detail, /without direct.types/u);
  assert.match(checkPolicy(purpose('---\nwrite_policy: direct\ndirect:\n  prefixes: [core/, notes/]\n---\n')).detail, /write_policy: proposals/u);
  assert.match(checkPolicy(purpose('write_policy: proposals\n')).detail, /no YAML frontmatter/u);
  const { 'protocols/memory.md': _, ...noProtocol } = PACK_FILES;
  assert.match(checkPolicy(tree(noProtocol)).detail, /protocols\/memory.md/u);
  const plan = text => tree({ ...PACK_FILES, 'meta/extraction-plan.md': text });
  assert.equal(checkMemoryType(plan('---\ntypes:\n  - Protocol\n  - Memory\n---\n')).ok, true);
  assert.match(checkMemoryType(plan('---\ntypes: [Protocol]\n---\n')).detail, /without Memory/u);
  assert.match(checkMemoryType(plan('---\ntitle: no types\n---\n')).detail, /no frontmatter types/u);
  const { 'meta/extraction-plan.md': __, ...noPlan } = PACK_FILES;
  assert.match(checkMemoryType(tree(noPlan)).detail, /missing meta\/extraction-plan.md/u);
});

function repo(identity = null) {
  const root = tree(PACK_FILES);
  git(['init', '--quiet', '--initial-branch=main', root]);
  git(['-C', root, 'add', '--all']);
  git(['-C', root, 'commit', '--quiet', '-m', 'seed']);
  if (identity) for (const [key, value] of Object.entries(identity)) git(['-C', root, 'config', '--local', key, value]);
  return root;
}
const identity = (root, home, server = {}) => check(root, 'memory.git_identity', { home, server });

test('the Git identity must resolve in the effective OKFy environment: no ~/.gitconfig is assumed, parent GIT_* is stripped', () => {
  const home = path.join(SCRATCH, 'empty-home');
  fs.mkdirSync(home, { recursive: true });
  const bare = repo();
  const missing = identity(bare, home);
  assert.equal(missing.ok, false);
  assert.match(missing.detail, /does not resolve in the effective OKFy environment/u);
  const own = repo({ 'user.name': 'Example Agent', 'user.email': 'example@example.invalid' });
  const found = identity(own, home);
  assert.equal(found.ok, true, found.detail);
  // OKFy's filter keeps GIT_COMMITTER_* and GIT_AUTHOR_* from the server's env, and drops repository-location keys.
  const server = { env: { GIT_COMMITTER_NAME: 'Example Agent', GIT_COMMITTER_EMAIL: 'example@example.invalid', GIT_AUTHOR_NAME: 'Example Agent', GIT_AUTHOR_EMAIL: 'example@example.invalid', GIT_DIR: '/elsewhere' } };
  assert.equal(identity(bare, home, server).ok, true);
  // The account's ~/.gitconfig counts, as it would for the agent.
  const withConfig = path.join(SCRATCH, 'config-home');
  fs.mkdirSync(withConfig, { recursive: true });
  fs.writeFileSync(path.join(withConfig, '.gitconfig'), '[user]\n\tname = Example Agent\n\temail = example@example.invalid\n');
  assert.equal(identity(bare, withConfig).ok, true);
});

test('review round 1: the identity is the declared one, through the git of OKFy\'s effective PATH', () => {
  const home = path.join(SCRATCH, 'empty-home-2');
  fs.mkdirSync(home, { recursive: true });
  // Another identity in the pack: some identity resolves, but not the declared one. Its words are not echoed.
  const other = repo({ 'user.name': 'Another Agent', 'user.email': 'another@example.invalid' });
  const mismatch = identity(other, home);
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.detail, /not the declared git.name and git.email/u);
  assert.doesNotMatch(mismatch.detail, /Another/u);
  // A recipe PATH with no git: OKFy could not commit, whatever tools.git is.
  const empty = path.join(SCRATCH, 'empty-bin');
  fs.mkdirSync(empty, { recursive: true });
  const own = repo({ 'user.name': 'Example Agent', 'user.email': 'example@example.invalid' });
  const noGit = identity(own, home, { env: { PATH: empty } });
  assert.equal(noGit.ok, false);
  assert.match(noGit.detail, /git is not found in the effective OKFy environment's PATH/u);
  // The git that is used is the one found first on that PATH.
  const wrapper = path.join(SCRATCH, 'wrapped-bin');
  fs.mkdirSync(wrapper, { recursive: true });
  fs.writeFileSync(path.join(wrapper, 'git'), '#!/bin/sh\necho "$*" >>"${0%/*}/asked"\nexec /usr/bin/git "$@"\n', { mode: 0o755 });
  const viaPath = identity(own, home, { env: { PATH: wrapper } });
  assert.equal(viaPath.ok, true, viaPath.detail);
  assert.match(fs.readFileSync(path.join(wrapper, 'asked'), 'utf8'), /var GIT_COMMITTER_IDENT/u);
});

test('review round 1: policy and Memory type are exact members of structured fields, and ambiguous forms are refused', () => {
  const purpose = text => tree({ ...PACK_FILES, 'meta/purpose.md': text });
  const plan = text => tree({ ...PACK_FILES, 'meta/extraction-plan.md': text });
  // The reviewer's near misses: substrings of the right members.
  assert.equal(checkMemoryType(plan('---\ntitle: Extraction plan\ntypes: [NotMemory, Protocol]\n---\n')).ok, false);
  assert.equal(checkMemoryType(plan('---\ntypes:\n  - MemoryLike\n---\n')).ok, false);
  assert.equal(checkPolicy(purpose('---\ntitle: Purpose\nwrite_policy: proposals\ndirect:\n  prefixes: [archive-core/, archive-notes/]\n---\n')).ok, false);
  assert.equal(checkPolicy(purpose('---\nwrite_policy: proposals\ndirect:\n  prefixes:\n    - archive-core/\n    - archive-notes/\n---\n')).ok, false);
  // Ambiguous forms: a duplicate key, a second direct block, an anchor, a quoted top-level key.
  assert.match(checkMemoryType(plan('---\ntypes: [Memory]\ntypes: [Protocol]\n---\n')).detail, /ambiguous/u);
  assert.equal(checkPolicy(purpose('---\nwrite_policy: proposals\ndirect:\n  prefixes: [core/, notes/]\ndirect:\n  prefixes: [x/]\n---\n')).ok, false);
  assert.match(checkPolicy(purpose('---\nwrite_policy: proposals\ndirect:\n  prefixes: [core/, notes/]\nwrite_policy: proposals\n---\n')).detail, /ambiguous/u);
  assert.equal(checkPolicy(purpose('---\nwrite_policy: proposals\ndirect:\n  prefixes: &p [core/, notes/]\n---\n')).ok, false);
  assert.match(checkMemoryType(plan('---\ntypes: [Memory, *alias]\n---\n')).detail, /ambiguous/u);
  assert.equal(checkPolicy(purpose('---\nwrite_policy: proposals\n"direct":\n  prefixes: [x/]\ndirect:\n  prefixes: [core/, notes/]\n---\n')).ok, false);
  assert.equal(checkPolicy(purpose('---\nwrite_policy: proposals\ndirect:\n  prefixes: [core/, notes/]\n  prefixes: [x/]\n---\n')).ok, false);
  // Extra members and other keys are allowed.
  assert.equal(checkPolicy(purpose('---\ntitle: "Purpose: the pack"\nwrite_policy: proposals\ndirect:\n  prefixes: [core/, notes/, journal/]\n---\n')).ok, true);
  assert.equal(checkMemoryType(plan('---\ncreated: 2026-01-01\ntypes:\n- Protocol\n- Memory\n---\n')).ok, true);
});

test('review round 1: no DNA refusal quotes a name from the pack', () => {
  const marker = 'sk-ant-' + 'dnaentrymarker0123456789abcdef';
  const root = tree({ ...PACK_FILES, ['dna/' + marker + '.md']: 'x\n' });
  git(['init', '--quiet', '--initial-branch=main', root]);
  assert.doesNotMatch(JSON.stringify(call(checkRequest(root)).checks), /dnaentrymarker/u);
});

test('a pack may have no DNA: no dna/ and an empty one have one digest, the Host\'s, and a pin of other DNA is red', () => {
  const NONE = 'd5ecaa15fdd1a1d40765bf1dcc8e5df395c22895d0ce3ab13d662bf60aa4472b'; // dna-digest.ts of the Host, on an empty folder
  const without = tree({ 'core/x.md': 'x\n' }), empty = tree({ 'core/x.md': 'x\n' });
  fs.rmdirSync(path.join(without, 'dna'));
  for (const root of [without, empty]) {
    assert.equal(check(root, 'memory.dna', { dna: NONE }).ok, true);
    assert.equal(check(root, 'memory.dna', { dna: HOST_VECTORS[0][1] }).ok, false);
  }
  assert.equal(check(tree(DNA_FILES), 'memory.dna', { dna: NONE }).ok, false);
  assert.equal(dnaOf({}), NONE);
});

test('a recipe with gitPublication pins no DNA: a change is fine, a DNA that cannot be used is told and is not red, and an old pin counts for nothing', () => {
  const look = (root, dna) => {
    const request = checkRequest(root), config = request.recipe.extensions['bundle-memory'].config;
    config.gitPublication = true; if (dna === undefined) delete config.dnaSha256; else config.dnaSha256 = dna;
    if (!fs.existsSync(path.join(root, '.git'))) git(['init', '--quiet', '--initial-branch=main', root]);
    return call(request).checks.find(row => row.name === 'memory.dna');
  };
  for (const pin of [undefined, HOST_VECTORS[3][1], 'nonsense']) assert.match(look(tree(DNA_FILES), pin).detail, /^2 DNA file/u);
  const broken = look(tree({ 'dna/10-a.md': '   \n' }));
  assert.deepEqual([broken.ok, broken.code], [true, 'empty']);
  assert.match(broken.detail, /keeps the DNA it has/u);
  // Without it the pin is still asked for.
  const request = checkRequest(tree(DNA_FILES)); delete request.recipe.extensions['bundle-memory'].config.dnaSha256;
  assert.deepEqual(call(request).checks.map(({ name, ok }) => [name, ok]), [['memory.recipe', false]]);
});

test('a pack whose Git configuration holds a credential is refused', () => {
  assert.equal(checkGitConfigClean('/usr/bin/git', repo()).ok, true);
  const token = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
  for (const [key, value] of [['credential.helper', 'store'], ['http.https://example.invalid/.extraheader', 'AUTHORIZATION: basic x'],
    ['remote.origin.url', 'https://' + token + '@example.invalid/x.git'], ['url.https://example.invalid/.insteadof', 'https://other.invalid/'], ['core.note', token],
    ['include.path', '/nonexistent/included'], ['core.sshCommand', 'ssh -i key'], ['core.askPass', '/bin/true']]) {
    const root = repo({ [key]: value });
    const check = checkGitConfigClean('/usr/bin/git', root);
    assert.equal(check.ok, false, key);
    assert.doesNotMatch(check.detail, new RegExp(token, 'u'));
  }
});

test('a credential helper in an included config file is seen', () => {
  const root = repo();
  const included = path.join(SCRATCH, 'included-' + n + '.gitconfig');
  fs.writeFileSync(included, '[credential]\n\thelper = store\n');
  git(['-C', root, 'config', '--local', 'includeIf.gitdir:/.path', included]);
  assert.equal(checkGitConfigClean('/usr/bin/git', root).ok, false);
});

test.after(() => fs.rmSync(SCRATCH, { recursive: true, force: true }));

test('timeline pages require the exact timeline type before activation, including on an existing pack', () => {
  function probe(types, phase, enabled) {
    const pack = tree({ ...PACK_FILES, 'meta/extraction-plan.md': '---\ntypes: ' + types + '\n---\n' });
    git(['init', '--quiet', '--initial-branch=main', pack]);
    const request = checkRequest(pack, { phase });
    if (enabled !== undefined) request.recipe.extensions['bundle-memory'].config.nativeReview = { v1TimelineFiles: enabled };
    if (phase === 'upgrade') {
      const profile = { id: 'memory', version: 1, sha256: 'a'.repeat(64) };
      request.transition = { from: profile, to: { ...profile, version: 2, sha256: 'b'.repeat(64) } };
    }
    const before = fs.readFileSync(path.join(pack, 'meta/extraction-plan.md'));
    const result = call(request).checks.find(row => row.name === 'memory.extraction_plan.memory_type');
    assert.deepEqual(fs.readFileSync(path.join(pack, 'meta/extraction-plan.md')), before);
    return result;
  }
  for (const phase of ['plan', 'prepare', 'verify', 'local', 'upgrade']) {
    const missing = probe('[Memory, Timeline, timeline-old]', phase, true);
    assert.equal(missing.ok, false, phase);
    assert.match(missing.detail, /v1TimelineFiles requires timeline/u);
    assert.equal(probe('[Memory, Decision, timeline]', phase, true).ok, true, phase);
  }
  assert.equal(probe('[Memory]', 'verify', false).ok, true);
  assert.equal(probe('[Memory]', 'verify', undefined).ok, true);
  assert.equal(probe('[timeline]', 'verify', true).ok, false);
  assert.equal(probe('\n  - Memory\n  - timeline', 'verify', true).ok, true);
  assert.equal(probe('[Memory]\ntypes: [Memory, timeline]', 'verify', true).ok, false);
});
