// scripts/install.sh before it writes anything: which system it finds and what it refuses. A whole installation with it
// is test/install/service.sh.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const scripts = path.resolve(import.meta.dirname, '../../scripts');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'install-command-'));
test.after(() => fs.rmSync(dir, { recursive: true }));
const VERSIONS = { host: '1.2.3', 'agent-framework': '1.2.4', 'context-manager': '1.2.5', membrane: '1.2.6', chronicle: '1.2.7', okfy: '1.2.8', bun: '1.5.0', python: '3.12' };
/** An archive as build-release.mjs names it, with the one file that build-installer.sh reads. */
function archive(release, platform, versions = VERSIONS) {
  const from = fs.mkdtempSync(path.join(dir, 'from-'));
  fs.mkdirSync(path.join(from, 'connectome-agent'));
  fs.writeFileSync(path.join(from, 'connectome-agent/RELEASE.json'), JSON.stringify({ platform, versions }, null, 2) + '\n');
  execFileSync('tar', ['-czf', path.join(dir, 'connectome-agent-' + release + '-' + platform + '.tar.gz'), '-C', from, 'connectome-agent']);
}
for (const platform of ['macos-arm64', 'ubuntu-24.04-x86_64']) archive('v9', platform);
const sealed = execFileSync('sh', [path.join(scripts, 'build-installer.sh'), 'v9', dir], { encoding: 'utf8' });

/** The command on a machine whose uname, sw_vers and sysctl say this. */
function run(kernel, machine, { version = '15.6', arm = '0', script = sealed } = {}) {
  const bin = fs.mkdtempSync(path.join(dir, 'bin-')), home = path.join(bin, 'home');
  fs.mkdirSync(home);
  const says = (name, body) => fs.writeFileSync(path.join(bin, name), '#!/bin/sh\n' + body + '\n', { mode: 0o755 });
  says('uname', `case $1 in -s) echo ${kernel} ;; -m) echo ${machine} ;; esac`);
  says('sw_vers', 'echo ' + version); says('sysctl', 'echo ' + arm); says('sudo', 'echo sudo was called >&2; exit 9'); says('curl', 'echo curl was called >&2; exit 9');
  const ran = spawnSync('sh', ['-c', script, 'install'], { encoding: 'utf8', input: '', env: { PATH: bin + ':/usr/bin:/bin', HOME: home } });
  assert.deepEqual(fs.readdirSync(home), []);
  assert.doesNotMatch(ran.stderr, /was called/u);
  assert.equal(ran.status, 1);
  return ran.stderr;
}

test('install.sh: a system without a release is refused by name, before anything is asked, downloaded or written', () => {
  assert.match(run('Linux', 'aarch64'), /This is Linux aarch64\. It runs on macOS 13 or newer with Apple silicon, and on Ubuntu 24\.04 x86-64/u);
  assert.match(run('Darwin', 'x86_64'), /This Mac has an Intel processor/u);
  assert.match(run('Darwin', 'x86_64', { arm: '1' }), /under Rosetta/u);
  assert.match(run('Darwin', 'arm64', { version: '12.7.6' }), /macOS 12\.7\.6 is too old/u);
  assert.match(run('FreeBSD', 'amd64'), /This is FreeBSD amd64/u);
});

test('install.sh: a supported system goes on to its questions, which need a terminal and an ordinary account', () => {
  assert.match(run('Darwin', 'arm64'), process.geteuid() === 0 ? /without sudo/u : /needs a terminal/u);
});

test('install.sh: without a release sealed into it, it installs nothing', () => {
  assert.match(run('Darwin', 'arm64', { script: fs.readFileSync(path.join(scripts, 'install.sh'), 'utf8') }), /not been sealed/u);
  assert.match(sealed, /^release=v9$/mu);
  assert.equal(sealed.match(/^(macos_arm64|ubuntu_x86_64)=[0-9a-f]{64}$/gmu).length, 2);
  assert.match(sealed, /^host=1\.2\.3 agent_framework=1\.2\.4 context_manager=1\.2\.5 membrane=1\.2\.6 chronicle=1\.2\.7 okfy=1\.2\.8 bun_version=1\.5\.0 python_version=3\.12$/mu);
  assert.notEqual(spawnSync('sh', [path.join(scripts, 'build-installer.sh'), 'v8', dir]).status, 0, 'without its archives');
  archive('v7', 'macos-arm64'); archive('v7', 'ubuntu-24.04-x86_64', { ...VERSIONS, host: '1.2.2' });
  assert.notEqual(spawnSync('sh', [path.join(scripts, 'build-installer.sh'), 'v7', dir]).status, 0, 'archives with different versions');
});

test('install.sh: another build of the same release replaces the one that is there, and Kitchen does the rest', () => {
  assert.match(sealed, /\[ "\$\(cat "\$opt\/archive" 2>\/dev\/null\)" = "\$sum" \] \|\| unpack/u);
  // Setting up, going on, updating and changing settings are one command, which asks: the installer itself touches no agent.
  assert.deepEqual(sealed.match(/"\$k" [a-z]+/gu), ['"$k" install']);
});

test('install.sh: an agent of an earlier release is told from one of this kind by its settings, and another template\'s is not looked at', () => {
  const part = /^agents\(\) \{\n[^]*?^\}$/mu.exec(sealed)[0] + '\n' + /^earlier\(\) .*$/mu.exec(sealed)[0];
  const home = fs.realpathSync(fs.mkdtempSync(path.join(dir, 'agents-'))), put = (name, text) => { const at = path.join(home, name); fs.mkdirSync(at, { recursive: true }); fs.writeFileSync(path.join(at, 'agent.yaml'), text); };
  put('connectome/old', 'extends:\n  source: bundle:main\nname: old\nlaunch: stable\n');
  put('connectome/terminal', '{\n  "extends": {\n    "source": "bundle:main"\n  },\n  "launch": "tui"\n}\n');
  put('connectome/new', '{\n  "extends": {\n    "source": "bundle:main"\n  },\n  "name": "new"\n}\n');
  put('connectome/other', 'extends:\n  source: bundle:default\nlaunch: stable\n');
  put('bundle-memory', 'extends:\n  source: bundle:main\n');
  const done = spawnSync('/bin/sh', ['-c', `set -eu\n${part}\nfor each in $(agents); do if earlier "$each"; then echo "old $each"; else echo "new $each"; fi; done`], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: home } });
  assert.equal(done.stderr, '');
  assert.deepEqual(done.stdout.trim().split('\n').map(line => line.replace(home, '~')).sort(), ['new ~/connectome/new/agent.yaml', 'old ~/bundle-memory/agent.yaml', 'old ~/connectome/old/agent.yaml', 'old ~/connectome/terminal/agent.yaml']);
});
