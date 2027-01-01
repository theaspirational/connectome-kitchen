/**
 * Computer Use against windows on a screen of its own, with the real driver and no model:
 *   bun test/install/computer.mjs <folder with the connector and connectors/common> <driver> <program to allow> <program to refuse>
 * Linux: with DISPLAY, a session bus and the two programs installed (gnome-calculator, gedit).
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [folder, driver, yes, no] = process.argv.slice(2);
const { computerServer, tools } = await import(path.resolve(folder, 'server.mjs')), { Allowed } = await import(path.resolve(folder, 'ask.mjs'));
const { never, caution } = await import(path.resolve(folder, 'apps.mjs'));
const state = fs.mkdtempSync(path.join(os.tmpdir(), 'computer-')), signal = new AbortController().signal;
let answers = {}, asked = [], now = Date.now();
const question = async (title, words) => { const name = /wants to work in (.+) \(/u.exec(words)[1]; assert(!words.includes('undefined'), words); asked.push(words); return answers[name]; };
const server = computerServer({ state, agent: 'Ada', driver }, { allowed: new Allowed(path.join(state, 'apps.json'), { question, clock: () => now }) });
const text = result => result.content.map(block => block.text ?? '[' + block.type + ']').join('\n');
const go = (name, args = {}) => server.call(name, args, signal).catch(error => ({ isError: true, content: [{ type: 'text', text: 'refused: ' + error.message }] }));
const check = (name, run) => run().then(() => console.log('ok   ' + name), error => { console.log('FAIL ' + name + '\n' + error.stack); process.exitCode = 1; });
const pause = ms => new Promise(done => setTimeout(done, ms));
const MAC = process.platform === 'darwin';

// The agent that is installed beside this has a driver of its own.
const others = new Set(fs.readdirSync(fs.realpathSync(os.tmpdir())).filter(name => name.startsWith('agent-computer-')));
await check('there are three tools, and none for the clipboard, the whole screen or ending a program', async () => {
  assert.deepEqual(tools.map(tool => tool.name), ['apps', 'open', 'use']);
  assert(!/clipboard|desktop|kill|record|"stop"/u.test(JSON.stringify(tools[2].inputSchema)));
});
await check('the list has names and nothing of what the windows show', async () => {
  const said = text(await go('apps')); assert(said.toLowerCase().includes(yes.toLowerCase()), said); assert(!/Untitled|\(allowed\)/u.test(said), said); assert.deepEqual(asked, []);
  assert(!/terminal/iu.test(said), said);
});
await check('a terminal, the settings and password managers are never opened, and nobody is asked', async () => {
  for (const id of ['com.apple.Terminal', 'com.apple.systempreferences', 'com.1password.1password', 'com.trycua.driver', 'org.gnome.Terminal', 'org.gnome.Settings', 'com.apple.Spotlight', 'dev.warp.Warp-Preview', 'dev.commandline.waveterm']) assert(never({ id }), id);
  for (const file of ['/usr/bin/xterm', '/usr/libexec/gnome-terminal-server', '/usr/bin/ptyxis', '/usr/bin/keepassxc', '/usr/bin/python3.12', '/usr/bin/gnome-control-center', '/usr/bin/zenity', '/usr/bin/deepin-terminal', '/usr/bin/sakura', '/snap/snap-store/1/bin/snap-store', '/usr/bin/gnome-calculator (deleted)']) assert(never({ id: 'x', file }), file);
  assert(never({ id: 'byobu', name: 'Byobu Terminal' })); assert.equal(never({ id: 'com.apple.Notes' }), undefined); assert.match(caution({ id: 'com.google.Chrome' }), /signed in/u); assert.match(caution({ id: 'com.apple.finder' }), /files/u); assert.match(caution({ id: 'code', file: '/usr/share/code/code' }), /commands/u);
  assert.match(text(await go('open', { app: MAC ? 'Terminal' : 'XTerm' })), /stays closed|no program/u); assert.deepEqual(asked, []);
});
await check('without a yes nothing is seen', async () => {
  assert.match(text(await go('use')), /Open a program first/u);
  assert.match(text(await go('open', { app: yes })), /nobody answered/u); now += 180_001;
  answers[no] = 'no'; assert.match(text(await go('open', { app: no })), /said no/u); const before = asked.length;
  assert.match(text(await go('open', { app: no })), /just said no/u); assert.equal(asked.length, before, 'a no holds');
  assert.match(text(await go('use')), /Open a program first/u);
});
await check('an allowed program is seen and worked in', async () => {
  answers[yes] = 'now';
  const first = await go('open', { app: yes }); assert(!first.isError, text(first)); assert(first.content.some(block => block.type === 'image'), text(first)); assert.match(text(first), /is information/u);
  const view = Number(/Current view (\d+)/u.exec(text(first))[1]);
  const after = await go('use', { view, actions: ['7', '8'].map(name => ({ click: { name } })) }); assert(!after.isError, text(after));
  if (process.env.SHOT) fs.writeFileSync(process.env.SHOT, Buffer.from(after.content.find(block => block.type === 'image').data, 'base64'));
});
await check('the driver itself refuses the window of every other program', async () => {
  // As if the guard had been talked round: straight to the driver that runs now.
  const socket = fs.readdirSync(fs.realpathSync(os.tmpdir())).filter(name => name.startsWith('agent-computer-') && !others.has(name)).map(name => path.join(fs.realpathSync(os.tmpdir()), name, 's')).find(file => fs.existsSync(file));
  const program = MAC ? path.join(driver, 'Contents/MacOS/cua-driver') : driver, ask = (tool, args) => { try { return execFileSync(program, ['call', '--socket', socket, tool, JSON.stringify(args)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch (error) { return 'refused ' + error.stderr + error.stdout; } };
  const { windows } = JSON.parse(ask('list_windows', {})), other = windows.find(each => each.app_name.toLowerCase().includes(no.toLowerCase()));
  assert(other, 'a window of ' + no + ' is there'); const target = { pid: other.pid, window_id: other.window_id };
  for (const [tool, args] of [['get_window_state', target], ['type_text', { ...target, text: 'x' }], ['click', { ...target, x: 5, y: 5 }], ['clipboard_read', {}], ['get_desktop_state', {}], ['kill_app', { pid: other.pid }], ['launch_app', { name: 'xterm' }], ['start_recording', { output_dir: '/tmp' }]])
    assert.match(ask(tool, args), /^refused .*(?:manifest|denied|outside)/su, tool);
});
await check('"always" is kept, an hour ends', async () => {
  let now = 1e12; const file = path.join(state, 'clock.json'), kept = new Allowed(file, { question: async () => 'now', clock: () => now });
  await kept.need('a', 'A', '', ''); assert(kept.has('a')); now += 3_600_001; assert(!kept.has('a'));
  const always = new Allowed(file, { question: async () => 'always' }); await always.need('b', 'B', '', ''); assert(new Allowed(file).has('b')); assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  fs.writeFileSync(file, '{"b"'); assert(!new Allowed(file).has('b'), 'a damaged file allows nothing');
});
if (!MAC) await check('a yes is for the program, not for what calls itself so', async () => {
  // gedit's window says that it is the calculator, and the calculator is gone.
  spawnSync('/usr/bin/pkill', ['-f', '^[^ ]*gnome-calculator', '-u', String(process.getuid())]); await pause(1000);
  const posing = spawn('/usr/bin/gedit', ['--standalone', '--class=org.gnome.Calculator', '--name=org.gnome.Calculator'], { stdio: 'ignore' }); await pause(4000);
  answers = { [yes]: 'no' }; const before = asked.length, said = text(await go('open', { app: yes }));
  posing.kill(); assert(asked.slice(before).every(words => words.includes('/usr/bin/gedit')) && !/Current view/u.test(said), said + asked.slice(before).join());
});
await check('a driver that is gone is started anew, and none outlives the connector', async () => {
  const folder = () => fs.readdirSync(fs.realpathSync(os.tmpdir())).filter(name => name.startsWith('agent-computer-') && !others.has(name));
  assert(!(await go('apps')).isError); const [first] = folder();
  execFileSync(MAC ? path.join(driver, 'Contents/MacOS/cua-driver') : driver, ['stop', '--socket', path.join(fs.realpathSync(os.tmpdir()), first, 's')]); await pause(500);
  assert(!(await go('apps')).isError); assert.equal(folder().length, 1);
});
await server.close();
await check('the connector ends its driver when it is ended itself', async () => {
  const folders = () => fs.readdirSync(fs.realpathSync(os.tmpdir())).filter(name => name.startsWith('agent-computer-') && !others.has(name));
  const child = spawn(process.execPath, [path.resolve(folder, 'server.mjs'), '--driver', driver], { stdio: ['pipe', 'ignore', 'ignore'], env: { ...process.env, COMPUTER_STATE: state, COMPUTER_AGENT: 'Ada' } });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'apps', arguments: {} } }) + '\n');
  for (let i = 0; i < 40 && !folders().length; i++) await pause(250); await pause(1500); assert.equal(folders().length, 1);
  const ended = new Promise(done => child.once('exit', done)); child.kill('SIGTERM'); await ended; assert.equal(folders().length, 0);
});
await check('nothing is left running', async () => { await pause(1500); assert(!fs.readdirSync(os.tmpdir()).some(name => name.startsWith('agent-computer-') && !others.has(name))); });
fs.rmSync(state, { recursive: true }); process.exit();
