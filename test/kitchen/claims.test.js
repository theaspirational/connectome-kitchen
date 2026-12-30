// Slice-2 claims matrix. The fixture driver, when needed for synthetic Cook,
// imports the packaged file. The rest runs the bundle as a process directly.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { KITCHEN_CODES, KitchenError } from '../../dist/kitchen/errors.js';
import { validateResolvedDeclaration } from '../../dist/kitchen/decl.js';
import { parseDeclaration } from '../../dist/kitchen/yaml.js';
import { commit, load, repo, templateRepository, write } from './fetch-world.mjs';
import { assertBundleDropin, git, kitchen, privateScratch, ROOT, sha256, world } from './world.mjs';

const node = process.execPath, driver = path.join(ROOT, 'test/kitchen/driver.mjs');
const keep = w => path.join(w.root, 'kitchen');
const receipts = w => path.join(keep(w), 'receipts');
const rootFile = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const exists = fs.existsSync;
function fixture(t, label) {
  const scratch = privateScratch(label);
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  return world({ scratch, node, account: os.userInfo().username, plain: true });
}

// Record type, ownership, mode, inode and contents (not access time). Do not
// follow links. Ignore only the numbered receipt directory, not kitchen/.
function inventory(root, except = []) {
  if (!exists(root)) return null;
  function visit(file) {
    const info = fs.lstatSync(file);
    const { dev, ino, mode, uid, gid, nlink } = info;
    const common = { dev, ino, mode, uid, gid };
    if (info.isDirectory()) {
      return { ...common, children: Object.fromEntries(fs.readdirSync(file).sort()
        .map(name => [name, path.join(file, name)]).filter(([, child]) => !except.includes(child))
        .map(([name, child]) => [name, visit(child)])) };
    }
    return { ...common, nlink, content: info.isSymbolicLink() ? fs.readlinkSync(file) : sha256(fs.readFileSync(file)) };
  }
  return visit(root);
}

function receipt(result, { op, code, human = true }) {
  const label = JSON.stringify({ op, code });
  assert.match(result.stdout, /^[^\n\r]+\n$/u, label + ': one complete stdout line');
  const r = JSON.parse(result.stdout);
  assert.equal(r.contract, 'connectome.kitchen-cli/v1', label);
  assert.equal(r.op, op, label);
  assert.equal(r.meta.exit, result.status, label);
  assert.equal(r.core.error_code, code, result.stdout + result.stderr);
  assert.equal(result.status, code ? new KitchenError(code, '').status : 0, label);
  if (human && op !== null) assert.match(result.stderr, new RegExp('^connectome ' + op + ': exit ' + result.status + '\\b', 'u'), label);
  else assert.equal(result.stderr, '', label);
  return r.core;
}

function numbered(w) {
  if (!exists(receipts(w))) return {};
  return Object.fromEntries(fs.readdirSync(receipts(w)).sort().map(leaf => {
    const file = path.join(receipts(w), leaf), info = fs.lstatSync(file);
    assert.match(leaf, /^\d{3,}-[a-z]+\.json$/u);
    assert.equal(info.mode & 0o777, 0o600, leaf);
    assert.ok(info.isFile(), leaf);
    assert.equal(info.nlink, 1, leaf);
    assert.equal(info.uid, process.geteuid(), leaf);
    return [leaf, fs.readFileSync(file, 'utf8')];
  }));
}

