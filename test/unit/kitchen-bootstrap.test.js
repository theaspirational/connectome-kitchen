import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, sha256File } from '../kitchen/world.mjs';

fs.mkdirSync(path.join(ROOT, '.cache'), { recursive: true });
const scratch = fs.mkdtempSync(path.join(ROOT, '.cache', 'bootstrap-test-'));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

// The bootstrap runs Kitchen on the machine's own Bun: KITCHEN_BUN, or the first `bun` on PATH, /usr/local/bin, /usr/bin.
// A real Bun runs the stand-ins' launches: this one when the suite runs on Bun, else the machine's.
const realBun = process.versions.bun ? process.execPath
  : [...(process.env.PATH ?? '').split(':'), '/usr/local/bin', '/usr/bin'].map(dir => path.join(dir, 'bun')).find(file => {
    try { fs.accessSync(file, fs.constants.X_OK); return true; } catch { return false; } });
// What a person's shell may hold and Bun or Node would act on before Kitchen can look (see kitchen-bootstrap.sh).
const UNSET = 'unset NODE_EXTRA_CA_CERTS NODE_OPTIONS NODE_USE_ENV_PROXY NODE_USE_SYSTEM_CA BUN_OPTIONS\n';
const FLAGS = '--no-install --no-env-file --config=/dev/null';
function fakeBun(dir, version, { node = false } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const bun = path.join(dir, 'bun');
  // A stand-in that reports `version` to the bootstrap's probe (or fails it as a Node would) and runs Bun otherwise.
  fs.writeFileSync(bun, '#!/bin/sh\nif [ "$#" = 5 ] && [ "$4" = -e ]; then ' + (node ? 'exit 1' : 'echo ' + version + '; exit 0') +
    '; fi\nexec ' + realBun + ' "$@"\n', { mode: 0o755 });
  return bun;
}

function fixture(label) {
  const root = path.join(scratch, label), home = path.join(root, 'home'), base = path.join(home, 'installation');
  const release = path.join(root, 'release'), bin = path.join(root, 'system', 'bin');
  for (const dir of [home, release]) fs.mkdirSync(dir, { recursive: true });
  const bun = fakeBun(bin, '1.4.4');
  const bundle = path.join(release, 'kitchen-0.1.0.mjs');
  fs.copyFileSync(path.join(ROOT, 'dist/kitchen-0.1.0.mjs'), bundle);
  const script = path.join(release, 'kitchen-bootstrap.sh'), bundleSha = sha256File(bundle);
  const text = fs.readFileSync(path.join(ROOT, 'kitchen-bootstrap.sh'), 'utf8');
  fs.writeFileSync(script, text.replace('bundle_sha=UNSET', 'bundle_sha=' + bundleSha));
  const env = { HOME: home, PATH: 'relative/bin:' + bin + ':/usr/bin:/bin' };
  const invoke = (cmd = [script, base], extra = {}) => spawnSync('/bin/sh', cmd, { env: { ...env, ...extra }, encoding: 'utf8' });
  const store = path.join(base, '.kitchen');
  return { env, base, root, script, invoke, bun, bundle, store, bin,
    bundleTarget: path.join(store, 'kitchen', bundleSha),
    launcher: path.join(home, '.local/bin/kitchen'), record: path.join(store, 'launcher.json') };
}

const refused = (result, msg) => {
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, msg);
};

test('offline bootstrap refuses root before looking for release files or writing anything', () => {
  const w = fixture('root');
  // The gate account cannot create a UID namespace. Exercise the real script with a UID lookup double.
  if (process.geteuid() === 0) refused(w.invoke(), /root/u);
  else refused(w.invoke(['-c', 'id() { echo 0; }; . "$0"', w.script, w.base]), /root/u);
  assert.equal(fs.existsSync(w.base), false);
});

test('offline bootstrap refuses an unsealed copy and a release digest mismatch', () => {
  const w = fixture('unsealed');
  refused(w.invoke([path.join(ROOT, 'kitchen-bootstrap.sh'), w.base]), /not been sealed/u);
  assert.equal(fs.existsSync(w.base), false);
  const v = fixture('wrong-bundle');
  fs.appendFileSync(v.bundle, '# different bytes\n');
  refused(v.invoke(), /release digest mismatch/u);
  for (const target of [v.launcher, v.record, v.bundleTarget]) assert.ok(!fs.existsSync(target));
});

