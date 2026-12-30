// `kitchen delete` and `kitchen uninstall` (src/kitchen/delete.ts): what goes, what stays, what is asked, and a deletion that
// was cut off. The first test deletes an agent that the stand-ins of test/kitchen/world.mjs installed and started; the others
// lay out an agent's folder as `kitchen install` leaves it, with a service manager that knows no service.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { privateScratch, world, kitchen, git } from '../kitchen/world.mjs';
import { deleteAgent, uninstall } from '../../dist/kitchen/delete.js';
import { backupAgent, backupUnits } from '../../dist/kitchen/backup.js';
import { unitText } from '../../dist/stable-launch.js';
import { MARKER } from '../../dist/io/launchd.js';

const SCRATCH = privateScratch('delete'), DRIVER = path.resolve('test/kitchen/driver.mjs'), NODE = process.execPath, user = os.userInfo().username;
test.after(() => spawnSync('chmod', ['-R', 'u+rwx', SCRATCH]) && fs.rmSync(SCRATCH, { recursive: true, force: true }));
const put = (file, text = 'x', mode = 0o600) => { fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); fs.writeFileSync(file, text, { mode }); };
const has = file => { try { fs.lstatSync(file); return true; } catch { return false; } };
const tree = dir => has(dir) ? fs.readdirSync(dir, { recursive: true }).sort() : null;
/** Answers each question by its words, and keeps what was said. */
function screen(answers = {}) {
  const said = [], asked = [], reply = (label, none) => { asked.push(label); const key = Object.keys(answers).find(each => label.includes(each)); return key ? answers[key] : none; };
  const say = text => said.push(text);
  return { said, asked, text: () => said.join('\n'), section: say, note: say, plain: say, success: say, failure: say, spinner: label => ok => say((ok ? 'done ' : 'failed ') + label),
    interview: { text: async label => reply(label, ''), confirm: async label => reply(label, false) } };
}
const run = (go, ...args) => go(...args).then(outcome => ({ outcome }), error => ({ error }));

/** A home with agents as `connectome install` lays them out; no service was ever there. */
function home(label, names = ['test']) {
  const made = homeOf(label, names); fs.mkdirSync(made.at('connectome'), { recursive: true, mode: 0o700 }); return made;
}
function homeOf(label, names) {
  const base = path.join(SCRATCH, label), at = (...words) => path.join(base, 'home', ...words), calls = path.join(base, 'calls');
  fs.mkdirSync(at(), { recursive: true, mode: 0o700 }); fs.mkdirSync(path.join(base, 'tmp'));
  const systemctl = path.join(base, 'systemctl');
  put(systemctl, '#!/bin/sh\necho "$*" >>' + calls + '\ncase "$*" in *show*) printf "LoadState=not-found\\nActiveState=inactive\\nSubState=dead\\nMainPID=0\\nFragmentPath=\\nDropInPaths=\\nInvocationID=\\nNeedDaemonReload=no\\n" ;; print*) exit 113 ;; esac\n', 0o755);
  const agents = new Map();
  for (const name of names) agents.set(name, agent(at('connectome', name), name, at(), systemctl));
  return { at, base, calls: () => has(calls) ? fs.readFileSync(calls, 'utf8') : '', agents, systemctl, seams: { home: at(), tmp: path.join(base, 'tmp'), agents, mac: false, machine: [], systemctl, processes: () => '' } };
}
function agent(folder, name, at, systemctl, more = {}) {
  const base = folder + '/system/program', root = base + '/' + name;
  const paths = { base, root, unit_dir: at + '/.config/systemd/user', secrets_file: folder + '/secrets/keys/keys.json', data_dir: folder + '/conversation', state: folder + '/secrets/sign-in', resources: { memory: folder + '/memory' }, ...more.paths };
  const file = folder + '/agent.yaml';
  put(file, JSON.stringify({ schema: 'connectome.kitchen-agent/v1', extends: { source: 'bundle:main', commit: 'a'.repeat(40), sha256: 'b'.repeat(64) }, name, user, home: at,
    paths, inputs: { dir: more.inputs ?? folder + '/system/downloads' }, tools: { systemctl } }, null, 2));
  put(paths.root + '/kitchen/.state-lock');
  put(paths.root + '/builds/one/app/index.js', 'program');
  fs.chmodSync(paths.root + '/builds/one/app', 0o500);
  put(paths.secrets_file + '.binding-gate', '{}');
  put(paths.state + '/codex-home-gate/auth.json', '{}');
  put(paths.data_dir + '/.kitchen-origin'); put(paths.data_dir + '/sessions.json', '{}');
  for (const each of Object.values(paths.resources ?? { memory: paths.state + '/memory' })) memory(each);
  put((more.inputs ?? folder + '/system/downloads') + '/objects/' + 'c'.repeat(64) + '/part.tgz');
  put((more.inputs ?? folder + '/system/downloads') + '/SHA256SUMS');
  return file;
}
function memory(dir) {
  put(dir + '/notes/one.md', 'one\n');
  git(['init', '--quiet', '--initial-branch=main', dir]); git(['-C', dir, 'add', '--all']); git(['-C', dir, 'commit', '--quiet', '-m', 'one']);
  put(dir + '/.git/kitchen-origin');
}
const commit = (dir, words) => { put(dir + '/notes/' + words + '.md', words); git(['-C', dir, 'add', '--all']); git(['-C', dir, 'commit', '--quiet', '-m', words]); };
const go = (w, name, ui, more = {}) => { const changes = []; return run(deleteAgent, w.agents.get(name), {}, ui, { planOnly: false, changes, seams: w.seams, ...more }).then(done => ({ ...done, changes })); };
const all = (w, ui, seams = {}, more = {}) => { const changes = []; return run(uninstall, {}, ui, { planOnly: false, changes, seams: { ...w.seams, ...seams }, ...more }).then(done => ({ ...done, changes })); };

