// The Git form of pins.host ({git, commit, tree}): the declaration's closed form, the private repository Kitchen fetches
// it into and checks (src/kitchen/host-git.ts), and plan/prepare/verify/start on a clean world through
// test/kitchen/driver.mjs. The https source is stood in for by a local bare repository through the driver's test-only
// seam (KITCHEN_TEST_HOST_GIT); no declaration can name a file:// source. No network is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { readOpsDeclaration, DeclError } from '../../dist/kitchen/decl.js';
import { profileOf, releasePolicy } from '../../dist/kitchen/release.js';
import { pinnedInputs } from '../../dist/kitchen/inputs.js';
import { defaultBun } from '../../dist/kitchen/atomic.js';
import { checkHostRepository, ensureHostRepository, hostRepoPath, hostRepositoryCheck, legacyHostRepoPath, HOST_BRANCH } from '../../dist/kitchen/host-git.js';
import { privateScratch, world, kitchen, git } from '../kitchen/world.mjs';

const SCRATCH = privateScratch('host-git');
test.after(() => fs.rmSync(SCRATCH, { recursive: true, force: true }));
const DRIVER = path.resolve('test/kitchen/driver.mjs');
const NODE = process.execPath;
const ACCOUNT = os.userInfo().username;
const UID = process.geteuid();
const URL_ = 'https://git.example.com/org/connectome-host.git';

// ---------------------------------------------------------------------------------------------------------------------
// The declaration

const H = '/var/lib/agents/example';
const hex = (c, n) => ('f' + c).repeat(n / 2);
const BUNDLE = { commit: hex('5', 40), input: 'host.bundle', sha256: hex('6', 64), url: 'https://example.com/host.bundle' };
const DECL = {
  schema: 'connectome.kitchen-agent/v1', name: 'example', user: 'agent', home: H,
  paths: { base: H + '/.local/share/connectome', root: H + '/.local/share/connectome/example', unit_dir: H + '/.config/systemd/user', secrets_file: H + '/.config/connectome-secrets/example.json' },
  inputs: { dir: H + '/inputs' },
  // Every tool explicit, so no digest below depends on what this machine has (tools.bun defaults to a sibling of Node).
  tools: { systemctl: '/usr/bin/systemctl', loginctl: '/usr/bin/loginctl', git: '/usr/bin/git', sudo: '/usr/bin/sudo',
    bun: '/usr/local/bin/bun', env: '/usr/bin/env' },
  pins: {
    node: { version: '24.14.0', sha256: hex('1', 64) }, bun: { version: '1.4.4', input: 'bun', sha256: hex('2', 64) },
    cook: { commit: hex('3', 40), input: 'cook.bundle', sha256: hex('4', 64) }, host: BUNDLE,
    packages: { 'agent-framework': { name: '@animalabs/agent-framework', version: '0.34.0', commit: hex('8', 40), input: 'af.tgz', sha256: hex('9', 64) } },
  },
  agent: { provider: 'mock', model: 'mock-model', recipe: { input: 'recipe.json', sha256: hex('b', 64) }, secrets: [] },
};
const withHost = host => readOpsDeclaration(JSON.stringify({ ...DECL, pins: { ...DECL.pins, host } }));
const GIT = { git: URL_, commit: hex('7', 40), tree: hex('a', 40) };
const refused = (host, word) => assert.throws(() => withHost(host),
  error => error instanceof DeclError && error.message.includes(word), JSON.stringify(host) + ' -> ' + word);

test('pins.host takes the Git form {git, commit, tree} with an https URL and SHA-1 (40-hex) ids only', () => {
  assert.deepEqual(withHost(GIT).pins.host, GIT);
  // The engine, lock and pinned Cook are SHA-1 only: a SHA-256 id is refused at the declaration.
  refused({ git: URL_, commit: hex('7', 64), tree: hex('a', 64) }, 'pins.host.commit: a SHA-256 commit id is not supported');
  refused({ ...GIT, tree: hex('a', 64) }, 'pins.host.tree: a SHA-256 tree id is not supported');
  refused({ ...GIT, commit: hex('7', 64) }, 'only SHA-1 ids (40 lowercase hex digits)');
  refused({ ...GIT, commit: '0'.repeat(40) }, 'all-zero');
  refused({ ...GIT, tree: 'A'.repeat(40) }, 'pins.host.tree');
  refused({ ...GIT, commit: 'main' }, 'pins.host.commit');
  refused({ git: URL_, commit: GIT.commit }, 'pins.host.tree: missing key');
  refused({ ...GIT, ref: 'main' }, 'key is not allowed');
});

test('the Git form is the user form only with https: no file://, http, ssh, scp, port, user, IP or query', () => {
  for (const url of ['file:///var/lib/host.git', '/var/lib/host.git', 'http://git.example.com/org/host.git', 'ssh://git@git.example.com/org/host.git',
    'git@git.example.com:org/host.git', 'git://git.example.com/org/host.git'])
    refused({ ...GIT, git: url }, 'must be an https URL');
  for (const url of ['https://git.example.com:8443/org/host.git', 'https://user@git.example.com/org/host.git', 'https://0x7f000001/org/host.git',
    'https://localhost/org/host.git'])
    refused({ ...GIT, git: url }, 'pins.host.git');
  refused({ ...GIT, git: URL_ + '?ref=main' }, 'no query or fragment');
});

test('the Git form excludes the bundle form: input, sha256 and url are refused beside git', () => {
  for (const key of ['input', 'sha256', 'url'])
    refused({ ...GIT, [key]: BUNDLE[key] }, 'pins.host.' + key + ': not with pins.host.git');
});

