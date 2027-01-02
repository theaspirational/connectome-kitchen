// A whole round as a person does it, in a real console, against a stand-in model:
//   node round.mjs <folder with install.ps1> <that of a later build> <tools with node-pty and @xterm/headless> <powershell.exe|pwsh.exe> <folder for the install> [full|rules|both|alone|nogit|telegram|make|say]
// full: Bundle Memory alone, a Memory Review that writes notes and commits them, restarts, a crash, an update and the way back.
// telegram: a bot of a stand-in for Telegram, TELEGRAM_CA its directory with ca.pem, k.key and k.pem; api.telegram.org has to be this computer.
// kept: the first build is an earlier trial, whose agents began with DNA: the later one leaves that and core as they are, and takes a change up.
// rules: full, with facts and rules ticked, which the first start puts into the memory in a commit of its own.
// both, alone: the two other ways to remember, each with its summaries. nogit: what is left where the person declines Git.
// make, say: for login.ps1, with its stand-in model at GATE: the install alone, left running; then one chat, SAY: words and answers between ~.
// TEST_GIT: the answer where the computer has no Git, y or n.
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs'; import path from 'node:path';
const [dist, later, tools, shell, root, mode = 'full'] = process.argv.slice(2).map((p, i) => i === 3 || i === 5 ? p : path.resolve(p));
const need = createRequire(path.join(tools, 'x.cjs')), pty = need('node-pty'), { Terminal } = need('@xterm/headless');
const sleep = ms => new Promise(r => setTimeout(r, ms)), must = (ok, what) => { if (!ok) throw new Error(what); };
const gate = process.env.GATE ?? path.join(tools, 'gate-' + process.pid), log = () => { try { return fs.readFileSync(path.join(gate, 'log'), 'utf8'); } catch { return ''; } };
// As on a person's own machine: no runner variables. PATH stays, for PowerShell itself.
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CI|GITHUB_|RUNNER_|ACTIONS_|BUN|npm_|NODE|PYTHON|pythonLocation)/iu.test(k))), CONNECTOME_DIR: root, CONNECTOME_NO_BROWSER: '1' };
const git = process.env.TEST_GIT ?? '', KEY = 'placeholder-not-a-real-token', results = [];
let shown, server;
function open(file, args) {
  const term = new Terminal({ cols: 120, rows: 40, scrollback: 9000, allowProposedApi: true }), p = pty.spawn(file, args, { name: 'xterm-256color', cols: 120, rows: 40, cwd: path.dirname(root), env });
  let raw = ''; p.onData(d => { raw += d; term.write(d); }); term.onData(d => { try { p.write(d); } catch {} });
  const all = () => { const b = term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) ?? '') + '\n'; return s.replace(/\n+$/u, ''); };
  let from = 0; // what was seen before is not what is waited for
  const o = { p, exit: null, all, raw: () => raw, keys: async t => { p.write(t); await sleep(250); }, type: async t => { from = raw.length; for (const c of t) { p.write(c); await sleep(8); } await sleep(150); p.write('\r'); }, press: async key => { from = raw.length; p.write(key); await sleep(400); },
    see: async (what, ms, fresh = false) => { const end = Date.now() + ms; while (Date.now() < end) { if (what.test(fresh ? raw.slice(from).replace(/\x1b\[[0-9;?]*[a-zA-Z]/gu, '') : all())) return; if (o.exit) break; await sleep(100); } throw new Error('did not see ' + what + (o.exit ? ' (ended ' + JSON.stringify(o.exit) + ')' : '')); },
    end: async ms => { const end = Date.now() + ms; while (!o.exit && Date.now() < end) await sleep(100); if (!o.exit) throw new Error('did not end'); return o.exit.exitCode; } };
  p.onExit(e => { o.exit = e; }); return o;
}
async function step(name, run) { const t = Date.now(); let error; try { await run(); } catch (e) { error = e; }
  results.push([error ? 'FAIL' : 'ok', name, ((Date.now() - t) / 1000).toFixed(1) + 's']);
  console.log('\n=== ' + results.at(-1).join('  ') + (error ? '\n' + error.stack : '') + '\n' + (shown?.all().split('\n').slice(error ? -60 : -14).join('\n') ?? ''));
  if (error) { const at = path.join(root, agent, 'system', 'host.log'); if (fs.existsSync(at)) console.log('--- host.log\n' + fs.readFileSync(at, 'utf8').slice(-6000)); console.log('--- gate\n' + log().slice(-3000)); try { shown?.p.kill(); } catch {} if (error.stop || results.length < 3) done(); } }