test('an agent that runs is stopped and deleted, after its name is typed and not before', async () => {
  const w = world({ scratch: path.join(SCRATCH, 'real'), node: NODE, account: user });
  for (const op of ['prepare', 'start']) assert.equal(kitchen(w, NODE, [op, '--decl', w.decl], { driver: DRIVER }).status, 0, op);
  const seams = { home: path.dirname(w.decl), tmp: SCRATCH, mac: false, agents: new Map() }, unit = path.join(w.paths.unit_dir, w.unit);
  const calls = () => fs.readFileSync(path.join(w.tools, 'fake-systemd/calls.log'), 'utf8').split('\n').filter(line => line.startsWith('--user stop')).length;
  const plan = await deleteAgent(w.decl, {}, screen(), { planOnly: true, changes: [], seams });
  assert.equal(plan.core.changed, false);
  const before = tree(w.home);
  const no = screen({ type: 'kitchen' }), refused = await run(deleteAgent, w.decl, {}, no, { planOnly: false, changes: [], seams });
  assert.equal(refused.error.code, 'E_ABORTED');
  assert.deepEqual(tree(w.home), before);
  assert.equal(calls(), 0);
  const blind = await run(deleteAgent, w.decl, {}, { ...screen(), interview: undefined }, { planOnly: false, changes: [], seams });
  assert.equal(blind.error.code, 'E_CONTRACT');

  const ui = screen({ type: 'kitchen-e2e' }), { outcome, error } = await run(deleteAgent, w.decl, {}, ui, { planOnly: false, changes: [], seams });
  assert.equal(error, undefined, error?.stack);
  assert.equal(outcome.status, 0);
  assert.equal(calls(), 1);
  for (const file of [unit, w.root, w.paths.pack, w.paths.store, w.paths.secrets_file, w.decl]) assert.equal(has(file), false, file);
});

test('the folder goes whole, with what /session new made, and the other agent is as it was', async () => {
  const w = home('whole', ['test', 'other']), folder = w.at('connectome/test'), kept = tree(w.at('connectome/other'));
  memory(folder + '/memory-1a2b3c4d');
  fs.rmSync(folder + '/memory-1a2b3c4d/.git/kitchen-origin');
  put(folder + '/.DS_Store'); put(folder + '/system/.DS_Store'); fs.mkdirSync(folder + '/system/empty');
  put(folder + '/system/program/test/workspace/output/letter.txt');
  const scratch = path.join(w.base, 'tmp', 'okfy-publication-' + process.getuid() + '-' + createHash('sha256').update(folder + '/memory').digest('hex').slice(0, 32));
  put(scratch + '/clone/file');
  const ui = screen({ type: 'test' }), { outcome, error, changes } = await go(w, 'test', ui);
  assert.equal(error, undefined, error?.stack);
  assert.deepEqual([outcome.status, ui.asked], [0, ['There is no way back. To delete, type test']]);
  assert.equal(has(folder), false, String(tree(folder)));
  assert.equal(has(scratch), false);
  assert.deepEqual(tree(w.at('connectome/other')), kept);
  assert.ok(changes.includes('deleted ' + folder));
  assert.match(ui.text(), /There is no backup of .*memory \(1 commit\)/u);
  assert.match(ui.text(), /1 file that you gave the agent or that it made for you is in/u);
});

test('what is not Kitchen\'s in the folder is named, and goes only on a second yes', async () => {
  const w = home('strangers'), folder = w.at('connectome/test');
  put(folder + '/taxes.pdf'); put(folder + '/secrets/mine.txt'); put(folder + '/memory-notes/x.md');
  const ui = screen({ type: 'test' }), { outcome } = await go(w, 'test', ui);
  assert.equal(outcome.status, 0);
  assert.match(ui.asked[0], /did not put there too \(3 entries above\)/u);
  assert.deepEqual(tree(folder), ['memory-notes', 'memory-notes/x.md', 'secrets', 'secrets/mine.txt', 'taxes.pdf']);
  assert.match(ui.text(), /connectome\/test {2}\(it holds what connectome-kitchen did not put there\)/u);

  const yes = home('strangers-too');
  put(yes.at('connectome/test/taxes.pdf'));
  await go(yes, 'test', screen({ type: 'test', 'did not put there': true }));
  assert.equal(has(yes.at('connectome')), false);
});

test('its settings file by any other path is the same agent', async () => {
  const w = home('spelling'), folder = w.at('connectome/test');
  fs.renameSync(folder, w.at('moved')); fs.symlinkSync(w.at('moved'), folder);
  fs.writeFileSync(w.at('moved/agent.yaml'), fs.readFileSync(w.at('moved/agent.yaml'), 'utf8').replaceAll(folder, w.at('moved')));
  w.agents.set('test', w.at('moved/agent.yaml'));
  const changes = [], { outcome, error } = await run(deleteAgent, folder + '/../test/agent.yaml', {}, screen({ type: 'test' }), { planOnly: false, changes, seams: w.seams });
  assert.equal(error, undefined, error?.stack);
  assert.deepEqual(outcome.core.stays, []);
  assert.deepEqual([has(w.at('moved')), has(w.at('connectome'))], [false, false]);
});

test('what came while the question was open is not deleted unseen', async () => {
  const w = home('late'), folder = w.at('connectome/test'), ui = screen({ type: 'test' }), text = ui.interview.text;
  ui.interview.text = label => { memory(folder + '/memory-1a2b3c4d'); return text(label); };
  const { error } = await go(w, 'test', ui);
  assert.equal(error?.code, 'E_ABORTED');
  assert.match(error.detail, /memory-1a2b3c4d came while the question was open/u);
  assert.ok(has(folder + '/memory/.git') && has(folder + '/conversation/sessions.json'));
  // A commit of that moment is in no list either.
  const busy = screen({ type: 'test' }), answer = busy.interview.text;
  busy.interview.text = label => { commit(folder + '/memory', 'newest'); return answer(label); };
  assert.match((await go(w, 'test', busy)).error?.detail ?? '', /connectome\/test\/memory was written to while the question was open/u);
  // Nor is its own service, started then, somebody else's: it is not as this Kitchen installed it, so nothing goes.
  const started = screen({ type: 'test' }), yes = started.interview.text, unit = w.at('.config/systemd/user/connectome-test.service');
  started.interview.text = label => { put(unit, unitText(folder + '/system/program/test/launch', ['--headless']), 0o644); return yes(label); };
  assert.ok((await go(w, 'test', started)).error);
  assert.ok(has(folder + '/memory/.git'));
  fs.rmSync(unit);
  assert.equal((await go(w, 'test', screen({ type: 'test' }))).outcome?.status, 0);
  assert.equal(has(folder), false);
});

