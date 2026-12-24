/** Presentation boundary for the interview. The CLI owns no renderer-specific state. */
import { terminalPath } from '../io/platform.js';
import fs from 'node:fs';
import { createInterface, type Interface } from 'node:readline';
import { Writable } from 'node:stream';
import { isatty, ReadStream } from 'node:tty';
import { stripVTControlCharacters } from 'node:util';
import { KitchenError } from './errors.js';
import type { SecretScrubber } from './secrets.js';

export interface Interview {
  text(label: string, fallback?: string): Promise<string | undefined>;
  /** A missing value is a skip; null is an invalid choice. */
  select(label: string, choices: readonly string[], fallback?: string): Promise<string | null | undefined>;
  password(label: string): Promise<string>;
  confirm(label: string): Promise<boolean>;
  /** Hands the terminal to a child (sudo's password prompt): line mode until the returned function restores it. */
  release?(): () => void;
  close(): void;
}

export interface KitchenUI {
  interview?: Interview;
  inputUnavailable?: boolean;
  section(title: string): void;
  note(text: string): void;
  success(text: string): void;
  failure(text: string): void;
  spinner(label: string): (ok: boolean) => void;
}

const aborted = () => new KitchenError('E_ABORTED', 'the interview was cancelled');
const repaint = '\r\x1b[2K';
const tint = (color: number, text: string) => '\x1b[' + color + 'm' + text + '\x1b[0m';
const hint = (fallback: string | undefined) => fallback === undefined ? '' : ' [' + fallback + ']';

class Display implements KitchenUI {
  interview?: Interview;
  inputUnavailable?: boolean;
  constructor(readonly scrubber: SecretScrubber, readonly rich: boolean) {}

  label(text: string): string { return (this.rich ? tint(36, '│') + '  ' : '  ') + text; }
  private emit(text: string, decorate: (safe: string) => string): void {
    const safe = text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '?');
    if (this.scrubber.unsafe(text) || this.scrubber.unsafe(safe)) return;
    const out = decorate(safe);
    if (!this.scrubber.unsafe(out)) process.stderr.write(out);
  }
  section(title: string): void {
    this.emit(title, safe => (this.rich ? tint(36, '┌─ ◆ ') + safe + tint(36, ' ─') : '== ' + safe + ' ==') + '\n');
  }
  note(text: string): void { this.emit(text, safe => this.label(safe) + '\n'); }
  private result(text: string, ok: boolean, clear = ''): void {
    this.emit(text, safe => clear + (this.rich
      ? tint(ok ? 32 : 31, ok ? '└─ ✔ ' : '└─ ✖ ')
      : ok ? 'OK: ' : 'Failed: ') + safe + '\n');
  }
  success(text: string): void { this.result(text, true); }
  failure(text: string): void { this.result(text, false); }

  spinner(label: string): (ok: boolean) => void {
    let timer: ReturnType<typeof setInterval> | undefined;
    let done = false;
    if (this.rich) {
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
      if (timer) clearInterval(timer);
      this.result(label, ok, this.rich ? repaint : '');
    };
  }
}

