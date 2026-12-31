// `kitchen adopt`: a new agent goes on with an older agent's conversation over the memory that agent filled. The world
// is the stand-ins' of test/kitchen/world.mjs; the older agent's folder is the Host's layout, its store a stand-in too.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { privateScratch, world, kitchen, git } from '../kitchen/world.mjs';

const SCRATCH = privateScratch('adopt'), DRIVER = path.resolve('test/kitchen/driver.mjs'), NODE = process.execPath;
test.after(() => fs.rmSync(SCRATCH, { recursive: true, force: true }));
const run = (w, ...argv) => kitchen(w, NODE, [...argv, '--decl', w.decl], { driver: DRIVER });
const adopt = (w, ...more) => run(w, 'adopt', '--data', w.old, '--memory', w.filled, ...more);
const ok = (result, op) => { assert.equal(result.status, 0, op + ': ' + JSON.stringify([result.receipt?.core?.error_code, result.receipt?.core?.msg, result.receipt?.core?.checks?.filter(c => !c.ok), result.stderr]).slice(0, 2500)); return result.receipt.core; };
const refused = (result, words) => { assert.equal(result.status, 1, JSON.stringify(result.receipt)); assert.equal(result.receipt.core.error_code, 'E_ADOPT'); assert.match(result.receipt.core.msg, words); assert.equal(result.receipt.core.changed, false); };
const commit = (at, message) => { git(['-C', at, 'add', '--all']); git(['-C', at, 'commit', '--quiet', '-m', message]); };

/** Every entry under a folder with its content and what a write to it would change. */
function tree(root) {
  const rows = {};
  const walk = at => {
    const info = fs.lstatSync(path.join(root, at), { bigint: true });
    rows[at] = [info.mode, info.size, info.mtimeNs, info.ino, info.isFile() ? createHash('sha256').update(fs.readFileSync(path.join(root, at))).digest('hex') : ''].join(' ');
    if (info.isDirectory()) for (const leaf of fs.readdirSync(path.join(root, at))) walk(path.join(at, leaf));
  };
  walk('.');
  return rows;
}

/** An installed and started new agent, an older agent's stopped folder, and a clone of the new memory that the older one filled. */
function made(label) {
  const w = world({ scratch: path.join(SCRATCH, label), node: NODE, account: os.userInfo().username });
  fs.writeFileSync(w.decl, fs.readFileSync(w.decl, 'utf8').replace('    kind: git\n', '    kind: git\n    frozen: [dna/10-discipline.md]\n'));
  ok(run(w, 'prepare'), 'prepare');
  ok(run(w, 'start'), 'start');
  w.old = path.join(w.scratch, 'old-agent');
  const store = path.join(w.old, 'sessions/0a1b2c3d');
  fs.mkdirSync(path.join(store, 'blobs/ab'), { recursive: true });
  for (const [name, content] of Object.entries({ 'MANIFEST': 'RST', 'LOCK': '', 'records.log': 'the old conversation\n'.repeat(5000), 'blobs/ab/abcd': 'a blob',
    'fake-chronicle.json': JSON.stringify({ states: {}, values: {}, opens: 0 }) }))
    fs.writeFileSync(path.join(store, name), content);
  const meta = { id: '0a1b2c3d', name: 'Main', manuallyNamed: true, createdAt: '2026-11-01T00:00:00.000Z', lastAccessedAt: '2026-12-01T00:00:00.000Z' };
  fs.writeFileSync(path.join(w.old, 'sessions.json'), JSON.stringify({ version: 1, activeSessionId: '0a1b2c3d', sessions: { '0a1b2c3d': meta, ffffffff: { ...meta, id: 'ffffffff' } } }));
  w.recipe = change => fs.writeFileSync(path.join(w.old, '.recipe.json'), JSON.stringify({ name: 'Old', modules: { history: true, lessons: true, workspace: { mounts: [] } },
    agent: { name: 'KitchenFixture', temperature: 0.5, strategy: { type: 'autobiographical' } }, ...change }));
  w.recipe({});
  fs.writeFileSync(path.join(w.old, 'lessons.json'), '[]');
  w.filled = path.join(w.scratch, 'filled');
  git(['clone', '--quiet', w.paths.pack, w.filled]);
  fs.mkdirSync(path.join(w.filled, 'notes/harbor'), { recursive: true });
  fs.writeFileSync(path.join(w.filled, 'notes/harbor/crew.md'), '---\ntype: Memory\ntitle: Harbor crew\n---\nThe crew meets on Thursdays.\n');
  commit(w.filled, 'what I know of the harbor');
  w.commit = git(['-C', w.filled, 'rev-parse', 'HEAD']);
  return w;
}
const HAD = 'sessions/a0b1c2d3';

