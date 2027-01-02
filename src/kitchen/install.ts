/** First-use interview, then the ordinary Kitchen operations. No installer policy reaches the engine. */
import fs from 'node:fs';
import { accountInfo } from '../io/account.js';
import path from 'node:path';
import { realHost } from '../io/host.js';
import { SECRET_LIMIT, type ValueRules } from '../io/secret-environment.js';
import { chosenBinding, directSecretNames, fileSecretNames, secretFiles, implicitBinding, CLAUDE_GATE_INPUTS, GATE_INPUTS, type AgentRoute, secretValueRules, modelBindings, madeSecretNames, offersCodexLogin, resolveDeclarations, secretNames, TOOL_DEFAULTS, validateAgentName, validateInstanceDeclaration, validateTemplateReference,
  type CliPins, type InstallPrompt, type TemplateDeclaration, type TemplateReference } from './decl.js';
import { resolveLatest, trackingNames } from './cli-pins.js';
import { authFile, checkCodexHome, systemCli, systemCliRefusal, type CliFacts, type CliSystemSkips } from './agent-cli.js';
import { defaultBun, OWN_BUNS, ownBun } from './atomic.js';
import { isNpmHost, isPackedHost, isSystemEngine, readTemplateDeclaration, templateFor, toolList, toolNames, unitName } from './decl.js';
import { MAC } from '../io/platform.js';
import { onBun, requireSystemBun, requireSystemPython, runtimeCheck } from './system-tools.js';
import { checkPrerequisites, connectorNodeNeed, connectorProgramNeed, ensurePrerequisites, showInstallCommands, templateNeed, withInstallCommands, type OfferSeams } from './prerequisites.js';
import { bindCodex, chooseCodexAuth, deviceCode, keepSignIn, type LoginChoice } from './login.js';
import { assertDeclaration, replaceDeclaration, snapshotDeclaration, syncDeclarationDirectory,
  type DeclarationSnapshot } from './decl-edit.js';
import { KitchenError, lateFailureStatus, REVERSE_ADOPTION_HINT } from './errors.js';
import { fetchInputs, type FetchFacts, type FetchSeams } from './fetch.js';
import { accepts, askAnswer, askBoxes, boxName, askModel, boundedFor, carriedSettings, chooseBinding, droppedSettings, field, fitted, keptDigests, limitWords, noteJsonRewrite, offeredFor, readDocument, requiredAnswers, secretLabel, setField, technicalName, freeName, isBox, isToolsOff, offElsewhere, toolFault, toolMenu, whyNot, type Document, boxNow, boxUnasked, menuOf } from './install-answers.js';
import { installedIn, newer, OWN_RELEASES, SHARED_RELEASES } from './newest.js';
import { applyPackedHost } from './packed-host.js';
import { applied, applyHostAgent, isHostAgent, keepAfterLogout, keptLines, keptSecrets, rememberSecrets, serviceOf, unfinished, wentBackTo, whatIsNew, workOf } from './host-agent.js';
import { readBoundedFd, readTemplateObject, templateView } from './inputs.js';
import { remote } from './remote.js';
import { resolveTemplate, scatteredStarter, starterInstance, TOFU } from './new.js';
import { callerFromBytes, type Caller, DECL_LIMIT, declarationFailure, keepReceipt, loadCaller, resolveCaller, runOp,
  lockKitchen, type Context, type Outcome } from './ops.js';
import { forgetSupersededSecrets } from './owned-build.js';
import { briefly, terminalInputUnavailable, type Interview, type KitchenUI } from './prompt.js';
import { agentCommand, agentFolder, agents, homely, typed } from './typed.js';
import { sha256 } from './recipe.js';
import { annotateContext, fetchCheckpoint, operationFailure, receiptLine, writeAtomic } from './receipt.js';
import { locatorPath, readCurrentRelease } from './release.js';
import { activationSecrets, readKitchenSecrets, deployedSecrets, storedSecrets, type SecretScrubber } from './secrets.js';
import { occupied, renameNoReplace, requireAncestors } from './state.js';
import { absentChoices, programSystem, runsHere } from './programs.js';
import { choosePort, makePassword, showHostWeb, showWeb } from './web.js';
import { WayBack } from './way-back.js';
import { askKeys, WayIn, whyNotSecret } from './way-in.js';

export interface InstallArgs {
  bundle?: string;
  source: string | null;
  commit: string | null;
  dir: string | null;
  decl: string | null;
  answers: string | null;
  yes: boolean;
  /** The caller took this commit from a release it has checked, and the person has agreed to that release. */
  acceptPin?: boolean;
  /** With `decl`: the template's commit that this agent goes over to, or 'newest', and whether its settings stay without being asked about. */
  to?: string;
  keepAnswers?: boolean;
  /** Only what the agent may use is asked about: the rest of its settings stays. */
  only?: 'tools';
  /** `connectome configure`: the person is asked what to change, and nothing is updated. */
  configure?: true;
  /** The agent was named, as `connectome update` does, and not chosen from a list. */
  named?: boolean;
  tui?: boolean;
  secretsFd: number | null;
}

type Step = 'template' | 'confirm' | 'prerequisites' | 'answers' | 'secrets' | 'declaration' | 'fetch' | 'packages' | 'plan' | 'prepare' | 'verify' | 'login' | 'start' | 'remote' | 'web';
const STEP_WORDS: Record<Step, string> = { template: 'the template could not be read', confirm: 'the template was not accepted',
  prerequisites: 'something the agent runs on is missing', answers: 'an answer does not work', secrets: 'the credentials do not work yet',
  declaration: 'the agent\'s settings could not be written', fetch: 'a part of the agent could not be fetched', packages: 'a shared package is missing',
  plan: 'the plan does not hold', prepare: 'the agent could not be built', verify: 'a check before the first start failed',
  login: 'the sign-in did not finish', start: 'the agent did not start', remote: 'the backup was not set up', web: 'its Web UI could not be shown' };
const STAGE_WORDS = { fetch: 'Fetch its parts and check their SHA-256', plan: 'Plan the build', prepare: 'Build it and create its empty memory',
  verify: 'Check everything before the first start', start: 'Start it as a service of your account' };
type CallerOptions = NonNullable<Parameters<typeof callerFromBytes>[1]>;
interface InstallOptions {
  offerChat?: (file: string) => void;
  callerOptions: CallerOptions;
  scrubber: SecretScrubber;
  ui: KitchenUI;
  descriptor?: ReadonlyMap<string, unknown>;
  fetchSeams?: FetchSeams;
  /** Tests only: the prerequisite check's command runner, downloads and machine facts. */
  prerequisiteSeams?: OfferSeams;
}

export function answersFile(file: string | null): Document {
  if (file === null) return {};
  try {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    try {
      if (!fs.fstatSync(fd).isFile()) throw new Error();
      return readDocument(readBoundedFd(fd, DECL_LIMIT));
    } finally { fs.closeSync(fd); }
  } catch { throw new KitchenError('E_DECL', '--answers needs a strict UTF-8 YAML or JSON mapping of at most 1 MiB'); }
}

function promptsFor(doc: Document, template: TemplateDeclaration): InstallPrompt[] {
  const prompts = [...(template.install?.prompts ?? [])];
  const fallback = (key: string, label: string) => {
    // The standalone schema still requires a model and an identity for Git
    // state, including for templates written before install was introduced.
    const required: InstallPrompt = { key, label, required: true };
    const index = prompts.findIndex(prompt => prompt.key === key);
    if (index >= 0) prompts[index] = { ...prompts[index]!, required: true };
    else prompts.push({ ...required, required: !accepts(required, field(doc, key), template) });
  };
  if (!modelBindings(template) && !template.agent.model) fallback('agent.model', 'Agent model');
  if (Object.values(template.state ?? {}).some(resource => resource.kind === 'git')) {
    fallback('git.name', 'Git name');
    fallback('git.email', 'Git email');
  }
  return prompts;
}

/** Where an installed agent is looked for, and its name among the names of this account. Windows, which has no releases of Kitchen's (src/windows/main.ts), has its own. */
export interface Installed { stands(doc: Document): boolean; setting(doc: Document, setting: string): string | undefined; taken(home: string, name: string, own: string | undefined): boolean }
const standsAt = (doc: Document) => { const root = field(doc, 'paths.root'); return typeof root !== 'string' || occupied(path.join(root, 'current')); };
/** What was filled from a seed already, by the name of the state resource: from then on the kind of agent holds, also where the installation was cut off before the first start. */
function seeded(doc: Document): Record<string, string> {
  const root = field(doc, 'paths.root'), made: Record<string, string> = {};
  if (typeof root !== 'string') return made;
  const records = path.join(root, 'kitchen', 'state');
  try {
    for (const leaf of fs.readdirSync(records)) {
      const seed: unknown = leaf.endsWith('.json') ? (JSON.parse(fs.readFileSync(path.join(records, leaf), 'utf8')) as Record<string, unknown>)['seed_sha256'] : undefined;
      if (typeof seed === 'string') made[leaf.slice(0, -5)] = seed;
    }
  } catch { /* what is there is read, and judged, where the state is prepared */ }
  return made;
}
/** An agent that stays the kind it is: it runs, or its memory is made. */
const settled = (doc: Document, starter: boolean, stands = standsAt) => !starter && (stands(doc) || Object.keys(seeded(doc)).length > 0);

/**
 * Which kind of agent this is to be, where the template has several (its `variants`): asked before the rest, since the other questions
 * hang on it. An agent that is installed stays what it is. `starter`: a new agent, which may have the name of one that is there until
 * it is asked for its own. `deployed`: the setting of the release that runs, read only where there is one.
 */
