// Test-only backend. This module is never shipped with the VM kit.
import fs from 'node:fs';
import { join, dirname } from 'node:path';
import assert from 'node:assert/strict';
import { KEY, LOOPBACK, Run, load, read, hash, encode, main } from '../../qualification/qual-steps.mjs';
const kit = process.argv.splice(2, 1)[0],
  parent = dirname(kit),
  config = load(join(parent, 'test.json'));
class World extends Run {
  mode = 'synthetic';
  constructor(kit, args) {
    super(kit, args, join(parent, 'home'), join(parent, 'xdg'));
    this.env.KITCHEN_TEST_QUAL_RUNTIME = this.runtime;
  }
  get tools() {
    return config.tools[this.target];
  }
  get source() {
    return join(this.kit, this.target === 'memory' ? 'memory.git' : 'plain.git');
  }
  setupPlatform(facts) {
    assert.notEqual(facts.uid, 0);
  }
  mirrorReady() {
    this.save('loopback.json', { status: 'synthetic local repository' });
  }
  outbound() {
    const available = fs.existsSync(join(parent, 'public'));
    if (available) fs.writeFileSync(join(this.results, 'registry-addresses.json'), encode([LOOPBACK]));
    return available;
  }
  cliArgv(args) {
    if (args[0] === 'version') return super.cliArgv(args);
    if (args.includes('--secrets-fd'))
      fs.writeFileSync(join(parent, 'tools/expect-digest'), hash(this.secrets.rotated));
    return [config.node, config.driver, parent, ...args];
  }
  editDoc(doc) {
    doc.tools = Object.fromEntries(['systemctl', 'loginctl', 'sudo'].map((k) => [k, join(this.tools, k)]));
    return doc;
  }
  systemctl(label, ...args) {
    return this.command(label, [join(this.tools, 'systemctl'), '--user', ...args]);
  }
  manager() {
    return { ...super.manager(), ExecMainStartTimestampMonotonic: '1' };
  }
  hostIdentity(f) {
    assert.ok(f.MainPID > 0 && fs.existsSync(join(this.current(), 'mock-host.mjs')));
  }
  environ() {
    const calls = read(join(parent, 'tools/host-executions'))
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s));
    const digest = calls.findLast((r) => r.build === this.current()).valueDigest;
    const value = Object.values(this.secrets).find((v) => hash(v) === digest);
    return value ? KEY + '=' + value + '\0' : '';
  }
  ranPre(f, status) {
    const row = read(join(this.tools, 'fake-systemd', this.unit + '.journal'))
      .split('\n')
      .findLast((s) => s.startsWith('{"contract":"connectome.kitchen-cli/v1","op":"verify",'));
    return !!row && JSON.parse(row).meta.exit === status;
  }
  journal(label) {
    const found = new Set();
    for (const dir of Object.values(config.tools)) {
      const base = join(dir, 'fake-systemd');
      if (fs.existsSync(base))
        for (const name of fs.readdirSync(base).filter((s) => s.endsWith('.journal'))) {
          const bytes = fs.readFileSync(join(base, name));
          for (const [key, value] of Object.entries(this.secrets)) if (bytes.includes(value)) found.add(key);
        }
    }
    this.codes[label] = 0;
    return [0, found];
  }
  linger(expected = 'yes') {
    for (const dir of Object.values(config.tools)) assert.equal(read(join(dir, 'linger')).trim(), expected);
    this.save('linger.json', { linger: expected, expected });
  }
  bootId() {
    return read(join(parent, 'boot'));
  }
  loginWitness() {
    return 2;
  }
  journalBootWitness() {}
  scanRoots() {
    return [[parent, false]];
  }
}
await main(World, kit);