test('the bundle form is unchanged: same fields, same input row, profile and release policy digests as before', () => {
  const decl = withHost(BUNDLE);
  assert.deepEqual(decl.pins.host, BUNDLE);
  assert.deepEqual(pinnedInputs(decl).find(pin => pin.key === 'pins.host'), { key: 'pins.host', ...BUNDLE });
  // Computed with the parent commit's dist (before the Git form existed) for this declaration, whose tools are explicit.
  assert.equal(profileOf(decl).sha256, '913d6b293c396b970c2e2a99258f3385280ac13dc1140e8724adb80aaca662db');
  assert.equal(releasePolicy(decl, 'a'.repeat(64)).sha256, 'fdc48b321bf8121b43fd95b314d0ec91526cc33574b5c0c8cd219eb3e478c955');
});

test('the Git form binds commit and tree into the profile and release policy; it is no input of the store', () => {
  const decl = withHost(GIT);
  assert.equal(pinnedInputs(decl).some(pin => pin.key === 'pins.host'), false);
  const profile = profileOf(decl).sha256, policy = releasePolicy(decl, 'a'.repeat(64)).sha256;
  assert.notEqual(profileOf(withHost({ ...GIT, tree: hex('c', 40) })).sha256, profile, 'the tree is part of the profile');
  assert.notEqual(profileOf(withHost({ ...GIT, commit: hex('c', 40) })).sha256, profile, 'the commit is part of the profile');
  assert.equal(profileOf(withHost({ ...GIT, git: 'https://mirror.example.com/host.git' })).sha256, profile, 'the source URL is provenance only');
  assert.notEqual(releasePolicy(withHost({ ...GIT, tree: hex('c', 40) }), 'a'.repeat(64)).sha256, policy, 'the release policy binds the tree');
});

// ---------------------------------------------------------------------------------------------------------------------
// The private repository

let counter = 0;
/** A bare source repository with two commits; returns its file URL and the ids of the tip and its parent. */
function source() {
  const dir = path.join(SCRATCH, 'source-' + (++counter));
  fs.mkdirSync(dir, { recursive: true });
  git(['init', '--quiet', '--initial-branch=main', dir]);
  fs.writeFileSync(path.join(dir, 'README.md'), 'synthetic connectome-host stand-in\n');
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src/index.ts'), 'export {};\n');
  git(['-C', dir, 'add', '--all']);
  git(['-C', dir, 'commit', '--quiet', '-m', 'one']);
  const parent = { commit: git(['-C', dir, 'rev-parse', 'HEAD']), tree: git(['-C', dir, 'rev-parse', 'HEAD^{tree}']) };
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"connectome-host"}\n');
  git(['-C', dir, 'add', '--all']);
  git(['-C', dir, 'commit', '--quiet', '-m', 'two']);
  const bare = dir + '.git';
  git(['clone', '--quiet', '--bare', '--no-hardlinks', dir, bare]);
  return { url: pathToFileURL(bare).href, bare, commit: git(['-C', dir, 'rev-parse', 'HEAD']), tree: git(['-C', dir, 'rev-parse', 'HEAD^{tree}']), parent };
}
/** The fields host-git.ts reads, for an agent whose base is fresh under the private scratch. */
function agent(pin) {
  const base = path.join(SCRATCH, 'agent-' + (++counter), 'base');
  fs.mkdirSync(path.dirname(base), { mode: 0o700 });
  return { paths: { base }, tools: { git: '/usr/bin/git', bun: defaultBun() }, pins: { host: pin } };
}
const seams = src => ({ source: declared => (declared === URL_ ? src.url : undefined) });
const code = word => error => error.code === word;
const leftovers = decl => {
  const dir = path.join(decl.paths.base, '.kitchen', 'host-v2');
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
};
function walk(dir, visit) {
  for (const leaf of fs.readdirSync(dir)) {
    const full = path.join(dir, leaf), info = fs.lstatSync(full);
    visit(full, info);
    if (info.isDirectory()) walk(full, visit);
  }
}

/**
 * What the pinned Cook (33ca463) does with `--ch-repo <repo> --ch-ref <commit>`, with its exact Git argument shapes:
 * src/host-engines.ts takes the commit with `fetch --depth=1` into a bare repository; src/host-dependency.ts (any
 * `--host-dependency`) takes it into a fresh checkout with origin's upload-pack pinned (localSourceUploadPack) and a
 * full-history `fetch --tags -- origin <commit>`, then `rev-parse FETCH_HEAD^{commit}` and `show <commit>:package.json`.
 * Returns the commit each resolved (null where Git did not give it) and whether the manifest was read.
 */
function cookFetches(repo, commit) {
  const root = fs.mkdtempSync(path.join(SCRATCH, 'cook-'));
  const env = { PATH: '/usr/bin:/bin', HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };
  const g = (args, cwd = root) => spawnSync('git', args, { cwd, env, encoding: 'utf8' });
  const engines = path.join(root, 'engines');
  fs.mkdirSync(engines);
  g(['init', '--bare', '--object-format=sha1', '.'], engines);
  const shallowFetch = g(['fetch', '--depth=1', '--', repo, commit], engines);
  const enginesHead = shallowFetch.status === 0 ? g(['rev-parse', 'FETCH_HEAD^{commit}'], engines) : null;
  const checkout = path.join(root, 'source'), base = ['-C', checkout];
  g(['init', checkout]);
  g([...base, 'remote', 'add', 'origin', repo]);
  g([...base, 'config', 'remote.origin.uploadpack', "git -c 'safe.directory=" + repo + "' -c 'safe.directory=" + repo + "/.git' upload-pack"]);
  const fullFetch = g([...base, 'fetch', '--tags', '--', 'origin', commit]);
  const head = fullFetch.status === 0 ? g([...base, 'rev-parse', 'FETCH_HEAD^{commit}']) : null;
  const resolved = head?.status === 0 ? head.stdout.trim() : null;
  const manifest = resolved !== null && g([...base, 'show', resolved + ':package.json']).status === 0;
  fs.rmSync(root, { recursive: true, force: true });
  return { engines: enginesHead?.status === 0 ? enginesHead.stdout.trim() : null, dependencies: resolved, manifest };
}

