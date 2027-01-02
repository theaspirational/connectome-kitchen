/**
 * Everything that an agent can have, in categories: the things that are on or off as a whole (a box of the questions: Files, Shell),
 * and every single tool behind them. Who shows it (prompt.ts) draws pages of it and changes it here; who asks (install-answers.ts)
 * makes it of the template's list and reads the answer.
 */
export interface MenuItem {
  /** The key of a question, or the name of a tool. */
  id: string;
  /** Its name and what it does: `Files: a folder of its own`. */
  label: string;
  detail?: string;
  /** What has to be on for it to be there at all. */
  needs: readonly string[];
  /** It stays on, and why. */
  always?: string;
  /** A question before this menu had the answer already: shown here, and changed there. */
  answered?: boolean;
  /** It goes on and off with the one thing that it needs. */
  whole?: boolean;
  /** A single tool keeps its own answer while what it needs is off; a box goes off with it. */
  single: boolean;
}
export interface MenuPart { title: string; group: string; about?: string; rows: readonly string[]; tools: readonly string[] }

/** The name in a label such as "Files: a folder of its own", for a line that lists several. */
const brief = (label: string): string => label.split(': ')[0]!;

export class ToolMenu {
  private readonly items: ReadonlyMap<string, MenuItem>;
  private readonly on: Map<string, boolean>;
  constructor(readonly parts: readonly MenuPart[], items: readonly (MenuItem & { on: boolean })[]) {
    this.items = new Map(items.map(({ on: _on, ...item }) => [item.id, item]));
    this.on = new Map(items.map(item => [item.id, item.on]));
  }

  item(id: string): MenuItem { return this.items.get(id)!; }
  /** Whether it is on wherever it is there. */
  private fixed(id: string): boolean { const { always, whole } = this.item(id); return always !== undefined || whole === true; }
  name(id: string): string { return brief(this.item(id).label); }
  /** Why it cannot be changed now: in a few words for its row, and in a sentence. */
  stays(id: string): { row: string; why: string } | undefined {
    const waits = this.waitsFor(id), { always, whole, needs, answered } = this.item(id);
    if (answered) return { row: 'chosen with its memory', why: 'You chose this right after its memory. To change it, go back to that question, or pick its line in the list at the end.' };
    if (waits !== undefined) return { row: 'needs ' + this.name(waits), why: 'Turn ' + this.name(waits) + ' on first.' };
    if (whole) return { row: 'goes with ' + this.name(needs[0]!), why: 'To be without it, turn ' + this.name(needs[0]!) + ' off.' };
    return always === undefined ? undefined : { row: 'always on', why: 'Always on: ' + always };
  }
  /** What it waits for, where something that it needs is off. */
  waitsFor(id: string): string | undefined { return this.item(id).needs.find(each => !this.ticked(each)); }
  ticked(id: string): boolean { return this.waitsFor(id) === undefined && (this.fixed(id) || this.on.get(id)!); }
  /** Changes it, unless it waits for something or stays on. Whether it did. */
  toggle(id: string): boolean {
    if (this.waitsFor(id) !== undefined || this.fixed(id) || this.item(id).answered) return false;
    this.on.set(id, !this.on.get(id));
    for (const [each, { single }] of this.items) if (!single && this.waitsFor(each) !== undefined) this.on.set(each, false);
    return true;
  }

  /** The boxes that are on, and the single tools that are off: also one whose box is off now, for when that is turned on again. */
  boxes(): Map<string, boolean> { return new Map([...this.items.values()].filter(each => !each.single).map(({ id }) => [id, this.ticked(id)])); }
  off(): string[] { return [...this.items.values()].filter(each => each.single && !this.fixed(each.id) && !this.on.get(each.id)).map(({ id }) => id); }

  /** The single tools of a part that its first page does not show. */
  more(part: MenuPart): boolean { return part.tools.some(each => !part.rows.includes(each)); }
  /** In a few words, what of a part is on and what is not. */
  about(part: MenuPart): string {
    const names = (on: boolean) => part.rows.filter(each => this.ticked(each) === on).map(each => this.name(each)).join(', ');
    const more = part.tools.filter(each => !part.rows.includes(each) && this.waitsFor(each) === undefined && !this.ticked(each)).length;
    return [names(true) && 'On: ' + names(true) + '.', names(false) && 'Off: ' + names(false) + '.', more && more + ' more single ' + (more === 1 ? 'tool is' : 'tools are') + ' off.'].filter(Boolean).join(' ');
  }
  /** The single tools of a part that it has now, and how many of those are on. */
  count(part: MenuPart): { all: number; on: number } {
    const there = part.tools.filter(each => this.waitsFor(each) === undefined);
    return { all: there.length, on: there.filter(each => this.ticked(each)).length };
  }
  /** The whole answer in one line. */
  summary(): string {
    const on = [...this.boxes()].filter(([, ticked]) => ticked).map(([id]) => this.name(id)), off = this.off().filter(each => this.waitsFor(each) === undefined);
    return (on.join(', ') || 'none') + (off.length ? '; without the single tools ' + off.join(', ') : '');
  }

  snapshot(): ReadonlyMap<string, boolean> { return new Map(this.on); }
  /** Takes an earlier answer over, as far as it is about what is here. */
  restore(before: ReadonlyMap<string, boolean>): void { for (const [id, on] of before) if (this.on.has(id)) this.on.set(id, on); }
  covers(before: ReadonlyMap<string, boolean>): boolean { return [...this.on.keys()].every(id => before.has(id)); }
}