test('offline bootstrap refuses a missing, old or non-Bun system Bun before writing anything, naming the remedy', () => {
  const remedy = /Bun 1\.4\.4 or newer is required to run connectome-kitchen; install it from https:\/\/bun\.com\/docs\/installation/u;
  const none = fixture('no-bun');
  fs.rmSync(none.bun);
  // /usr/local/bin and /usr/bin are searched after PATH: only where neither has a bun is none found.
  const systemBun = ['/usr/local/bin/bun', '/usr/bin/bun'].some(file => fs.existsSync(file));
  if (!systemBun) {
    refused(none.invoke(), /no bun on PATH, at \/usr\/local\/bin\/bun or at \/usr\/bin\/bun/u);
    refused(none.invoke(undefined, {}), remedy);
    assert.equal(fs.existsSync(none.base), false);
  }
  for (const [label, version, node] of [['old-minor', '1.4.3'], ['old-major', '0.9.9'], ['node-bun', '1.4.4', true]]) {
    const w = fixture(label);
    fakeBun(w.bin, version, { node });
    const result = w.invoke();
    refused(result, remedy);
    assert.match(result.stderr, node ? /is not Bun/u : new RegExp('is Bun ' + version.replaceAll('.', '\\.')));
    assert.equal(fs.existsSync(w.base), false);
  }
  const relative = fixture('relative-bun');
  refused(relative.invoke(undefined, { KITCHEN_BUN: 'bin/bun' }), /KITCHEN_BUN must be an absolute path/u);
  assert.equal(fs.existsSync(relative.base), false);
  // No Node is looked for: a node beside an old Bun changes nothing.
  const withNode = fixture('node-only');
  fakeBun(withNode.bin, '1.0.0');
  fs.writeFileSync(path.join(withNode.bin, 'node'), '#!/bin/sh\necho 24.14.0\n', { mode: 0o755 });
  refused(withNode.invoke(), /is Bun 1\.0\.0/u);
});

const ubuntu = /^ID=(ubuntu|debian)$/mu.test(fs.readFileSync('/etc/os-release', 'utf8')) && process.arch === 'x64';
const avx2 = /^flags\s*:.*\bavx2\b/mu.test(fs.readFileSync('/proc/cpuinfo', 'utf8'));
const asset = avx2 ? 'bun-linux-x64' : 'bun-linux-x64-baseline';

test('without a terminal, a missing or old Bun is refused with the install-bun.sh commands beside the bootstrap', () => {
  const w = fixture('bun-commands');
  fs.copyFileSync(path.join(ROOT, 'scripts/install-bun.sh'), path.join(path.dirname(w.script), 'install-bun.sh'));
  fakeBun(w.bin, '1.3.9');
  const result = w.invoke();
  refused(result, /is Bun 1\.3\.9\. Bun 1\.4\.4 or newer is required to run connectome-kitchen/u);
  if (ubuntu) {
    assert.match(result.stderr, new RegExp('install-bun: To install Bun 1\\.4\\.4 \\(the official ' + asset + '\\.zip from github\\.com/oven-sh/bun, checked against its SHASUMS256\\.txt\\) as /usr/local/bin/bun, run', 'u'));
    for (const line of ['curl -fsSLO https://github.com/oven-sh/bun/releases/download/bun-v1.4.4/' + asset + '.zip',
      'curl -fsSLO https://github.com/oven-sh/bun/releases/download/bun-v1.4.4/SHASUMS256.txt',
      "grep '  " + asset + ".zip$' SHASUMS256.txt | sha256sum -c -", 'unzip -q ' + asset + '.zip',
      'sudo install -D -o root -g root -m 0755 ' + asset + '/bun /usr/local/bin/bun'])
      assert.ok(result.stderr.includes('  ' + line), line + '\n' + result.stderr);
  }
  assert.equal(fs.existsSync(w.base), false);
  // install-bun.sh itself: a version argument only, and no terminal means the commands, not an install.
  const script = path.join(ROOT, 'scripts/install-bun.sh');
  const run = args => spawnSync('/bin/sh', [script, ...args], { encoding: 'utf8', input: '' });
  for (const args of [[], ['1'], ['1.4.4;id'], ['--print'], ['1.4.4', 'x']]) assert.equal(run(args).status, 2, args.join(' '));
  if (ubuntu) {
    const piped = run(['1.4.4']);
    assert.equal(piped.status, 1);
    assert.match(piped.stderr, /no terminal to confirm at|needs curl or wget|needs unzip or python3/u);
    assert.doesNotMatch(piped.stderr, /checksum OK|installed Bun/u);
  }
});

