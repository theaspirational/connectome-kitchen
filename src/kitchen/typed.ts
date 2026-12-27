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
 * A link in ~/connectome to an agent that is elsewhere: by it the agent has its name, and `kitchen uninstall` finds it when it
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
  return 'kitchen ' + op + ' ' + (name ?? '--decl ' + quote(decl));
}

/** A path as a person writes it: from ~ where it lies under home. */
export function homely(file: string): string {
  const { homedir } = accountInfo();
  return file.startsWith(homedir + '/') ? '~' + file.slice(homedir.length) : file;
}

/** A `kitchen ...` command as this person can type it: by the launcher's path where their PATH does not find it. */
export function typed(command: string): string {
  if (!command.startsWith('kitchen ')) return command;
  const { homedir } = accountInfo(), bin = path.join(homedir, '.local/bin');
  if (accountPath().split(':').includes(bin) || !fs.existsSync(path.join(bin, 'kitchen'))) return command;
  return '~/.local/bin/' + command;
}