export async function askKind(doc: Document, result: Document, authored: TemplateDeclaration, answers: Document, ask: KitchenUI['interview'], ui: KitchenUI,
  starter: boolean, deployed: (setting: string) => string | undefined, stands = standsAt): Promise<TemplateDeclaration> {
  if (!authored.variants) return authored;
  const key = 'settings.' + authored.variants.setting, prompt = authored.install?.prompts.find(each => each.key === key), usual = authored.parameters![authored.variants.setting]!.default!;
  const before = field(doc, key), given = answers[key], fixed = settled(doc, starter, stands);
  delete answers[key];
  const of = (kind: Document[string] | undefined): TemplateDeclaration => {
    try { return templateFor(kind === undefined ? undefined : { [authored.variants!.setting]: String(kind) }, authored); }
    catch { throw new KitchenError('E_DECL', 'invalid install answer for ' + key); }
  };
  if (fixed) {
    if (given !== undefined && given !== (before ?? usual)) throw new KitchenError('E_DECL', key + ' is chosen when an agent is installed, and this one is: it stays ' + String(before ?? usual) + '. To have the other, install another agent');
    // Before the first start no release says which it is, and the seed that its memory was made from does.
    const made = Object.entries(seeded(doc)), fits = (kind: string) => made.every(([name, seed]) => { const resource = of(kind).state?.[name]; return resource?.kind === 'git' && resource.seed?.sha256 === seed; });
    const named = String(before ?? usual), kinds = [usual, ...Object.keys(authored.variants.of)];
    const runs = stands(doc) ? deployed(authored.variants.setting) ?? usual : !kinds.includes(named) || fits(named) ? named : kinds.find(fits) ?? named;
    if ((before ?? usual) !== runs) throw new KitchenError('E_DECL', key + ' in agent.yaml is ' + String(before ?? usual) + ', and the agent was installed with ' + String(runs) + ', which stays. Write that there again');
    const now = before ?? usual, shown = prompt?.labels?.[prompt.choices!.indexOf(String(now))] ?? String(now);
    if (ask && prompt) ui.note(briefly(prompt.label).replace(/[?:]$/u, '') + ': ' + briefly(shown) + '. That is chosen when an agent is installed, and stays.');
    return of(before);
  }
  const kind = given ?? (prompt && (ask ? await askAnswer(ask, { ...prompt, required: true }, authored, ui, typeof before === 'string' && accepts(prompt, before, authored) ? before : prompt.default ?? usual)
    : before ?? prompt.default)) ?? before ?? usual;
  const template = of(kind);
  setField(result, key, String(kind));
  return template;
}

/**
 * The questions as this machine allows them. A connector that drives a program which the machine cannot have is not offered, nor is
 * what is asked of it (`left`). Of the answers to a question, those that stand for a program of the person's own which is not here go,
 * and `absent` says why.
 */
export function interviewPrompts(all: readonly InstallPrompt[], template: TemplateDeclaration, system = programSystem(), there?: (file: string) => boolean): { prompts: InstallPrompt[]; left: InstallPrompt[]; absent: Map<string, string> } {
  const settingOf = (key: string) => key.startsWith('settings.') ? template.parameters?.[key.slice(9)] : undefined;
  const elsewhere = (key: string): boolean => {
    const parameter = settingOf(key), external = parameter?.connector === undefined ? undefined : template.externals?.[parameter.connector];
    return (external !== undefined && !runsHere(external, system)) || (parameter?.needs !== undefined && elsewhere('settings.' + parameter.needs));
  };
  const absent = new Map<string, string>();
  const prompts = all.filter(prompt => !elsewhere(prompt.key)).map(prompt => {
    const without = prompt.choices && prompt.key.startsWith('settings.') ? absentChoices(template, prompt.key.slice(9), there) : undefined;
    const stays = prompt.choices?.filter(choice => !without?.has(choice));
    if (!without?.size || !stays?.length) return prompt;
    absent.set(prompt.key, [...new Map([...without.values()].map(each => [each.title, each.title + ' is not on this computer (' + each.from + ')'])).values()].join(', '));
    return { ...prompt, choices: stays, ...(prompt.labels && { labels: prompt.labels.filter((_, at) => stays.includes(prompt.choices![at]!)) }) };
  });
  return { prompts, left: all.filter(prompt => elsewhere(prompt.key)), absent };
}

