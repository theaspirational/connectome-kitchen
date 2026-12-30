// The command as people type it: `connectome`, its hints and help, the words it shares with Anima Labs' own command of that
// name, and `connectome update` of an agent that the install command set up (src/kitchen/newest.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from '../kitchen/world.mjs';
import { accountInfo } from '../../dist/io/account.js';
import { newer, updateToNewest } from '../../dist/kitchen/newest.js';
import { humanOutcome } from '../../dist/kitchen/human.js';
import { named, ownName } from '../../dist/kitchen/typed.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'connectome-command-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const cli = (...argv) => JSON.parse(spawnSync(process.execPath, [path.join(ROOT, 'dist/cli.js'), ...argv], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: accountInfo().homedir } }).stdout).core;

test('its help and its hints name connectome', () => {
  const { usage } = cli('help');
  assert.ok(usage.some(line => line.startsWith('  connectome update AGENT ')));
  assert.ok(!usage.some(line => /^ +kitchen /u.test(line)));
  assert.match(humanOutcome('start', { status: 0, core: {} }, '/x/agent.yaml').join('\n'), /connectome chat --decl \/x\/agent\.yaml/u);
});

test('where another program has the name, every hint says kitchen; a name in a path or of a project stays', () => {
  const { homedir } = accountInfo(), bin = path.join(homedir, '.local/bin');
  if (fs.existsSync(path.join(bin, 'kitchen')) || fs.existsSync(path.join(bin, 'connectome'))) return; // an installed one: not a test's to move
  const had = ['.local', '.local/bin'].filter(each => !fs.existsSync(path.join(homedir, each)));
  fs.mkdirSync(bin, { recursive: true });
  const text = 'Run connectome stop mac, then ~/connectome/mac and connectome-kitchen; connectome chat';
  try {
    assert.equal(named(text), text);
    fs.writeFileSync(path.join(bin, 'kitchen'), ''); fs.writeFileSync(path.join(bin, 'connectome'), '');
    assert.equal(named(text), 'Run kitchen stop mac, then ~/connectome/mac and connectome-kitchen; kitchen chat');
    assert.equal(ownName(bin), false);
    fs.rmSync(path.join(bin, 'connectome')); fs.symlinkSync('kitchen', path.join(bin, 'connectome'));
    assert.equal(named(text), text);
  } finally {
    for (const name of ['kitchen', 'connectome']) fs.rmSync(path.join(bin, name), { force: true });
    for (const each of had.reverse()) fs.rmdirSync(path.join(homedir, each));
  }
});

