import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { credential_shaped } from '../../dist/lock.js';
import { realHost } from '../../dist/io/host.js';
import * as ownedBuild from '../../dist/kitchen/owned-build.js';
import { load, privateLog } from '../../dist/kitchen/ops.js';
import { treeInventory } from '../../dist/kitchen/state.js';
import { bindRecipe, git, kitchen, privateScratch, putObject, sha256, world } from '../kitchen/world.mjs';

const root = privateScratch('secrets');
const { proveOwnedBuildEnvironment, removeOwnedBuildEnvironment } = ownedBuild;
const node = process.execPath, driver = path.resolve('test/kitchen/driver.mjs');
const KEY = 'ANTHROPIC_API_KEY';
const CANARY = 'fixture-only: a kitchen "apron" \\ textile';
const input = (value = CANARY) => JSON.stringify({ [KEY]: value }) + '\n';
const words = [CANARY, JSON.stringify(CANARY).slice(1, -1)];
const launch = (w, args, options = {}) => kitchen(w, node, [...args, '--decl', w.decl], { driver, ...options });
const fromPipe = 'cat | "$@"'; // real pipe, not Node spawnSync's socketpair
const keep = w => path.join(w.root, 'kitchen');
const fake = w => path.join(w.tools, 'fake-systemd');
const capture = w => path.join(w.tools, 'capture.jsonl');
const events = file => fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
const startEnv = w => ({ KITCHEN_TEST_SECRETS_FILE: w.paths.secrets_file, KITCHEN_TEST_CAPTURE: capture(w), [KEY]: CANARY, UNRELATED_PRIVATE: CANARY,
  HOME: '/dev/null', XDG_RUNTIME_DIR: '/dev/null', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/dev/null' });
const withFd = (w, text, fn) => {
  const file = path.join(w.scratch, 'input-to-unlink');
  fs.writeFileSync(file, text, { mode: 0o600 });
  const fd = fs.openSync(file, 'r');
  fs.unlinkSync(file);
  try { return fn({ stdio: ['ignore', 'pipe', 'pipe', 'ignore', 'ignore', fd] }); }
  finally { fs.closeSync(fd); }
};
const expect = (result, status = 0, code = undefined) => {
  assert.equal(result.status, status, (result.stdout || result.stderr).slice(0, 2500));
  assert.equal(result.lines, 1);
  if (code) assert.equal(result.receipt.core.error_code, code);
  return result.receipt.core;
};
const clean = (text, label) => {
  for (const value of words) assert.ok(!Buffer.from(text).includes(value), label);
};
function fixture(label, options = {}) {
  const w = world({ scratch: path.join(root, label), node, account: os.userInfo().username,
    liveDigest: sha256(CANARY), ...options });
  bindRecipe(w, options.plain === true);
  return w;
}
function fixturePlugin(w, source) {
  const bytes = Buffer.from(source);
  putObject(w.inputs, 'capture.mjs', bytes);
  const text = fs.readFileSync(w.decl, 'utf8').replace(/^plugin:.*\n/mu, '');
  fs.writeFileSync(w.decl, text + 'plugin: {input: capture.mjs, sha256: ' + sha256(bytes) + ', capabilities: [check]}\n');
}
function sweep(w, allowed) {
  function visit(dir) {
    for (const leaf of fs.readdirSync(dir)) {
      const file = path.join(dir, leaf), info = fs.lstatSync(file);
      if (info.isDirectory()) visit(file);
      else if (info.isFile() && !allowed.includes(file)) clean(fs.readFileSync(file), path.relative(w.scratch, file));
    }
  }
  visit(w.scratch);
  // Git's loose and packed objects compress data; inspect the decoded bytes as well.
  if (fs.existsSync(w.paths.pack)) {
    const objects = spawnSync('/usr/bin/git', ['-C', w.paths.pack, 'cat-file', '--batch-all-objects', '--batch'],
      { env: { PATH: '/usr/bin:/bin', HOME: w.home, GIT_CONFIG_NOSYSTEM: '1' } });
    assert.equal(objects.status, 0);
    clean(objects.stdout, 'decoded Git objects');
  }
}
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('2i canary and exact-name delivery: real fd 0 pipe, fd 5, then file; all child, request and disk sinks', () => {
  assert.equal(credential_shaped(CANARY), false);
  const w = fixture('canary', { observe: true });
  const requests = path.join(w.tools, 'plugin.jsonl');
  fs.writeFileSync(path.join(w.tools, 'capture-adapter'), '');
  fixturePlugin(w, `
    import fs from 'node:fs';
    export function check(request) {
      const fd = fs.fstatSync(0);
      fs.appendFileSync(${JSON.stringify(requests)}, JSON.stringify({ request, argv: [...process.argv, ...process.execArgv], env: process.env,
        stdin: { dev: fd.dev, ino: fd.ino, pipe: fd.isFIFO() || fd.isSocket() } }) + '\\n');
      return {protocol: request.protocol, hook: request.hook, checks: []};
    }`);
  const env = startEnv(w);
  const outputs = [];
  const invoke = (args, options = {}) => {
    const result = launch(w, [...args, '--human'], { extraEnv: env, ...options });
    outputs.push(result.stdout, result.stderr);
    return result;
  };
  fs.writeFileSync(path.join(w.tools, 'linger'), 'no\n');
  expect(invoke(['plan']));
  const prepared = expect(invoke(['prepare']));
  assert.equal(prepared.secrets_file.values, 'descriptor_required');
  assert.equal(prepared.linger.ran, true);
  assert.equal(prepared.linger.state_after, 'yes');
  assert.equal(fs.readFileSync(w.paths.secrets_file, 'utf8'), '{}\n');
  const before = treeInventory(w.home);
  assert.equal(expect(invoke(['verify'])).secrets_file.values, 'descriptor_required');
  assert.deepEqual(treeInventory(w.home), before);
  expect(invoke(['start']), 2, 'E_SECRETS');
  const envFile = path.join(prepared.build_dir, 'secrets.env');
  const report = path.join(w.scratch, 'operator-receipt');
  function stop() {
    assert.equal(spawnSync(path.join(w.tools, 'systemctl'), ['--user', 'stop', w.unit],
      { env: { HOME: w.home, PATH: '/usr/bin:/bin' }, stdio: 'ignore' }).status, 0);
  }
  const fd0 = expect(invoke(['start', '--secrets-fd', '0', '--receipt', report], { stdin: input(), shell: fromPipe }));
  assert.equal(fd0.secrets_file.values, 'descriptor_required');
  assert.equal(fd0.local_check.loaded, true);
  const envBytes = fs.readFileSync(envFile, 'utf8');
  assert.ok(envBytes.includes(words[1]), 'the opened map reached systemd format');
  assert.equal(fs.statSync(envFile).mode & 0o777, 0o600);
  sweep(w, [envFile]);
  stop();
  const fd5 = withFd(w, input(), options => expect(invoke(['start', '--secrets-fd', '5'], options)));
  assert.equal(fd5.secrets_file.values, 'descriptor_required');
  sweep(w, [envFile]);
  stop();
  fs.writeFileSync(w.paths.secrets_file, input());
  assert.equal(expect(invoke(['verify'])).secrets_file.values, 'file');
  assert.equal(expect(invoke(['start'], { stdin: 'an unrelated inherited marker', shell: fromPipe })).secrets_file.values, 'file');
  assert.equal(expect(invoke(['verify', '--local'])).secrets_file.values, 'file');
  expect(invoke(['readback']));
  for (const output of outputs) clean(output, 'captured stdout/stderr');
  sweep(w, [envFile, w.paths.secrets_file]);
  const journal = fs.readFileSync(path.join(fake(w), w.unit + '.journal'), 'utf8');
  assert.equal(journal.split('stand-in Host: provider environment verified').length - 1, 3);
  assert.equal(journal.split('"local_only":true').length - 1, 3);
  const prestart = events(path.join(fake(w), 'prestart.jsonl'));
  assert.equal(prestart.length, 3);
  for (const row of prestart)
    assert.deepEqual(row, { parent_has_provider_value: true, child_names: ['HOME', 'LC_ALL', 'LOGNAME', 'PATH', 'USER'], status: 0 });
  const requestEvents = events(capture(w));
  const children = requestEvents.filter(row => row.child);
  assert.ok(children.length > 0);
  assert.ok(children.every(row => row.parentStdin === '/dev/null'));
  assert.ok(children.some(row => row.argv.includes('EnvironmentFiles')));
  const startEvents = requestEvents.filter(row => row.original);
  assert.equal(startEvents.length, 3);
  assert.equal(startEvents[0].original.stdin.pipe, true);
  assert.ok(startEvents[1].original.fd5);
  assert.notDeepEqual(startEvents[1].fd5, startEvents[1].original.fd5);
  assert.ok(startEvents.every(row => JSON.stringify(Object.keys(row.env).sort()) ===
    JSON.stringify(['DBUS_SESSION_BUS_ADDRESS', 'HOME', 'LC_ALL', 'LOGNAME', 'PATH', 'USER', 'XDG_RUNTIME_DIR'])));
  assert.ok(startEvents.every(row => row.env.HOME === os.userInfo().homedir && row.env.XDG_RUNTIME_DIR === '/run/user/' + process.geteuid()));
  assert.ok(requestEvents.some(row => row.request?.request.phase === 'activate' && row.request.request.config.required_secrets[0] === KEY));
  const plugin = events(requests);
  assert.ok(plugin.some(row => row.request.phase === 'local'));
  for (const row of plugin) {
    assert.deepEqual(row.env, { PATH: '/usr/bin:/bin', LC_ALL: 'C' });
    assert.equal(row.stdin.pipe, true);
    for (const event of startEvents) for (const fd of [event.original.stdin, event.original.fd5]) {
      if (fd) assert.notDeepEqual([row.stdin.dev, row.stdin.ino], [fd.dev, fd.ino]);
    }
  }
  const adapter = events(path.join(w.tools, 'capture-adapter'));
  const manager = events(path.join(fake(w), 'children.jsonl'));
  const direct = manager.filter(row => row.argv.includes('EnvironmentFiles'));
  const health = events(path.join(w.tools, 'health.jsonl'));
  assert.equal(direct.length, 3);
  assert.equal(health.length, 3);
  assert.ok(adapter.length > 0);
  for (const row of [...adapter, ...manager, ...health]) assert.ok(row.stdin === '/dev/null' || row.stdin === null,
    'unexpected tool fd 0: ' + row.stdin);
  for (const row of [...direct, ...health]) assert.equal(row.stdin, '/dev/null');
  assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(path.join(prepared.build_dir, 'deployment.json'))).config, 'kitchen_secrets'), false);
});

