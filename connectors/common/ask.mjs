/**
 * Asks the person at this computer, in a window of the system's own, and keeps what they answered. The agent has no part in
 * it: the question goes past the model, and what the model is told is only how it ended.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const MAC = process.platform === 'darwin';
/** How long a question stands. A tool call of the Host waits longer than that (requestTimeoutMs in the recipe). */
export const ASK_SECONDS = 120;

/** One line, without what could make it look like something else. What is too long loses its middle, and shows that: the end says most about a host and a program. */
export function plain(text, limit = 120) {
  const line = String(text).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').trim(), part = Math.floor((limit - 3) / 2);
  return line.length <= limit ? line : line.slice(0, part) + ' … ' + line.slice(-part);
}

const run = (file, args, signal, env) => new Promise(done => execFile(file, args, { timeout: (ASK_SECONDS + 10) * 1000, signal, env }, (error, stdout) =>
  done({ code: error ? typeof error.code === 'number' ? error.code : undefined : 0, missing: error?.code === 'ENOENT', stdout: String(stdout).trim() })));

/**
 * The system's own alert, which stands in front of every window and takes no key that the person is typing elsewhere (a dialog of
 * osascript opens behind the window they work in). The words are arguments of the script and no part of it.
 */
const SCRIPT = `ObjC.import('CoreFoundation');
ObjC.bindFunction('CFUserNotificationDisplayAlert', ['int', ['double', 'unsigned long', 'void *', 'void *', 'void *', 'id', 'id', 'id', 'id', 'id', 'unsigned long *']]);
function run([title, text, first, second, third]) {
  const pressed = Ref();
  const failed = $.CFUserNotificationDisplayAlert(${ASK_SECONDS}, 2, null, null, null, $(title), $(text), $(first), $(second), $(third), pressed);
  return failed ? 'failed' : [first, second, third, ''][pressed[0] & 3];
}`;
const NO = "Don't Allow", NOW = 'Allow for an Hour', ALWAYS = 'Always Allow';

/**
 * 'no', 'now', 'always', or undefined where nobody answered; throws where no window can be shown.
 * `env` has the display on Linux (display.mjs).
 */
export async function ask(title, text, { signal, env = process.env } = {}) {
  let said;
  if (MAC) {
    const { code, stdout } = await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', SCRIPT, title, text, NO, ALWAYS, NOW], signal, env);
    if (code !== 0 || stdout === 'failed') throw new Error('the question could not be shown on the screen');
    said = stdout;
  } else {
    if (!env.DISPLAY && !env.WAYLAND_DISPLAY) throw new Error('there is no screen here to ask on');
    // Zenity reads both markup and backslashes in it.
    const escaped = text.replaceAll('\\', '\\\\').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    const { code, missing, stdout } = await run('/usr/bin/zenity', ['--question', '--icon-name=dialog-warning', '--width=460', '--timeout=' + ASK_SECONDS, '--title=' + title, '--text=' + escaped,
      '--ok-label=' + NOW, '--cancel-label=' + NO, '--extra-button=' + ALWAYS, '--default-cancel'], signal, env);
    if (missing) throw new Error('zenity, which shows the question, is not installed here');
    // 1 is the button that says no, a closed window and, with its words, the extra button; 5 is the end of the time.
    said = code === 0 ? NOW : code === 1 ? stdout || NO : '';
    if (code !== 0 && code !== 1 && code !== 5) throw new Error('the question could not be shown on the screen');
  }
  return said === NOW ? 'now' : said === ALWAYS ? 'always' : said === NO ? 'no' : undefined;
}

/**
 * What the person allowed: some things for an hour, others for good, in `file` (an object from a name to the day it was allowed). A no holds for ten minutes, so that the agent cannot ask until somebody gives in, and after three of them in that time nothing is asked at all. After a question that nobody answered there is none for three minutes.
 */
export class Allowed {
  #now = new Map(); #refused = new Map(); #unanswered = -Infinity;
  constructor(file, { question = ask, clock = Date.now } = {}) { this.file = file; this.question = question; this.clock = clock; }
  #kept() {
    try {
      const kept = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return kept && typeof kept === 'object' && !Array.isArray(kept) ? kept : {};
    } catch { return {}; } // None yet, or damaged: then everything is asked about again.
  }
  /** A clock that was set back does not make a time longer. */
  #since(then, time) { const passed = this.clock() - then; return passed >= 0 && passed < time; }
  has(key) { return this.#since(this.#now.get(key) ?? -Infinity, 3_600_000) || Object.hasOwn(this.#kept(), key); }
  /** Whether something that starts so was allowed for good or is allowed now. */
  hasAny(start) { return [...this.#now.keys(), ...Object.keys(this.#kept())].some(key => key.startsWith(start) && this.has(key)); }
  /** Asks where nothing is known yet, and gives back the answer, or nothing where it was allowed before. Throws, with words for the agent, unless it is allowed. */
  async need(key, name, title, text, how = {}) {
    if (this.has(key)) return;
    const refused = this.#refused.get(key);
    if (refused !== undefined && this.#since(refused, 600_000)) throw new Error(`Your person has just said no to ${name}. Do not ask again now, and do not look for a way around it.`);
    if ([...this.#refused.values()].filter(then => this.#since(then, 600_000)).length >= 3) throw new Error(`${name} needs your person's yes, and they have just said no three times. They are not asked again for ten minutes. Ask them in the chat what they want.`);
    if (this.#since(this.#unanswered, 180_000)) throw new Error(`${name} needs your person's yes, and a minute ago nobody answered on their screen. Tell them in the chat, and try again when they say that they are at the computer.`);
    let answer;
    try { answer = await this.question(title, text, how); }
    catch (error) { throw new Error(`${name} needs your person's yes, and they could not be asked: ${error.message}.`); }
    if (answer === 'no') {
      this.#refused.set(key, this.clock());
      throw new Error(`Your person said no to ${name}. Go on without it, and do not look for a way around it.`);
    }
    if (answer === undefined) this.#unanswered = this.clock();
    if (answer === undefined) throw new Error(`${name} needs your person's yes. A window on their screen asked for ${ASK_SECONDS / 60} minutes and nobody answered. Tell them, and try again when they are at the computer.`);
    this.give(key, answer);
    return answer;
  }
  give(key, answer) {
    if (answer === 'always') {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      const next = this.file + '.' + process.pid;
      fs.writeFileSync(next, JSON.stringify({ ...this.#kept(), [key]: new Date(this.clock()).toISOString().slice(0, 10) }, null, 2) + '\n', { mode: 0o600 });
      fs.renameSync(next, this.file);
    } else this.#now.set(key, this.clock());
  }
}
