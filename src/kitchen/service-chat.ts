import fs from 'node:fs';
import path from 'node:path';
import { createConnection } from 'node:net';
import { createInterface } from 'node:readline';
import { ReadStream } from 'node:tty';
import { stripVTControlCharacters } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { KitchenError } from './errors.js';
import type { Context, Outcome } from './ops.js';

const events = ['lifecycle', 'inference:speech', 'inference:exhausted', 'inference:aborted', 'command-output'];
const clean = (s: string) => stripVTControlCharacters(s).replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/gu, '');

/** The service owns the store and inference. A terminal owns only its IPC connection. */
export async function serviceChat(ctx: Context, terminal: number): Promise<Outcome> {
  const dir = ctx.decl.paths.data_dir, file = path.join(dir, 'ipc.sock');
  const unavailable = () => new KitchenError('E_UNIT', 'Cannot attach to the Host. Check systemctl --user status ' + ctx.unit);
  for (let i = 0; i < 50 && !fs.existsSync(file); i++) await sleep(100);
  const parent = fs.lstatSync(dir, { throwIfNoEntry: false });
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!parent?.isDirectory() || parent.uid !== ctx.uid || (parent.mode & 0o022) ||
      !stat?.isSocket() || stat.uid !== ctx.uid || fs.realpathSync(dir) !== dir) throw unavailable();

  const socket = createConnection(file);
  const send = (body: object) => socket.write(JSON.stringify(body) + '\n');
  const fd = fs.openSync('/proc/self/fd/' + terminal, fs.constants.O_RDONLY | fs.constants.O_NOCTTY);
  const input = new ReadStream(fd);
  const output = process.stdout;
  let ready = false, detached = false, pending = '';
  let reader: ReturnType<typeof createInterface> | undefined;
  const detach = () => { detached = true; socket.destroy(); };
  const display = (text: string) => {
    output.write('\r\x1b[2K' + clean(text) + '\n');
    reader?.prompt(true);
  };
  const connectTimer = setTimeout(() => socket.destroy(), 10000);
  try {
    socket.setEncoding('utf8');
    for await (const chunk of socket) {
      pending += String(chunk);
      for (;;) {
        const end = pending.indexOf('\n');
        if (end < 0) break;
        const line = pending.slice(0, end);
        pending = pending.slice(end + 1);
        const e = JSON.parse(line);
        if (!e || e.replay) continue;
        if (!ready && e.type === 'lifecycle' && e.phase === 'ready') {
          clearTimeout(connectTimer);
          ready = true;
          send({ type: 'subscribe', events });
          reader = createInterface({ input, output, terminal: true, historySize: 50, prompt: '› ' });
          reader.on('line', text => {
            if (/^\/\s*(?:quit|q|exit|detach)(?:\s|$)/u.test(text.trim())) return detach();
            if (text.trim()) send(text.startsWith('/') ? { type: 'command', command: text } : { type: 'text', content: text, terminal: true });
            reader?.prompt();
          });
          reader.on('SIGINT', detach);
          reader.on('close', detach);
          display(ctx.decl.name + '  ·  Connected to background Host  ·  /help  ·  /detach or Ctrl+C to leave');
        } else if (ready && e.type === 'inference:speech' && typeof e.content === 'string') display(e.content);
        else if (ready && e.type === 'command-output' && typeof e.text === 'string') display(e.text);
        else if (ready && e.type === 'inference:exhausted') display('The turn failed. Check the service log.');
        else if (ready && e.type === 'inference:aborted') display('Turn stopped.');
      }
      if (pending.length > 16 * 1024 * 1024) throw unavailable();
    }
  } catch {
    if (!detached) throw unavailable();
  } finally {
    clearTimeout(connectTimer);
    socket.destroy();
    reader?.removeAllListeners('close');
    reader?.close();
    input.destroy();
  }
  if (!ready || !detached) throw unavailable();
  output.write('\nDetached. The background Host stays active.\n');
  return { status: 0, core: { changed: false, attached: true } };
}