test('2i secret refusals: descriptor/source conflicts, strict JSON/name/value/bounds, PTY and unsafe paths', () => {
  const w = fixture('refusals', { plain: true });
  expect(launch(w, ['prepare']));
  const baseline = () => [treeInventory(path.join(w.root, 'builds')), (fs.existsSync(w.paths.unit_dir) ? treeInventory(w.paths.unit_dir) : null), fs.existsSync(path.join(w.root, 'current')),
    fs.existsSync(path.join(keep(w), 'local-check.json')), fs.readFileSync(path.join(keep(w), 'kitchen.log'), 'utf8')];
  const before = baseline();
  const bad = (args, options, reason) => {
    const result = launch(w, args, options);
    const body = expect(result, 2, 'E_SECRETS');
    assert.equal(body.msg, reason);
    assert.equal(body.changed, false);
    assert.deepEqual(baseline(), before);
    clean(result.stdout, 'refusal');
  };
  bad(['start'], {}, 'names');
  const start = ['start', '--secrets-fd', '0'];
  for (const [payload, reason] of [
    ['{', 'not_json'], ['[]', 'not_json'], ['{"' + KEY + '":"example a","' + KEY + '":"example b"}', 'not_json'],
    [JSON.stringify({ ANOTHER_NAME: CANARY }), 'names'], [input('short'), 'value'], [input(CANARY + '\0'), 'value'],
    [input(CANARY + '\n'), 'value'], [input(CANARY + '\r'), 'value'], [input('a'.repeat(8193)), 'value'],
    [input('a'.repeat(65536)), 'size'], [input('\ud800'.repeat(8)), 'value'], [Buffer.from([255]), 'not_json'],
  ]) bad(start, { stdin: payload, shell: fromPipe }, reason);
  bad(['start', '--secrets-fd', 'not-decimal'], {}, 'descriptor');
  bad(['start', '--secrets-fd', '739'], {}, 'descriptor');
  bad(['start', '--secrets-fd', '5'], {}, 'descriptor');
  bad(['start', '--secrets-fd', '0'], { shell: 'exec "$@" < .' }, 'descriptor');
  bad(start, { shell: `exec /usr/bin/python3 -c 'import os,sys;m,s=os.openpty();os.dup2(s,0);os.set_inheritable(m, True);os.execv(sys.argv[1],sys.argv[1:])' "$@"` }, 'terminal');
  for (const op of ['plan', 'prepare', 'verify', 'readback', 'version'])
    expect(launch(w, [op, '--secrets-fd', '0']), 2, 'E_CONTRACT');
  expect(launch(w, ['start', '--mock']), 2, 'E_CONTRACT');
  fs.writeFileSync(w.paths.secrets_file, input());
  bad(start, { stdin: input(), shell: fromPipe }, 'names');
  fs.chmodSync(w.paths.secrets_file, 0o644);
  bad(['start'], {}, 'mode');
  fs.chmodSync(w.paths.secrets_file, 0o600);
  fs.chmodSync(path.dirname(w.paths.secrets_file), 0o755);
  bad(['start'], {}, 'mode');
  fs.chmodSync(path.dirname(w.paths.secrets_file), 0o700);
  const source = w.paths.secrets_file + '.source';
  fs.renameSync(w.paths.secrets_file, source);
  fs.symlinkSync(source, w.paths.secrets_file);
  bad(['start'], {}, 'mode');
  fs.rmSync(w.paths.secrets_file);
  fs.linkSync(source, w.paths.secrets_file);
  bad(['start'], {}, 'mode');
  fs.unlinkSync(w.paths.secrets_file);
  assert.equal(spawnSync('/usr/bin/mkfifo', [w.paths.secrets_file]).status, 0);
  bad(['start'], {}, 'mode');
  fs.unlinkSync(w.paths.secrets_file);
  fs.copyFileSync(source, w.paths.secrets_file);
  fs.writeFileSync(w.paths.secrets_file, input('a'.repeat(65536)));
  bad(['start'], {}, 'size');
  // Early refusals above did not take even a first kitchen lock on an unprepared root.
  const fresh = fixture('never-locked', { plain: true });
  fs.mkdirSync(path.dirname(fresh.paths.secrets_file), { recursive: true, mode: 0o700 });
  fs.symlinkSync(source, fresh.paths.secrets_file);
  expect(launch(fresh, ['start']), 2, 'E_SECRETS');
  assert.equal(fs.existsSync(keep(fresh)), false);
});

