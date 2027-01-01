/** Presentation boundary for the interview. The CLI owns no renderer-specific state. */
import { terminalPath } from '../io/platform.js';
import fs from 'node:fs';
import { createInterface, type Interface } from 'node:readline';
import { Writable } from 'node:stream';
import { isatty, ReadStream } from 'node:tty';
import { stripVTControlCharacters } from 'node:util';
import { KitchenError } from './errors.js';
import { named } from './typed.js';
import type { SecretScrubber } from './secrets.js';

export interface CheckItem {
  label: string;
  detail?: string;
  checked: boolean;
  /** The box of the same list without which this one does nothing: while that is empty, this one cannot be ticked. */
  needs?: number;
}
/** Whether a box waits for another one. */
const locked = (items: readonly CheckItem[], ticked: readonly boolean[], i: number): boolean => items[i]!.needs !== undefined && !ticked[items[i]!.needs];
/** Ticks or empties a box; one that waits for another stays as it is, and what works only with an emptied one goes with it. */
function toggle(items: readonly CheckItem[], ticked: boolean[], i: number): void {
  if (locked(items, ticked, i)) return;
  ticked[i] = !ticked[i];
  for (const at of items.keys()) if (locked(items, ticked, at)) ticked[at] = false;
}

export interface Interview {
  text(label: string, fallback?: string): Promise<string | undefined>;
  /** A missing value is a skip; null is an invalid choice. `details`: a line or two about some of the choices, by their names. */
  select(label: string, choices: readonly string[], fallback?: string, details?: Readonly<Record<string, string>>): Promise<string | null | undefined>;
  /** Boxes to tick (Space) and one Enter for all of them: which are ticked, in the order of `items`. */
  checklist(label: string, items: readonly CheckItem[]): Promise<boolean[]>;
  /** `kept`: what Enter alone keeps, as "the one it has"; the answer is then empty. */
  password(label: string, kept?: string): Promise<string>;
  /** Enter alone means `fallback` (no). */
  confirm(label: string, fallback?: boolean): Promise<boolean>;
  /** Whether there is a question to go back to now. Then the key for it ends a question with WentBack. */
  mayGoBack?: boolean;
  /** Hands the terminal to a child (sudo's password prompt): line mode until the returned function restores it. */
  release?(): () => void;
  close(): void;
}

export interface KitchenUI {
  interview?: Interview;
  inputUnavailable?: boolean;
  section(title: string): void;
  note(text: string): void;
  /** What somebody must not miss before they answer. */
  warning?(text: string): void;
  /** Outside the frame, so that a line with a command in it can be copied whole. */
  plain(text: string): void;
  /** Text of somebody else as it is, in its own lines: nothing in it is wrapped, rewritten or left out. The caller has taken the keys out. */
  verbatim?(text: string): void;
  success(text: string): void;
  failure(text: string): void;
  /** The way in to something, with its password: at a terminal only, and past the check that keeps secrets off the screen. */
  credentials?(rows: readonly (readonly [label: string, value: string])[]): void;
  spinner(label: string): (ok: boolean) => void;
}

/** The name in a label such as "Files: a folder of its own", for a line that lists several. */
export const briefly = (label: string): string => label.split(': ')[0]!;

/** The person wants the question before this one again (way-back.ts). */
export class WentBack extends Error {}

const aborted = () => new KitchenError('E_ABORTED', 'the interview was cancelled');
const repaint = '\r\x1b[2K';
const tint = (color: number, text: string) => '\x1b[' + color + 'm' + text + '\x1b[0m';
const hint = (fallback: string | undefined) => fallback === undefined ? '' : ' [' + fallback + ']';
const columns = () => process.stderr.isTTY ? Math.max(40, process.stderr.columns || 80) : Infinity;

/** `text` in lines of at most `width`, broken at spaces; a longer word keeps a line of its own. */
export function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line && line.length + 1 + word.length > width) { lines.push(line); line = word; }
    else line = line ? line + ' ' + word : word;
  }
  return [...lines, line];
}

