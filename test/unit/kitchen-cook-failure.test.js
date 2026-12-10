// A failed cook step is visible, and Kitchen gives itself the heap it requires (kitchen-cut-1).
//
// What a failed step says: the receipt carries the step and how its command ended (`cook_step`, `cook_exit`) and the path
// of a private file; the file holds the end of what the command wrote; no byte of that output is in the receipt, on the
// CLI's streams or in kitchen's own log. And the adapter, a Node of its own, is started with the heap flag, so the
// archive reader's requirement holds in it whatever the parent runs under; a parent below it is told the remedy.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import * as failure from '../../dist/cook-failure.js';
import * as deploy from '../../dist/deploy.js';
import { ownAdapter } from '../../dist/kitchen/ops.js';
import { cook_exit, diagnostic } from '../../dist/errors.js';
import { HEAP_FLAG, HEAP_LIMIT_REQUIRED_MIB } from '../../dist/pylike/tarfile.js';
import { connectorFixtures, expect } from '../kitchen/connector-fixture.mjs';
import { kitchen, privateScratch, putObject, sha256File } from '../kitchen/world.mjs';

const root = privateScratch('cook-failure');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const { launch, fixture } = connectorFixtures(root);
const uid = process.getuid();
const mode = file => fs.lstatSync(file).mode & 0o7777;
const build = label => { const directory = path.join(root, 'unit-' + label); fs.mkdirSync(directory, { mode: 0o700 }); return fs.realpathSync(directory); };
const log = directory => path.join(directory, failure.FAILURE_LOG);

test('the kept output: a private file with the end of what was written, made and never replaced or followed', () => {
  const first = build('kept');
  assert.equal(failure.kept(first, uid), null);
  assert.equal(failure.keep(first, Buffer.from('line one\nline two\n')), true);
  assert.equal(mode(log(first)), 0o600);
  assert.equal(fs.readFileSync(log(first), 'utf8'), 'line one\nline two\n');
  assert.equal(failure.kept(first, uid), log(first));
  // The name exists: nothing is written, the first content stays.
  assert.equal(failure.keep(first, Buffer.from('second')), false);
  assert.equal(fs.readFileSync(log(first), 'utf8'), 'line one\nline two\n');
  // Not this account's, wider than private, or with a second name: not named in a receipt.
  assert.equal(failure.kept(first, uid + 1), null);
  fs.chmodSync(log(first), 0o644);
  assert.equal(failure.kept(first, uid), null);
  fs.chmodSync(log(first), 0o600);
  fs.linkSync(log(first), path.join(first, 'second-name'));
  assert.equal(failure.kept(first, uid), null);

  // Only the end is kept, and bytes that are no text are kept as they came.
  const long = build('long'), bytes = Buffer.alloc(failure.FAILURE_TAIL_BYTES + 4096);
  for (let index = 0; index < bytes.length; index++) bytes[index] = index % 251;
  assert.equal(failure.keep(long, bytes), true);
  assert.deepEqual(fs.readFileSync(log(long)), bytes.subarray(4096));

  // Userinfo of a URL is withheld; the rest of the line stays.
  const url = build('url'), secret = 'fixture-only-userinfo-4417';
  assert.equal(failure.keep(url, Buffer.from('error: GET https://builder:' + secret + '@registry.example.invalid/pkg failed\nnext name@host.example line\n')), true);
  assert.equal(fs.readFileSync(log(url), 'utf8'), 'error: GET https://[withheld]@registry.example.invalid/pkg failed\nnext name@host.example line\n');

  // A link left at the name is not followed: nothing is written through it, and it is not named.
  const linked = build('linked'), outside = path.join(root, 'outside-target');
  fs.symlinkSync(outside, log(linked));
  assert.equal(failure.keep(linked, Buffer.from('through the link')), false);
  assert.equal(fs.existsSync(outside), false);
  assert.equal(failure.kept(linked, uid), null);
  // A dangling name of another kind (a directory) is refused the same way.
  const occupied = build('occupied');
  fs.mkdirSync(log(occupied));
  assert.equal(failure.keep(occupied, Buffer.from('x')), false);
  assert.equal(failure.kept(occupied, uid), null);

  // The build itself must be a directory on a path with no link: an alias of it is refused, and so is a missing one.
  const real = build('real'), alias = path.join(root, 'unit-alias');
  fs.symlinkSync(real, alias);
  assert.equal(failure.keep(alias, Buffer.from('x')), false);
  assert.deepEqual(fs.readdirSync(real), []);
  fs.mkdirSync(path.join(real, 'inner'));
  assert.equal(failure.keep(path.join(alias, 'inner'), Buffer.from('x')), false);
  assert.deepEqual(fs.readdirSync(path.join(real, 'inner')), []);
  assert.equal(failure.keep(path.join(root, 'unit-missing'), Buffer.from('x')), false);
});