function done() { console.log('\n' + results.map(r => r.join('  ')).join('\n')); spawnSync(cmd, ['/d', '/s', '/c', '""' + command + '" stop ' + agent + '"'], { env, windowsVerbatimArguments: true, timeout: 90_000, stdio: ['ignore', 'inherit', 'inherit'] }); console.log('ended'); server?.kill(); bot && bot.kill(); process.exit(results.some(r => r[0] !== 'ok') ? 1 : 0); }
const cmd = process.env.ComSpec, command = path.join(root, '.program', 'bin', 'connectome.cmd'), agent = 'test', home = path.join(root, agent);
const connectome = (...words) => open(cmd, '/d /s /c ""' + command + '" ' + words.join(' ') + '"');
const say = (...words) => { const r = spawnSync(cmd, ['/d', '/s', '/c', '""' + command + '" ' + words.join(' ') + '"'], { env, encoding: 'utf8', windowsVerbatimArguments: true }); return { status: r.status, text: r.stdout + r.stderr }; };
const quiet = (...words) => { const r = say(...words); if (r.status !== 0) throw new Error('connectome ' + words.join(' ') + ' ended with ' + r.status + ':\n' + r.text); return r.text; };
const gitExe = () => spawnSync('where.exe', ['git'], { encoding: 'utf8' }).stdout.split(/\r?\n/u)[0] || path.join(process.env.LOCALAPPDATA, 'Programs', 'Git', 'cmd', 'git.exe');
const memory = (...args) => { const r = spawnSync(gitExe(), ['-C', path.join(home, 'memory'), ...args], { encoding: 'utf8' }); if (r.status !== 0) throw new Error('git ' + args.join(' ') + ': ' + r.stderr); return r.stdout.trim(); };
const count = () => Number(memory('rev-list', '--count', 'HEAD'));
const until = async (ms, what, test) => { const end = Date.now() + ms; while (Date.now() < end) { if (test()) return; await sleep(500); } throw new Error('not within ' + ms / 1000 + ' s: ' + what); };
/** One chat: words and what has to come back after each. */
async function chat(...pairs) {
  shown = connectome('chat', agent); await shown.see(/Type a message/u, 90_000);
  // A message that waits for a Review goes with the next one into one turn, so none is typed before the last has reached the model.
  const talks = () => (log().match(/ TALK /gu) ?? []).length;
  for (let i = 0; i < pairs.length; i += 2) { const was = talks(); await shown.type(pairs[i]); await until(120_000, 'the model hears: ' + pairs[i], () => talks() > was); await shown.see(new RegExp(pairs[i + 1], 'u'), 90_000, true); await sleep(400); }
  await shown.type('/detach'); await shown.see(/goes on running/u, 30_000); await shown.end(10_000);
}
const choose = async (what, answer, ms = 20_000) => { await shown.see(what, ms, true); await sleep(200); await shown.type(answer); };

const UP = '\x1b[A', DOWN = '\x1b[B', LEFT = '\x1b[D';
/** What the agent may use: `act` opens categories by their place, each with what is done on its page, and then the menu is left with Enter. */
async function menu(act) {
  await shown.see(/What may the agent use\?[\s\S]*Enter goes on/u, 20_000, true); await sleep(200);
  let at = 8; const move = async to => { for (; at !== to; at += to < at ? -1 : 1) await shown.keys(to < at ? UP : DOWN); };
  await act(async (place, run) => { await move(place); await shown.type(''); await shown.see(/goes back/u, 20_000, true); await sleep(200); await run(); await shown.press(LEFT); await shown.see(/Enter opens a part/u, 20_000, true); await sleep(200); });
  await move(8); await shown.type('');
}

