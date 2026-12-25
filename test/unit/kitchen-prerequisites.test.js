// The prerequisite check and the offer to install (src/kitchen/prerequisites.ts): what is shown, which commands each
// tool gets per system, that nothing runs without a yes, and the refusals (declined, no sudo, sudo refused, checksum
// mismatch, unsupported system). The command runner, the downloads and the machine facts are mocked: nothing is installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { checkPrerequisites, connectorNodeNeed, ensurePrerequisites, fetchVerified, installCommands, listedSha256, planFor, templateNeed, withInstallCommands, zipMember } from '../../dist/kitchen/prerequisites.js';
import { KitchenError } from '../../dist/kitchen/errors.js';
import { privateScratch } from '../kitchen/world.mjs';

const scratch = privateScratch('prerequisites');
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

const UBUNTU = { id: 'ubuntu', versionId: '24.04', name: 'Ubuntu 24.04.5 LTS', arch: 'x64', avx2: true };
const JAMMY = { ...UBUNTU, versionId: '22.04', name: 'Ubuntu 22.04.4 LTS' };
const DEBIAN = { id: 'debian', versionId: '12', name: 'Debian GNU/Linux 12 (bookworm)', arch: 'x64', avx2: false };
const FEDORA = { id: 'fedora', versionId: '41', name: 'Fedora Linux 41', arch: 'x64', avx2: true };
const ARM = { ...UBUNTU, arch: 'arm64' };

const found = (tool, state, extra = {}) => ({ tool, state, required: state !== 'optional', installable: state === 'missing' || state === 'old',
  title: { node: 'Node.js', bun: 'Bun', python: 'Python 3.12', codex: 'Codex CLI' }[tool],
  minimum: { node: '24.14.0', bun: '1.4.4', python: '3.12.0', codex: '0.177.4' }[tool], detail: tool + ' is ' + state,
  ...(tool === 'python' ? { tags: ['cp312'] } : {}), ...extra });
const OK = ['node', 'bun', 'python'].map(tool => found(tool, 'ok', { version: '9.9.9', path: '/usr/bin/' + tool }));