test('2i refuses a FIFO whose writer is inherited through a hard-link alias', () => {
  const python = `
import os, subprocess, sys
os.mkfifo(sys.argv[1], 0o600)
os.link(sys.argv[1], sys.argv[1] + '.alias')
read = os.open(sys.argv[1], os.O_RDONLY | os.O_NONBLOCK)
write = os.open(sys.argv[1] + '.alias', os.O_WRONLY)
os.set_blocking(read, True)
os.write(write, sys.stdin.buffer.read())
result = subprocess.run(sys.argv[2:], stdin=read, pass_fds=(write,),
                        capture_output=True, timeout=5)
sys.stdout.buffer.write(result.stdout)
sys.stderr.buffer.write(result.stderr)
sys.exit(result.returncode)
`;
  const cli = path.resolve('dist/kitchen-0.1.0.mjs');
  const result = spawnSync('/usr/bin/python3', ['-c', python, path.join(root, 'fifo'), node, cli,
    'start', '--secrets-fd', '0', '--decl', path.join(root, 'absent.yaml')],
    { input: input(), encoding: 'utf8' });
  assert.equal(result.status, 2, result.stderr);
  const core = JSON.parse(result.stdout).core;
  assert.equal(core.error_code, 'E_SECRETS');
  assert.equal(core.msg, 'descriptor');
  clean(result.stdout + result.stderr, 'FIFO refusal');
});