/** The questions, from the first one; `kind`: 1, 2 or 3 for how it remembers, or nothing where that is not asked. */
async function questions(kind) {
  if (kind) { await shown.see(/How should the agent remember/u, 400_000); must(/WARNING: Turning on both memories[\s\S]*NOT RECOMMENDED/u.test(shown.all()), 'no warning about both memories'); await sleep(300); await shown.type(String(kind)); }
  // What Bundle Memory alone keeps besides is asked with it, and its boxes are on no other list.
  if (kind === 1) {
    await shown.see(/What should its memory keep besides its notes\?[\s\S]*Space ticks a box/u, 20_000, true); await sleep(200); must(/Facts by date/u.test(shown.all()) && /Rules over facts/u.test(shown.all()), 'facts and rules are not offered');
    if (mode === 'rules') { await shown.keys(' '); await shown.keys('\x1b[B'); await shown.keys(' '); } await shown.type('');
  } else must(!/What should its memory keep/u.test(shown.all()), 'asked what this memory has not');
  // The key comes right after the model. A wrong address is refused, and with Shift+Tab, Tab or the left arrow each question is gone back from.
  const back = async (what, key) => { await shown.see(what, 20_000, true); await sleep(300); await shown.press(key); }, GATE = /address of the Gate for GPT models/u;
  await choose(/How does the agent get to its model/u, '4', 400_000);
  await back(/Model[\s\S]*Up and down or a number/u, '\x1b[D'); await choose(/How does the agent get to its model/u, '4');
  await choose(/gpt-6[\s\S]*Up and down or a number/u, '');
  await choose(GATE, 'http://localhost:8765/nothing'); await shown.see(/There is no gateway for GPT models/u, 20_000, true); await sleep(300); await shown.type('http://localhost:8765/codex');
  await back(/token for the Gate at localhost:8765 \(hidden\):/u, '\x1b[Z'); await choose(/address of the Gate for GPT models \[http:\/\/localhost:8765\/codex\]/u, '');
  await choose(/\(hidden\):/u, KEY); await back(/your agent called\?/u, '\t'); await choose(/Enter keeps the one you gave \(hidden\):/u, '');
  await choose(/your agent called\?/u, 'Test');
  await menu(async part => {
    const list = shown.all().split('\n').slice(-40).join('\n'); for (const each of ['Thinking and replies', 'Memory and history', 'Files, web and code', 'Helpers', 'Chats and wake-ups', 'Changing itself', 'This computer', 'Other chats']) must(list.includes(each), 'no category ' + each);
    await part(5, async () => { must(!/\[.\] Its own program/u.test(shown.all()), 'offered, and not for Windows'); });
    await part(6, async () => { must(/\[x\] Shell/u.test(shown.all()) && !/\[.\] (Computer Use|Browser)/u.test(shown.all()), 'Computer Use or Browser is offered'); await shown.press(DOWN); await shown.type(''); await shown.see(/\[x\] powershell--run[^\n]*goes with Shell/u, 20_000, true); must(!/shell--runCommand/u.test(shown.raw()), 'a tool of another system'); await sleep(200); await shown.press(LEFT); await shown.see(/Enter opens the list/u, 20_000, true); });
    if (telegram) await part(7, async () => { await shown.keys(' '); });
  });
  if (telegram) await choose(/Telegram user ID/u, '123456789');
  if (kind === 3 || !kind) { await choose(/at once, in tokens/u, '60000'); await choose(/Up and down or a number/u, ''); }
  else { await choose(/at once, in tokens/u, '100000'); await choose(/its memory, in tokens/u, '50000'); await choose(/Up and down or a number/u, ''); await choose(/Keep these settings\?/u, ''); }
  must(kind || !/How should the agent remember/u.test(shown.all()), 'a way to remember is named that it does not have');
  if (telegram) await choose(/\(hidden\):/u, telegram);
  await shown.see(/Is all of this right\?/u, 20_000, true); must(/Your token for the Gate at localhost:8765: set/u.test(shown.all()) && /called: Test/u.test(shown.all()), 'the answers are not all there'); await sleep(300); await shown.type('');
}
if (!process.env.GATE) server = spawn('bun', [path.join(import.meta.dirname, 'gate.mjs'), gate, '8765'], { stdio: 'inherit', shell: false });
const kind = { full: 1, rules: 1, both: 2, alone: 3, telegram: 3, nogit: 0, make: 1, kept: 1 }[mode], telegram = mode === 'telegram' ? '123456789:AAplaceholder-not-a-real-token-xxxxx' : '';
let moved;
const bot = telegram && (fs.mkdirSync(gate, { recursive: true }), env.NODE_EXTRA_CA_CERTS = path.join(process.env.TELEGRAM_CA, 'ca.pem'), spawn('bun', [path.join(import.meta.dirname, 'telegram.mjs'), gate, telegram, process.env.TELEGRAM_CA], { stdio: 'inherit' }));