/**
 * The private repository exactly as Kitchen 00e87eb made it: the pinned commit alone (`fetch --depth=1`), one branch
 * at it, HEAD naming that branch, nothing group- or other-accessible. Everything but the history is as a good copy.
 * Made where that Kitchen made it (`.kitchen/host/<commit>.git`), or at `repo` (to stand for a bad copy in the new place).
 */
function oldShallowCopy(decl, src, repo = legacyHostRepoPath(decl, decl.pins.host)) {
  const template = fs.mkdtempSync(path.join(SCRATCH, 'template-'));
  fs.mkdirSync(path.dirname(repo), { recursive: true, mode: 0o700 });
  for (let dir = path.dirname(repo); dir !== path.dirname(decl.paths.base); dir = path.dirname(dir)) fs.chmodSync(dir, 0o700);
  git(['init', '--quiet', '--bare', '--template=' + template, '--object-format=sha1', repo]);
  git(['--git-dir=' + repo, 'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--depth=1', '--', src.url, src.commit]);
  git(['--git-dir=' + repo, 'update-ref', '--no-deref', HOST_BRANCH, src.commit]);
  fs.writeFileSync(path.join(repo, 'HEAD'), 'ref: ' + HOST_BRANCH + '\n');
  walk(repo, (file, info) => fs.chmodSync(file, info.mode & 0o700));
  fs.chmodSync(repo, 0o700);
  return repo;
}
/** Every entry under `dir` with its inode, size, mode and mtime: equal snapshots mean nothing there was touched. */
function snapshot(dir) {
  const seen = { '.': (info => [info.ino, info.mode, info.mtimeMs])(fs.lstatSync(dir)) };
  walk(dir, (file, info) => { seen[path.relative(dir, file)] = [info.ino, info.size, info.mode, info.mtimeMs]; });
  return seen;
}

test('fetch takes exactly the pinned commit into a private repository and checks its tree; a second use fetches nothing', () => {
  const src = source();
  const decl = agent({ git: URL_, commit: src.commit, tree: src.tree });
  const changes = [];
  const view = ensureHostRepository(decl, UID, { network: true, seams: seams(src), note: change => changes.push(change) });
  const repo = hostRepoPath(decl, decl.pins.host);
  assert.deepEqual({ ...view, detail: undefined }, { git: URL_, commit: src.commit, tree: src.tree, path: repo, verified: true, fetched: true, detail: undefined });
  assert.match(view.detail, /checked now/u);
  assert.ok(changes.includes('host repository ' + repo), JSON.stringify(changes));
  const inRepo = (...args) => git(['--git-dir=' + repo, ...args]);
  assert.equal(inRepo('rev-parse', HOST_BRANCH), src.commit);
  assert.equal(inRepo('rev-parse', src.commit + '^{tree}'), src.tree);
  assert.equal(inRepo('for-each-ref', '--format=%(refname)'), HOST_BRANCH, 'one branch, nothing of the source\'s');
  assert.equal(spawnSync('git', ['--git-dir=' + repo, 'cat-file', '-e', src.parent.commit + '^{commit}']).status, 0, 'the whole history of the commit');
  assert.equal(inRepo('rev-parse', '--is-shallow-repository'), 'false', 'never shallow');
  assert.equal(fs.existsSync(path.join(repo, 'shallow')), false);
  assert.equal(inRepo('tag', '--list'), '', 'no tags');
  assert.equal(spawnSync('git', ['--git-dir=' + repo, 'config', '--get-regexp', '^remote\\.']).stdout.length, 0, 'no remote names the source');
  assert.equal(fs.existsSync(path.join(repo, 'FETCH_HEAD')), false);
  assert.equal(fs.existsSync(path.join(repo, 'hooks')), false, 'no hooks');
  walk(repo, (file, info) => {
    assert.equal(info.isSymbolicLink(), false, file);
    assert.equal(info.uid, UID, file);
    assert.equal(info.mode & 0o077, 0, file + ' is private');
    if (info.isFile()) assert.equal(info.nlink, 1, file + ' has one name');
  });
  assert.deepEqual(leftovers(decl), [src.commit + '.git'], 'no scratch is left');
  // Cook fetches the pinned commit from it, both ways it does (--ch-repo, --ch-ref).
  assert.deepEqual(cookFetches(repo, src.commit), { engines: src.commit, dependencies: src.commit, manifest: true });

  const again = ensureHostRepository(decl, UID, { network: false });
  assert.equal(again.fetched, false, 'the copy in the store is used, offline');
  assert.equal(again.verified, true);
});

test('a wrong tree is refused (E_INPUT_DIGEST) and nothing is published', () => {
  const src = source();
  const decl = agent({ git: URL_, commit: src.commit, tree: src.parent.tree });
  assert.throws(() => ensureHostRepository(decl, UID, { network: true, seams: seams(src) }),
    error => error.code === 'E_INPUT_DIGEST' && /tree of pins.host.commit is not pins.host.tree/u.test(error.detail) && error.detail.includes(src.tree));
  assert.deepEqual(leftovers(decl), []);
});

test('a commit the source does not have is refused (E_FETCH) and nothing is published', () => {
  const src = source();
  const decl = agent({ git: URL_, commit: hex('7', 40), tree: src.tree });
  assert.throws(() => ensureHostRepository(decl, UID, { network: true, seams: seams(src) }), code('E_FETCH'));
  assert.deepEqual(leftovers(decl), []);
});