test('an adapter that ends without its envelope: the step is the adapter, with how it ended and what it last wrote', () => {
  const marker = 'fixture-only adapter last words 5120';
  const script = path.join(root, 'dying-adapter.sh');
  fs.writeFileSync(script, 'echo "FATAL ERROR: ' + marker + '" >&2\ncase "$1" in signal) kill -9 $$ ;; *) exit 3 ;; esac\n');
  for (const [how, exit] of [['signal', -9], ['status', 3]]) {
    const directory = build('adapter-' + how);
    assert.throws(() => deploy.run(['/bin/sh', script, how], { cwd: directory, adapter: true }), error => {
      assert.deepEqual(error.public(), diagnostic('E_COOK_FAILED', null, 'adapter', cook_exit(exit)));
      assert.equal(error.public().cook_exit.value, BigInt(exit));
      assert.ok(!error.message.includes(marker));
      return true;
    });
    assert.equal(fs.readFileSync(log(directory), 'utf8'), 'FATAL ERROR: ' + marker + '\n');
    assert.equal(mode(log(directory)), 0o600);
  }
  // An adapter that answers with its envelope is believed as before, and the engine keeps nothing itself.
  const answered = build('adapter-answered');
  const envelope = '{"error_code": "E_COOK_FAILED", "msg": "' + diagnostic('E_COOK_FAILED').msg + '", "cook_step": "install", "cook_exit": 7}';
  fs.writeFileSync(path.join(root, 'answering-adapter.sh'), "printf '%s' '" + envelope + "' >&2\nexit 1\n");
  assert.throws(() => deploy.run(['/bin/sh', path.join(root, 'answering-adapter.sh')], { cwd: answered, adapter: true }), error => {
    assert.deepEqual(error.public(), diagnostic('E_COOK_FAILED', null, 'install', cook_exit(7)));
    return true;
  });
  assert.deepEqual(fs.readdirSync(answered), []);
});

// The stand-in Cook of the fixture, made to fail after it was started as an install is: `lines` run in its place.
const failingCook = (w, lines) => {
  const old = w.objects.bun, source = fs.readFileSync(old, 'utf8'), at = "if (verb !== 'install') process.exit(2);\n";
  const changed = source.replace(at, at + lines + '\n');
  assert.notEqual(changed, source);
  const bun = putObject(w.inputs, 'bun', Buffer.from(changed));
  fs.writeFileSync(w.decl, fs.readFileSync(w.decl, 'utf8').replace(sha256File(old), sha256File(bun)));
};
const failedBuild = w => {
  const builds = path.join(w.root, 'builds'), found = fs.readdirSync(builds).map(id => path.join(builds, id)).filter(dir => fs.existsSync(path.join(dir, 'deployment.json')));
  assert.equal(found.length, 1);
  return found[0];
};
const publicBytes = (w, result) => result.stdout + result.stderr
  + fs.readdirSync(path.join(w.root, 'kitchen')).filter(name => name.endsWith('.log')).map(name => fs.readFileSync(path.join(w.root, 'kitchen', name), 'utf8')).join('')
  + (fs.existsSync(path.join(w.root, 'kitchen/receipts')) ? fs.readdirSync(path.join(w.root, 'kitchen/receipts')).map(name => fs.readFileSync(path.join(w.root, 'kitchen/receipts', name), 'utf8')).join('') : '');

test('prepare: a cook that fails says at which step and how it ended, and its last output stays in a private file only', () => {
  const marker = 'fixture-only cook last words 7731';
  const w = fixture('exit');
  failingCook(w, "console.log('stdout of " + marker + "'); console.error('error: " + marker + "'); process.exit(7);");
  const result = launch(w, ['prepare']);
  const core = expect(result, 1, 'E_ENGINE');
  const directory = failedBuild(w);
  assert.equal(core.engine_error_code, 'E_COOK_FAILED');
  assert.equal(core.engine.apply.cook_step, 'install');
  assert.equal(core.engine.apply.cook_exit, 7);
  assert.equal(core.cook_log, log(directory));
  assert.equal(core.msg, 'the engine failed in prepare: cook failed at install (exit status 7); the end of its output is kept in ' + log(directory));
  assert.equal(mode(log(directory)), 0o600);
  assert.equal(fs.readFileSync(log(directory), 'utf8'), 'error: ' + marker + '\n');
  assert.ok(!publicBytes(w, result).includes(marker), 'the output of cook reached a receipt, a stream or the log of kitchen');
  // Again: the incomplete build is discarded whole and made anew, so the file is the one of this run.
  const again = expect(launch(w, ['prepare']), 1, 'E_ENGINE');
  assert.equal(again.cook_log, log(directory));
  assert.equal(fs.readFileSync(log(directory), 'utf8'), 'error: ' + marker + '\n');
});