test('settings directly in the home, or outside it, take nothing with them', async () => {
  const w = home('loose', ['other']);
  bootstrap(w); put(w.at('letter.txt'));
  const spread = { inputs: w.at('kitchen-inputs'), paths: { base: w.at('.local/share/connectome'), root: w.at('.local/share/connectome/loose'), secrets_file: w.at('.config/connectome-secrets/loose.json'), data_dir: w.at('.local/state/connectome/loose'), state: w.at('.local/share/connectome-state/loose'), resources: undefined } };
  agent(w.at(), 'loose', w.at(), w.systemctl, spread);
  const { outcome, error } = await run(deleteAgent, w.at('agent.yaml'), {}, screen({ type: 'loose' }), { planOnly: false, changes: [], seams: w.seams });
  assert.equal(error, undefined, error?.stack);
  assert.equal(outcome.status, 0);
  assert.deepEqual([has(w.at('agent.yaml')), has(w.at('.local/share/connectome/loose')), has(w.at('letter.txt')), has(w.at('.local/share/connectome/.kitchen/launcher.json'))], [false, false, true, true]);
  const out = path.join(w.base, 'outside');
  agent(out, 'loose', w.at(), w.systemctl, spread);
  const done = await run(deleteAgent, out + '/agent.yaml', {}, screen({ type: 'loose' }), { planOnly: false, changes: [], seams: w.seams });
  assert.equal(done.error, undefined, done.error?.stack);
  assert.ok(done.outcome.core.stays.some(each => each.path === out + '/agent.yaml'));
  assert.equal(has(w.at('.local/share/connectome/loose')), false);
});

test('a service of the same name that starts another agent is left alone', async () => {
  const w = home('namesake'), unit = w.at('.config/systemd/user/connectome-test.service');
  put(unit, unitText(w.at('elsewhere/program/test/launch'), ['--headless']), 0o644); put(w.at('elsewhere/program/test/launch'));
  assert.equal((await go(w, 'test', screen({ type: 'test' }))).outcome?.status, 0);
  assert.ok(has(unit) && !/--user stop/u.test(w.calls()));
  assert.equal(has(w.at('connectome/test')), false);
});

test('a deletion that was cut off anywhere is finished by the same command', async () => {
  const probe = home('cut-probe'), all = (await go(probe, 'test', screen({ type: 'test' }))).changes.length;
  assert.ok(all > 6);
  for (let cut = 1; cut < all; cut++) {
    const w = home('cut-' + cut), changes = [];
    changes.push = function (...words) { Array.prototype.push.apply(this, words); if (this.length === cut) throw new Error('cut'); return this.length; };
    const first = await run(deleteAgent, w.agents.get('test'), {}, screen({ type: 'test' }), { planOnly: false, changes, seams: w.seams });
    assert.match(first.error?.message ?? '', /cut/u, String(cut));
    if (!has(w.agents.get('test'))) { assert.ok(cut >= all - 3, 'the settings go last'); continue; }
    const ui = screen({ type: 'test' }), again = await go(w, 'test', ui);
    assert.equal(again.error, undefined, cut + ': ' + again.error?.stack);
    assert.equal(has(w.at('connectome')), false, cut + ': ' + tree(w.at('connectome')));
    assert.equal(ui.asked.length, 1, cut + ': nothing of it is taken for a stranger');
  }
  // Half of a directory is gone, the marks of its owner among it.
  const w = home('cut-half'), folder = w.at('connectome/test');
  fs.renameSync(folder + '/conversation', folder + '/.conversation.deleting'); fs.rmSync(folder + '/.conversation.deleting/.kitchen-origin');
  assert.equal((await go(w, 'test', screen({ type: 'test' }))).outcome?.status, 0);
  assert.equal(has(folder), false);
});

test('links are deleted and never followed', async () => {
  const w = home('links'), folder = w.at('connectome/test'), elsewhere = w.at('disk/memory');
  fs.mkdirSync(w.at('disk')); fs.renameSync(folder + '/memory', elsewhere); fs.symlinkSync(elsewhere, folder + '/memory');
  put(w.at('photos/one.jpg')); fs.symlinkSync(w.at('photos'), folder + '/conversation/photos');
  const ui = screen({ type: 'test' }), { outcome, error } = await go(w, 'test', ui);
  assert.equal(error, undefined, error?.stack);
  assert.equal(outcome.status, 0);
  assert.equal(has(folder), false);
  assert.ok(has(elsewhere + '/.git/kitchen-origin') && has(w.at('photos/one.jpg')));
  assert.match(ui.text(), /disk\/memory {2}\(.*is only a link to it\)/u);
});

test('an agent elsewhere goes with its link, and its neighbours stay', async () => {
  const w = home('other-computer'), folder = w.at('work/mac');
  w.agents.set('mac', agent(folder, 'mac', w.at(), w.systemctl));
  put(w.at('work/report.txt')); fs.symlinkSync(folder, w.at('connectome/mac'));
  const { outcome } = await go(w, 'mac', screen({ type: 'mac' }));
  assert.equal(outcome.status, 0);
  assert.deepEqual([has(folder), has(w.at('connectome/mac')), has(w.at('work/report.txt')), has(w.at('connectome/test/agent.yaml'))], [false, false, true, true]);
});