test('2i file-mode verify is read-only before first start and requires exact names', () => {
  const w = fixture('verify-before-first-start', { plain: true });
  expect(launch(w, ['prepare']));
  fs.writeFileSync(w.paths.secrets_file, input());
  const before = treeInventory(w.home);
  assert.equal(expect(launch(w, ['verify'])).secrets_file.values, 'file');
  assert.deepEqual(treeInventory(w.home), before);
  fs.writeFileSync(w.paths.secrets_file, JSON.stringify({ OTHER_NAME: CANARY }));
  const other = treeInventory(w.home), failed = launch(w, ['verify']);
  const invalid = expect(failed, 3, 'E_CHECK').secrets_file;
  assert.equal(invalid.values, 'invalid');
  assert.equal(invalid.detail, 'names');
  assert.deepEqual(treeInventory(w.home), other);
  clean(failed.stdout + failed.stderr, 'red verify');
  assert.equal(fs.existsSync(path.join(w.root, 'current')), false);

  const mock = fixture('no-declared-names', { plain: true, liveDigest: null });
  assert.equal(expect(launch(mock, ['prepare'])).secrets_file.values, 'none');
  expect(launch(mock, ['start', '--secrets-fd', '0'], { stdin: '{}', shell: fromPipe }), 2, 'E_SECRETS');
  assert.equal(fs.existsSync(path.join(mock.root, 'current')), false);
});

