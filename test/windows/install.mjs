// The installation as a person does it, in a real console, against a stand-in model.
// usage: node install.mjs <folder made by seal.py> <tools with node-pty and @xterm/headless> <powershell.exe or pwsh.exe> <folder for the install>
// On another system the third word is a script that stands for the installed `connectome` (a dry run of the questions and the chat).
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const [dist, tools, shell, root] = process.argv.slice(2).map((p, i) => i === 2 ? p : path.resolve(p)), win = process.platform === 'win32';
const need = createRequire(path.join(tools, 'x.cjs')), pty = need('node-pty'), { Terminal } = need('@xterm/headless');
const sleep = ms => new Promise(r => setTimeout(r, ms)), log = path.join(tools, 'model-' + process.pid + '.jsonl');
const model = spawn(process.execPath, [path.join(import.meta.dirname, 'model.mjs'), log], { stdio: ['ignore', 'pipe', 'inherit'] });
const port = await new Promise(r => model.stdout.once('data', d => r(String(d).trim())));
const newer = dist + '2'; let served = dist;
const site = http.createServer((q, s) => { const f = path.join(served, decodeURIComponent(q.url)); if (!fs.existsSync(f)) { s.writeHead(404); return s.end(); } s.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }); s.end(fs.readFileSync(f)); });
await new Promise(r => site.listen(0, '127.0.0.1', r)); const from = 'http://127.0.0.1:' + site.address().port;
// As on a person's own machine: no runner variables. PATH stays, for PowerShell itself.
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CI|GITHUB_|RUNNER_|ACTIONS_|BUN|npm_|NODE)/iu.test(k))), CONNECTOME_DIR: root, CONNECTOME_FROM: from, CONNECTOME_ENDPOINT: 'http://127.0.0.1:' + port };
const git = process.env.TEST_GIT ?? ''; // the answer to give where the computer has no Git: y or n
const KEY = 'sk-ant-probe-0123456789-abcdefgh', results = [];
function open(file, args, extra = {}) {
  const term = new Terminal({ cols: 120, rows: 40, scrollback: 2000, allowProposedApi: true }), p = pty.spawn(file, args, { name: 'xterm-256color', cols: 120, rows: 40, cwd: path.dirname(root), env: { ...env, ...extra } });
  let raw = ''; p.onData(d => { raw += d; term.write(d); }); term.onData(d => { try { p.write(d); } catch {} });
  const all = () => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) ?? '') + '\n'; return s.replace(/\n+$/u, ''); };
  const o = { p, exit: null, all, raw: () => raw, type: async t => { for (const c of t) { p.write(c); await sleep(12); } await sleep(150); p.write('\r'); },
    see: async (what, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (what.test(all())) return; if (o.exit) break; await sleep(100); } throw new Error('did not see ' + what + (o.exit ? ' (ended ' + JSON.stringify(o.exit) + ')' : '')); },
    end: async ms => { const end = Date.now() + ms; while (!o.exit && Date.now() < end) await sleep(100); if (!o.exit) throw new Error('did not end'); return o.exit.exitCode; } };
  p.onExit(e => { o.exit = e; }); return o;
}
let shown;
async function step(name, run) { const t = Date.now(); let error; try { await run(); } catch (e) { error = e; } if (error && results.length === 0) { console.log(error.stack + '\n' + shown?.all()); process.exit(1); }
  results.push([error ? 'FAIL' : 'ok', name, ((Date.now() - t) / 1000).toFixed(1) + 's']);
  console.log('\n=== ' + results.at(-1).join('  ') + (error ? '\n' + error.stack : '') + '\n' + (shown?.all().split('\n').slice(-45).join('\n') ?? '')); if (error) { try { shown?.p.kill(); } catch {} } }
const connectome = (...words) => win ? open(process.env.ComSpec, '/d /s /c ""' + path.join(root, '.program', 'bin', 'connectome.cmd') + '" ' + words.join(' ') + '"') : open('bash', [shell, ...words]);
const must = (ok, what) => { if (!ok) throw new Error(what); };