test('at a terminal, the bootstrap offers install-bun.sh for a missing Bun, shows its commands and installs nothing on a no', { skip: !ubuntu && 'Ubuntu or Debian x86-64 only' }, () => {
  const w = fixture('bun-offer');
  fs.copyFileSync(path.join(ROOT, 'scripts/install-bun.sh'), path.join(path.dirname(w.script), 'install-bun.sh'));
  fakeBun(w.bin, '1.2.0');
  // script(1) gives the bootstrap a terminal; the answer is "n".
  const result = spawnSync('/usr/bin/script', ['-q', '-e', '-c', '/bin/sh ' + w.script + ' ' + w.base, '/dev/null'],
    { env: w.env, encoding: 'utf8', input: 'n\n' });
  const out = result.stdout + result.stderr;
  assert.equal(result.status, 1, out);
  assert.match(out, /is Bun 1\.2\.0\. Bun 1\.4\.4 or newer is required/u);
  if (/needs curl or wget|needs unzip or python3/u.test(out)) return;
  assert.match(out, /install-bun: It will run:/u);
  assert.ok(out.includes('https://github.com/oven-sh/bun/releases/download/bun-v1.4.4/' + asset + '.zip'), out);
  assert.match(out, /sha256sum -c -\)   # refused on a mismatch/u);
  assert.match(out, /Install Bun 1\.4\.4 with these commands\? \[y\/N\]/u);
  assert.match(out, /Not installed\./u);
  assert.match(out, /Bun was not installed\. Bun 1\.4\.4 or newer is required/u);
  assert.doesNotMatch(out, /checksum OK|installed Bun/u);
  assert.equal(fs.existsSync(w.base), false);
});

test('offline bootstrap takes a newer system Bun, and KITCHEN_BUN over PATH', () => {
  const w = fixture('newer-bun');
  const newer = fakeBun(path.join(w.root, 'newer'), '1.5.0');
  const result = w.invoke(undefined, { KITCHEN_BUN: newer });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'bun: ' + newer + ' (Bun 1.5.0)\n');
  assert.match(fs.readFileSync(w.launcher, 'utf8'), new RegExp('^#!/bin/sh\n' + UNSET + 'exec ' + newer + ' ' + FLAGS + ' '));
});

test('the Git form: KITCHEN_NODE writes a launcher that runs Kitchen on that Node (24.14.0 or newer) with the archive reader\'s heap', () => {
  const fakeNode = (dir, version, { bun = false } = {}) => {
    fs.mkdirSync(dir, { recursive: true });
    const node = path.join(dir, 'node');
    fs.writeFileSync(node, '#!/bin/sh\nif [ "$1" = -e ] && [ "$#" = 2 ]; then ' + (bun ? 'exit 1' : 'echo ' + version + '; exit 0') + '; fi\nexit 9\n', { mode: 0o755 });
    return node;
  };
  const w = fixture('git-form-node');
  const node = fakeNode(path.join(w.root, 'node24'), '24.14.0');
  const result = w.invoke(undefined, { KITCHEN_NODE: node });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'node: ' + node + ' (Node 24.14.0, for the Git form)\n');
  assert.equal(fs.readFileSync(w.launcher, 'utf8'), '#!/bin/sh\n' + UNSET + 'exec ' + node + ' --max-old-space-size=2048 ' + path.join(w.bundleTarget, 'kitchen.mjs') + ' "$@"\n');
  for (const [label, version, bun, words] of [['old', '22.23.5', false, /is Node 22\.23\.5\. Node 24\.14\.0 or newer is required to run connectome-kitchen for the Git form/u],
    ['not-node', '24.14.0', true, /is not Node\.js/u]]) {
    const v = fixture('git-form-' + label);
    refused(v.invoke(undefined, { KITCHEN_NODE: fakeNode(path.join(v.root, 'n'), version, { bun }) }), words);
    assert.equal(fs.existsSync(v.base), false);
  }
  const both = fixture('git-form-both');
  refused(both.invoke(undefined, { KITCHEN_NODE: node, KITCHEN_BUN: both.bun }), /set KITCHEN_BUN or KITCHEN_NODE, not both/u);
  refused(fixture('git-form-relative').invoke(undefined, { KITCHEN_NODE: 'bin/node' }), /KITCHEN_NODE must be an absolute path/u);
});