test('an agent of the layout before one folder: its own parts go, and what another one uses stays', async () => {
  const w = home('scattered', []), old = name => ({ inputs: w.at('kitchen-inputs'), paths: { base: w.at('.local/share/connectome'), root: w.at('.local/share/connectome', name),
    secrets_file: w.at('.config/connectome-secrets', name + '.json'), data_dir: w.at('.local/state/connectome', name), state: w.at('.local/share/connectome-state', name), resources: undefined } });
  w.agents.set('one', agent(w.at('bundle-memory'), 'one', w.at(), w.systemctl, old('one')));
  w.agents.set('two', agent(w.at('second'), 'two', w.at(), w.systemctl, old('two')));
  const own = w.at('.local/share/connectome-state/one/memory-1a2b3c4d');
  memory(own); fs.rmSync(own + '/.git/kitchen-origin'); fs.symlinkSync(w.at('bundle-memory'), w.at('connectome/bundle-memory'));
  put(w.at('bundle-memory/notes.txt')); put(w.at('.local/share/connectome/.kitchen/launcher.json'));
  const ui = screen({ type: 'one' }), { outcome, error } = await go(w, 'one', ui);
  assert.equal(error, undefined, error?.stack);
  assert.equal(outcome.status, 0);
  for (const gone of ['.local/share/connectome/one', '.config/connectome-secrets/one.json.binding-gate', '.local/state/connectome/one', '.local/share/connectome-state/one', 'bundle-memory/agent.yaml', 'connectome/bundle-memory']) assert.equal(has(w.at(gone)), false, gone);
  for (const kept of ['.local/share/connectome/two/kitchen', '.config/connectome-secrets/two.json.binding-gate', '.local/state/connectome/two', '.local/share/connectome-state/two/memory', 'kitchen-inputs/objects', 'bundle-memory/notes.txt', '.local/share/connectome/.kitchen/launcher.json']) assert.ok(has(w.at(kept)), kept);
  assert.match(ui.text(), /kitchen-inputs {2}\(the agent two uses it too\)/u);
  // Nothing in ~/connectome leads to it, its settings cannot be read, and it uses the inputs too.
  const unlinked = home('unlinked', []);
  const spread = name => ({ inputs: unlinked.at('kitchen-inputs'), paths: { base: unlinked.at('.local/share/connectome'), root: unlinked.at('.local/share/connectome', name), secrets_file: unlinked.at('.config/connectome-secrets', name + '.json'), data_dir: unlinked.at('.local/state/connectome', name), state: unlinked.at('.local/share/connectome-state', name), resources: undefined } });
  agent(unlinked.at('bundle-memory'), 'one', unlinked.at(), unlinked.systemctl, spread('one'));
  unlinked.agents.set('two', agent(unlinked.at('second'), 'two', unlinked.at(), unlinked.systemctl, spread('two')));
  const settings = fs.readFileSync(unlinked.at('bundle-memory/agent.yaml')); fs.writeFileSync(unlinked.at('bundle-memory/agent.yaml'), 'schema: connectome.kitchen-agent/v1\nname: [');
  await go(unlinked, 'two', screen({ type: 'two' }));
  assert.ok(has(unlinked.at('kitchen-inputs/objects'))); fs.writeFileSync(unlinked.at('bundle-memory/agent.yaml'), settings);
  assert.ok(has(unlinked.at('kitchen-inputs/objects')));

  // Cut in the middle of its memory, whose mark is gone already.
  w.agents.delete('one');
  const half = w.at('.local/share/connectome-state/two'); fs.renameSync(half + '/memory', half + '/.memory.deleting'); fs.rmSync(half + '/.memory.deleting/.git/kitchen-origin');
  await go(w, 'two', screen({ type: 'two' }));
  assert.equal(has(half), false);
  assert.deepEqual([has(w.at('kitchen-inputs')), has(w.at('second')), has(w.at('.local/state/connectome'))], [false, false, false]);
});