test('C5i/C5l/C13c/C13d: packaged operation and refusal matrix', t => {
  const w = fixture(t, 'claims'), template = templateRepository(w);
  const good = load(w.decl);
  const output = path.join(w.home, 'agent.yaml');
  const run = (argv, withCookSeam = false) => kitchen(w, node, argv, withCookSeam ? { driver } : {});
  const invoke = (op, decl = w.decl) => [op, '--decl', decl, '--human'];
  function refuse(argv, op, code, human = true) {
    const before = inventory(w.scratch, [receipts(w)]), prior = numbered(w);
    assert.equal(receipt(run(argv), { op, code, human }).changed, false, argv.join(' '));
    assert.deepEqual(inventory(w.scratch, [receipts(w)]), before, argv.join(' '));
    const after = numbered(w);
    for (const [file, bytes] of Object.entries(prior)) assert.equal(after[file], bytes, file);
  }
  function success(argv, op, keepNumber = null, withCookSeam = false, human = true) {
    const prior = numbered(w), result = run(argv, withCookSeam);
    const core = receipt(result, { op, human });
    const added = keepNumber === null ? {} : { [String(keepNumber).padStart(3, '0') + '-' + op + '.json']: result.stdout };
    assert.deepEqual(numbered(w), { ...prior, ...added }, op);
    return core;
  }

  // New validates a real local template, without writing a store or receipts.
  const badRepo = path.join(w.work, 'bad-template');
  repo(badRepo, { 'template.yaml': 'schema: wrong\n' });
  const newArgv = ['new', w.name, '--from', template.directory, '--human', '--out', output];
  refuse(['new', w.name, '--from', badRepo, '--human', '--out', output], 'new', 'E_DECL');
  refuse([...newArgv.slice(0, -1), path.join(w.home, 'missing', 'agent.yaml')], 'new', 'E_DECL');
  const beforeNew = inventory(w.scratch, [output]);
  success(newArgv, 'new');
  assert.deepEqual(inventory(w.scratch, [output]), beforeNew, 'new wrote only the declaration');
  assert.equal(fs.statSync(output).mode & 0o777, 0o600);
  assert.equal(exists(w.root), false);
  assert.equal(exists(w.inputs), false);
  refuse(newArgv, 'new', 'E_DECL_EXISTS');
  // Apply the instance-specific edits, keeping the actual ref emitted by new.
  const starter = parseDeclaration(fs.readFileSync(output, 'utf8'));
  assert.deepEqual(starter.extends, good.extends);
  write(w.decl, { ...good, extends: starter.extends });

  // Corrupt a late source blob while keeping a correct pin and a valid pinned
  // manifest. Test from an absent store and again against a populated store
  // using a new recipe pin so the cache cannot mask the bad source bytes.
  const badTemplate = structuredClone(template.template);
  badTemplate.agent.recipe.sha256 = sha256('bytes the source does not have');
  const manifest = path.join(template.directory, 'template.yaml');
  fs.writeFileSync(manifest, JSON.stringify(badTemplate));
  const badCommit = commit(template.directory);
  const badPin = { ...good.extends, commit: badCommit, sha256: sha256(fs.readFileSync(manifest)) };
  const badInput = path.join(w.home, 'bad-input.yaml'), badPath = path.join(w.home, 'bad-path.yaml');
  write(badInput, { ...good, extends: badPin });
  write(badPath, { ...good, inputs: { dir: good.paths.base } });
  for (const populated of [false, true]) {
    if (populated) assert.equal(success(invoke('fetch'), 'fetch', 1).changed, true);
    refuse(invoke('fetch', badInput), 'fetch', 'E_INPUT_DIGEST');
    refuse(invoke('fetch', badPath), 'fetch', 'E_DECL');
    assert.equal(exists(w.inputs), populated, 'no absent-store publication on refusal');
  }

  // A valid declaration pointing at an invalid recipe must refuse before the
  // build or current pointer changes. Corrupt the same pinned object for all
  // four commands, then restore it for the successful chain.
  const recipe = path.join(w.inputs, 'objects', template.template.agent.recipe.sha256, 'recipe.json');
  const recipeBytes = fs.readFileSync(recipe);
  function overwriteRecipe(bytes) {
    fs.chmodSync(recipe, 0o600);
    fs.writeFileSync(recipe, bytes);
    fs.chmodSync(recipe, 0o400);
  }
  overwriteRecipe('wrong digest');
  for (const [op, code] of [['plan', 'E_INPUT_DIGEST'], ['prepare', 'E_INPUT_DIGEST'], ['verify', 'E_CHECK']])
    refuse(invoke(op), op, code);
  for (const op of ['plan', 'prepare', 'verify', 'start']) refuse(invoke(op, badPath), op, 'E_DECL');
  overwriteRecipe(recipeBytes);

  success(invoke('plan'), 'plan');
  success(invoke('prepare'), 'prepare', 4, true); // 002 fetch digest refusal; 003 verify check refusal.
  success(invoke('verify'), 'verify');
  assertBundleDropin(success(invoke('start'), 'start', 5).local_check.file);
  // Return HEAD from the corrupt-input fixture to the deployed release.
  git(['checkout', '--quiet', '--detach', good.extends.commit], template.directory);
  const beforeUpdate = inventory(w.scratch);
  const updated = success(invoke('update'), 'update');
  assert.equal(updated.changed, false);
  assert.equal(updated.declaration, 'original');
  assert.deepEqual(updated.target_extends, good.extends);
  assert.deepEqual(inventory(w.scratch), beforeUpdate);
  refuse([...invoke('update'), '--to', 'main'], null, 'E_CONTRACT', false);
  refuse([...invoke('update'), '--receipt', w.decl], 'update', 'E_CONTRACT');

  overwriteRecipe('wrong digest');
  refuse(invoke('start'), 'start', 'E_CHECK');
  overwriteRecipe(recipeBytes);

  // Readback/remove use the deployed binding, not arbitrary candidate pins.
  // Their validation failures are in caller data / path, not a stale cache.
  const invalid = path.join(w.home, 'bad-declaration.yaml');
  write(invalid, { ...good, build: { network: 'public' } }); // Template-owned field on an instance.
  for (const op of ['readback', 'remove']) {
    refuse(invoke(op, invalid), op, 'E_DECL');
    refuse(invoke(op, badPath), op, 'E_DECL');
  }
  refuse(['verify', '--local', '--decl', invalid, '--human'], 'verify', 'E_DECL');
  refuse(['verify', '--local', '--decl', badPath, '--human'], 'verify', 'E_DECL');
  const local = path.join(keep(w), 'unit-locator');
  const wrong = path.join(w.home, 'bad-locator');
  fs.writeFileSync(wrong, '{}\n', { mode: 0o400 });
  refuse(['verify', '--local', '--locator', wrong, '--human'], 'verify', 'E_CHECK');
  refuse(['verify', '--local', '--locator', 'relative', '--human'], null, 'E_CONTRACT');
  success(['verify', '--local', '--locator', local, '--human'], 'verify');
  success(['verify', '--local', '--decl', w.decl], 'verify', null, false, false);

  success(invoke('readback'), 'readback');
  success(invoke('remove'), 'remove', 7);
  success(invoke('remove'), 'remove', 8);
  assert.equal(success(['version'], 'version', null, false, false).version, '0.1.0');
  refuse(['version', 'extra'], null, 'E_CONTRACT');
  refuse(['version', '--decl', 'relative'], null, 'E_CONTRACT');

  // C41 and optional --human: all declaration commands refuse a relative
  // declaration, and ordinary calls leave stderr empty without --human.
  for (const op of ['fetch', 'plan', 'prepare', 'verify', 'start', 'readback', 'remove', 'update'])
    refuse([op, '--decl', 'relative.yaml'], null, 'E_CONTRACT', false);
  success(['plan', '--decl', w.decl], 'plan', null, false, false);
});

