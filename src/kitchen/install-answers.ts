/** Shared collection/validation for install and update. Only closed prompt keys reach the editor. */
import { AmbiguousBinding, filled, gatewayFault, isGateway, limitOf, matchesModel, modelBindings, selectAgent, staysOn, toolNames, validateInstallAnswer, type AgentRoute, type InstanceDeclaration, type InstallPrompt, type TemplateDeclaration } from './decl.js';
import { accountInfo } from '../io/account.js';
import { KitchenError } from './errors.js';
import { briefly, type Interview, type KitchenUI } from './prompt.js';
import { ToolMenu, type MenuItem } from './tool-menu.js';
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

/** The default of a question for this agent. A title that does not fit there, as one in another alphabet, gives way to the name of its folder. */
export function defaultFor(prompt: InstallPrompt, doc: Document, template: TemplateDeclaration): string | undefined {
  if (prompt.default === undefined || !prompt.key.startsWith('git.')) return prompt.default;
  const titled = Object.entries(template.parameters ?? {}).find(([, each]) => each.kind === 'title')?.[0];
  const name = field(doc, 'name'), title = titled && field(doc, 'settings.' + titled);
  const words = [title, name].filter(each => typeof each === 'string').map(each => filled(prompt.default!, each, typeof name === 'string' ? name : 'agent').replace(/\b(agent) agent$/iu, '$1'));
  return words.find(each => accepts(prompt, each, template)) ?? (/[{}]/u.test(prompt.default) ? undefined : prompt.default);
}

/** What a question starts from: the agent's own answer in `doc`, or what a new agent is offered. `now` holds the answers given so far. */
export function offeredFor(prompt: InstallPrompt, doc: Document, now: Document, template: TemplateDeclaration, starter: boolean, deployed: boolean): string | undefined {
  const current = field(doc, prompt.key), own = accepts(prompt, current, template) ? current : undefined, usual = defaultFor(prompt, now, template);
  if (starter) return usual ?? own;
  // Answered before under another name, and nothing runs with it yet.
  if (own !== undefined && !deployed && prompt.key.startsWith('git.') && own === defaultFor(prompt, doc, template)) return usual;
  // Without a setting an agent has that of the template, which need not be what a new one is offered.
  const without = prompt.key.startsWith('settings.') ? template.parameters?.[prompt.key.slice(9)]?.default : undefined;
  return own ?? (without !== undefined && accepts(prompt, without, template) ? without : usual);
}

/** What the provider takes in one request for the model of `doc`, in tokens, where the template knows; of several routes that fit, the least. */
export function modelLimit(doc: Document, template: TemplateDeclaration): number | undefined {
  const model = field(doc, 'agent.model') ?? template.agent.model, binding = field(doc, 'agent.binding');
  const known = typeof model !== 'string' ? [] : Object.entries(modelBindings(template) ?? {})
    .filter(([id, route]) => (binding === undefined || binding === id) && route.models.some(each => matchesModel(each, model)))
    .flatMap(([, route]) => limitOf(route.limits, model) ?? []);
  return known.length ? Math.min(...known) : undefined;
}

/** A number of tokens, where it is a round one of millions also in short. */
const tokens = (count: number): string => count + ' tokens' + (count >= 1_000_000 && count % 100_000 === 0 ? ' (' + count / 1_000_000 + 'M)' : '');

/** What to say of the model where its limit bounds an answer. */
export function limitWords(prompt: InstallPrompt, doc: Document, template: TemplateDeclaration): string | undefined {
  if (!prompt.validation?.model) return undefined;
  const model = String(field(doc, 'agent.model') ?? template.agent.model), takes = modelLimit(doc, template);
  if (settingOf(prompt, template)?.kind !== 'integer') {
    // May it go past its own limit? How far that is: to the context limit of this model.
    if (takes === undefined) return 'How much ' + model + ' takes in one request is not known here, so even with a yes it does not go past the hard limit.';
    const key = template.install?.prompts.find(each => each.validation?.model && settingOf(each, template)?.kind === 'integer')?.key.slice(9);
    const hard = key === undefined ? undefined : Number(field(doc, 'settings.' + key) ?? template.parameters?.[key]?.default);
    const most = 'the context limit of ' + model + ' at its provider: ' + tokens(takes);
    return hard !== undefined && hard >= takes ? 'Here a yes changes nothing: the hard limit is already ' + most + '.'
      : 'With a yes it may go up to ' + most + '.' + (hard === undefined ? '' : ' With no it stays under your hard limit: ' + tokens(hard) + '.');
  }
  return takes === undefined ? 'How much ' + model + ' takes in one request is not known here, so stay under what its provider says.'
    : model + ' takes ' + takes + ' tokens in one request at most.';
}