class Display implements KitchenUI {
  interview?: Interview;
  inputUnavailable?: boolean;
  credentials?: (rows: readonly (readonly [label: string, value: string])[]) => void;
  constructor(readonly scrubber: SecretScrubber, readonly rich: boolean, terminal = false) {
    if (terminal) this.credentials = rows => {
      const width = Math.max(...rows.map(([label]) => label.length)) + 2;
      for (const [label, value] of rows)
        process.stderr.write(this.label(label.padEnd(width) + value.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '?')) + '\n');
    };
  }

  label(text: string): string { return (this.rich ? tint(36, '│') + '  ' : '  ') + text; }
  /** Wrapped inside the frame. Text that starts with spaces is a list's line and stays whole. */
  private framed(text: string): string {
    const width = columns() - 4;
    if (!text.startsWith(' ')) return wrap(text, width).map(line => this.label(line)).join('\n');
    return text.length > width ? text : this.label(text);
  }
  private emit(text: string, decorate: (safe: string) => string): void {
    text = named(text);
    const safe = text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '?');
    if (this.scrubber.unsafe(text) || this.scrubber.unsafe(safe)) return;
    const out = decorate(safe);
    if (!this.scrubber.unsafe(out)) process.stderr.write(out);
  }
  section(title: string): void {
    this.emit(title, safe => (this.rich ? tint(36, '┌─ ◆ ') + safe + tint(36, ' ─') : '== ' + safe + ' ==') + '\n');
  }
  /** Between the frames of a spinner it takes the spinner's line, and the next frame comes below. */
  note(text: string): void { this.emit(text, safe => (this.spinning ? repaint : '') + this.framed(safe) + '\n'); }
  private spinning = false;
  warning = (text: string): void => {
    this.emit(text, safe => {
      const lines = ['', ...wrap((this.rich ? '⚠  ' : '') + 'WARNING: ' + safe, columns() - 4), ''];
      return lines.map(line => this.rich ? tint(36, '│') + '  ' + (line && '\x1b[1;33m' + line + '\x1b[0m') : line && this.label(line)).join('\n') + '\n';
    });
  };
  verbatim(text: string): void { for (const line of text.split('\n')) process.stderr.write('  ' + line.replaceAll('\t', '    ').replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '?') + '\n'); }
  plain(text: string): void { this.emit(text, safe => (safe.startsWith(' ') ? safe : wrap(safe, columns() - 1).join('\n')) + '\n'); }
  private result(text: string, ok: boolean): void {
    this.emit(text, safe => (this.rich
      ? tint(ok ? 32 : 31, ok ? '└─ ✔ ' : '└─ ✖ ')
      : ok ? 'OK: ' : 'Failed: ') + safe + '\n');
  }
  success(text: string): void { this.result(text, true); }
  failure(text: string): void { this.result(text, false); }

  spinner(label: string): (ok: boolean) => void {
    let timer: ReturnType<typeof setInterval> | undefined;
    let done = false;
    if (this.rich) {
      this.spinning = true;
      const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
      let n = 0;
      const draw = (clear: boolean) => this.emit(label, safe => (clear ? repaint : '') +
        this.label(tint(36, frames[n++ % frames.length]!) + ' ' + safe));
      draw(false);
      // Async steps animate; sync engine steps still show the first busy frame.
      timer = setInterval(() => draw(true), 90);
      timer.unref();
    } else this.note(label);
    return ok => {
      if (done) return;
      done = true;
      this.spinning = false;
      if (timer) clearInterval(timer);
      if (!this.rich) this.result(label, ok);
      else this.emit(label, safe => repaint + this.label(tint(ok ? 32 : 31, ok ? '✔ ' : '✖ ') + safe) + '\n');
    };
  }
}

export function openKitchenUI(scrubber: SecretScrubber, plain: boolean): KitchenUI {
  const terminal = isatty(0) && isatty(2);
  const display = new Display(scrubber, terminal && !plain, terminal);
  if (terminal) {
    // Own a separate, CLOEXEC handle. Do not instantiate process.stdin: main
    // replaces fd 0 before resolution, even when the terminal is still available.
    let fd: number;
    try { fd = WINDOWS ? 0 : fs.openSync(terminalPath(0), fs.constants.O_RDONLY | fs.constants.O_NOCTTY); }
    catch {
      // The inherited terminal can be usable but not reopenable (e.g. after su).
      // Defer refusal until the command actually needs an answer.
      return Object.assign(new Display(scrubber, false, true), { inputUnavailable: true });
    }
    try { display.interview = new TerminalInterview(fd, display); }
    catch (error) { fs.closeSync(fd); throw error; }
  }
  return display;
}

export function terminalInputUnavailable(alternative?: string): KitchenError {
  return new KitchenError('E_CONTRACT', 'cannot open the terminal for input (common after `su`; log in as the agent account' +
    (alternative ? ' or use ' + alternative : '') + ')');
}

type Key = { name?: string; shift?: boolean };

