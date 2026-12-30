import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { defaultBun } from '../../dist/kitchen/atomic.js';
import { pack } from '../../dist/kitchen/store.js';
import { checkPrebuiltRecipe, stageHost } from '../../dist/kitchen/prebuilt.js';
import { openTemplateGit } from '../../dist/kitchen/template-git.js';
import { spawn, spawnSync } from 'node:child_process';
import { starterInstance } from '../../dist/kitchen/new.js';
import { privateScratch, world, splitTemplate, kitchen, sha256, git, putObject, BUNDLE_CLI } from '../kitchen/world.mjs';
import { repo } from '../kitchen/fetch-world.mjs';
import { releaseWorld } from '../kitchen/upgrade-world.mjs';
import { offlineReleases } from '../kitchen/offline-release.mjs';
import { treeInventory } from '../../dist/kitchen/state.js';

const scratch = privateScratch('offline-tui');
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

test('prebuilt Host staging checks both digests and entrypoint; media cannot override a Git source', async () => {
  const dir = fs.mkdtempSync(path.join(scratch, 'stage-')), app = path.join(dir, 'app');
  const inputs = { dir: path.join(dir, 'inputs') }, uid = process.geteuid();
  const stage = host => stageHost({ inputs, pins: { host } }, dir, uid, '', Buffer.alloc(0));
  async function archive(name) {
    const file = path.join(dir, name);
    const pin = await pack(app, file);
    putObject(inputs.dir, name, fs.readFileSync(file));
    return pin;
  }
  fs.mkdirSync(path.join(app, 'src'), { recursive: true });
  const missing = await archive('missing.gz');
  fs.writeFileSync(path.join(app, 'src/index.ts'), 'export {};');
  const pin = await archive('ok.gz');
  (await stage(pin)).close();
  for (const bad of [missing, { ...pin, tree_sha256: missing.tree_sha256 }])
    await assert.rejects(stage(bad), { code: 'E_INPUT_DIGEST' });
  const object = putObject(inputs.dir, pin.input, fs.readFileSync(path.join(dir, pin.input)));
  fs.chmodSync(object, 0o600);
  fs.appendFileSync(object, 'changed');
  fs.chmodSync(object, 0o400);
  await assert.rejects(stage(pin), { code: 'E_INPUT_DIGEST' });
  assert.equal(fs.readdirSync(dir).some(name => name.startsWith('.host-')), false);
  for (const [source, id, media] of [['example.org/template', 'c'.repeat(40), object], ['bundle:main', null, object],
    ['bundle:main', 'c'.repeat(40), undefined]])
    await assert.rejects(openTemplateGit('/usr/bin/git', source, id, uid, {}, media), { code: 'E_TEMPLATE' });
});

test('a prebuilt recipe may have mounts of its own where each has an absolute path', () => {
  const check = workspace => checkPrebuiltRecipe({ name: 'x', modules: { workspace } });
  for (const taken of [undefined, false, true, { mounts: [{ name: 'files', path: '/home/x/data/files', mode: 'read-write' }] }])
    assert.doesNotThrow(() => check(taken));
  for (const refused of ['on', {}, { mounts: [{ name: 'files' }] }, { mounts: [{ name: 'files', path: './files' }] }, { mounts: ['/files'] }])
    assert.throws(() => check(refused), { code: 'E_RECIPE' });
});