/** Said where the hard limit in agent.yaml is over what the model takes: the Host then lowers both limits, and the file stays as it is. */
export function overModelLimit(doc: Document, template: TemplateDeclaration): string | undefined {
  const prompt = template.install?.prompts.find(each => each.validation?.model), key = prompt?.key.slice(9), takes = modelLimit(doc, template);
  const soft = template.install?.prompts.some(each => each.validation?.below);
  const own = key === undefined ? undefined : field(doc, 'settings.' + key) ?? template.parameters?.[key]?.default;
  return takes === undefined || own === undefined || Number(own) <= takes ? undefined
    : String(field(doc, 'agent.model') ?? template.agent.model) + ' takes ' + takes + ' tokens in one request at most, so that is the ' + (soft ? 'hard ' : '') + 'limit in place of ' + String(own) + (soft ? ', and the soft limit is lower in proportion.' : '.');
}

/**
 * A question about a number of tokens with the bounds that hold for this agent now: the limit of its model, and the setting that it has
 * to stay under (`now` holds the answers given so far). Its default follows them.
 */
export function boundedFor(prompt: InstallPrompt, now: Document, template: TemplateDeclaration): InstallPrompt {
  const { model, below, max, min = 1 } = prompt.validation ?? {};
  if (!model && !below || settingOf(prompt, template)?.kind !== 'integer') return prompt;
  const takes = modelLimit(now, template) ?? Infinity;
  // The setting above it counts for no more than the model takes, where it is bounded by that itself.
  const over = below && Math.min(Number(field(now, 'settings.' + below.setting) ?? template.parameters?.[below.setting]?.default),
    template.install?.prompts.find(each => each.key === 'settings.' + below.setting)?.validation?.model ? takes : Infinity);
  const most = Math.max(min, Math.min(max ?? Infinity, model ? takes : Infinity, over ? over - below!.by : Infinity));
  if (!Number.isFinite(most)) return prompt;
  const usual = Math.min(Number(prompt.default ?? most), most, over ? Math.floor(over * below!.start / 100_000) * 1000 : Infinity);
  return { ...prompt, validation: { ...prompt.validation, max: most }, ...(prompt.default !== undefined && { default: String(Math.max(usual, min)) }) };
}

/** An answer of before that only the bounds of now (`bounded`) refuse, as the nearest one that they take. */
export const fitted = (prompt: InstallPrompt, bounded: InstallPrompt, value: Json | undefined, template: TemplateDeclaration): Json | undefined =>
  accepts(prompt, value, template) && !accepts(bounded, value, template) && Number(value) > (bounded.validation?.max ?? Infinity) ? String(bounded.validation!.max) : value;

/** What an agent has in agent.yaml (`layer`), in the release that runs (`deployed`), and that release's settings; nothing of the last two where none ran yet. */
export interface FormerSettings {
  layer: Readonly<Record<string, string>>;
  parameters?: TemplateDeclaration['parameters'];
  deployed?: Readonly<Record<string, string>>;
  /** agent.yaml follows another template than the release that runs, as an update that was cut off leaves it: the target's, or a third one's. */
  ahead?: 'target' | 'other';
  /** The target is the template of the release that runs. */
  same?: boolean;
  /** The settings of the builds that the agent still has. */
  earlier?: () => Iterable<Readonly<Record<string, string>>>;
}

/**
 * A digest is of something that the agent has already, and a template's default of what it gives a new agent. So where the default
 * of the target (`target`) is another than that of the template before it (`former`), an agent that was made with the former one
 * and has no digest of its own in agent.yaml (`layer`) goes on with that one, now written there.
 */
export const keptDigests = (layer: object, former: TemplateDeclaration['parameters'] = {}, target: TemplateDeclaration['parameters'] = {}): [string, string][] =>
  Object.entries(target).flatMap(([key, { kind, default: usual }]) => {
    const had = Object.hasOwn(former, key) ? former[key]!.default : undefined;
    return kind === 'sha256' && had !== undefined && had !== usual && !Object.hasOwn(layer, key) ? [[key, had] as [string, string]] : [];
  });