test('2i reserved secret names and removed agent.mode fail declaration validation', () => {
  const w = fixture('reserved', { plain: true });
  const original = fs.readFileSync(w.decl, 'utf8');
  for (const name of ['PATH', 'NODE_OPTIONS', 'LD_PRELOAD', 'HOME', 'XDG_RUNTIME_DIR', 'INVOCATION_ID', 'DBUS_SESSION_BUS_ADDRESS', 'DATA_DIR', 'WATCHDOG_PID']) {
    fs.writeFileSync(w.decl, original.replace('[' + KEY + ']', '[' + name + ']'));
    assert.match(expect(launch(w, ['plan']), 2, 'E_DECL').msg, /reserved secret name/u);
  }
  fs.writeFileSync(w.decl, original.replace('agent:\n', 'agent:\n  mode: live\n'));
  expect(launch(w, ['plan']), 2, 'E_DECL');
});

test('2i activation binds the opened map once even if the file is replaced', () => {
  for (const mode of ['file', 'socket', 'descriptor']) {
    const w = fixture('opened-' + mode, { plain: true });
    const built = expect(launch(w, ['prepare'])).build_dir;
    if (mode === 'file') fs.writeFileSync(w.paths.secrets_file, input());
    const replacement = w.paths.secrets_file + '.next';
    fs.writeFileSync(replacement, mode === 'file' ? input('a different fixture value') : '{}', { mode: 0o600 });
    const extraEnv = { ...startEnv(w), KITCHEN_TEST_REPLACE_SECRETS: replacement };
    if (mode === 'file') expect(launch(w, ['start'], { extraEnv }));
    else if (mode === 'socket') expect(launch(w, ['start', '--secrets-fd', '0'], { stdin: input(), extraEnv }));
    else withFd(w, input(), fd => expect(launch(w, ['start', '--secrets-fd', '5'], { ...fd, extraEnv })));
    assert.equal(events(capture(w)).at(-1).secretOpens, 1);
    assert.ok(fs.readFileSync(path.join(built, 'secrets.env'), 'utf8').includes(words[1]));
  }
});

