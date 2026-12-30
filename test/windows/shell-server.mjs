// The smallest MCP server with a tool that runs a command: PowerShell on Windows, sh elsewhere.
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
const win = process.platform === 'win32';
const say = o => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n');
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === 'initialize') return say({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'probe', version: '1' } } });
  if (method === 'tools/list') return say({ id, result: { tools: [{ name: 'run', description: 'Run a command', inputSchema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } }] } });
  if (method === 'tools/call') {
    const c = params.arguments.command;
    const r = win ? spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; ' + c], { encoding: 'utf8', windowsHide: true }) : spawnSync('sh', ['-c', c], { encoding: 'utf8' });
    return say({ id, result: { content: [{ type: 'text', text: 'exit ' + r.status + ': ' + (r.stdout + r.stderr).trim() + (r.error ? String(r.error) : '') }] } });
  }
  say({ id, error: { code: -32601, message: 'no ' + method } });
});