/**
 * The settings that settings of the target template take the place of (a parameter's `from`), as the agent had them, and on the way
 * back the number that such a setting was made of. One that agent.yaml has already is never written over. Where an update was cut
 * off and the target is what runs, the agent has again what it runs with. The digests that it was made with are kept (`keptDigests`).
 */
export function carriedSettings({ layer, parameters: former = {}, deployed = {}, ahead, same, earlier = () => [] }: FormerSettings, target: TemplateDeclaration['parameters'] = {}): Map<string, string> {
  const carried = new Map<string, string>(), has = (of: object, key: string) => Object.hasOwn(of, key);
  if (same) return new Map(ahead === 'other' ? Object.entries(deployed).filter(([key]) => !has(layer, key)) : []);
  for (const [key, value] of keptDigests(layer, former, target)) carried.set(key, value);
  // What agent.yaml says, and the default of the release that runs, unless agent.yaml is the target's already and so says all.
  const had = (key: string) => layer[key] ?? (ahead === 'target' ? undefined : former[key]?.default);
  for (const [key, { from }] of Object.entries(target)) {
    if (!from || has(target, from.setting) || has(layer, key)) continue;
    const value = has(former, key) ? undefined : had(from.setting);
    if (value === undefined) continue;
    // Another answer that the person gave to a build that the agent has gone back from stands.
    const said = from.answer === undefined ? undefined : [...earlier()].map(each => each[key]).find(each => each !== undefined && each !== from.answer);
    carried.set(key, said ?? from.answer ?? String(Math.floor(Number(value) * from.percent! / 100)));
  }
  for (const [key, { from }] of Object.entries(former)) {
    if (from?.percent !== 100 || has(target, key) || !has(target, from.setting) || has(former, from.setting) || has(layer, from.setting)) continue;
    const value = had(key);
    // The default says nothing new, unless a build that the agent still has said it too: then the way back is to that very build.
    if (value !== undefined && (value !== target[from.setting]!.default || [...earlier()].some(each => each[from.setting] === value))) carried.set(from.setting, value);
  }
  return carried;
}

/** The settings in agent.yaml that the target template has not: they leave it. One that nothing here knows stays, for the check to name. */
export const droppedSettings = ({ layer, parameters: former = {}, ahead, same }: FormerSettings, target: TemplateDeclaration['parameters'] = {}): string[] => {
  const replaced = new Set(Object.values(target).map(each => each.from?.setting));
  return Object.keys(layer).filter(key => !Object.hasOwn(target, key) && (Object.hasOwn(former, key) || replaced.has(key) || (same && ahead === 'other')));
};

const settingOf = (prompt: InstallPrompt, template: TemplateDeclaration) => prompt.key.startsWith('settings.') ? template.parameters?.[prompt.key.slice(9)] : undefined;
/** Asked on a list of boxes: what the agent may use, a connector or something else that is on or off. */
export const isBox = (prompt: InstallPrompt, template: TemplateDeclaration): boolean => {
  const parameter = settingOf(prompt, template);
  return parameter?.kind === 'toggle' || (parameter?.kind === 'optional_id' && parameter.connector !== undefined);
};
/** Something that a new agent has on, that an agent from before it, which has no answer to it, has off, and that the template wants it asked about. */
export const offeredToExisting = (prompt: InstallPrompt, doc: Document, template: TemplateDeclaration): boolean => {
  const parameter = settingOf(prompt, template);
  return prompt.askOnUpdate === true && parameter?.kind === 'toggle' && prompt.default === 'on' && parameter.default === 'off' && field(doc, prompt.key) === undefined;
};

/** What a template has that the agent's own, with the parameters `former`, had not, and that stays off until somebody turns it on. */
export const newChoices = (former: Readonly<Record<string, unknown>>, template: TemplateDeclaration): string[] => (template.install?.prompts ?? [])
  .filter(prompt => isBox(prompt, template) && !Object.hasOwn(former, prompt.key.slice(9)) && settingOf(prompt, template)!.default === 'off' && !(prompt.askOnUpdate && prompt.default === 'on'))
  .map(prompt => briefly(boxLabel(prompt, template)));