if (mode === 'say') { await chat(...process.env.SAY.split('~')); process.exit(0); }
await step('the installer: Bun, Python, the program, and the questions', async () => {
  const t = Date.now(); shown = open(shell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(dist, 'install.ps1')]);
  if (git) { await shown.see(/has no Git[\s\S]*Install Git for Windows[^\n]*\[Y\/n\]/u, 30_000); await shown.type(git); await shown.see(git === 'y' ? /git version 2\.\d+\S*\.windows\S* is installed/u : /Going on without Git/u, 200_000); }
  await shown.see(/How does the agent get|How should the agent remember/u, 400_000); console.log('from the line to the first question: ' + ((Date.now() - t) / 1000).toFixed(0) + 's');
  if (mode === 'nogit') must(/has no Git, and Bundle Memory[\s\S]*remembers by summaries alone/u.test(shown.all()), 'nothing said of Git');
  await questions(kind);
  await shown.see(/Test is running/u, 240_000); await shown.see(/Password\s+\S{5}-/u, 90_000); await shown.see(/Talk to Test now\?/u, 30_000);
  must(!shown.raw().includes(KEY), 'the key was on the screen');
  await shown.type(''); await shown.see(/Type a message/u, 90_000);
  await shown.type('I say that I will remember it, said the heron.'); await shown.see(/MOCK-REPLY-OK/u, 60_000, true);
  await shown.type('/detach'); await shown.see(/goes on running/u, 30_000); await shown.end(20_000);
  console.log(fs.readFileSync(path.join(home, 'agent.yaml'), 'utf8')); console.log(quiet('list'));
});
if (mode === 'make') process.exit(results.some(r => r[0] !== 'ok') ? 1 : 0);
if (kind === 1 || kind === 2) await step('its memory is a clean repository with the template\'s history', async () => {
  console.log(memory('log', '--format=%h %an <%ae> %s')); must(memory('status', '--porcelain') === '', 'not clean'); must(memory('config', 'core.autocrlf') === 'false', 'line ends');
  const files = memory('ls-tree', '-r', '--name-only', 'HEAD', 'dna', 'core'); console.log(files); must(mode === 'kept' ? /^dna\/00-identity\.md$/mu.test(files) : files.split('\n').every(file => /^core\/(?:identity\/name|memory\/facts-and-rules)\.md$/u.test(file)), 'not what an agent of this build begins with');
  must(!memory('grep', '-l', '-I', '--cached', '-e', 'zzz-none', '--or', '-e', 'name') .includes('\r'), 'carriage returns');
});
if (mode === 'rules') await step('facts and rules are in the memory by one commit of the Host, and a fact is written and found', async () => {
  must(/^types: .*facts.*rules/mu.test(memory('show', 'HEAD:meta/extraction-plan.md')), 'the types'); console.log(memory('log', '--format=%h %an %s', '--', 'meta/extraction-plan.md'));
  must(/Turn facts and rules on/u.test(memory('log', '--format=%s')), 'no commit'); must(memory('ls-tree', '--name-only', 'HEAD', 'core/memory/facts-and-rules.md', 'notes/memory/facts-and-rules.md').split('\n').length === 2, 'the pages');
  await chat('CALL memory--facts {"subject":"nobody"}', 'GOT-AN-ANSWER'); console.log(fs.readFileSync(path.join(gate, 'got'), 'utf8').slice(0, 600)); await chat('CALL memory--rules {}', 'GOT-AN-ANSWER'); console.log(fs.readFileSync(path.join(gate, 'got'), 'utf8').slice(0, 600));
});
await step('it runs PowerShell, and keeps files', async () => {
  await chat('CALL powershell--run {"command":"Write-Output (6*7); Write-Output \'Привіт\'; whoami"}', 'GOT-AN-ANSWER'); console.log(fs.readFileSync(path.join(gate, 'got'), 'utf8')); must(/exit code 0[\s\S]*42[\s\S]*Привіт/u.test(fs.readFileSync(path.join(gate, 'got'), 'utf8')), 'not the answer of PowerShell');
  await chat('CALL workspace--write {"path":"files/a.txt","content":"ahoy"}', 'GOT-AN-ANSWER'); console.log(fs.readFileSync(path.join(gate, 'got'), 'utf8')); await until(10_000, 'the file', () => fs.existsSync(path.join(home, 'conversation', 'files', 'a.txt')));
});
await step('its Web UI', async () => { const config = JSON.parse(fs.readFileSync(path.join(home, 'system', 'recipe.json'), 'utf8')).modules.webui, key = JSON.parse(fs.readFileSync(path.join(home, 'secrets', 'keys', 'keys.json'), 'utf8')).WEBUI_PASSWORD;
  const at = 'http://127.0.0.1:' + config.port + '/', ok = await fetch(at, { headers: { authorization: 'Basic ' + Buffer.from('admin:' + key).toString('base64') } }), no = await fetch(at); console.log(at, ok.status, no.status, (await ok.text()).length); must(ok.status === 200 && no.status === 401, 'not the page'); });
