#!/usr/bin/env node
// Synthetic HTTPS fetch (test-only CA injection), TLS controls on the public CLI,
// then the real CLI lifecycle with IP networking removed.
import {offline} from '../test/kitchen/offline.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { assertBundleDropin, bindRecipe, BUNDLE_CLI, git, ROOT, world } from '../test/kitchen/world.mjs';
import { load, mkdir, templateRepository, write } from '../test/kitchen/fetch-world.mjs';
import { download, httpsTransport } from '../dist/kitchen/download.js';
import { readInstanceDeclaration } from '../dist/kitchen/decl.js';

const args = Object.fromEntries(process.argv.slice(2).flatMap((value, i, all) =>
  i % 2 === 0 ? [[value.slice(2), all[i + 1]]] : []));
for (const key of ['scratch', 'evidence']) assert.ok(args[key] && path.isAbsolute(args[key]), 'need --' + key + ' <absolute dir>');
assert.equal(fs.existsSync(args.scratch), false);
mkdir(args.evidence);
const { evidence } = args, node = process.execPath;
const loopback = Object.values(os.networkInterfaces()).flat().find(addr =>
  addr?.internal && addr.family === 'IPv4' && addr.address.startsWith('127.'))?.address;
assert.ok(loopback, 'the test needs an IPv4 loopback interface');
const w = world({ scratch: args.scratch, node, account: os.userInfo().username, cookRepo: args['cook-repo'] ?? null,
  chronicle: args.chronicle ?? null });