test('offline bootstrap: the same command is there as connectome, also for an installation of before, and never over another program', () => {
  const w = fixture('named'), named = path.join(path.dirname(w.launcher), 'connectome');
  assert.equal(w.invoke().status, 0);
  assert.equal(fs.readlinkSync(named), 'kitchen');
  assert.match(spawnSync(named, ['help'], { encoding: 'utf8', env: w.env }).stdout, /connectome chat AGENT/u);
  fs.rmSync(named);
  assert.equal(w.invoke().status, 0, 'one that had only kitchen');
  assert.equal(fs.readlinkSync(named), 'kitchen');
  for (const [label, make, same] of [['file', at => fs.writeFileSync(at, 'theirs\n'), at => fs.readFileSync(at, 'utf8') === 'theirs\n'],
    ['link', at => fs.symlinkSync('/opt/elsewhere/connectome', at), at => fs.readlinkSync(at) === '/opt/elsewhere/connectome'],
    ['folder', at => fs.mkdirSync(at), at => fs.readdirSync(at).length === 0]]) {
    const v = fixture('named-' + label), at = path.join(path.dirname(v.launcher), 'connectome');
    fs.mkdirSync(path.dirname(at), { recursive: true });
    make(at);
    const result = v.invoke();
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.startsWith('command: ' + v.launcher + ', because ' + at + ' is another program and stays\n'), result.stdout);
    assert.ok(same(at) && fs.existsSync(v.launcher), label);
  }
});