// Use the packaged command directly: no driver, test seams or systemd. The service + OKFy
// lifecycle test in kitchen-state-init also executes run.sh and changes the runtime at B.
test('offline install --from creates a pinned TUI instance with the packaged CLI', async () => {
  const w = world({ scratch, node: process.execPath, account: os.userInfo().username, plain: true });
  const { template } = splitTemplate(w);
  const app = path.join(scratch, 'app'), source = path.join(scratch, 'repo');
  const bundle = path.join(scratch, 'agent.bundle'), archive = path.join(scratch, 'host.gz');
  fs.mkdirSync(path.join(app, 'src'), { recursive: true });
  fs.writeFileSync(path.join(app, 'src/index.ts'), 'console.log("fixture");');
  const host = { commit: template.pins.host.commit, ...await pack(app, archive) };
  const bun = fs.readFileSync(defaultBun());
  template.pins = { node: template.pins.node, bun: { ...template.pins.bun, sha256: sha256(bun) }, host };
  template.install = { prompts: { home: { label: 'Home', required: true } } };
  delete template.build;
  const manifest = JSON.stringify(template);
  const commit = repo(source, {
    'template.yaml': manifest, 'recipe.json': fs.readFileSync(w.objects['recipe.json']), bun, 'host.gz': fs.readFileSync(archive),
  });
  git(['bundle', 'create', bundle, 'main'], source);
  fs.rmSync(source, { recursive: true });
  const answers = path.join(scratch, 'answers.json'), directory = path.join(w.home, 'fresh-demo');
  fs.writeFileSync(answers, JSON.stringify({ home: w.home }));
  const result = kitchen(w, process.execPath, ['install', '--tui', '--from', 'bundle:main', '--commit', commit,
    '--bundle', bundle, '--dir', directory, '--answers', answers, '--yes'], {
    shell: 'exec /usr/bin/python3 -I "' + path.resolve('test/kitchen/offline.py') + '" "$@"',
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const decl = JSON.parse(fs.readFileSync(path.join(directory, 'agent.yaml')));
  assert.deepEqual(decl.extends, { source: 'bundle:main', commit, sha256: sha256(manifest) });
  assert.equal(decl.home, w.home);
  assert.equal(result.receipt.core.steps.prepare.core.network.isolated, null);
});

// ---------------------------------------------------------------------------------------------------------------------
// The user path of docs/prebuilt-host.md with the packaged CLI itself (no driver or test seam): the release's
// install.launch: stable makes the service instance; no instance is written by hand.

const offlinePy = path.resolve('test/kitchen/offline.py');
const quote = word => "'" + word.replaceAll("'", "'\\''") + "'";
const PROMPTS = { home: { label: 'Home', required: true }, 'tools.systemctl': { label: 'Service manager', required: true },
  'tools.loginctl': { label: 'Linger tool', required: true } };
const answersFor = w => ({ home: w.home, 'tools.systemctl': path.join(w.tools, 'systemctl'), 'tools.loginctl': path.join(w.tools, 'loginctl'),
  'git.name': 'Fixture Agent', 'git.email': 'fixture@example.invalid' });
const offlineCli = (w, argv) => kitchen(w, process.execPath, argv, { shell: 'exec /usr/bin/python3 -I "' + offlinePy + '" "$@"' });
const core = (result, status = 0) => { assert.equal(result.status, status, result.stdout + result.stderr); return result.receipt.core; };

/** The packaged CLI at a real terminal (util-linux script), IP sockets unavailable; answers each cue in order. */
async function atTerminal(w, argv, replies) {
  const receipt = path.join(w.work, 'terminal-receipt.json');
  const command = ['/usr/bin/python3', '-I', offlinePy, process.execPath, BUNDLE_CLI, ...argv].map(quote).join(' ') + ' > ' + quote(receipt);
  const account = os.userInfo().username;
  const child = spawn('/usr/bin/script', ['--quiet', '--flush', '--return', '--command', command, '/dev/null'], {
    cwd: w.home, stdio: ['pipe', 'pipe', 'pipe'],
    env: { HOME: w.home, USER: account, LOGNAME: account, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', TERM: 'xterm', NO_COLOR: '1',
      XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR ?? '' },
  });
  child.stdin.on('error', () => {});
  let output = '', cursor = 0, index = 0;
  const feed = chunk => {
    output += chunk.toString('utf8');
    while (index < replies.length) {
      // A cue is a question's label; the question is asked once its ': ' or '] ' has been written.
      const [cue, answer] = replies[index], at = output.indexOf(cue, cursor);
      const end = at < 0 ? -1 : Math.max(output.indexOf(': ', at + cue.length), output.indexOf('] ', at + cue.length));
      if (end < 0) return;
      index++;
      cursor = end + 2;
      child.stdin.write(answer);
    }
  };
  child.stdout.on('data', feed);
  child.stderr.on('data', feed);
  const timer = setTimeout(() => child.kill('SIGKILL'), 120_000);
  let status;
  try { status = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); }); }
  finally { clearTimeout(timer); }
  assert.equal(index, replies.length, output);
  const text = fs.readFileSync(receipt, 'utf8');
  return { status, output, receipt: JSON.parse(text.trimEnd().split('\n').at(-1)) };
}