if (telegram) {
  const calls = () => { try { return fs.readFileSync(path.join(gate, 'tg.log'), 'utf8'); } catch { return ''; } }, write = async (text, answer) => { const at = calls().length; fs.appendFileSync(path.join(gate, 'tg-in'), text + '\n'); await until(60_000, answer + ' in Telegram', () => calls().slice(at).includes(answer)); console.log(calls().slice(at).slice(0, 600)); };
  await step('Telegram: a message is answered there', async () => { await until(60_000, 'getMe', () => /getMe/u.test(calls())); await write('said by Telegram', 'MOCK-REPLY-OK'); });
  await step('Telegram: stopped and started, and after a kill, it answers again', async () => { quiet('stop', agent); console.log(fs.readdirSync(path.join(home, 'conversation')).join(' ')); quiet('start', agent); await write('DO-YOU-KNOW said by Telegram', 'I-KNOW-THAT');
    console.log(spawnSync('powershell.exe', ['-NoProfile', '-Command', "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'telegram' -and $_.Name -eq 'bun.exe' -and $_.CommandLine -notmatch 'telegram.mjs' } | Select-Object -First 1 | ForEach-Object { taskkill.exe /PID $_.ParentProcessId /T /F }"], { encoding: 'utf8' }).stdout.trim()); await sleep(1000); await write('after the kill', 'MOCK-REPLY-OK'); });
  await step('Telegram: a file goes there', () => write('CALL telegram--send_document {"channelId":"telegram:123456789:123456789:0","content":{"data":"YWhveQ==","name":"a.txt"}}', 'sendDocument'));
}
if (kind === 1 && mode !== 'kept') {
  const pressure = async name => {
    const before = count(), asked = (log().match(/REVIEW lookup/gu) ?? []).length; fs.writeFileSync(path.join(gate, 'slow'), '');
    await chat('My favourite colour is teal.', 'MOCK-REPLY-OK', 'BIG 900', 'END-OF-BIG', 'BIG 850', 'END-OF-BIG', 'BIG 800', 'END-OF-BIG', 'Thanks.', 'MOCK-REPLY-OK');
    await until(60_000, 'a Review', () => (log().match(/REVIEW lookup/gu) ?? []).length > asked);
    await chat('a question beside it', 'MOCK-REPLY-OK'); await until(180_000, 'a commit of the Review', () => count() > before); fs.rmSync(path.join(gate, 'slow')); await sleep(2000);
    console.log(log().split('\n').slice(-9).map(l => l.slice(0, 200)).join('\n')); console.log(memory('log', '-n', '5', '--format=%h %an %s')); console.log(memory('ls-tree', '-r', '--name-only', 'HEAD', 'notes', 'core'));
    must(memory('status', '--porcelain') === '', 'uncommitted changes'); must(/notes\/timeline\/.*-pressure-/u.test(memory('ls-tree', '-r', '--name-only', 'HEAD')), 'no Pressure page');
    must(memory('show', 'HEAD:core/communication/replies.md').includes('say so in the terminal'), 'the patch of a core page is not there'); must(!/REFUSED/u.test(log()), 'a reply of the Review was refused');
    for (const file of memory('ls-tree', '-r', '--name-only', 'HEAD').split('\n')) must(!spawnSync(gitExe(), ['-C', path.join(home, 'memory'), 'cat-file', 'blob', 'HEAD:' + file]).stdout.includes(13), file + ' has carriage returns');
  };
  await step('the conversation fills up: a Memory Review writes notes and commits them, and it answers meanwhile', () => pressure('first'));
  await step('after it, it knows what it wrote', () => chat('DO-YOU-KNOW I say that I will remember it', 'I-KNOW-THAT'));
  await step('stopped and started, it remembers', async () => { const rows = () => spawnSync('tasklist', ['/fo', 'csv', '/nh'], { encoding: 'utf8' }).stdout.split('\n').filter(r => /bun|okfy|python/iu.test(r)).join('\n');
    console.log(quiet('stop', agent)); await sleep(1500); console.log('left:\n' + rows()); must(/not running/u.test(quiet('list')), 'runs'); console.log(quiet('start', agent)); await chat('DO-YOU-KNOW say so in the terminal', 'I-KNOW-THAT'); });
  await step('a pause: an Idle Review', async () => { const before = count(); /* past 5/6 of the soft limit, and under it */ await chat('BIG 680', 'END-OF-BIG', 'Thanks again.', 'MOCK-REPLY-OK'); await until(240_000, 'its commit', () => count() > before && /-idle-/u.test(memory('ls-tree', '-r', '--name-only', 'HEAD')));
    await until(90_000, 'the topic page', () => { try { return /notes\/timeline\/.*pressure/u.test(memory('show', 'HEAD:notes/people/favourite-colour.md')); } catch { return false; } }); console.log(memory('show', 'HEAD:notes/people/favourite-colour.md')); });
  const host = () => { const state = JSON.parse(spawnSync(path.join(root, '.program', 'builds', JSON.parse(fs.readFileSync(path.join(home, 'agent.yaml'), 'utf8')).version, 'bun.exe'), ['-e', `const {askSupervisor}=await import(${JSON.stringify('file:///' + path.join(root, '.program', 'builds', JSON.parse(fs.readFileSync(path.join(home, 'agent.yaml'), 'utf8')).version, 'host/src/cli/windows-supervisor.ts').replaceAll('\\', '/'))});console.log(JSON.stringify(await askSupervisor(${JSON.stringify(path.join(root, '.program', 'services', agent + '.json'))},'state')));process.exit(0)`], { encoding: 'utf8' }).stdout.trim() || '{}'); return state.state; };
  await step('killed in the middle of a Memory Review, it comes back, and the memory is whole', async () => {
    const before = count(), was = host(), asked = (log().match(/REVIEW plan/gu) ?? []).length; fs.writeFileSync(path.join(gate, 'slow'), ''); fs.writeFileSync(path.join(gate, 'again'), '');
    await chat('BIG 900', 'END-OF-BIG', 'BIG 900', 'END-OF-BIG', 'BIG 900', 'END-OF-BIG', 'Thanks.', 'MOCK-REPLY-OK'); await until(120_000, 'the plan of a Review', () => (log().match(/REVIEW plan/gu) ?? []).length > asked);
    await sleep(6150); console.log('killed: ' + spawnSync('taskkill', ['/PID', String(was.host), '/T', '/F'], { encoding: 'utf8' }).stdout); fs.rmSync(path.join(gate, 'slow'));
    await until(60_000, 'another Host', () => host()?.host && host().host !== was.host); console.log(JSON.stringify(host()));
    await until(240_000, 'the Review again', () => count() > before); await sleep(3000); console.log(memory('log', '-n', '4', '--format=%h %s')); must(memory('status', '--porcelain') === '', 'half a note: ' + memory('status', '--porcelain'));
    must(memory('fsck', '--no-dangling') === '', 'fsck'); must(memory('show', 'HEAD:core/communication/replies.md').includes('in the terminal at once'), 'the change is lost'); const locks = fs.readdirSync(path.join(home, 'memory', '.git'), { recursive: true }).filter(f => /\.lock$/u.test(f)); must(!locks.length, 'locks are left: ' + locks); await chat('hello again', 'MOCK-REPLY-OK'); });
}
if (kind !== 1) await step('the conversation fills up: older parts become summaries', async () => { const before = (log().match(/ SUMMARY /gu) ?? []).length; await chat('My favourite colour is teal.', 'MOCK-REPLY-OK', 'BIG 900', 'END-OF-BIG', 'BIG 900', 'END-OF-BIG', 'BIG 900', 'END-OF-BIG', 'BIG 900', 'END-OF-BIG', 'Thanks.', 'MOCK-REPLY-OK');
  await until(180_000, 'a summary', () => (log().match(/ SUMMARY /gu) ?? []).length > before); await sleep(4000); console.log(log().split('\n').slice(-8).map(l => l.slice(0, 160)).join('\n')); if (kind === 2) { await until(180_000, 'a Review too', () => /REVIEW plan/u.test(log())); await sleep(4000); console.log(memory('log', '-n', '4', '--format=%h %s')); must(memory('status', '--porcelain') === '', 'not clean'); }
  quiet('stop', agent); quiet('start', agent); /* beside notes the first words are in a summary by now, and the stand-in's summaries do not repeat them */ await chat(kind === 2 ? 'DO-YOU-KNOW I remember stretch' : 'DO-YOU-KNOW teal', 'I-KNOW-THAT'); });