/** A choice by the words that the template shows for each answer, where it has some. */
async function choose(interview: Interview, { label, labels }: InstallPrompt, choices: readonly string[], fallback?: string): Promise<string | null | undefined> {
  const shown = labels ?? choices, at = fallback === undefined ? -1 : choices.indexOf(fallback);
  const picked = await interview.select(label, shown, shown[at] ?? fallback), index = picked == null ? -1 : shown.indexOf(picked);
  return choices[index] ?? picked;
}

export async function askAnswer(interview: Interview, prompt: InstallPrompt, template: TemplateDeclaration,
  ui: KitchenUI, fallback?: string, turnedOn = false, limit?: string): Promise<string | undefined> {
  if (prompt.help && !turnedOn) ui.note(prompt.help);
  if (limit) ui.note(limit);
  if (prompt.warning) (ui.warning ?? (text => ui.note('WARNING: ' + text)))(prompt.warning);
  const param = prompt.key.startsWith('settings.') && template.parameters?.[prompt.key.slice(9)];
  if (param && param.connector && param.kind === 'optional_id' && !turnedOn && (!fallback || fallback === 'off')) {
    if (!await interview.confirm('Turn on ' + connectorName(param.connector) + '?')) return 'off';
    fallback = undefined;
  }
  for (;;) {
    const value = prompt.choices ? await choose(interview, prompt, prompt.choices, fallback)
      : await interview.text(prompt.label, fallback);
    if (value === undefined && !prompt.required) return undefined;
    if (accepts(prompt, value, template)) return value;
    ui.note(whyNot(prompt, value, template));
  }
}

/** What is wrong with an answer, and one that would do. */
export function whyNot(prompt: InstallPrompt, value: string | null | undefined, template: TemplateDeclaration): string {
  if (prompt.choices) return 'Pick one of the ' + prompt.choices.length + ' answers in the list by its number or with the arrows.';
  const { key } = prompt, kind = key.startsWith('settings.') ? template.parameters?.[key.slice(9)]?.kind : undefined;
  const { min, max } = prompt.validation ?? {}, number = /^[0-9]+$/u.test(value ?? '') ? Number(value) : undefined;
  if (number !== undefined && min !== undefined && number < min) return value + ' is too small: the smallest that works is ' + min + '.' + (prompt.default ? ' ' + prompt.default + ' is a good start.' : '');
  if (number !== undefined && max !== undefined && number > max) return value + ' is too large: the largest that works is ' + max + '.' + (prompt.default ? ' ' + prompt.default + ' is a good start.' : '');
  const [rule, example] = key === 'git.email' ? ['An email address is needed', 'mac@example.com']
    : key === 'git.name' ? ['Use Latin letters, digits, spaces and . _ ( ) -', 'My agent']
      : kind === 'integer' ? ['A whole number is needed, digits only', prompt.default ?? '160000']
        : kind === 'optional_id' ? ['Your numeric ID is needed, digits only, not your @name', '123456789']
          : kind === 'title' ? ['Use up to 64 letters, digits, spaces and . _ \' -, starting with a letter or a digit', 'Mac']
            : key === 'name' ? ['Use up to 64 characters', 'Mac']
              : /^(?:home|paths\.|inputs\.|tools\.)/u.test(key) ? ['A full path is needed, starting with /', prompt.default ?? accountInfo().homedir + '/agent']
                : ['It has to fit ' + (prompt.validation?.pattern ? 'the pattern ' + prompt.validation.pattern.source : 'what the template allows here'), prompt.default];
  return (value ? '"' + value.slice(0, 60) + '" does not work here. ' : 'This needs an answer. ') + rule + (example ? ', for example ' + example : '') + '.';
}

const CYRILLIC: Record<string, string> = Object.fromEntries(('а-a б-b в-v г-h ґ-g д-d е-e є-ie ж-zh з-z и-y і-i ї-i й-i к-k л-l м-m н-n о-o п-p р-r с-s т-t у-u ф-f х-kh ц-ts ч-ch ш-sh щ-shch ' +
  'ь- ю-iu я-ia ы-y э-e ё-e ъ- ў-u').split(' ').map(pair => pair.split('-') as [string, string]));
