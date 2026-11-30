#!/usr/bin/env node
// Opt-in: qualify a locally installed vendor binary, not a live registry, provider, or systemd.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CODEX_MEMBER } from '../dist/kitchen/cli-pins.js';
import { commit, load, mkdir, templateRepository, write } from '../test/kitchen/fetch-world.mjs';
import { ROOT, bindRecipe, kitchen, sha256, world } from '../test/kitchen/world.mjs';

const flags = Object.fromEntries(process.argv.slice(2).flatMap((key, i, args) => i % 2 ? [] : [[key.slice(2), args[i + 1]]]));
for (const key of ['scratch', 'evidence', 'cook-repo', 'codex-package', 'system-codex'])
  assert.ok(flags[key] && path.isAbsolute(flags[key]), 'need --' + key + ' <absolute path>');
assert.equal(fs.existsSync(flags.scratch), false, 'use a fresh private scratch path');
assert.equal(process.version, 'v24.14.0');
const node = process.execPath, { username } = os.userInfo(), version = '0.172.0';
const noIP = ['-I', '-S', path.join(ROOT, 'test/kitchen/no-ip.py')];
const driver = path.join(ROOT, 'test/kitchen/cli-driver.mjs');
const evidence = label => path.join(flags.evidence, label);
const wrapper = flags['codex-package'], launcher = flags['system-codex'];
const vendor = path.join(wrapper, 'node_modules/@openai/codex-linux-x64');
const executable = path.join(vendor, CODEX_MEMBER.slice('package/'.length));
const executableSize = fs.statSync(executable).size;
assert.ok(executableSize > 256 * 2 ** 20, 'the witness must exceed the old limit');
assert.equal(load(path.join(wrapper, 'package.json')).version, version);
assert.equal(load(path.join(vendor, 'package.json')).version, version + '-linux-x64');
assert.equal(fs.realpathSync(launcher), fs.realpathSync(path.join(wrapper, 'bin/codex.js')));

const w = world({ scratch: flags.scratch, node, account: username,
  cookRepo: flags['cook-repo'], chronicle: flags.chronicle, plain: true, name: 'real-codex-fixture' });
mkdir(flags.evidence);
bindRecipe(w, true);
const template = templateRepository(w, decl => {
  decl.agent.provider = 'openai-codex';
  delete decl.agent.secrets;
  decl.agent_clis = { codex: { source: 'pinned', pin: { track: 'latest' } } };
});
const templateDecl = load(path.join(template.directory, 'template.yaml'));
const instance = load(w.decl);
const registry = path.join(w.scratch, 'registry.json');

// npm repacks local files only. No scripts, config from a personal npm profile, or IP sockets.
const packed = spawnSync('/usr/bin/python3', [...noIP, node, path.join(path.dirname(node), 'npm'), 'pack',
  '--offline', '--ignore-scripts', '--pack-destination', w.scratch, vendor], {
  cwd: w.scratch, timeout: 180_000, encoding: 'utf8',
  env: { HOME: w.home, PATH: path.dirname(node) + ':/usr/bin:/bin', npm_config_cache: path.join(ROOT, '.cache/npm'),
    npm_config_userconfig: path.join(w.home, '.npmrc'), npm_config_globalconfig: '/dev/null', npm_config_update_notifier: 'false' },
});
fs.writeFileSync(evidence('npm-pack.log'), (packed.stdout ?? '') + (packed.stderr ?? '') + (packed.error?.message ?? ''));
assert.equal(packed.status, 0, 'npm pack failed; see npm-pack.log');
const archive = path.join(w.scratch, 'codex-' + version + '.tgz');
fs.renameSync(path.join(w.scratch, 'openai-codex-' + version + '-linux-x64.tgz'), archive);
const shaFile = async file => {
  const hash = createHash('sha256');
  for await (const bytes of fs.createReadStream(file)) hash.update(bytes);
  return hash.digest('hex');
};
const archiveSha = await shaFile(archive), executableSha = await shaFile(executable);
write(registry, { latest: version });

const quote = text => "'" + text.replaceAll("'", "'\\''") + "'";
const shell = 'exec /usr/bin/python3 -I -S ' + quote(path.join(ROOT, 'test/kitchen/no-ip.py')) +
  ' /usr/bin/time -f "peak_rss_kib=%M" "$@"';