test('the new agent runs with the old conversation and the filled memory; the old folder is not written; a second run changes nothing', () => {
  const w = made('whole'), before = tree(w.old), { store, pack } = w.paths;
  const core = ok(adopt(w), 'adopt');
  assert.equal(core.changed, true);
  assert.deepEqual(core.adopted, { data: w.old, memory: w.filled, session: '0a1b2c3d', memory_commit: w.commit });
  assert.deepEqual(core.not_carried, { modules: ['lessons', 'workspace'], files: ['lessons.json'] });
  assert.equal(core.copied.files, 5);
  assert.deepEqual(tree(w.old), before);
  assert.equal(git(['-C', pack, 'rev-parse', 'HEAD']), w.commit);
  assert.equal(git(['-C', pack, 'status', '--porcelain']), '');
  assert.equal(git(['-C', pack, 'config', 'user.email']), 'kitchen-e2e@example.invalid');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(store, 'sessions.json'), 'utf8')).activeSessionId, '0a1b2c3d');
  assert.equal(fs.readFileSync(path.join(store, 'sessions/0a1b2c3d/blobs/ab/abcd'), 'utf8'), 'a blob');
  // The Host has started on it, and the new agent's own conversation is kept beside.
  assert.equal(JSON.parse(fs.readFileSync(path.join(store, 'sessions/0a1b2c3d/fake-chronicle.json'), 'utf8')).opens, 1, 'the Host opened the adopted store');
  assert.equal(core.set_aside, path.join(store, '.before-adopt'));
  assert.ok(fs.existsSync(path.join(core.set_aside, HAD)));
  assert.equal(fs.existsSync(path.join(store, '.adopt')), false);
  assert.equal(core.start.changed, true);
  const now = tree(store);
  assert.equal(ok(adopt(w), 'adopt again').changed, false);
  assert.deepEqual(tree(store), now);
  ok(run(w, 'verify'), 'verify');
  // Another old agent cannot take its place.
  const other = kitchen(w, NODE, ['adopt', '--data', w.scratch, '--memory', w.filled, '--decl', w.decl], { driver: DRIVER });
  refused(other, /goes on with the conversation of/u);
});