test('it says what is in no backup, and that the backup stays', async () => {
  const w = home('backup'), repo = w.at('connectome/test/memory'), remote = path.join(w.base, 'backup.git');
  git(['init', '--quiet', '--bare', '--initial-branch=main', remote]);
  git(['-C', repo, 'remote', 'add', 'origin', 'file://' + remote]);
  const said = async () => (await go(w, 'test', screen(), { planOnly: true })).outcome.core.agents[0].memory.join('\n');
  assert.match(await said(), /^1 commit of .*memory is not in its backup/u);
  git(['-C', repo, 'push', '--quiet', 'origin', 'main']);
  assert.match(await said(), /has every commit of it\. The copy there is not deleted/u);
  commit(repo, 'two'); commit(repo, 'three'); put(repo + '/notes/four.md');
  assert.match(await said(), /^2 commits of .*are not in its backup[^\n]*\n {2}git -C \S+ push origin main\n[^\n]*\n.* has 1 change that is in no commit/u);
  git(['-C', repo, 'add', '--all']); git(['-C', repo, 'commit', '--quiet', '-m', 'four']); git(['-C', repo, 'push', '--quiet', 'origin', 'main']);
  git(['-C', repo, 'checkout', '--quiet', '-b', 'aside']); commit(repo, 'five'); git(['-C', repo, 'checkout', '--quiet', 'main']);
  assert.match(await said(), /^1 commit of .* is not in its backup at \S+ 1 of these is on another branch\.$/mu);
  // The memory of a conversation that went back to an earlier message has a branch of its own, which the backup sends too.
  git(['-C', repo, 'checkout', '--quiet', '-b', 'memory-rollback-at-16-1']); commit(repo, 'back');
  assert.match(await said(), /^2 commits of .* 1 of these is on another branch\. To send what is of the memory there first[^\n]*\n {2}git -C \S+ push origin main 'refs\/heads\/memory-\*:refs\/heads\/memory-\*'$/mu);
  git(['-C', repo, 'push', '--quiet', 'origin', 'refs/heads/memory-*:refs/heads/memory-*']); git(['-C', repo, 'checkout', '--quiet', 'main']);
  assert.match(await said(), /^1 commit of .* is not in its backup at \S+ 1 of these is on another branch\.$/mu);
  git(['-C', repo, 'checkout', '--quiet', 'aside']); git(['-C', repo, 'branch', '--quiet', '-M', 'main', 'renamed']);
  assert.match(await said(), /^1 commit of .* is not in its backup at \S+ 1 of these is on another branch\.$/mu); // no main, and one checked out that is not sent
  git(['-C', repo, 'branch', '--quiet', '-M', 'renamed', 'main']); git(['-C', repo, 'checkout', '--quiet', 'main']);
  for (const each of ['six', 'seven']) { fs.appendFileSync(repo + '/notes/one.md', each); git(['-C', repo, 'stash', '--quiet']); }
  put(repo + '/.git/info/exclude', '*.private\n.okfy-cache\n'); put(repo + '/a.private'); put(repo + '/.okfy-cache/x');
  const loose = await said();
  assert.match(loose, / has 2 stashes, which no backup has\./u); assert.match(loose, / has 1 entry that its \.gitignore keeps out/u);
  git(['-C', repo, 'stash', 'clear']); fs.rmSync(repo + '/a.private');
  fs.renameSync(remote, remote + '.gone');
  assert.match(await said(), /did not answer/u);

  // Its schedule goes too, by the files that `kitchen remote` wrote. One that was changed since is not touched, nor is the agent.
  const { name, service, timer } = backupUnits(repo, 'file://' + remote, '/usr/bin/git'), units = w.at('.config/systemd/user');
  put(path.join(units, name + '.service'), service); put(path.join(units, name + '.timer'), '# mine\n' + timer);
  const no = await go(w, 'test', screen({ type: 'test' }));
  assert.equal(no.error?.code, 'E_UNIT_CONFLICT');
  assert.ok(has(repo) && has(path.join(units, name + '.timer')));
  fs.writeFileSync(path.join(units, name + '.timer'), timer);
  assert.equal((await go(w, 'test', screen({ type: 'test' }))).outcome?.status, 0);
  assert.match(w.calls(), new RegExp('--user disable --now ' + name + '\\.timer', 'u'));
  assert.deepEqual(fs.readdirSync(units), []);
});

/** What the bootstrap script leaves. */
function bootstrap(w) {
  const launcher = w.at('.local/bin/kitchen');
  put(launcher, '#!/bin/sh\n', 0o755);
  put(w.at('.local/share/connectome/.kitchen/launcher.json'), JSON.stringify({ path: launcher, sha256: createHash('sha256').update('#!/bin/sh\n').digest('hex') }));
  put(w.at('.local/share/connectome/.kitchen/kitchen/one/kitchen.mjs'));
  if (!has(w.at('.local/bin/connectome'))) fs.symlinkSync('kitchen', w.at('.local/bin/connectome'));
}
const orphan = (w, name) => put(w.at('.config/systemd/user/connectome-' + name + '.service'), unitText(w.at('connectome', name, 'system/program', name, 'launch'), ['--headless']), 0o644);

test('uninstall leaves the home as it was before', async () => {
  const w = home('uninstall', []);
  put(w.at('Documents/one.txt')); put(w.at('.bun/install/cache/lodash/index.js')); put(w.at('.config/app/x'));
  fs.rmdirSync(w.at('connectome'));
  const before = tree(w.at());
  for (const name of ['test', 'other']) w.agents.set(name, agent(w.at('connectome', name), name, w.at(), w.systemctl));
  fs.symlinkSync(w.at('nowhere'), w.at('connectome/old')); fs.mkdirSync(w.at('connectome/half'));
  bootstrap(w); put(w.at('.bun/install/cache/@t@/one.pile')); fs.mkdirSync(w.at('.config/systemd/user/default.target.wants'), { recursive: true });
  // Its folder was deleted by hand, with a backup schedule of its memory.
  orphan(w, 'gone'); const { name, service, timer } = backupUnits(w.at('connectome/gone/memory'), 'file:///x', '/usr/bin/git');
  put(w.at('.config/systemd/user', name + '.service'), service); put(w.at('.config/systemd/user', name + '.timer'), timer);
  const no = await all(w, screen({ type: 'yes' }));
  assert.equal(no.error?.code, 'E_ABORTED');
  assert.ok(has(w.agents.get('test')));
  const ui = screen({ type: 'uninstall' }), { outcome, error } = await all(w, ui);
  assert.equal(error, undefined, error?.stack);
  assert.equal(outcome.status, 0, ui.text());
  assert.deepEqual(tree(w.at()), before);
  assert.match(w.calls(), /--user stop connectome-gone\.service/u);
  assert.deepEqual(tree(path.join(w.base, 'tmp')), []);
});

