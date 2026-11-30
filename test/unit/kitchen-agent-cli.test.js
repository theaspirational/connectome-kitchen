import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { nativeDigest } from '../../dist/kitchen/cli-archive.js';
import { resolveAgentClis } from '../../dist/kitchen/agent-cli.js';
import { CLI_ARCHIVE_LIMIT, CLI_EXECUTABLE_LIMIT, cliInput, CODEX_MEMBER } from '../../dist/kitchen/cli-pins.js';
import { inputPath } from '../../dist/kitchen/inputs.js';
import { sha256 } from '../../dist/kitchen/recipe.js';

const uid = process.geteuid();
const executable = '#!/bin/sh\necho "codex-cli 0.172.0"\n';
const keep = home => path.join(home, 'keep');
const version = '0.172.0';
const tarTrailer = Buffer.alloc(1024);
const scratch = t => {
  // The object reader checks real ancestors, so /tmp is not suitable.
  const home = fs.mkdtempSync(path.join(os.homedir(), '.kitchen-cli-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return { home, paths: { state: path.join(home, 'state') }, user: os.userInfo().username,
    tools: {}, inputs: { dir: path.join(home, 'inputs') }, agent: { provider: 'openai-codex', model: 'gpt-5.4' } };
};
function entry(bytes, { name = CODEX_MEMBER, type = '0', size = bytes.length } = {}) {
  const header = Buffer.alloc(512);
  header.write(name);
  header.write(size.toString(8).padStart(11, '0'), 124);
  header.fill(32, 148, 156);
  header.write(type, 156);
  header.write('ustar\x0000', 257);
  header.write(header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0') + '\0', 148);
  return Buffer.concat([header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512)]);
}
function archive(decl, bytes, size) {
  const pin = { version, sha256: sha256(bytes) };
  const file = inputPath(decl, cliInput('codex', pin));
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  if (!fs.existsSync(file)) {
    const fd = fs.openSync(file, 'wx', 0o400);
    try {
      fs.writeFileSync(fd, bytes);
      if (size !== undefined) fs.ftruncateSync(fd, size);
    } finally { fs.closeSync(fd); }
  }
  return pin;
}
const wrongInput = detail => error => error.code === 'E_INPUT_DIGEST' && detail.test(error.detail);

test('native CLI archive and member limits reject sparse oversized data without reading it', async t => {
  const decl = scratch(t);
  const pin = archive(decl, Buffer.alloc(0), CLI_ARCHIVE_LIMIT + 1);
  await assert.rejects(nativeDigest(decl, 'codex', pin, uid), wrongInput(/archive exceeds the size limit/u));
  const header = entry(Buffer.alloc(0), { size: CLI_EXECUTABLE_LIMIT + 1 });
  const memberPin = archive(decl, gzipSync(header));
  await assert.rejects(nativeDigest(decl, 'codex', memberPin, uid), wrongInput(/executable exceeds the size limit/u));
});

test('native CLI archive reader hashes and writes only the literal regular member, checks the complete stream', async t => {
  const decl = scratch(t);
  const bytes = Buffer.from(executable);
  const target = entry(bytes), aux = entry(Buffer.alloc(129_000, 8), { name: 'package/aux' });
  const gzip = gzipSync(Buffer.concat([aux, target, aux, tarTrailer]));
  const file = path.join(decl.home, 'output');
  const fd = fs.openSync(file, 'wx', 0o600);
  try { assert.equal(await nativeDigest(decl, 'codex', archive(decl, gzip), uid, fd), sha256(bytes)); }
  finally { fs.closeSync(fd); }
  assert.deepEqual(fs.readFileSync(file), bytes);
  for (const bad of [
    gzipSync(Buffer.concat([target, target, tarTrailer])), // duplicate name, after usable bytes
    gzipSync(Buffer.concat([entry(Buffer.alloc(0), { type: '2' }), tarTrailer])), // symlink
    gzipSync(Buffer.concat([entry(Buffer.alloc(0), { name: 'package/metadata', type: 'x' }), target, tarTrailer])),
    gzipSync(Buffer.concat([aux, tarTrailer])), // missing member
    gzipSync(Buffer.concat([target, tarTrailer, Buffer.from('junk')])),
    gzip.subarray(0, gzip.length - 3), // truncated gzip trailer
  ]) await assert.rejects(nativeDigest(decl, 'codex', archive(decl, bad), uid), wrongInput(/exactly one/u));

  const wrongPin = { version, sha256: '0'.repeat(64) };
  const wrong = inputPath(decl, cliInput('codex', wrongPin));
  fs.mkdirSync(path.dirname(wrong), { mode: 0o700 });
  fs.writeFileSync(wrong, gzip, { flag: 'wx', mode: 0o400 });
  await assert.rejects(nativeDigest(decl, 'codex', wrongPin, uid), wrongInput(/archive changed/u));
});

test('auto fallback reports only a short code for each kind of rejected system candidate', async t => {
  const decl = scratch(t);
  const pin = archive(decl, gzipSync(Buffer.concat([entry(Buffer.from(executable)), tarTrailer])));
  decl.agent_clis = { codex: { source: 'auto', min_version: version, pin } };
  const system = path.join(decl.home, 'codex');
  const worldWritable = path.join(decl.home, 'unsafe');
  fs.mkdirSync(worldWritable);
  fs.chmodSync(worldWritable, 0o775);
  const unsafeTool = path.join(worldWritable, 'codex');
  fs.writeFileSync(unsafeTool, executable, { mode: 0o755 });
  const check = async (tool, reason, source = 'pinned') => {
    decl.tools.codex = tool;
    const skips = {};
    const actual = await resolveAgentClis(decl, uid, keep(decl.home), skips);
    assert.equal(actual.codex.source, source);
    assert.equal(actual.codex.sha256, sha256(executable));
    assert.deepEqual(skips, reason ? { codex: reason } : {});
  };
  await check(system, 'not-found');
  await check(unsafeTool, 'ancestors');
  fs.writeFileSync(system, executable, { mode: 0o600 });
  await check(system, 'permissions');
  fs.chmodSync(system, 0o700);
  fs.truncateSync(system, CLI_EXECUTABLE_LIMIT + 1);
  await check(system, 'size');
  fs.writeFileSync(system, '#!/bin/sh\necho dev\n');
  await check(system, 'unparseable-version');
  fs.writeFileSync(system, '#!/bin/sh\necho "codex-cli 0.9.0"\n');
  await check(system, 'below-minimum');
  fs.writeFileSync(system, executable);
  await check(system, undefined, 'system');
});