/**
 * Bun's terminal stream keeps a read pending once a question is answered, even while paused: it takes the keys meant for a
 * child that reads the terminal (sudo's password, the Host's chat) and keeps the process from exiting. On Bun each
 * question therefore opens its own stream on the terminal and closes it inside the answer's callback, before another
 * read is started. Node keeps one stream for the interview, and so does Windows, whose consoles have no path to open again: there
 * the interview takes this process's own input, and a child that reads the console is started by another process.
 */
const WINDOWS = process.platform === 'win32';
const QUESTION_STREAMS = process.versions['bun'] !== undefined && !WINDOWS;

class TerminalInterview implements Interview {
  private reader?: Interface;
  private input?: ReadStream;
  private echo = false;
  private closed = false;
  private listening = false;
  private cancel?: () => void;
  mayGoBack = false;
  private told = false;

  constructor(private terminal: number, private display: Display) {
    if (!QUESTION_STREAMS) this.input = this.open(terminal);
  }

  private open(fd: number): ReadStream {
    const input = WINDOWS ? process.stdin : new ReadStream(fd);
    input.on('error', this.close);
    return input;
  }

  /** Bun: this question's own stream, on a new descriptor of the same terminal. */
  private openQuestion(): ReadStream {
    const fd = fs.openSync(terminalPath(this.terminal), fs.constants.O_RDONLY | fs.constants.O_NOCTTY);
    try { return this.input = this.open(fd); }
    catch (error) { fs.closeSync(fd); throw error; }
  }

  /** Bun: ends this question's stream from the answer's callback, so no read stays pending on the terminal. */
  private endQuestion(): void {
    const reader = this.reader, input = this.input;
    delete this.reader; delete this.input;
    if (reader) {
      reader.removeListener('close', this.close);
      reader.close();
    }
    if (input) {
      input.removeListener('error', this.close);
      try { if (input.isRaw) input.setRawMode(false); } catch { /* the terminal went away */ }
      input.destroy();
    }
  }

  private begin(): Interface {
    const input = QUESTION_STREAMS ? this.openQuestion() : this.input!;
    // Readline controls Node TTY raw mode. Gate *all* its output before a
    // password question, including redisplay, paste and history.
    const output = new Writable({ write: (chunk, _encoding, done) => {
      if (this.echo) {
        const text = String(chunk);
        const rendered = this.display.rich ? text : stripVTControlCharacters(text);
        if (!this.display.scrubber.unsafe(text) && !this.display.scrubber.unsafe(rendered)) process.stderr.write(rendered);
      }
      done();
    } });
    const reader = createInterface({ input, output, terminal: true, historySize: 0 });
    reader.once('close', this.close);
    reader.on('SIGINT', this.close);
    reader.on('SIGTSTP', this.close);
    if (!this.listening) for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGTSTP'] as const) process.on(signal, this.close);
    this.listening = true;
    return reader;
  }

  /** An empty `label`: the caller draws the question itself (menu). */
  private async ask(label: string, echo: boolean, secret = false, handle?: (input: string, key?: Key) => void): Promise<string> {
    if (this.closed) throw aborted();
    const prompt = label === '' ? '' : this.display.label(label);
    if (this.display.scrubber.unsafe(label) || this.display.scrubber.unsafe(prompt))
      throw new KitchenError('E_DECL', 'the question cannot be displayed safely');
    const reader = this.reader ??= this.begin();
    const input = this.input!;
    let went = false;
    // Shift+Tab, which comes in one piece where Esc alone has to wait for more, and in a list the left arrow too. What a Windows
    // console gives for Shift+Tab can be a plain Tab, which has no other use here.
    const back = (_input: string, key?: Key) => {
      if (went || !this.mayGoBack || !(key?.name === 'tab' && (key.shift || WINDOWS)) && !(handle && key?.name === 'left')) return;
      went = true;
      this.echo = false;
      for (const each of [{ ctrl: true, name: 'e' }, { ctrl: true, name: 'u' }, { name: 'return' }]) reader.write(null as unknown as string, each);
    };
    input.on('keypress', back);
    if (handle) input.on('keypress', handle);
    try {
      const answer = await new Promise<string>((resolve, reject) => {
        this.cancel = () => { process.stderr.write('\n'); reject(aborted()); };
        this.echo = echo;
        if (!echo) process.stderr.write(prompt);
        reader.question(echo ? prompt : '', value => {
          this.echo = false;
          delete this.cancel;
          input.off('keypress', back);
          if (handle) input.off('keypress', handle);
          if (QUESTION_STREAMS) this.endQuestion();
          if (secret && !went) this.display.scrubber.register(value);
          if ((!echo || went) && prompt) process.stderr.write('\n');
          resolve(value);
        });
      });
      if (went) throw new WentBack();
      return answer;
    } finally {
      input.off('keypress', back);
      if (handle) input.off('keypress', handle);
    }
  }