test('what does not fit is refused before anything of either agent changes, with what to do', async () => {
  const w = made('refused'), { store, pack } = w.paths;
  const both = () => [tree(w.old), tree(pack), tree(path.join(store, 'sessions'))];
  const intact = (words, undo = () => {}) => { const had = both(); refused(adopt(w), words); assert.deepEqual(both(), had); undo(); };

  // The old Host runs: Chronicle's lock on the store is held.
  const holder = spawn('/usr/bin/flock', [path.join(w.old, 'sessions/0a1b2c3d/LOCK'), '/bin/sleep', '60'], { stdio: 'ignore', detached: true });
  while (spawnSync('/usr/bin/flock', ['-n', path.join(w.old, 'sessions/0a1b2c3d/LOCK'), '/bin/true']).status === 0) await new Promise(r => setTimeout(r, 20));
  intact(/still running\. Stop it/u);
  process.kill(-holder.pid, 'SIGKILL');
  await new Promise(resolve => holder.on('exit', resolve));

  w.recipe({ agent: { name: 'Soma' } });
  intact(/called "Soma" in its conversation and the new one "KitchenFixture"/u);
  w.recipe({ agent: { name: 'KitchenFixture', strategy: { type: 'bundle-memory' } } });
  intact(/has the same kind of memory already/u, () => w.recipe({}));
  w.recipe({ agent: { name: 'KitchenFixture', strategy: { type: 'bundle-memory-autobiographical' } } });
  intact(/has the same kind of memory already/u, () => w.recipe({}));

  fs.writeFileSync(path.join(w.filled, 'notes/loose.md'), 'x');
  intact(/filled memory has changes that are not committed/u, () => fs.rmSync(path.join(w.filled, 'notes/loose.md')));
  git(['-C', w.filled, 'checkout', '--quiet', 'HEAD~1']);
  intact(/holds nothing that the new agent does not have/u, () => git(['-C', w.filled, 'checkout', '--quiet', 'main']));
  const dna = fs.readdirSync(path.join(w.filled, 'dna'))[0];
  for (const [what, words] of [[() => fs.appendFileSync(path.join(w.filled, 'dna', dna), 'more\n'), /changes what stays as installed: dna/u],
    [() => fs.writeFileSync(path.join(w.filled, 'dna/99-more.md'), 'more\n'), /changes what stays as installed: dna\/99-more\.md/u],
    [() => fs.symlinkSync('/etc/passwd', path.join(w.filled, 'notes/link.md')), /holds links: notes\/link\.md/u]]) {
    what();
    commit(w.filled, 'odd');
    intact(words, () => git(['-C', w.filled, 'reset', '--hard', '--quiet', w.commit]));
  }
  const stranger = path.join(w.scratch, 'stranger');
  fs.cpSync(w.filled, stranger, { recursive: true });
  git(['-C', stranger, 'checkout', '--quiet', '--orphan', 'fresh']);
  commit(stranger, 'no history');
  const had = both();
  refused(kitchen(w, NODE, ['adopt', '--data', w.old, '--memory', stranger, '--decl', w.decl], { driver: DRIVER }), /has to be a git clone of it/u);
  assert.deepEqual(both(), had);
  git(['-C', pack, 'update-ref', 'refs/okfy/epoch', 'HEAD']);
  intact(/reviewed a conversation of its own/u, () => git(['-C', pack, 'update-ref', '-d', 'refs/okfy/epoch']));
  // The agent was never stopped, and then it goes through.
  assert.ok(fs.lstatSync(path.join(w.paths.unit_dir, w.unit)));
  assert.equal(ok(adopt(w), 'adopt').changed, true);
  assert.equal(run(w, 'adopt', '--data', 'relative', '--memory', w.filled).status, 2);
});