test('a pinned id that is a tree, not a commit, is refused', () => {
  const src = source();
  const decl = agent({ git: URL_, commit: src.tree, tree: src.tree });
  assert.throws(() => ensureHostRepository(decl, UID, { network: true, seams: seams(src) }), error => error.code === 'E_INPUT_DIGEST' || error.code === 'E_FETCH');
  assert.deepEqual(leftovers(decl), []);
});

test('with no network and no copy in the store: a clear refusal (E_OFFLINE), and nothing is written', () => {
  const src = source();
  const decl = agent({ git: URL_, commit: src.commit, tree: src.tree });
  assert.throws(() => ensureHostRepository(decl, UID, { network: false, seams: seams(src) }),
    error => error.code === 'E_OFFLINE' && /build.network is none/u.test(error.detail) && /connectome fetch/u.test(error.detail));
  assert.equal(fs.existsSync(decl.paths.base), false, 'nothing is made');
  assert.equal(checkHostRepository(decl, UID).state, 'missing');
});

test('a non-https source is never fetched without the test seam', () => {
  const src = source();
  const decl = agent({ git: src.url, commit: src.commit, tree: src.tree });
  assert.throws(() => ensureHostRepository(decl, UID, { network: true }), code('E_DECL'));
  assert.equal(fs.existsSync(decl.paths.base), false);
});

/** A good private repository for `src`, made by a fetch. */
function fetched() {
  const src = source();
  const decl = agent({ git: URL_, commit: src.commit, tree: src.tree });
  ensureHostRepository(decl, UID, { network: true, seams: seams(src) });
  return { src, decl, repo: hostRepoPath(decl, decl.pins.host) };
}
const unsafe = (decl, pattern) => {
  assert.equal(checkHostRepository(decl, UID).state, 'unsafe');
  assert.throws(() => ensureHostRepository(decl, UID, { network: true }), error => error.code === 'E_INPUT_STORE' && pattern.test(error.detail) && /not repaired/u.test(error.detail));
};

test('a symbolic link in place of the private repository is refused, even to a good repository', () => {
  const { decl, repo } = fetched();
  const elsewhere = path.join(path.dirname(path.dirname(decl.paths.base)), 'elsewhere.git');
  fs.renameSync(repo, elsewhere);
  fs.symlinkSync(elsewhere, repo);
  unsafe(decl, /not a real directory/u);
});

test('a symbolic link in place of the repository parent is refused', () => {
  const { decl } = fetched();
  const parent = path.join(decl.paths.base, '.kitchen', 'host-v2'), moved = parent + '-real';
  fs.renameSync(parent, moved);
  fs.symlinkSync(moved, parent);
  assert.notEqual(checkHostRepository(decl, UID).state, 'ok');
  assert.throws(() => ensureHostRepository(decl, UID, { network: true }), code('E_INPUT_STORE'));
});

test('a symbolic link, a hard link or alternates inside the repository are refused', () => {
  {
    const { decl, repo } = fetched();
    fs.symlinkSync('/etc/hostname', path.join(repo, 'description'));
    unsafe(decl, /symbolic link/u);
  }
  {
    const { decl, repo } = fetched();
    const pack = fs.readdirSync(path.join(repo, 'objects/pack')).map(leaf => path.join(repo, 'objects/pack', leaf));
    const loose = [];
    walk(path.join(repo, 'objects'), (file, info) => { if (info.isFile()) loose.push(file); });
    fs.linkSync([...pack, ...loose][0], path.join(SCRATCH, 'outside-link-' + counter));
    unsafe(decl, /linked elsewhere/u);
  }
  {
    const { decl, repo } = fetched();
    fs.mkdirSync(path.join(repo, 'objects/info'), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(repo, 'objects/info/alternates'), '/var/lib/foreign.git/objects\n', { mode: 0o600 });
    unsafe(decl, /borrows objects/u);
  }
});

test('a repository writable by others is refused', () => {
  const { decl, repo } = fetched();
  fs.chmodSync(path.join(repo, 'refs'), 0o777);
  unsafe(decl, /writable by others/u);
});

test('a copy that no longer holds the pinned tree is refused (E_INPUT_DIGEST) and not repaired', () => {
  const { src, decl, repo } = fetched();
  const blob = git(['--git-dir=' + repo, 'rev-parse', src.commit + ':package.json']);
  let removed = false;
  walk(path.join(repo, 'objects'), file => { if (file.endsWith(blob.slice(2)) && path.basename(path.dirname(file)) === blob.slice(0, 2)) { fs.rmSync(file); removed = true; } });
  if (!removed) {
    // Packed: replace the repository's objects with an empty store.
    fs.rmSync(path.join(repo, 'objects'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'objects'), { mode: 0o700 });
  }
  const check = checkHostRepository(decl, UID);
  assert.equal(check.state, 'mismatch');
  assert.throws(() => ensureHostRepository(decl, UID, { network: true, seams: seams(src) }), error => error.code === 'E_INPUT_DIGEST' && /not repaired/u.test(error.detail));
});

test('control: Cook cannot take the commit from a shallow copy (why the copy has the whole history)', () => {
  const src = source();
  const decl = agent({ git: URL_, commit: src.commit, tree: src.tree });
  const repo = oldShallowCopy(decl, src);
  // Its shallow engine fetch works; its full-history host-dependency fetch is refused at the shallow root.
  assert.deepEqual(cookFetches(repo, src.commit), { engines: src.commit, dependencies: null, manifest: false });
});

test('the private repository is in the versioned host-v2 directory, never where an earlier Kitchen put its shallow copy', () => {
  const decl = agent({ git: URL_, commit: hex('7', 40), tree: hex('a', 40) });
  assert.equal(hostRepoPath(decl, decl.pins.host), path.join(decl.paths.base, '.kitchen', 'host-v2', hex('7', 40) + '.git'));
  assert.equal(legacyHostRepoPath(decl, decl.pins.host), path.join(decl.paths.base, '.kitchen', 'host', hex('7', 40) + '.git'));
});