/** The name for the folder and the service of an agent called `title`: a-z, 0-9 and -, from a letter, at most 31. */
export function technicalName(title: string): string {
  // Composed first: й and ї are letters of their own, not и and і with a mark to drop.
  const latin = [...title.normalize('NFC').toLowerCase()].map(char => CYRILLIC[char] ?? char.normalize('NFKD').replace(/\p{M}/gu, '')).join('');
  const word = latin.replace(/['’]/gu, '').replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '');
  const from = /^[a-z]/u.test(word) ? word : 'agent' + (word && '-' + word);
  return from.slice(0, 31).replace(/-+$/u, '');
}
/** `name`, or the first of name-2, name-3, … that nothing is kept under yet. */
export function freeName(name: string, taken: (name: string) => boolean): string {
  for (let n = 1;; n++) {
    const end = n === 1 ? '' : '-' + n, next = name.slice(0, 31 - end.length).replace(/-+$/u, '') + end;
    if (!taken(next)) return next;
  }
}

export const requiredAnswers = (keys: readonly string[], wayOn = '') =>
  new KitchenError('E_DECL', 'missing or invalid required install answers: ' + keys.join(', ') + wayOn, { required_prompts: keys });


export const connectorName = (id: string) => id[0]!.toUpperCase() + id.slice(1);

/** How a person gets at a model through a route, by what the route needs. Another route is named by its id. */
export function routeLabel(id: string, route: AgentRoute): string {
  const secrets = route.secrets ?? [];
  if (route.provider === 'openai-codex' && !secrets.length) return 'ChatGPT subscription (sign in with a code in your browser)';
  if (isGateway(route)) return 'Gate (its address and your token)';
  if (secrets.includes('ANTHROPIC_API_KEY')) return 'Claude API key';
  if (secrets.includes('ANTHROPIC_AUTH_TOKEN')) return 'Claude auth token';
  if (secrets.includes('OPENAI_API_KEY')) return 'OpenAI API key';
  return id + ' (' + route.provider + ')';
}

const ABOUT_KEY = 'What Anthropic offers for an agent like this one: you make the key in Claude Console, and pay by use.';
/** What the Gate is, and which gateway of somebody else's will do: what the Host sends, and where (its src/index.ts and src/codex-subscription-adapter.ts). */
const ABOUT_GATE = 'A server of your own or of your team between the agent and its model: it has the accounts or keys, and the agent only its address and a token. ' +
  'Another gateway works too if it speaks Anthropic\'s Messages API for Claude models, and OpenAI\'s Responses API for GPT ones. One with Chat Completions alone does not.';
const fit = new Set<string>();
/**
 * Whether what answers at a gateway's address takes the requests of the agent, asked without a token and without following it to another
 * address. `fault`: it does not. `silent`: nothing answered, so it is not known.
 */
export async function knock(name: string, address: string): Promise<{ fault?: string; silent?: string }> {
  const { makes, ask, speaks } = LEGS[name]!, url = address.replace(/\/+$/u, '') + ask, { host } = new URL(address);
  // Asked once: a question gone through again after a step back knocks no second time.
  if (fit.has(url)) return {};
  let answer: Response;
  try { answer = await fetch(url, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10_000), body: '{}', headers: { 'content-type': 'application/json', ...(name === 'CLAUDE_GATE_URL' && { 'anthropic-version': '2023-06-01' }) } }); }
  catch { return { silent: 'Nothing answers at ' + host + ' from this computer now. Check the address, and whether it starts with https. If the Gate is inside a private network, as Tailscale or a VPN, connect to that first.' }; }
  void answer.body?.cancel().catch(() => undefined);
  if (answer.status >= 300 && answer.status < 400 || answer.type === 'opaqueredirect') return { fault: host + ' sends requests on to another address, and your token would go there too. Give the address that answers itself.' };
  if (answer.status === 404 || answer.status === 405 || /^text\/html\b/iu.test(answer.headers.get('content-type') ?? '')) return { fault: 'There is no gateway for ' + makes + ' models at this address: it has to speak ' + speaks + ' at ' + url + '.' };
  fit.add(url);
  return {};
}

/** One gateway can have the accounts of both makers, each under a path of its own: `other` is the same thing of its other side. */
const LEGS: Readonly<Record<string, { makes: string; path: string; ask: string; speaks: string; other: string; token: string } | undefined>> = {
  CLAUDE_GATE_URL: { makes: 'Claude', path: '/anthropic', ask: '/v1/messages', speaks: 'Anthropic\'s Messages API', other: 'CODEX_BASE_URL', token: 'CLAUDE_GATE_TOKEN' },
  CODEX_BASE_URL: { makes: 'GPT', path: '/codex', ask: '/responses', speaks: 'OpenAI\'s Responses API', other: 'CLAUDE_GATE_URL', token: 'CODEX_GATE_TOKEN' },
};
/**
 * The address of a gateway and, where it is the one that the agent uses already (`before`), for either maker's models, the token that it
 * has for it.
 */