test('uninstall: a file of somebody else keeps its place, and the settings that cannot be read stop it', async () => {
  const w = home('uninstall-foreign');
  bootstrap(w); fs.writeFileSync(w.at('.local/bin/kitchen'), 'a program of mine');
  put(w.at('connectome/shopping.txt')); put(w.at('.config/systemd/user/connectome-mine.service'), '[Service]\nExecStart=/bin/true\n');
  put(w.at('.local/share/connectome-state/unknown/file'));
  put(w.at('.local/share/connectome/lost/kitchen/.state-lock'));
  const { outcome, error } = await all(w, screen({ type: 'uninstall' }));
  assert.equal(error, undefined, error?.stack);
  assert.equal(outcome.status, 0);
  for (const kept of ['.local/bin/kitchen', 'connectome/shopping.txt', '.config/systemd/user/connectome-mine.service', '.local/share/connectome-state/unknown/file']) assert.ok(has(w.at(kept)), kept);
  for (const gone of ['connectome/test', '.local/share/connectome']) assert.equal(has(w.at(gone)), false, gone);

  // A memory that no settings lead to is said to be one, and that it is in no backup.
  const alone = home('uninstall-alone', []), kept = alone.at('.local/share/connectome-state/lost/memory');
  bootstrap(alone); memory(kept);
  const named = screen({ type: 'no' });
  await all(alone, named);
  assert.match(named.text(), /There is no backup of .*connectome-state\/lost\/memory \(1 commit\)/u);
  assert.match(named.text(), /is in this list only if its folder is directly in ~, or ~\/connectome has a link to it/u);

  // Of it, and of one whose deletion was cut off in this, every place goes, its keys too.
  put(alone.at('.config/connectome-secrets/lost.json.binding-gate')); put(alone.at('.config/connectome-secrets/other.json')); put(alone.at('.local/state/connectome/lost/.kitchen-origin'));
  put(alone.at('kitchen-inputs/objects/x')); put(alone.at('.local/share/connectome/.half.deleting/builds/x')); put(alone.at('.local/share/connectome-state/half/.memory.deleting/x'));
  const last = await all(alone, screen({ type: 'uninstall' }));
  assert.equal(last.error, undefined, last.error?.stack);
  assert.deepEqual(tree(alone.at()), ['.config', '.config/connectome-secrets', '.config/connectome-secrets/other.json']);
  assert.ok(last.outcome.core.stays.some(each => each.path.endsWith('other.json')));

  // One with a build-bound unit, which is a link into its build, is found like any other.
  const bound = home('uninstall-bound'), into = bound.at('elsewhere/program/x/builds', 'd'.repeat(64), 'managed-units/connectome-x.service');
  put(into); fs.mkdirSync(bound.at('.config/systemd/user'), { recursive: true }); fs.symlinkSync(into, bound.at('.config/systemd/user/connectome-x.service'));
  assert.match((await all(bound, screen({ type: 'uninstall' }))).error?.detail ?? '', /there is another agent, whose program is in .*elsewhere\/program\/x/u);
  fs.rmSync(bound.at('elsewhere'), { recursive: true }); put(bound.at('.config/systemd/user/connectome-x.service.d/90-connectome-env.conf'));
  assert.equal((await all(bound, screen({ type: 'uninstall' }))).outcome?.status, 0);
  assert.deepEqual(tree(bound.at()), []);

  // Two in one another's folder, and one of them by two names.
  const nested = home('uninstall-nested', ['aa']);
  nested.agents.set('zz', agent(nested.at('connectome/aa/sub/zz'), 'zz', nested.at(), nested.systemctl)); nested.agents.set('alias', nested.agents.get('aa'));
  assert.equal((await all(nested, screen({ type: 'uninstall' }))).outcome?.status, 0);
  assert.deepEqual(tree(nested.at()), []);

  const broken = home('uninstall-broken', ['test', 'other']);
  fs.writeFileSync(broken.agents.get('other'), 'name: [');
  const refused = await all(broken, screen({ type: 'uninstall' }));
  assert.equal(refused.error?.code, 'E_DECL');
  assert.match(refused.error.detail, /agent other cannot be used .*Nothing was deleted/u);
  assert.ok(has(broken.agents.get('test')));
  // One that nothing in ~/connectome leads to is running somewhere.
  const hidden = home('uninstall-hidden'); put(hidden.at('elsewhere/program/x/launch'));
  put(hidden.at('.config/systemd/user/connectome-x.service'), unitText(hidden.at('elsewhere/program/x/launch'), ['--headless']), 0o644);
  assert.match((await all(hidden, screen({ type: 'uninstall' }))).error?.detail ?? '', /there is another agent, whose program is in .*elsewhere\/program\/x/u);
});

test('uninstall: a connectome command that connectome-kitchen did not put there stays', async () => {
  const w = home('uninstall-named', []), theirs = w.at('.local/bin/connectome');
  put(theirs, '#!/bin/sh\n', 0o755);
  bootstrap(w);
  assert.equal((await all(w, screen({ type: 'uninstall' }))).outcome?.status, 0);
  assert.deepEqual(fs.readdirSync(w.at('.local/bin')), ['connectome']);
});

test('uninstall: what the accounts of the computer share', async () => {
  const shared = path.join(SCRATCH, 'opt'), sudo = (status, stdout = '') => { const calls = []; return Object.assign(argv => { calls.push(argv); return { status, stdout }; }, { calls }); };
  put(shared + '/store/x');
  const ready = label => { const w = home(label); bootstrap(w); return w; };
  const one = ready('shared-ok'), ok = sudo(0), ui = screen({ type: 'uninstall' });
  assert.equal((await all(one, ui, { machine: [shared], sudo: ok })).outcome.status, 0);
  assert.deepEqual(ok.calls[0], ['-v']);
  assert.deepEqual(ok.calls[1].slice(4), [one.at(), 'no', shared]);
  const two = ready('shared-other'), said = screen({ type: 'uninstall' });
  assert.equal((await all(two, said, { machine: [shared], sudo: sudo(0, 'ada\n') })).outcome.status, 0);
  assert.match(said.text(), /opt {2}\(the account ada of this computer has an agent or connectome-kitchen, which run on it\)/u);
  const three = ready('shared-refused'), none = screen({ type: 'uninstall' }), { outcome } = await all(three, none, { machine: [shared], sudo: sudo(1) });
  assert.deepEqual([outcome.status, outcome.core.error_code, outcome.core.admin_command], [1, 'E_SUDO', 'sudo rm -rf ' + shared]);
  assert.equal(has(three.at('.local')), false);
  const four = ready('shared-running'), never = sudo(0);
  await all(four, screen({ type: 'uninstall' }), { machine: [shared], sudo: never, processes: () => '  12 98765 /opt/connectome/venv/bin/python okfy\n  13 0 /opt/connectome/bin/bun x\n' });
  assert.deepEqual(never.calls, []);

  // The script itself, as this account, for the part that needs no other account.
  const script = ok.calls[1], done = spawnSync(script[0], [...script.slice(1, 4), '/nonexistent-home', 'no', shared], { encoding: 'utf8' });
  assert.equal(done.status, 0, done.stderr);
  if (done.stdout === '') assert.equal(has(shared), false);
});