test('an old-layout shallow copy is never used or touched offline: E_OFFLINE names it and connectome fetch; verify is red', () => {
  const src = source();
  const decl = agent({ git: URL_, commit: src.commit, tree: src.tree });
  const legacy = oldShallowCopy(decl, src), before = snapshot(path.dirname(legacy));
  assert.equal(checkHostRepository(decl, UID).state, 'missing', 'the old layout is not read');
  for (const options of [{ network: false }, { network: false, why: 'build.network is none' }])
    assert.throws(() => ensureHostRepository(decl, UID, options),
      error => error.code === 'E_OFFLINE' && /no fetched copy/u.test(error.detail) && error.detail.includes(legacy) && /not used and is left as it is/u.test(error.detail)
        && /connectome fetch/u.test(error.detail) && error.detail.includes(hostRepoPath(decl, decl.pins.host)));
  const row = hostRepositoryCheck(decl, UID);
  assert.equal(row.ok, false);
  assert.ok(row.detail.includes(legacy) && /run connectome fetch/u.test(row.detail), row.detail);
  assert.deepEqual(snapshot(path.dirname(legacy)), before, 'the old copy and its directory are as they were');
  assert.equal(fs.existsSync(path.join(decl.paths.base, '.kitchen', 'host-v2')), false, 'nothing is made offline');
});

test('online, a complete copy is fetched into host-v2 beside an old-layout shallow copy, which stays exactly as it was', () => {
  const src = source();
  const decl = agent({ git: URL_, commit: src.commit, tree: src.tree });
  const legacy = oldShallowCopy(decl, src), before = snapshot(path.dirname(legacy));
  const changes = [];
  const view = ensureHostRepository(decl, UID, { network: true, seams: seams(src), note: change => changes.push(change) });
  const repo = hostRepoPath(decl, decl.pins.host);
  assert.equal(view.path, repo);
  assert.equal(view.fetched, true);
  assert.equal(view.verified, true);
  assert.ok(changes.includes('host repository ' + repo), JSON.stringify(changes));
  assert.equal(changes.some(change => change.includes(legacy) || /replace/u.test(change)), false, JSON.stringify(changes));
  assert.equal(git(['--git-dir=' + repo, 'rev-parse', '--is-shallow-repository']), 'false');
  assert.deepEqual(cookFetches(repo, src.commit), { engines: src.commit, dependencies: src.commit, manifest: true });
  assert.deepEqual(snapshot(path.dirname(legacy)), before, 'the old copy is not moved, removed or changed');
  assert.deepEqual(leftovers(decl), [src.commit + '.git'], 'no scratch is left');
  assert.equal(ensureHostRepository(decl, UID, { network: false }).fetched, false, 'then used offline');
  assert.equal(hostRepositoryCheck(decl, UID).ok, true);
});

test('a failed fetch beside an old-layout shallow copy publishes nothing and leaves the old copy as it was', () => {
  const src = source();
  const decl = agent({ git: URL_, commit: src.commit, tree: src.tree });
  const legacy = oldShallowCopy(decl, src), before = snapshot(path.dirname(legacy));
  const empty = path.join(SCRATCH, 'empty-' + counter + '.git');
  git(['init', '--quiet', '--bare', empty]);
  assert.throws(() => ensureHostRepository(decl, UID, { network: true, seams: { source: () => pathToFileURL(empty).href } }), code('E_FETCH'));
  assert.deepEqual(snapshot(path.dirname(legacy)), before);
  assert.equal(fs.existsSync(path.join(decl.paths.base, '.kitchen', 'host-v2')), false, 'the directory it made is gone again');
});

/** A refused copy at the private path: never repaired, replaced or removed, online or offline. */
function refusedInPlace(decl, src, pattern) {
  const repo = hostRepoPath(decl, decl.pins.host), before = snapshot(repo);
  const check = checkHostRepository(decl, UID);
  assert.equal(check.state, 'mismatch');
  assert.match(check.detail, pattern);
  for (const network of [true, false])
    assert.throws(() => ensureHostRepository(decl, UID, { network, seams: seams(src) }),
      error => error.code === 'E_INPUT_DIGEST' && pattern.test(error.detail) && /not repaired/u.test(error.detail), 'network ' + network);
  assert.equal(hostRepositoryCheck(decl, UID).ok, false);
  assert.deepEqual(snapshot(repo), before, 'left exactly as it was');
  assert.deepEqual(leftovers(decl), [src.commit + '.git'], 'no scratch, nothing published beside it');
}

test('a shallow copy in host-v2 is a mismatch: refused, never replaced', () => {
  const src = source();
  const decl = agent({ git: URL_, commit: src.commit, tree: src.tree });
  oldShallowCopy(decl, src, hostRepoPath(decl, decl.pins.host));
  refusedInPlace(decl, src, /shallow/u);
});

test('a copy in host-v2 without its branch, or with the branch elsewhere, is a mismatch: refused, never replaced', () => {
  {
    const { src, decl, repo } = fetched();
    assert.equal(spawnSync('git', ['--git-dir=' + repo, 'update-ref', '-d', HOST_BRANCH]).status, 0);
    refusedInPlace(decl, src, /kitchen-host is not pins.host.commit/u);
  }
  {
    const { src, decl, repo } = fetched();
    assert.equal(spawnSync('git', ['--git-dir=' + repo, 'update-ref', '--no-deref', HOST_BRANCH, src.parent.commit]).status, 0);
    refusedInPlace(decl, src, /kitchen-host is not pins.host.commit/u);
  }
  {
    // Shallow and without the branch: refused on the first fault found, all the same.
    const src = source();
    const decl = agent({ git: URL_, commit: src.commit, tree: src.tree });
    const repo = oldShallowCopy(decl, src, hostRepoPath(decl, decl.pins.host));
    assert.equal(spawnSync('git', ['--git-dir=' + repo, 'update-ref', '-d', HOST_BRANCH]).status, 0);
    refusedInPlace(decl, src, /shallow|kitchen-host/u);
  }
});

