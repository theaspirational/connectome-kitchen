/** Shared collection/validation for install and update. Only closed prompt keys reach the editor. */
import { AmbiguousBinding, modelBindings, selectAgent, validateInstallAnswer, type InstanceDeclaration, type InstallPrompt, type TemplateDeclaration } from './decl.js';
import { KitchenError } from './errors.js';
import type { Interview, KitchenUI } from './prompt.js';
import { isJsonDeclaration, parseDeclaration, type Json } from './yaml.js';

export type Document = { [key: string]: Json };
export const utf8Document = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export function noteJsonRewrite(ui: KitchenUI, original: Buffer): void {
  if (!isJsonDeclaration(utf8Document.decode(original)))
    ui.note('agent.yaml will be rewritten as JSON; comments are not kept');
}

export function readDocument(bytes: Buffer): Document {
  try {
    const data = parseDeclaration(utf8Document.decode(bytes));
    if (data === null || Array.isArray(data) || typeof data !== 'object') throw new Error();
    return data;
  } catch { throw new KitchenError('E_DECL', 'expected a strict UTF-8 YAML or JSON mapping'); }
}

export function field(doc: Document, key: string): Json | undefined {
  const [group, item] = key.split('.');
  const value = doc[group!];
  if (item === undefined) return value;
  return value && typeof value === 'object' && !Array.isArray(value) && Object.hasOwn(value, item) ? value[item] : undefined;
}

export function setField(doc: Document, key: string, answer: string): void {
  const [group, item] = key.split('.');
  if (item === undefined) doc[group!] = answer;
  else doc[group!] = { ...doc[group!] as Document | undefined, [item]: answer };
}

export function accepts(prompt: InstallPrompt, value: Json | undefined, template: TemplateDeclaration): value is string {
  try { validateInstallAnswer(prompt, value, template); return true; }
  catch { return false; }
}

export async function askAnswer(interview: Interview, prompt: InstallPrompt, template: TemplateDeclaration,
  ui: KitchenUI, fallback?: string): Promise<string | undefined> {
  if (prompt.help) ui.note(prompt.help);
  const param = prompt.key.startsWith('settings.') && template.parameters?.[prompt.key.slice(9)];
  if (param && param.connector && param.kind === 'optional_id' && (!fallback || fallback === 'off')) {
    if (!await interview.confirm('Enable ' + param.connector + '?')) return 'off';
    fallback = undefined;
  }
  for (;;) {
    const value = prompt.choices ? await interview.select(prompt.label, prompt.choices, fallback)
      : await interview.text(prompt.label, fallback);
    if (value === undefined && !prompt.required) return undefined;
    if (accepts(prompt, value, template)) return value;
    ui.note('Answer is missing or invalid; try again.');
  }
}

export const requiredAnswers = (keys: readonly string[]) =>
  new KitchenError('E_DECL', 'missing or invalid required install answers: ' + keys.join(', '), { required_prompts: keys });


/** The table, not an install question or a model's spelling, supplies these choices. */
export async function askModel(template: TemplateDeclaration, ui: KitchenUI, current?: string): Promise<string> {
  const table = modelBindings(template)!;
  const models = [...new Set(Object.values(table).flatMap(route => route.models))];
  const exact = models.filter(model => !model.endsWith('*'));
  const free = 'Enter another model ID';
  const patterns = models.filter(model => model.endsWith('*'));
  const fallback = current ?? template.agent.model;
  if (patterns.length) {
    ui.note('Allowed model prefixes: ' + patterns.join(', '));
    exact.push(free);
  }
  const prompt: InstallPrompt = { key: 'agent.model', label: 'Agent model', required: true };
  for (;;) {
    const selected = await ui.interview!.select(prompt.label, exact, exact.includes(fallback ?? '') ? fallback : patterns.length ? free : undefined);
    const model = selected === free ? await ui.interview!.text('Model ID', fallback) : selected;
    if (accepts(prompt, model ?? undefined, template)) return model as string;
    ui.note('Choose a listed model or enter a model ID.');
  }
}

export async function chooseBindingId(error: AmbiguousBinding, template: TemplateDeclaration, ui?: KitchenUI): Promise<string> {
  if (!ui?.interview) throw error;
  const table = modelBindings(template)!;
  const labels = error.options.map(id => id + ' (' + table[id]!.provider + ')');
  for (;;) {
    const answer = await ui.interview.select('Model binding', labels);
    const index = answer === undefined || answer === null ? -1 : labels.indexOf(answer);
    if (index >= 0) return error.options[index]!;
    ui.note('Choose one of the matching bindings.');
  }
}

export async function chooseBinding(agent: InstanceDeclaration['agent'], template: TemplateDeclaration, ui?: KitchenUI) {
  try { return selectAgent(agent, template); }
  catch (error) {
    if (!(error instanceof AmbiguousBinding)) throw error;
    return selectAgent({ ...agent, binding: await chooseBindingId(error, template, ui) }, template);
  }
}