await step('connectome configure: single tools off, and nothing else changes', async () => {
  const file = path.join(home, 'agent.yaml'), before = JSON.parse(fs.readFileSync(file, 'utf8')).settings, recipe = () => JSON.parse(fs.readFileSync(path.join(home, 'system', 'recipe.json'), 'utf8')).agent.withheldTools;
  must(before.tools_off === 'none' && recipe().length === 0, 'a tool is off already'); shown = connectome('configure', agent); await choose(/What do you want to change\?[\s\S]*Up and down or a number/u, '', 30_000);
  await menu(async part => { await part(0, async () => { await shown.keys(' '); await shown.keys(DOWN); await shown.keys(DOWN); await shown.keys(' '); }); }); await choose(/Is all of this right\?/u, '');
  await shown.see(/Talk to (?!it)\S+ now\?/u, 240_000); await shown.type('n'); await shown.end(20_000);
  const { tools_off, ...rest } = JSON.parse(fs.readFileSync(file, 'utf8')).settings; console.log(tools_off); must(tools_off === 'think, skip_reply' && recipe().join() === 'think,skip_reply', 'not those two'); must(JSON.stringify(rest) === JSON.stringify((({ tools_off: _, ...each }) => each)(before)), 'another setting changed: ' + JSON.stringify(rest));
  await chat('CALL skip_reply {}', 'GOT-AN-ANSWER'); must(/no tool 'skip_reply'/u.test(fs.readFileSync(path.join(gate, 'got'), 'utf8')), 'it was called'); });