test('C137a: concurrent prepares wait on one per-agent flock and only one publishes', async t => {
  const w = fixture(t, 'claims-flock');
  fs.mkdirSync(keep(w), { recursive: true, mode: 0o700 });
  const file = path.join(keep(w), '.state-lock');
  // Own the lock with a separate open file description. Each spawned prepare
  // must actually reach a waiting flock on this same inode before we release.
  const fd = fs.openSync(file, 'wx', 0o600);
  const flock = fs.realpathSync('/usr/bin/flock');
  const locked = spawnSync(flock, ['--exclusive', '3'], { stdio: ['ignore', 'ignore', 'ignore', fd] });
  const lock = fs.fstatSync(fd);
  const children = [];
  let held = true;
  try {
    assert.equal(locked.status, 0);
    const before = inventory(w.scratch);
    for (const _ of [0, 1]) {
      const proc = spawn(node, [driver, w.scratch, 'prepare', '--decl', w.decl, '--human'], {
        cwd: w.home, env: { PATH: '/usr/bin:/bin', HOME: w.home }, stdio: ['ignore', 'pipe', 'pipe'],
      });
      const out = { proc, stdout: '', stderr: '' };
      for (const stream of ['stdout', 'stderr']) proc[stream].setEncoding('utf8').on('data', chunk => { out[stream] += chunk; });
      out.done = once(proc, 'close');
      children.push(out);
    }
    function waiting(pid) {
      try {
        const pids = fs.readFileSync('/proc/' + pid + '/task/' + pid + '/children', 'utf8').trim().split(/\s+/u);
        return pids.some(child => {
          if (!child || fs.readlinkSync('/proc/' + child + '/exe') !== flock) return false;
          const waitingOn = fs.statSync('/proc/' + child + '/fd/3');
          return waitingOn.dev === lock.dev && waitingOn.ino === lock.ino;
        });
      } catch { return false; } // A preflight subprocess may have just exited.
    }
    const deadline = Date.now() + 10_000;
    while (!children.every(({ proc }) => waiting(proc.pid))) {
      assert.ok(Date.now() < deadline && children.every(({ proc }) => proc.exitCode === null && proc.signalCode === null),
        'both prepares must wait at the same per-agent flock');
      await delay(20);
    }
    assert.deepEqual(inventory(w.scratch), before, 'nothing was published under the held lock');
    fs.closeSync(fd);
    held = false;
    const outcomes = await Promise.all(children.map(async child => {
      const [status] = await child.done;
      // Each waited, and said why first: one line naming the held kitchen lock, then the usual rendering.
      const notice = 'kitchen: another connectome-kitchen operation on this agent (prepare, start, update, remove, login or readback) holds its '
        + 'kitchen lock; this one waits for it to finish and does nothing until then: ' + file + '\n';
      assert.ok(child.stderr.startsWith(notice), child.stderr.slice(0, 400));
      return receipt({ ...child, status, stderr: child.stderr.slice(notice.length) }, { op: 'prepare' });
    }));
    assert.deepEqual(outcomes.map(core => core.changed).sort(), [false, true]);
    assert.equal(outcomes[0].request_id, outcomes[1].request_id);
    assert.deepEqual(fs.readdirSync(path.join(w.root, 'builds')), [outcomes[0].request_id]);
    assert.deepEqual(Object.keys(numbered(w)), ['001-prepare.json', '002-prepare.json']);
  } finally {
    if (held) fs.closeSync(fd);
    for (const { proc } of children) if (proc.exitCode === null && proc.signalCode === null) proc.kill();
    await Promise.allSettled(children.map(child => child.done));
  }
});