/** A zip with stored or deflated members (what Bun's release zip is: a directory and a deflated executable). */
function makeZip(entries) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, data, deflate = true] of entries) {
    const packed = deflate ? zlib.deflateRawSync(data) : data, file = Buffer.from(name);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(deflate ? 8 : 0, 8);
    head.writeUInt32LE(zlib.crc32(data), 14); head.writeUInt32LE(packed.length, 18); head.writeUInt32LE(data.length, 22); head.writeUInt16LE(file.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(deflate ? 8 : 0, 10);
    central.writeUInt32LE(zlib.crc32(data), 16); central.writeUInt32LE(packed.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(file.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(head, file, packed); centrals.push(central, file);
    offset += head.length + file.length + packed.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

/** Serves `files` (url -> bytes) over the mocked transport; anything else is a 404. Records each URL asked for. */
function transport(files, asked = []) {
  return async url => {
    asked.push(url.href);
    const body = files[url.href];
    return { status: body ? 200 : 404, headers: { get: () => null }, body: body ? (async function* () { yield body; })() : null, async cancel() {} };
  };
}

const BUN = Buffer.from('#!/bin/sh\necho 1.4.4\n');
const BUN_ZIP = makeZip([['bun-linux-x64/', Buffer.alloc(0), false], ['bun-linux-x64/bun', BUN]]);
const NODE_TGZ = Buffer.from('not really a tarball: tar is mocked');
const NODE_BASE = 'https://nodejs.org/dist/v24.14.0/', BUN_BASE = 'https://github.com/oven-sh/bun/releases/download/bun-v1.4.4/';
const FILES = {
  [NODE_BASE + 'SHASUMS256.txt']: Buffer.from('aa'.repeat(32) + '  node-v24.14.0-darwin-arm64.tar.gz\n' + sha(NODE_TGZ) + '  node-v24.14.0-linux-x64.tar.gz\n'),
  [NODE_BASE + 'node-v24.14.0-linux-x64.tar.gz']: NODE_TGZ,
  [BUN_BASE + 'SHASUMS256.txt']: Buffer.from(sha(BUN_ZIP) + '  bun-linux-x64.zip\n' + 'bb'.repeat(32) + '  bun-linux-x64-baseline.zip'),
  [BUN_BASE + 'bun-linux-x64.zip']: BUN_ZIP,
};

/** A UI that records what it shows. `answers` are the ticks for each list of boxes: a list of booleans, or 'as shown'. */
function ui(answers) {
  const shown = [], asked = [];
  const queue = answers ? [...answers] : undefined;
  return { shown, asked, section: t => shown.push('== ' + t), note: t => shown.push(t), plain: t => shown.push(t), success: t => shown.push('OK ' + t), failure: t => shown.push('FAIL ' + t),
    spinner: t => { shown.push('... ' + t); return ok => shown.push((ok ? 'done ' : 'failed ') + t); },
    ...(queue && { interview: {
      async checklist(label, items) { asked.push([label, ...items.map(item => item.label)]); const answer = queue.shift(); return answer === 'as shown' ? items.map(item => item.checked) : answer; },
      async text() { throw new Error('no text'); }, async password() { throw new Error('no password'); }, close() {},
    } }) };
}

/** Seams for ensurePrerequisites: `checks` is what each check returns, in turn; `status` the runner's exit statuses. */
function seams({ checks, platform = UBUNTU, status = () => 0, files = FILES, root = false, sudo } = {}) {
  const ran = [], asked = [];
  const sequence = [...checks];
  const sudoFile = sudo ?? path.join(scratch, 'sudo');
  if (!sudo) fs.writeFileSync(sudoFile, '', { mode: 0o755 });
  return { ran, asked, seams: { platform, root, sudo: sudoFile, tmp: scratch, transport: transport(files, asked),
    check: () => sequence.length > 1 ? sequence.shift() : sequence[0], run: argv => { ran.push([...argv]); return status(argv); } } };
}
const refusal = async (promise, words) => {
  let error;
  try { await promise; } catch (caught) { error = caught; }
  assert.ok(error instanceof KitchenError, String(error));
  assert.equal(error.code, 'E_HOST_PREREQ');
  assert.match(error.detail, words);
  return error;
};

test('plans: official sources per tool on Ubuntu 24.04 x86-64, root-owned under /usr/local, sudo only in the manual lines of a non-root user', () => {
  const dir = '/tmp/k';
  const node = planFor(found('node', 'missing'), UBUNTU, dir, { root: false });
  assert.deepEqual(node.fetch, { url: NODE_BASE + 'node-v24.14.0-linux-x64.tar.gz', sums: NODE_BASE + 'SHASUMS256.txt', file: '/tmp/k/node-v24.14.0-linux-x64.tar.gz' });
  assert.deepEqual(node.commands, [['/usr/bin/tar', '-xzf', '/tmp/k/node-v24.14.0-linux-x64.tar.gz', '-C', '/usr/local', '--strip-components=1', '--no-same-owner',
    '--no-overwrite-dir', 'node-v24.14.0-linux-x64/bin', 'node-v24.14.0-linux-x64/include', 'node-v24.14.0-linux-x64/lib', 'node-v24.14.0-linux-x64/share']]);
  assert.match(node.manual.at(-1), /^sudo \/usr\/bin\/tar -xzf node-v24\.14\.0-linux-x64\.tar\.gz -C \/usr\/local /u);
  assert.ok(node.manual.includes("grep '  node-v24.14.0-linux-x64.tar.gz$' SHASUMS256.txt | sha256sum -c -"));

  const bun = planFor(found('bun', 'old'), UBUNTU, dir, { root: false });
  assert.deepEqual(bun.fetch, { url: BUN_BASE + 'bun-linux-x64.zip', sums: BUN_BASE + 'SHASUMS256.txt', file: '/tmp/k/bun-linux-x64.zip',
    extract: { member: 'bun-linux-x64/bun', to: '/tmp/k/bun' } });
  assert.deepEqual(bun.commands, [['/usr/bin/install', '-D', '-o', 'root', '-g', 'root', '-m', '0755', '/tmp/k/bun', '/usr/local/bin/bun']]);
  assert.equal(planFor(found('bun', 'old'), { ...UBUNTU, avx2: false }, dir, { root: false }).fetch.extract.member, 'bun-linux-x64-baseline/bun');

  const python = planFor(found('python', 'missing'), UBUNTU, dir, { root: true });
  assert.deepEqual(python.commands, [['/usr/bin/apt-get', 'update'], ['/usr/bin/apt-get', 'install', '-y', 'python3.12', 'python3.12-venv']]);
  assert.deepEqual(python.manual, ['/usr/bin/apt-get update', '/usr/bin/apt-get install -y python3.12 python3.12-venv']);

  // Codex: Bun's package manager (no Node), global directory and command under /usr/local, its cache a directory root makes
  // and removes (nothing root-owned is left in the account's scratch).
  const codex = planFor(found('codex', 'missing'), UBUNTU, dir, { root: false, bunPlanned: true });
  const script = 'cache=$(mktemp -d) && /usr/bin/env BUN_INSTALL_GLOBAL_DIR=/usr/local/lib/bun-global BUN_INSTALL_BIN=/usr/local/bin BUN_INSTALL_CACHE_DIR="$cache" ' +
    '/usr/local/bin/bun add -g --no-progress @openai/codex@0.177.4; status=$?; rm -rf "$cache"; exit $status';
  assert.deepEqual(codex.commands, [['/bin/sh', '-c', script]]);
  assert.deepEqual(codex.manual, ["sudo sh -c '" + script + "'"]);
  assert.doesNotMatch(JSON.stringify(codex), /npm install|\/node\b/u);
  const bunDir = fs.mkdtempSync(path.join(scratch, 'bun-'));
  assert.match(planFor(found('codex', 'missing'), UBUNTU, dir, { root: false, dirs: [bunDir] }).instructions, /no root-owned Bun at .*Install Bun first/u);
  fs.writeFileSync(path.join(bunDir, 'bun'), '', { mode: 0o755 });
  assert.ok(planFor(found('codex', 'missing'), UBUNTU, dir, { root: false, dirs: [bunDir] }).commands[0][2].includes(' ' + path.join(bunDir, 'bun') + ' add -g '));
});

test('plans: instructions only on other systems, other architectures, and where the default archive has no Python 3.12', () => {
  for (const platform of [FEDORA, ARM]) for (const tool of ['node', 'bun', 'python', 'codex']) {
    const plan = planFor(found(tool, 'missing'), platform, '/tmp/k', { root: false });
    assert.equal(plan.commands, undefined, tool + ' on ' + platform.name);
    assert.match(plan.instructions, /connectome-kitchen installs prerequisites on Ubuntu and Debian \(x86-64\) only/u);
  }
  assert.match(planFor(found('node', 'missing'), FEDORA, '/tmp/k', { root: false }).instructions, /https:\/\/nodejs\.org\/en\/download/u);
  assert.match(planFor(found('bun', 'missing'), FEDORA, '/tmp/k', { root: false }).instructions, /https:\/\/bun\.com\/docs\/installation/u);
  const jammy = planFor(found('python', 'missing'), JAMMY, '/tmp/k', { root: false });
  assert.match(jammy.instructions, /Python 3\.12 is not in the default package archive of Ubuntu 22\.04\.4 LTS \(it has Python 3\.10\), and connectome-kitchen does not add other package archives/u);
  assert.match(planFor(found('python', 'missing'), DEBIAN, '/tmp/k', { root: false }).instructions, /it has Python 3\.11/u);
  // Node and Bun come from their own release archives, so Debian gets them (Bun's baseline build without AVX2).
  assert.ok(planFor(found('node', 'missing'), DEBIAN, '/tmp/k', { root: false }).commands);
  assert.equal(planFor(found('bun', 'missing'), DEBIAN, '/tmp/k', { root: false }).fetch.extract.member, 'bun-linux-x64-baseline/bun');
});

test('checksums: SHASUMS256.txt lines, zip members checked by size and CRC-32, and a mismatch refused with the file deleted', async () => {
  assert.equal(listedSha256('ab'.repeat(32) + '  a.zip\n' + 'cd'.repeat(32) + ' *b.zip', 'b.zip'), 'cd'.repeat(32));
  assert.equal(listedSha256('ab'.repeat(32) + '  a.zip.asc', 'a.zip'), undefined);
  assert.deepEqual(zipMember(BUN_ZIP, 'bun-linux-x64/bun'), BUN);
  assert.deepEqual(zipMember(makeZip([['x', Buffer.from('stored'), false]]), 'x'), Buffer.from('stored'));
  assert.throws(() => zipMember(BUN_ZIP, 'bun-linux-x64/bunx'), /has no bun-linux-x64\/bunx/u);
  const damaged = Buffer.from(BUN_ZIP); damaged.writeUInt32LE(zlib.crc32(BUN) ^ 1, damaged.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), 0) + 16 + 46 + 14);
  assert.throws(() => zipMember(damaged, 'bun-linux-x64/bun'), /does not match its size or CRC-32/u);

  const dir = fs.mkdtempSync(path.join(scratch, 'fetch-'));
  const good = { url: BUN_BASE + 'bun-linux-x64.zip', sums: BUN_BASE + 'SHASUMS256.txt', file: path.join(dir, 'bun-linux-x64.zip'),
    extract: { member: 'bun-linux-x64/bun', to: path.join(dir, 'bun') } };
  assert.equal(await fetchVerified(good, transport(FILES)), path.join(dir, 'bun'));
  assert.deepEqual(fs.readFileSync(path.join(dir, 'bun')), BUN);
  assert.equal(fs.statSync(path.join(dir, 'bun')).mode & 0o777, 0o755);

  const tampered = { ...FILES, [NODE_BASE + 'node-v24.14.0-linux-x64.tar.gz']: Buffer.from('tampered') };
  const file = path.join(dir, 'node-v24.14.0-linux-x64.tar.gz');
  await refusal(fetchVerified({ url: NODE_BASE + 'node-v24.14.0-linux-x64.tar.gz', sums: NODE_BASE + 'SHASUMS256.txt', file }, transport(tampered)),
    /^checksum mismatch for node-v24\.14\.0-linux-x64\.tar\.gz: .* lists [0-9a-f]{64}, the download is [0-9a-f]{64}; it was deleted and nothing was installed$/u);
  assert.equal(fs.existsSync(file), false);
  await refusal(fetchVerified({ url: BUN_BASE + 'bun-linux-x64-musl.zip', sums: BUN_BASE + 'SHASUMS256.txt', file: path.join(dir, 'musl.zip') }, transport(FILES)),
    /lists no SHA-256 for bun-linux-x64-musl\.zip; nothing was installed/u);
});

test('all found: shown, nothing asked or run', async () => {
  const s = seams({ checks: [OK] }), u = ui([]);
  assert.deepEqual(await ensurePrerequisites({ scope: 'agent' }, u, s.seams), OK);
  assert.deepEqual(s.ran, []);
  assert.deepEqual(u.asked, []);
  assert.match(u.shown.join('\n'), /^✔ Node\.js 9\.9\.9 at \/usr\/bin\/node$/mu);
  assert.match(u.shown.at(-1), /^OK Ready: .*Node\.js 9\.9\.9/u);
  const quiet = ui([]);
  await ensurePrerequisites({ scope: 'agent' }, quiet, s.seams, { quiet: true });
  assert.deepEqual(quiet.shown, [], 'quiet: nothing to say when nothing is missing');
});

test('no terminal: the refusal names each tool and carries the same commands, and nothing runs', async () => {
  const s = seams({ checks: [[found('node', 'ok'), found('bun', 'missing'), found('python', 'old')]] }), u = ui();
  const error = await refusal(ensurePrerequisites({ scope: 'agent' }, u, s.seams), /^something the agent runs on is missing: Bun \(bun is missing\); Python 3\.12 \(python is old\)$/u);
  assert.deepEqual(s.ran, []);
  assert.deepEqual(s.asked, []);
  const lines = error.extra.install_commands;
  assert.ok(lines.includes('sudo /usr/bin/apt-get install -y python3.12 python3.12-venv'), lines.join('\n'));
  assert.ok(lines.includes('curl -fsSLO ' + BUN_BASE + 'bun-linux-x64.zip'));
  assert.ok(lines.includes('sudo /usr/bin/install -D -o root -g root -m 0755 bun-linux-x64/bun /usr/local/bin/bun'));
  assert.ok(lines.indexOf('sudo /usr/bin/apt-get update') < lines.indexOf('curl -fsSLO ' + BUN_BASE + 'bun-linux-x64.zip'), 'Python first, then Bun, Node, Codex');
  assert.deepEqual(error.extra.prerequisites.map(p => p.state), ['ok', 'missing', 'old']);
});

test('nothing ticked: the source of each part is shown, nothing is downloaded or run, and the refusal has the commands', async () => {
  const s = seams({ checks: [[found('node', 'missing'), found('bun', 'ok'), found('python', 'ok')]] }), u = ui([[false]]);
  const error = await refusal(ensurePrerequisites({ scope: 'agent' }, u, s.seams), /^nothing was ticked, so nothing was installed/u);
  assert.deepEqual(s.ran, []);
  assert.deepEqual(s.asked, []);
  assert.deepEqual(u.asked, [['Install', 'Node.js 24.14.0']]);
  assert.match(u.shown.join('\n'), /with your administrator password\. Untick everything to get the commands for an administrator/u);
  assert.ok(error.extra.install_commands.some(line => line.startsWith('sudo /usr/bin/tar -xzf node-v24.14.0-linux-x64.tar.gz')));
  assert.equal(fs.readdirSync(scratch).filter(name => name.startsWith('kitchen-prerequisites-')).length, 0, 'the scratch directory is removed');
});

test('with yes, for a caller that has asked: no question, and the same steps', async () => {
  const s = seams({ checks: [[found('bun', 'missing')], [found('bun', 'ok')]] }), u = ui([]);
  await ensurePrerequisites({ scope: 'agent' }, u, s.seams, { yes: true });
  assert.deepEqual(u.asked, []);
  assert.deepEqual(s.ran.map(argv => argv[1]), ['-v', '/usr/bin/install']);
});

test('install all: sudo -v first, each download checked before its privileged command, then checked again', async () => {
  const missing = [found('node', 'missing'), found('bun', 'old', { version: '1.1.0', path: '/usr/local/bin/bun' }), found('python', 'unusable', { installable: true })];
  const s = seams({ checks: [missing, OK] }), u = ui(['as shown']);
  assert.deepEqual(await ensurePrerequisites({ scope: 'agent' }, u, s.seams), OK);
  const sudo = s.seams.sudo;
  assert.deepEqual(s.ran.map(argv => argv.slice(0, 2)), [[sudo, '-v'], [sudo, '/usr/bin/apt-get'], [sudo, '/usr/bin/apt-get'], [sudo, '/usr/bin/install'], [sudo, '/usr/bin/tar']]);
  assert.deepEqual(s.ran[2], [sudo, '/usr/bin/apt-get', 'install', '-y', 'python3.12', 'python3.12-venv']);
  assert.deepEqual(s.asked, [BUN_BASE + 'SHASUMS256.txt', BUN_BASE + 'bun-linux-x64.zip', NODE_BASE + 'SHASUMS256.txt', NODE_BASE + 'node-v24.14.0-linux-x64.tar.gz']);
  assert.ok(u.shown.includes('done Install Bun 1.4.4'));
  assert.match(u.shown.at(-1), /^OK Ready: /u);
  assert.match(u.shown.join('\n'), /sudo asks for the password of .*\. connectome-kitchen does not see it\./u);
});

test('per tool: only the accepted ones run; what is still missing is refused with its commands', async () => {
  const missing = [found('node', 'ok'), found('bun', 'missing'), found('python', 'missing')];
  const after = [found('node', 'ok'), found('bun', 'ok'), found('python', 'missing')];
  const s = seams({ checks: [missing, after] }), u = ui([[false, true]]);
  const error = await refusal(ensurePrerequisites({ scope: 'agent' }, u, s.seams), /^something is still missing: Python 3\.12/u);
  assert.deepEqual(u.asked, [['Install', 'Python 3.12 with venv', 'Bun 1.4.4']]);
  assert.deepEqual(s.ran.map(argv => argv[1]), ['-v', '/usr/bin/install']);
  assert.deepEqual(error.extra.install_commands, ['# Python 3.12 with venv: the Ubuntu 24.04.5 LTS packages python3.12 and python3.12-venv (apt)',
    'sudo /usr/bin/apt-get update', 'sudo /usr/bin/apt-get install -y python3.12 python3.12-venv']);
});

test('no sudo, or sudo refused: nothing is installed and the commands are left for an administrator', async () => {
  const missing = [found('node', 'ok'), found('bun', 'missing'), found('python', 'ok')];
  const none = seams({ checks: [missing], sudo: path.join(scratch, 'no-sudo') }), u = ui(['as shown']);
  const error = await refusal(ensurePrerequisites({ scope: 'agent' }, u, none.seams), /^sudo is not available \(.*no-sudo\) to install them as root/u);
  assert.deepEqual(none.ran, []);
  assert.deepEqual(none.asked, []);
  assert.ok(error.extra.install_commands.length > 0);
  const refused = seams({ checks: [missing], status: argv => argv[1] === '-v' ? 1 : 0 });
  await refusal(ensurePrerequisites({ scope: 'agent' }, ui(['as shown']), refused.seams), /^sudo did not grant administrator rights/u);
  assert.deepEqual(refused.ran.map(argv => argv[1]), ['-v']);
  assert.deepEqual(refused.asked, []);
});

test('a checksum mismatch stops before the privileged command; a failing command stops the rest', async () => {
  const missing = [found('node', 'missing'), found('bun', 'missing'), found('python', 'ok')];
  const tampered = { ...FILES, [BUN_BASE + 'bun-linux-x64.zip']: makeZip([['bun-linux-x64/bun', Buffer.from('evil')]]) };
  const s = seams({ checks: [missing], files: tampered }), u = ui(['as shown']);
  await refusal(ensurePrerequisites({ scope: 'agent' }, u, s.seams), /^could not install Bun 1\.4\.4: checksum mismatch for bun-linux-x64\.zip/u);
  assert.deepEqual(s.ran.map(argv => argv[1]), ['-v'], 'Bun comes first and did not go in; nothing after it ran');
  assert.ok(u.shown.includes('failed Download Bun 1.4.4 and check its SHA-256'));

  const failing = seams({ checks: [missing], status: argv => argv[1] === '/usr/bin/install' ? 2 : 0 });
  await refusal(ensurePrerequisites({ scope: 'agent' }, ui(['as shown']), failing.seams), /^Bun 1\.4\.4 could not be installed, for the reason above/u);
  assert.deepEqual(failing.ran.map(argv => argv[1]), ['-v', '/usr/bin/install'], 'Node does not run after the failed Bun');
});

test('other systems: no offer, only instructions; as root no sudo is used', async () => {
  const missing = [found('node', 'missing'), found('bun', 'ok'), found('python', 'ok')];
  const fedora = seams({ checks: [missing], platform: FEDORA }), u = ui(['as shown']);
  const error = await refusal(ensurePrerequisites({ scope: 'agent' }, u, fedora.seams), /^connectome-kitchen cannot install what is missing here/u);
  assert.deepEqual(u.asked, []);
  assert.deepEqual(fedora.ran, []);
  assert.match(error.extra.install_commands.join('\n'), /connectome-kitchen installs prerequisites on Ubuntu and Debian \(x86-64\) only; this is Fedora Linux 41 \(x64\)\. Install Node\.js 24\.14\.0 or newer from https:\/\/nodejs\.org\/en\/download/u);
  const jammy = seams({ checks: [[found('node', 'ok'), found('bun', 'ok'), found('python', 'missing')]], platform: JAMMY });
  await refusal(ensurePrerequisites({ scope: 'agent' }, ui(['as shown']), jammy.seams), /cannot install what is missing here/u);

  const root = seams({ checks: [missing, OK], root: true });
  await ensurePrerequisites({ scope: 'system' }, ui(['as shown']), root.seams);
  assert.deepEqual(root.ran.map(argv => argv[0]), ['/usr/bin/tar']);
});

test('Codex: optional until the route needs it; required, it installs with the Bun installed with it (no Node)', async () => {
  const optional = seams({ checks: [[...OK, found('codex', 'optional')]] }), u = ui([]);
  await ensurePrerequisites({ scope: 'agent' }, u, optional.seams);
  assert.deepEqual(u.asked, []);
  assert.ok(!u.shown.some(line => /Codex/u.test(line)), 'what is not needed yet is not mentioned');

  const required = [found('bun', 'missing'), found('python', 'ok'), found('codex', 'missing')];
  const both = seams({ checks: [required, [...OK, found('codex', 'ok')]] });
  await ensurePrerequisites({ scope: 'agent' }, ui(['as shown']), both.seams);
  assert.deepEqual(both.ran.map(argv => argv[1]), ['-v', '/usr/bin/install', '/bin/sh']);
  const add = both.ran.at(-1);
  assert.deepEqual(add.slice(0, 3), [both.seams.sudo, '/bin/sh', '-c']);
  assert.match(add[3], /^cache=\$\(mktemp -d\) && \/usr\/bin\/env BUN_INSTALL_GLOBAL_DIR=\/usr\/local\/lib\/bun-global BUN_INSTALL_BIN=\/usr\/local\/bin BUN_INSTALL_CACHE_DIR="\$cache" \/usr\/local\/bin\/bun add -g --no-progress @openai\/codex@0\.177\.4; status=\$\?; rm -rf "\$cache"; exit \$status$/u);

  // Bun declined, Codex accepted: Codex installs with that Bun, so neither is installed.
  const partial = seams({ checks: [required] }), pu = ui([[false, true]]);
  await refusal(ensurePrerequisites({ scope: 'agent' }, pu, partial.seams), /nothing was ticked/u);
  assert.deepEqual(partial.ran, []);
  assert.ok(pu.shown.some(line => /needs the Bun that was not ticked/u.test(line)));
});

test('the template decides what is checked; Codex is optional until the route is chosen; Node only for the Git form and connectors', () => {
  const template = { pins: { bun: { min_version: '1.4.4' }, python: { min_version: '3.12.0', tags: ['cp312'] } },
    agent: { model_bindings: { codex: { provider: 'openai-codex', models: ['gpt-*'], agent_clis: { codex: { source: 'system', min_version: '0.177.4' } } },
      claude: { provider: 'anthropic', models: ['claude-*'] } } } };
  assert.deepEqual(templateNeed(template, { bun: '/opt/bun', git: '/usr/bin/git' }), { scope: 'agent', bun: '1.4.4',
    python: { min_version: '3.12.0', tags: ['cp312'] }, codex: { min: '0.177.4', required: false }, tools: { bun: '/opt/bun' } });
  assert.equal(templateNeed(template, undefined, false).codex, undefined);
  assert.deepEqual(templateNeed({ pins: { node: { version: '24.14.0', sha256: 'a'.repeat(64) }, bun: { input: 'bun', sha256: 'b'.repeat(64), version: '1.4.4' } }, agent: {} }, {}),
    { scope: 'agent', tools: {} });
  // A prebuilt release with a node pin (older templates) still needs no Node; the Git form's Cook adapter does.
  assert.equal(templateNeed({ ...template, pins: { ...template.pins, node: { min_version: '24.14.0' } } }, {}).node, undefined);
  const git = templateNeed({ ...template, pins: { ...template.pins, node: { min_version: '24.14.0' }, cook: { input: 'cook.bundle' } } }, {});
  assert.equal(git.node, '24.14.0');
  assert.match(git.nodeFor, /Git form runs connectome-kitchen on Node/u);
  // Connectors that run on Node: only the enabled ones the declaration still has, at /usr/local/bin.
  assert.equal(connectorNodeNeed({ externals: { memory: { command: '/x' } } }), undefined);
  assert.equal(connectorNodeNeed({}), undefined);
  assert.deepEqual(connectorNodeNeed({ externals: { telegram: { node: { min_version: '24.14.0' } }, shell: { node: { min_version: '24.15.0' } }, memory: {} } }),
    { scope: 'system', node: '24.15.0', nodeDirs: ['/usr/local/bin'], nodeFor: 'the enabled connectors shell and telegram run on it' });
});

test('detection: the root-owned copy the helper runs, against the minimum; Codex found, old or missing', () => {
  const dir = fs.mkdtempSync(path.join(scratch, 'bin-'));
  const tool = (name, body) => fs.writeFileSync(path.join(dir, name), '#!/bin/sh\n' + body + '\n', { mode: 0o755 });
  const rootOwner = () => ({ uid: 0, mode: 0o755 });
  const check = (need, platform = UBUNTU) => checkPrerequisites(need, platform, { dirs: [dir], owner: rootOwner, kitchenBun: null });
  // Bun is checked first (Kitchen runs on it), then Node.
  let [bun, node] = check({ scope: 'system', node: '24.14.0', bun: '1.4.4' });
  assert.deepEqual([node.state, node.installable, bun.state, bun.installable], ['missing', true, 'missing', true]);
  tool('node', 'echo 22.23.5');
  tool('bun', 'echo 1.4.4');
  [bun, node] = check({ scope: 'system', node: '24.14.0', bun: '1.4.4' });
  assert.deepEqual([node.state, node.version, node.installable, bun.state, bun.version], ['old', '22.23.5', true, 'ok', '1.4.4']);
  tool('node', 'echo 24.15.0');
  [node] = check({ scope: 'agent', node: '24.14.0' });
  assert.deepEqual([node.state, node.version, node.path], ['ok', '24.15.0', path.join(dir, 'node')]);
  const notRoot = checkPrerequisites({ scope: 'system', node: '24.14.0' }, UBUNTU, { dirs: [dir], owner: () => ({ uid: 1000, mode: 0o755 }) })[0];
  assert.deepEqual([notRoot.state, notRoot.installable], ['unusable', false]);
  assert.match(notRoot.detail, /is not root-owned/u);
  // A connector's Node: only the directory its command names counts, and the detail says what needs it.
  const elsewhere = fs.mkdtempSync(path.join(scratch, 'none-'));
  const connector = checkPrerequisites({ scope: 'system', node: '24.14.0', nodeDirs: [elsewhere], nodeFor: 'the enabled connector telegram runs on it' }, UBUNTU,
    { dirs: [dir], owner: rootOwner })[0];
  assert.deepEqual([connector.state, connector.installable], ['missing', true]);
  assert.match(connector.detail, /^Node 24\.14\.0 or newer is needed at .*none-[^/]+\/node, owned by root \(the enabled connector telegram runs on it\); there is none$/u);
  // Kitchen's own Bun: older than the minimum is too old, whatever the root-owned copy is.
  const own = checkPrerequisites({ scope: 'agent', bun: '1.4.4', tools: { bun: path.join(dir, 'bun') } }, UBUNTU,
    { dirs: [dir], owner: rootOwner, kitchenBun: { version: '1.3.0', path: '/opt/old/bun' } })[0];
  assert.equal(own.state, 'old');
  assert.match(own.detail, /^connectome-kitchen runs on Bun 1\.3\.0 at \/opt\/old\/bun, older than 1\.4\.4\. Once a newer Bun is installed, run kitchen-bootstrap\.sh again \(KITCHEN_BUN=<its path>\) with /u);

  const codexDir = fs.mkdtempSync(path.join(scratch, 'codex-'));
  const codex = version => { fs.writeFileSync(path.join(codexDir, 'codex'), '#!/bin/sh\necho codex-cli ' + version + '\n', { mode: 0o755 }); return path.join(codexDir, 'codex'); };
  const codexCheck = (file, required) => checkPrerequisites({ scope: 'agent', codex: { min: '0.177.4', required }, tools: { codex: file } }, UBUNTU, {})[0];
  assert.deepEqual(((f) => [f.state, f.version])(codexCheck(codex('0.180.0'), true)), ['ok', '0.180.0']);
  assert.deepEqual(((f) => [f.state, f.installable])(codexCheck(codex('0.170.0'), true)), ['old', true]);
  assert.equal(codexCheck(path.join(codexDir, 'absent'), true).state, 'missing');
  const optional = codexCheck(path.join(codexDir, 'absent'), false);
  assert.deepEqual([optional.state, optional.required], ['optional', false]);
  assert.match(optional.detail, /^optional: needed only for the local Codex subscription route \(Claude and Gate do not use it\); .*connectome-kitchen checks it again once the route is chosen$/u);
});

test('a refusal from the install checks gains the commands that would fix it', () => {
  const error = new KitchenError('E_HOST_PREREQ', 'Bun 1.4.4 or newer is required to run the Host; there is no executable Bun at /x');
  const out = withInstallCommands(error, { scope: 'agent' }, { platform: UBUNTU, root: false, check: () => [found('node', 'ok'), found('bun', 'missing')] });
  assert.equal(out.detail, error.detail);
  assert.ok(out.extra.install_commands.includes('sudo /usr/bin/install -D -o root -g root -m 0755 bun-linux-x64/bun /usr/local/bin/bun'));
  const other = new KitchenError('E_DECL', 'no');
  assert.equal(withInstallCommands(other, { scope: 'agent' }), other);
  assert.deepEqual(installCommands([found('codex', 'optional')], UBUNTU, false), []);
});

test('detection: Python of another minor version is the 3.12 the wheels need missing; an older one is too old', (t) => {
  const pin = { min_version: '3.12.0', tags: ['cp312'] };
  const check = file => checkPrerequisites({ scope: 'agent', python: pin, tools: { python: file } }, UBUNTU, {})[0];
  for (const [file, state] of [['/usr/bin/python3.13', 'missing'], ['/usr/bin/python3.11', 'old'], ['/usr/bin/python3.12', 'ok']]) {
    if (!fs.existsSync(file)) { t.diagnostic('skipped ' + file + ': not on this machine'); continue; }
    const found = check(file);
    assert.equal(found.state, state, file + ': ' + found.detail);
    assert.equal(found.needs, 'CPython 3.12.x at least 3.12.0, with venv');
    if (state === 'missing') assert.equal(found.path, undefined);
  }
  assert.equal(check(path.join(scratch, 'no-python')).state, 'missing');
});
