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

/** One line, without what could make it look like something else. */
export const plain = (text, limit = 120) => String(text).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').trim().slice(0, limit);

const run = (file, args, signal, env) => new Promise(done => execFile(file, args, { timeout: (ASK_SECONDS + 10) * 1000, signal, env }, (error, stdout) =>
  done({ code: error ? typeof error.code === 'number' ? error.code : undefined : 0, missing: error?.code === 'ENOENT', stdout: String(stdout).trim() })));

/** The words are arguments of the script and no part of it. */
const SCRIPT = `on run argv
  set answer to display dialog (item 2 of argv) with title (item 1 of argv) buttons {item 3 of argv, item 4 of argv, item 5 of argv} default button 1 with icon caution giving up after ${ASK_SECONDS}
  if gave up of answer then return ""
  return button returned of answer
end run`;
const NO = "Don't Allow", NOW = 'Allow for Now', ALWAYS = 'Always Allow';

/**
 * 'no', 'now', 'always', or undefined where nobody answered; throws where no window can be shown.
 * `env` has the display on Linux (display.mjs).
 */
export async function ask(title, text, { signal, env = process.env } = {}) {
  let said;
  if (MAC) {
    const { code, stdout } = await run('/usr/bin/osascript', ['-e', SCRIPT, title, text, NO, ALWAYS, NOW], signal, env);
    if (code !== 0) throw new Error('the question could not be shown on the screen');
    said = stdout;
  } else {
    if (!env.DISPLAY && !env.WAYLAND_DISPLAY) throw new Error('there is no screen here to ask on');
    const escaped = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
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
 * What the person allowed: some things until this connector ends, others for good, in `file` (an object from a name to the day
 * it was allowed). A no holds for ten minutes, so that the agent cannot ask until somebody gives in.
 */
export class Allowed {
  #now = new Set(); #refused = new Map();
  constructor(file, { question = ask, clock = Date.now } = {}) { this.file = file; this.question = question; this.clock = clock; }
  #kept() {
    try {
      const kept = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return kept && typeof kept === 'object' && !Array.isArray(kept) ? kept : {};
    } catch { return {}; } // None yet, or damaged: then everything is asked about again.
  }
  has(key) { return this.#now.has(key) || Object.hasOwn(this.#kept(), key); }
  keys() { return [...new Set([...this.#now, ...Object.keys(this.#kept())])]; }
  /** Asks where nothing is known yet. Throws, with words for the agent, unless it is allowed. */
  async need(key, name, title, text, how = {}) {
    if (this.has(key)) return;
    const refused = this.#refused.get(key);
    if (refused !== undefined && this.clock() - refused < 600_000) throw new Error(`Your person has just said no to ${name}. Do not ask again now, and do not look for a way around it.`);
    let answer;
    try { answer = await this.question(title, text, how); }
    catch (error) { throw new Error(`${name} needs your person's yes, and they could not be asked: ${error.message}.`); }
    if (answer === 'no') {
      this.#refused.set(key, this.clock());
      throw new Error(`Your person said no to ${name}. Go on without it, and do not look for a way around it.`);
    }
    if (answer === undefined) throw new Error(`${name} needs your person's yes. A window on their screen asked for ${ASK_SECONDS / 60} minutes and nobody answered. Tell them, and try again when they are at the computer.`);
    if (answer === 'always') {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      const next = this.file + '.' + process.pid;
      fs.writeFileSync(next, JSON.stringify({ ...this.#kept(), [key]: new Date(this.clock()).toISOString().slice(0, 10) }, null, 2) + '\n', { mode: 0o600 });
      fs.renameSync(next, this.file);
    } else this.#now.add(key);
  }
}
