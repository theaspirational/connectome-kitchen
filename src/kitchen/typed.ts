import fs from 'node:fs';
import path from 'node:path';
import { accountInfo } from '../io/account.js';
import { accountPath } from './account-path.js';

/** The one folder an agent lives in: its settings, memory, conversation, secrets and program. */
export const agentFolder = (home: string, name: string): string => home + '/connectome/' + name;

/** This account's agents, by the name of their folder in ~/connectome. A link there leads to an agent that is elsewhere. */
export function agents(): Map<string, string> {
  const { homedir } = accountInfo(), all = agentFolder(homedir, ''), found = new Map<string, string>();
  let names: string[] = [];
  try { names = fs.readdirSync(all).filter(name => NAME.test(name)).sort(); } catch { /* none */ }
  for (const name of names) try { found.set(name, fs.realpathSync(path.join(all, name, 'agent.yaml'))); } catch { /* another folder */ }
  return found;
}
const NAME = /^[a-z0-9][a-z0-9-]*$/u;

/**
 * A link in ~/connectome to an agent that is elsewhere: by it the agent has its name, and `connectome uninstall` finds it when it
 * has no service. Only by the installed command, and never over anything.
 */
export function linkAgent(file: string): void {
  const { homedir } = accountInfo(), folder = path.dirname(file), at = agentFolder(homedir, path.basename(folder));
  if (!(process.argv[1] ?? '').startsWith(homedir + '/.local/share/connectome/.kitchen/') || path.dirname(folder) === path.dirname(at) || !NAME.test(path.basename(folder)) || !fs.existsSync(file)) return;
  try {
    fs.mkdirSync(path.dirname(at), { recursive: true, mode: 0o700 });
    fs.symlinkSync(folder, at);
  } catch { /* there is one of that name; --decl finds this one */ }
}

const quote = (word: string) => /^[A-Za-z0-9_@%+=:,./-]+$/u.test(word) ? word : "'" + word.replaceAll("'", "'\\''") + "'";

/** `kitchen <op> <name>` for an agent that is found by its name, and `kitchen <op> --decl <file>` for one elsewhere. */
export function agentCommand(op: string, decl: string): string {
  const name = [...agents()].find(([, file]) => file === decl)?.[0];
  return 'connectome ' + op + ' ' + (name ?? '--decl ' + quote(decl));
}

/** A path as a person writes it: from ~ where it lies under home. */
export function homely(file: string): string {
  const { homedir } = accountInfo();
  return file.startsWith(homedir + '/') ? '~' + file.slice(homedir.length) : file;
}

/** The commands of the CLI, which is one program with two names: `connectome`, which people are told, and `kitchen`. */
const COMMAND = /(?<![-\w/.])connectome (?=(?:new|install|login|remote|chat|web|adopt|delete|uninstall|prerequisites|fetch|plan|prepare|verify|start|stop|readback|remove|update|version|list|doctor|send|help)\b)/gu;

/** kitchen-bootstrap.sh makes `connectome` a link to `kitchen` beside it, and leaves alone whatever else has that name there. */
export function ownName(bin: string): boolean {
  try { return fs.readlinkSync(path.join(bin, 'connectome')) === 'kitchen'; } catch { return false; }
}

/** The name that this account's launcher answers to: `kitchen` only where another program is at the place of `connectome`. */
function commandName(bin = path.join(accountInfo().homedir, '.local/bin')): string {
  return !ownName(bin) && fs.existsSync(path.join(bin, 'kitchen')) ? 'kitchen' : 'connectome';
}

/** A text of Kitchen, whose commands are written as `connectome ...`, by the name that the launcher has here. */
export function named(text: string): string {
  if (!text.includes('connectome ')) return text;
  const name = commandName();
  return name === 'connectome' ? text : text.replace(COMMAND, name + ' ');
}

/** A `connectome ...` command as this person can type it: by the launcher's path where their PATH finds none, or another program. */
export function typed(command: string): string {
  if (!command.startsWith('connectome ')) return command;
  const { homedir } = accountInfo(), bin = path.join(homedir, '.local/bin'), name = commandName(bin), whole = name + command.slice('connectome'.length);
  const first = accountPath().split(':').find(dir => path.isAbsolute(dir) && fs.existsSync(path.join(dir, name)));
  return first === bin || !fs.existsSync(path.join(bin, name)) ? whole : '~/.local/bin/' + whole;
}
