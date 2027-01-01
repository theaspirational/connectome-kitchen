/**
 * A plain chat with a running agent, for a Host without a terminal client of its own (src/attach.ts): lines in, text out, over
 * the socket that every headless Host has in its data directory (JSON Lines; connectome-host docs/fleet-protocol.md). The
 * socket takes one client at a time, and leaving it changes nothing for the agent.
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import tty from 'node:tty';
import { clearLine, createInterface, cursorTo } from 'node:readline';
import { MAC, terminalPath } from '../io/platform.js';
import { KitchenError } from './errors.js';
import { isObj } from './recipe.js';

const EVENTS = ['lifecycle', 'inference:tokens', 'inference:completed', 'inference:failed', 'inference:exhausted', 'tool:started', 'ops:alert'];
const LINE_LIMIT = 64 << 20;
const word = (value: unknown): string => typeof value === 'string' ? value : '';
/** Text that others wrote shows as text: nothing in it moves the cursor or changes the terminal. */
const plain = (text: string): string => text.replace(/\r\n?/gu, '\n').replace(/\t/gu, '    ').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/gu, '');

const LEAVE = /^\/(?:detach|quit|exit)$/u;
export interface LineChatStreams { input: NodeJS.ReadableStream; output: NodeJS.WritableStream & { columns?: number } }

export async function lineChat(dataDir: string, uid: number, terminal: number, given?: LineChatStreams): Promise<void> {
  const file = path.join(dataDir, 'ipc.sock'), info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!info?.isSocket() || info.uid !== uid) throw new KitchenError('E_CHECK', 'the agent runs, but does not take a chat yet. Try again in a few seconds.');
  const { input, output } = given ?? { input: new tty.ReadStream(fs.openSync(terminalPath(terminal), fs.constants.O_RDONLY | fs.constants.O_NOCTTY)), output: process.stdout };
  const socket = net.createConnection(file);
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve).once('error', () => reject(new KitchenError('E_CHECK', 'the agent runs, but does not take a chat yet. Try again in a few seconds.')));
  });
  const send = (message: Record<string, unknown>) => socket.write(JSON.stringify(message) + '\n');
  const screen = createInterface({ input, output, prompt: '> ', terminal: true });
  const end = () => { if (!given) (input as tty.ReadStream).destroy(); };
  const width = () => Math.max(20, (output.columns || 80) - 1);
  /** Whole lines go above the one that the person is writing. */
  const above = (text: string) => { cursorTo(output, 0); clearLine(output, 0); output.write(text + '\n'); screen.prompt(true); };
  let agent = '', speaking = false, held = '';
  const say = (text: string, end = false) => {
    held += plain(text);
    const lines: string[] = [];
    for (;;) {
      const newline = held.indexOf('\n'), most = width();
      if (newline >= 0 && newline <= most) { lines.push(held.slice(0, newline)); held = held.slice(newline + 1); }
      else if (held.length > most) {
        const space = held.lastIndexOf(' ', most), cut = space > 0 ? space : most;
        lines.push(held.slice(0, cut)); held = held.slice(space > 0 ? cut + 1 : cut);
      } else break;
    }
    if (end && held) { lines.push(held); held = ''; }
    if (lines.length) above(lines.join('\n'));
  };
  const quiet = () => { if (speaking) { say('', true); above(''); } speaking = false; };
  const hear = (event: Record<string, unknown>) => {
    const own = word(event.agentName) === agent;
    switch (event.type) {
      case 'lifecycle':
        if (event.phase === 'ready') {
          agent = word(event.agent);
          send({ type: 'subscribe', events: EVENTS });
          above('Type a message and press Enter. /detach leaves, /help lists the agent\'s own commands.' + (event.idle === false && event.turnWork === true ? '\nIt is busy with something now, and answers after that.' : '') + '\n');
        } else if (event.phase === 'exiting') { quiet(); above('The agent stops (' + plain(word(event.reason)) + ').'); }
        break;
      case 'inference:tokens':
        if (!own || event.blockType !== 'text' || event.replay === true) break;
        if (!speaking) { speaking = true; above('\n' + plain(agent) + ':'); }
        say(word(event.content));
        break;
      case 'inference:completed': if (own) quiet(); break;
      case 'tool:started': if (event.replay !== true && (own || !event.agentName)) { quiet(); above('  uses ' + plain(word(event.tool) || word(event.toolName) || 'a tool').replace(/--/u, ' ')); } break;
      case 'inference:failed': case 'inference:exhausted':
        if (own && event.replay !== true) { quiet(); above('It could not answer: ' + (plain(word(event.error) || word(event.reason) || word(event.message)).split('\n')[0]!.slice(0, 400) || 'the model gave an error') + '\n'); }
        break;
      case 'ops:alert': if (event.replay !== true && word(event.message)) above('! ' + plain(word(event.message)).split('\n')[0]!.slice(0, 400)); break;
      case 'command-output': above(plain(word(event.text))); break;
    }
  };
  let left = false;
  await new Promise<void>((resolve, reject) => {
    const parts: Buffer[] = [];
    let size = 0;
    socket.on('data', chunk => {
      for (let from = 0; from < chunk.length;) {
        const at = chunk.indexOf(10, from), piece = chunk.subarray(from, at < 0 ? chunk.length : at);
        parts.push(piece); size += piece.length;
        if (size > LINE_LIMIT) return void socket.destroy();
        if (at < 0) break;
        const line = Buffer.concat(parts).toString();
        parts.length = 0; size = 0; from = at + 1;
        try { const event: unknown = JSON.parse(line); if (isObj(event as never)) hear(event as Record<string, unknown>); } catch { /* not a line of the protocol */ }
      }
    });
    socket.once('error', () => { /* close follows */ });
    socket.once('close', () => { if (left) resolve(); else reject(new KitchenError('E_CHECK', 'the chat ended: the agent stopped, or another chat with it was opened. Whether your last message arrived, the next chat shows.')); });
    // What is pasted comes as several lines at once and is one message.
    let lines: string[] = [], timer: NodeJS.Timeout | undefined;
    const flush = () => {
      timer = undefined;
      const text = lines.join('\n').trim();
      lines = [];
      if (!text) return screen.prompt();
      send(/^\/[a-z]/u.test(text) && !text.includes('\n') ? { type: 'command', command: text } : { type: 'text', content: text, from: 'console' });
      screen.prompt();
    };
    // Ending the terminal's stream inside its own callback leaves no read of it behind, on which a Mac waits for one more key.
    const leave = () => { left = true; clearTimeout(timer); screen.close(); end(); socket.end(() => socket.destroy()); };
    screen.on('line', line => { if (!lines.length && LEAVE.test(line.trim())) return leave(); lines.push(line); clearTimeout(timer); timer = setTimeout(flush, 30); });
    screen.on('SIGINT', leave);
    screen.on('close', () => { if (!left) leave(); });
  }).finally(() => { screen.close(); if (!MAC) end(); }); // on a Mac, closing a terminal that is being read from waits: the process ends in a moment anyway
}
