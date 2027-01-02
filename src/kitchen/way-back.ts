/**
 * The way back through the questions. Whoever asks writes the questions down one after the other, as if there were only forward. To go
 * back, the asking starts over, and the answers given so far answer for the person, without a word on the screen, up to the question
 * that is wanted. That one is asked again with its answer of before, and so is each later one that has no answer any more, because the
 * new answer brought it up or no longer allows the old one.
 */
import { briefly, type CheckItem, type Interview, type KitchenUI, WentBack } from './prompt.js';

type Kind = 'text' | 'select' | 'checklist' | 'tools' | 'password' | 'confirm';
interface Asked { id: string; label: string; answer: unknown; shown: string }

/** What a menu began with and how it was left: what it begins with can be changed by an earlier question, which then counts. */
interface MenuAnswer { start: ReadonlyMap<string, boolean>; end: ReadonlyMap<string, boolean> }

export class WayBack {
  /** What the questions are asked with and said around them. */
  readonly ui: KitchenUI;
  /** The questions of this round with their answers, in order. */
  private round: Asked[] = [];
  /** Every answer so far, also to questions that do not come up at present. */
  private readonly answers = new Map<string, Asked>();
  private wanted?: string;
  /** The questions before this one stay as they were answered: something was done with them. */
  private floor = 0;
  private over = false;
  /** What was said since the last question, while that may turn out to lead to a question that is answered already. */
  private holding = false;
  private held: (() => void)[] = [];
  private before: (() => void)[] = [];
  /** What was changed in a menu that somebody left by the way back: it is asked again, with that. */
  private readonly left = new Map<string, MenuAnswer>();

  constructor(private readonly shown: KitchenUI) {
    const say = <T extends unknown[]>(act: (...args: T) => void) => (...args: T): void => { if (this.holding) this.held.push(() => act(...args)); else act(...args); };
    const { interview } = shown;
    this.ui = {
      ...(interview && { interview: this.asking(interview) }),
      ...(shown.inputUnavailable && { inputUnavailable: true }),
      section: say(title => shown.section(title)), note: say(text => shown.note(text)),
      warning: say(text => (shown.warning ? shown.warning(text) : shown.note('WARNING: ' + text))), plain: say(text => shown.plain(text)),
      ...(shown.verbatim && { verbatim: say((text: string) => shown.verbatim!(text)) }),
      success: say(text => shown.success(text)), failure: say(text => shown.failure(text)),
      ...(shown.credentials && { credentials: say((rows: Parameters<NonNullable<KitchenUI['credentials']>>[0]) => shown.credentials!(rows)) }),
      spinner: label => { this.show(); return shown.spinner(label); },
    };
  }

  /** The screen itself, with all that was held back: for what takes a while between two questions. */
  live(): KitchenUI { this.show(); return this.shown; }
  private show(): void { this.holding = false; for (const each of this.held.splice(0)) each(); }

  private asking(interview: Interview): Interview {
    return {
      text: (label, fallback) => this.ask('text', label, () => true, old => interview.text(label, (old as string | undefined) ?? fallback), value => value ?? 'none'),
      select: (label, choices, fallback, details) => this.ask('select', label, old => choices.includes(old as string),
        old => interview.select(label, choices, choices.includes(old as string) ? old as string : fallback, details), value => value ?? 'none'),
      checklist: async (label, items) => {
        const of = (old: unknown) => old as Map<string, boolean> | undefined, all = (old: unknown) => items.every(item => of(old)?.has(item.label));
        const ticked = await this.ask('checklist', label, all, async old => new Map((await interview.checklist(label, items.map((item): CheckItem => ({ ...item, checked: of(old)?.get(item.label) ?? item.checked }))))
          .map((on, i) => [items[i]!.label, on])), value => [...value].filter(([, on]) => on).map(([name]) => briefly(name)).join(', ') || 'none');
        return items.map(item => ticked.get(item.label)!);
      },
      tools: async (label, menu) => {
        const start = menu.snapshot(), take = (old: MenuAnswer | undefined): MenuAnswer => {
          menu.restore(start);
          if (old) menu.restore(new Map([...old.end].filter(([id]) => old.start.get(id) === start.get(id))));
          return { start, end: menu.snapshot() };
        };
        const answer = await this.ask<MenuAnswer>('tools', label, old => !this.left.has(label) && menu.covers((old as MenuAnswer).end) && (take(old as MenuAnswer), true), async old => {
          take(this.left.get(label) ?? old as MenuAnswer | undefined);
          try { await interview.tools(label, menu); }
          catch (error) { if (error instanceof WentBack) this.left.set(label, { start, end: menu.snapshot() }); throw error; }
          this.left.delete(label);
          return { start, end: menu.snapshot() };
        }, () => menu.summary());
        // An answer of before may have been filled up with what changed since.
        const row = this.round.find(each => each.answer === answer);
        if (row) Object.assign(row, { answer: { start, end: menu.snapshot() }, shown: menu.summary() });
      },
      password: (label, kept) => this.ask('password', label, () => true, async old => await interview.password(label, old ? 'the one you gave' : kept) || (old as string | undefined ?? ''), () => 'set'),
      confirm: (label, fallback) => this.ask('confirm', label, () => true, old => interview.confirm(label, (old as boolean | undefined) ?? fallback), value => value ? 'yes' : 'no'),
      ...(interview.release && { release: () => interview.release!() }),
      close: () => interview.close(),
    };
  }

