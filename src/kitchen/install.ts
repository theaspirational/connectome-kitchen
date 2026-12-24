/** First-use interview, then the ordinary Kitchen operations. No installer policy reaches the engine. */
import fs from 'node:fs';
import { accountInfo } from '../io/account.js';
import path from 'node:path';
import { realHost } from '../io/host.js';
import { MAC } from '../io/platform.js';
import { SECRET_LIMIT, type ValueRules } from '../io/secret-environment.js';
import { chosenBinding, fileSecretNames, implicitBinding, secretValueRules, modelBindings, offersCodexLogin, resolveDeclarations, secretNames, TOOL_DEFAULTS, validateAgentName, validateInstanceDeclaration, validateTemplateReference,
  type CliPins, type InstallPrompt, type TemplateDeclaration, type TemplateReference } from './decl.js';
import { resolveLatest, trackingNames } from './cli-pins.js';
import { authFile, systemCli, systemCliRefusal, type CliFacts, type CliSystemSkips } from './agent-cli.js';
import { defaultBun } from './atomic.js';
import { isSystemEngine, localCodex } from './decl.js';
import { onBun, requireSystemBun, requireSystemPython, runtimeCheck } from './system-tools.js';
import { checkPrerequisites, connectorNodeNeed, ensurePrerequisites, showInstallCommands, templateNeed, withInstallCommands, type OfferSeams } from './prerequisites.js';
import { bindCodex, chooseCodexAuth, type LoginChoice } from './login.js';
import { assertDeclaration, replaceDeclaration, snapshotDeclaration, syncDeclarationDirectory,
  type DeclarationSnapshot } from './decl-edit.js';
import { KitchenError, lateFailureStatus, REVERSE_ADOPTION_HINT } from './errors.js';
import { fetchInputs, type FetchFacts, type FetchSeams } from './fetch.js';
import { accepts, askAnswer, askModel, chooseBinding, field, noteJsonRewrite, readDocument, requiredAnswers, setField, type Document } from './install-answers.js';
import { readBoundedFd, templateView } from './inputs.js';
import { remote } from './remote.js';
import { resolveTemplate, starterInstance, TOFU } from './new.js';
import { callerFromBytes, DECL_LIMIT, declarationFailure, keepReceipt, resolveCaller, runOp,
  type Context, type Outcome } from './ops.js';
import { terminalInputUnavailable, type KitchenUI } from './prompt.js';
import { sha256 } from './recipe.js';
import { annotateContext, fetchCheckpoint, operationFailure, receiptLine, writeAtomic } from './receipt.js';
import { locatorPath, readCurrentRelease } from './release.js';
import { activationSecrets, readKitchenSecrets, type SecretScrubber } from './secrets.js';
import { occupied, renameNoReplace, requireAncestors } from './state.js';

export interface InstallArgs {
  bundle?: string;
  source: string | null;
  commit: string | null;
  dir: string | null;
  decl: string | null;
  answers: string | null;
  yes: boolean;
  tui?: boolean;
  secretsFd: number | null;
}

type Step = 'template' | 'confirm' | 'prerequisites' | 'answers' | 'secrets' | 'declaration' | 'fetch' | 'packages' | 'plan' | 'prepare' | 'verify' | 'login' | 'start' | 'remote';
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