await step('one line installs, asks and opens the chat', async () => {
  const t = Date.now(); shown = win ? open(shell, ['-c', 'irm ' + from + '/install.ps1 | iex']) : connectome('install');
  if (win && git) { await shown.see(/has no Git[\s\S]*Install Git for Windows[^\n]*\[Y\/n\]/u, 30_000); await shown.type(git); await shown.see(git === 'y' ? /git version 2\.\d+\S*\.windows\S* is installed/u : /Going on without Git/u, 200_000); }
  await shown.see(/Which model[\s\S]*Number \[1\]:/u, 400_000); console.log('from the line to the first question: ' + ((Date.now() - t) / 1000).toFixed(0) + 's');
  await shown.type('9'); await shown.see(/Type a number from 1/u, 5000); await shown.type('2');
  await shown.see(/The model \[claude/u, 5000); await shown.type('no such!'); await shown.see(/A model is named like/u, 5000); await shown.type('');
  await shown.see(/Paste the key/u, 5000); await shown.type('nonsense'); await shown.see(/does not look like/u, 5000); await shown.type(KEY);
  await shown.see(/Allow that\?/u, 5000); await shown.type('y'); await shown.see(/agent is ready in/u, 20_000);
  must(!shown.raw().includes('probe-0123'), 'the key was on the screen');
  if (!win) { await shown.end(5000); shown = connectome('chat'); }
  await shown.see(/Type a message/u, 60_000);
});
await step('it answers, runs a command, and keeps files', async () => {
  await shown.type('word-first'); await shown.see(/HEARD word-first/u, 30_000);
  await shown.type('CALL powershell--run {"command":"Write-Output (6*7); Write-Output \'Привіт, світе\'; whoami"}'); await shown.see(win ? /RESULT exit code 0[\s\S]*42[\s\S]*Привіт, світе/u : /RESULT/u, 40_000);
  if (win) { await shown.type('CALL powershell--run {"command":"cmd /c \\"echo bad 1>&2 & exit 3\\""}'); await shown.see(/RESULT exit code 3[\s\S]*bad/u, 40_000);
    await shown.type('CALL powershell--run {"command":"Get-Item C:\\\\no-such-thing"}'); await shown.see(/RESULT exit code 1[\s\S]*no-such-thing/u, 40_000);
    await shown.type('CALL powershell--run {"command":"ping -n 60 127.0.0.1","seconds":3}'); await shown.see(/RESULT ended after 3 seconds/u, 40_000); }
});
if (win && git === 'y') await step('the agent has the Git that was installed', async () => { await shown.type('CALL powershell--run {"command":"git --version"}'); await shown.see(/RESULT exit code 0[\s\S]*git version 2\./u, 40_000); });
await step('a second window is refused', async () => { const first = shown, second = connectome('chat'); shown = second; try { await second.see(/open in another window/u, 15_000); must(await second.end(5000) === 1, 'exit code'); } finally { shown = first; } });
await step('/quit ends it', async () => { await shown.type('/quit'); await shown.see(/agent is closed/u, 20_000); await shown.end(10_000); });
await step('opened again, it remembers', async () => { shown = connectome('chat', 'agent'); await shown.see(/Type a message/u, 40_000); await shown.type('word-second'); await shown.see(/HEARD word-first word-second/u, 30_000); });
await step('Ctrl+C ends it', async () => { shown.p.write('\x03'); await sleep(1500); if (!shown.exit) shown.p.write('\x03'); must(await shown.end(20_000) === 0, 'exit code ' + shown.exit?.exitCode); });
await step('a window closed on it loses nothing', async () => { shown = connectome('chat'); await shown.see(/Type a message/u, 40_000); await shown.type('word-third'); await shown.see(/word-second word-third/u, 30_000); shown.p.kill(); await sleep(3000);
  shown = connectome('chat'); await shown.see(/Type a message/u, 40_000); await shown.type('word-fourth'); await shown.see(/HEARD word-first word-second word-third word-fourth/u, 30_000); await shown.type('/quit'); await shown.end(20_000); });
if (win) {
  await step('an update of the program leaves the agent on its version', async () => {
    served = newer; shown = connectome('update'); await shown.see(/Installed\. The command is: connectome[\s\S]*agent stays on \S+-ci\. Move it with/u, 200_000); must(await shown.end(20_000) === 0, 'exit'); must(!/has no Git/u.test(shown.all()), 'an update asked about Git');
    shown = connectome('list'); await shown.see(/agent {3}claude\S+ {3}\S+-ci$/mu, 10_000); await shown.end(5000);
    shown = connectome('chat'); await shown.see(/Type a message/u, 60_000); await shown.type('word-fifth'); await shown.see(/word-fourth word-fifth/u, 30_000); await shown.type('/quit'); await shown.see(/agent is closed/u, 20_000); must(await shown.end(20_000) === 0, 'exit'); });
  await step('the agent moves to the new version with its conversation', async () => {
    shown = connectome('update', 'agent'); await shown.see(/agent moved from \S+-ci to \S+-ci2/u, 30_000); must(await shown.end(5000) === 0, 'exit');
    shown = connectome('chat'); await shown.see(/Type a message/u, 60_000); await shown.type('word-sixth'); await shown.see(/word-fifth word-sixth/u, 30_000); await shown.type('/quit'); must(await shown.end(20_000) === 0, 'exit'); });
  await step('a changed file is refused', async () => { const bad = path.join(path.dirname(root), 'bad'); fs.cpSync(dist, bad, { recursive: true }); fs.appendFileSync(path.join(bad, 'connectome.mjs'), '// x');
    fs.writeFileSync(path.join(bad, 'install.ps1'), fs.readFileSync(path.join(bad, 'install.ps1'), 'utf8').replace(/(\$version = ')[^']+/u, '$1changed'));
    const r = spawnSync(shell, ['-NoProfile', '-c', "Get-Content -Raw '" + bad + "\\install.ps1' | iex"], { encoding: 'utf8', env: { ...env, CONNECTOME_FROM: bad, CONNECTOME_ONLY_PROGRAM: '1' } }); shown = null; console.log(r.stdout + r.stderr); must(r.status !== 0 && /is not the file/u.test(r.stdout), 'not refused'); must(!fs.existsSync(path.join(root, '.program/builds/changed')), 'left a build'); });
}
if (win) await step('an agent with ChatGPT: the Codex CLI comes and speaks', async () => {
  shown = connectome('install', 'second'); await shown.see(/Number \[1\]:/u, 10_000); await shown.type(''); await shown.see(/The model \[gpt/u, 5000); await shown.type(''); await shown.see(/Allow that\?/u, 5000); await shown.type('n');
  await shown.see(/second is ready in/u, 300_000); must(await shown.end(10_000) === 0, 'exit');
  const base = path.join(root, '.program', 'codex'), exe = fs.readdirSync(base, { recursive: true }).map(f => path.join(base, f)).find(f => /\\bin\\codex\.exe$/u.test(f)); must(exe, 'no codex.exe');
  // No sign-in here: only that the program starts on this Windows and answers its first question.
  const home = path.join(tools, 'codex-home'); fs.mkdirSync(home, { recursive: true });
  const c = spawn(exe, ['app-server', '--listen', 'stdio://', '-c', 'cli_auth_credentials_store="file"'], { env: { ...env, CODEX_HOME: home }, windowsHide: true }); let said = ''; for (const o of [c.stdout, c.stderr]) o.on('data', d => { said += d; }); c.on('exit', code => { said += ' exit ' + code; });
  c.stdin.write(JSON.stringify({ id: 1, method: 'initialize', params: { clientInfo: { name: 'probe', title: 'Probe', version: '1' } } }) + '\n'); for (let i = 0; i < 100 && !/"id":1|exit/u.test(said); i++) await sleep(200); c.kill(); console.log(said.slice(0, 400)); must(/"id":1/u.test(said) && !/"error"/u.test(said), 'no answer');
  shown = connectome('delete', 'second'); await shown.see(/Type its name/u, 10_000); await shown.type('second'); await shown.end(20_000); });
await step('delete asks for the name', async () => { shown = connectome('delete', 'agent'); await shown.see(/Type its name/u, 10_000); await shown.type('agent'); must(await shown.end(20_000) === 0, 'exit'); must(!fs.existsSync(path.join(root, 'agent')), 'still there'); });
if (win) await step('uninstall leaves nothing of the program', async () => {
  const user = () => spawnSync('reg', ['query', 'HKCU\\Environment', '/v', 'Path'], { encoding: 'utf8' }).stdout; must(user().includes('.program'), 'was not on the PATH'); console.log(user());
  shown = connectome('uninstall'); await shown.see(/Remove it\?/u, 10_000); await shown.type('y'); await shown.end(20_000); for (let i = 0; i < 60 && fs.existsSync(path.join(root, '.program')); i++) await sleep(500);
  must(!fs.existsSync(path.join(root, '.program')), 'the program is still there'); must(!user().includes('.program'), 'still on the PATH: ' + user()); });
console.log('\n' + results.map(r => r.join('  ')).join('\n')); model.kill(); process.exit(results.some(r => r[0] !== 'ok') ? 1 : 0);
