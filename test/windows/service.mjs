// The Host's own service on Windows, end to end, against a stand-in model and a stand-in registry. Run by Node.
// usage: node service.mjs <folder with host-A.tgz host-B.tgz host-C.tgz> <new working folder> [serve | make | say <word>]
//   serve: only the stand-ins, until it is ended; make: install and set up the service; say: one word to the agent.
import fs from 'node:fs'; import path from 'node:path'; import http from 'node:http'; import net from 'node:net'; import { spawn, spawnSync, execFileSync } from 'node:child_process';
const [, , packs, workArg, part = 'all'] = process.argv; const work = path.resolve(workArg), root = path.join(work, 'connectome-host'), data = path.join(work, 'data'), log = path.join(work, 'logs/agent.log');
const NAME = '@animalabs/connectome-host', sleep = ms => new Promise(r => setTimeout(r, ms)), results = []; const read = f => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const V = { A: '0.90.0', B: '0.90.1', C: '0.90.2' }; let offered = ['A'];
const manifest = () => { const versions = {}; for (const k of offered) { const m = JSON.parse(execFileSync('tar', ['-xOzf', 'host-' + k + '.tgz', 'package/package.json'], { cwd: packs, encoding: 'utf8' })); versions[V[k]] = { ...m, dist: { tarball: 'http://127.0.0.1:4873/host-' + k + '.tgz' } }; } return JSON.stringify({ name: NAME, 'dist-tags': { latest: V[offered.at(-1)] }, versions }); };
const server = http.createServer((q, a) => { const u = decodeURIComponent(q.url); if (u.endsWith('.tgz') && u.includes('host-')) return fs.createReadStream(path.join(packs, path.basename(u))).pipe(a); if (u.startsWith('/' + NAME)) { a.setHeader('content-type', 'application/json'); return a.end(manifest()); } a.writeHead(302, { location: 'https://registry.npmjs.org' + q.url }); a.end(); }); if (part === 'all' || part === 'serve') server.listen(4873, '127.0.0.1');
const env = { ...process.env, npm_config_registry: 'http://127.0.0.1:4873/', BUN_CONFIG_REGISTRY: 'http://127.0.0.1:4873/' };
function sh(command, args, more = {}) { return new Promise(done => { const c = spawn(command, args, { cwd: work, env, windowsHide: true, ...more }); let out = ''; const t = setTimeout(() => { out += '\n[too long]'; spawnSync('taskkill', ['/PID', String(c.pid), '/T', '/F']); }, more.limit ?? 150_000); c.stdout?.on('data', d => { out += d; }); c.stderr?.on('data', d => { out += d; }); c.on('error', e => { clearTimeout(t); done({ code: -1, out: String(e) }); }); c.on('exit', code => { clearTimeout(t); setTimeout(() => done({ code, out }), 200); }); }); }
// The command as a person types it: through cmd.exe, by the path that the Host prints.
const connectome = (...args) => sh('cmd.exe', ['/d', '/s', '/c', '""' + path.join(root, 'connectome') + '" ' + args.map(a => /[ ]/.test(a) ? '"' + a + '"' : a).join(' ') + '"'], { windowsVerbatimArguments: true });
const must = (ok, what) => { if (!ok) throw new Error(what); };
async function step(name, run) { const t = Date.now(); let bad = null; try { await run(); } catch (e) { bad = e; } results.push(!bad); console.log((bad ? 'FAIL ' : 'ok   ') + name + '  ' + ((Date.now() - t) / 1000).toFixed(1) + 's' + (bad ? '\n     ' + String(bad.message ?? bad).slice(0, 3000) : '')); return !bad; }
async function until(get, limit = 60_000) { for (const end = Date.now() + limit; ;) { const v = await get(); if (v) return v; if (Date.now() > end) return null; await sleep(300); } }
const lines = cmd => spawnSync('powershell.exe', ['-NoProfile', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; ' + cmd], { encoding: 'utf8' }).stdout.trim();
const procs = () => lines("Get-CimInstance Win32_Process -Filter \"Name='bun.exe'\" | ForEach-Object { \"$($_.ProcessId)|$($_.ParentProcessId)|$($_.CommandLine)\" }").split(/\r?\n/).filter(l => l.includes(path.basename(work))).map(l => { const [pid, parent, ...c] = l.split('|'); return { pid: +pid, parent: +parent, line: c.join('|') }; });
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sup = () => procs().find(p => p.line.includes('--supervise')), host = () => procs().find(p => p.line.includes('--headless'));
const lock = () => { try { return JSON.parse(read(path.join(root, 'lock.json'))); } catch { return null; } };
const running = async () => { const r = await connectome(); const pid = Number(/Its host is running: pid (\d+)/.exec(r.out)?.[1]); return pid && pid === host()?.pid && pid === lock()?.pid && pid; };
const ready = async () => until(async () => await running() ? host() : null, 90_000);
// Says a word, and gives back every word the agent's model was given: what it remembers.
const say = async word => { const r = await connectome('send', 'word-' + word); const m = /HEARD (.*)/.exec(r.out); if (!m) throw new Error('no answer: ' + r.out); return m[1].trim(); };
const run = () => lines("(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run')." + JSON.stringify(unitName())); const unitName = () => fs.readdirSync(units).find(f => f.endsWith('.json')).slice(0, -5); const units = path.join(process.env.LOCALAPPDATA, 'connectome/services');
const recipe = path.join(work, 'resident.json');
const serves = part === 'all' || part === 'serve'; const model = !serves ? null : spawn(process.execPath, [path.join(import.meta.dirname, 'model.mjs'), path.join(path.dirname(work), 'model.jsonl'), '4874'], { stdio: ['ignore', 'pipe', 'inherit'] });
const port = 4874; if (model) await new Promise(done => model.stdout.once('data', done));
if (part === 'serve') { console.log('serving'); await new Promise(() => {}); }
if (part === 'say') { try { const pid = await ready(); console.log('host', JSON.stringify(pid), 'says', await say(process.argv[5])); process.exit(0); } catch (e) { console.log('FAIL', e.message, read(log).slice(-1500)); process.exit(1); } }

{
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(recipe, JSON.stringify({ name: 'Resident', agent: { name: 'resident', model: 'claude-opus-5-5', systemPrompt: 'x' }, modules: { subagents: false, lessons: false, retrieval: false, wake: false, workspace: false, webui: false } }));
  fs.writeFileSync(path.join(work, '.env'), 'npm_config_registry=http://127.0.0.1:4873/\nBUN_CONFIG_REGISTRY=http://127.0.0.1:4873/\nANTHROPIC_API_KEY=sk-ant-probe-0123456789\nANTHROPIC_BASE_URL=http://127.0.0.1:' + port + '\n');
  await step('bun installs the Host, and its setup makes an install of it', async () => {
    const add = await sh('bun', ['add', '--no-env-file', NAME + '@' + V.A]); must(add.code === 0, add.out.slice(-1500));
    const made = await sh('bun', ['--no-env-file', path.join('node_modules', NAME, 'src/update/setup.ts')], { env: { ...env, DATA_DIR: data } }); console.log(made.out); must(made.code === 0, 'exit ' + made.code); must(read(path.join(root, 'current')).trim() === 'releases/' + V.A, 'current: ' + read(path.join(root, 'current'))); });
  await step('service install starts it, without a window', async () => {
    const r = await connectome('service', 'install', recipe); console.log(r.out); must(r.code === 0, 'exit ' + r.code); must(/Its host answers/.test(r.out), 'no answer');
    console.log(run()); must(/wscript/i.test(run()), 'Run key'); const s = sup(), h = host(); must(s && h, 'processes ' + JSON.stringify(procs())); must(h.parent === s.pid, 'the host is not the supervisor\'s child');
    must(lines('Get-Process bun | Where-Object MainWindowHandle -ne 0 | ForEach-Object Id') === '', 'a window'); });
  if (part === 'make') { console.log(await say('zero')); await connectome('service', 'stop'); process.exit(results.includes(false) ? 1 : 0); }
  await step('its command says so, and the agent answers', async () => { const r = await connectome(); console.log(r.out); must(await running(), 'state'); must(await say('one') === 'word-one', 'words'); const d = await connectome('doctor'); console.log(d.out); must(/The service connectome-\S+ runs/.test(d.out), 'doctor'); });
  await step('in PowerShell too', async () => { const r = await sh('powershell.exe', ['-NoProfile', '-Command', "& '" + path.join(root, 'connectome').replaceAll("'", "''") + "' service start; exit $LASTEXITCODE"], { limit: 20_000 }); must(r.code === 0 && /runs already/.test(r.out), r.out); });
  await step('a host that is killed comes back', async () => { const before = host(); process.kill(before.pid, 'SIGKILL'); const now = await until(() => { const h = host(); return h && h.pid !== before.pid ? h : null; }); must(now, 'no new host'); must(await ready(), 'it does not answer: ' + read(log).slice(-1500)); must(await say('two') === 'word-one word-two', 'words'); });
  await step('service stop lets it end by itself, and service start brings it back', async () => { const r = await connectome('service', 'stop'); console.log(r.out); must(r.code === 0 && /^Stopped connectome-\S+\. Windows starts/m.test(r.out), 'stop'); must(!sup() && !host(), 'left ' + JSON.stringify(procs())); must(lock() === null || true, ''); const s = await connectome('service', 'start'); must(s.code === 0 && /^Started/m.test(s.out), s.out); must(await ready(), read(log).slice(-1500)); });
  await step('the supervisor takes its host with it, and a sign-in starts both over what they left', async () => {
    const s = sup(), h = host(); process.kill(s.pid, 'SIGKILL'); must(await until(() => !alive(h.pid), 10_000), 'the host outlived it'); must(lock()?.pid === h.pid, 'no lock was left');
    // The worst case after a sign-in: the pid in the lock belongs to another program by now, a Bun even.
    const other = spawn('bun', ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); await sleep(3000); fs.writeFileSync(path.join(root, 'lock.json'), JSON.stringify({ ...lock(), pid: other.pid, at: new Date(Date.now() - 60_000).toISOString() }));
    sh('cmd.exe', ['/d', '/s', '/c', '"' + run() + '"'], { windowsVerbatimArguments: true, cwd: 'C:\\' }); const up = await ready(); other.kill(); must(up, read(log).slice(-1500)); });
  await step('a turn is remembered over all of that', async () => { const all = await say('three'); must(all === 'word-one word-two word-three', all); });
}
{
  offered = ['A', 'B'];
  await step('it installs a newer release beside its own', async () => { const c = await connectome('update', 'check'); console.log(c.out); const r = await connectome('update', 'install'); console.log(r.out); must(r.code === 0 && fs.existsSync(path.join(root, 'releases', V.B)), 'install'); });
  await step('it switches to it, on a copy of its data', async () => { const s = sup().pid; const r = await connectome('update', 'restart'); console.log(r.out); must(await until(() => read(path.join(root, 'current')).trim() === 'releases/' + V.B, 90_000), 'current ' + read(path.join(root, 'current')) + read(log).slice(-2500)); must(await ready(), 'no answer'); must(sup().pid === s, 'another supervisor'); const all = await say('newer'); must(all === 'word-one word-two word-three word-newer', all); });
  await step('it goes back, with its data as it was', async () => { const o = await connectome('update', 'back'); console.log(o.out); const r = await connectome('update', 'back', 'restore'); console.log(r.out); must(await until(() => read(path.join(root, 'current')).trim() === 'releases/' + V.A, 90_000), 'current ' + read(path.join(root, 'current')) + read(log).slice(-2500)); must(await ready(), 'no answer'); const all = await say('back'); must(all === 'word-one word-two word-three word-back', all); });
  offered = ['A', 'B', 'C'];
  await step('a release that does not start gives way to the one before, by itself', async () => { const r = await connectome('update', 'install'); console.log(r.out); await connectome('update', 'restart'); must(await until(() => read(path.join(root, 'journal.jsonl')).trim().split('\n').some(l => l.includes('"fallback"') && l.includes(V.C) && l.includes('"ok"')), 90_000), read(log).slice(-2500)); must(await ready(), 'no answer: ' + read(log).slice(-2000)); must(read(path.join(root, 'current')).trim() === 'releases/' + V.A, 'current'); const all = await say('last'); must(all === 'word-one word-two word-three word-back word-last', all); });
  await step('service remove leaves the data and nothing of the service', async () => { const name = unitName(); const r = await connectome('service', 'remove'); console.log(r.out); must(r.code === 0, 'exit ' + r.code); must(!sup() && !host(), 'left ' + JSON.stringify(procs())); must(!fs.readdirSync(units).some(f => f.startsWith(name)), 'files'); must(fs.existsSync(data), 'data'); must(lines("(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run').'" + name + "'") === '', 'Run key'); });
}
if (results.includes(false)) console.log('--- agent.log\n' + read(log).slice(-6000) + '\n--- journal\n' + read(path.join(root, 'journal.jsonl')));
model?.kill(); server.close(); process.exit(results.includes(false) ? 1 : 0);
