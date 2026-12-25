import fs from 'node:fs';
import path from 'node:path';
import { accountInfo } from '../io/account.js';
import { accountPath } from './account-path.js';

/** The one folder an agent lives in: its settings, credentials, memory, conversation, program and downloads. */
export const agentFolder = (home: string, name: string): string => home + '/connectome/' + name;

/** This account's agents, by the name of their folder: those in ~/connectome, and the one place of releases up to v0.1.0-rc.5. */
export function agents(): Map<string, string> {
  const { homedir } = accountInfo(), all = agentFolder(homedir, ''), found = new Map<string, string>();
  let names: string[] = [];
  try { names = fs.readdirSync(all).filter(name => NAME.test(name)).sort(); } catch { /* none */ }
  for (const file of [...names.map(name => path.join(all, name, 'agent.yaml')), path.join(homedir, 'bundle-memory', 'agent.yaml')])
    if (fs.existsSync(file) && !found.has(path.basename(path.dirname(file)))) found.set(path.basename(path.dirname(file)), file);
  return found;
}
const NAME = /^[a-z0-9][a-z0-9-]*$/u;

const quote = (word: string) => /^[A-Za-z0-9_@%+=:,./-]+$/u.test(word) ? word : "'" + word.replaceAll("'", "'\\''") + "'";

/** `kitchen <op> <name>` for an agent that is found by its name, and `kitchen <op> --decl <file>` for one elsewhere. */
export function agentCommand(op: string, decl: string): string {
  const name = path.basename(path.dirname(decl));
  return 'kitchen ' + op + ' ' + (agents().get(name) === decl ? name : '--decl ' + quote(decl));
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
