// Run by Bun. What the Host's own ipc.sock is on Windows, and a start over one that a killed Host left. usage: bun more.mjs <base made by probe.mjs>
import net from 'node:net'; import fs from 'node:fs'; import path from 'node:path'; import { spawn, spawnSync } from 'node:child_process';
const base = path.resolve(process.argv[2]), dir = path.join(base, 'own'), sock = path.join(dir, 'ipc.sock'), sleep = ms => new Promise(r => setTimeout(r, ms));
fs.mkdirSync(dir, { recursive: true });
const entry = path.join(base, 'app/node_modules/@animalabs/connectome-host/src/index.ts');
const start = () => { const child = spawn(process.execPath, [entry, path.join(path.dirname(entry), '../recipes/mock-test.json'), '--headless'], { cwd: base, env: { ...process.env, DATA_DIR: dir }, stdio: 'ignore' }); child.gone = new Promise(r => child.once('exit', (c, s) => r([c, s]))); return child; };
const hello = () => new Promise(r => { const s = net.connect(sock); let got = ''; s.on('connect', () => s.write('{"type":"text","content":"hi from bun"}\n')); s.on('data', d => { got += d; if (got.includes('[Echo]')) { s.end(); r('answered'); } }); s.on('error', e => r('error ' + (e.code ?? e))); setTimeout(() => r('no answer: ' + got.slice(-200)), 8000); });
const seen = () => { const o = {}; for (const f of ['existsSync', 'lstatSync', 'statSync']) try { const v = fs[f](sock); o[f] = v === true || v === false ? v : 'socket ' + v.isSocket(); } catch (e) { o[f] = e.code; } o.listed = fs.readdirSync(dir).includes('ipc.sock'); return JSON.stringify(o); };
for (const round of ['first', 'after a kill']) {
  const child = start(); await sleep(4000);
  console.log(round, '| talk:', await hello(), '| while it runs:', seen());
  child.kill('SIGKILL'); await child.gone; console.log(round, '| after the kill:', seen());
}
console.log(fs.readFileSync(path.join(dir, 'headless.log'), 'utf8').split('\n').filter(l => /socket|error/i.test(l)).join('\n'));
if (process.platform === 'win32') console.log(spawnSync('icacls', [dir], { encoding: 'utf8' }).stdout);
process.exit(0);