test('packaged CLI: a terminal install --from a release bundle starts a stable service; update moves it to B offline', async () => {
  const { w, a } = releaseWorld({ scratch: path.join(scratch, 'stable'), admission: true });
  const { first, second } = await offlineReleases(w, a, { model: 'changed-default-1', stable: true,
    install: { launch: 'stable', prompts: PROMPTS } });
  fs.rmSync(w.decl);
  const dir = path.join(w.home, w.name);
  w.decl = path.join(dir, 'agent.yaml');
  const values = answersFor(w);
  const installed = await atTerminal(w, ['install', '--from', 'bundle:main', '--commit', first.ref.commit, '--bundle', first.file, '--dir', dir], [
    ['Trust this pinned template and continue?', 'y\r'], ['Home', values.home + '\r'],
    ['Service manager', values['tools.systemctl'] + '\r'], ['Linger tool', values['tools.loginctl'] + '\r'],
    ['Git name', values['git.name'] + '\r'], ['Git email', values['git.email'] + '\r'],
  ]);
  assert.equal(installed.status, 0, installed.output);
  assert.match(installed.output, new RegExp(w.name + ' is running', 'u'));
  const steps = installed.receipt.core.steps;
  assert.deepEqual(Object.keys(steps), ['fetch', 'plan', 'prepare', 'verify', 'start']);
  const instance = JSON.parse(fs.readFileSync(w.decl));
  assert.equal(instance.launch, 'stable');
  assert.deepEqual(instance.extends, first.ref);
  assert.equal(instance.home, w.home);
  // One folder: everything of the agent is beside its settings, except the service's entry with the account's others.
  assert.deepEqual(fs.readdirSync(dir).sort(), ['agent.yaml', 'conversation', 'memory', 'secrets', 'system']);
  w.root = instance.paths.root; w.paths = { ...w.paths, ...instance.paths, store: instance.paths.data_dir, ...instance.paths.resources };
  assert.equal(steps.prepare.core.launch.host_admission.ok, true);
  assert.equal(steps.prepare.core.network.provenance.local_action, 'materialization');
  const current = () => fs.readlinkSync(path.join(w.root, 'current'));
  const admitted = () => fs.readFileSync(path.join(w.root, 'admitted'), 'utf8').split('\n')[0];
  const journal = () => fs.readFileSync(path.join(w.tools, 'fake-systemd', w.unit + '.journal'), 'utf8');
  const unitFile = path.join(w.paths.unit_dir, w.unit);
  assert.equal(fs.lstatSync(unitFile).isFile(), true);
  assert.match(fs.readFileSync(unitFile, 'utf8'), /^ExecCondition=.*\/launch check$/mu);
  const A = current();
  assert.equal(admitted(), A);
  assert.match(journal(), /loaded fixture dependency 1/u);

  fs.unlinkSync(first.file);
  fs.writeFileSync(path.join(w.paths.pack, 'notes/user.md'), 'mine', { mode: 0o600 });
  fs.writeFileSync(path.join(w.paths.store, 'live'), 'preserve', { mode: 0o600 });
  const inventory = () => [w.paths.pack, w.paths.store, w.paths.state].map(directory => treeInventory(directory));
  const identity = () => { const info = fs.lstatSync(w.paths.pack); return [info.dev, info.ino]; };
  const state = inventory(), inode = identity(), declared = fs.readFileSync(w.decl);
  const update = ['update', '--decl', w.decl, '--bundle', second.file, '--to', second.ref.commit];
  const preview = core(offlineCli(w, [...update, '--plan-only']));
  assert.deepEqual(preview.target_extends, second.ref);
  assert.equal(current(), A);
  assert.deepEqual(fs.readFileSync(w.decl), declared);
  const result = core(offlineCli(w, update));
  const B = current();
  assert.notEqual(B, A);
  assert.equal(path.basename(B), preview.steps.plan.core.request_id);
  assert.equal(admitted(), B);
  assert.equal(result.steps.start.core.compatibility.basis, 'host_admission');
  assert.match(journal(), /loaded fixture dependency 2/u);
  const after = JSON.parse(fs.readFileSync(w.decl));
  assert.equal(after.launch, 'stable');
  assert.deepEqual(after.extends, second.ref);
  assert.equal(after.agent.model, 'changed-default-1');
  assert.equal(after.agent.binding, instance.agent.binding);
  assert.deepEqual(inventory(), state);
  assert.deepEqual(identity(), inode);
  fs.unlinkSync(second.file);
  assert.equal(core(offlineCli(w, ['verify', '--local', '--decl', w.decl])).ok, true);

  // Its conversation is gone: the service log is not where a person looks, so the commands about the agent say it.
  const store = path.join(w.paths.store, 'sessions/a1b2c3d4'), index = path.join(w.paths.store, 'sessions.json');
  const said = "the agent's conversation is gone: " + store + ' is not there. The agent does not start, and does not begin a new conversation in its place.';
  const conversation = status => core(offlineCli(w, ['readback', '--decl', w.decl]), status).checks.find(check => check.name === 'conversation');
  fs.mkdirSync(store, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(store, 'MANIFEST'), '');
  fs.writeFileSync(index, JSON.stringify({ version: 1, activeSessionId: 'a1b2c3d4', sessions: { a1b2c3d4: { id: 'a1b2c3d4' } } }), { mode: 0o600 });
  assert.equal(conversation(0), undefined);
  fs.rmSync(path.dirname(store), { recursive: true });
  const { ok, detail } = conversation(3);
  assert.equal(ok, false);
  assert.ok(detail.startsWith(said), detail);
  assert.equal(spawnSync(path.join(w.tools, 'systemctl'), ['--user', 'stop', w.unit], { env: { ...process.env, HOME: w.home } }).status, 0);
  // `chat` wants its answers on the terminal too, so they are read there.
  const chat = spawnSync('/usr/bin/script', ['--quiet', '--return', '--command',
    ['/usr/bin/python3', '-I', offlinePy, process.execPath, BUNDLE_CLI, 'chat', '--decl', w.decl].map(quote).join(' '), '/dev/null'], {
    cwd: w.home, input: '', encoding: 'utf8', timeout: 120_000,
    env: { HOME: w.home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', TERM: 'dumb', NO_COLOR: '1', XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR ?? '' },
  });
  assert.equal(chat.status, 1, chat.stdout);
  assert.ok(chat.stdout.replace(/\s+/gu, ' ').includes(said), chat.stdout);
  // The same when a start fails, before its own reason; and when all of the conversation is gone, not only its folder.
  fs.rmSync(index);
  fs.rmSync(w.paths.secrets_file);
  const start = core(offlineCli(w, ['start', '--decl', w.decl]), 2);
  assert.equal(start.error_code, 'E_SECRETS');
  assert.ok(start.msg.startsWith("the agent's conversation is gone: " + index + ' is not there. '), start.msg);
});

test('packaged CLI: the shared-package pause of a bundle install prints a resume that keeps --bundle', async () => {
  const { w, a } = releaseWorld({ scratch: path.join(scratch, 'packages'), admission: true });
  const tree = sha256('fixture shared tree'), archive = Buffer.from('fixture shared package archive');
  const shape = ({ template, repo: dir, recipe }) => {
    fs.writeFileSync(path.join(dir, 'servers.gz'), archive);
    const pkg = { input: 'servers.gz', sha256: sha256(archive), tree_sha256: tree };
    const script = '/opt/connectome/store/sha256/' + tree + '/alpha.js';
    template.externals = { alpha: { command: '/usr/bin/node', script, package: pkg, sha256: sha256('alpha'), commit: 'e'.repeat(40) } };
    recipe.mcpServers = { alpha: { source: { external: true }, command: '/usr/bin/node', args: [script] } };
  };
  const { first } = await offlineReleases(w, a, { stable: true, shape, install: { launch: 'stable', prompts: PROMPTS } });
  fs.rmSync(w.decl);
  const dir = path.join(w.home, w.name), decl = path.join(dir, 'agent.yaml'), answers = path.join(w.work, 'answers.json');
  fs.writeFileSync(answers, JSON.stringify(answersFor(w)));
  const stopped = core(offlineCli(w, ['install', '--from', 'bundle:main', '--commit', first.ref.commit, '--bundle', first.file,
    '--dir', dir, '--answers', answers, '--yes']), 1);
  assert.equal(stopped.error_code, 'E_HOST_PREREQ');
  assert.equal(stopped.failed_step, 'packages');
  assert.match(stopped.admin_command, /kitchen-store install/u);
  assert.equal(stopped.resume, 'connectome install --decl ' + quote(decl) + ' --bundle ' + quote(first.file) + ' --answers ' + quote(answers) + ' --yes');
  assert.equal(JSON.parse(fs.readFileSync(decl)).launch, 'stable');
  // The printed resume, word for word: the media are needed again (the template is reopened from them).
  const resume = ['install', '--decl', decl, '--bundle', first.file, '--answers', answers, '--yes'];
  const again = core(offlineCli(w, resume), 1);
  assert.deepEqual([again.error_code, again.failed_step, again.resume], ['E_HOST_PREREQ', 'packages', stopped.resume]);
  assert.equal(core(offlineCli(w, ['install', '--decl', decl, '--answers', answers, '--yes']), 1).error_code, 'E_TEMPLATE');
  assert.equal(JSON.parse(fs.readFileSync(decl)).launch, 'stable');
  // --tui still chooses the terminal profile over the release default.
  const terminal = path.join(w.home, 'terminal-agent');
  const tui = core(offlineCli(w, ['install', '--tui', '--from', 'bundle:main', '--commit', first.ref.commit, '--bundle', first.file,
    '--dir', terminal, '--answers', answers, '--yes']), 1);
  assert.deepEqual([tui.error_code, tui.failed_step], ['E_HOST_PREREQ', 'packages']);
  assert.match(tui.resume, / --bundle .* --tui$/u);
  assert.equal(JSON.parse(fs.readFileSync(path.join(terminal, 'agent.yaml'))).launch, 'tui');
  // A declaration the operator wrote keeps its own launch: absent stays absent (the build-bound unit).
  const own = path.join(w.home, 'own'), ownDecl = path.join(own, 'agent.yaml');
  const { launch: _launch, ...written } = JSON.parse(fs.readFileSync(decl));
  fs.mkdirSync(own, { mode: 0o700 });
  fs.writeFileSync(ownDecl, JSON.stringify({ ...written, name: 'own-agent', paths: { ...written.paths, root: written.paths.base + '/own-agent' } }));
  const kept = core(offlineCli(w, ['install', '--decl', ownDecl, '--bundle', first.file, '--answers', answers, '--yes']), 1);
  assert.deepEqual([kept.error_code, kept.failed_step], ['E_HOST_PREREQ', 'packages']);
  assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(ownDecl)), 'launch'), false);
});