  /** The lists say it under them; before the first answer that is typed it is said once. */
  private tell(): void {
    if (!this.mayGoBack || this.told) return;
    this.told = true;
    this.display.note('Shift+Tab goes back to the question before.');
  }
  private keys(text: string): string { return text + (this.mayGoBack ? '. ← or Shift+Tab goes back' : ''); }

  async text(label: string, fallback?: string): Promise<string | undefined> {
    this.tell();
    const value = await this.ask(label + hint(fallback) + ': ', true);
    return value === '' ? fallback : value;
  }

  /**
   * A list that is redrawn in place: arrows move, or a number where there is nothing to tick, Space ticks where `ticked` is given, Enter ends it. The
   * list is then taken off the screen. A box that waits for another one is dim, says for which, and Space leaves it empty.
   * Returns the row it stood on (-1: none yet) and the number typed.
   */
  private async menu(label: string, items: readonly CheckItem[], focus: number, keys: string, ticked?: boolean[]): Promise<{ focus: number; typed: string }> {
    const { scrubber } = this.display, width = columns() - 4;
    if (scrubber.unsafe([label, ...items.flatMap(item => [item.label, item.detail ?? ''])].join('\n')))
      throw new KitchenError('E_DECL', 'the question cannot be displayed safely');
    let typed = '', height = 0;
    const cut = (text: string, end = '') => (text + end).length > width ? (text.slice(0, Math.max(0, width - 1 - end.length)) + '…' + end).slice(0, width) : text + end;
    const clear = () => { if (height) process.stderr.write('\x1b[' + height + 'A\r\x1b[J'); };
    const draw = () => {
      const rows = (whole: boolean, from = 0, to = items.length, most = Infinity) => {
        const lines = wrap(label, width);
        for (const [i, item] of items.entries()) {
          if (i < from || i >= to) {
            if (i === from - 1 || i === to) lines.push(tint(2, i < from ? '  ↑ ' + from + ' more' : '  ↓ ' + (items.length - to) + ' more'));
            continue;
          }
          const needed = ticked && locked(items, ticked, i) ? briefly(items[item.needs!]!.label) : undefined, third = Math.floor(width / 3);
          // Where the row is too long, what it waits for stays readable, and so does what it is itself.
          const waits = needed && (needed.length > third ? needed.slice(0, third - 1) + '…' : needed);
          const row = cut((i === focus ? '› ' : '  ') + (ticked ? (ticked[i] ? '[x] ' : '[ ] ') : i + 1 + ') ') + item.label, waits ? ' (needs ' + waits + ')' : '');
          lines.push(i === focus ? tint(36, row) : waits ? tint(2, row) : row);
          const about = [...(waits && i === focus ? ['Tick ' + needed + ' first.'] : []), ...(item.detail ? [item.detail] : [])].join(' ');
          if (!about || !(whole || i === focus)) continue;
          const detail = wrap(about, width - 6), kept = detail.slice(0, most);
          if (kept.length && kept.length < detail.length) kept.push(kept.pop()!.slice(0, width - 7) + '…');
          lines.push(...kept.map(line => tint(2, '      ' + line)));
        }
        return [...lines, ...wrap(keys, width).map(line => tint(2, line))];
      };
      // What is taller than the terminal cannot be redrawn in place: there only the row it stands on is explained, and where
      // that is too tall as well, only the rows around it are shown.
      const room = process.stderr.rows || Infinity, at = Math.max(focus, 0);
      let lines = rows(true);
      if (lines.length >= room) lines = rows(false);
      for (let shown = items.length - 1; lines.length >= room && shown > 0; shown--) {
        const from = Math.min(Math.max(0, at - Math.floor(shown / 2)), items.length - shown);
        lines = rows(false, from, from + shown);
      }
      // One row is left and its explanation is still too long: as much of it as there is room for.
      for (let most = Math.max(0, room - 1); lines.length >= room && most > 0;) lines = rows(false, at, at + 1, --most);
      clear();
      height = lines.length;
      process.stderr.write(lines.map(line => this.display.label(line) + '\n').join(''));
    };
    draw();
    try { await this.ask('', false, false, (input, key) => {
      const name = key?.name;
      if (name === 'up' || name === 'down') {
        typed = '';
        focus = focus < 0 ? (name === 'up' ? items.length - 1 : 0) : (focus + items.length + (name === 'up' ? -1 : 1)) % items.length;
      } else if (input === ' ' && ticked) toggle(items, ticked, focus);
      else if (name === 'backspace') typed = typed.slice(0, -1);
      else if (/^[0-9]$/u.test(input) && !ticked) { // boxes have no numbers
        typed += input;
        const row = Number(typed) - 1;
        if (row in items) focus = row;
      } else return;
      draw();
    }); } finally { clear(); }
    return { focus, typed };
  }
  /** The one line that stays of an answered list. */
  private answered(label: string, answer: string): void {
    process.stderr.write(this.display.label(label.replace(/[?:]$/u, '') + ': ' + tint(36, answer)) + '\n');
  }