test('the installer of an older release leaves the newer Kitchen of the account in place, while that one works', () => {
  const w = fixture('newer'), store = path.join(w.base, '.kitchen'), bundle = path.join(path.dirname(w.script), 'kitchen-0.1.0.mjs');
  const run = (knows, built) => {
    fs.appendFileSync(bundle, '\n// ' + knows + ' ' + built + '\n');
    fs.writeFileSync(w.script, fs.readFileSync(w.script, 'utf8').replace(/^bundle_sha=.*$/mu, 'bundle_sha=' + sha256File(bundle)).replace(/^knows=.*$/mu, 'knows=' + knows).replace(/^built=.*$/mu, 'built=' + built));
    const out = w.invoke();
    assert.equal(out.status, 0, out.stderr);
    return fs.readFileSync(w.launcher, 'utf8');
  };
  const first = run(1, 200);
  assert.equal(run(1, 100), first, 'an earlier one');
  const later = run(1, 300);
  assert.notEqual(later, first);
  const more = run(2, 100);
  assert.notEqual(more, later, 'one that knows more');
  assert.equal(run(1, 400), more, 'a later one that knows less');
  assert.match(fs.readFileSync(path.join(store, 'built'), 'utf8'), /^20000000100 [0-9a-f]{64}\n$/u);
  // One that does not say puts itself there, as before; what was written down is of another command then.
  const silent = run(1, 'UNSET');
  assert.notEqual(silent, more);
  assert.notEqual(run(1, 100), silent);
  // A newer one that does not run any more is replaced.
  const broken = run(3, 100);
  fs.rmSync(path.join(store, 'kitchen', /kitchen\/([0-9a-f]{64})\//u.exec(broken)[1]), { recursive: true });
  assert.notEqual(run(1, 100), broken);
});

test('offline bootstrap refuses a foreign launcher, preserving it and publishing no objects', () => {
  const w = fixture('foreign');
  fs.mkdirSync(path.dirname(w.launcher), { recursive: true });
  fs.writeFileSync(w.launcher, 'not kitchen\n');
  refused(w.invoke(), /not ours/u);
  assert.equal(fs.readFileSync(w.launcher, 'utf8'), 'not kitchen\n');
  for (const target of [w.record, w.bundleTarget]) assert.ok(!fs.existsSync(target));
});

test('offline bootstrap refuses a preexisting content-addressed directory containing other bytes', () => {
  for (const kind of ['bundle']) {
    const w = fixture('content-' + kind);
    const file = path.join(w.bundleTarget, 'kitchen.mjs');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'foreign bytes\n', { mode: 0o444 });
    refused(w.invoke(), /different bytes/u);
    assert.equal(fs.readFileSync(file, 'utf8'), 'foreign bytes\n');
    assert.ok(!fs.existsSync(w.launcher));
  }
});

test('offline bootstrap installs and reuses only matching bytes and records the launcher digest', () => {
  const w = fixture('installed');
  const first = w.invoke();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.stdout, 'bun: ' + w.bun + ' (Bun 1.4.4)\n');
  const bundle = path.join(w.bundleTarget, 'kitchen.mjs'), mode = file => fs.statSync(file).mode & 0o777;
  assert.equal(mode(bundle), 0o444);
  assert.deepEqual(JSON.parse(fs.readFileSync(w.record)), { path: w.launcher, sha256: sha256File(w.launcher) });
  // The launcher runs Kitchen on that Bun, without the working directory's .env, bunfig.toml or package installs.
  assert.equal(fs.readFileSync(w.launcher, 'utf8'), '#!/bin/sh\n' + UNSET + 'exec ' + w.bun + ' ' + FLAGS + ' ' + bundle + ' "$@"\n');
  const old = fs.statSync(bundle).ino;
  // Run from a directory whose .env Bun would otherwise load.
  const cwd = path.join(w.root, 'cwd');
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, '.env'), 'KITCHEN_TEST_DOTENV=loaded\n');
  const used = spawnSync(w.launcher, ['version'], { env: w.env, encoding: 'utf8', cwd });
  assert.equal(used.status, 0, used.stderr);
  const receipt = JSON.parse(used.stdout);
  assert.equal(receipt.core.version, '0.1.0');
  assert.equal(receipt.meta.bun, spawnSync(realBun, ['--version'], { encoding: 'utf8' }).stdout.trim(), 'Kitchen runs on Bun');
  const replay = w.invoke();
  assert.equal(replay.status, 0, replay.stderr);
  assert.equal(fs.statSync(bundle).ino, old);
  fs.appendFileSync(w.launcher, '# not the recorded bytes\n');
  const changed = sha256File(w.launcher);
  refused(w.invoke(), /not ours/u);
  assert.equal(sha256File(w.launcher), changed);
});

test('offline bootstrap recreates a deleted launcher only with a matching record, without rewriting the record', () => {
  const w = fixture('missing-launcher');
  const first = w.invoke();
  assert.equal(first.status, 0, first.stderr);
  const bytes = fs.readFileSync(w.launcher), record = fs.readFileSync(w.record), digest = sha256File(w.launcher);
  fs.unlinkSync(w.launcher);
  fs.writeFileSync(w.record, record.toString().replace(digest, 'f'.repeat(64)));
  const mismatched = fs.readFileSync(w.record);
  refused(w.invoke(), /not ours/u);
  assert.equal(fs.existsSync(w.launcher), false);
  assert.deepEqual(fs.readFileSync(w.record), mismatched);
  fs.writeFileSync(w.record, record);
  const ino = fs.statSync(w.record).ino;
  const replay = w.invoke();
  assert.equal(replay.status, 0, replay.stderr);
  assert.deepEqual(fs.readFileSync(w.launcher), bytes);
  assert.deepEqual(fs.readFileSync(w.record), record);
  assert.equal(fs.statSync(w.record).ino, ino);
});

test('offline bootstrap does not claim a published launcher whose ownership record was not published', () => {
  const w = fixture('missing-record');
  const first = w.invoke();
  assert.equal(first.status, 0, first.stderr);
  const bytes = fs.readFileSync(w.launcher);
  fs.unlinkSync(w.record);
  refused(w.invoke(), /not ours/u);
  assert.deepEqual(fs.readFileSync(w.launcher), bytes);
  assert.equal(fs.existsSync(w.record), false);
});