export function openKitchenUI(scrubber: SecretScrubber, noColor: boolean): KitchenUI {
  const terminal = isatty(0) && isatty(2);
  const display = new Display(scrubber, terminal && !noColor);
  if (terminal) {
    // Own a separate, CLOEXEC handle. Do not instantiate process.stdin: main
    // replaces fd 0 before resolution, even when the terminal is still available.
    let fd: number;
    try { fd = fs.openSync(terminalPath(0), fs.constants.O_RDONLY | fs.constants.O_NOCTTY); }
    catch {
      // The inherited terminal can be usable but not reopenable (e.g. after su).
      // Defer refusal until the command actually needs an answer.
      return Object.assign(new Display(scrubber, false), { inputUnavailable: true });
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

type Arrow = 'up' | 'down';
type Key = { name?: string };

/**
 * Bun's terminal stream keeps a read pending once a question is answered, even while paused: it takes the keys meant for a
 * child that reads the terminal (sudo's password, the Host's chat) and keeps the process from exiting. On Bun each
 * question therefore opens its own stream on the terminal and closes it inside the answer's callback, before another
 * read is started. Node keeps one stream for the interview.
 */
const QUESTION_STREAMS = process.versions['bun'] !== undefined;

class TerminalInterview implements Interview {
  private reader?: Interface;
  private input?: ReadStream;
  private echo = false;
  private closed = false;
  private listening = false;
  private cancel?: () => void;

  constructor(private terminal: number, private display: Display) {
    if (!QUESTION_STREAMS) this.input = this.open(terminal);
  }

  private open(fd: number): ReadStream {
    const input = new ReadStream(fd);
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

  private async ask(label: string, echo: boolean, secret = false, handle?: (input: string, key?: Key) => void): Promise<string> {
    if (this.closed) throw aborted();
    const prompt = this.display.label(label);
    if (this.display.scrubber.unsafe(label) || this.display.scrubber.unsafe(prompt))
      throw new KitchenError('E_DECL', 'the question cannot be displayed safely');
    const reader = this.reader ??= this.begin();
    const input = this.input!;
    if (handle) input.on('keypress', handle);
    try {
      return await new Promise((resolve, reject) => {
        this.cancel = () => { process.stderr.write('\n'); reject(aborted()); };
        this.echo = echo;
        if (!echo) process.stderr.write(prompt);
        reader.question(echo ? prompt : '', value => {
          this.echo = false;
          delete this.cancel;
          if (handle) input.off('keypress', handle);
          if (QUESTION_STREAMS) this.endQuestion();
          if (secret) this.display.scrubber.register(value);
          if (!echo) process.stderr.write('\n');
          resolve(value);
        });
      });
    } finally {
      if (handle) input.off('keypress', handle);
    }
  }

  async text(label: string, fallback?: string): Promise<string | undefined> {
    const value = await this.ask(label + hint(fallback) + ': ', true);
    return value === '' ? fallback : value;
  }

  async select(label: string, choices: readonly string[], fallback?: string): Promise<string | null | undefined> {
    let focus = fallback === undefined ? -1 : choices.indexOf(fallback);
    let viaArrow = false;
    for (const [i, choice] of choices.entries()) this.display.note((i === focus && this.display.rich ? '› ' : '  ') + (i + 1) + ') ' + choice);
    const title = label + hint(fallback) + ' (arrows or number): ';
    const value = await this.ask(title, true, false, (input, key) => {
      const arrow: Arrow | undefined = key?.name === 'up' || key?.name === 'down' ? key.name : undefined;
      if (!arrow) {
        if (/^[0-9]$/u.test(input) || key?.name === 'backspace') viaArrow = false;
        return;
      }
      viaArrow = true;
      focus = focus < 0 ? (arrow === 'up' ? choices.length - 1 : 0)
        : (focus + choices.length + (arrow === 'up' ? -1 : 1)) % choices.length;
      const selected = (focus + 1) + ') ' + choices[focus]!;
      if (this.display.scrubber.unsafe(selected)) return;
      if (this.display.rich) {
        const rendered = repaint + this.display.label(title + tint(36, '› ' + selected));
        if (!this.display.scrubber.unsafe(title + '› ' + selected) && !this.display.scrubber.unsafe(rendered))
          process.stderr.write(rendered);
      } else {
        process.stderr.write('\n');
        this.display.note('Selected ' + selected);
      }
    });
    if (viaArrow) return choices[focus];
    if (value === '') return fallback;
    return /^[1-9][0-9]*$/u.test(value.trim()) ? choices[Number(value.trim()) - 1] ?? null : null;
  }

  password(label: string): Promise<string> { return this.ask(label + ' (hidden): ', false, true); }

  async confirm(label: string): Promise<boolean> {
    const value = await this.ask(label + ' [y/N] ', true);
    return /^y(?:es)?$/iu.test(value.trim());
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