test('a run cut at any moment is finished by the same command, and the agent does not start in between', () => {
  // Each cut leaves the files as that moment has them; what a finished run looks like is the first test's.
  const w = made('cut'), { store, pack } = w.paths, keep = path.join(w.root, 'kitchen');
  const session = path.join(store, 'sessions/0a1b2c3d'), stage = path.join(store, '.adopt');
  const [from, record] = [git(['-C', pack, 'rev-parse', 'HEAD']), path.join(keep, 'adopt.json')];
  // During the copy: half of it is there, and no record. The copy is made anew.
  fs.mkdirSync(path.join(stage, 'sessions/0a1b2c3d'), { recursive: true });
  fs.writeFileSync(path.join(stage, 'sessions/0a1b2c3d/records.log'), 'half');
  ok(run(w, 'remove'), 'remove');
  const place = () => {
    fs.rmSync(stage, { recursive: true, force: true });
    fs.mkdirSync(path.join(stage, 'sessions'), { recursive: true });
    fs.cpSync(path.join(w.old, 'sessions/0a1b2c3d'), path.join(stage, 'sessions/0a1b2c3d'), { recursive: true });
    fs.writeFileSync(path.join(stage, 'sessions.json'), JSON.stringify({ version: 1, activeSessionId: '0a1b2c3d', sessions: { '0a1b2c3d': { id: '0a1b2c3d' } } }));
    fs.writeFileSync(record, JSON.stringify({ schema: 'connectome.kitchen-adopt/v1', state: 'copied', data: w.old, memory: w.filled, session: '0a1b2c3d', from, to: w.commit }), { mode: 0o600 });
  };
  const own = path.join(w.scratch, 'own');
  fs.cpSync(store, own, { recursive: true, filter: file => !file.includes('.adopt') });
  const steps = {
    recorded: () => {},
    'memory half written': () => { git(['-C', pack, 'fetch', '--quiet', w.filled, 'HEAD']); fs.rmSync(path.join(pack, 'notes'), { recursive: true, force: true }); fs.writeFileSync(path.join(pack, '.git/index.lock'), ''); },
    'memory taken': () => { fs.rmSync(path.join(pack, '.git/index.lock')); git(['-C', pack, 'fetch', '--quiet', w.filled, 'HEAD']); git(['-C', pack, 'reset', '--hard', '--quiet', w.commit]); },
    'own set aside': () => { fs.mkdirSync(path.join(store, '.before-adopt')); fs.renameSync(path.join(store, 'sessions'), path.join(store, '.before-adopt/sessions')); },
    'sessions moved': () => { fs.renameSync(path.join(stage, 'sessions'), path.join(store, 'sessions')); },
    'index moved': () => { fs.renameSync(path.join(store, 'sessions.json'), path.join(store, '.before-adopt/sessions.json')); fs.renameSync(path.join(stage, 'sessions.json'), path.join(store, 'sessions.json')); },
  };
  for (const last of Object.keys(steps)) {
    for (const leaf of fs.readdirSync(store)) if (leaf !== '.kitchen-origin') fs.rmSync(path.join(store, leaf), { recursive: true, force: true });
    for (const leaf of fs.readdirSync(own)) if (leaf !== '.kitchen-origin') fs.cpSync(path.join(own, leaf), path.join(store, leaf), { recursive: true });
    fs.rmSync(path.join(pack, '.git/index.lock'), { force: true });
    git(['-C', pack, 'reset', '--hard', '--quiet', from]);
    place();
    for (const [name, step] of Object.entries(steps)) { step(); if (name === last) break; }
    const start = run(w, 'start');
    assert.equal(start.receipt.core.error_code, 'E_ADOPT', last);
    assert.equal(ok(adopt(w), last).changed, true);
    assert.equal(git(['-C', pack, 'rev-parse', 'HEAD']), w.commit, last);
    assert.equal(git(['-C', pack, 'status', '--porcelain']), '', last);
    assert.equal(fs.readFileSync(path.join(session, 'blobs/ab/abcd'), 'utf8'), 'a blob', last);
    assert.equal(JSON.parse(fs.readFileSync(path.join(store, 'sessions.json'), 'utf8')).activeSessionId, '0a1b2c3d', last);
    assert.ok(fs.existsSync(path.join(store, '.before-adopt', HAD)), last);
    assert.equal(JSON.parse(fs.readFileSync(path.join(store, '.before-adopt/sessions.json'), 'utf8')).activeSessionId, 'a0b1c2d3', last);
    assert.equal(fs.existsSync(stage), false, last);
    ok(run(w, 'remove'), 'remove after ' + last);
    if (last !== 'recorded') continue;
    // All is taken over, and the run was cut before the start.
    assert.equal(ok(adopt(w), 'taken over').changed, true);
    assert.ok(fs.lstatSync(path.join(w.paths.unit_dir, w.unit)), 'the agent was started');
    assert.equal(ok(adopt(w), 'once more').changed, false);
    // Its unit is there and does not run, as after a start that failed.
    assert.equal(spawnSync(path.join(w.tools, 'systemctl'), ['--user', 'stop', w.unit]).status, 0);
    assert.equal(ok(adopt(w), 'stopped').changed, true);
    assert.equal(ok(adopt(w), 'and running').changed, false);
    ok(run(w, 'remove'), 'remove');
  }
});