test('prepare: a cook ended by a signal is reported as that signal', () => {
  const marker = 'fixture-only cook last words 7732';
  const w = fixture('signal');
  failingCook(w, "console.error('error: " + marker + "'); process.kill(process.pid, 'SIGKILL'); await new Promise(() => {});");
  const result = launch(w, ['prepare']);
  const core = expect(result, 1, 'E_ENGINE');
  const directory = failedBuild(w);
  assert.equal(core.engine.apply.cook_step, 'install');
  assert.equal(core.engine.apply.cook_exit, -9);
  assert.equal(core.msg, 'the engine failed in prepare: cook failed at install (ended by signal 9); the end of its output is kept in ' + log(directory));
  assert.equal(fs.readFileSync(log(directory), 'utf8'), 'error: ' + marker + '\n');
  assert.ok(!publicBytes(w, result).includes(marker));
});

test('prepare: a link that cook left at the name of the file is not followed, and the receipt names no file', () => {
  const marker = 'fixture-only cook last words 7733';
  const w = fixture('link'), outside = path.join(w.scratch, 'outside-target');
  failingCook(w, "fs.symlinkSync(" + JSON.stringify(outside) + ", path.join(process.cwd(), 'cook-failure.log')); console.error('error: " + marker + "'); process.exit(7);");
  const result = launch(w, ['prepare']);
  const core = expect(result, 1, 'E_ENGINE');
  assert.equal(core.engine.apply.cook_step, 'install');
  assert.equal(core.engine.apply.cook_exit, 7);
  assert.equal(core.cook_log, undefined);
  assert.equal(core.msg, 'the engine failed in prepare: cook failed at install (exit status 7)');
  assert.equal(fs.existsSync(outside), false);
  assert.equal(fs.lstatSync(log(failedBuild(w))).isSymbolicLink(), true);
  assert.ok(!publicBytes(w, result).includes(marker));
});

test('the adapter is started with the heap the archive reader requires, whatever its parent runs under', () => {
  assert.equal(HEAP_FLAG, '--max-old-space-size=' + HEAP_LIMIT_REQUIRED_MIB);
  const words = ownAdapter();
  assert.deepEqual(words.slice(0, 2), [process.execPath, HEAP_FLAG]);
  assert.equal(words.length, 3);
  // A parent under a small heap starts a child with those first words: the child's limit meets the requirement.
  const child = "import v8 from 'node:v8'; console.log(Math.floor(v8.getHeapStatistics().heap_size_limit / 1048576));";
  const parent = "import v8 from 'node:v8'; import { spawnSync } from 'node:child_process';"
    + "const done = spawnSync(process.argv[1], [process.argv[2], '--input-type=module', '-e', " + JSON.stringify(child) + "], { encoding: 'utf8' });"
    + "console.log(JSON.stringify({ parent: Math.floor(v8.getHeapStatistics().heap_size_limit / 1048576), child: Number(done.stdout) }));";
  const done = spawnSync(process.execPath, ['--max-old-space-size=256', '--input-type=module', '-e', parent, words[0], words[1]], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } });
  assert.equal(done.status, 0, done.stderr);
  const limits = JSON.parse(done.stdout);
  assert.ok(limits.parent < HEAP_LIMIT_REQUIRED_MIB, 'the parent of this check runs under ' + limits.parent + ' MiB');
  assert.ok(limits.child >= HEAP_LIMIT_REQUIRED_MIB, 'the child runs under ' + limits.child + ' MiB');
});

test('prepare under a heap below the requirement names the remedy in place of a bare engine refusal, before anything is built', () => {
  const w = fixture('heap'), node = process.execPath, driver = path.resolve('test/kitchen/driver.mjs');
  const result = kitchen(w, node, ['prepare', '--decl', w.decl], { driver, extraEnv: { NODE_OPTIONS: '--max-old-space-size=512' } });
  const core = expect(result, 1, 'E_ENGINE');
  assert.equal(core.msg, 'the V8 heap limit is below the ' + HEAP_LIMIT_REQUIRED_MIB + ' MiB the tar reader is sized for; start Node with ' + HEAP_FLAG);
  assert.equal(core.engine.plan.error_code, 'E_DEPLOY_FAILED');
  assert.equal(fs.existsSync(path.join(w.root, 'builds')), false);
  // With the heap it requires, the same declaration is prepared.
  expect(launch(w, ['prepare']));
});