export async function askGateway(interview: Interview, ui: KitchenUI, name: string, before: ReadonlyMap<string, unknown>): Promise<{ address: string; token?: string }> {
  const leg = LEGS[name]!, other = LEGS[leg.other]!, was = before.get(leg.other), token = before.get(other.token);
  const fine = (at: string, address: unknown, token: unknown) => typeof address === 'string' && typeof token === 'string' && gatewayFault(at, address) === undefined ? { address, token } : undefined;
  const own = fine(name, before.get(name), before.get(leg.token)), had = own ?? fine(leg.other, was, token), bare = had?.address.replace(/\/+$/u, '');
  const usual = own?.address ?? (bare?.endsWith(other.path) ? bare.slice(0, -other.path.length) + leg.path : undefined);
  ui.note('For ' + leg.makes + ' models the Gate has an address like https://gate.example.com' + leg.path + '. The agent sends its requests there with ' + leg.ask + ' after it, in the form of ' + leg.speaks + '.');
  for (;;) {
    let address = (await interview.text(secretLabel(name), usual) ?? '').trim();
    const fault = gatewayFault(name, address);
    if (fault !== undefined) { ui.note(fault); continue; }
    const { origin, pathname } = new URL(address);
    if (pathname === '/') {
      const whole = origin + leg.path, picked = await interview.select('Most gateways have ' + leg.makes + ' models under ' + leg.path + '. Which address is it?', [whole, origin], whole);
      if (picked == null) { ui.note('Choose one of the two.'); continue; }
      address = picked;
    }
    const { fault: unfit, silent } = await knock(name, address);
    if (unfit !== undefined) { ui.note(unfit); continue; }
    if (silent !== undefined) {
      ui.note(silent);
      if (await interview.select('Keep this address?', ['Type it again', 'Keep it: ' + address], 'Type it again') !== 'Keep it: ' + address) continue;
    }
    return had && new URL(had.address).origin === origin ? { address, token: had.token } : { address };
  }
}

/** What to call a credential when asking for it; the name in the declaration follows in brackets. */
export function secretLabel(name: string): string {
  if (name === 'CODEX_GATE_TOKEN' || name === 'CLAUDE_GATE_TOKEN') return 'Your token for the Gate';
  const leg = LEGS[name];
  if (leg) return 'The address of the Gate for ' + leg.makes + ' models';
  const words = { ANTHROPIC_API_KEY: 'Your Claude API key', ANTHROPIC_AUTH_TOKEN: 'Your Claude auth token', OPENAI_API_KEY: 'Your OpenAI API key',
    TELEGRAM_BOT_TOKEN: 'The bot token from @BotFather', WEBUI_PASSWORD: 'The password of its Web UI' }[name];
  return words ? words + ' (' + name + ')' : 'Secret ' + name;
}

/**
 * The model and, where the template has several routes, how the agent gets at it: first the route, then one of its models.
 * The table, not an install question or a model's spelling, supplies these choices.
 */