test('on a Mac: the login items, the logs and the privacy answers go too', async () => {
  const w = home('mac'), agents = w.at('Library/LaunchAgents'), logs = w.at('Library/Logs'), repo = w.at('connectome/test/memory');
  const { name, text } = backupAgent(w.at(), repo, 'file:///x', '/usr/bin/git', w.at('program'));
  put(path.join(agents, name + '.plist'), text); put(path.join(logs, name + '.log'));
  put(path.join(logs, 'connectome/connectome-test.log')); put(path.join(logs, 'connectome/connectome-test.log.1')); put(path.join(logs, 'connectome/connectome-gone.log'));
  put(path.join(agents, 'com.example.plist')); put(path.join(logs, 'Other.log'));
  bootstrap(w); orphan(w, 'gone'); put(path.join(agents, 'connectome-gone.plist'), '<!-- -->' + MARKER); put(w.at('Library/Caches/bun/@t@/one.pile'));
  let asked = 0;
  const plan = (await go(w, 'test', screen(), { planOnly: true, seams: { ...w.seams, mac: true } })).outcome.core.agents[0];
  assert.ok(plan.deletes.some(each => each.path.endsWith('connectome-test.log.1')));
  const { outcome, error } = await all(w, screen({ type: 'uninstall' }), { mac: true, privacy: () => { asked++; return true; } });
  assert.equal(error, undefined, error?.stack);
  assert.equal(outcome.status, 0);
  assert.deepEqual(tree(w.at()), ['Library', 'Library/Caches', 'Library/LaunchAgents', 'Library/LaunchAgents/com.example.plist', 'Library/Logs', 'Library/Logs/Other.log']);
  assert.equal(asked, 1);
  assert.match(w.calls(), new RegExp('bootout gui/\\d+/' + name, 'u'));
});

test('the command line: a name is needed, and only a terminal can say yes', () => {
  const cli = path.resolve('dist/kitchen-0.1.0.mjs'), ask = (...argv) => { const done = spawnSync(NODE, [cli, ...argv], { encoding: 'utf8', input: '', env: { HOME: os.homedir(), PATH: '/usr/bin:/bin' } }); return { status: done.status, core: JSON.parse(done.stdout).core }; };
  assert.deepEqual([ask('delete').status, ask('delete').core.msg], [2, '--decl is required']);
  assert.equal(ask('uninstall', 'test').core.error_code, 'E_CONTRACT');
  assert.equal(ask('delete', '--decl', '/x/agent.yaml', '--receipt', '/tmp/x').core.error_code, 'E_CONTRACT');
  const w = home('cli');
  // This account's own home is not the fixture's, so the settings are refused before anything else.
  const done = ask('delete', '--decl', w.agents.get('test'));
  assert.deepEqual([done.status, done.core.error_code], [2, 'E_CONTRACT'], JSON.stringify(done.core));
  assert.match(done.core.msg, /needs a terminal/u);
  assert.ok(has(w.agents.get('test')));
});

/** A repository of the person, as `git gc` leaves it: its refs are directories with nothing in them. */
const clone = dir => { memory(dir); fs.rmSync(dir + '/.git/kitchen-origin'); git(['-C', dir, 'gc', '--quiet']); };

test('uninstall: a repository that stays is whole', async () => {
  const w = home('clone'), repo = w.at('connectome/test/project'), spread = home('clone-beside', []), beside = spread.at('bundle-memory');
  bootstrap(w); clone(repo);
  assert.equal((await all(w, screen({ type: 'uninstall' }))).outcome?.status, 0);
  assert.ok(git(['-C', repo, 'rev-parse', 'HEAD']));
  bootstrap(spread); clone(beside);
  spread.agents.set('one', agent(beside, 'one', spread.at(), spread.systemctl, { inputs: spread.at('kitchen-inputs'), paths: { base: spread.at('.local/share/connectome'), root: spread.at('.local/share/connectome/one'),
    secrets_file: spread.at('.config/connectome-secrets/one.json'), data_dir: spread.at('.local/state/connectome/one'), state: spread.at('.local/share/connectome-state/one'), resources: undefined } }));
  assert.equal((await all(spread, screen({ type: 'uninstall' }))).outcome?.status, 0);
  assert.ok(git(['-C', beside, 'rev-parse', 'HEAD']));
  assert.equal(has(spread.at('.local')), false);
});

test('uninstall: what a cut left of an agent without settings, and a unit that the manager does not know', async () => {
  const w = home('lost', []); bootstrap(w);
  put(w.at('.local/share/connectome/lost/kitchen/.state-lock')); put(w.at('.config/connectome-secrets/lost.json')); put(w.at('.kitchen-inputs.deleting/objects/x'));
  const changes = []; changes.push = function (...x) { Array.prototype.push.apply(this, x); if (x.some(each => each.endsWith('connectome/lost'))) throw new Error('cut'); return this.length; };
  assert.match((await run(uninstall, {}, screen({ type: 'uninstall' }), { planOnly: false, changes, seams: w.seams })).error?.message ?? '', /cut/u);
  // Its folder was deleted by hand; the unit is a link into the build that was there, and systemd exits 5 for it.
  fs.writeFileSync(w.systemctl, fs.readFileSync(w.systemctl, 'utf8').replace('case "$*" in ', 'case "$*" in "--user stop connectome-test.service") exit 5 ;; '));
  const unit = w.at('.config/systemd/user/connectome-test.service'); fs.mkdirSync(path.dirname(unit), { recursive: true });
  fs.symlinkSync(w.at('connectome/test/system/program/test/builds', 'd'.repeat(64), 'managed-units/connectome-test.service'), unit);
  const { outcome, error } = await all(w, screen({ type: 'uninstall' }));
  assert.equal(error, undefined, error?.stack);
  assert.equal(outcome.status, 0);
  assert.deepEqual(tree(w.at()), []);
});

