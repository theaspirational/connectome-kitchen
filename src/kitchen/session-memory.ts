/**
 * Which folder the memory in use lies in. `/session new` gives a new conversation a clean memory of its own, beside the
 * one that Kitchen made and named after the conversation (`memory` and `memory-1a2b3c4d`), and the Host names it in the
 * conversation's entry of sessions.json. Kitchen's record of ownership stays on the folder that it made; what it checks
 * of a memory, it checks of the one in use. This reads sessions.json only. What it cannot read is left to the Host, which
 * then opens no conversation.
 */
import fs from 'node:fs';
import path from 'node:path';
import { resourcePath, type Declaration } from './decl.js';
import { isObj, type Obj } from './recipe.js';
import type { Json } from './yaml.js';

function index(decl: Declaration): Obj | null {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(decl.paths.data_dir, 'sessions.json'), 'utf8')) as Json;
    return isObj(value) && isObj(value.sessions) ? value : null;
  } catch { return null; }
}
/** The folder that a conversation's entry names beside `installed`, or null: it uses the installed one, or another resource is meant. */
function named(installed: string, entry: Json | undefined): string | null {
  const name = isObj(entry) ? entry.memory : undefined, base = path.basename(installed);
  return typeof name === 'string' && name.startsWith(base + '-') && /^[0-9a-f]{8}$/u.test(name.slice(base.length + 1))
    ? path.join(path.dirname(installed), name) : null;
}

/** The folder of the memory that the selected conversation uses in place of the installed one, or null where it is that one. */
export function ownMemory(decl: Declaration, installed: string): string | null {
  const value = index(decl), active = value?.activeSessionId;
  return value && typeof active === 'string' && Object.hasOwn(value.sessions as Obj, active) ? named(installed, (value.sessions as Obj)[active]) : null;
}

/** The folders of every memory of the agent, the installed one first. */
export function memories(decl: Declaration, installed: string): string[] {
  const rest = Object.values((index(decl)?.sessions ?? {}) as Obj).flatMap(entry => named(installed, entry) ?? []);
  return [installed, ...new Set(rest.sort())];
}

/** The folders of all its memories that are there, as the Host has them in its list of what a switch copies. */
export const memoryPlaces = (decl: Declaration): string[] => Object.entries(decl.state ?? {}).filter(([, { kind }]) => kind === 'git').flatMap(([key]) => memories(decl, resourcePath(decl, key)))
  .filter(each => fs.lstatSync(each, { throwIfNoEntry: false })?.isDirectory()).map(each => fs.realpathSync(each));