await step('the install command again: other settings', async () => {
  shown = connectome('install', agent); await choose(/What do you want to change\?[\s\S]*Up and down or a number/u, '2', 30_000); if (kind) await shown.see(/Bundle Memory|Autobiographical/u, 30_000);
  await choose(/How does the agent get to its model[\s\S]*Up and down or a number/u, '', 30_000);
  for (let i = 0; i < 30 && !/Talk to|does not come up/u.test(shown.all()); i++) { const screen = shown.all(); if (shown.exit) break; await shown.type(''); if (/Is all of this right\?/u.test(screen)) break; await sleep(1500); } // no Enter beyond the last question: it would answer whether to talk to it
  await shown.see(/Talk to (?!it)\S+ now\?/u, 240_000); await shown.type('n'); await shown.end(20_000); console.log(fs.readFileSync(path.join(home, 'agent.yaml'), 'utf8')); await chat('hello after the change', 'MOCK-REPLY-OK'); });
if (mode === 'alone') await step('from the list of its answers over to Claude at the same Gate, and back to GPT', async () => {
  const over = async (model, answer) => {
    shown = connectome('install', agent); await choose(/What do you want to change\?[\s\S]*Up and down or a number/u, '2', 30_000);
    for (let i = 0; i < 20 && !/Is all of this right\?/u.test(shown.all()); i++) { await sleep(1200); if (/Is all of this right\?/u.test(shown.all())) break; await shown.type(''); }
    const row = shown.all().split('\n').findLast(line => /\d+\) Model: /u.test(line)); must(row, 'no line for the model'); await sleep(300); await shown.type(/(\d+)\) Model: /u.exec(row)[1]);
    await shown.see(/Another model/u, 20_000, true); await sleep(300); await shown.type(model); await choose(/address of the Gate for (?:Claude|GPT) models \[http:\/\/localhost:8765\/(?:anthropic|codex)\]/u, '');
    await choose(/Is all of this right\?/u, ''); await shown.see(/Talk to (?!it)\S+ now\?/u, 240_000, true); await shown.type('n'); await shown.end(20_000); await chat('hello', answer); };
  await over('5', 'STAND-IN-REPLY'); console.log(fs.readFileSync(path.join(home, 'agent.yaml'), 'utf8')); await over('1', 'MOCK-REPLY-OK'); });