export async function interview(doc: Document, authored: TemplateDeclaration, starter: boolean, args: Pick<InstallArgs, 'answers' | 'keepAnswers' | 'only'>,
  options: Pick<InstallOptions, 'ui'> & { connect?: (route: AgentRoute, binding: string) => Promise<void> }, retained: string[], folder: string | undefined, installed: Installed = {
    stands: standsAt, setting: (at, setting) => deployedSetting(field(at, 'paths.root') as string, setting), taken: nameTaken }): Promise<Document> {
  const answers = answersFile(args.answers), result = structuredClone(doc);
  const { ui } = options;
  const ask = args.answers === null && !args.keepAnswers ? ui.interview : undefined;
  const template = await askKind(doc, result, authored, answers, args.only ? undefined : ask, ui, starter, setting => installed.setting(doc, setting), installed.stands);
  const settingFor = (prompt: InstallPrompt) => prompt.key.startsWith('settings.') ? template.parameters?.[prompt.key.slice(9)] : undefined;
  const { prompts, left, absent } = interviewPrompts(promptsFor(doc, template).filter(prompt => prompt.key !== 'settings.' + authored.variants?.setting), template);
  for (const prompt of ask ? left.filter(each => isBox(each, template)) : []) ui.note(briefly(prompt.label) + ': this does not run on this computer, so it is not among the questions.');
  // A template of quick answers asks a new agent's person only what has no good answer yet.
  const quick = ask !== undefined && starter && template.install?.quick === true;
  const on = new Map<string, boolean>();
  const askList = async (list: readonly InstallPrompt[]) => { for (const [box, ticked] of await askBoxes(ask!, list, template, each => boxNow(each, doc, template, starter))) on.set(box, ticked); };
  // Every tool in categories, where the template has them so: one question, whose answer is what is on and which single tools are off.
  const offKey = prompts.find(prompt => isToolsOff(prompt, template))?.key, categories = template.install?.tools;
  let singles: string | undefined, toolsAsked = false;
  const askTools = async () => {
    toolsAsked = true;
    const before = offKey === undefined ? undefined : field(doc, offKey), off = toolNames(typeof before === 'string' ? before : undefined);
    const menu = toolMenu(prompts, template, each => on.has(each.key) ? on.get(each.key) ? 'on' : 'off' : boxNow(each, doc, template, starter), off, undefined, each => remembered.includes(each));
    await ask!.tools('What may the agent use?', menu);
    for (const [box, ticked] of menu.boxes()) on.set(box, ticked);
    singles = toolList([...menu.off(), ...offElsewhere(menu, template, off)]);
  };
  // What belongs to the memory is asked with it, before the model, and a kind of memory that lacks it has no such questions. An agent
  // that is there has it among the categories.
  const remembered = categories && !starter ? [] : prompts.filter(prompt => isBox(prompt, template) && menuOf(prompt) === 'memory');
  if (ask && !quick && !args.only && remembered.length) await askList(remembered);
  if (modelBindings(template)) {
    const previous = field(doc, 'agent.model');
    const was = field(doc, 'agent.binding');
    const asked = ask && !args.only && !Object.hasOwn(answers, 'agent.model')
      ? await askModel(template, ui, typeof previous === 'string' ? previous : undefined, typeof was === 'string' ? was : undefined, !isNpmHost(template.pins.host) && typeof field(doc, 'paths.root') === 'string' && installed.stands(doc)) : undefined;
    const model = asked?.model ?? answers['agent.model'];
    if (model !== undefined) {
      if (typeof model !== 'string') throw new KitchenError('E_DECL', 'invalid install answer for agent.model');
      if (previous !== model) delete (result.agent as Document | undefined)?.binding;
      setField(result, 'agent.model', model);
      if (asked?.binding) setField(result, 'agent.binding', asked.binding);
      // Its way to the model is opened before anything else is asked.
      const table = modelBindings(template)!, id = asked?.binding ?? Object.keys(table)[0]!;
      if (asked) await options.connect?.(table[id]!, id);
    }
    if (Object.hasOwn(answers, 'agent.binding')) {
      const id = answers['agent.binding'];
      if (typeof id !== 'string') throw new KitchenError('E_DECL', 'invalid install answer for agent.binding');
      setField(result, 'agent.binding', id);
    }
    delete answers['agent.model'];
    delete answers['agent.binding'];
  }
  // Limit mapped choices to values this model can actually represent.
  const selectedModel = field(result, 'agent.model') ?? template.agent.model;
  const routes = Object.entries(modelBindings(template) ?? {}).filter(([id, route]) =>
    typeof selectedModel === 'string' && (!field(result, 'agent.binding') || field(result, 'agent.binding') === id) &&
    route.models.some(m => m.endsWith('*') ? selectedModel.startsWith(m.slice(0, -1)) : m === selectedModel));
  for (const [i, prompt] of prompts.entries()) {
    if (!prompt.choices || !prompt.key.startsWith('settings.')) continue;
    const source = 'parameters.' + prompt.key.slice(9);
    const tables = routes.flatMap(([,r]) => (r.bindings ?? []).filter(b => b.value === source && b.map).map(b => b.map!));
    const offered = (c: string) => tables.every(t => Object.hasOwn(t,c));
    if (tables.length) prompts[i] = { ...prompt, choices: prompt.choices.filter(offered), ...(prompt.labels && { labels: prompt.labels.filter((_, at) => offered(prompt.choices![at]!)) }) };
  }
  if (!modelBindings(template) && Object.hasOwn(answers, 'agent.auth') && answers['agent.auth'] === 'api-key') {
    setField(result, 'agent.auth', 'api-key');
    delete (result.agent as Document).binding;
    delete answers['agent.auth'];
  }
  if (Object.keys(answers).some(key => !prompts.some(prompt => prompt.key === key)))
    throw new KitchenError('E_DECL', '--answers contains an undeclared prompt key');
  if (!ask) {
    // Without an answers file, a resumed interview need not reopen the
    // terminal just to reconfirm valid answers already in an edited instance.
    const reuse = (ui.inputUnavailable || args.keepAnswers) && args.answers === null && !starter;
    const missing = prompts.filter(p => p.required &&
      !accepts(p, reuse ? field(doc, p.key) : answers[p.key], template)).map(p => p.key);
    if (missing.length) {
      if (ui.inputUnavailable && args.answers === null) throw terminalInputUnavailable('--answers');
      throw requiredAnswers(missing);
    }
  }
  const explicit = new Set<string>();
  // Asked together: what it may use on two lists of boxes, its tools and its connectors (what its memory keeps was asked with the memory), and the settings that have a good answer already as one question.
  // A number with bounds is worth a thought of its own.
  const parameter = settingFor;
  const boxes = prompts.filter(prompt => isBox(prompt, template));
  const deployed = installed.stands(doc);
  const usual = (prompt: InstallPrompt) => offeredFor(prompt, doc, result, template, starter, deployed);
  const settings = prompts.filter(prompt => /^(?:settings|git)\./u.test(prompt.key) && !boxes.includes(prompt) && !isToolsOff(prompt, template) &&
    parameter(prompt)?.kind !== 'title' && prompt.validation?.min === undefined && !prompt.alone && parameter(prompt)?.needs === undefined && accepts(prompt, usual(prompt), template));
  let keep: boolean | undefined;
  // The agent is called what the person types (`title`, where the template has such a setting); the name of its folder
  // and service is made from that, and an agent that has one already keeps it.
  let titled: string | undefined;
  const title = ask && prompts.find(prompt => parameter(prompt)?.kind === 'title');
  const called = async (prompt: InstallPrompt, fallback: string | undefined): Promise<string> => {
    if (prompt === title) return await askAnswer(ask!, { ...prompt, required: true }, template, ui, fallback) as string;
    if (prompt.help) ui.note(prompt.help);
    for (;;) {
      const text = (await ask!.text(prompt.label, fallback))?.trim();
      if (text && text.length <= 64) return text;
      ui.note(whyNot(prompt, text, template));
    }
  };
  // The second agent of an account needs a name to tell it by.
  const first = !nameTaken(typeof doc.home === 'string' ? doc.home : '', technicalName(title && usual(title) || ''), folder);
  if (quick && first && title && accepts(title, usual(title), template)) setField(result, title.key, titled = usual(title)!);
  // With `only`, all that hangs on no box stays, and so does what is asked about a box that was on before.
  const wasOn = (key: string) => !starter && (boxNow(boxes.find(each => each.key === key)!, doc, template, false) ?? 'off') !== 'off';
  const stays = (prompt: InstallPrompt): boolean => {
    if (args.only === undefined || isToolsOff(prompt, template)) return false;
    if (boxes.includes(prompt)) return false;
    const needed = 'settings.' + parameter(prompt)?.needs;
    return parameter(prompt)?.needs === undefined || !boxes.some(each => each.key === needed) || wasOn(needed);
  };
  const interviewer = ask;
  // A name in agent.yaml that turns nothing off, mistyped or of a tool that is gone, is not taken for one that does.
  const listed = offKey === undefined ? undefined : field(doc, offKey);
  for (const name of toolNames(typeof listed === 'string' ? listed : undefined)) {
    const fault = name === '' ? undefined : toolFault(name, template);
    if (fault !== undefined) ui.note('In ' + offKey + ': ' + fault + (fault.endsWith('.') ? '' : '.') + ' It turns nothing off.');
  }
  for (const each of prompts) {
    const ask = stays(each) ? undefined : interviewer;
    const prompt = boundedFor(each, result, template);
    if (!ask && interviewer && (field(doc, each.key) === undefined ? !prompt.required : accepts(prompt, field(doc, each.key), template))) continue;
    const key = prompt.key, had = field(doc, key), current = ask ? fitted(each, prompt, had, template) : had;
    if (typeof current === 'string' && current !== had) setField(doc, key, current);
    const accepted = accepts(prompt, current, template) ? current : undefined;
    // On resume a blank optional answer must not replace a hand-set value
    // with the author's default merely because it violates the prompt.
    const keepOnSkip = !starter && !prompt.required && current !== undefined && accepted === undefined;
    const fallback = keepOnSkip ? undefined : usual(prompt);
    let value: string | undefined;
    if (Object.hasOwn(answers, key)) {
      const answer = answers[key];
      if (!accepts(prompt, answer, template)) throw new KitchenError('E_DECL', 'invalid install answer for ' + key);
      const fault = isToolsOff(prompt, template) ? toolFault(answer, template) : undefined;
      if (fault !== undefined) throw new KitchenError('E_DECL', key + ': ' + fault);
      value = answer;
    } else if (ask && key === 'name') {
      if (!starter && accepted !== undefined && title) value = accepted;
      else {
        if (title && titled === undefined) setField(result, title.key, titled = await called(title, usual(title)));
        const words = titled ?? await called(prompt, fallback);
        const plain = technicalName(words), home = typeof doc.home === 'string' ? doc.home : '';
        value = !title && accepts(prompt, words, template) ? words : freeName(plain, name => installed.taken(home, name, folder));
        if (value !== words && !(quick && value === plain)) ui.note((value === plain ? '' : '"' + plain + '" is in use on this account already. ') + 'Its folder and service are called ' + value + '.');
      }
    } else if (ask && !quick && isToolsOff(prompt, template) && categories) {
      if (!toolsAsked) await askTools();
      value = singles;
    } else if (ask && prompt === title) {
      value = titled ??= await called(prompt, fallback);
    } else if (quick && accepts(prompt, usual(prompt), template)) {
      value = usual(prompt);
    } else if (ask && boxes.includes(prompt)) {
      // An agent without an answer has what the template gives it then, which need not be what a new one is offered: only what
      // the person ticks is turned on for it, also where it is stopped or its installation was cut off.
      if (categories ? !toolsAsked : !on.has(key)) await (categories ? askTools() : askList(boxes.filter(each => menuOf(each) === menuOf(prompt))));
      if (!on.get(key)) value = 'off';
      else if (parameter(prompt)!.kind === 'toggle') value = 'on';
      else if (args.only && accepted !== undefined && accepted !== 'off') value = accepted;
      else value = await askAnswer(ask, { ...prompt, required: true }, template, ui, fallback === 'off' ? undefined : fallback, true);
    } else if (ask && parameter(prompt)?.needs !== undefined && !on.get('settings.' + parameter(prompt)!.needs)) {
      // What it is about is off.
      value = accepted ?? parameter(prompt)!.default;
    } else if (ask && absent.has(key) && prompt.choices!.length === 1) {
      value = prompt.choices![0]!;
      ui.note(absent.get(key) + ', so this is: ' + (prompt.labels?.[0] ?? value) + '. Once it is, connectome configure has the other answers.');
    } else if (ask && settings.length > 1 && settings.includes(prompt)) {
      if (keep === undefined) {
        ui.note('Good to start with, and you can change it later:');
        for (const each of settings) ui.note('  ' + each.label + ': ' + usual(each));
        keep = await ask.confirm('Keep these settings?', true);
      }
      value = keep ? usual(prompt) : await askAnswer(ask, prompt, template, ui, fallback);
    } else if (ask) {
      const limit = limitWords(prompt, result, template);
      value = await askAnswer(ask, prompt, template, ui, fallback, false, keepOnSkip ? (limit ? limit + ' ' : '') + 'It has ' + String(current) + ' now, and Enter alone keeps that.' : limit);
    }
    // Nobody saw the boxes, so none of them is ticked for a new agent: what it does without an answer is what the template says.
    else value = boxes.includes(prompt) && !keepOnSkip ? boxUnasked(prompt, doc, template) : fallback;
    if (value !== undefined) {
      setField(result, key, value);
      // Pressing Return on a derived path keeps it derived if home/name changes.
      if (Object.hasOwn(answers, key) || value !== had || (starter && prompt.default !== undefined)) explicit.add(key);
    } else if (keepOnSkip) {
      explicit.add(key); // Do not re-derive this path after a home/name change.
      retained.push(key);
      ui.note(prompt.label + ': ' + String(current) + ' stays, though the installer would not take it as an answer.');
    } else if (current !== undefined) {
      // Do not carry a value that failed current prompt validation when an
      // optional prompt is skipped. Existing mandatory fields still go through
      // the full declaration validator below.
      if (key.includes('.')) {
        const [group, item] = key.split('.');
        const mapping = result[group!] as Document;
        delete mapping[item!];
        if (Object.keys(mapping).length === 0) delete result[group!];
      } else delete result[key];
    }
  }
  if (quick) {
    const has = (on: boolean) => boxes.filter(box => ((field(result, box.key) ?? 'off') !== 'off') === on).map(box => boxName(box, template)).join(', ');
    if (has(true)) ui.note('It starts with: ' + has(true) + '.');
    if (has(false)) ui.note('You can turn on later: ' + has(false) + '.');
    ui.note('To change any of this: connectome configure.');
  }
  const ref = validateTemplateReference(doc.extends);
  if (typeof doc.home === 'string' && typeof doc.name === 'string' && typeof result.home === 'string' && typeof result.name === 'string') {
    // A path that still is where the starter put it follows the name and the home; with --dir the folder is given.
    const at = (home: string, name: string) => [starterInstance(ref, template.state, name, '', home, folder), scatteredStarter(ref, name, '', home)];
    const before = at(doc.home, doc.name), after = at(result.home, result.name);
    for (const key of ['paths.base', 'paths.unit_dir', 'paths.secrets_file', 'paths.data_dir', 'paths.state', 'inputs.dir']) {
      const value = field(doc, key), layout = before.findIndex(each => field(each, key) === value);
      if (!explicit.has(key) && value !== undefined && layout >= 0) setField(result, key, field(after[layout]!, key) as string);
    }
    const placed = field(doc, 'paths.resources');
    if (placed !== undefined && JSON.stringify(placed) === JSON.stringify(field(before[0]!, 'paths.resources')))
      (result.paths as Document)['resources'] = field(after[0]!, 'paths.resources')!;
  }
  const base = field(result, 'paths.base');
  if (typeof base === 'string' && typeof result.name === 'string') setField(result, 'paths.root', base + '/' + result.name);
  for (const prompt of prompts) {
    const val = field(result, prompt.key);
    if (!retained.includes(prompt.key) && (prompt.required || val !== undefined) && !accepts(prompt, val, template))
      throw new KitchenError('E_DECL', 'invalid install answer for ' + prompt.key);
  }
  return result;
}

/**
 * The places in agent.yaml follow the kind of a new agent: none for a state resource that it does not have, and the usual one for one
 * that has none there. A file whose other places are not the usual ones (`starter`) was written by its person, and nothing is added.
 */
export function settlePlaces(doc: Document, authored: TemplateDeclaration, now: TemplateDeclaration, starter: { paths: { state: string; resources?: Record<string, string> } }): void {
  const paths = doc.paths as Document | undefined, places = { ...paths?.['resources'] as Document | undefined };
  if (!paths || !authored.variants) return;
  for (const key of new Set([authored, ...Object.values(authored.variants.of)].flatMap(each => Object.keys(each.state ?? {})))) {
    if (!Object.hasOwn(now.state ?? {}, key)) delete places[key];
    else if (!Object.hasOwn(places, key) && paths['state'] === starter.paths.state && starter.paths.resources?.[key]) places[key] = starter.paths.resources[key];
  }
  if (Object.keys(places).length) paths['resources'] = places; else delete paths['resources'];
}

/** Whether this account keeps anything of an agent called `name`, running or removed; `own` is the folder being set up. */
function nameTaken(home: string, name: string, own: string | undefined): boolean {
  return (agentFolder(home, name) !== own && occupied(agentFolder(home, name))) ||
    ['.local/share/connectome/', '.local/share/connectome-state/', '.local/state/connectome/'].some(dir => occupied(path.join(home, dir + name))) ||
    occupied(path.join(home, '.config/connectome-secrets', name + '.json')) || occupied(path.join(home, '.config/systemd/user', unitName({ name })));
}