  private async ask<T>(kind: Kind, label: string, stillFits: (old: unknown) => boolean, live: (old: unknown) => Promise<T>, words: (value: T) => string): Promise<T> {
    if (this.over) return await live(undefined);
    const id = kind + ' ' + label, again = this.round.findIndex(each => each.id === id);
    // Asked twice in one round: whoever asks did not take the answer.
    if (again >= 0) { this.round.splice(again, 1); this.answers.delete(id); this.held.unshift(...this.before.splice(0)); }
    const old = this.answers.get(id);
    if (old && id !== this.wanted && this.holding && stillFits(old.answer)) {
      this.round.push(old);
      this.before = this.held.splice(0);
      return old.answer as T;
    }
    this.show();
    if (id === this.wanted) delete this.wanted;
    const interview = this.shown.interview!;
    interview.mayGoBack = this.round.length > this.floor;
    let answer: T;
    try { answer = await live(old?.answer); }
    catch (error) {
      if (error instanceof WentBack) this.wanted = this.round.at(-1)!.id;
      throw error;
    } finally { interview.mayGoBack = false; }
    const asked: Asked = { id, label, answer, shown: words(answer) };
    this.answers.set(id, asked);
    this.round.push(asked);
    this.before = [];
    this.holding = [...this.answers.keys()].some(key => !this.round.some(each => each.id === key));
    return answer;
  }

  /** Asks what `part` asks, over again for as long as somebody goes back to one of its questions. It may change nothing that it does not set anew. */
  async through<T>(part: () => Promise<T>): Promise<T> {
    const start = this.round.length;
    for (;;) {
      try { return await part(); }
      catch (error) {
        if (!(error instanceof WentBack) || this.round.findIndex(each => each.id === this.wanted) < start) throw error;
        this.round.length = start;
        this.held = []; this.before = [];
        this.holding = false;
        this.ui.note('← Back');
        this.holding = true;
      }
    }
  }

  /** Something was done with the answers so far, so nobody goes back behind this point. */
  fix(): void { this.floor = this.round.length; }
  get asked(): number { return this.round.length; }

  /** The answers since the question `from` in one list, where each can be opened, until the person says that they are right. */
  async review(from: number, yes: string): Promise<void> {
    const interview = this.shown.interview, rows = this.round.slice(from);
    if (!interview || this.over || !rows.length) return;
    this.show();
    const label = 'Is all of this right? Pick a line to change it', lines = rows.map(each => briefly(each.label).replace(/[?:]$/u, '') + ': ' + each.shown);
    for (;;) {
      interview.mayGoBack = true;
      let picked: string | null | undefined;
      try { picked = await interview.select(label, [yes, ...lines], yes); }
      catch (error) {
        if (error instanceof WentBack) this.wanted = rows.at(-1)!.id;
        throw error;
      } finally { interview.mayGoBack = false; }
      if (picked === yes) return;
      const row = rows[lines.indexOf(picked ?? '')];
      if (row) { this.wanted = row.id; throw new WentBack(); }
      this.ui.note('Choose a line of the list.');
    }
  }

  /** From here on questions are asked as they come, and their answers are not kept. */
  end(): void {
    this.show();
    this.over = true;
    this.answers.clear();
    this.round = [];
  }
}