/**
 * A second publisher that finishes while this one fetches: `place` runs once, when this fetch asks for its source (after
 * this op found no copy and before it fetched), and puts something at the private path.
 */
const racing = (src, place) => {
  let done = false;
  return { source: declared => { if (!done) { done = true; place(); } return seams(src).source(declared); } };
};

test('competing publishers: a complete copy that arrives during this fetch is used, never replaced or removed', () => {
  const src = source();
  const decl = agent({ git: URL_, commit: src.commit, tree: src.tree });
  const repo = hostRepoPath(decl, decl.pins.host);
  let winner = null;
  const changes = [];
  const view = ensureHostRepository(decl, UID, { network: true, note: change => changes.push(change), seams: racing(src, () => {
    ensureHostRepository(decl, UID, { network: true, seams: seams(src) });
    winner = snapshot(repo);
  }) });
  assert.ok(winner);
  assert.equal(view.verified, true);
  assert.deepEqual(snapshot(repo), winner, 'the winner is the copy at the path, untouched');
  assert.equal(changes.includes('host repository ' + repo), false, 'this op published nothing');
  assert.deepEqual(leftovers(decl), [src.commit + '.git'], 'its own scratch is gone');
});

test('a late publisher whose publication fails removes only its own scratch: the winner and an old-layout copy stay', () => {
  const src = source();
  const decl = agent({ git: URL_, commit: src.commit, tree: src.tree });
  const legacy = oldShallowCopy(decl, src), old = snapshot(path.dirname(legacy));
  const repo = hostRepoPath(decl, decl.pins.host);
  // The helper that publishes cannot run (an injected failure, not a real Bun fault): E_HOST_PREREQ.
  const late = { ...decl, tools: { ...decl.tools, bun: '/usr/bin/false' } };
  let winner = null;
  assert.throws(() => ensureHostRepository(late, UID, { network: true, seams: racing(src, () => {
    ensureHostRepository(decl, UID, { network: true, seams: seams(src) });
    winner = snapshot(repo);
  }) }), code('E_HOST_PREREQ'));
  assert.deepEqual(snapshot(repo), winner);
  assert.equal(checkHostRepository(decl, UID).state, 'ok');
  assert.deepEqual(snapshot(path.dirname(legacy)), old);
  assert.deepEqual(leftovers(decl), [src.commit + '.git']);
});

test('a failed publication with no winner publishes nothing and touches nothing else', () => {
  const src = source();
  const decl = agent({ git: URL_, commit: src.commit, tree: src.tree });
  const legacy = oldShallowCopy(decl, src), old = snapshot(path.dirname(legacy));
  const late = { ...decl, tools: { ...decl.tools, bun: '/usr/bin/false' } };
  assert.throws(() => ensureHostRepository(late, UID, { network: true, seams: seams(src) }), code('E_HOST_PREREQ'));
  assert.equal(checkHostRepository(decl, UID).state, 'missing');
  assert.deepEqual(snapshot(path.dirname(legacy)), old);
  assert.deepEqual(leftovers(decl), [], 'its scratch and the directory it made are gone');
});

test('a bad copy that wins the race is refused after the fetch (fail closed), never replaced', () => {
  const src = source();
  const decl = agent({ git: URL_, commit: src.commit, tree: src.tree });
  const repo = hostRepoPath(decl, decl.pins.host);
  let bad = null;
  assert.throws(() => ensureHostRepository(decl, UID, { network: true, seams: racing(src, () => {
    oldShallowCopy(decl, src, repo);
    bad = snapshot(repo);
  }) }), error => error.code === 'E_INPUT_DIGEST' && /shallow/u.test(error.detail) && /not repaired/u.test(error.detail));
  assert.deepEqual(snapshot(repo), bad);
  assert.deepEqual(leftovers(decl), [src.commit + '.git']);
});

test('a complete-looking copy that lacks part of the history is a mismatch, not repaired', () => {
  const { src, decl, repo } = fetched();
  // The same repository with only the pinned commit's own objects, and no shallow file: its parent is simply missing.
  const objects = git(['--git-dir=' + repo, 'rev-list', '--objects', '--no-walk', src.commit]).split('\n').map(line => line.split(' ')[0]).join('\n') + '\n';
  const pack = spawnSync('git', ['--git-dir=' + repo, 'pack-objects', '--stdout'], { input: objects });
  assert.equal(pack.status, 0);
  fs.rmSync(path.join(repo, 'objects'), { recursive: true });
  for (const dir of ['objects', 'objects/pack', 'objects/info']) fs.mkdirSync(path.join(repo, dir), { mode: 0o700 });
  assert.equal(spawnSync('git', ['--git-dir=' + repo, 'unpack-objects', '-q'], { input: pack.stdout }).status, 0);
  walk(repo, (file, info) => fs.chmodSync(file, info.mode & 0o700));
  assert.notEqual(spawnSync('git', ['--git-dir=' + repo, 'cat-file', '-e', src.parent.commit]).status, 0, 'the parent is gone');
  const check = checkHostRepository(decl, UID);
  assert.equal(check.state, 'mismatch');
  assert.match(check.detail, /history of pins.host.commit/u);
  assert.throws(() => ensureHostRepository(decl, UID, { network: true, seams: seams(src) }), error => error.code === 'E_INPUT_DIGEST' && /not repaired/u.test(error.detail));
});