if (kind === 1) {
  // What a person commits in dna/ is in the next window by itself, and nothing in dna/ stops the agent.
  const dna = (file, words, said) => { fs.mkdirSync(path.join(home, 'memory', 'dna'), { recursive: true }); fs.writeFileSync(path.join(home, 'memory', 'dna', file), words); memory('add', '-A'); memory('-c', 'user.name=Ada', '-c', 'user.email=ada@example.invalid', 'commit', '-qm', said); };
  const topic = async about => { await chat('I talk of ' + about + '.', 'MOCK-REPLY-OK'); shown = connectome('chat', agent); await shown.see(/Type a message/u, 90_000); await shown.type('/newtopic'); await shown.see(/The new window opens/u, 120_000, true); await shown.type('/detach'); await shown.see(/goes on running/u, 30_000); await shown.end(10_000); };
  // Asked with other words than the file has in whole, so that no question puts them into the conversation.
  moved = async () => {
    if (mode === 'kept') must(!/dna_sha256/u.test(fs.readFileSync(path.join(home, 'agent.yaml'), 'utf8')), 'agent.yaml still has the digest of its DNA');
    dna('00-identity.md', 'You are Wren the first.\n', 'my dna'); await topic('herons'); await chat('DO-YOU-KNOW You are Wren the first', 'I-KNOW-THAT');
    dna('00-identity.md', Buffer.from([0xff, 0xfe, 0x20]), 'broken'); await topic('tides'); await chat('hello beside a broken file', 'MOCK-REPLY-OK');
    console.log(quiet('stop', agent)); console.log(quiet('start', agent)); await chat('hello after a start', 'MOCK-REPLY-OK'); console.log(say('verify', agent).text.slice(-1500));
    dna('00-identity.md', 'You are Wren the second.\n', 'right'); await topic('piers'); await chat('DO-YOU-KNOW You are Wren the second', 'I-KNOW-THAT');
  };
}
if (kind === 1 && mode !== 'kept') await step('a change of its DNA, committed, is in the next window; a broken file stops nothing', () => moved());
if (kind === 1 || (kind === 3 && !telegram)) {
  const version = () => JSON.parse(fs.readFileSync(path.join(home, 'agent.yaml'), 'utf8')).version;
  await step('a later build beside it, and the agent moves to it', async () => { const was = version(), head = kind === 1 && memory('rev-parse', 'HEAD');
    shown = open(shell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(later, 'install.ps1')]); await shown.see(/test is on \S+\. Move it to this version now\?/u, 300_000); await shown.type(''); await shown.see(/test is on \S+ and runs\. To go back/u, 240_000); await shown.end(20_000);
    must(version() !== was, 'the same version'); if (head) must(memory('rev-parse', 'HEAD') === head, 'the memory changed'); await chat('DO-YOU-KNOW hello after the change', 'I-KNOW-THAT', 'said after the update', 'MOCK-REPLY-OK'); });
  if (mode === 'kept') await step('a change of its DNA, committed, is in the next window; a broken file stops nothing', () => moved());
  await step('and back', async () => { const was = version(); shown = connectome('back', agent); await choose(/Go back\?/u, 'y', 30_000); await shown.end(200_000); must(version() !== was, 'the same version'); await chat('DO-YOU-KNOW hello after the change', 'I-KNOW-THAT', 'DO-YOU-KNOW said after the update', 'NEVER-HEARD'); });
  await step('a build that does not start gives way to the one before', async () => { const built = fs.readdirSync(path.join(root, '.program', 'builds')).find(v => v !== version()), file = path.join(root, '.program', 'builds', built, 'host', 'src', 'index.ts'), text = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, 'throw new Error("a broken build");'); try { const r = say('update', agent); console.log(r.status + ' ' + r.text.slice(-1500)); must(r.status === 1 && /as it was/u.test(r.text), 'not told'); } finally { fs.writeFileSync(file, text); }
    console.log(quiet('list')); await chat('DO-YOU-KNOW hello after the change', 'I-KNOW-THAT'); });
}
await step('deleted, and the program removed', async () => { shown = connectome('delete', agent); await choose(/Type its name/u, agent); must(await shown.end(60_000) === 0, 'exit'); must(!fs.existsSync(home), 'left'); shown = connectome('uninstall'); await choose(/Remove it\?/u, 'y'); await shown.end(60_000); await sleep(2000); console.log(fs.readdirSync(root)); must(!fs.existsSync(path.join(root, '.program')), 'the program is left');
  const run = spawnSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'], { encoding: 'utf8' }).stdout; console.log(run); must(!/connectome/iu.test(run), 'left among what starts at sign-in'); });
done();