export async function askModel(template: TemplateDeclaration, ui: KitchenUI, current?: string, binding?: string, fixed = false): Promise<{ model: string; binding?: string }> {
  const table = modelBindings(template)!, interview = ui.interview!;
  const offers = (id: string, model: string | undefined) => model !== undefined && table[id]!.models.some(m => m.endsWith('*') ? model.startsWith(m.slice(0, -1)) : m === model);
  // `fixed`: an agent that runs keeps its route here (`connectome update --model` changes it).
  const ids = fixed && binding !== undefined && Object.hasOwn(table, binding) ? [binding] : Object.keys(table), wanted = current ?? template.agent.model;
  const id = ids[0]!;
  let group = [id];
  if (ids.length > 1) {
    const labels = ids.map(key => routeLabel(key, table[key]!));
    // One gateway for the models of several makers is one way. Other routes with one name are told apart by their ids.
    const names = labels.map((label, i) => isGateway(table[ids[i]!]!) || labels.indexOf(label) === labels.lastIndexOf(label) ? label : label + ' (' + ids[i] + ')');
    const before = binding !== undefined && ids.includes(binding) ? binding : ids.find(key => offers(key, wanted)) ?? id;
    for (;;) {
      // A line under a way that needs one.
      const about = Object.fromEntries(ids.flatMap((key, i) => isGateway(table[key]!) ? [[names[i]!, ABOUT_GATE]] : table[key]!.secrets?.includes('ANTHROPIC_API_KEY') ? [[names[i]!, ABOUT_KEY]] : []));
      const answer = await interview.select('How does the agent get to its model?', [...new Set(names)], names[ids.indexOf(before)], about);
      if (typeof answer === 'string') { group = ids.filter((_, i) => names[i] === answer); break; }
      ui.note('Choose one of the ways listed.');
    }
  }
  const offering = (model: string | undefined) => group.find(key => offers(key, model));
  const models = [...new Set(group.flatMap(key => table[key]!.models))], exact = models.filter(model => !model.endsWith('*')), patterns = models.filter(model => model.endsWith('*'));
  const other = 'Another model' + (patterns.length ? ' (' + patterns.join(', ') + ')' : '');
  const choices = patterns.length ? [...exact, other] : exact;
  const fallback = offering(wanted) ? wanted : exact[0];
  const prompt: InstallPrompt = { key: 'agent.model', label: 'Model', required: true };
  for (;;) {
    const selected = await interview.select(prompt.label, choices, exact.includes(fallback ?? '') ? fallback : patterns.length ? other : undefined);
    const model = selected === other ? await interview.text('Model ID', fallback) : selected;
    if (typeof model === 'string' && accepts(prompt, model, template) && offering(model)) return { model, ...(ids.length > 1 && { binding: offering(model)! }) };
    ui.note('Choose a listed model, or enter the ID of one this route takes.');
  }
}

/** The name of a box. A connector's question may ask for something of it, as an ID: that box is called after the connector itself. */
const boxLabel = (prompt: InstallPrompt, template: TemplateDeclaration): string => {
  const { connector } = settingOf(prompt, template)!, name = connector && connectorName(connector);
  return name && !(prompt.label.startsWith(name) && prompt.label.includes(': ')) ? name : prompt.label;
};

/** What a box is called in a sentence: `Files` of `Files: a folder of its own`. */
export const boxName = (prompt: InstallPrompt, template: TemplateDeclaration): string => briefly(boxLabel(prompt, template));
/** What an agent has of a box that nobody answered for it: what the template says of an agent without the setting, never what a new one is offered. */
export const unanswered = (prompt: InstallPrompt, template: TemplateDeclaration): string => settingOf(prompt, template)?.default ?? 'off';
/** What a box starts from: nothing for a new agent, so that it is offered what the template offers, else what the agent has. */
export const boxNow = (prompt: InstallPrompt, doc: Document, template: TemplateDeclaration, starter: boolean): Json | undefined =>
  starter ? undefined : field(doc, prompt.key) ?? unanswered(prompt, template);
/** The same where nobody is asked. */
export const boxUnasked = (prompt: InstallPrompt, doc: Document, template: TemplateDeclaration): string => {
  const own = field(doc, prompt.key);
  return accepts(prompt, own, template) ? own : unanswered(prompt, template);
};

const MENUS = { memory: 'What should its memory keep besides its notes?', connectors: 'Which connectors should the agent have besides this chat?', tools: 'Which tools may the agent use besides its memory?' };
export const menuOf = (prompt: InstallPrompt): keyof typeof MENUS => prompt.menu ?? 'tools';

/**
 * One list of what the agent has or may use, asked once with a box for each: what its memory keeps, its connectors, or its tools
 * (`prompts` are all of one list). One that works only with another one cannot be ticked without it. `current` is what the agent has; without that, a
 * box is ticked as the template offers it to a new agent.
 */
export async function askBoxes(interview: Interview, prompts: readonly InstallPrompt[], template: TemplateDeclaration,
  current: (prompt: InstallPrompt) => Json | undefined): Promise<Map<string, boolean>> {
  const items = prompts.map(prompt => {
    const value = current(prompt) ?? prompt.default, { needs } = settingOf(prompt, template)!, at = prompts.findIndex(each => each.key === 'settings.' + needs);
    return { label: boxLabel(prompt, template), checked: value !== undefined && value !== 'off', ...(prompt.help && { detail: prompt.help }),
      ...(needs !== undefined && at >= 0 && { needs: at }) };
  });
  const ticked = await interview.checklist(MENUS[menuOf(prompts[0]!)], items);
  return new Map(prompts.map((prompt, i) => [prompt.key, ticked[i]!]));
}