test('a shallow source cannot supply the history: refused (E_FETCH) and nothing is published', () => {
  const src = source();
  const shallowSource = src.bare.replace(/\.git$/u, '-shallow.git');
  git(['clone', '--quiet', '--bare', '--depth=1', src.url, shallowSource]);
  const decl = agent({ git: URL_, commit: src.commit, tree: src.tree });
  assert.throws(() => ensureHostRepository(decl, UID, { network: true, seams: { source: () => pathToFileURL(shallowSource).href } }),
    error => error.code === 'E_FETCH' && /whole history/u.test(error.detail));
  assert.deepEqual(leftovers(decl), []);
});

// ---------------------------------------------------------------------------------------------------------------------
// The ops, through the driver

const make = (label, options = {}) => world({ scratch: path.join(SCRATCH, label), node: NODE, account: ACCOUNT, plain: true, ...options });
/** Rewrite the world's pins.host to the Git form of its own host repository, served by a local bare repository. */
function gitHost(w, { tree } = {}) {
  const bare = path.join(w.work, 'host-source.git');
  git(['clone', '--quiet', '--bare', '--no-hardlinks', path.join(w.work, 'host'), bare]);
  const commit = git(['--git-dir=' + bare, 'rev-parse', 'main']);
  const pin = { git: URL_, commit, tree: tree ?? git(['--git-dir=' + bare, 'rev-parse', 'main^{tree}']) };
  const text = fs.readFileSync(w.decl, 'utf8').replace(/^ {2}host: \{.*\}$/mu, '  host: {git: ' + pin.git + ', commit: ' + pin.commit + ', tree: ' + pin.tree + '}');
  fs.writeFileSync(w.decl, text);
  return { pin, url: pathToFileURL(bare).href, repo: path.join(w.paths.base, '.kitchen', 'host-v2', commit + '.git'),
    legacy: path.join(w.paths.base, '.kitchen', 'host', commit + '.git') };
}
const run = (w, host, ...argv) => kitchen(w, NODE, [...argv, '--decl', w.decl], { driver: DRIVER,
  extraEnv: host ? { KITCHEN_TEST_HOST_GIT: JSON.stringify({ [URL_]: host.url }) } : {} });
function ok(result, op) {
  assert.equal(result.status, 0, op + ': ' + JSON.stringify(result.receipt?.core ?? result.stderr).slice(0, 2000));
  return result.receipt.core;
}