bindRecipe(w, false);
const template = templateRepository(w, decl => { decl.pins.bun.url = 'https://fixture.invalid/input/bun'; });
const local = load(w.decl), remote = { ...local, extends: { ...local.extends, source: 'fixture.invalid/mirror.git' } };
const bare = path.join(w.work, 'mirror.git');
git(['clone', '--bare', '--no-hardlinks', template.directory, bare]);
git(['update-server-info'], bare); // static HTTP, forcing the documented shallow → advertised refs fallback
const login = { HOME: w.home, USER: os.userInfo().username, LOGNAME: os.userInfo().username, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' };
const openssl = (...argv) => {
  const run = spawnSync('/usr/bin/openssl', argv, { env: login, cwd: w.work, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
};
openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=Kitchen E2E CA',
  '-keyout', 'ca.key', '-out', 'ca.pem');
openssl('req', '-new', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=' + loopback, '-keyout', 'fixture.key', '-out', 'fixture.csr');
fs.writeFileSync(path.join(w.work, 'extensions'), 'subjectAltName=IP:' + loopback + ',DNS:fixture.invalid\nextendedKeyUsage=serverAuth\n');
openssl('x509', '-req', '-in', 'fixture.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial',
  '-days', '2', '-extfile', 'extensions', '-out', 'fixture.pem');
const ca = path.join(w.work, 'ca.pem');
const certDir = path.join(w.work, 'ca-directory');
mkdir(certDir);
fs.copyFileSync(ca, path.join(certDir, 'ca.pem'));
openssl('rehash', certDir);
const inheritedCA = { GIT_SSL_CAINFO: ca, SSL_CERT_FILE: ca, SSL_CERT_DIR: certDir };
const requests = [];
let connections = 0;
let requireAuth = false, challenges = 0;
const server = https.createServer({ key: fs.readFileSync(path.join(w.work, 'fixture.key')),
  cert: fs.readFileSync(path.join(w.work, 'fixture.pem')) }, (req, res) => {
  requests.push(req.url);
  if (req.url === '/input/bun') return res.end(template.files.bun);
  if (req.url === '/headers-stall') return;
  if (req.url === '/body-stall') { res.write('first'); return; }
  if (req.url === '/trickle') {
    let sent = 1;
    res.write('x');
    const timer = setInterval(() => ++sent === 12 ? res.end('x') : res.write('x'), 100);
    res.once('close', () => clearInterval(timer));
    return;
  }
  if (requireAuth) {
    challenges++;
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="kitchen-loopback"' });
    return res.end();
  }
  const leaf = new URL(req.url, 'https://fixture.invalid').pathname;
  if (!leaf.startsWith('/mirror.git/') || !/^\/mirror\.git\/[A-Za-z0-9/._-]+$/u.test(leaf) || leaf.includes('..')) {
    res.writeHead(404); return res.end();
  }
  try { res.end(fs.readFileSync(path.join(w.work, leaf.slice(1)))); } catch { res.writeHead(404); res.end(); }
});
server.on('connection', () => connections++);
server.listen(0, loopback);
await once(server, 'listening');
const port = server.address().port;
const routeLog = path.join(evidence, 'production-download-route.log');
const gitLog = path.join(evidence, 'production-git-tls.log');
const gitRoute = path.join(w.tools, 'git-tls-route');
fs.writeFileSync(gitRoute, `#!${process.execPath}
const args=process.argv.slice(2).map(arg=>{
  if(!arg.startsWith("https://"))return arg;
  require('node:assert/strict').equal(arg,"https://fixture.invalid/mirror.git");
  return "https://${loopback}:${port}/mirror.git";
});
const p=require('node:child_process').spawnSync('/usr/bin/git',args,{stdio:['inherit','inherit','pipe']});
require('node:fs').appendFileSync(${JSON.stringify(gitLog)},p.stderr);
process.exitCode=p.status??1;
`, { mode: 0o700 });
const cli = BUNDLE_CLI;
const summary = [];
async function run(label, words, extraEnv = {}, expected) {
  const child = spawn(words[0], words.slice(1), { env: { ...login, ...extraEnv }, cwd: w.home, stdio: ['ignore', 'pipe', 'pipe'],
    signal: AbortSignal.timeout(120_000) });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const [status] = await once(child, 'close');
  const receipt = JSON.parse(stdout);
  const row = { label, status, error_code: receipt.core.error_code ?? null, msg: receipt.core.msg ?? null };
  summary.push(row);
  console.log(JSON.stringify(row));
  write(path.join(evidence, label + '.json'), receipt);
  assert.equal(receipt.core.error_code, expected, stdout + stderr);
  assert.equal(status, expected === 'E_CONTRACT' ? 2 : expected ? 1 : 0, stdout + stderr);
  return receipt.core;
}
const fetchArg = ['fetch', '--decl', w.decl];
try {
  write(w.decl, { ...remote, tools: { ...remote.tools, git: gitRoute } });
  await run('git-production-trust-refusal', [node, cli, ...fetchArg], inheritedCA, 'E_TEMPLATE');
  assert.match(fs.readFileSync(gitLog, 'utf8'), /certificate (?:verification failed|problem)/iu);
  assert.equal(fs.existsSync(w.inputs), false);
  for (const [key, value] of [['NODE_EXTRA_CA_CERTS', ca], ['NODE_OPTIONS', '--use-system-ca'], ['NODE_USE_ENV_PROXY', '1']]) {
    await run('entry-' + key, [node, cli, ...fetchArg], { [key]: value }, 'E_CONTRACT');
    assert.equal(fs.existsSync(w.inputs), false);
  }

  write(w.decl, local); // Git succeeds locally: TLS refusal has to be in the production download.
  const beforeDownload = connections;
  const trustRefusal = await run('download-production-trust-refusal', [node, '--require', path.join(ROOT, 'test/kitchen/fetch-tls-route.cjs'),
    cli, ...fetchArg], { ...inheritedCA, KITCHEN_TEST_MIRROR_HOST: loopback, KITCHEN_TEST_MIRROR_PORT: String(port), KITCHEN_TEST_ROUTE_LOG: routeLog }, 'E_FETCH');
  assert.match(trustRefusal.msg, /^bun: TLS peer verification failed$/u);
  assert.ok(connections > beforeDownload);
  assert.match(fs.readFileSync(routeLog, 'utf8'), /CA option absent/u);
  assert.equal(fs.existsSync(w.inputs), false);
  assert.equal(fs.existsSync(w.root), false);
  assert.deepEqual(requests, [], 'no production control got as far as HTTP');

  write(w.decl, remote);
  const driver = path.join(ROOT, 'test/kitchen/fetch-https-driver.mjs');
  const mirror = [node, driver, ca, loopback, String(port)];
  // F2: compel Git to ask for credentials. A real Git control with caller config intact must
  // run BOTH canaries, or the negative control below would not detect a regression.
  const helper = path.join(w.tools, 'credential-helper'), askpass = path.join(w.tools, 'askpass');
  for (const file of [helper, askpass]) fs.writeFileSync(file, '#!/bin/sh\nprintf hit >"$0.hit"\nexit 1\n', { mode: 0o700 });
  const config = path.join(w.home, '.gitconfig');
  fs.writeFileSync(config, '[credential]\n\thelper = ' + helper + '\n[core]\n\taskPass = ' + askpass + '\n');
  const authEnv = { GIT_ASKPASS: askpass, GIT_TERMINAL_PROMPT: '0' };
  requireAuth = true;
  const control = spawn('/usr/bin/git', ['-c', 'http.sslCAInfo=' + ca, 'ls-remote', 'https://' + loopback + ':' + port + '/mirror.git'],
    { env: { ...login, ...authEnv }, stdio: 'ignore', signal: AbortSignal.timeout(15_000) });
  assert.deepEqual(await once(control, 'close'), [128, null]);
  assert.ok(challenges > 0);
  for (const file of [helper, askpass]) {
    assert.equal(fs.readFileSync(file + '.hit', 'utf8'), 'hit');
    fs.unlinkSync(file + '.hit');
  }
  const before401 = challenges;
  const auth = await run('git-401-no-credentials', [...mirror, ...fetchArg], authEnv, 'E_TEMPLATE');
  assert.ok(challenges > before401, 'isolated Git actually received a 401');
  assert.equal(auth.changed, false);
  for (const file of [helper, askpass]) assert.equal(fs.existsSync(file + '.hit'), false);
  assert.equal(fs.existsSync(w.inputs), false);
  assert.equal(fs.existsSync(w.root), false);
  write(path.join(evidence, 'credential-canaries.json'), {
    control: { helper: true, askpass: true, http401: before401 },
    kitchen: { helper: false, askpass: false, http401: challenges - before401 },
  });
  fs.unlinkSync(config);
  requireAuth = false;

  // C22: all Git isolation rules and public source parsing stay on. Only address and CA
  // are injected by the driver so that a DNS-form template source can use this listener.
  const starter = path.join(w.home, 'mirror-agent.yaml');
  const created = await run('new-https-form-source', [...mirror, 'new', 'mirror-agent', '--from', remote.extends.source, '--out', starter]);
  assert.deepEqual(readInstanceDeclaration(fs.readFileSync(starter, 'utf8').replace('EDIT-ME', 'fixture@example.invalid')).extends, remote.extends);
  assert.deepEqual(created.template, { ...remote.extends, bytes_verified: true, commit_observed: 'not observed' });
  assert.match(created.warning, /Trust on first use/u);
  assert.equal(fs.existsSync(w.inputs), false);
  assert.equal(fs.existsSync(w.root), false);

  // F1: a scaled former 600ms total cap would kill this ~1100ms transfer.
  // The same transport factory used in production also refuses true stalls.
  const limits = { connectMs: 600, idleMs: 600 };
  const transport = httpsTransport(limits, fs.readFileSync(ca));
  const get = async pathname => {
    const chunks = [];
    for await (const chunk of download('https://' + loopback + ':' + port + pathname, 'loopback', transport)) chunks.push(chunk);
    return Buffer.concat(chunks).toString();
  };
  const begin = performance.now();
  assert.equal(await get('/trickle'), 'x'.repeat(12));
  const elapsed = performance.now() - begin;
  assert.ok(elapsed > limits.idleMs, 'trickle outlasts scaled old total cap');
  for (const route of ['/headers-stall', '/body-stall']) await assert.rejects(get(route), { code: 'E_FETCH' });
  const sockets = new Set();
  const acceptButNeverTLS = net.createServer(socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
  acceptButNeverTLS.listen(0, loopback);
  await once(acceptButNeverTLS, 'listening');
  try {
    await assert.rejects(transport(new URL('https://' + loopback + ':' + acceptButNeverTLS.address().port)), /connection timed out/u);
  } finally {
    for (const socket of sockets) socket.destroy();
    acceptButNeverTLS.close();
    await once(acceptButNeverTLS, 'close');
  }
  write(path.join(evidence, 'https-timeouts.json'), { limits, elapsed, trickleBytes: 12, stalled: ['TLS connect', 'headers', 'body'] });

  const fetched = await run('fetch-loopback', [...mirror, ...fetchArg]);
  assert.equal(fetched.template.source, remote.extends.source);
  assert.match(fetched.template.commit_observed, /^fetch receipt /u);
  assert.ok(requests.some(url => url.startsWith('/mirror.git/info/refs')));
  assert.ok(requests.some(url => url.startsWith('/mirror.git/objects/')));
  assert.ok(requests.includes('/input/bun'));
  const checked = spawnSync('/usr/bin/sha256sum', ['-c', 'SHA256SUMS'], { env: login, cwd: w.inputs, encoding: 'utf8' });
  assert.equal(checked.status, 0, checked.stdout + checked.stderr);
  fs.writeFileSync(path.join(evidence, 'sha256sum.log'), checked.stdout);
} finally {
  server.close();
  await once(server, 'close');
}

const probes = [['--net'], ['--map-current-user', '--net']].map(flags => {
  const r = spawnSync('/usr/bin/unshare', [...flags, '--', '/usr/bin/true'], { env: login, encoding: 'utf8' });
  return { flags, status: r.status, stderr: r.stderr };
});
const ns = probes.find(result => result.status === 0);
const prefix = ns ? ['/usr/bin/unshare', ...ns.flags, '--'] : offline;
const isolation = ns ? 'network namespace' : 'inherited seccomp: AF_UNIX only, io_uring_setup denied';
write(path.join(evidence, 'network-isolation.json'), { isolation, probes, prefix, requests });
for (const op of ['plan', 'prepare', 'verify', 'start', 'readback']) {
  if (op === 'readback') {
    const stop = spawnSync(prefix[0], [...prefix.slice(1), path.join(w.tools, 'systemctl'), '--user', 'stop', w.unit], { env: login, encoding: 'utf8' });
    assert.equal(stop.status, 0, stop.stderr);
  }
  const core = await run(op, [...prefix, node, cli, op, '--decl', w.decl]);
  assert.match(core.template.commit_observed, /^fetch receipt /u);
  if (op === 'start') assertBundleDropin(core.local_check.file);
}
write(path.join(evidence, 'summary.json'), { ok: true, isolation, requests, steps: summary });
console.log(JSON.stringify({ ok: true, isolation, listener: 'IPv4 loopback only' }));
