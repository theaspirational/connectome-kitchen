/**
 * The agent's shell on Windows: one MCP tool that runs a PowerShell command and gives back what it wrote.
 *
 * Which PowerShell, the UTF-8 line and the exit rule for Windows PowerShell 5.1 follow pi's powershell tool
 * (github.com/badlogic/pi-mono, MIT, Copyright (c) 2025 Mario Zechner).
 */
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';

const KEEP = 30_000, SYSTEM = process.env.SystemRoot || 'C:\\Windows';
const inbox = path.win32.join(SYSTEM, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const newer = path.win32.join(process.env.ProgramFiles || 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe');
const shell = fs.existsSync(newer) ? newer : inbox;
const UTF8 = 'try { [Console]::OutputEncoding = [Text.Encoding]::UTF8; $OutputEncoding = [Text.Encoding]::UTF8 } catch {}\n';
// 5.1 makes an error record of every line a program writes to stderr: such a record alone is no failure.
const VERDICT = '\n;\nif ($?) { exit 0 }\nif (($LASTEXITCODE -eq 0) -and ("$($Error[0].FullyQualifiedErrorId)" -like "NativeCommandError*")) { exit 0 }\n'
  + 'if ($LASTEXITCODE) { exit $LASTEXITCODE }\nexit 1';

const TOOL = {
  name: 'run',
  description: 'Run a PowerShell command on this Windows computer and get its output (stdout and stderr together) and exit code. '
    + 'Each call is a new PowerShell (' + (shell === newer ? '7' : 'Windows PowerShell 5.1: no && and ||, no ternary') + '): variables and the current folder are not kept, '
    + 'so give `folder`. A program that asks for input gets none. A command that runs longer than `seconds` is ended with everything it started.',
  inputSchema: { type: 'object', required: ['command'], properties: {
    command: { type: 'string', description: 'The PowerShell command or script.' },
    folder: { type: 'string', description: 'The folder to run in. Default: the agent\'s files.' },
    seconds: { type: 'number', description: 'The longest it may run, 1 to 600. Default 60.' } } },
};

export function run({ command, folder, seconds = 60 }) {
  return new Promise(done => {
    if (typeof command !== 'string' || !command.trim()) return done({ failed: true, text: 'command is empty' });
    // As base64 the command arrives whole, whatever quotes and letters it has. A long one goes by a file: a command line ends at 32,767 characters.
    const script = UTF8 + command + (command.endsWith('`') ? '' : VERDICT);
    let encoded = Buffer.from(script, 'utf16le').toString('base64'), file;
    if (encoded.length > 30_000) {
      file = path.join(process.env.TEMP || '.', 'connectome-' + process.pid + '-' + Date.now() + '.ps1');
      fs.writeFileSync(file, '\ufeff' + script, { flag: 'wx' });
    }
    const limit = Math.min(600, Math.max(1, Number(seconds) || 60)) * 1000;
    // PowerShell 5.1 given the module folders of a PowerShell 7 above it lacks its own commands. Without the variable each finds its own.
    const env = Object.fromEntries(Object.entries({ ...process.env, POWERSHELL_TELEMETRY_OPTOUT: '1' }).filter(([key]) => key.toLowerCase() !== 'psmodulepath'));
    const child = spawn(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...(file ? ['-File', file] : ['-EncodedCommand', encoded])],
      { cwd: folder || process.cwd(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env });
    let head = '', tail = '', dropped = 0, late = false, over = false;
    const take = text => {
      const room = Math.max(0, KEEP / 2 - head.length); head += text.slice(0, room); tail += text.slice(room);
      if (tail.length > KEEP / 2) { dropped += tail.length - KEEP / 2; tail = tail.slice(-KEEP / 2); }
    };
    // -EncodedCommand turns PowerShell's own progress and errors on stderr into XML; what programs write there stays text.
    const plain = text => text.includes('#< CLIXML') ? clixml(text) : text;
    let errors = '';
    child.stdout.setEncoding('utf8').on('data', take);
    child.stderr.setEncoding('utf8').on('data', text => { if (errors.length < KEEP) errors += text; });
    const end = (code, why) => {
      if (over) return; over = true; clearTimeout(timer);
      if (file) fs.rmSync(file, { force: true });
      take(plain(errors));
      const text = (head + (dropped ? '\n[... ' + dropped + ' characters left out ...]\n' : '') + tail).trim();
      done({ failed: code !== 0, text: (why ?? 'exit code ' + code) + (text ? '\n' + text : '\n(no output)') });
    };
    const timer = setTimeout(() => {
      late = true; spawnSync(path.win32.join(SYSTEM, 'System32', 'taskkill.exe'), ['/F', '/T', '/PID', String(child.pid)], { windowsHide: true });
      // A program that got away from the tree can hold the pipes open.
      setTimeout(() => end(null, 'ended after ' + limit / 1000 + ' seconds'), 2000);
    }, limit);
    child.once('error', error => end(null, 'could not start PowerShell in ' + (folder || process.cwd()) + ': ' + error.message));
    child.once('close', code => end(code, late ? 'ended after ' + limit / 1000 + ' seconds' : undefined));
  });
}

/** The error texts of PowerShell's XML, without its progress records. */
export function clixml(text) {
  const errors = [...text.matchAll(/<S S="(?:Error|Warning)">([\s\S]*?)<\/S>/gu)].map(m => m[1]
    .replace(/_x([0-9A-F]{4})_/gu, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&amp;', '&'));
  const rest = text.replace(/#< CLIXML\s*/gu, '').replace(/<Objs[\s\S]*?<\/Objs>/gu, '');
  return (rest + errors.join('')).trim() + '\n';
}

const say = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
async function answer(line) {
  let ask; try { ask = JSON.parse(line); } catch { return; }
  const { id, method, params } = ask;
  if (id === undefined) return;
  if (method === 'initialize') return say({ id, result: { protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'powershell', version: '1' } } });
  if (method === 'ping') return say({ id, result: {} });
  if (method === 'tools/list') return say({ id, result: { tools: [TOOL] } });
  if (method === 'tools/call' && params?.name === 'run') {
    const { failed, text } = await run(params.arguments ?? {});
    return say({ id, result: { content: [{ type: 'text', text }], isError: failed } });
  }
  say({ id, error: { code: -32601, message: 'unknown: ' + method } });
}
if (import.meta.main) createInterface({ input: process.stdin }).on('line', line => { void answer(line); }).on('close', () => process.exit(0));