test('plan names the expected commit and tree only; prepare fetches and checks; verify and a mock start use the private copy', () => {
  const w = make('flow');
  const host = gitHost(w);
  const plan = ok(run(w, host, 'plan'), 'plan');
  assert.deepEqual(Object.keys(plan.host_git).sort(), ['checked', 'commit_expected', 'detail', 'git', 'path', 'tree_expected']);
  assert.equal(plan.host_git.checked, false);
  assert.equal(plan.host_git.commit_expected, host.pin.commit);
  assert.equal(plan.host_git.tree_expected, host.pin.tree);
  assert.doesNotMatch(JSON.stringify(plan.host_git), /verif/u, 'plan never says verified');
  assert.equal(plan.inputs.some(row => row.key === 'pins.host'), false);
  assert.equal(fs.existsSync(host.repo), false, 'plan fetches nothing');

  const prepare = ok(run(w, host, 'prepare'), 'prepare');
  assert.equal(prepare.request_id, plan.request_id, 'plan names the build prepare makes');
  assert.equal(prepare.host_git.verified, true);
  assert.equal(prepare.host_git.fetched, true);
  assert.equal(prepare.host_git.path, host.repo);
  assert.ok(prepare.changes.includes('host repository ' + host.repo));
  // The engine handed cook the private repository, never the declared source.
  const calls = fs.readFileSync(path.join(w.root, 'stand-in-cook-calls.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const argv = calls.at(-1).argv;
  assert.equal(argv[argv.indexOf('--ch-repo') + 1], host.repo);
  assert.equal(argv[argv.indexOf('--ch-ref') + 1], host.pin.commit);

  const verify = run(w, host, 'verify').receipt.core;
  const row = verify.checks.find(check => check.name === 'input.pins.host');
  assert.equal(row.ok, true, JSON.stringify(row));
  assert.match(row.detail, /checked now/u);
  assert.equal(verify.ok, true, JSON.stringify(verify.checks.filter(check => !check.ok)));
  ok(run(w, host, 'start'), 'start');

  // A second prepare uses the copy: nothing fetched, the same build.
  const again = ok(run(w, null, 'prepare'), 'prepare again');
  assert.equal(again.host_git.fetched, false);
  assert.equal(again.request_id, plan.request_id);
});

test('prepare refuses a wrong tree before anything is written; verify reports a missing copy as red', () => {
  const w = make('wrong-tree');
  const host = gitHost(w, { tree: hex('a', 40) });
  const before = fs.readdirSync(w.home).sort();
  const refusal = run(w, host, 'prepare');
  assert.equal(refusal.status, 1);
  assert.equal(refusal.receipt.core.error_code, 'E_INPUT_DIGEST', JSON.stringify(refusal.receipt.core));
  assert.match(refusal.receipt.core.msg, /tree of pins.host.commit is not pins.host.tree/u);
  assert.equal(fs.existsSync(host.repo), false);
  assert.equal(fs.existsSync(path.join(w.root, 'builds')), false, 'no build');
  assert.deepEqual(fs.readdirSync(w.home).sort(), before, 'the refusal leaves the home as it was');
  const verify = run(w, host, 'verify');
  assert.equal(verify.status, 3);
  const row = verify.receipt.core.checks.find(check => check.name === 'input.pins.host');
  assert.equal(row.ok, false);
  assert.match(row.detail, /no fetched copy/u);
});

test('a SHA-256 Host pin is refused at the declaration (E_DECL) by plan and prepare, before the engine or any fetch', () => {
  const w = make('sha256');
  const host = gitHost(w);
  const pin = { commit: hex('7', 64), tree: hex('a', 64) };
  fs.writeFileSync(w.decl, fs.readFileSync(w.decl, 'utf8').replace(host.pin.commit, pin.commit).replace(host.pin.tree, pin.tree));
  const before = fs.readdirSync(w.home).sort();
  for (const op of ['plan', 'prepare']) {
    const refusal = run(w, host, op);
    assert.equal(refusal.status, 2, op + ' exits 2 (declaration refused)');
    assert.equal(refusal.receipt.core.error_code, 'E_DECL', op + ': ' + JSON.stringify(refusal.receipt.core));
    assert.notEqual(refusal.receipt.core.error_code, 'E_ENGINE');
    assert.match(refusal.receipt.core.msg, /pins\.host\.commit: a SHA-256 commit id is not supported/u, op);
  }
  assert.equal(fs.existsSync(path.join(w.paths.base, '.kitchen', 'host-v2')), false, 'nothing fetched');
  assert.equal(fs.existsSync(path.join(w.root, 'stand-in-cook-calls.jsonl')), false, 'Cook never called');
  assert.equal(fs.existsSync(path.join(w.root, 'builds')), false, 'no build');
  assert.deepEqual(fs.readdirSync(w.home).sort(), before, 'the refusal leaves the home as it was');
});

test('connectome fetch fetches the Git-form Host; verify then checks it without the network', () => {
  const w = make('fetch', { network: 'none' });
  const host = gitHost(w);
  const fetchedCore = ok(run(w, host, 'fetch'), 'fetch');
  assert.equal(fetchedCore.host_git.verified, true);
  assert.equal(fetchedCore.host_git.fetched, true);
  assert.equal(fs.existsSync(host.repo), true);
  const verify = run(w, null, 'verify').receipt.core;
  assert.equal(verify.checks.find(check => check.name === 'input.pins.host').ok, true);
  const again = ok(run(w, host, 'fetch'), 'fetch again');
  assert.equal(again.host_git.fetched, false);
});

test('an old-layout shallow copy in the store: verify is red, offline prepare refuses, connectome fetch fetches beside it', t => {
  const w = make('old-shallow', { network: 'none' });
  const host = gitHost(w);
  const legacy = oldShallowCopy({ paths: { base: w.paths.base }, pins: { host: host.pin } }, { url: host.url, commit: host.pin.commit });
  assert.equal(legacy, host.legacy);
  const old = snapshot(path.dirname(legacy));
  const red = run(w, null, 'verify');
  assert.equal(red.status, 3);
  const row = red.receipt.core.checks.find(check => check.name === 'input.pins.host');
  assert.equal(row.ok, false);
  assert.ok(/no fetched copy/u.test(row.detail) && row.detail.includes(legacy), row.detail);
  const refusal = run(w, null, 'prepare');
  assert.equal(refusal.status, 1);
  assert.equal(refusal.receipt.core.error_code, 'E_OFFLINE', JSON.stringify(refusal.receipt.core));
  // Where this account cannot have a network namespace, offline prepare refuses (E_OFFLINE) on that before the Host step;
  // the Host step's own offline refusal is shown above without the CLI. Never a build either way.
  const namespaces = spawnSync('/usr/bin/unshare', ['--map-current-user', '--net', '--', '/bin/true']).status === 0;
  if (!namespaces) t.diagnostic('no user network namespace on this host: offline prepare refuses before the Host step');
  assert.match(refusal.receipt.core.msg, namespaces ? /no fetched copy/u : /network namespace of its own/u);
  assert.equal(fs.existsSync(path.join(w.root, 'builds')), false, 'no build');
  const fetchedCore = ok(run(w, host, 'fetch'), 'fetch');
  assert.equal(fetchedCore.host_git.fetched, true);
  assert.equal(fetchedCore.host_git.path, host.repo);
  assert.ok(fetchedCore.changes.includes('host repository ' + host.repo), JSON.stringify(fetchedCore.changes));
  assert.deepEqual(cookFetches(host.repo, host.pin.commit).dependencies, host.pin.commit);
  assert.equal(run(w, null, 'verify').receipt.core.checks.find(check => check.name === 'input.pins.host').ok, true);
  assert.deepEqual(snapshot(path.dirname(legacy)), old, 'the old copy is left exactly as it was');
});

test('prepare with build.network public beside an old-layout shallow copy hands cook the complete copy and leaves the old one', () => {
  const w = make('old-shallow-public');
  const host = gitHost(w);
  oldShallowCopy({ paths: { base: w.paths.base }, pins: { host: host.pin } }, { url: host.url, commit: host.pin.commit });
  const old = snapshot(path.dirname(host.legacy));
  const prepare = ok(run(w, host, 'prepare'), 'prepare');
  assert.equal(prepare.host_git.fetched, true);
  assert.equal(prepare.host_git.path, host.repo);
  const calls = fs.readFileSync(path.join(w.root, 'stand-in-cook-calls.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const argv = calls.at(-1).argv;
  assert.equal(argv[argv.indexOf('--ch-repo') + 1], host.repo, 'cook gets the complete copy, never the old one');
  // The world's stand-in Host has no package.json: both of Cook's fetches resolve the commit; no manifest to read.
  assert.deepEqual(cookFetches(host.repo, host.pin.commit), { engines: host.pin.commit, dependencies: host.pin.commit, manifest: false });
  assert.deepEqual(snapshot(path.dirname(host.legacy)), old);
});
