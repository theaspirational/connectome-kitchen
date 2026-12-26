// A conversation with a memory of its own (`/session new` of the Host): Kitchen checks, reads back and backs up the memory
// in use, and its record of ownership stays on the one it installed. The world is the stand-ins' of test/kitchen/world.mjs;
// what the Host leaves (a sibling folder and its name in sessions.json) is written here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { privateScratch, world, kitchen, git } from '../kitchen/world.mjs';
import { memories, ownMemory } from '../../dist/kitchen/session-memory.js';
import { lostConversation } from '../../dist/kitchen/conversation.js';
import { backupChecks, backupUnits } from '../../dist/kitchen/backup.js';
import { load } from '../../dist/kitchen/ops.js';
import { remote } from '../../dist/kitchen/remote.js';

const SCRATCH = privateScratch('session-memory'), DRIVER = path.resolve('test/kitchen/driver.mjs'), NODE = process.execPath;
test.after(() => fs.rmSync(SCRATCH, { recursive: true, force: true }));
const run = (w, ...argv) => kitchen(w, NODE, [...argv, '--decl', w.decl], { driver: DRIVER });
const ok = (result, op) => { assert.equal(result.status, 0, op + ': ' + JSON.stringify([result.receipt?.core?.error_code, result.receipt?.core?.msg, result.receipt?.core?.checks?.filter(c => !c.ok), result.stderr]).slice(0, 2500)); return result.receipt.core; };
const red = result => { assert.notEqual(result.status, 0); return result.receipt.core.checks.filter(check => !check.ok).map(check => check.name); };
const row = (core, name) => core.checks.find(check => check.name === name);
const stop = w => spawnSync(path.join(w.tools, 'systemctl'), ['--user', 'stop', w.unit]);
const SECOND = '1a2b3c4d';

/** An installed agent that has run, and then `/session new`: the folder beside `pack` and the entry that names it. */
function made(label) {
  const w = world({ scratch: path.join(SCRATCH, label), node: NODE, account: os.userInfo().username });
  fs.writeFileSync(w.decl, fs.readFileSync(w.decl, 'utf8').replace('    kind: git\n', '    kind: git\n    frozen: [dna/10-discipline.md]\n'));
  ok(run(w, 'prepare'), 'prepare');
  ok(run(w, 'start'), 'start');
  w.index = path.join(w.paths.store, 'sessions.json');
  w.first = JSON.parse(fs.readFileSync(w.index, 'utf8')).activeSessionId;
  w.own = path.join(path.dirname(w.paths.pack), 'pack-' + SECOND);
  git(['clone', '--quiet', '--no-hardlinks', w.paths.pack, w.own]);
  fs.chmodSync(w.own, 0o700);
  git(['-C', w.own, 'remote', 'remove', 'origin']);
  for (const key of ['user.name', 'user.email']) git(['-C', w.own, 'config', key, git(['-C', w.paths.pack, 'config', key])]);
  const store = path.join(w.paths.store, 'sessions');
  fs.cpSync(path.join(store, w.first), path.join(store, SECOND), { recursive: true });
  w.select = id => {
    const value = JSON.parse(fs.readFileSync(w.index, 'utf8')), meta = value.sessions[w.first];
    value.sessions[SECOND] = { ...meta, id: SECOND, name: 'Second', memory: 'pack-' + SECOND };
    fs.writeFileSync(w.index, JSON.stringify({ ...value, version: id === SECOND ? 2 : 1, activeSessionId: id }, null, 2) + '\n');
  };
  w.select(SECOND);
  return w;
}

test('verify, prepare, start and readback are about the memory in use, and say where it is', () => {
  const w = made('checks');
  const head = git(['-C', w.paths.pack, 'rev-parse', 'HEAD']);
  fs.writeFileSync(path.join(w.own, 'notes/own.md'), '---\ntype: Memory\ntitle: Own\n---\nOf the second conversation.\n');
  git(['-C', w.own, 'add', '-A']);
  git(['-C', w.own, 'commit', '--quiet', '-m', 'Own']);
  const own = git(['-C', w.own, 'rev-parse', 'HEAD']);
  assert.notEqual(own, head);

  const verified = ok(run(w, 'verify'), 'verify');
  assert.match(row(verified, 'state.pack.in_use').detail, new RegExp('memory of its own, made by /session new: ' + w.own, 'u'));
  assert.equal(row(verified, 'state.pack.git').detail, 'work tree HEAD ' + own);
  assert.equal(row(verified, 'state.pack.origin').ok, true);
  ok(run(w, 'prepare'), 'prepare');
  ok(run(w, 'start'), 'start');
  // While it runs nothing of a memory is opened. Stopped, the copy that is read is of the one in use.
  const busy = ok(run(w, 'readback'), 'readback');
  assert.equal(busy.readback.state.status, 'not_read');
  assert.ok(row(busy, 'state.pack.in_use'));
  stop(w);
  const read = ok(run(w, 'readback'), 'readback, stopped');
  assert.equal(read.readback.state.status, 'ok');
  assert.equal(read.checks.filter(check => check.name === 'state.pack.in_use').length, 1);

  // What a person does to the older one is not of the conversation in use; what breaks this one is.
  fs.appendFileSync(path.join(w.paths.pack, 'dna/10-discipline.md'), 'Changed.\n');
  ok(run(w, 'verify'), 'verify');
  ok(run(w, 'readback'), 'readback');
  fs.appendFileSync(path.join(w.own, 'dna/10-discipline.md'), 'Changed.\n');
  assert.deepEqual(red(run(w, 'readback')), ['state.pack.frozen']);
  assert.deepEqual(red(run(w, 'verify')), ['state.pack.frozen', 'template.memory.dna']);
  git(['-C', w.own, 'checkout', '--quiet', '--', 'dna']);
  git(['-C', w.paths.pack, 'checkout', '--quiet', '--', 'dna']);

  // Back to the first conversation: the installed memory, and nothing said of another.
  w.select(w.first);
  const back = ok(run(w, 'verify'), 'verify');
  assert.equal(row(back, 'state.pack.in_use'), undefined);
  assert.equal(row(back, 'state.pack.git').detail, 'work tree HEAD ' + head);
});