// A starter declares a new agent. A genuine fresh starter (or the untouched copy an
// interrupted install left) whose answers resolve to a root that is already deployed is refused before install writes
// anything or runs any step against that agent, running or stopped, unattended or at a terminal. An established
// declaration still resumes onto its deployed root.
test('packaged CLI: a fresh starter whose answers name a deployed agent is refused without writes or steps', async () => {
  const { w, a } = releaseWorld({ scratch: path.join(scratch, 'existing'), admission: true });
  const { first } = await offlineReleases(w, a, { model: 'changed-default-1', stable: true, install: { launch: 'stable', prompts: PROMPTS } });
  fs.rmSync(w.decl);
  const values = answersFor(w), answers = path.join(w.work, 'answers.json');
  fs.writeFileSync(answers, JSON.stringify(values));
  // The operator's own declaration, without launch: the supported build-bound deployment.
  const own = path.join(w.home, 'own'), ownDecl = path.join(own, 'agent.yaml');
  const base = w.home + '/.local/share/connectome';
  fs.mkdirSync(own, { mode: 0o700 });
  fs.writeFileSync(ownDecl, JSON.stringify({ schema: 'connectome.kitchen-agent/v1', extends: first.ref, name: w.name, user: os.userInfo().username, home: w.home,
    paths: { base, root: base + '/' + w.name, unit_dir: w.home + '/.config/systemd/user', secrets_file: w.home + '/.config/connectome-secrets/' + w.name + '.json' },
    inputs: { dir: w.home + '/kitchen-inputs' } }));
  core(offlineCli(w, ['install', '--decl', ownDecl, '--bundle', first.file, '--answers', answers, '--yes']));
  const root = JSON.parse(fs.readFileSync(ownDecl)).paths.root;
  const manager = path.join(w.tools, 'fake-systemd'), unitFile = path.join(w.paths.unit_dir, w.unit);
  const read = (file, fallback) => { try { return fs.readFileSync(file, 'utf8'); } catch { return fallback; } };
  const witness = () => ({ decl: sha256(fs.readFileSync(ownDecl)), current: fs.readlinkSync(path.join(root, 'current')),
    unit: sha256(fs.readFileSync(unitFile)), unitMtime: fs.statSync(unitFile).mtimeMs, state: read(path.join(manager, w.unit + '.state'), 'inactive\n'),
    invocation: read(path.join(manager, w.unit + '.invocation'), '0\n'), calls: read(path.join(manager, 'calls.log'), ''),
    secrets: sha256(fs.readFileSync(values.home + '/.config/connectome-secrets/' + w.name + '.json')),
    receipts: fs.readdirSync(path.join(root, 'kitchen', 'receipts')).sort(), admitted: fs.existsSync(path.join(root, 'admitted')) });
  const refused = (outcome, before, dir) => {
    assert.equal(outcome.error_code, 'E_STATE_EXISTS');
    assert.equal(outcome.failed_step, 'answers');
    assert.equal(outcome.changed, false);
    assert.deepEqual(outcome.changes, []);
    assert.equal(outcome.resume, undefined);
    assert.deepEqual(Object.keys(outcome.steps), ['answers']);
    assert.ok(outcome.msg.includes('already has an agent called ' + w.name + ': its service is ' + unitFile), outcome.msg);
    assert.match(outcome.msg, /connectome update --decl \/full\/path\/to\/its\/agent\.yaml/u);
    assert.deepEqual(witness(), before);
    if (dir) assert.equal(fs.existsSync(dir), false, 'no starter, declaration or directory is left');
  };
  const fresh = dir => ['install', '--from', 'bundle:main', '--commit', first.ref.commit, '--bundle', first.file, '--dir', dir];

  // (a) Running agent, unattended CLI: a fresh starter named for it resolves to the same root.
  assert.equal(witness().state.trim(), 'active');
  let before = witness();
  const cliDir = path.join(w.home, 'cli', w.name);
  const cli = offlineCli(w, [...fresh(cliDir), '--answers', answers, '--yes']);
  refused(core(cli, 1), before, path.join(w.home, 'cli'));
  assert.match(cli.stderr, /The installation stopped: an answer does not work/u);
  assert.ok(cli.stderr.includes('already has an agent called ' + w.name), cli.stderr);

  // (c) The same refusal at a terminal, after the interview has named the root.
  const ptyDir = path.join(w.home, 'pty', w.name);
  const pty = await atTerminal(w, fresh(ptyDir), [
    ['Trust this pinned template and continue?', 'y\r'], ['Home', values.home + '\r'],
    ['Service manager', values['tools.systemctl'] + '\r'], ['Linger tool', values['tools.loginctl'] + '\r'],
    ['Git name', values['git.name'] + '\r'], ['Git email', values['git.email'] + '\r'],
  ]);
  assert.equal(pty.status, 1, pty.output);
  refused(pty.receipt.core, before, path.join(w.home, 'pty'));
  assert.ok(pty.output.replace(/\s+/gu, ' ').includes('already has an agent called ' + w.name), pty.output);
  assert.doesNotMatch(pty.output, /Secret |Resume: /u);

  // (b) Stopped agent (current kept): the refusal does not start it.
  assert.equal(spawnSync(path.join(w.tools, 'systemctl'), ['--user', 'stop', w.unit]).status, 0);
  before = witness();
  assert.equal(before.state.trim(), 'inactive');
  refused(core(offlineCli(w, [...fresh(path.join(w.home, 'stopped', w.name)), '--answers', answers, '--yes']), 1), before,
    path.join(w.home, 'stopped'));

  // An untouched starter an interrupted install left behind (resumed with --decl) is the same new agent: refused,
  // and the starter is left as it was.
  const leftDir = path.join(w.home, 'left', w.name), left = path.join(leftDir, 'agent.yaml');
  fs.mkdirSync(leftDir, { recursive: true, mode: 0o700 });
  const starterBytes = JSON.stringify(starterInstance(first.ref, { pack: { kind: 'git' } }, w.name, os.userInfo().username, os.userInfo().homedir, leftDir), null, 2) + '\n';
  fs.writeFileSync(left, starterBytes, { mode: 0o600 });
  refused(core(offlineCli(w, ['install', '--decl', left, '--bundle', first.file, '--answers', answers, '--yes']), 1), before);
  assert.equal(fs.readFileSync(left, 'utf8'), starterBytes);
  assert.deepEqual(fs.readdirSync(leftDir), ['agent.yaml']);

  // (d) The established declaration still resumes onto its own deployed root (here: it starts the stopped agent).
  const resumed = core(offlineCli(w, ['install', '--decl', ownDecl, '--bundle', first.file, '--answers', answers, '--yes']));
  assert.equal(resumed.failed_step, null);
  assert.deepEqual(Object.keys(resumed.steps), ['fetch', 'plan', 'prepare', 'verify', 'start']);
  assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(ownDecl)), 'launch'), false);
  assert.equal(fs.readlinkSync(path.join(root, 'current')), before.current);
  assert.equal(witness().state.trim(), 'active');
});