export function safeDirectory(directory: string, uid: number, privateMode: boolean): void {
  requireAncestors(path.join(directory, '.install-check'), uid, realHost);
  fs.mkdirSync(directory, { mode: 0o700, recursive: true });
  const info = fs.lstatSync(directory);
  if (!info.isDirectory() || info.uid !== uid || fs.realpathSync(directory) !== directory ||
      (privateMode && (info.mode & 0o7777) !== 0o700))
    throw new KitchenError(privateMode ? 'E_SECRETS' : 'E_DECL', privateMode ? 'mode' : 'the install directory must belong to this account');
}

type SecretPublication = { content: string; replaces?: true } | { existing: true };
export async function collectSecrets(file: string, uid: number, names: readonly string[],
  options: Pick<InstallOptions, 'descriptor' | 'scrubber'> & { ui?: KitchenUI; known?: ReadonlyMap<string, string>; multiline?: readonly string[]; made?: readonly string[]; rules?: ValueRules; running?: () => ReadonlyMap<string, unknown>; former?: () => ReadonlyMap<string, unknown> }, fresh = false): Promise<SecretPublication> {
  // `made`: the passwords that Kitchen makes itself, for which nobody is asked. `former`: what the agent had with its way to the model of before.
  const { ui, descriptor, scrubber, multiline = [], made = [], rules = new Map() } = options;
  const nobodyAsked = names.every(name => made.includes(name));
  const absent = descriptor ? made.filter(name => names.includes(name) && !descriptor.has(name)) : [];
  if (absent.length) throw new KitchenError('E_SECRETS', 'the keys given by --secrets-fd have none for its Web UI. Add a password of yours to them, 8 characters or more: ' + absent.join(', '));
  const questions = ui?.interview, values = new Map<string, string>();
  const fits = (name: string, value: unknown): value is string => {
    try { activationSecrets({ values: 'descriptor_required', map: new Map() }, new Map([[name, value]]), [name], scrubber, multiline, rules); return true; }
    catch (error) { if (error instanceof KitchenError) return false; throw error; }
  };
  // What an agent that keeps its keys elsewhere has already.
  for (const [name, value] of options.known ?? []) if (names.includes(name) && fits(name, value)) values.set(name, value);
  const replaces = !fresh && occupied(file);
  let former: ReadonlyMap<string, unknown> | undefined;
  if (replaces) {
    const existing = readKitchenSecrets(file, uid, names, scrubber, multiline, rules);
    if (!descriptor && existing.values === 'descriptor_required' && ui?.inputUnavailable && !nobodyAsked)
      throw terminalInputUnavailable('--secrets-fd');
    // A connector turned on or off, or another way to the model, changes which keys there are. What is there and still
    // needed stays as it is; what is missing is asked for below; the rest goes. An empty file has only missing ones.
    const changed = !descriptor && (existing.values === 'invalid' ? existing.reason === 'names' : existing.values === 'descriptor_required' && (questions || nobodyAsked));
    if (!changed) {
      activationSecrets(existing, descriptor, names, scrubber, multiline, rules);
      return { existing: true };
    }
    const stored = storedSecrets(file, uid, scrubber), gone = [...stored.keys()].filter(name => !names.includes(name));
    former = stored;
    for (const name of names) { const value = stored.get(name); if (fits(name, value)) values.set(name, value); }
    // A change that was cut off before its build: the build that runs still has what left the file, and takes nothing else.
    const running = names.every(name => values.has(name)) ? new Map<string, unknown>() : options.running?.() ?? new Map<string, unknown>(), back: string[] = [];
    for (const name of names) if (!values.has(name) && fits(name, running.get(name))) back.push(name);
    // An empty file may be of a person who gives the keys by --secrets-fd: none is written down for them unasked.
    if (back.length && (stored.size || await questions?.confirm('Keep in ' + homely(file) + ' what the agent runs with now (' + back.map(secretLabel).join(', ') + ')? Otherwise you are asked for it', true))) {
      for (const name of back) values.set(name, running.get(name) as string);
      if (stored.size) ui?.note('The agent still runs with this one, so it stays: ' + back.map(secretLabel).join(', ') +
        (back.every(name => multiline.includes(name)) ? '. To give it another one, turn that connector off, let the installation finish, and turn it on again.' : ''));
    }
    if (gone.length) ui?.note('No longer needed, so it is deleted: ' + gone.map(secretLabel).join(', '));
  }
  if (descriptor) {
    activationSecrets({ values: names.length ? 'descriptor_required' : 'none', map: new Map() }, descriptor, names, scrubber, multiline, rules);
    return { content: '{}\n' };
  }
  const publication = () => {
    const content = JSON.stringify(Object.fromEntries(names.map(name => [name, values.get(name)]))) + '\n';
    if (Buffer.byteLength(content) > SECRET_LIMIT) throw new KitchenError('E_SECRETS', 'size');
    return { content, ...(replaces && { replaces }) };
  };
  for (const name of made) if (names.includes(name) && !values.has(name)) {
    const running = options.running?.().get(name), value = fits(name, running) ? running : makePassword();
    scrubber.register(value);
    values.set(name, value);
  }
  const missing = names.filter(name => !values.has(name));
  if (!missing.length) return publication();
  if (ui?.inputUnavailable) throw terminalInputUnavailable('--secrets-fd');
  if (!questions) throw new KitchenError('E_SECRETS', 'declared secrets need a TTY or --secrets-fd');
  former ??= options.former?.() ?? new Map();
  for (const [provider, pair] of [['anthropic', CLAUDE_GATE_INPUTS], ['openai-codex', GATE_INPUTS]] as const)
    if (pair.every(name => names.includes(name)) && pair.some(name => missing.includes(name))) await askKeys(ui!, scrubber, { provider, secrets: pair }, pair.filter(name => missing.includes(name)), former, values);
  for (const name of missing) {
    if (values.has(name)) continue;
    for (;;) {
      const value = await questions.password(secretLabel(name));
      if (fits(name, value)) { values.set(name, value); break; }
      ui?.note(whyNotSecret(value) + ' Paste it again.');
    }
  }
  return publication();
}

// The scratch stays in the destination's directory. When this holds secrets,
// that directory has already been checked for exact 0700 ownership/mode.
/** Checks Kitchen's runtime and the system Bun (and the Git form's Node) of a template; returns the Bun to publish files with. */
function systemTools(candidate: Document, template: TemplateDeclaration): string {
  // Kitchen's runtime: Bun, or a Node the template declares (a pinned Node's bytes are checked by verify, as before).
  if (onBun() || !template.pins.node || isSystemEngine(template.pins.node)) {
    const runtime = runtimeCheck(template);
    if (!runtime.ok) throw new KitchenError('E_HOST_PREREQ', runtime.detail);
  }
  // The machine's Python for the shared venvs (pins.python): found on PATH like Bun, checked before anything is
  // written, and recorded as tools.python (an existing tools.python is the user's override).
  if (template.pins.python) {
    const tools = (candidate.tools ?? {}) as Document;
    const declared = typeof tools.python === 'string' ? tools.python : undefined;
    const python = requireSystemPython({ pins: template.pins, tools: declared === undefined ? {} : { python: declared } });
    if (declared === undefined) candidate.tools = { ...tools, python: python.path };
  }
  if (!isSystemEngine(template.pins.bun)) return TOOL_DEFAULTS.bun;
  const tools = (candidate.tools ?? {}) as Document;
  const declared = typeof tools.bun === 'string' ? tools.bun : undefined;
  const bun = requireSystemBun({ pins: template.pins, tools: { ...TOOL_DEFAULTS, bun: declared ?? defaultBun() } });
  if (declared === undefined) candidate.tools = { ...tools, bun: bun.path };
  return declared ?? bun.path;
}