const peaks = {};
function check(label, argv, useRegistry = false) {
  const r = kitchen(w, node, argv, { shell, ...(useRegistry && { driver }) });
  assert.equal(r.lines, 1, r.stderr);
  write(evidence(label + '.json'), r.receipt);
  fs.writeFileSync(evidence(label + '.stderr'), r.stderr);
  assert.equal(r.status, 0, r.receipt?.core.msg ?? r.stderr);
  peaks[label] = Number(/peak_rss_kib=([0-9]+)/u.exec(r.stderr)?.[1]);
  assert.ok(peaks[label] > 0);
  return r.receipt.core;
}
const created = check('freeze', ['new', w.name, '--from', template.ref.source, '--out', path.join(w.home, 'starter.yaml')], true);
const pin = { version, sha256: archiveSha };
assert.deepEqual(created.cli_pins.codex, pin);
write(w.decl, { ...instance, cli_pins: { codex: pin } });
check('fetch-pinned', ['fetch', '--decl', w.decl], true);
const requests = path.join(w.scratch, 'registry-requests');
const initial = fs.readFileSync(requests, 'utf8');
assert.deepEqual(initial.trim().split('\n'), [
  '/@openai/codex/latest', '/@openai/codex/' + version + '-linux-x64',
  '/@openai/codex/-/codex-' + version + '-linux-x64.tgz',
  '/@openai/codex/-/codex-' + version + '-linux-x64.tgz',
]);
write(registry, { offline: true });
const selections = {};
for (const mode of ['pinned', 'system', 'auto']) {
  if (mode !== 'pinned') {
    templateDecl.agent_clis.codex = mode === 'system'
      ? { source: mode, min_version: version } : { source: mode, min_version: version, pin };
    const manifest = Buffer.from(JSON.stringify(templateDecl, null, 2) + '\n');
    fs.writeFileSync(path.join(template.directory, 'template.yaml'), manifest);
    write(w.decl, { ...instance, tools: { ...instance.tools, codex: launcher },
      extends: { ...template.ref, commit: commit(template.directory), sha256: sha256(manifest) } });
    check('fetch-' + mode, ['fetch', '--decl', w.decl]);
  }
  const plan = check('plan-' + mode, ['plan', '--decl', w.decl]);
  const fact = plan.agent_clis.codex;
  assert.equal(plan.agent_cli_system_skips, undefined);
  assert.equal(plan.changed, false);
  assert.deepEqual(fact, { version, sha256: executableSha,
    source: mode === 'pinned' ? 'pinned' : 'system', reproducible: mode === 'pinned',
    path: mode === 'pinned' ? path.join(w.root, 'kitchen', 'cli', archiveSha, 'codex') : fs.realpathSync(executable) });
  if (mode === 'pinned') assert.equal(fs.existsSync(fact.path), false, 'plan must not extract to disk');
  const prepare = check('prepare-' + mode, ['prepare', '--decl', w.decl]);
  assert.equal(prepare.build_dir, plan.build_dir);
  assert.deepEqual(prepare.agent_clis.codex, fact);
  assert.deepEqual(load(path.join(prepare.build_dir, 'connectome.lock')).agent_clis.codex, fact);
  assert.equal(fs.statSync(fact.path).size, executableSize);
  if (mode === 'pinned') {
    assert.equal(await shaFile(fact.path), executableSha);
    assert.equal(fs.statSync(fact.path).mode & 0o7777, 0o500);
  }
  const verify = check('verify-' + mode, ['verify', '--decl', w.decl]);
  assert.deepEqual(verify.agent_clis.codex, fact);
  assert.equal(verify.checks.find(row => row.name === 'agent_cli.codex').ok, true);
  selections[mode] = fact;
}
assert.equal(fs.readFileSync(requests, 'utf8'), initial);
for (const label of ['plan-pinned', 'prepare-pinned'])
  assert.ok(peaks[label] < 256 * 1024, label + ' should not buffer the native payload');

const empty = fs.mkdtempSync(path.join(w.scratch, 'empty-codex-home-'));
assert.deepEqual(fs.readdirSync(empty), []);
const probe = spawnSync('/usr/bin/python3', [...noIP, executable, 'login', '--device-auth', '-c', 'cli_auth_credentials_store="file"'],
  { env: { HOME: empty, CODEX_HOME: empty, PATH: '/usr/bin:/bin', LC_ALL: 'C' }, cwd: empty,
    encoding: 'utf8', timeout: 15_000, killSignal: 'SIGKILL', maxBuffer: 1 << 15 });
assert.equal(probe.status, 1);
assert.match(probe.stderr, /error sending request.*deviceauth\/usercode/iu);
assert.equal(fs.existsSync(path.join(empty, 'auth.json')), false);
fs.writeFileSync(evidence('device-probe.log'), 'no-IP; device-code request failed before prompt; no auth.json written\n');

// The real prompt follows the successful server response. Check its embedded text
// instead and leave the rendered code/URL filter to the fake PTY gate.
const needles = [
  'Follow these steps to sign in with ChatGPT using device code authorization:',
  'Enter this one-time code',
  '/codex/device',
];
const missing = new Set(needles);
const overlap = Math.max(...needles.map(s => s.length)) - 1;
let tail = Buffer.alloc(0);
for await (const bytes of fs.createReadStream(executable)) {
  const joined = Buffer.concat([tail, bytes]);
  for (const needle of missing) if (joined.includes(needle)) missing.delete(needle);
  if (!missing.size) break;
  tail = joined.subarray(-overlap);
}
assert.deepEqual([...missing], []);
write(evidence('summary.json'), { version, archive_sha256: archiveSha, archive_bytes: fs.statSync(archive).size,
  executable_bytes: executableSize, source: launcher, selections, peak_rss_kib: peaks,
  registry_requests: initial.trim().split('\n'), embedded_prompt_strings: needles, real_device_prompt_rendered: false });
console.log('real Codex offline witness: ' + executableSize + ' executable bytes, pinned/system/auto green');