test('its folder is gone: the checks are red and a person reads what to put back', () => {
  const w = made('gone');
  fs.renameSync(w.own, w.own + '.elsewhere');
  const result = run(w, 'readback');
  assert.ok(red(result).includes('conversation'));
  assert.match(row(result.receipt.core, 'conversation').detail, new RegExp('^the memory of the agent\'s conversation is gone: ' + w.own + ' is not there\\. The agent does not start, and does not go on over another memory', 'u'));
  const started = run(w, 'start');
  assert.notEqual(started.status, 0);
  assert.match(started.receipt.core.msg, /memory of the agent's conversation is gone/u);
  fs.renameSync(w.own + '.elsewhere', w.own);
  ok(run(w, 'verify'), 'verify');
});

test('only a folder of the agent\'s own form is taken from sessions.json', () => {
  const data = path.join(SCRATCH, 'names'), installed = '/srv/agent/memory';
  fs.mkdirSync(data);
  const said = sessions => { fs.writeFileSync(path.join(data, 'sessions.json'), JSON.stringify({ version: 2, activeSessionId: 'a', sessions })); return { paths: { data_dir: data } }; };
  assert.equal(ownMemory(said({ a: { id: 'a', memory: 'memory-1a2b3c4d' } }), installed), '/srv/agent/memory-1a2b3c4d');
  for (const memory of [undefined, '', 'memory', '../memory-1a2b3c4d', 'memory-1a2b3c4d/x', 'other-1a2b3c4d', 'memory-1A2B3C4D', 7])
    assert.equal(ownMemory(said({ a: { id: 'a', memory } }), installed), null, String(memory));
  assert.deepEqual(memories(said({ a: { id: 'a' }, b: { memory: 'memory-22222222' }, c: { memory: 'memory-11111111' } }), installed),
    [installed, '/srv/agent/memory-11111111', '/srv/agent/memory-22222222']);
  fs.writeFileSync(path.join(data, 'sessions.json'), '{');
  assert.deepEqual([ownMemory({ paths: { data_dir: data } }, installed), memories({ paths: { data_dir: data } }, installed)], [null, [installed]]);
  assert.equal(lostConversation({ paths: { data_dir: data }, state: { memory: { kind: 'git' } } }, false), null);
});

test('kitchen remote is about the memory in use, and never takes the repository of another one', async () => {
  const w = made('remote');
  const url = 'git@example.invalid:owner/first.git', failures = [], notes = [];
  git(['-C', w.paths.pack, 'remote', 'add', 'origin', url]);
  const answers = [url, 'git@example.invalid:owner/second.git'];
  const ui = { section() {}, success() {}, note: s => notes.push(s), failure: s => failures.push(s), interview: { text: async () => answers.shift() } };

  const outcome = await remote(load(w.decl), ui);
  assert.deepEqual([outcome.core.origin, outcome.core.path], ['added', w.own]);
  assert.deepEqual(failures, ['That repository is the backup of another memory of this agent, ' + w.paths.pack + '. This one needs a repository of its own.']);
  assert.equal(git(['-C', w.own, 'config', 'remote.origin.url']), 'git@example.invalid:owner/second.git');
  assert.equal(git(['-C', w.paths.pack, 'config', 'remote.origin.url']), url);
});

test('readback says that the memory in use has no backup where an older one has', () => {
  const dir = path.join(SCRATCH, 'backup'), repo = path.join(dir, 'memory'), units = path.join(dir, 'units');
  fs.mkdirSync(units, { recursive: true });
  const decl = { state: { memory: { kind: 'git' } }, paths: { state: dir, data_dir: dir, unit_dir: units, resources: { memory: repo } }, tools: { git: '/usr/bin/git', systemctl: '/bin/false' } };
  fs.writeFileSync(path.join(dir, 'sessions.json'), JSON.stringify({ version: 2, activeSessionId: 'b', sessions: { a: { id: 'a' }, b: { id: 'b', memory: 'memory-1a2b3c4d' } } }));
  assert.deepEqual(backupChecks(decl), []);
  fs.writeFileSync(path.join(units, backupUnits(repo, '', '/usr/bin/git').name + '.timer'), '');
  const [only, ...rest] = backupChecks(decl);
  assert.deepEqual(rest, []);
  assert.equal(only.name, 'backup.memory-1a2b3c4d');
  assert.match(only.detail, new RegExp('^the memory in use is not backed up: ' + repo + '-1a2b3c4d\\.', 'u'));
});