/** The question whose answer is the single tools that are off, where the template has every tool in categories. */
export const isToolsOff = (prompt: InstallPrompt, template: TemplateDeclaration): boolean => settingOf(prompt, template)?.kind === 'tools';
/**
 * The categories of the template with what is asked here (`prompts`) and what this system has. `current`: what the agent has of a box, as
 * for askBoxes; `off`: the single tools that are off; `answered`: a box that was asked about before this menu.
 */
export function toolMenu(prompts: readonly InstallPrompt[], template: TemplateDeclaration, current: (prompt: InstallPrompt) => Json | undefined, off: readonly string[], windows = process.platform === 'win32', answered: (prompt: InstallPrompt) => boolean = () => false): ToolMenu {
  const asked = new Map(prompts.filter(prompt => isBox(prompt, template)).map(prompt => [prompt.key, prompt])), items: (MenuItem & { on: boolean })[] = [];
  const parts = template.install!.tools!.map(part => {
    const tools = part.tools.filter(tool => (tool.on === undefined || (tool.on === 'windows') === windows) && (tool.needs ?? []).every(each => asked.has('settings.' + each)));
    for (const { name, label, help, needs = [], always, whole } of tools)
      items.push({ id: name, label: name + ': ' + label, single: true, on: !off.includes(name), needs: needs.map(each => 'settings.' + each), ...(help && { detail: help }), ...(always && { always }), ...(whole && { whole }) });
    const rows = part.rows.filter(row => asked.has(row) || tools.some(each => each.name === row));
    for (const prompt of rows.flatMap(row => asked.get(row) ?? [])) {
      const value = current(prompt) ?? prompt.default, { needs } = settingOf(prompt, template)!;
      items.push({ id: prompt.key, label: boxLabel(prompt, template), single: false, ...(answered(prompt) && { answered: true }), on: value !== undefined && value !== 'off', needs: needs !== undefined && asked.has('settings.' + needs) ? ['settings.' + needs] : [], ...(prompt.help && { detail: prompt.help }) });
    }
    return { title: part.title, group: part.group, ...(part.about && { about: part.about }), rows, tools: tools.map(each => each.name) };
  });
  return new ToolMenu(parts.filter(part => part.rows.length || part.tools.length), items);
}
/** The names that another system has, or a box that is not asked about here: they stay as they were. */
export const offElsewhere = (menu: ToolMenu, template: TemplateDeclaration, off: readonly string[]): string[] => {
  const here = new Set(menu.parts.flatMap(part => part.tools));
  return template.install!.tools!.flatMap(part => part.tools).filter(tool => !staysOn(tool) && off.includes(tool.name) && !here.has(tool.name)).map(tool => tool.name);
};
/** Why a list of single tools to turn off is no good: it was typed, so a name that means nothing is a mistake. */
export function toolFault(value: string, template: TemplateDeclaration): string | undefined {
  const all = new Map(template.install?.tools?.flatMap(part => part.tools).map(tool => [tool.name, tool]));
  for (const name of toolNames(value)) {
    if (!all.has(name)) return 'there is no tool ' + name;
    const tool = all.get(name)!;
    if (tool.always !== undefined) return name + ' stays on: ' + tool.always;
    if (tool.whole) return name + ' goes on and off with settings.' + tool.needs![0]!;
  }
  return undefined;
}

export async function chooseBindingId(error: AmbiguousBinding, template: TemplateDeclaration, ui?: KitchenUI): Promise<string> {
  if (!ui?.interview) throw error;
  const table = modelBindings(template)!;
  const labels = error.options.map(id => id + ': ' + routeLabel(id, table[id]!));
  for (;;) {
    const answer = await ui.interview.select('How does the agent get to its model?', labels);
    const index = answer === undefined || answer === null ? -1 : labels.indexOf(answer);
    if (index >= 0) return error.options[index]!;
    ui.note('Choose one of the ways listed.');
  }
}

export async function chooseBinding(agent: InstanceDeclaration['agent'], template: TemplateDeclaration, ui?: KitchenUI) {
  try { return selectAgent(agent, template); }
  catch (error) {
    if (!(error instanceof AmbiguousBinding)) throw error;
    return selectAgent({ ...agent, binding: await chooseBindingId(error, template, ui) }, template);
  }
}