const names = text => [...new Set(text.match(/\bE_[A-Z_0-9]+\b/gu))].sort();
const between = (text, from, to) => {
  assert.ok(text.includes(from), from);
  const tail = text.split(from)[1];
  assert.ok(tail.includes(to), to);
  return tail.split(to)[0];
};

test('C132/C154: standalone example validates; code table and verbatim text track the contract', () => {
  const cli = rootFile('docs/kitchen-cli.md'), plan = rootFile('docs/plans/slice-2.md');
  const example = between(cli, '```yaml\n# Standalone declaration (hand-written)\n', '\n```');
  const parsed = parseDeclaration(example);
  assert.equal(Object.hasOwn(parsed, 'extends'), false);
  assert.equal(validateResolvedDeclaration(parsed).name, 'desk-agent');
  const table = between(cli, '### Exit and error codes\n', '\nThe table lists');
  const section = between(plan, '### 2.18 Codes after slice 2', '\nRenames (O1)');
  assert.deepEqual(names(table), names(section));
  const shipped = [...names(table).filter(code => code !== 'E_PLUGIN'), 'E_ENVIRONMENT_FILE'].sort();
  assert.deepEqual(Object.keys(KITCHEN_CODES).sort(), shipped);
  for (const row of table.matchAll(/^\| ([123]) \| (.*) \|$/gmu))
    for (const code of names(row[2])) assert.equal(new KitchenError(code, '').status, Number(row[1]), code);
  for (const [from, to] of [['- **A plugin is trusted code.**', '\n**The shipped plugin**'],
    ['**Where values exist on disk**', '\n**Provider and linger.**']])
    assert.ok(cli.includes(from + between(plan, from, to).trimEnd().replace(/(?<![\w`/.-])Kitchen(?=['’s ,.:;)\n]|$)/gu, 'connectome-kitchen')), from); // the tool's name since then
});

test('C155: CONTRACT.md names the implemented engine commands and in-process options', () => {
  const doc = rootFile('CONTRACT.md');
  const engine = rootFile('src/engine.ts');
  const requests = between(engine, 'const KEYS:', '\nconst ENVELOPE');
  const commands = [...requests.matchAll(/^  (\w+): new Set\(/gmu)].map(m => m[1]);
  assert.ok(commands.includes('retire'));
  for (const command of commands) assert.ok(doc.includes('| `' + command + '` |'), command);
  const interfaceBody = between(engine, 'export interface EngineOptions {', '\n}');
  const options = [...interfaceBody.matchAll(/^  (\w+)\?:/gmu)].map(m => m[1]);
  assert.ok(options.includes('release_policy'));
  options.push('plan_preparation_only');
  for (const option of options) assert.ok(doc.includes('`' + option + '`'), option);
});

test('C156/C160: contributor map covers tracked directories and scripts; license is MIT', () => {
  const inventory = spawnSync('/usr/bin/git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(inventory.status, 0, inventory.stderr);
  const tracked = inventory.stdout.split('\0');
  const dirs = new Set(tracked.filter(file => file.includes('/')).map(file => file.split('/')[0]));
  const doc = rootFile('docs/engineering-notes.md');
  for (const dir of dirs) assert.ok(doc.includes('`' + dir + '/`'), dir);
  for (const file of tracked.filter(file => file.startsWith('scripts/'))) assert.ok(doc.includes('`' + file + '`'), file);
  assert.match(rootFile('LICENSE'), /^MIT License/u);
  assert.equal(JSON.parse(rootFile('package.json')).license, 'MIT');
});