  async select(label: string, choices: readonly string[], fallback?: string, details: Readonly<Record<string, string>> = {}): Promise<string | null | undefined> {
    const at = fallback === undefined ? -1 : choices.indexOf(fallback);
    if (this.display.rich) {
      const { focus, typed } = await this.menu(label, choices.map(choice => ({ label: choice, checked: false, ...(details[choice] && { detail: details[choice] }) })), at, this.keys('Up and down or a number, then Enter'));
      const picked = typed && !(Number(typed) - 1 in choices) ? null : focus < 0 ? fallback : choices[focus]!;
      if (picked) this.answered(label, picked);
      return picked;
    }
    this.tell();
    this.display.note(label);
    for (const [i, choice] of choices.entries()) {
      this.display.note('  ' + (i + 1) + ') ' + choice);
      if (details[choice]) this.display.note(details[choice]);
    }
    const value = (await this.ask('Number' + (at < 0 ? '' : ' [' + (at + 1) + ']') + ': ', true)).trim();
    if (value === '') return fallback;
    return /^[1-9][0-9]*$/u.test(value) ? choices[Number(value) - 1] ?? null : null;
  }

  async checklist(label: string, items: readonly CheckItem[]): Promise<boolean[]> {
    const ticked = items.map(item => item.checked && (item.needs === undefined || items[item.needs]!.checked));
    const names = () => items.filter((_, i) => ticked[i]).map(item => briefly(item.label)).join(', ') || 'none';
    if (this.display.rich) {
      await this.menu(label, items, 0, this.keys('Space ticks a box, up and down move, Enter goes on'), ticked);
      this.answered(label, names());
      return ticked;
    }
    this.tell();
    this.display.note(label);
    for (const [i, item] of items.entries()) {
      this.display.note('  ' + (i + 1) + ') [' + (ticked[i] ? 'x' : ' ') + '] ' + item.label + (item.needs === undefined ? '' : ' (needs ' + (item.needs + 1) + ')'));
      if (item.detail) this.display.note(item.detail);
    }
    for (;;) {
      const value = (await this.ask('Numbers to change, or Enter [' + names() + ']: ', true)).trim();
      if (value === '') return ticked;
      for (const word of value.split(/[\s,]+/u)) {
        const i = Number(word) - 1;
        if (!(i in ticked)) this.display.note('There is no ' + word + '.');
        else if (locked(items, ticked, i)) this.display.note(briefly(items[i]!.label) + ' works only with ' + briefly(items[items[i]!.needs!]!.label) + ': turn that on first, with ' + (items[i]!.needs! + 1) + '.');
        else toggle(items, ticked, i);
      }
    }
  }

  password(label: string, kept?: string): Promise<string> { this.tell(); return this.ask(label + (kept ? ', Enter keeps ' + kept : '') + ' (hidden): ', false, true); }

  async confirm(label: string, fallback = false): Promise<boolean> {
    this.tell();
    const value = (await this.ask(label + (fallback ? ' [Y/n] ' : ' [y/N] '), true)).trim();
    return value === '' ? fallback : /^y(?:es)?$/iu.test(value);
  }

  release(): () => void {
    const input = this.input, raw = !this.closed && input?.isRaw === true;
    if (raw) input!.setRawMode(false);
    return () => { if (raw && !this.closed) { try { input!.setRawMode(true); } catch { /* the terminal went away */ } } };
  }

  close = (): void => {
    if (this.closed) return;
    this.closed = true;
    this.echo = false;
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGTSTP'] as const) process.removeListener(signal, this.close);
    try { this.reader?.close(); }
    finally {
      // Readline restores normal mode on close; ensure it also happens on input error.
      try { if (this.input?.isRaw) this.input.setRawMode(false); } catch { /* the terminal went away */ }
      this.input?.destroy();
      if (QUESTION_STREAMS) try { fs.closeSync(this.terminal); } catch { /* already closed */ }
      this.cancel?.();
      delete this.cancel;
    }
  };
}
