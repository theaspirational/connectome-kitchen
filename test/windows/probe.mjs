// What the unmodified npm Host does on this machine. usage: node probe.mjs <base directory>; BUN and HOST_SPEC may be set.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
const here = import.meta.dirname, win = process.platform === 'win32', BUN = process.env.BUN ?? 'bun';
const base = path.resolve(process.argv[2]), rows = [], sleep = ms => new Promise(r => setTimeout(r, ms));
fs.mkdirSync(base, { recursive: true });
const only = process.env.ONLY?.split(',');
const tail = (s, n = 2500) => s.length > n ? '…' + s.slice(-n) : s;
async function step(name, run) {
  if (only && !only.includes(name.split(' ')[0])) return;
  const t = Date.now(); let ok = true, note = '';
  try { note = String(await run() ?? ''); } catch (e) { ok = false; note = e?.stack?.slice(0, 1500) ?? String(e); if (e.more) note += '\n--- output\n' + tail(e.more); }
  rows.push([ok ? 'ok' : 'FAIL', name, ((Date.now() - t) / 1000).toFixed(1) + 's']);
  console.log(`\n=== ${ok ? 'ok  ' : 'FAIL'} ${name} (${((Date.now() - t) / 1000).toFixed(1)}s)\n${note}`);
}
const fail = (message, more) => { const e = new Error(message); e.more = more; throw e; };
function run(cmd, args, { cwd = base, env = {}, input = '', until, ms = 60000 } = {}) {
  return new Promise(resolve => {
    const child = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let out = '', done = false, cut = false;
    const end = code => { if (done) return; done = true; clearTimeout(timer); resolve({ code, out, cut, child }); };
    const kill = () => { cut = true; win ? spawnSync('taskkill', ['/F', '/T', '/PID', String(child.pid)]) : child.kill('SIGKILL'); };
    const timer = setTimeout(kill, ms);
    for (const s of [child.stdout, child.stderr]) s.setEncoding('utf8').on('data', d => { out += d; if (until && out.includes(until)) setTimeout(kill, 1500); });
    child.on('error', e => { out += e; end(-1); }); child.on('close', end);
    child.stdin.on('error', () => {}); child.stdin.end(input);
  });
}
const model = spawn(process.execPath, [path.join(here, 'model.mjs'), path.join(base, 'model.jsonl')], { stdio: ['ignore', 'pipe', 'inherit'] });
const port = await new Promise(r => model.stdout.once('data', d => r(String(d).trim())));
const modelLog = () => fs.readFileSync(path.join(base, 'model.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
const ENV = { ANTHROPIC_API_KEY: 'sk-ant-probe', ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + port, FORCE_COLOR: '0', NO_COLOR: '1' };

const app = path.join(base, 'app'), host = path.join(app, 'node_modules', '@animalabs', 'connectome-host'), entry = path.join(host, 'src', 'index.ts');
const notes = path.join(base, 'notes'), recipe = path.join(base, 'recipe.json');
fs.mkdirSync(app, { recursive: true }); fs.mkdirSync(notes, { recursive: true });
fs.writeFileSync(path.join(notes, 'plan.md'), 'line one\r\nline two\r\n');
fs.writeFileSync(recipe, JSON.stringify({ name: 'Probe', agent: { name: 'agent', provider: 'anthropic', model: 'claude-opus-4-6', systemPrompt: 'Probe.' },
  mcpServers: { probe: { command: process.execPath, args: [path.join(here, 'shell-server.mjs')] } },
  modules: { subagents: false, lessons: false, retrieval: false, wake: false, workspace: { mounts: [{ name: 'notes', path: notes, mode: 'read-write' }] }, webui: { host: '127.0.0.1', port: 7391 } } }, null, 1));
const piped = (data, input, until = '[batch] webui stays up') => run(BUN, [entry, recipe, '--no-tui'], { env: { ...ENV, DATA_DIR: path.join(base, data) }, input, until, ms: 90000 });

console.log(JSON.stringify({ platform: process.platform, arch: process.arch, release: os.release(), node: process.version, bun: spawnSync(BUN, ['--version'], { encoding: 'utf8' }).stdout?.trim(), base }));
await step('install with bun', async () => {
  fs.writeFileSync(path.join(app, 'package.json'), '{"private":true}');
  const r = await run(BUN, ['add', '--ignore-scripts', process.env.HOST_SPEC ?? '@animalabs/connectome-host@0.33.0'], { cwd: app, ms: 240000 });
  if (r.code !== 0) fail('bun add: ' + r.code, r.out);
  return tail(r.out, 400) + fs.readdirSync(path.join(app, 'node_modules', '@opentui'));
});
// A build of chronicle to try in place of the published one.
const own = dir => { if (process.env.CHRONICLE) for (const f of fs.readdirSync(process.env.CHRONICLE)) if (f.endsWith('.node')) fs.copyFileSync(path.join(process.env.CHRONICLE, f), path.join(dir, 'node_modules/@animalabs/chronicle', f)); };
own(app);
await step('chronicle loads', async () => {
  const r = await run(BUN, ['-e', 'const c=require("@animalabs/chronicle");console.log(Object.keys(c).join(" "))'], { cwd: app });
  if (r.code !== 0) fail('exit ' + r.code, r.out); return r.out;
});
await step('piped: two messages and a command', async () => {
  const c = win ? 'Get-Location | Out-Null; Write-Output "sum $(40+2) Привіт"' : 'echo "sum $((40+2)) Привіт"';
  const r = await piped('data', 'word-alpha\nCALL run ' + JSON.stringify({ command: c }) + '\n');
  if (!/HEARD word-alpha/u.test(r.out) || !/RESULT exit 0: sum 42 Привіт/u.test(r.out)) fail('no answer', r.out);
  return tail(r.out, 1800);
});
await step('piped again: the conversation is kept', async () => {
  const r = await piped('data', 'word-beta\n');
  if (!/HEARD word-alpha word-beta/u.test(r.out)) fail('forgot', r.out);
  return tail(r.out, 800);
});
await step('workspace: read, write, edit a file', async () => {
  const names = modelLog().at(-1).tools; const out = ['tools: ' + names.join(' ')];
  for (const [tool, input] of [['workspace--ls', {}], ['workspace--read', { path: 'notes/plan.md' }], ['workspace--write', { path: 'notes/sub/new.md', content: 'made here\n' }], ['workspace--edit', { path: 'notes/plan.md', oldString: 'line two', newString: 'line 2', old_string: 'line two', new_string: 'line 2' }], ['workspace--materialize', {}]]) {
    const r = await piped('data', 'CALL ' + tool + ' ' + JSON.stringify(input) + '\n'); out.push(tool + ' -> ' + (/(RESULT|NO TOOL)[^\n]*/u.exec(r.out)?.[0] ?? 'NOTHING ' + tail(r.out)).slice(0, 700));
  }
  const disk = fs.readFileSync(path.join(notes, 'plan.md'), 'utf8');
  if (disk !== 'line one\r\nline 2\r\n' || !fs.existsSync(path.join(notes, 'sub/new.md'))) fail('not on disk: ' + JSON.stringify(disk), out.join('\n'));
  out.push('on disk: ' + JSON.stringify([fs.readFileSync(path.join(notes, 'plan.md'), 'utf8'), fs.existsSync(path.join(notes, 'sub/new.md'))]));
  return out.join('\n');
});
function headless(data, extra = []) {
  const dir = path.join(base, data); fs.mkdirSync(dir, { recursive: true });
  const err = fs.openSync(path.join(dir, 'startup.log'), 'a');
  const child = spawn(BUN, [entry, recipe, '--headless', ...extra], { cwd: base, env: { ...process.env, ...ENV, DATA_DIR: dir }, stdio: ['ignore', err, err], windowsHide: true });
  child.gone = new Promise(r => child.once('exit', (code, signal) => r({ code, signal })));
  child.logs = () => ['startup.log', 'headless.log'].map(f => { try { return '## ' + f + '\n' + tail(fs.readFileSync(path.join(dir, f), 'utf8'), 1800); } catch (e) { return f + ': ' + e.code; } }).join('\n');
  return child;
}
async function talk(address, words, child, ms = 30000) {
  const until = Date.now() + ms; let last;
  for (;;) {
    if (Date.now() > until) fail('cannot connect to ' + address + ': ' + last, child.logs());
    const s = net.connect(address); const ok = await new Promise(r => { s.once('connect', () => r(true)); s.once('error', e => { last = e.code ?? e; r(false); }); });
    if (!ok) { await sleep(400); continue; }
    let got = ''; s.setEncoding('utf8').on('data', d => got += d); s.on('error', () => {});
    s.write(JSON.stringify({ type: 'subscribe', events: ['*'] }) + '\n' + JSON.stringify({ type: 'text', content: words }) + '\n');
    while (!/"HEARD[^"]*/u.test(got) && Date.now() < until) await sleep(200);
    return { s, heard: /HEARD[^"\\]*/u.exec(got)?.[0], got };
  }
}
const gone = (child, ms) => Promise.race([child.gone, sleep(ms).then(() => null)]);
const end = child => { if (child.exitCode === null) win ? spawnSync('taskkill', ['/F', '/T', '/PID', String(child.pid)]) : child.kill('SIGKILL'); };
await step('headless: its own ipc.sock, talked to from Node', async () => {
  const child = headless('hl'); try {
    const t = await talk(path.join(base, 'hl', 'ipc.sock'), 'word-one', child, 25000); return t.heard + '\n' + child.logs(); } finally { end(child); await gone(child, 5000); }
});
const pipe = win ? '\\\\.\\pipe\\connectome-probe-' + process.pid : path.join(base, 'p.sock');
await step('headless: a pipe by --socket-path, message, web page, stop by "shutdown"', async () => {
  const child = headless('hp', ['--socket-path', pipe]); try {
    const t = await talk(pipe, 'word-one', child);
    const health = await fetch('http://127.0.0.1:7391/healthz').then(async r => r.status + ' ' + (await r.text()).slice(0, 200), String);
    const page = await fetch('http://127.0.0.1:7391/').then(async r => r.status + ' ' + (await r.text()).length + ' bytes', String);
    t.s.write('{"type":"shutdown"}\n'); const g = await gone(child, 15000);
    if (!t.heard || !g) fail('heard ' + t.heard + ', gone ' + JSON.stringify(g), child.logs());
    return [t.heard, 'healthz ' + health, 'page ' + page, 'exit ' + JSON.stringify(g), 'left: ' + fs.readdirSync(path.join(base, 'hp')), child.logs()].join('\n'); } finally { end(child); }
});
await step('headless: ended at once by the system, then started again', async () => {
  const a = headless('hp', ['--socket-path', pipe]); let t;
  try { t = await talk(pipe, 'word-two', a); } finally { a.kill('SIGTERM'); }
  const g = await gone(a, 15000); if (!g) end(a);
  const b = headless('hp', ['--socket-path', pipe]);
  try { const u = await talk(pipe, 'word-three', b); u.s.write('{"type":"shutdown"}\n'); await gone(b, 15000);
    if (!/word-one word-two word-three/u.test(u.heard)) fail('heard ' + u.heard, b.logs()); return 'first ended ' + JSON.stringify(g) + '; ' + u.heard; } finally { end(b); }
});
await step('the connectome command', async () => {
  const cli = path.join(host, 'src', 'cli', 'connectome.ts'), out = [];
  for (const args of [['--help'], [], ['doctor'], ['service', 'install', '--help'], ['service', 'install'], ['setup', 'discord']]) {
    const r = await run(BUN, [cli, ...args], { cwd: path.join(base, 'app'), env: ENV, ms: 25000 }); out.push('$ connectome ' + args.join(' ') + ' -> ' + r.code + (r.cut ? ' (cut)' : '') + '\n' + r.out.slice(0, 900));
  }
  return out.join('\n');
});
await step('a home with a space and Cyrillic letters', async () => {
  const odd = path.join(base, 'Василь П'), dir = path.join(odd, 'app'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'package.json'), '{"private":true}');
  const i = await run(BUN, ['add', '--ignore-scripts', process.env.HOST_SPEC ?? '@animalabs/connectome-host@0.33.0'], { cwd: dir, ms: 240000 }); if (i.code !== 0) fail('install', i.out); own(dir);
  const r = await run(BUN, [path.join(dir, 'node_modules/@animalabs/connectome-host/src/index.ts'), recipe, '--no-tui'], { env: { ...ENV, DATA_DIR: path.join(odd, 'data') }, input: 'word-odd\n', until: '[batch] webui stays up', ms: 60000 });
  if (!/HEARD word-odd/u.test(r.out)) fail('no answer', r.out); return 'ok';
});
await step('bash as the Host\'s setup tool starts it', async () => { const r = await run('bash', ['-c', 'uname -a; command -v bash'], {}); return r.code + ' ' + r.out; });
model.kill();
console.log('\n' + rows.map(r => r.join('  ')).join('\n'));
process.exit(0);
