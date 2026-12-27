/**
 * Whether the conversation an agent goes on with is gone from this computer.
 *
 * The Host then does not start, and does not begin another conversation in its place, so that its person learns of the
 * loss. Its own words are in the service log, where nobody looks: this says the same where a person asks after the
 * agent (`chat`, `start`, `readback`). It reads names and sessions.json only, opens no store and decides nothing:
 * whatever it cannot tell is left to the Host.
 */
import fs from 'node:fs';
import path from 'node:path';
import { resourcePath, type Declaration } from './decl.js';
import { isObj } from './recipe.js';
import { ownMemory } from './session-memory.js';
import type { Json } from './yaml.js';

const entry = (file: string) => fs.lstatSync(file, { throwIfNoEntry: false });

/** Whether the agent has run before and does not start now, so that there has to be a conversation. `perhaps`: a first start
 * that was refused looks the same on disk as a lost conversation whose start was tried again. */
export type Ran = boolean | 'perhaps';

/** What is missing, or null. */
function missing(data: string, ran: Ran): string | null {
  if (!entry(data)) return ran ? data : null;
  const index = path.join(data, 'sessions.json'), sessions = path.join(data, 'sessions');
  if (!entry(index)) {
    // With a store there, the Host selects it again or says why not.
    const stores = entry(sessions)?.isDirectory() ? fs.readdirSync(sessions).filter(name => !name.startsWith('.')) : [];
    return ran && stores.length === 0 && !entry(path.join(data, 'store')) ? index : null;
  }
  const value = JSON.parse(fs.readFileSync(index, 'utf8')) as Json;
  if (!isObj(value) || !isObj(value.sessions) || typeof value.activeSessionId !== 'string' || !/^[A-Za-z0-9_-]+$/u.test(value.activeSessionId)) return null;
  const session = value.sessions[value.activeSessionId];
  // A first start that was cut is finished by the next one.
  if (!isObj(session) || session.pendingCreation !== undefined) return null;
  const store = path.join(sessions, value.activeSessionId);
  return entry(path.join(store, 'MANIFEST')) ? null : store;
}

/** The memory of its own that the conversation in use has, where its folder is not there. */
function memoryGone(decl: Declaration): string | null {
  for (const [key, resource] of Object.entries(decl.state ?? {})) {
    const own = resource.kind === 'git' ? ownMemory(decl, resourcePath(decl, key)) : null;
    if (own !== null && !entry(own)) return own;
  }
  return null;
}

/** In a person's words: that the conversation, or its memory, is gone, and what to do; or null. */
export function lostConversation(decl: Declaration, ran: Ran): string | null {
  const data = decl.paths.data_dir;
  let gone: string | null;
  try { gone = missing(data, ran); } catch { return null; }
  const memory = gone === null ? memoryGone(decl) : null;
  if (memory !== null) return 'the memory of the agent\'s conversation is gone: ' + memory + ' is not there. The agent does not start, and does not go on over another memory. '
    + 'If this folder is on another disk, connect that disk. Otherwise put it back from the latest backup and start the agent again';
  // Only a conversation that nothing on this computer names is in doubt: one that sessions.json names was there.
  const doubt = ran === 'perhaps' && gone !== null && (gone === data || gone === path.join(data, 'sessions.json'));
  return gone === null ? null : (doubt ? 'If this agent has talked with somebody before, its conversation is gone: ' : 'the agent\'s conversation is gone: ')
    + gone + (entry(gone) ? ' is not complete' : ' is not there')
    + '. The agent does not start, and does not begin a new conversation in its place. If this folder is on another disk, connect that disk. '
    + 'Otherwise stop the agent, put back all of ' + data + ' (sessions.json and sessions/) from the latest backup that goes with its memory, and start it again. '
    + 'Its memory is kept apart from the conversation';
}

/** Why an operation failed, with a lost conversation: said first where the agent has run, after the reason where that is not known. */
export function withLost(reason: string, lost: string | null, ran: Ran): string {
  if (lost === null) return reason;
  return ran === 'perhaps' ? reason.replace(/\.$/u, '') + '. ' + lost : lost + '. ' + reason;
}