export function publishNewFile(file: string, content: string, prefix: string, bun = TOOL_DEFAULTS.bun): boolean {
  const scratch = fs.mkdtempSync(path.join(path.dirname(file), prefix));
  const staged = path.join(scratch, 'value');
  try {
    const fd = fs.openSync(staged, 'wx', 0o600);
    try { fs.writeFileSync(fd, content); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    return renameNoReplace(bun, staged, file) === 'renamed';
  } finally {
    try { fs.unlinkSync(staged); } catch { /* absent or private */ }
    try { fs.rmdirSync(scratch); } catch { /* keep any other entry */ }
  }
}

/** A new install never takes over a deployed agent (docs/kitchen-cli.md, "Install and update a friend's template"). */
function deployedRootRefusal(root: string): KitchenError {
  return new KitchenError('E_STATE_EXISTS', 'an agent is already deployed at ' + root + ' (its current release is present). ' +
    'A new install does not take over or start an existing agent, and wrote nothing. Use the declaration that agent was installed with: ' +
    'connectome update --decl /full/path/to/its/agent.yaml (or start, readback or chat with that --decl). ' +
    'To install a separate agent, answer with another agent name, or another paths.base where the starter prompts for it; the root is derived from them.');
}
const quote = (word: string) => "'" + word.replaceAll("'", "'\\''") + "'";
const encode = (doc: Document) => JSON.stringify(doc, null, 2) + '\n';
function starterName(directory: string | undefined): string {
  try { return validateAgentName(path.basename(directory ?? '')); }
  catch { return 'my-agent'; }
}
/** Whether this file is still the starter that an interrupted install left, of this layout or the earlier one. */
function untouchedStarter({ file, bytes }: DeclarationSnapshot, ref: TemplateReference, state: TemplateDeclaration['state'], user: string, home: string): boolean {
  const directory = path.dirname(file), name = starterName(directory);
  return [starterInstance(ref, state, name, user, home, directory), scatteredStarter(ref, name, user, home)]
    .some(each => bytes.equals(Buffer.from(encode(each))));
}
/** Where the agent lives, when that is one folder: what is what in it, and how to delete the agent. */
function showFolder(ui: KitchenUI, called: string, { paths, pins, inputs: { dir: inputs } }: Context['decl'], file: string): void {
  const folder = path.dirname(file), memory = Object.values(paths.resources ?? {});
  const parts: [string, string][] = isNpmHost(pins.host) ? [[file, 'its settings'], ...memory.map((at): [string, string] => [at, 'what it remembers: notes with a Git history, for you to read too']),
    [paths.data_dir, memory.length ? 'what you and it have said, and its files' : 'what you and it have said, what it remembers, and its files'],
    [path.join(folder, '.env'), 'the keys for its model and connectors'], [path.join(folder, 'connectome-host'), 'Connectome itself'], [path.dirname(paths.base), 'what it was installed from']]
    : [...memory.map((at): [string, string] => [at, 'what it remembers: notes with a Git history, for you to read too']),
    [file, 'its settings'], [paths.data_dir, 'what you and it have said'], [path.dirname(path.dirname(paths.secrets_file)), 'the keys and sign-ins for its model'],
    [path.dirname(paths.base), 'its own copy of its program']];
  if (inputs !== path.join(folder, 'system/downloads') || parts.some(([at]) => path.dirname(at) !== folder)) return;
  ui.plain('');
  ui.plain(called + ' lives in one folder, ' + homely(folder) + ':');
  for (const [at, what] of parts) ui.plain('  ' + path.basename(at).padEnd(17) + what);
  ui.plain('To delete ' + called + ' for good:');
  ui.plain('  ' + typed(agentCommand('delete', file)));
  ui.plain('');
}
function resumeCommand(file: string, args: InstallArgs): string {
  if (args.configure) return agentCommand('configure', file);
  if (args.to !== undefined) return agentCommand('update', file);
  return 'connectome install --decl ' + quote(file) + (args.bundle ? ' --bundle ' + quote(args.bundle) : '') + (args.answers === null ? '' : ' --answers ' + quote(path.resolve(args.answers))) +
    (args.secretsFd === null ? '' : ' --secrets-fd ' + args.secretsFd) + (args.yes ? ' --yes' : args.acceptPin ? ' --accept-pin' : '') + (args.tui ? ' --tui' : '');
}

const USES = 'What it may use: its tools, connectors and every single tool', WHOLE = 'All its settings, one question after another', KEEP = 'Nothing: its settings stay as they are';
/** What of an agent that is there is to be changed, where its template has all that it may use in categories; `kept`: nothing is an answer too. */
export async function whatToChange(ask: NonNullable<KitchenUI['interview']>, template: TemplateDeclaration, kept: boolean): Promise<Pick<InstallArgs, 'only' | 'keepAnswers'>> {
  if (!template.install?.tools) return kept && !await ask.confirm('Go through its settings too?', false) ? { keepAnswers: true } : {};
  const answer = await ask.select(kept ? 'Do you want to change its settings too?' : 'What do you want to change?', kept ? [KEEP, USES, WHOLE] : [USES, WHOLE], kept ? KEEP : USES);
  if (answer === WHOLE) return {};
  if (answer === USES) return { only: 'tools' };
  if (kept) return { keepAnswers: true };
  throw new KitchenError('E_ABORTED', 'nothing was chosen');
}

/** What `connectome configure` asks of the installer: this agent, with the release that it has. */
export function configureArgs(file: string, options: CallerOptions): InstallArgs {
  const { layer } = loadCaller(file, options, true), pin = 'extends' in layer ? layer.extends : undefined;
  if (!pin) throw new KitchenError('E_CONTRACT', 'this agent was made without a template, so its settings are in ' + homely(file));
  const at = [path.join(accountInfo().homedir, OWN_RELEASES), SHARED_RELEASES].flatMap(dir => { const has = installedIn(dir, pin.commit); return has ? [path.join(dir, has.tag, 'connectome-agent/agent.bundle')] : []; }).find(occupied);
  if (pin.source.startsWith('bundle:') && !at) throw new KitchenError('E_CONTRACT', 'the release that this agent has is not on this computer any more. Run the install command: it also goes through its settings');
  return { source: null, commit: null, dir: null, decl: file, answers: null, secretsFd: null, yes: false, acceptPin: true, named: true, configure: true, to: pin.commit, ...(at && { bundle: at }) };
}

/** A setting of the release that runs at `root`. */
function deployedSetting(root: string, setting: string): string | undefined {
  const ofHost = applied(path.join(root, 'kitchen'));
  if (ofHost) return ofHost.settings?.[setting];
  try { return readCurrentRelease(locatorPath(path.join(root, 'kitchen')), accountInfo().uid, realHost).decl.settings?.[setting]; }
  catch { throw new KitchenError('E_NOT_PREPARED', 'install cannot confirm the existing release; use update'); }
}

function assertBindingForInstall(root: string, ref: TemplateReference, agent: Pick<Context['decl']['agent'], 'binding' | 'legacy_storage'>, uid: number): void {
  let deployed;
  try { deployed = readCurrentRelease(locatorPath(path.join(root, 'kitchen')), uid, realHost); }
  catch { throw new KitchenError('E_NOT_PREPARED', 'install cannot confirm the existing release; use update'); }
  const current = deployed.policy.template;
  if ((ref.source.startsWith('bundle:') || current?.source.startsWith('bundle:')) &&
      (current?.source !== ref.source || current.commit !== ref.commit || current.sha256 !== ref.sha256))
    throw new KitchenError('E_DECL', 'install cannot replace the deployed template with another bundle or source; update requires the same source');
  if (chosenBinding(deployed.decl.agent) !== chosenBinding(agent) || deployed.decl.agent.legacy_storage !== agent.legacy_storage)
    throw new KitchenError('E_DECL', 'install cannot change the deployed route; ' +
      (deployed.decl.agent.legacy_storage && implicitBinding(chosenBinding(agent)) ? REVERSE_ADOPTION_HINT
        : 'use update to adopt an equal legacy binding or stopped update --model to switch'));
}

/** The template that the agent has now, from Kitchen's store; undefined where it is not there. */
function storedTemplate(file: string, options: CallerOptions): TemplateDeclaration | undefined {
  try { const { layer, uid } = loadCaller(file, options, true); return 'extends' in layer ? readTemplateDeclaration(readTemplateObject(layer, layer.extends, uid).bytes.toString()) : undefined; }
  catch { return undefined; }
}
/**
 * The install command of a template whose agents' Hosts look after themselves, run again: for the agent in `--dir`, or for one of
 * those that the person chooses, it updates that agent or goes through its settings. Undefined: a new agent.
 */
async function existingAgent(args: InstallArgs, ui: KitchenUI, options: CallerOptions): Promise<InstallArgs | undefined> {
  // One that was cut off before its template was in its store is known by its settings, which are all that it has.
  const bare = ({ layer }: Caller, file: string) => layer.launch === undefined && !occupied(path.join(layer.paths.root, 'current')) && storedTemplate(file, options) === undefined;
  const of = (file: string) => { try { const caller = loadCaller(file, options, true), { layer } = caller; return 'extends' in layer && layer.extends.source === args.source && (isHostAgent(caller) || bare(caller, file)) ? file : undefined; } catch { return undefined; } };
  const over = (file: string): InstallArgs => {
    // The installer of an older release, as from an npm package of before: the agent keeps the template that it has.
    const { layer } = loadCaller(file, options, true), has = 'extends' in layer ? layer.extends.commit : null, own = [path.join(accountInfo().homedir, OWN_RELEASES), SHARED_RELEASES].find(dir => installedIn(dir, args.commit!)) ?? '';
    const now = has ? installedIn(own, has) : null, this_ = installedIn(own, args.commit!), kept = now && this_ && newer(now.tag, this_.tag) ? path.join(own, now.tag, 'connectome-agent/agent.bundle') : null;
    if (kept && occupied(kept)) { ui.note('This installer is of ' + this_!.tag + ', and the agent has the newer ' + now!.tag + ', which it keeps.'); return { ...args, source: null, commit: null, dir: null, decl: file, bundle: kept, to: has! }; }
    return { ...args, source: null, commit: null, dir: null, decl: file, to: args.commit! };
  };
  if (args.commit === null || !args.acceptPin) return undefined;
  if (args.dir !== null) { const file = path.join(path.resolve(args.dir), 'agent.yaml'); return occupied(file) && of(file) ? { ...over(fs.realpathSync(file)), named: true } : undefined; }
  const found = [...agents()].flatMap(([name, file]) => of(file) ? [[name, file] as const] : []);
  if (!found.length || !ui.interview || args.yes || args.answers !== null) return undefined;
  const another = 'Set up another agent', labels = found.map(([name, file]) => occupied(path.join(loadCaller(file, options, true).keep, 'host-agent.json')) ? 'Update ' + name + ', or change its settings' : 'Finish setting up ' + name);
  const answer = await ui.interview.select('You have ' + (found.length === 1 ? 'an agent' : 'agents') + ' already. What do you want to do?', [...labels, another], labels[0]);
  const chosen = found[labels.indexOf(answer ?? '')];
  if (!chosen && answer !== another) throw new KitchenError('E_ABORTED', 'nothing was chosen');
  return chosen && over(chosen[1]);
}

export async function install(args: InstallArgs, options: InstallOptions): Promise<Outcome> {
  const { uid, username, homedir } = accountInfo();
  const { scrubber, descriptor } = options;
  const way = new WayBack(options.ui), { ui } = way, questions = ui.interview;
  options = { ...options, ui };
  let step: Step = 'template', snapshot: DeclarationSnapshot | undefined;
  let template: ReturnType<typeof templateView> | undefined;
  let warning: string | undefined, resumable = true;
  let cliPins: CliPins | undefined, bindingId: string | undefined;
  let stopSpinner: ((ok: boolean) => void) | undefined;
  const changes: string[] = [], retained: string[] = [], steps: Partial<Record<Step, Outcome>> = {};
  const report = (failure?: Outcome): Outcome => {
    const resume = failure && snapshot && resumable ? resumeCommand(snapshot.file, args) : undefined;
    if (failure) {
      stopSpinner?.(false);
      ui.failure(failure.core['error_code'] === 'E_ABORTED' ? 'Stopped, as you asked.' : args.configure && !changes.length ? 'Nothing was changed.' : args.to !== undefined && step === 'start' ? 'The change stopped.' : 'The installation stopped: ' + STEP_WORDS[step] + '.');
      if (typeof failure.core['msg'] === 'string' && failure.core['error_code'] !== 'E_ABORTED') ui.note('Why: ' + failure.core['msg'] + ' (' + String(failure.core['error_code']) + ')');
      if (typeof failure.core['admin_command'] === 'string') ui.plain(failure.core['admin_command']);
      showInstallCommands(ui, failure.core['install_commands']);
    }
    if (resume) {
      ui.note(args.configure && !changes.length ? 'To begin again:' : 'What is done so far is kept. To go on from here' + (descriptor ? ' (supply the secrets descriptor again)' : '') + ':');
      ui.plain('  ' + typed(resume));
    } else if (failure && !args.configure) ui.note(changes.length ? 'Nothing was started.' : 'Nothing was set up yet. Start again whenever you like.');
    return { status: failure?.status ?? 0, core: { ...failure?.core, template, steps,
      ...(warning && { warning }), ...(bindingId && { binding: bindingId }), ...(cliPins && { cli_pins: cliPins }), ...(retained.length && { retained_invalid_optional_prompts: retained }),
      failed_step: failure ? step : null, changed: changes.length > 0, changes, resume },
      ...(snapshot && { meta: { decl_sha256: sha256(snapshot.bytes) } }) };
  };
  const wayIn = new WayIn(ui, () => way.live(), scrubber);
  const askSecrets = async (decl: ReturnType<typeof resolveDeclarations>) => {
    const known = isNpmHost(decl.pins.host) ? keptSecrets(decl) : undefined;
    return { known, secrets: await collectSecrets(decl.paths.secrets_file, uid, secretNames(decl), { ...options, ...(known && { known: new Map([...known, ...wayIn.keys]), former: () => keptLines(decl) }), multiline: fileSecretNames(decl), made: madeSecretNames(decl), rules: secretValueRules(decl),
      running: () => deployedSecrets(decl.paths.root, uid, directSecretNames(decl), secretFiles(decl)) }) };
  };
  try {
    if (uid === 0) throw new KitchenError('E_HOST_PREREQ', "kitchen never runs as root: run it as the agent's own account");
    const given = args;
    // Until everything is answered nothing of an agent is made or changed, so a person can go back to any of the questions (way-back.ts):
    // each of the two parts is then gone through again.
    const answered = await way.through(async () => {
      args = given; snapshot = undefined; warning = undefined;
      args = await existingAgent(args, ui, options.callerOptions) ?? args;
      let doc: Document, folder: string | undefined, resolved: Awaited<ReturnType<typeof resolveTemplate>>;
      // The --from form publishes its starter only once the answers name a folder it may install into (see below).
      if (args.decl !== null) {
        snapshot = snapshotDeclaration(args.decl);
        folder = path.dirname(snapshot.file);
        doc = readDocument(snapshot.bytes);
        let pin;
        try { pin = validateInstanceDeclaration(doc).extends; }
        catch (error) { declarationFailure(error, 'invalid instance declaration'); }
        const former = args.to === undefined ? undefined : storedTemplate(args.decl, options.callerOptions);
        resolved = await resolveTemplate(pin.source, args.to === 'newest' ? null : args.to ?? pin.commit, uid, options.fetchSeams, args.bundle);
        if (args.to !== undefined) {
          if (!isNpmHost(resolved.template.pins.host) || (former && !isNpmHost(former.pins.host))) throw new KitchenError('E_CONTRACT', 'this agent goes over to another template with connectome update');
          doc.extends = { ...resolved.ref } as Document;
          // A setting that the template no longer has goes with it.
          const layer = doc.settings as Document | undefined;
          for (const key of Object.keys(layer ?? {})) if (former?.parameters?.[key] && !resolved.template.parameters?.[key]) delete layer![key];
          const now = loadCaller(args.decl, options.callerOptions, true), back = wentBackTo(now, folder);
          resumable = !args.configure || back === undefined;
          if (!resumable) throw new KitchenError('E_CONTRACT', path.basename(folder) + ' went back to Connectome ' + back + ', and its settings belong to the version that it went back from. ' +
            agentCommand('update', args.decl) + ' brings it to that one again, and offers its settings with it');
          if (former && (resolved.ref.commit !== pin.commit || back !== undefined)) {
            const news = whatIsNew(former, resolved.template, back);
            ui.section('Update ' + path.basename(folder));
            for (const line of news.length ? news : ['only the texts of its template']) ui.note(line);
            ui.note('Its settings, memory and conversation stay. It stops for a moment, and if the new one does not come up, it goes back by itself.');
            if (questions && !args.yes && !await questions.confirm('Update it now?', true)) throw new KitchenError('E_ABORTED', 'the update was not wanted');
            if (questions && !args.yes) args = { ...args, ...await whatToChange(questions, resolved.template, true) };
          } else if (args.named && !args.configure && unfinished(now)) { ui.note('The last change of this agent was cut off, so it is brought in order.'); args = { ...args, keepAnswers: true }; }
          else if (questions && !args.yes && args.answers === null && resolved.template.install?.tools && (args.configure || occupied(path.join(now.keep, 'host-agent.json')))) args = { ...args, ...await whatToChange(questions, resolved.template, false) };
        } else if (resolved.ref.sha256 !== pin.sha256 || resolved.ref.commit !== pin.commit)
          throw new KitchenError('E_INPUT_DIGEST', 'the pinned template no longer matches the declaration');
        // An agent that was never started, set up with an earlier release: install.sh puts this release's template under its answers.
        const layer = { ...doc.settings as Record<string, string> | undefined }, carried = carriedSettings({ layer }, resolved.template.parameters);
        if (carried.size) {
          for (const [key, value] of carried) if (resolved.template.parameters![key]!.from!.percent) layer[key] = value;
          for (const key of droppedSettings({ layer }, resolved.template.parameters)) delete layer[key];
          doc.settings = layer;
        }
        // What was made with the earlier release stays as it is, and so does its digest. An agent that has nothing yet gets what this release makes.
        const digests = former && Object.keys(seeded(doc)).length ? keptDigests(layer, former.parameters, resolved.template.parameters) : [];
        if (digests.length) doc.settings = { ...doc.settings as Record<string, string> | undefined, ...Object.fromEntries(digests) };
      } else {
        // The agent's folder: --dir, or ~/connectome/<name> once the name is known.
        if (args.dir !== null) {
          folder = path.resolve(args.dir);
          const file = path.join(folder, 'agent.yaml');
          requireAncestors(file, uid, realHost);
          if (occupied(file)) throw new KitchenError('E_DECL_EXISTS', 'agent.yaml already exists; resume with --decl instead');
          // An existing directory must already be usable; a missing one is created only at publication.
          if (occupied(folder)) safeDirectory(folder, uid, false);
        }
        resolved = await resolveTemplate(args.source!, args.commit, uid, options.fetchSeams, args.bundle);
        doc = starterInstance(resolved.ref, resolved.template.state, starterName(folder), username, homedir, folder);
        try { validateInstanceDeclaration(doc); }
        catch (error) { declarationFailure(error, 'cannot create a starter instance'); }
      }
      template = templateView(resolved.ref);
      if (isNpmHost(resolved.template.pins.host)) {
        // Before any question: where an administrator has to allow something first, nobody answers them twice.
        step = 'prerequisites';
        keepAfterLogout(changes);
        // Going on with an installation that stopped: what was answered stays.
        if (args.decl !== null && !occupied(path.join(String(field(doc, 'paths.root')), 'current')) && snapshot && !untouchedStarter(snapshot, resolved.ref, resolved.template.state, username, homedir) && !args.configure) args = { ...args, keepAnswers: true };
      }
      step = 'confirm';
      const reference = 'Template commit: ' + resolved.ref.commit + '\ntemplate.yaml SHA-256: ' + resolved.ref.sha256;
      if (args.decl === null && args.commit === null) warning = TOFU;
      if (!args.acceptPin) {
        ui.section('Trust the template');
        for (const line of reference.split('\n')) ui.note(line);
        if (warning || !args.yes) ui.note(TOFU);
      }
      if (!args.yes && !args.acceptPin) {
        if (ui.inputUnavailable) throw terminalInputUnavailable('--yes after reviewing the pin, with --answers/--secrets-fd as needed');
        if (!questions) throw new KitchenError('E_CONTRACT', 'confirmation needs a TTY or --yes');
        if (scrubber.unsafe(reference)) throw new KitchenError('E_DECL', 'cannot display the template reference safely');
        if (!await questions.confirm('Trust this pinned template and continue?'))
          throw new KitchenError('E_ABORTED', 'template was not accepted');
      }
      if (!args.acceptPin) ui.success(args.yes ? 'Using the pin without confirmation (--yes)' : 'Pinned template accepted');

      // At a terminal, the machine's own Bun, Python (Node for the Git form; the Codex CLI and the connectors' Node are
      // checked once the answers choose them) are checked first, and missing or older ones are offered for installation (src/kitchen/prerequisites.ts). Without a
      // terminal the checks below refuse, naming the commands.
      const need = templateNeed(resolved.template, (doc.tools ?? undefined) as Record<string, unknown> | undefined);
      // A Bun that an installer brought into the home folder needs no administrator's copy beside it; its version is checked below.
      if (ownBun()) delete need.bun;
      if (questions && !ui.inputUnavailable && (need.node || need.bun || need.python || need.codex)) {
        step = 'prerequisites';
        const before = way.asked;
        await ensurePrerequisites(need, ui, options.prerequisiteSeams, args.acceptPin ? { quiet: true } : {});
        if (way.asked > before) way.fix(); // installed by now
      }

      const unanswered = doc, authored = resolved.template;
      return await way.through(async () => {
        const doc = structuredClone(unanswered), asked = way.asked;
        resolved.template = authored; retained.length = 0; resumable = true;
        step = 'answers';
        ui.section(args.only ? 'What ' + path.basename(folder!) + ' may use' : 'Set up your agent');
        // A byte-identical starter left by an interrupted install still needs the
        // author's defaults. An edited declaration offers its accepted values first.
        const starter = !snapshot || untouchedStarter(snapshot, resolved.ref, resolved.template.state, username, homedir);
        const candidate = await interview(doc, resolved.template, starter, args, { ...options, ...(isNpmHost(authored.pins.host) && !descriptor && { connect: async (route: AgentRoute, binding: string) => {
          step = 'secrets';
          const here = { paths: validateInstanceDeclaration(doc).paths };
          await wayIn.ask(route, starter && !folder ? new Map() : keptLines(here), !starter && occupied(authFile({ ...here, agent: { binding } })));
          step = 'answers';
        } }) }, retained, folder);
        const asksAll = way.asked > asked && !(starter && authored.install?.quick);
        resolved.template = templateFor(candidate.settings as Record<string, string> | undefined, authored);
        if (!settled(doc, starter)) settlePlaces(candidate, authored, resolved.template, starterInstance(resolved.ref, authored.state, String(candidate.name), username, homedir, folder ?? agentFolder(String(candidate.home), String(candidate.name))));
        await choosePort(candidate, resolved.template, snapshot?.file);
        if (args.tui && candidate.launch === 'stable') throw new KitchenError('E_DECL', '--tui cannot replace a stable service');
        if ((args.tui || resolved.template.install?.launch === 'tui') && candidate.launch === undefined) candidate.launch = 'tui';
        // A release's stable default (prebuilt Host only; docs/prebuilt-host.md) fills only the starter of a --from install,
        // or its untouched copy: a declaration the operator wrote or edited keeps its own launch (absent: build-bound).
        if (resolved.template.install?.launch === 'stable' && candidate.launch === undefined && starter) candidate.launch = 'stable';
        // A release that ships no Bun (system pins): Kitchen's runtime and the Bun are checked before anything is written,
        // and the Bun found is written into the declaration, so a later PATH change does not move the agent to another Bun.
        let bunTool: string;
        // An agent that goes over to another release runs on the Bun that came with that one.
        const itsBun = field(candidate, 'tools.bun');
        if (args.to !== undefined && ownBun() && typeof itsBun === 'string' && itsBun.startsWith(path.join(homedir, OWN_BUNS) + '/')) setField(candidate, 'tools.bun', ownBun()!);
        try { bunTool = systemTools(candidate, resolved.template); }
        catch (error) { throw withInstallCommands(error, templateNeed(resolved.template, (candidate.tools ?? undefined) as Record<string, unknown> | undefined, false), options.prerequisiteSeams); }
        const candidateInstance = () => {
          try { return validateInstanceDeclaration(candidate); }
          catch (error) { declarationFailure(error, 'invalid install answers'); }
        };
        const resolveCandidateAgent = async (instance: ReturnType<typeof candidateInstance>) => {
          try { return await chooseBinding(instance.agent, resolved.template, args.answers === null ? ui : undefined); }
          catch (error) { declarationFailure(error, 'invalid install answers'); }
        };
        const instance = candidateInstance();
        // A starter (this install's own, or the untouched copy an interrupted one left) declares a new agent. If its
        // answers name a root that is already deployed, install refuses before it writes anything or runs any step
        // against that agent; only an established declaration (answered or edited) resumes onto a deployed root.
        if (starter && occupied(path.join(instance.paths.root, 'current'))) {
          resumable = false;
          throw deployedRootRefusal(instance.paths.root);
        }
        const npmHost = isNpmHost(resolved.template.pins.host);
        const unit = npmHost ? serviceOf(folder ?? agentFolder(instance.home, instance.name)).file : path.join(instance.paths.unit_dir, unitName(instance));
        if (starter && occupied(unit)) {
          resumable = false;
          throw new KitchenError('E_STATE_EXISTS', 'this account already has an agent called ' + instance.name + ': its service is ' + unit + '. ' +
            'A new install does not take over an existing agent, and wrote nothing. To change or update that one, use its own settings file: ' +
            'connectome update --decl /full/path/to/its/agent.yaml. To set up a separate agent, answer with another name. ' +
            'If its folder is deleted already, end the service first (' + (MAC ? 'launchctl bootout gui/$(id -u)/' + unitName(instance).replace(/\.service$/u, '') : 'systemctl --user disable --now ' + unitName(instance)) + ') and delete that file.');
        }
        const route = await resolveCandidateAgent(instance);
        if (!npmHost && occupied(path.join(instance.paths.root, 'current')))
          assertBindingForInstall(instance.paths.root, resolved.ref, route.agent, uid);
        if (typeof field(doc, 'agent.binding') === 'string' && field(doc, 'agent.binding') !== route.agent.binding) delete candidate.cli_pins;
        for (const dir of [instance.paths.base, instance.paths.unit_dir, instance.paths.data_dir, instance.paths.state, instance.inputs.dir])
          requireAncestors(path.join(dir, '.install-check'), uid, realHost);
        // The keys too, where a person is there to give them: then the list of answers is whole before anything is made.
        let keys: { secrets: SecretPublication; known: Map<string, string> | undefined } | undefined;
        if (npmHost && questions && !descriptor && args.answers === null) {
          const whole = structuredClone(candidate);
          setField(whole, 'agent.binding', route.agent.binding);
          if (modelBindings(resolved.template)) setField(whole, 'agent.model', route.agent.model);
          let declaration;
          try { declaration = resolveDeclarations(validateInstanceDeclaration(whole), authored); }
          catch (error) { declarationFailure(error, 'invalid install answers'); }
          step = 'secrets';
          requireAncestors(declaration.paths.secrets_file, uid, realHost);
          const made = madeSecretNames(declaration), has = keptSecrets(declaration);
          if (secretNames(declaration).some(name => !made.includes(name) && !has.has(name) && !wayIn.keys.has(name))) ui.section('The keys of its connectors');
          keys = await askSecrets(declaration);
          if (asksAll) {
            ui.success('That is all there is to answer');
            ui.section('Look through your answers');
            await way.review(asked, starter ? 'Yes, set it up' : 'Yes, change it so');
          }
        }
        return { doc, folder, resolved, authored, candidate, bunTool, instance, npmHost, route, candidateInstance, resolveCandidateAgent, keys };
      });
    });
    way.end();
    const { doc, folder, resolved, authored, candidate, bunTool, instance, npmHost, candidateInstance, resolveCandidateAgent, keys } = answered;
    let { route } = answered;
    if (!snapshot) {
      const directory = folder ?? agentFolder(instance.home, instance.name);
      if (npmHost && path.dirname(instance.paths.data_dir) !== directory) throw new KitchenError('E_DECL', 'the conversation of such an agent is in the agent\'s own folder, ' + homely(directory));
      const file = path.join(directory, 'agent.yaml');
      safeDirectory(directory, uid, false);
      const bytes = encode(starterInstance(resolved.ref, authored.state, instance.name, username, homedir, directory));
      if (!publishNewFile(file, bytes, '.kitchen-install-', bunTool))
        throw new KitchenError('E_DECL_EXISTS', 'agent.yaml already exists; resume with --decl instead');
      changes.push('declaration ' + file);
      snapshot = snapshotDeclaration(file);
      syncDeclarationDirectory(file);
    }
    if (!keys) {
      ui.success('That is all about the agent itself');
      ui.section('Connect it to its model');
    }
    step = 'secrets';
    let choice: LoginChoice | undefined;
    // Ask before resolving any tracking pins: the API-key choice must not
    // contact the CLI registry just to opt out of Codex.
    if (offersCodexLogin(route) && questions && !wayIn.signedIn && !occupied(authFile({ ...instance, agent: route.agent }))) {
      const login: Awaited<ReturnType<typeof chooseCodexAuth>> = npmHost ? { method: 'device-code' } : await chooseCodexAuth(ui, !modelBindings(resolved.template));
      if (login.method === 'api-key') {
        setField(candidate, 'agent.auth', 'api-key');
        delete (candidate.agent as Document).binding;
        route = await resolveCandidateAgent(candidateInstance());
        if (occupied(path.join(instance.paths.root, 'current'))) assertBindingForInstall(instance.paths.root, resolved.ref, route.agent, uid);
      } else choice = login;
    }

    let declaration;
    try {
      bindingId = route.agent.binding;
      setField(candidate, 'agent.binding', bindingId);
      if (modelBindings(resolved.template)) setField(candidate, 'agent.model', route.agent.model);
      if (offersCodexLogin(route) && candidate.cli_pins === undefined && trackingNames(route).length) {
        if (args.bundle) throw new KitchenError('E_OFFLINE', 'bundle installs require exact CLI pins');
        const pins = await resolveLatest(route, options.fetchSeams?.transport);
        candidate.cli_pins = pins;
        ui.note('CLI registry pins (trust on first use): ' + JSON.stringify(pins));
        if (!args.yes && !await questions!.confirm('Trust these exact CLI archive pins?'))
          throw new KitchenError('E_ABORTED', 'the CLI archive pins were not accepted');
      }
      declaration = resolveDeclarations(candidateInstance(), authored);
    } catch (error) { declarationFailure(error, 'invalid install answers'); }
    // Connectors that run on the machine's Node (the template's externals.<id>.node), now that the answers say which
    // are enabled: its root-owned Node at /usr/local/bin is checked, and at a terminal offered like the other tools.
    // The same for the programs of other makers that an enabled connector drives (externals.<id>.programs).
    for (const need of [connectorNodeNeed(declaration), connectorProgramNeed(declaration, true)]) {
      if (!need) continue;
      const seams = options.prerequisiteSeams ?? {};
      const missing = () => (seams.check ?? (n => checkPrerequisites(n, seams.platform, seams)))(need).find(f => f.state !== 'ok');
      let problem = missing();
      if (problem && questions && !ui.inputUnavailable) {
        step = 'prerequisites';
        await ensurePrerequisites(need, ui, options.prerequisiteSeams);
        step = 'secrets';
        problem = missing();
      }
      if (problem) throw withInstallCommands(new KitchenError('E_HOST_PREREQ', problem.detail), need, options.prerequisiteSeams);
    }
    // A template whose Host runs the Codex CLI: the CLI found (PATH, or tools.codex) is checked now and written into the
    // declaration. A Host that signs in itself has no policy for one.
    const codexPolicy = declaration.agent_clis?.codex;
    if (codexPolicy?.source === 'system' && !declaration.tools.codex) {
      let reason: Parameters<typeof systemCliRefusal>[3], old: Parameters<typeof systemCliRefusal>[4];
      let found = systemCli('codex', declaration, uid, codexPolicy.min_version, (skip, at) => { reason = skip; old = at; });
      const codexNeed = { scope: 'agent' as const, codex: { min: codexPolicy.min_version ?? '0.0.0', required: true } };
      // At a terminal the local Codex route's CLI is offered for installation like the other prerequisites.
      if (!found && questions && !ui.inputUnavailable) {
        step = 'prerequisites';
        await ensurePrerequisites(codexNeed, ui, options.prerequisiteSeams);
        step = 'secrets';
        found = systemCli('codex', declaration, uid, codexPolicy.min_version, (skip, at) => { reason = skip; old = at; });
      }
      if (!found) throw withInstallCommands(new KitchenError('E_HOST_PREREQ', systemCliRefusal('codex', codexPolicy.min_version, undefined, reason, old)),
        codexNeed, options.prerequisiteSeams);
      candidate.tools = { ...(candidate.tools as Document | undefined), codex: found.path };
      try { declaration = resolveDeclarations(candidateInstance(), authored); }
      catch (error) { declarationFailure(error, 'invalid install answers'); }
    }
    const bytes = JSON.stringify(candidate) === JSON.stringify(args.to === undefined ? doc : readDocument(snapshot.bytes)) ? snapshot.bytes : Buffer.from(encode(candidate));
    if (bytes.length > DECL_LIMIT) throw new KitchenError('E_DECL', 'the candidate declaration exceeds 1 MiB');
    // Never spread interview state (especially the descriptor map) into the
    // normal caller/context used for fetch, plan, prepare or verify.
    const current = callerFromBytes(bytes, { ...options.callerOptions, scrubber });
    if ('extends' in current.layer && offersCodexLogin(declaration)) cliPins = current.layer.cli_pins;
    const secretPath = declaration.paths.secrets_file;
    requireAncestors(secretPath, uid, realHost);
    if (secretPath === snapshot.file) throw new KitchenError('E_DECL', 'the secrets file cannot name the declaration');
    const { secrets, known } = keys ?? await askSecrets(declaration);
    const interactive = questions && !args.yes && args.answers === null;
    if (!interactive || (!resolved.template.install?.remote && declaration.launch !== 'tui' && !resolved.template.install?.chat)) questions?.close();
    if (scrubber.unsafe(bytes.toString('utf8'))) throw new KitchenError('E_DECL', 'the candidate declaration cannot be written safely');

    step = 'declaration';
    const publish = () => {
      if (!snapshot) return;
      if (bytes.equals(snapshot.bytes)) { assertDeclaration(snapshot); return; }
      if (args.decl !== null) noteJsonRewrite(ui, snapshot.bytes);
      snapshot = replaceDeclaration(snapshot, bytes, declaration.tools.bun);
      changes.push('declaration answers applied');
      syncDeclarationDirectory(snapshot.file);
    };
    // The settings file of an agent that runs says what it runs with, so it changes when the agent has.
    const afterwards = npmHost && args.decl !== null && occupied(path.join(current.keep, 'host-agent.json'));
    if (!afterwards) publish();
    step = 'secrets';
    if (npmHost) { // its Host reads them from its own .env, written with the rest of what the Host reads
      if ('content' in secrets && !descriptor && !occupied(path.join(declaration.paths.root, 'current'))) rememberSecrets(declaration, new Map(Object.entries(JSON.parse(secrets.content) as Record<string, string>)));
    }
    else if ('content' in secrets) {
      try {
        safeDirectory(path.dirname(secretPath), uid, true);
        if (secrets.replaces) replaceDeclaration(snapshotDeclaration(secretPath), Buffer.from(secrets.content), declaration.tools.bun);
        else if (!publishNewFile(secretPath, secrets.content, '.kitchen-secrets-', declaration.tools.bun)) throw new Error();
      } catch { throw new KitchenError('E_SECRETS', secrets.replaces ? 'the private secrets file could not be replaced' : 'the private secrets file could not be published without replacing an entry'); }
      changes.push(secrets.replaces ? 'private secrets file changed' : 'private secrets file created');
      syncDeclarationDirectory(secretPath);
    }
    if (npmHost && wayIn.signedIn && offersCodexLogin(route)) {
      step = 'login';
      checkCodexHome(declaration, uid, true);
      keepSignIn(authFile(declaration), wayIn.signedIn);
      changes.push('ChatGPT sign-in');
      steps.login = { status: 0, core: { changed: true } };
      step = 'secrets';
    }
    ui.success(secretNames(declaration).length ? 'Kept in ' + homely(npmHost ? path.join(workOf(declaration), '.env') : secretPath) + ', which only your account can read' : 'Ready');

    ui.section('Build and start it');
    const facts: FetchFacts = { scratch_not_owned: [], template: null };
    let clis: CliFacts | undefined;
    let cliSystemSkips: CliSystemSkips | undefined;
    for (const name of npmHost ? ['fetch'] as const : ['fetch', 'plan', 'prepare', 'verify', 'start'] as const) {
      if (name === 'start' && offersCodexLogin(declaration)) {
        step = 'login';
        assertDeclaration(snapshot);
        const loginContext = resolveCaller({ ...current, changes: [] });
        try {
          steps.login = await bindCodex(loginContext, clis ?? {}, ui, choice);
        } finally { changes.push(...loginContext.changes); }
      }
      if (name === 'start' && declaration.launch === 'tui') break;
      step = name;
      assertDeclaration(snapshot);
      stopSpinner = ui.spinner(name === 'prepare' && occupied(declaration.paths.data_dir) ? 'Build it with its new settings; its ' + (declaration.state ? 'memory' : 'conversation') + ' stays'
        : name === 'prepare' && !declaration.state ? 'Build it' : STAGE_WORDS[name]);
      const caller = { ...current, changes: [] as string[], ...(clis && { agentClis: clis }),
        ...(cliSystemSkips && { cliSystemSkips }) };
      let result: Outcome;
      let context: Context | undefined;
      try {
        result = name === 'fetch' ? await fetchInputs(caller, facts, () => fetchCheckpoint(caller, facts), options.fetchSeams, { bundle: args.bundle })
          : await runOp(name, context = resolveCaller(caller), descriptor && name === 'start' ? { descriptor } : {});
      } catch (error) { result = operationFailure(error, name, context); }
      if (context) {
        clis = context.agentClis;
        cliSystemSkips = context.cliSystemSkips;
        annotateContext(context, result);
      }
      if (name === 'fetch' && facts.template) template = facts.template;
      changes.push(...caller.changes);
      Object.assign(result.core, { changed: caller.changes.length > 0, changes: caller.changes,
        ...(name === 'fetch' ? { template: facts.template, scratch_not_owned: facts.scratch_not_owned } : {}) });
      const published = caller.changes.some(change => change !== 'directory ' + caller.keep);
      if ((name === 'fetch' || name === 'prepare' || name === 'start') &&
          (result.status === 0 || (name !== 'fetch' && published) || fs.existsSync(path.join(caller.keep, 'receipts')))) {
        try {
          const line = receiptLine(name, caller.declSha256, result);
          if (scrubber.unsafe(line)) throw new Error();
          if (name === 'fetch' && facts.receiptPath) writeAtomic(facts.receiptPath, line);
          else keepReceipt(caller, name, line);
        } catch {
          result = { status: lateFailureStatus(result.status), core: { ...result.core, kept_receipt: 'not written',
            ...(result.status ? { receipt_error_code: 'E_RECEIPT' } : { error_code: 'E_RECEIPT', msg: 'the step receipt could not be kept' }) } };
        }
      }
      steps[name] = result;
      stopSpinner(result.status === 0);
      stopSpinner = undefined;
      if (result.status !== 0) return report(result);
      if (name === 'fetch' && typeof result.core['admin_command'] === 'string') {
        step = 'packages';
        throw new KitchenError('E_HOST_PREREQ', 'Review and install the missing shared packages, then resume.',
          { admin_command: result.core['admin_command'] });
      }
    }
    assertDeclaration(snapshot);
    if (npmHost) {
      const ctx = resolveCaller({ ...current, changes: [] });
      try {
        if (choice) {
          step = 'login';
          checkCodexHome(ctx.decl, uid, true);
          await deviceCode(ctx, ui);
          steps.login = { status: 0, core: { changed: true } };
        }
        step = 'start';
        const given = descriptor ?? new Map(Object.entries('content' in secrets ? JSON.parse(secrets.content) as Record<string, string> : {}));
        steps.start = await (isPackedHost(ctx.decl.pins.host) ? applyPackedHost : applyHostAgent)(ctx, { ui, secrets: given as ReadonlyMap<string, string>, template: 'extends' in current.layer ? current.layer.extends.commit : null, publish: () => { if (afterwards) publish(); },
          unchanged: () => {
            assertDeclaration(snapshot!);
            if (afterwards && JSON.stringify([...known!]) !== JSON.stringify([...keptSecrets(declaration)])) throw new KitchenError('E_DECL', 'the agent\'s keys were changed from another terminal meanwhile. Nothing was changed here. Run this again');
          }, ...(options.fetchSeams?.transport && { transport: options.fetchSeams.transport }) });
      } finally { changes.push(...ctx.changes); }
    } else if (steps.start) {
      const lock = lockKitchen(current);
      try {
        const { removed, left } = forgetSupersededSecrets(declaration.paths.root, path.basename(fs.realpathSync(path.join(declaration.paths.root, 'current'))), uid);
        changes.push(...removed.map(file => 'deleted ' + file));
        if (left.length) ui.note('The keys of earlier builds could not be deleted: ' + left.map(homely).join(', '));
      } finally { fs.closeSync(lock); }
    }
    const title = Object.entries(resolved.template.parameters ?? {}).find(([, each]) => each.kind === 'title')?.[0];
    const called = (title && declaration.settings?.[title]) ?? declaration.name;
    ui.success(called + (declaration.launch === 'tui' ? ' is ready' : ' is running'));
    const resources = Object.entries(declaration.state ?? {}).filter(([, state]) => state.kind === 'git');
    const later: [string, string][] = [];
    const commands = () => { for (const [what, how] of later.splice(0)) { ui.plain(''); ui.plain(what); ui.plain('  ' + typed(how)); } };
    const key = resolved.template.install?.remote ?? (declaration.launch === 'tui' && resources.length === 1 ? resources[0]![0] : undefined);
    if (key) {
      const retry = agentCommand('remote', snapshot.file);
      if (interactive && !args.bundle) {
        try {
          const outcome = await remote(resolveCaller({ ...current, changes }), ui, key);
          steps.remote = outcome;
        } catch (error) {
          steps.remote = operationFailure(error);
          ui.note('The backup was not set up. Everything else is done.');
        }
      }
      if (!steps.remote || steps.remote.status || steps.remote.core['origin'] === 'skipped') later.push(['Back up its memory to a private Git repository:', retry]);
    }
    const changed = args.to !== undefined; // an agent whose person knows it already
    if (declaration.module_secrets && interactive && !changed) {
      try { const ctx = resolveCaller({ ...current, changes }); steps.web = await (npmHost ? showHostWeb : showWeb)(ctx, snapshot.file, ui); }
      catch (error) {
        steps.web = operationFailure(error);
        ui.section('Its Web UI');
        ui.note('It is not there: ' + (error instanceof KitchenError ? error.detail : 'the check of it failed') + '. Everything else is done.');
      }
    }
    if (declaration.module_secrets && !changed) later.push(['Open its Web UI, and see the login and password again:', agentCommand('web', snapshot.file)]);
    const result = report();
    if (declaration.launch === 'tui' || resolved.template.install?.chat) {
      const command = agentCommand('chat', snapshot.file);
      result.core['chat_command'] = 'kitchen chat --decl ' + quote(snapshot.file); // by the name that is always this one's, for scripts: whole, whatever else is installed
      later.unshift(['Talk to it:', command]);
      if (declaration.launch !== 'tui' && !changed) later.splice(1, 0, ['Stop it (its ' + (declaration.state ? 'memory and conversation stay' : 'conversation stays') + '):', agentCommand('stop', snapshot.file)]);
      commands();
      if (!changed) showFolder(ui, called, declaration, snapshot.file);
      if (interactive && options.offerChat && !descriptor) {
        try {
          if (await questions!.confirm('Talk to ' + called + ' now?', true)) options.offerChat(snapshot.file);
        } catch { ui.note('No chat now. Everything is installed.'); }
      }
    }
    commands();
    return result;
  } catch (error) {
    way.end();
    const result = operationFailure(error);
    steps[step] = result;
    return report(result);
  } finally { questions?.close(); }
}
