// The Host's own TUI in a real console window's terminal (ConPTY on Windows). usage: node tui.mjs <base made by probe.mjs> <tools directory>
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
const here = import.meta.dirname, [base, tools] = process.argv.slice(2).map(p => path.resolve(p)), need = createRequire(path.join(tools, 'x.cjs'));
const pty = need('node-pty'), { Terminal } = need('@xterm/headless'), sleep = ms => new Promise(r => setTimeout(r, ms));
const model = spawn(process.execPath, [path.join(here, 'model.mjs'), path.join(base, 'model.jsonl')], { stdio: ['ignore', 'pipe', 'inherit'] });
const port = await new Promise(r => model.stdout.once('data', d => r(String(d).trim())));
const BUN = process.env.BUN ?? 'bun', entry = path.join(base, 'app/node_modules/@animalabs/connectome-host/src/index.ts');
let failed = false;
function open() {
  const term = new Terminal({ cols: 110, rows: 32, allowProposedApi: true });
  const p = pty.spawn(BUN, [entry, path.join(base, 'recipe.json')], { name: 'xterm-256color', cols: 110, rows: 32, cwd: base,
    env: { ...process.env, ANTHROPIC_API_KEY: 'sk-ant-probe', ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + port, DATA_DIR: path.join(base, 'tui'), CI: '', GITHUB_ACTIONS: '' } });
  p.onData(d => term.write(d)); term.onData(d => { try { p.write(d); } catch {} });
  const o = { p, exit: null, screen: () => { const b = term.buffer.active; return Array.from({ length: 32 }, (_, i) => b.getLine(b.viewportY + i)?.translateToString(true) ?? '').join('\n').trimEnd(); },
    async wait(what, ms = 25000) { const until = Date.now() + ms; while (Date.now() < until) { if (what.test(o.screen())) return true; if (o.exit) return false; await sleep(150); } return false; } };
  p.onExit(e => { o.exit = e; }); return o;
}
const say = (name, ok, t) => { failed ||= !ok; console.log(`\n=== ${ok ? 'ok  ' : 'FAIL'} ${name}  exit=${JSON.stringify(t.exit)}\n` + t.screen()); };
let t = open(); await sleep(6000); say('TUI starts', !t.exit && t.screen().length > 50, t);
for (const c of 'word-screen Привіт') { t.p.write(c); await sleep(15); } await sleep(300); t.p.write('\r');
say('TUI answers', await t.wait(/HEARD word-screen/u), t);
t.p.resize(90, 28); await sleep(800);
for (const c of '/quit') { t.p.write(c); await sleep(15); } await sleep(300); t.p.write('\r'); for (let i = 0; i < 60 && !t.exit; i++) await sleep(200);
say('TUI ends on /quit', !!t.exit, t); if (!t.exit) t.p.kill();
t = open(); say('TUI again shows the conversation', await t.wait(/HEARD word-screen/u), t);
for (const c of 'word-again') { t.p.write(c); await sleep(15); } await sleep(300); t.p.write('\r');
say('and goes on with it', await t.wait(/HEARD word-screen word-again/u), t);
t.p.write('\x03'); await sleep(1500); if (!t.exit) t.p.write('\x03'); for (let i = 0; i < 40 && !t.exit; i++) await sleep(200);
say('Ctrl+C ends it', !!t.exit, t); if (!t.exit) t.p.kill();
model.kill(); process.exit(failed ? 1 : 0);