function answersFile(file: string | null): Document {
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

async function interview(doc: Document, template: TemplateDeclaration, starter: boolean, args: InstallArgs,
  options: InstallOptions, retained: string[]): Promise<Document> {
  const prompts = promptsFor(doc, template);
  const answers = answersFile(args.answers), result = structuredClone(doc);
  const { ui } = options;
  const ask = args.answers === null ? ui.interview : undefined;
  if (modelBindings(template)) {
    const previous = field(doc, 'agent.model');
    const model = Object.hasOwn(answers, 'agent.model') ? answers['agent.model']
      : ask ? await askModel(template, ui, typeof previous === 'string' ? previous : undefined) : undefined;
    if (model !== undefined) {
      if (typeof model !== 'string') throw new KitchenError('E_DECL', 'invalid install answer for agent.model');
      if (previous !== model) delete (result.agent as Document | undefined)?.binding;
      setField(result, 'agent.model', model);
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
    if (tables.length) prompts[i] = { ...prompt, choices: prompt.choices.filter(c => tables.every(t => Object.hasOwn(t,c))) };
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
    const reuse = ui.inputUnavailable && args.answers === null && !starter;
    const missing = prompts.filter(p => p.required &&
      !accepts(p, reuse ? field(doc, p.key) : answers[p.key], template)).map(p => p.key);
    if (missing.length) {
      if (ui.inputUnavailable && args.answers === null) throw terminalInputUnavailable('--answers');
      throw requiredAnswers(missing);
    }
  }
  const explicit = new Set<string>();
  for (const prompt of prompts) {
    const key = prompt.key;
    const current = field(doc, key);
    const accepted = accepts(prompt, current, template) ? current : undefined;
    // On resume a blank optional answer must not replace a hand-set value
    // with the author's default merely because it violates the prompt.
    const keepOnSkip = !starter && !prompt.required && current !== undefined && accepted === undefined;
    const fallback = keepOnSkip ? undefined : starter ? prompt.default ?? accepted : accepted ?? prompt.default;
    let value: string | undefined;
    if (Object.hasOwn(answers, key)) {
      const answer = answers[key];
      if (!accepts(prompt, answer, template)) throw new KitchenError('E_DECL', 'invalid install answer for ' + key);
      value = answer;
    } else if (ask) value = await askAnswer(ask, prompt, template, ui, fallback);
    else value = fallback;
    if (value !== undefined) {
      setField(result, key, value);
      // Pressing Return on a derived path keeps it derived if home/name changes.
      if (Object.hasOwn(answers, key) || value !== current || (starter && prompt.default !== undefined)) explicit.add(key);
    } else if (keepOnSkip) {
      explicit.add(key); // Do not re-derive this path after a home/name change.
      retained.push(key);
      ui.note('Keeping existing value for ' + key + ': it does not meet the optional prompt validation.');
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
  const ref = validateTemplateReference(doc.extends);
  if (typeof doc.home === 'string' && typeof doc.name === 'string' && typeof result.home === 'string' && typeof result.name === 'string') {
    const before = starterInstance(ref, doc.name, '', doc.home);
    const after = starterInstance(ref, result.name, '', result.home);
    for (const key of ['paths.base', 'paths.unit_dir', 'paths.secrets_file', 'inputs.dir']) {
      if (!explicit.has(key) && field(doc, key) === field(before, key)) setField(result, key, field(after, key) as string);
    }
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

export function safeDirectory(directory: string, uid: number, privateMode: boolean): void {
  requireAncestors(path.join(directory, '.install-check'), uid, realHost);
  fs.mkdirSync(directory, { mode: 0o700, recursive: true });
  const info = fs.lstatSync(directory);
  if (!info.isDirectory() || info.uid !== uid || fs.realpathSync(directory) !== directory ||
      (privateMode && (info.mode & 0o7777) !== 0o700))
    throw new KitchenError(privateMode ? 'E_SECRETS' : 'E_DECL', privateMode ? 'mode' : 'the install directory must belong to this account');
}

type SecretPublication = { content: string } | { existing: true };
export async function collectSecrets(file: string, uid: number, names: readonly string[],
  options: Pick<InstallOptions, 'descriptor' | 'scrubber'> & { ui?: KitchenUI; multiline?: readonly string[]; rules?: ValueRules }, fresh = false): Promise<SecretPublication> {
  const { ui, descriptor, scrubber, multiline = [], rules = new Map() } = options;
  const questions = ui?.interview;
  if (!fresh && occupied(file)) {
    const existing = readKitchenSecrets(file, uid, names, scrubber, multiline, rules);
    if (!descriptor && existing.values === 'descriptor_required' && ui?.inputUnavailable)
      throw terminalInputUnavailable('--secrets-fd');
    if (!descriptor && existing.values === 'descriptor_required' && questions)
      throw new KitchenError('E_SECRETS', 'the existing file is a descriptor placeholder; supply --secrets-fd, or remove the empty file to use hidden entry');
    activationSecrets(existing, descriptor, names, scrubber, multiline, rules);
    return { existing: true };
  }
  if (descriptor) {
    activationSecrets({ values: names.length ? 'descriptor_required' : 'none', map: new Map() }, descriptor, names, scrubber, multiline, rules);
    return { content: '{}\n' };
  }
  if (!names.length) return { content: '{}\n' };
  if (ui?.inputUnavailable) throw terminalInputUnavailable('--secrets-fd');
  if (!questions) throw new KitchenError('E_SECRETS', 'declared secrets need a TTY or --secrets-fd');
  const values = new Map<string, string>();
  for (const name of names) {
    for (;;) {
      const value = await questions.password('Secret ' + name);
      try {
        activationSecrets({ values: 'descriptor_required', map: new Map() }, new Map([[name, value]]), [name], scrubber, [], rules);
        values.set(name, value);
        break;
      } catch (error) {
        if (!(error instanceof KitchenError)) throw error;
        ui?.note('Secret value is not usable; try again.');
      }
    }
  }
  const content = JSON.stringify(Object.fromEntries(values)) + '\n';
  if (Buffer.byteLength(content) > SECRET_LIMIT) throw new KitchenError('E_SECRETS', 'size');
  return { content };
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
    'kitchen update --decl /absolute/path/to/its/agent.yaml (or start, readback or chat with that --decl). ' +
    'To install a separate agent, answer with another agent name, or another paths.base where the starter prompts for it; the root is derived from them.');
}
const quote = (word: string) => "'" + word.replaceAll("'", "'\\''") + "'";
const encode = (doc: Document) => JSON.stringify(doc, null, 2) + '\n';
function starterName(directory: string): string {
  try { return validateAgentName(path.basename(directory)); }
  catch { return 'my-agent'; }
}
function resumeCommand(file: string, args: InstallArgs): string {
  return 'kitchen install --decl ' + quote(file) + (args.bundle ? ' --bundle ' + quote(args.bundle) : '') + (args.answers === null ? '' : ' --answers ' + quote(path.resolve(args.answers))) +
    (args.secretsFd === null ? '' : ' --secrets-fd ' + args.secretsFd) + (args.yes ? ' --yes' : '') + (args.tui ? ' --tui' : '');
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

export async function install(args: InstallArgs, options: InstallOptions): Promise<Outcome> {
  const { uid, username, homedir } = accountInfo();
  const { ui, scrubber, descriptor } = options;
  const questions = ui.interview;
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
      ui.failure('kitchen install stopped at ' + step + ': see the receipt for the refusal.');
      if (typeof failure.core['msg'] === 'string') ui.note(failure.core['msg']);
      if (typeof failure.core['admin_command'] === 'string') ui.note(failure.core['admin_command']);
      showInstallCommands(ui, failure.core['install_commands']);
    }
    if (resume) ui.note('Resume: ' + resume + (descriptor ? ' (supply the secrets descriptor again)' : ''));
    return { status: failure?.status ?? 0, core: { ...failure?.core, template, steps,
      ...(warning && { warning }), ...(bindingId && { binding: bindingId }), ...(cliPins && { cli_pins: cliPins }), ...(retained.length && { retained_invalid_optional_prompts: retained }),
      failed_step: failure ? step : null, changed: changes.length > 0, changes, resume },
      ...(snapshot && { meta: { decl_sha256: sha256(snapshot.bytes) } }) };
  };
  try {
    if (uid === 0) throw new KitchenError('E_HOST_PREREQ', "kitchen never runs as root: run it as the agent's own account");
    ui.section('Trust the template');
    let doc: Document, resolved: Awaited<ReturnType<typeof resolveTemplate>>;
    // The --from form publishes its starter only once the answers name a root it may install (see below).
    let pending: { directory: string; file: string; bytes: Buffer } | undefined;
    if (args.decl !== null) {
      snapshot = snapshotDeclaration(args.decl);
      doc = readDocument(snapshot.bytes);
      let pin;
      try { pin = validateInstanceDeclaration(doc).extends; }
      catch (error) { declarationFailure(error, 'invalid instance declaration'); }
      resolved = await resolveTemplate(pin.source, pin.commit, uid, options.fetchSeams, args.bundle);
      if (resolved.ref.sha256 !== pin.sha256 || resolved.ref.commit !== pin.commit)
        throw new KitchenError('E_INPUT_DIGEST', 'the pinned template no longer matches the declaration');
    } else {
      const directory = path.resolve(args.dir ?? '.');
      const file = path.join(directory, 'agent.yaml');
      requireAncestors(file, uid, realHost);
      if (occupied(file)) throw new KitchenError('E_DECL_EXISTS', 'agent.yaml already exists; resume with --decl instead');
      // An existing directory must already be usable; a missing one is created only at publication.
      if (occupied(directory)) safeDirectory(directory, uid, false);
      resolved = await resolveTemplate(args.source!, args.commit, uid, options.fetchSeams, args.bundle);
      doc = starterInstance(resolved.ref, starterName(directory), username, homedir);
      try { validateInstanceDeclaration(doc); }
      catch (error) { declarationFailure(error, 'cannot create a starter instance'); }
      pending = { directory, file, bytes: Buffer.from(encode(doc)) };
    }
    template = templateView(resolved.ref);
    step = 'confirm';
    const reference = 'Template commit: ' + resolved.ref.commit + '\ntemplate.yaml SHA-256: ' + resolved.ref.sha256;
    for (const line of reference.split('\n')) ui.note(line);
    if (args.decl === null && args.commit === null) warning = TOFU;
    if (warning || !args.yes) ui.note(TOFU);
    if (!args.yes) {
      if (ui.inputUnavailable) throw terminalInputUnavailable('--yes after reviewing the pin, with --answers/--secrets-fd as needed');
      if (!questions) throw new KitchenError('E_CONTRACT', 'confirmation needs a TTY or --yes');
      if (scrubber.unsafe(reference)) throw new KitchenError('E_DECL', 'cannot display the template reference safely');
      if (!await questions.confirm('Trust this pinned template and continue?'))
        throw new KitchenError('E_ABORTED', 'template was not accepted');
    }
    ui.success(args.yes ? 'Using the pin without confirmation (--yes)' : 'Pinned template accepted');

    // At a terminal, the machine's own Bun, Python (Node for the Git form; the Codex CLI and the connectors' Node are
    // checked once the answers choose them) are checked first, and missing or older ones are offered for installation (src/kitchen/prerequisites.ts). Without a
    // terminal the checks below refuse, naming the commands.
    const need = templateNeed(resolved.template, (doc.tools ?? undefined) as Record<string, unknown> | undefined);
    if (questions && !ui.inputUnavailable && (need.node || need.bun || need.python || need.codex)) {
      step = 'prerequisites';
      ui.section('Check prerequisites');
      await ensurePrerequisites(need, ui, options.prerequisiteSeams);
    }

    step = 'answers';
    ui.section('Configure the instance');
    // A byte-identical starter left by an interrupted install still needs the
    // author's defaults. An edited declaration offers its accepted values first.
    const starter = (snapshot?.bytes ?? pending!.bytes).equals(Buffer.from(encode(starterInstance(resolved.ref,
      starterName(path.dirname(snapshot?.file ?? pending!.file)), username, homedir))));
    const candidate = await interview(doc, resolved.template, starter, args, options, retained);
    if (args.tui && candidate.launch === 'stable') throw new KitchenError('E_DECL', '--tui cannot replace a stable service');
    if ((args.tui || MAC || resolved.template.install?.launch === 'tui') && candidate.launch === undefined) candidate.launch = 'tui';
    // A release's stable default (prebuilt Host only; docs/prebuilt-host.md) fills only the starter of a --from install,
    // or its untouched copy: a declaration the operator wrote or edited keeps its own launch (absent: build-bound).
    if (resolved.template.install?.launch === 'stable' && candidate.launch === undefined && starter) candidate.launch = 'stable';
    // A release that ships no Bun (system pins): Kitchen's runtime and the Bun are checked before anything is written,
    // and the Bun found is written into the declaration, so a later PATH change does not move the agent to another Bun.
    let bunTool: string;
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
    let route = await resolveCandidateAgent(instance);
    if (occupied(path.join(instance.paths.root, 'current')))
      assertBindingForInstall(instance.paths.root, resolved.ref, route.agent, uid);
    if (typeof field(doc, 'agent.binding') === 'string' && field(doc, 'agent.binding') !== route.agent.binding) delete candidate.cli_pins;
    for (const dir of [instance.paths.base, instance.paths.unit_dir, instance.paths.data_dir, instance.paths.state, instance.inputs.dir])
      requireAncestors(path.join(dir, '.install-check'), uid, realHost);
    if (!snapshot) {
      const { directory, file, bytes } = pending!;
      safeDirectory(directory, uid, false);
      if (!publishNewFile(file, bytes.toString('utf8'), '.kitchen-install-', bunTool))
        throw new KitchenError('E_DECL_EXISTS', 'agent.yaml already exists; resume with --decl instead');
      changes.push('declaration ' + file);
      snapshot = snapshotDeclaration(file);
      syncDeclarationDirectory(file);
    }
    ui.success('Answers accepted');

    step = 'secrets';
    ui.section('Bind credentials');
    let choice: LoginChoice | undefined;
    // Ask before resolving any tracking pins: the API-key choice must not
    // contact the CLI registry just to opt out of Codex.
    if (offersCodexLogin(route) && questions && !occupied(authFile({ ...instance, agent: route.agent }))) {
      const login = await chooseCodexAuth(ui, !modelBindings(resolved.template));
      if (args.bundle && login.method === 'device-code')
        throw new KitchenError('E_OFFLINE', 'device login requires a network; use existing local credentials');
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
      declaration = resolveDeclarations(candidateInstance(), resolved.template);
    } catch (error) { declarationFailure(error, 'invalid install answers'); }
    // Connectors that run on the machine's Node (the template's externals.<id>.node), now that the answers say which
    // are enabled: its root-owned Node at /usr/local/bin is checked, and at a terminal offered like the other tools.
    const nodeNeed = connectorNodeNeed(declaration);
    if (nodeNeed) {
      const seams = options.prerequisiteSeams ?? {};
      const missing = () => checkPrerequisites(nodeNeed, seams.platform, seams).find(f => f.state !== 'ok');
      let problem = missing();
      if (problem && questions && !ui.inputUnavailable) {
        step = 'prerequisites';
        ui.section('Check Node.js for the enabled connectors');
        await ensurePrerequisites(nodeNeed, ui, options.prerequisiteSeams);
        step = 'secrets';
        problem = missing();
      }
      if (problem) throw withInstallCommands(new KitchenError('E_HOST_PREREQ', problem.detail), nodeNeed, options.prerequisiteSeams);
    }
    // The local Codex route with a system CLI policy: the CLI found (PATH, or tools.codex) is checked now and written
    // into the declaration. Claude and the Gate need no Codex CLI.
    const codexPolicy = declaration.agent_clis?.codex;
    if (localCodex(declaration) && codexPolicy?.source === 'system' && !declaration.tools.codex) {
      let reason: Parameters<typeof systemCliRefusal>[3];
      let found = systemCli('codex', declaration, uid, codexPolicy.min_version, skip => { reason = skip; });
      const codexNeed = { scope: 'agent' as const, codex: { min: codexPolicy.min_version ?? '0.0.0', required: true } };
      // At a terminal the local Codex route's CLI is offered for installation like the other prerequisites.
      if (!found && questions && !ui.inputUnavailable) {
        step = 'prerequisites';
        ui.section('Check the Codex CLI for the local Codex route');
        await ensurePrerequisites(codexNeed, ui, options.prerequisiteSeams);
        step = 'secrets';
        found = systemCli('codex', declaration, uid, codexPolicy.min_version, skip => { reason = skip; });
      }
      if (!found) throw withInstallCommands(new KitchenError('E_HOST_PREREQ', systemCliRefusal('codex', codexPolicy.min_version, undefined, reason)),
        codexNeed, options.prerequisiteSeams);
      candidate.tools = { ...(candidate.tools as Document | undefined), codex: found.path };
      try { declaration = resolveDeclarations(candidateInstance(), resolved.template); }
      catch (error) { declarationFailure(error, 'invalid install answers'); }
    }
    const bytes = JSON.stringify(candidate) === JSON.stringify(doc) ? snapshot.bytes : Buffer.from(encode(candidate));
    if (bytes.length > DECL_LIMIT) throw new KitchenError('E_DECL', 'the candidate declaration exceeds 1 MiB');
    // Never spread interview state (especially the descriptor map) into the
    // normal caller/context used for fetch, plan, prepare or verify.
    const current = callerFromBytes(bytes, { ...options.callerOptions, scrubber });
    if ('extends' in current.layer && offersCodexLogin(declaration)) cliPins = current.layer.cli_pins;
    const secretPath = declaration.paths.secrets_file;
    requireAncestors(secretPath, uid, realHost);
    if (secretPath === snapshot.file) throw new KitchenError('E_DECL', 'the secrets file cannot name the declaration');
    const secrets = await collectSecrets(secretPath, uid, secretNames(declaration), { ...options, multiline: fileSecretNames(declaration), rules: secretValueRules(declaration) });
    const interactive = questions && !args.bundle && !args.yes && args.answers === null;
    if (!interactive || (!resolved.template.install?.remote && declaration.launch !== 'tui' && !resolved.template.install?.chat)) questions?.close();
    if (scrubber.unsafe(bytes.toString('utf8'))) throw new KitchenError('E_DECL', 'the candidate declaration cannot be written safely');

    step = 'declaration';
    if (!bytes.equals(snapshot.bytes)) {
      if (args.decl !== null) noteJsonRewrite(ui, snapshot.bytes);
      snapshot = replaceDeclaration(snapshot, bytes, declaration.tools.bun);
      changes.push('declaration answers applied');
      syncDeclarationDirectory(snapshot.file);
    } else assertDeclaration(snapshot);
    step = 'secrets';
    if ('content' in secrets) {
      try {
        safeDirectory(path.dirname(secretPath), uid, true);
        if (!publishNewFile(secretPath, secrets.content, '.kitchen-secrets-', declaration.tools.bun)) throw new Error();
      } catch { throw new KitchenError('E_SECRETS', 'the private secrets file could not be published without replacing an entry'); }
      changes.push('private secrets file created');
      syncDeclarationDirectory(secretPath);
    }
    ui.success('Credentials source is ready');

    ui.section('Deploy the agent');
    const facts: FetchFacts = { scratch_not_owned: [], template: null };
    let clis: CliFacts | undefined;
    let cliSystemSkips: CliSystemSkips | undefined;
    for (const name of ['fetch', 'plan', 'prepare', 'verify', 'start'] as const) {
      if (name === 'start' && offersCodexLogin(declaration)) {
        step = 'login';
        assertDeclaration(snapshot);
        const loginContext = resolveCaller({ ...current, changes: [] });
        const codex = clis?.codex;
        if (!codex) throw new KitchenError('E_NOT_PREPARED', 'the prepared Codex CLI is missing from the install');
        try {
          steps.login = await bindCodex(loginContext, codex, ui, choice);
        } finally { changes.push(...loginContext.changes); }
      }
      if (name === 'start' && declaration.launch === 'tui') break;
      step = name;
      assertDeclaration(snapshot);
      stopSpinner = ui.spinner('kitchen install: ' + name);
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
    ui.success(declaration.launch === 'tui' ? 'Agent ready for terminal chat' : 'kitchen install: started');
    const resources = Object.entries(declaration.state ?? {}).filter(([, state]) => state.kind === 'git');
    const key = resolved.template.install?.remote ?? (declaration.launch === 'tui' && resources.length === 1 ? resources[0]![0] : undefined);
    if (key) {
      const retry = 'kitchen remote --decl ' + quote(snapshot.file);
      if (interactive) {
        try {
          const outcome = await remote(resolveCaller({ ...current, changes }), ui, key);
          steps.remote = outcome;
        } catch (error) {
          steps.remote = operationFailure(error);
          ui.note('Optional backup setup was interrupted. The installation is complete.');
        }
      }
      if (!steps.remote || steps.remote.status || steps.remote.core['origin'] === 'skipped') ui.note('Set up Git backup later: ' + retry);
    }
    const result = report();
    if (declaration.launch === 'tui' || resolved.template.install?.chat) {
      const command = 'kitchen chat --decl ' + quote(snapshot.file);
      result.core['chat_command'] = command;
      ui.note('Start a conversation any time: ' + command);
      if (interactive && options.offerChat && !descriptor) {
        try {
          if (await questions!.confirm('Open chat now?')) options.offerChat(snapshot.file);
        } catch { ui.note('Chat skipped. Your installation is ready.'); }
      }
    }
    return result;
  } catch (error) {
    const result = operationFailure(error);
    steps[step] = result;
    return report(result);
  } finally { questions?.close(); }
}
