/**
 * The two connectors on this machine without an agent: Telegram's private media directory under Bun, which runs it in a
 * release, and each release package started by its own launcher and spoken to over stdio.
 *   bun test/install/connectors.mjs <telegram-bot-mcpl dist/src> <agent.bundle>      (after bun run build)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { unpack } from '../../dist/kitchen/store.js';

const [dist, bundle] = process.argv.slice(2).map(word => path.resolve(word));
const work = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'connectors-')), at = (...parts) => path.join(work, ...parts);

const { MediaStore } = await import(path.join(dist, 'media-store.js'));
fs.mkdirSync(at('media'), { mode: 0o700 });
const store = new MediaStore(at('media'), { maxFileBytes: 1024, maxTotalBytes: 4096 }), bytes = Buffer.from('%PDF-1.7\n');
const saved = await store.save(bytes, 'application/pdf');
assert.deepEqual([fs.readFileSync(saved.path), fs.statSync(saved.path).mode & 0o777, fs.readdirSync(at('media')).length], [bytes, 0o600, 1]);
assert.equal((await store.save(bytes, 'application/pdf')).reused, true);
fs.renameSync(at('media'), at('real')); fs.symlinkSync(at('real'), at('media'));
await assert.rejects(store.save(Buffer.from('other'), 'text/plain'), /real directory, not a link/u);
fs.unlinkSync(at('media')); fs.mkdirSync(at('media')); fs.chmodSync(at('media'), 0o755);
await assert.rejects(store.save(Buffer.from('other'), 'text/plain'), /must be private/u);
console.log('media directory ok');

/** Starts the release's package and returns the results of `calls`. */
async function talk(name, args, env, calls) {
  fs.mkdirSync(at(name)); await unpack(at('release', name + '.gz'), at(name));
  const child = spawn(at(name, 'launch-' + name), args.map(arg => arg.replace('@', at(name) + '/')), { stdio: ['pipe', 'pipe', 'inherit'], env: { PATH: '/usr/bin:/bin', HOME: os.homedir(), ...env } });
  const waiting = new Map(); let id = 0, held = '';
  child.stdout.on('data', chunk => {
    held += chunk;
    for (let cut; (cut = held.indexOf('\n')) >= 0; held = held.slice(cut + 1)) { const reply = JSON.parse(held.slice(0, cut)); waiting.get(reply.id)?.(reply.result); }
  });
  const call = (method, params) => new Promise((ok, no) => {
    waiting.set(++id, ok); setTimeout(() => no(new Error(name + ': no answer to ' + method)), 30_000).unref();
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const results = [await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })];
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  if (calls.length) results[0].tools = (await call('tools/list', {})).tools;
  for (const [tool, input] of calls) results.push(JSON.stringify(await call('tools/call', { name: tool, arguments: input })));
  child.stdin.end();
  await new Promise(ok => child.once('exit', ok));
  return results;
}
execFileSync('git', ['clone', '-q', '-b', 'main', bundle, at('release')]);
const [hello, ran] = await talk('shell', ['@dist/src/mcp/mcp-stdio-server.js', '--disable-screenshot'], {}, [['runCommand', { sessionId: 'a', command: 'echo "$((40+2)) $(uname -s) привіт"; tty' }]]);
assert.equal(hello.serverInfo.name, 'terminal-sessions-mcp');
assert.match(ran, new RegExp('42 ' + os.type() + ' привіт.*/dev/', 'u'));
assert.equal(/macOS shows the person a window/u.test(hello.tools.find(tool => tool.name === 'runCommand').description), os.type() === 'Darwin', 'what macOS asks is said on a Mac only');
console.log('shell ok: ' + ran.slice(0, 200));
// A made-up token: the connector answers its host before it has reached Telegram, and ends with its input.
const [telegram] = await talk('telegram', ['@dist/src/index.js'], { TELEGRAM_BOT_TOKEN: '100:not_a_real_token_for_the_test', TELEGRAM_ALLOWED_CHAT_IDS: '5', TELEGRAM_ALLOWED_USER_IDS: '5', TELEGRAM_STATE_FILE: at('telegram-state.json') }, []);
assert.equal(telegram.serverInfo.name, 'telegram-mcpl');
console.log('telegram ok');
fs.rmSync(work, { recursive: true });
