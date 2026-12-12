import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync, execFileSync } from 'node:child_process';
import path from 'node:path';
import { hits, policy } from '../../scripts/check-public.mjs';

const RULE_SAMPLES = [
  ['denied identifier', 'examplecorp'],
  ['private path', '/' + 'home' + '/private-account/config'],
  ['IPv4 address', ['192', '0', '2', '1'].join('.')],
  ['IPv6 address', ['2001', 'db8', '', '1'].join(':')],
  ['private hostname', 'worker' + '.internal'],
  ['provider token', 'ghp_' + 'z'.repeat(32)],
  ['API token', 'sk-' + 'z'.repeat(32)],
  ['bot token or private key', '12345678' + ':' + 'z'.repeat(32)],
  ['JWT', 'eyJ' + 'abc.def.ghi'],
  ['secret store path', 'vault' + '/example/credential'],
  ['inventory key', 'ansible_' + 'host'],
  ['literal credential', 'EXAMPLE_' + 'TOKEN: "literal-value"'],
  ['non-public email address', 'person' + '@' + 'company.io'],
  ['unreviewed repository identity', 'https://github.' + 'com/unreviewed/connector.git'],
];
const EMAIL_REVIEW_PROBES = [
  ['@@ -1,2 +1,2 @@', false],
  ['@@decorator', false],
  ['@scope/pkg@^1.2.3', false],
  ['"@types/node@^22.0.0"', false],
  ['"@types/node@^22.0.0", ...', false],
  ['npm install @scope/pkg@^1.2.3', false],
  ['@scope/pkg@1.2.3', false],
  ['"@types/node@22.0.0"', false],
  ['lodash@4.17.21', false],
  ['name@1.0.0@abc123', false],
  ["import x from '@scope/pkg'", false],
  ["'@scope/pkg'", false],
  ['node_modules/@types/node', false],
  ['"node_modules/@types/node": {', false],
  ['resolved "https://registry.yarnpkg.com/@types/node/-/node-22.0.0.tgz#abc123"', false],
  ['@Component({})', false],
  ['a @ b', false],
  ['"@types/node": "^22"', false],
  ['@scope/pkg', false],
  [' @scope/pkg', false],
  ['"@scope/pkg"', false],
  ['/@scope/pkg', false],
  ['(@scope/pkg)', false],
  ['[@scope/pkg]', false],
  ['@1.2.3', false],
  ['@4.17.21', false],
  ['@22.0.0', false],
  ['pkg@1.2.3', false],
  ['x' + '@' + 'test' + '@' + 'gmail.com', true],
  ['x' + '@' + 'test.' + '@' + 'gmail.com', true],
  ['x' + '@' + 'test-' + '@' + 'gmail.com', true],
  ['x' + '@' + 'test.-' + '@' + 'gmail.com', true],
  ['x' + '@' + 'users.noreply.github.com.' + '@' + 'gmail.com', true],
  ['x@test,' + '@gmail.com', false],
  ['x@test:' + '@gmail.com', false],
  ['x@test ' + '@gmail.com', false],
  ['jane.doe' + '@' + 'corp.io', true],
  ['j+tag' + '@' + 'mail.company.co.uk', true],
  ['git' + '@' + 'github.com:org/repo', true],
  ['git' + '@' + 'github.com:anima-research/repo', true],
  ['name' + '@' + 'example.com.evil.io', true],
  ['name' + '@' + 'corp.io.', true],
  ['jane' + '@' + 'corp.xn--p1ai', true],
  ['jane' + '@' + 'xn--80ak6aa92e.xn--p1ai', true],
  ['jane' + '@' + 'corp.xn--fiqs8s', true],
  ['jane' + '@' + 'corp.io-', true],
  ['jane' + '@' + 'corp.io--she said', true],
  ['jane' + '@' + 'corp.io-x', false],
];
const allowed = [
  'example.com',
  'example.net',
  'example.org',
  'a.example.com',
  'a.example.net',
  'a.example.org',
  'deep.a.example.com',
  'EXAMPLE.COM',
  'A.EXAMPLE.NET',
  'invalid',
  'example',
  'test',
  'localhost',
  'example.invalid',
  'EXAMPLE.INVALID',
  'mail.invalid',
  'mail.example',
  'mail.test',
  'mail.localhost',
  'deep.mail.test',
  'MAIL.LOCALHOST',
  'users.noreply.github.com.evil.invalid',
  'users.noreply.github.com',
];
const rejected = [
  'gmail.com',
  'company.io',
  'example.io',
  'example.co',
  'example.dev',
  'example.invalid.attacker.com',
  'notexample.com',
  'badexample.com',
  'example.com.evil.io',
  'example.net.evil.io',
  'example.org.evil.io',
  'badexample.net',
  'badexample.org',
  'notinvalid',
  'nottest',
  'notexample',
  'notlocalhost',
  'mail.test.evil.io',
  'mail.example.evil.io',
  'mail.localhost.evil.io',
  'example.invalid.evil',
  'users.noreply.github.com.evil.io',
  'sub.users.noreply.github.com',
];
const scanner = path.resolve('scripts/check-public.mjs');
function fixture(t) {
  fs.mkdirSync('.cache', { recursive: true });
  const cwd = fs.mkdtempSync('.cache/scan-');
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const write = (name, data) => fs.writeFileSync(path.join(cwd, name), data);
  write('terms', '# policy\nExampleCorp\nagent-zeta\nx.y\n');
  const { CONNECTOME_PUBLIC_DENYLIST, ...env } = process.env;
  const scan = (...args) => spawnSync(process.execPath, [scanner, ...args], { cwd, encoding: 'utf8', env });
  return { cwd, write, scan, active: policy([path.join(cwd, 'terms')]) };
}
test('publication rules on raw input, config context, keys, escapes and denylist boundaries', (t) => {
  const { active } = fixture(t);
  for (const [name, text] of RULE_SAMPLES) {
    const raw = text + (name === 'inventory key' ? ': example' : '');
    assert.ok(hits(raw, '', active).includes(name), name);
    for (const json of [JSON.stringify({ name: text }), JSON.stringify({ [text]: 'safe' })]) {
      const bad = hits(json, 'probe.json', active);
      assert.ok(bad.includes(name) || bad.includes('config scalar syntax'), name);
    }
    for (const kind of ['x', 'u', 'U']) {
      const value = '\\' + kind + '0061';
      assert.ok(hits('name: "' + value + text + '"', 'probe.yaml', active).includes('config scalar syntax'));
    }
  }
  for (const s of ['x.y', 'agent-Zeta', 'examplecorp']) assert.ok(hits(s, '', active).includes('denied identifier'));
  for (const s of ['xay', 'x.yz', 'aexamplecorp']) assert.deepEqual(hits(s, '', active), []);
  for (const text of [
    'name: example',
    'name: example # ok',
    'list: [a, b]',
    "name: 'café'",
    '---\nname: example\n---\nother: safe',
    '"00000000"',
    'https://github.com/anima-research/connectome-cook.git',
  ])
    assert.deepEqual(hits(text, 'probe.yml'), [], text);
  for (const text of [
    'name: |\n  a',
    'name: >-\n  b',
    'owner: !!binary YQ==',
    'loop: &x [*x]',
    '<<: {}',
    'a: 1\na: 2',
    'name: "a\n  b"',
    "name: 'it''s safe'",
    'owner: [',
    'a: b\n  c',
    '? [a]\n: b',
  ])
    assert.ok(hits(text, 'probe.yml').includes('config scalar syntax'), text);
  for (const text of ['{"a":1,"a":2}', '{"a":1,}', '{a: safe}', ''])
    assert.ok(hits(text, 'probe.json').includes('config scalar syntax'));
  for (const ext of ['yml', 'json'])
    assert.ok(hits(JSON.stringify({ ['EXAMPLE_' + 'TOKEN']: 'value' }), 'probe.' + ext).includes('literal credential'));
  const base = 'Setup' + '.local';
  for (const q of ["'", '"', '`']) assert.deepEqual(hits(q + 'bin/Modules/' + base + q), []);
  assert.ok(hits('other/' + base).includes('private hostname'));
});
test('public email exceptions and npm syntax are bounded', () => {
  for (const [text, bad] of [
    ...EMAIL_REVIEW_PROBES,
    ...allowed.map((d) => ['person@' + d, false]),
    ...rejected.map((d) => ['person@' + d, true]),
  ])
    assert.equal(hits(text).includes('non-public email address'), bad, text);
});
test('CLI policy fails closed, redacts matched terms and scans Git metadata and removed blobs', (t) => {
  const { cwd, write, scan } = fixture(t);
  write('safe', 'safe');
  const opts = ['--deny-file', 'terms', '--require-denylist'];
  assert.equal(scan(...opts, 'safe').status, 0);
  assert.equal(scan('--require-denylist', 'safe').status, 2);
  assert.equal(scan('--history-blobs', 'safe').status, 2);
  for (const file of ['missing', 'empty', 'binary']) {
    write('empty', '# comments');
    write('binary', Buffer.from([255]));
    assert.equal(scan('--deny-file', file, '--require-denylist', 'safe').status, 2);
  }
  const git = (...args) =>
    execFileSync('git', args, {
      cwd,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'agent-zeta',
        GIT_AUTHOR_EMAIL: 'author@example.invalid',
        GIT_COMMITTER_NAME: 'agent-zeta',
        GIT_COMMITTER_EMAIL: 'writer@example.invalid',
      },
    });
  git('init', '-q');
  write('old', 'Agent-Zeta');
  git('add', 'old');
  git('commit', '-qm', 'examplecorp');
  git('rm', '-q', 'old');
  git('commit', '-qm', 'remove');
  const result = scan(...opts, '--range', 'HEAD', '--history-blobs', 'safe');
  assert.equal(result.status, 1);
  for (const word of ['author', 'committer', 'message', 'historical blob'])
    assert.ok(result.stderr.includes(word), result.stderr);
  assert.doesNotMatch(result.stderr, /agent-zeta|examplecorp/i);
  write('agent-zeta.yml', 'name: agent-zeta');
  const bad = scan(...opts, 'agent-zeta.yml');
  assert.equal(bad.status, 1);
  assert.doesNotMatch(bad.stderr, /agent-zeta/i);
});