test('a copy of an agent is not another agent', async () => {
  for (const [label, place] of [['copy-home', 'test-backup'], ['copy-beside', 'connectome/a-backup']]) {
    const w = home(label), copy = w.at(place); bootstrap(w); fs.cpSync(w.at('connectome/test'), copy, { recursive: true });
    if (place.startsWith('connectome/')) w.agents.set('a-backup', copy + '/agent.yaml');
    const before = tree(copy), mistaken = await run(deleteAgent, copy + '/agent.yaml', {}, screen({ type: 'test' }), { planOnly: false, changes: [], seams: w.seams });
    assert.match(mistaken.error?.detail ?? '', /is not an agent: it is a copy of .*test \(the agent test\)/u);
    const ui = screen({ type: 'test' }), { error } = await go(w, 'test', ui);
    assert.equal(error, undefined, error?.stack);
    assert.equal(has(w.at('connectome/test')), false);
    assert.deepEqual(tree(copy), before);
    assert.match(ui.text(), /a-backup {2}\(it is a copy of|test-backup {2}\(it is a copy of/u);
  }
  const w = home('copy-uninstall'); bootstrap(w); fs.cpSync(w.at('connectome/test'), w.at('test-backup'), { recursive: true });
  const before = tree(w.at('test-backup')), ui = screen({ type: 'uninstall' }), { outcome, error } = await all(w, ui);
  assert.equal(error, undefined, error?.stack);
  assert.match(ui.text(), /test-backup {2}\(it is a copy of /u);
  assert.deepEqual([has(w.at('connectome')), has(w.at('.local'))], [false, false]);
  assert.deepEqual(tree(w.at('test-backup')), before);
  assert.equal(outcome.status, 0);
});

test('uninstall: folders of another computer, and settings of nothing, stay and are named', async () => {
  const w = home('from-elsewhere'); bootstrap(w);
  for (const name of ['old-mac', 'never']) fs.cpSync(w.at('connectome/test'), w.at(name), { recursive: true });
  const change = (name, edit) => { const file = w.at(name, 'agent.yaml'), doc = JSON.parse(fs.readFileSync(file, 'utf8')); edit(doc); fs.writeFileSync(file, JSON.stringify(doc)); };
  change('old-mac', doc => { doc.user = 'somebody-else'; });
  change('never', doc => { for (const key of ['base', 'root', 'secrets_file', 'data_dir', 'state']) doc.paths[key] = doc.paths[key].replace('/connectome/test/', '/connectome/never/'); });
  const before = ['old-mac', 'never'].map(name => tree(w.at(name))), ui = screen({ type: 'uninstall' }), { error } = await all(w, ui);
  assert.equal(error, undefined, error?.stack);
  assert.match(ui.text(), /old-mac {2}\(its agent\.yaml cannot be used here/u); assert.match(ui.text(), /never {2}\(nothing is installed where/u);
  assert.deepEqual(['old-mac', 'never'].map(name => tree(w.at(name))), before);
  assert.equal(has(w.at('connectome')), false);
});

test('the agent that is named is no copy, wherever it is, and its settings are not lost for a mistake in them', async () => {
  const w = home('far', []), file = agent(w.at('work/My_Agent'), 'mac', w.at(), w.systemctl); bootstrap(w); fs.cpSync(w.at('work/My_Agent'), w.at('My_Agent-backup'), { recursive: true });
  const before = tree(w.at('My_Agent-backup')), done = await run(deleteAgent, file, {}, screen({ type: 'mac' }), { planOnly: false, changes: [], seams: w.seams });
  assert.equal(done.error, undefined, done.error?.stack);
  assert.equal(has(w.at('work/My_Agent')), false); assert.deepEqual(tree(w.at('My_Agent-backup')), before);
  const u = home('far-uninstall', []); agent(u.at('work/My_Agent'), 'mac', u.at(), u.systemctl); bootstrap(u); fs.cpSync(u.at('work/My_Agent'), u.at('My_Agent-backup'), { recursive: true });
  assert.equal((await all(u, screen({ type: 'uninstall' }))).outcome?.status, 0);
  assert.equal(has(u.at('work/My_Agent')), false); assert.deepEqual(tree(u.at('My_Agent-backup')), before);
  // Before one folder: nothing tells the two apart but the person.
  const s = home('far-spread', []), one = agent(s.at('settings'), 'one', s.at(), s.systemctl, { inputs: s.at('kitchen-inputs'), paths: { base: s.at('.local/share/connectome'), root: s.at('.local/share/connectome/one'),
    secrets_file: s.at('.config/connectome-secrets/one.json'), data_dir: s.at('.local/state/connectome/one'), state: s.at('.local/share/connectome-state/one'), resources: undefined } });
  fs.cpSync(s.at('settings'), s.at('a-backup'), { recursive: true }); bootstrap(s);
  const text = fs.readFileSync(one, 'utf8'); fs.writeFileSync(one, text.replace('"tools"', '"toolz"')); fs.rmSync(s.at('a-backup'), { recursive: true });
  assert.match((await all(s, screen({ type: 'uninstall' }))).error?.detail ?? '', /whose settings are not found \(one\), and they may be in .*settings: .*Nothing was deleted/su);
  assert.ok(has(s.at('.local/state/connectome/one/sessions.json')));
  fs.writeFileSync(one, text); fs.cpSync(s.at('settings'), s.at('a-backup'), { recursive: true });
  const named = await run(deleteAgent, one, {}, screen({ type: 'one' }), { planOnly: false, changes: [], seams: s.seams });
  assert.equal(named.error, undefined, named.error?.stack);
  assert.deepEqual([has(one), has(s.at('.local/state/connectome/one')), has(s.at('a-backup/agent.yaml'))], [false, false, true]);
});