test('2i scrubber withholds receipts whole, including human and late receipt failures', () => {
  const w = fixture('scrubber', { plain: true });
  fs.mkdirSync(path.dirname(w.paths.secrets_file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(w.paths.secrets_file, input(), { mode: 0o600 });
  fixturePlugin(w, 'export const check = () => ({ protocol: ' + JSON.stringify('connectome.kitchen-plugin/v1') + ', hook: "check", checks: [{ name: "notice", ok: true, detail: String.fromCodePoint(' +
    [...CANARY].map(c => c.codePointAt(0)).join(',') + ') }] });');
  const receipt = path.join(w.scratch, 'copy');
  const result = launch(w, ['prepare', '--receipt', receipt, '--human']);
  const body = expect(result, 1, 'E_FAILED');
  assert.equal(body.changed, true);
  assert.equal(body.withheld, true);
  assert.deepEqual(Object.keys(body).sort(), ['changed', 'error_code', 'msg', 'withheld']);
  assert.deepEqual(Object.keys(result.receipt).sort(), ['core', 'op']);
  assert.equal(fs.readFileSync(receipt, 'utf8'), result.stdout);
  for (const file of fs.readdirSync(path.join(keep(w), 'receipts')))
    assert.equal(fs.readFileSync(path.join(keep(w), 'receipts', file), 'utf8'), result.stdout);
  clean(result.stdout + result.stderr, 'receipt and human rendering');
  const badCopy = launch(w, ['verify', '--human', '--receipt', path.join(w.home, 'absent', 'copy')]);
  clean(badCopy.stdout + badCopy.stderr, 'late failure rendering');
  assert.equal(expect(badCopy, 1, 'E_FAILED').withheld, true);
});

test('2i old secrets.env: unsafe type, mode or grammar is refused before activation writes; local exact names', () => {
  const w = fixture('old-env', { plain: true });
  const build = expect(launch(w, ['prepare'])).build_dir;
  fs.writeFileSync(w.paths.secrets_file, input());
  expect(launch(w, ['start']));
  const file = path.join(build, 'secrets.env'), original = fs.readFileSync(file);
  fs.writeFileSync(w.paths.secrets_file, input('a planned rotation value'));
  const restore = () => {
    fs.writeFileSync(file + '.restore', original, { mode: 0o600, flag: 'wx' });
    fs.renameSync(file + '.restore', file);
  };
  function snapshot(dir) {
    return fs.readdirSync(dir).sort().map(leaf => {
      const name = path.join(dir, leaf), info = fs.lstatSync(name);
      return [leaf, info.mode, info.ino, info.isSymbolicLink() ? fs.readlinkSync(name) :
        info.isDirectory() ? snapshot(name) : sha256(fs.readFileSync(name))];
    });
  }
  function check() {
    const before = [snapshot(w.paths.unit_dir), snapshot(build), fs.readlinkSync(path.join(w.root, 'current')),
      fs.readFileSync(path.join(keep(w), 'kitchen.log'), 'utf8')];
    assert.equal(expect(launch(w, ['start']), 1, 'E_ENVIRONMENT_FILE').changed, false);
    assert.deepEqual([snapshot(w.paths.unit_dir), snapshot(build), fs.readlinkSync(path.join(w.root, 'current')),
      fs.readFileSync(path.join(keep(w), 'kitchen.log'), 'utf8')], before);
    restore();
  }
  fs.unlinkSync(file); check();  // A deployed build must have an environment to restore.
  fs.chmodSync(file, 0o644); check();
  fs.writeFileSync(file, 'not a systemd assignment\n'); check();
  fs.writeFileSync(file, 'EXAMPLE_FILE="another fixture value"\nEXAMPLE_DIRECT="xyz"\n');
  assert.equal(expect(launch(w, ['verify', '--local']), 3, 'E_CHECK').checks.find(row => row.name === 'secrets.env').ok, false);
  check();
  const target = path.join(w.home, 'foreign-values');
  fs.renameSync(file, target); fs.symlinkSync(target, file); check();
  assert.ok(fs.readFileSync(target).equals(original));
  fs.unlinkSync(file); fs.linkSync(target, file); check();
  assert.ok(fs.readFileSync(target).equals(original));
  // Operator recovery: stop, put back the valid environment, verify locally, then start normally.
  assert.equal(spawnSync(path.join(w.tools, 'systemctl'), ['--user', 'stop', w.unit],
    { env: { HOME: w.home, PATH: '/usr/bin:/bin' }, stdio: 'ignore' }).status, 0);
  fs.unlinkSync(file); restore();
  fs.writeFileSync(w.paths.secrets_file, input());
  expect(launch(w, ['verify', '--local']));
  expect(launch(w, ['start']));
});

test('2i same-build rotation failure restores the opened old environment without leaking either value', () => {
  const w = fixture('rotation', { plain: true });
  const built = expect(launch(w, ['prepare']));
  fs.writeFileSync(w.paths.secrets_file, input());
  expect(launch(w, ['start']));
  const file = path.join(built.build_dir, 'secrets.env');
  const old = fs.readFileSync(file);
  const replacement = 'fixture-only: deliberately rejected rotation';
  fs.writeFileSync(w.paths.secrets_file, input(replacement));
  const refusal = launch(w, ['start', '--human']);
  expect(refusal, 1, 'E_ENGINE');
  assert.equal(fs.readlinkSync(path.join(w.root, 'current')), built.build_dir);
  assert.ok(old.equals(fs.readFileSync(file)), 'rollback reused the old opened bytes');
  const journal = fs.readFileSync(path.join(fake(w), w.unit + '.journal'), 'utf8');
  assert.equal(journal.split('stand-in Host: provider environment verified').length - 1, 2);
  clean(refusal.stdout + refusal.stderr + journal, 'rotation diagnostics');
  assert.ok(!(refusal.stdout + refusal.stderr + journal).includes(replacement));
});

for (const mode of ['file', 'descriptor']) {
  test('2i confirmed first-start rollback deletes the rejected environment and allows same-build retry (' + mode + ')', () => {
    const good = 'fixture-only: the expected provider value';
    const w = fixture('first-rollback-' + mode, { plain: true, liveDigest: sha256(good) });
    const built = expect(launch(w, ['prepare']));
    const file = path.join(built.build_dir, 'secrets.env'), current = path.join(w.root, 'current');
    const startWith = value => {
      if (mode === 'descriptor')
        return launch(w, ['start', '--human', '--secrets-fd', '0'], { stdin: input(value), shell: fromPipe });
      fs.writeFileSync(w.paths.secrets_file, input(value));
      return launch(w, ['start', '--human']);
    };
    const failed = startWith(CANARY);
    const core = expect(failed, 1, 'E_ENGINE');
    clean(failed.stdout + failed.stderr, 'failed first start diagnostics');
    assert.equal(core.first_start, true);
    assert.equal(core.rollback.confirmed, true);
    assert.equal(fs.lstatSync(current, { throwIfNoEntry: false }), undefined);
    sweep(w, mode === 'file' ? [w.paths.secrets_file] : []);
    assert.equal(fs.lstatSync(file, { throwIfNoEntry: false }), undefined);
    assert.equal(core.rollback.secrets_env, 'removed');
    assert.deepEqual(fs.readFileSync(w.paths.secrets_file, 'utf8'), mode === 'file' ? input() : '{}\n');

    const retried = expect(startWith(good));
    assert.equal(retried.request_id, built.request_id);
    assert.equal(fs.readlinkSync(current), built.build_dir);
    assert.equal(fs.readFileSync(file, 'utf8'), KEY + '="' + good + '"\n');
  });
}

test('2i unconfirmed first-start rollback retains and reports the candidate environment', () => {
  const w = fixture('unconfirmed-first-rollback', { plain: true, liveDigest: sha256('a different fixture value') });
  const built = expect(launch(w, ['prepare']));
  const ctl = path.join(w.tools, 'systemctl'), stock = fs.readFileSync(ctl, 'utf8');
  assert.ok(stock.includes('\n  stop)\n'));
  fs.writeFileSync(ctl, stock.replace('\n  stop)\n', '\n  stop) exit 1 ;;\n  hold-test-unreachable)\n'));
  const file = path.join(built.build_dir, 'secrets.env'), current = path.join(w.root, 'current');
  const failed = launch(w, ['start', '--human', '--secrets-fd', '0'], { stdin: input(), shell: fromPipe });
  const core = expect(failed, 1, 'E_ENGINE');
  assert.equal(core.rollback.confirmed, false);
  assert.equal(fs.lstatSync(current, { throwIfNoEntry: false }), undefined, 'the engine removed current before stop failed');
  assert.ok(fs.readFileSync(file, 'utf8').includes(words[1]));
  assert.equal(core.rollback.secrets_env, 'kept_unconfirmed');
  clean(failed.stdout + failed.stderr, 'unconfirmed rollback diagnostics');
});

test('2i owned-build proof requires manifest, directory, prepared marker and binding; no following the leaf', () => {
  const w = fixture('ownership', { plain: true });
  const built = expect(launch(w, ['prepare']));
  withFd(w, input(), fd => expect(launch(w, ['start', '--secrets-fd', '5'], fd)));
  const uid = process.geteuid(), proof = id => proveOwnedBuildEnvironment(w.root, id, uid, realHost);
  const file = path.join(built.build_dir, 'secrets.env');
  assert.equal(proof(built.request_id).status, 'owned');
  const builds = path.dirname(built.build_dir), foreign = '1'.repeat(64), linked = '2'.repeat(64);
  fs.mkdirSync(path.join(builds, foreign), { mode: 0o700 });
  fs.writeFileSync(path.join(builds, foreign, '.prepared'), foreign, { mode: 0o600 });
  fs.writeFileSync(path.join(builds, foreign, 'secrets.env'), 'foreign', { mode: 0o600 });
  fs.symlinkSync(built.build_dir, path.join(builds, linked));
  assert.equal(proof(foreign).status, 'not_owned');
  assert.equal(proof(linked).status, 'not_owned');
  assert.equal(removeOwnedBuildEnvironment(w.root, foreign, uid, realHost), 'not_owned');
  assert.equal(fs.readFileSync(path.join(builds, foreign, 'secrets.env'), 'utf8'), 'foreign');
  for (const record of [path.join(built.build_dir, '.prepared'), path.join(keep(w), 'releases', built.request_id, 'binding.json')]) {
    fs.renameSync(record, record + '.held');
    assert.equal(proof(built.request_id).status, 'not_owned');
    fs.renameSync(record + '.held', record);
  }
  fs.renameSync(file, file + '.held'); fs.symlinkSync(file + '.held', file);
  assert.equal(proof(built.request_id).status, 'unsafe_environment');
  assert.equal(removeOwnedBuildEnvironment(w.root, built.request_id, uid, realHost), 'unsafe_environment');
  assert.equal(fs.readlinkSync(file), file + '.held');
  assert.ok(fs.readFileSync(file + '.held', 'utf8').includes(words[1]));
});

test('2i rollback cleanup stays anchored if the build path moves and refuses a changed leaf inode', t => {
  for (const swap of ['directory', 'leaf']) {
    const w = fixture('swap-' + swap, { plain: true });
    const built = expect(launch(w, ['prepare']));
    const dir = built.build_dir, file = path.join(dir, 'secrets.env');
    fs.writeFileSync(file, 'original', { mode: 0o600 });
    const stat = fs.lstatSync, moved = swap === 'directory' ? path.join(dir + '.held', 'secrets.env') : file + '.held';
    let swapped = false;
    const seam = t.mock.method(fs, 'lstatSync', (name, ...args) => {
      // Substitute just after the opened leaf has been proven, at the final recheck.
      if (!swapped && /^\/proc\/self\/fd\/\d+\/secrets\.env$/u.test(name)) {
        swapped = true;
        if (swap === 'directory') {
          fs.renameSync(dir, dir + '.held');
          fs.mkdirSync(dir, { mode: 0o700 });
        } else fs.renameSync(file, moved);
        fs.writeFileSync(file, 'replacement', { mode: 0o600 });
      }
      return stat(name, ...args);
    });
    try {
      assert.equal(removeOwnedBuildEnvironment(w.root, built.request_id, process.geteuid(), realHost),
        swap === 'directory' ? 'removed' : 'unsafe_environment');
    } finally { seam.mock.restore(); }
    assert.equal(swapped, true);
    assert.equal(fs.readFileSync(file, 'utf8'), 'replacement');
    if (swap === 'directory') assert.equal(fs.existsSync(moved), false);
    else assert.equal(fs.readFileSync(moved, 'utf8'), 'original');
  }
});

test('2i project npm defaults are offline and do not spawn the update notifier', () => {
  const rc = fs.readFileSync('.npmrc', 'utf8');
  assert.equal(rc, 'offline=true\nupdate-notifier=false\n');
});


test('2i log sink drops raw or JSON-escaped registered values; clean lines remain', () => {
  const w = fixture('log', { plain: true });
  expect(launch(w, ['prepare']));
  const ctx = load(w.decl);
  ctx.scrubber.register(CANARY);
  const file = path.join(keep(w), 'kitchen.log');
  const before = fs.readFileSync(file);
  const log = privateLog(ctx);
  log({ diagnostic: CANARY });
  log({ diagnostic: CANARY + ' in an exception' });
  assert.ok(fs.readFileSync(file).equals(before), 'no unsafe record was appended');
  log({ diagnostic: 'fixed diagnostic' });
  assert.match(fs.readFileSync(file, 'utf8'), /fixed diagnostic/u);
});