test('a word of the other connectome does nothing, and says what does it here', () => {
  for (const [argv, here] of [[['doctor'], /connectome verify AGENT/u], [['service', 'install', 'x.json'], /connectome start AGENT/u], [['setup', 'discord'], /install command of a release/u],
    [['backup', '--to', '/vault'], /connectome remote AGENT/u], [['send', 'hello'], /connectome chat AGENT/u], [['restart'], /connectome stop AGENT/u],
    [['update', 'check'], /connectome update AGENT looks for a newer release/u], [['update', 'install'], /asks/u]]) {
    const core = cli(...argv);
    assert.equal(core.error_code, 'E_CONTRACT', argv.join(' '));
    assert.match(core.msg, here); assert.match(core.msg, /Anima Labs' own installer.*Nothing was changed/u);
  }
  assert.match(cli('toString').msg, /the first word must be one of/u);
});

test('versions are compared as numbers, and a release comes after its candidates', () => {
  assert.ok(newer('v0.1.0-rc.10', 'v0.1.0-rc.9') && newer('v0.1.0', 'v0.1.0-rc.10') && newer('v0.2.0-rc.1', 'v0.1.0'));
  assert.ok(!newer('v0.1.0-rc.7', 'v0.1.0-rc.7') && !newer('v0.1.0-rc.6', 'v0.1.0-rc.7'));
});

test('connectome update: the installer of the newest release goes on for this agent, only at the person\'s own terminal and only if it is newer', () => {
  const releases = path.join(dir, 'releases'), folder = path.join(dir, 'mac'), commit = 'c'.repeat(40);
  const put = (tag, archive, at = commit) => { fs.mkdirSync(path.join(releases, tag, 'connectome-agent'), { recursive: true }); fs.writeFileSync(path.join(releases, tag, 'connectome-agent/COMMIT'), at + '\n'); fs.writeFileSync(path.join(releases, tag, 'archive'), archive + '\n'); };
  put('v0.1.0-rc.6', '6'.repeat(64)); put('v0.1.0-rc.5', '5'.repeat(64), 'd'.repeat(40));
  const release = (tag, more = {}) => ({ tag_name: tag, draft: false, assets: [{ name: 'install.sh' }], ...more });
  const go = (all, { sum = '7'.repeat(64), terminal = 9, above = [], tui = false, script = '#!/bin/sh\nmacos_arm64=' + sum + '\n', status = 0 } = {}) => {
    const got = [], ran = [];
    let out;
    try {
      out = updateToNewest(path.join(folder, 'agent.yaml'), folder, commit, tui, terminal ?? undefined, 'xterm', { releases, above: () => above,
        get: url => { got.push(url); return url.startsWith('https://api.github.com/') ? all && JSON.stringify(all) : script; }, run: (text, argv) => { ran.push([text, ...argv]); return status; } });
    } catch (error) { out = { code: error.code, detail: error.detail }; }
    return { out, got, ran };
  };
  const next = go([release('v0.1.0-rc.6'), release('v0.1.0-rc.7'), release('v0.1.0-rc.8', { assets: [] }), release('v0.1.0-rc.9', { draft: true }), release('nightly')]);
  assert.deepEqual(next.ran.map(([, ...argv]) => argv), [['--dir', folder]]);
  assert.match(next.got[1], /\/releases\/download\/v0\.1\.0-rc\.7\/install\.sh$/u);
  assert.equal(next.out.status, 0);
  assert.deepEqual(humanOutcome('update', next.out, null), [], 'the installer has said it');
  assert.deepEqual(go([release('v0.1.0-rc.7')], { tui: true }).ran[0].slice(1), ['--dir', folder, '--tui']);
  assert.equal(go([release('v0.1.0-rc.7')], { status: 1 }).out.code, 'E_FAILED');
  // The same release, and another build of it under the same name.
  const same = go([release('v0.1.0-rc.6')], { sum: '6'.repeat(64) });
  assert.equal(same.ran.length, 0);
  assert.match(humanOutcome('update', same.out, null).join('\n'), /nothing to update: the agent runs v0\.1\.0-rc\.6, the newest release/u);
  assert.equal(go([release('v0.1.0-rc.6')]).ran.length, 1);
  // Never back to an earlier one.
  const ahead = go([release('v0.1.0-rc.5')]);
  assert.equal(ahead.ran.length + ahead.got.length, 1);
  assert.match(humanOutcome('update', ahead.out, null).join('\n'), /runs v0\.1\.0-rc\.6, and the newest release is v0\.1\.0-rc\.5/u);
  // What an agent gets that types it in its Shell, with or without a terminal of its own.
  const inside = go([release('v0.1.0-rc.7')], { above: ['bash', folder + '/current/bin/bun src/index.ts'] });
  assert.match(inside.out.detail, /runs inside the agent.*Nothing was changed/u);
  const piped = go([release('v0.1.0-rc.7')], { terminal: null });
  assert.match(piped.out.detail, /needs a terminal\. Nothing was changed.*\/releases$/u);
  for (const each of [inside, piped]) assert.equal(each.got.length + each.ran.length, 0);
  for (const broken of [go(null), go([]), go([release('v0.1.0-rc.7')], { script: null }), go([release('v0.1.0-rc.7')], { script: '<html>' })]) { assert.equal(broken.out.code, 'E_FETCH'); assert.equal(broken.ran.length, 0); }
});
