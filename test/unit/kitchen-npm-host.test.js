// The settings of an agent whose Host looks after itself (pins.host.version), and what Kitchen says of its versions. Installing,
// switching and going back need a service manager: the rehearsals of connectome-default-agent-template do those.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DeclError, isNpmHost, isPrebuilt, validateTemplateDeclaration } from '../../dist/kitchen/decl.js';
import { serviceFolder, serviceOf, whatIsNew } from '../../dist/kitchen/host-agent.js';
import { MAC } from '../../dist/io/platform.js';

const hex = (c, n) => c.repeat(n), pinned = (input, c) => ({ input, sha256: hex(c, 64), tree_sha256: hex(c, 64) });
const TEMPLATE = {
  schema: 'connectome.kitchen-agent/v1',
  pins: { bun: { min_version: '1.5.0' }, host: { version: '0.33.0', commit: hex('5', 40), ...pinned('host.lock.json', '6') }, connectors: pinned('connectors.lock.json', '7') },
  connectors: { telegram: { entry: 'telegram/src/index.ts', commit: hex('8', 40) } },
  agent: { provider: 'mock', model: 'mock-model', recipe: { input: 'recipe.json', sha256: hex('9', 64) }, secrets: [] },
};
const template = (change = () => {}) => { const data = structuredClone(TEMPLATE); change(data); return validateTemplateDeclaration(data); };
const refused = (change, words) => assert.throws(() => template(change), error => { assert.ok(error instanceof DeclError, error.stack); assert.match(error.message, words); return true; });

test('a template pins a release of the Host by its version, and its connectors apart', () => {
  const { pins, connectors } = template();
  assert.ok(isNpmHost(pins.host) && !isPrebuilt(pins.host));
  assert.equal(pins.connectors.tree_sha256, hex('7', 64));
  assert.equal(connectors.telegram.entry, 'telegram/src/index.ts');
  refused(data => { data.pins.host.version = 'latest'; }, /version/u);
  refused(data => { data.pins.host.version = '^0.33.0'; }, /version/u);
  refused(data => { delete data.pins.host.version; }, /needs pins\.host\.version/u);
  refused(data => { delete data.pins.connectors; }, /needs pins\.connectors/u);
  refused(data => { data.connectors.telegram.entry = '../elsewhere.ts'; }, /entry/u);
});

test('a CLI that both systems need has a digest for each, and this machine takes its own', () => {
  const each = { 'linux-x64': hex('a', 64), 'darwin-arm64': hex('b', 64) }, cli = sha256 => data => { Object.assign(data.agent, { provider: 'openai-codex' }); data.agent_clis = { codex: { source: 'pinned', pin: { version: '0.180.0', sha256 } } }; };
  assert.equal(template(cli(each)).agent_clis.codex.pin.sha256, each[MAC ? 'darwin-arm64' : 'linux-x64']);
  refused(cli({ [MAC ? 'linux-x64' : 'darwin-arm64']: hex('a', 64) }), /names no archive for/u);
});

test('the service has the name that the Host itself gives it', () => {
  const { name, file } = serviceOf('/home/a/connectome/My Agent_2', '/home/a');
  assert.equal(name, MAC ? 'com.animalabs.connectome.my-agent-2' : 'connectome-my-agent-2.service');
  assert.equal(path.basename(file).startsWith(name), true);
});

test('a service is known by the folder that it runs in, under systemd and launchd', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'service-')), file = (name, text) => { fs.writeFileSync(path.join(dir, name), text); return path.join(dir, name); };
  try {
    assert.equal(serviceFolder(file('a.service', '[Service]\nWorkingDirectory=/home/a/50%% b\nExecStart=x\n')), '/home/a/50% b');
    assert.equal(serviceFolder(file('a.plist', '<key>WorkingDirectory</key>\n  <string>/Users/a/R&amp;D</string>')), '/Users/a/R&D');
    assert.equal(serviceFolder(file('b.service', '[Service]\nExecStart=x\n')), '');
    assert.equal(serviceFolder(path.join(dir, 'none.service')), null);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('what is new is told in versions that a person knows', () => {
  const now = template(), older = template(data => { data.pins.host.version = '0.32.0'; });
  assert.deepEqual(whatIsNew(older, now), ['Connectome 0.32.0 to 0.33.0']);
  assert.deepEqual(whatIsNew(now, now, '0.32.0'), ['Connectome 0.32.0 to 0.33.0, the one that you went back from']);
  assert.deepEqual(whatIsNew(now, now), []);
  const other = template(data => { data.connectors.telegram.commit = hex('c', 40); data.pins.connectors = pinned('connectors.lock.json', 'd'); data.agent.recipe.sha256 = hex('e', 64); });
  assert.deepEqual(whatIsNew(now, other), ['newer connectors: telegram', 'how the agent is set up']);
  assert.match(whatIsNew(now, template(data => { Object.assign(data.pins.host, pinned('host.lock.json', 'f')); })).join(), /smaller packages that Connectome runs on/u);
});
