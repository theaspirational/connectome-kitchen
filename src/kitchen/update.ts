/** An update is a declaration edit and the existing kitchen lifecycle, not another engine operation. */
import fs from 'node:fs';
import path from 'node:path';
import { realHost } from '../io/host.js';
import { cliChecks, codexHome, systemCli, type CliFacts, type CliSystemSkips } from './agent-cli.js';
import { frozenPins, resolveLatest, trackingNames } from './cli-pins.js';
import { AmbiguousBinding, CLI_NAMES, chosenBinding, fileSecretNames, secretValueRules, implicitBinding, isNpmHost, madeSecretNames, matchesModel, modelBindings, offersCodexLogin, readStoredTemplate, readTemplateDeclaration, templateFor, resolveDeclarations, secretNames, selectAgent, validateInstanceDeclaration, type Declaration, type TemplateReference } from './decl.js';
import { assertDeclaration, replaceDeclaration, snapshotDeclaration, syncDeclarationDirectory, type DeclarationSnapshot } from './decl-edit.js';
import { KitchenError, lateFailureStatus, REVERSE_ADOPTION_HINT } from './errors.js';
import { fetchInputs, type FetchFacts, type FetchSeams } from './fetch.js';
import { TEMPLATE_LIMIT, type VerifiedTemplate } from './inputs.js';
import { callerFromBytes, cliSkipReceipt, declarationFailure, FORMER_UNIT_DETAIL, formerStableUnit, lockKitchen, plan, prepare, requireExistingState, resolveCaller,
  stoppedBindingGuard, start, switchPreflight, updateTransition, verify, type Caller, type Context, type Outcome, type UpdateActivation } from './ops.js';
import { canonicalJson, sha256 } from './recipe.js';
import { fetchCheckpoint, receiptLine, writeAtomic } from './receipt.js';
import { BindingRecordMismatch, locatorPath, profileOf, readCurrentRelease, readPreparedRelease, retainedReleases } from './release.js';
import { deployedSecrets, readKitchenSecrets } from './secrets.js';
import { openTemplateGit } from './template-git.js';
import { rewriteTemplatePin } from './decl-spans.js';
import { checkPrerequisites, connectorProgramNeed, ensurePrerequisites, withInstallCommands } from './prerequisites.js';
import { accepts, askAnswer, carriedSettings, chooseBinding, chooseBindingId, defaultFor, droppedSettings, field, newChoices, noteJsonRewrite, offeredToExisting, overModelLimit, readDocument, requiredAnswers, setField, type Document } from './install-answers.js';
import { answersFile, collectSecrets, publishNewFile, safeDirectory } from './install.js';
import { bindCodexLocked, chooseCodexAuth, type LoginChoice } from './login.js';
import type { BindingSwitch } from './plugin.js';
import { occupied, requireAncestors } from './state.js';
import { briefly, terminalInputUnavailable, type KitchenUI } from './prompt.js';

type Step = 'deployed' | 'fetch' | 'transition' | 'declaration' | 'credentials' | 'login' | 'plan' | 'prepare' | 'verify' | 'start' | 'restore';
export interface UpdateOptions {
  bundle?: string;
  to: string | null;
  model?: string;
  binding?: string;
  planOnly: boolean;
  /** Answers to the target's required questions. One given at the terminal is added, so the update after a preview does not ask again. */
  answers?: string;
  descriptor?: ReadonlyMap<string, unknown>;
  fetchSeams?: FetchSeams;
  ui?: KitchenUI;
  /** In-process tests only, never an environment or CLI option. */
  checkpoint?: (step: Step) => void;
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const sameRef = (a: TemplateReference, b: TemplateReference): boolean =>
  a.source === b.source && a.commit === b.commit && a.sha256 === b.sha256;
const reportError = (error: unknown): Outcome => error instanceof KitchenError
  ? { core: { ...error.extra, error_code: error.code, msg: error.detail }, status: error.status }
  : { core: { error_code: 'E_FAILED', msg: 'kitchen failed unexpectedly' }, status: 1 };

function pinView(decl: Declaration, template: VerifiedTemplate, stored = false) {
  // Only explicit pin facts. No recipe env/args, settings, plugin config, or secret values.
  // Effective recipes require exactly this set of external MCP servers with these pinned launchers.
  const { host, node, bun, cook, packages } = decl.pins;
  const { plugin } = decl;
  return {
    host, runtime: { node, bun, ...(cook && { cook }) }, host_packages: packages ?? {},
    connectors: Object.fromEntries(Object.entries(decl.externals ?? {}).map(([name, v]) =>
      [name, { source: 'external', command: v.command, ...(v.script === undefined ? {} : { script: v.script }), commit: v.commit, sha256: v.sha256, ...(v.package && { package: v.package }) }])),
    plugin: plugin ? { input: plugin.input, sha256: plugin.sha256, capabilities: plugin.capabilities, readback: plugin.readback ?? [], ...(plugin.url ? { url: plugin.url } : {}) } : null,
    ...(decl.agent_clis && { agent_clis: decl.agent_clis }),
    profile: profileOf(decl),
    route: { binding: chosenBinding(decl.agent), provider: decl.agent.provider, slots: decl.agent.secrets ?? [] },
    model: { default: (stored ? readStoredTemplate : readTemplateDeclaration)(utf8.decode(template.bytes)).agent.model, effective: decl.agent.model },
  };
}

function pinChanges(previous: ReturnType<typeof pinView>, target: ReturnType<typeof pinView>) {
  return Object.fromEntries(([...new Set([...Object.keys(previous), ...Object.keys(target)])] as (keyof typeof previous)[]).flatMap(key => {
    const from = previous[key] ?? null, to = target[key] ?? null;
    return canonicalJson(from) === canonicalJson(to) ? [] : [[key, { from, to }]];
  }));
}

const same = (a: unknown, b: unknown) => canonicalJson(a ?? null) === canonicalJson(b ?? null);
const slots = (agent: { secrets?: readonly string[] }) => [...(agent.secrets ?? [])].sort();
type Route = ReturnType<typeof selectAgent>;

// Compare declared CLI policy, not the resolved release's frozen pins.
function adoptionMismatches(previous: Declaration, previousRoute: Route, next: {
  agent: Pick<Route['agent'], 'provider' | 'secrets'>;
  agent_clis?: Route['agent_clis'];
  profile?: Route['profile'];
  plugin?: Route['plugin'];
}, modelMatches: boolean): string[] {
  return [
    ...(!modelMatches ? ['model'] : []),
    ...(next.agent.provider !== previous.agent.provider ? ['provider'] : []),
    ...(!same(slots(next.agent), slots(previous.agent)) ? ['credential slots'] : []),
    // A Host that signs in to ChatGPT itself goes on with the sign-in of one that ran the Codex CLI, and the other way round.
    ...(!same(next.agent_clis ?? {}, previousRoute.agent_clis ?? {}) && !(offersCodexLogin(next) && (!next.agent_clis?.codex || !previousRoute.agent_clis?.codex)) ? ['CLI policy'] : []),
    ...(!same(next.profile, previous.profile) || !same(next.plugin, previous.plugin) ? ['plugin profile'] : []),
  ];
}

function deployedRelease(caller: Caller) {
  try { return readCurrentRelease(locatorPath(caller.keep), caller.uid, caller.host ?? realHost); }
  catch (error) {
    if (error instanceof BindingRecordMismatch) throw new KitchenError('E_DECL', error.message);
    throw new KitchenError('E_NOT_PREPARED', 'update requires a valid deployed kitchen release');
  }
}

export async function update(caller: Caller, original: DeclarationSnapshot, options: UpdateOptions): Promise<Outcome> {
  const { layer, uid, changes } = caller;
  const steps: Partial<Record<Step, Outcome>> = {};
  let step: Step = 'deployed', failed: Step | null = null, failure: Outcome | undefined;
  let previous: TemplateReference | null = null, target: TemplateReference | null = null;
  let summary: ReturnType<typeof pinChanges> = {};
  let bindingSwitch: BindingSwitch | undefined, previousBinding: string | undefined, targetBinding: string | undefined;
  /** What a new agent has on and this one, which nobody could be asked about, goes on without. */
  const leftOff: string[] = [];
  /** What the agent had as other settings of its earlier template, in the words of the questions about it now. */
  let goingOn: string[] = [];
  let lowered: string | undefined;
  let newOnes: string[] = [];
  let cliDiff: string[] = [], cliWarnings: string[] = [];
  let selected: CliFacts | undefined;
  let cliSystemSkips: CliSystemSkips | undefined;
  const diffSelection = (next: CliFacts | undefined) => {
    const from = previousCli ?? null, to = next && Object.keys(next).length ? next : null;
    if (canonicalJson(from) !== canonicalJson(to)) summary['cli_selection'] = { from, to };
  };
  let previousCli: CliFacts | undefined;
  let location: 'original' | 'target' | 'other' = 'original';
  let candidateBytes: Buffer | undefined;
  let edited: DeclarationSnapshot | undefined, lock: number | undefined, scratch: string | undefined;
  let git: Awaited<ReturnType<typeof openTemplateGit>> | undefined;
  const activation: UpdateActivation = { state: 'not_started' };
  const receipt = () => ({
    previous_extends: previous, target_extends: target, original_extends: 'extends' in layer ? layer.extends : null,
    declaration: location, plan_only: options.planOnly, summary,
    ...(leftOff.length && { left_off: leftOff }),
    ...(newOnes.length && { new_choices: newOnes }), ...(goingOn.length && { kept: goingOn }), ...(lowered && { lowered }),
    ...(cliDiff.length && { cli_diff: cliDiff }), ...(cliWarnings.length && { cli_warnings: cliWarnings }),
    previous_binding: previousBinding ?? null, target_binding: targetBinding ?? null, steps, failed_step: failed,
    activation: activation.state, changed: changes.length > 0, changes,
  });
  const done = (result: Outcome) => {
    steps[step] = result;
    if (result.status !== 0) {
      failed = step;
      failure = result;
      throw new Error('step reported failure');
    }
  };
  const enter = (next: Step) => { step = next; options.checkpoint?.(next); };
  try {
    enter('deployed');
    if (!('extends' in layer)) throw new KitchenError('E_DECL', 'update requires an instance declaration with extends');
    lock = lockKitchen(caller, true);
    assertDeclaration(original);
    const deployed = deployedRelease(caller);
    previous = deployed.policy.template;
    previousBinding = chosenBinding(deployed.decl.agent);
    previousCli = deployed.policy.agent_clis;
    if (!previous || !deployed.templateBytes || previous.source !== layer.extends.source)
      throw new KitchenError('E_DECL', 'update requires the template source of the deployed release');
    // Neither the no-op at the deployed commit nor a new commit's verify would repair it; start does.
    if (formerStableUnit(deployed.decl, caller.unit, uid)) throw new KitchenError('E_CHECK', 'update changes nothing: ' + FORMER_UNIT_DETAIL);
    // Register file-based values before any numbered fetch receipt. Each lifecycle
    // step still checks the file normally, and start binds the activation map itself.
    readKitchenSecrets(deployed.decl.paths.secrets_file, uid, secretNames(deployed.decl), caller.scrubber, fileSecretNames(deployed.decl));
    done({ status: 0, core: { request_id: deployed.id } });

    step = 'fetch';
    const history = options.to ? [...retainedReleases(layer.paths.root, uid, caller.host ?? realHost)]
      .filter(release => release.policy.template?.source === previous?.source) : [];
    let exactBuild = history.find(release => release.id === options.to);
    if (!exactBuild && options.to?.length === 64 && occupied(path.join(layer.paths.root, 'builds', options.to, '.prepared'))) {
      try { exactBuild = readPreparedRelease(layer.paths.root, options.to, uid, caller.host ?? realHost); }
      catch (error) { if (error instanceof BindingRecordMismatch) throw new KitchenError('E_DECL', error.message); }
      if (exactBuild?.policy.template?.source !== previous.source) exactBuild = undefined;
    }
    const candidates = history.filter(release => release.policy.template?.commit === options.to);
    const choices = new Set(candidates.map(release => canonicalJson([release.decl.agent_clis ?? null, release.policy.agent_clis ?? null])));
    if (!exactBuild && choices.size > 1)
      throw new KitchenError('E_DECL', 'this commit has multiple retained CLI selections; use update --to <build-id>',
        { retained_build_ids: candidates.map(release => release.id) });
    const rollback = exactBuild ?? candidates.find(release => release.id === deployed.id) ?? candidates[0];
    git = await openTemplateGit(layer.tools.git, layer.extends.source, rollback?.policy.template?.commit ?? options.to, uid, options.fetchSeams, options.bundle);
    const entry = git.entry('template.yaml', TEMPLATE_LIMIT), manifest = await git.manifest(entry);
    const checkout = { git, entry, manifest };
    target = { source: layer.extends.source, commit: git.commit, sha256: sha256(manifest) };
    const sameTemplate = sameRef(previous, target);
    let targetTemplate: ReturnType<typeof readTemplateDeclaration>, authored: ReturnType<typeof readTemplateDeclaration>;
    try { targetTemplate = templateFor(layer.settings, authored = readTemplateDeclaration(utf8.decode(manifest))); }
    catch (error) { declarationFailure(error, 'template: template.yaml is not UTF-8'); }
    if (isNpmHost(targetTemplate.pins.host)) throw new KitchenError('E_CONTRACT', 'this agent was set up by an earlier release, in another way than this one does it, so it cannot go over to it. It stays as it is and goes on running. The install command of this release sets up a new agent beside it');
    const answered = new Map<string, string>();
    let reencoded: string | undefined;
    // The way back to a template from before a setting: the agent goes without it, as it did then.
    const former = readStoredTemplate(utf8.decode(deployed.templateBytes)).parameters ?? {};
    if (!sameTemplate) newOnes = newChoices(former, targetTemplate);
    // Settings that took the place of others: the agent has in them what it had. An update that was cut off may have written them already.
    const had = { layer: layer.settings ?? {}, parameters: former, deployed: deployed.decl.settings ?? {}, same: sameTemplate,
      earlier: () => [...retainedReleases(layer.paths.root, uid, caller.host ?? realHost)].filter(release => release.policy.template?.source === previous?.source).map(release => release.decl.settings ?? {}),
      ...(!sameRef(layer.extends, previous) && { ahead: sameRef(layer.extends, target) ? 'target' as const : 'other' as const }) };
    const carried = carriedSettings(had, targetTemplate.parameters), dropped = droppedSettings(had, targetTemplate.parameters);
    const resettled = (doc: Document) => {
      const settings = (doc.settings ??= {}) as { [key: string]: string };
      for (const key of dropped) delete settings[key];
      for (const [key, value] of carried) settings[key] = value;
      if (!Object.keys(settings).length) delete doc.settings;
    };
    if (dropped.length || carried.size) {
      const raw = readDocument(original.bytes);
      resettled(raw);
      reencoded = JSON.stringify(raw, null, 2) + '\n';
      if (dropped.length) options.ui?.note('That template has no such setting, so it leaves agent.yaml: ' + dropped.join(', '));
    }
    if (!sameTemplate && targetTemplate.install) {
      step = 'declaration';
      const raw = readDocument(reencoded === undefined ? original.bytes : Buffer.from(reencoded));
      if (options.model !== undefined) setField(raw, 'agent.model', options.model);
      // Asked once, and never needed: a new agent has this on, and this one, which has no answer to it, would go on without.
      const offered = targetTemplate.install.prompts.filter(prompt => !prompt.required && offeredToExisting(prompt, raw, targetTemplate));
      // So is what the agent has done so far without anybody having been asked: whether it may go on doing it.
      const standing = targetTemplate.install.prompts.filter(prompt => !prompt.required && carried.has(prompt.key.slice(9)) && targetTemplate.parameters![prompt.key.slice(9)]!.from?.answer !== undefined);
      // What kind of agent it is was settled at its installation.
      const missing = targetTemplate.install.prompts.filter(prompt => prompt.required && prompt.key !== 'settings.' + authored.variants?.setting && !accepts(prompt, field(raw, prompt.key), targetTemplate));
      if (missing.length || offered.length || standing.length) {
        // A live update must keep the unit, paths, and child executables of
        // the installed instance. An upgrade is not a placement migration.
        const editable = (key: string) => key === 'agent.model' || key.startsWith('git.') || key.startsWith('settings.');
        const { ui } = options;
        if (missing.some(prompt => !editable(prompt.key))) throw requiredAnswers(missing.map(p => p.key));
        const kept = options.answers !== undefined && occupied(options.answers) ? answersFile(options.answers) : {};
        if (Object.keys(kept).some(key => ![...missing, ...offered, ...standing].some(prompt => prompt.key === key)))
          throw new KitchenError('E_DECL', '--answers contains a key that this update does not ask for');
        const open = missing.filter(prompt => !accepts(prompt, kept[prompt.key], targetTemplate));
        if (open.length) {
          if (ui?.inputUnavailable) throw terminalInputUnavailable('--answers');
          if (!ui?.interview) throw requiredAnswers(open.map(p => p.key), '; at a terminal, update with --interactive asks for them');
          ui.section('Answer required update questions');
          ui.note('Update template commit: ' + target.commit);
          ui.note('template.yaml SHA-256: ' + target.sha256);
        }
        for (const prompt of missing) {
          const answer = open.includes(prompt) ? await askAnswer(ui!.interview!, prompt, targetTemplate, ui!, defaultFor(prompt, raw, targetTemplate)) : kept[prompt.key] as string;
          if (answer === undefined || caller.scrubber.unsafe(answer)) throw requiredAnswers([prompt.key]);
          answered.set(prompt.key, answer);
          setField(raw, prompt.key, answer);
        }
        let asked = open.length > 0;
        for (const prompt of offered) {
          const given = accepts(prompt, kept[prompt.key], targetTemplate) ? kept[prompt.key] as string : undefined;
          if (given === undefined && !ui?.interview) {
            leftOff.push(briefly(prompt.label));
            continue;
          }
          if (given === undefined) {
            ui!.section('New: ' + prompt.label);
            if (prompt.help) ui!.note(prompt.help);
            asked = true;
          }
          const answer = given ?? (await ui!.interview!.confirm('Turn it on for this agent?', true) ? 'on' : 'off');
          answered.set(prompt.key, answer);
          setField(raw, prompt.key, answer);
        }
        for (const prompt of standing) {
          let answer = accepts(prompt, kept[prompt.key], targetTemplate) ? kept[prompt.key] as string : undefined;
          if (answer === undefined && !ui?.interview) continue;
          if (answer === undefined) {
            ui!.section('Now a choice of yours');
            const before = carried.get(prompt.key.slice(9))!;
            answer = await askAnswer(ui!.interview!, { ...prompt, required: true }, targetTemplate, ui!, before, false, 'So far it did: ' + before + '.') as string;
            asked = true;
          }
          answered.set(prompt.key, answer);
          setField(raw, prompt.key, answer);
        }
        if (asked && options.answers !== undefined) writeAtomic(options.answers, JSON.stringify(Object.fromEntries(answered)) + '\n');
        if (answered.size) reencoded = JSON.stringify(raw, null, 2) + '\n';
      }
    }
    step = 'declaration';
    const expected = { ...structuredClone(layer), extends: target };
    if (dropped.length || carried.size) resettled(expected as unknown as Document);
    for (const [key, value] of answered) setField(expected, key, value);
    if (!sameTemplate) goingOn = (targetTemplate.install?.prompts ?? []).filter(prompt => carried.has(prompt.key.slice(9)))
      .map(prompt => briefly(prompt.label) + (/[?:]$/u.test(briefly(prompt.label)) ? ' ' : ': ') + String(field(expected as unknown as Document, prompt.key)));
    const table = modelBindings(targetTemplate);
    const explicit = table !== undefined;
    const wasExplicit = !implicitBinding(previousBinding);
    const oldAgent = deployed.decl.agent;
    if (options.bundle && (options.model !== undefined || options.binding !== undefined || targetTemplate.pins.cook))
      throw new KitchenError('E_DECL', 'bundle update requires a prebuilt Host and keeps the deployed model and binding');
    const sameModel = options.model === undefined || options.model === oldAgent.model;
    const reversingAdoption = !explicit && oldAgent.legacy_storage === true && options.to !== null;
    if (!table && !reversingAdoption && (wasExplicit || options.binding !== undefined))
      throw new KitchenError('E_DECL', oldAgent.legacy_storage ? REVERSE_ADOPTION_HINT
        : 'this template has no model table; add one or reinstall');
    if (options.model === undefined && (explicit || wasExplicit) &&
        ((layer.agent?.binding && layer.agent.binding !== previousBinding &&
          !(oldAgent.legacy_storage && implicitBinding(layer.agent.binding))) ||
         (layer.agent?.model && layer.agent.model !== oldAgent.model)))
      throw new KitchenError('E_DECL', 'keep the deployed binding/model or use stopped update --model explicitly');
    if (options.model !== undefined || explicit || options.bundle) setField(expected, 'agent.model', options.model ?? oldAgent.model);
    if (expected.agent) {
      const { binding: _binding, legacy_storage: _storage, auth, ...editable } = expected.agent;
      expected.agent = { ...editable, ...(!table && auth && { auth }) };
    }
    const adopting = !!table && !wasExplicit && sameModel;
    const relabeling = adopting || reversingAdoption;
    let route;
    try {
      const prior = relabeling ? selectAgent({ model: oldAgent.model, binding: previousBinding,
        ...(oldAgent.auth && { auth: oldAgent.auth }) }, readStoredTemplate(utf8.decode(deployed.templateBytes))) : undefined;
      if (table && adopting) {
        const eligible: string[] = [], rejected: string[] = [];
        if (options.binding && !Object.hasOwn(table, options.binding))
          throw new KitchenError('E_DECL', 'unknown binding ' + options.binding + '; allowed: ' + Object.keys(table).join(', '));
        for (const [id, entry] of Object.entries(table)) {
          if (options.binding && options.binding !== id) continue;
          const mismatch = adoptionMismatches(deployed.decl, prior!, { ...entry, agent: entry },
            entry.models.some(m => matchesModel(m, oldAgent.model)));
          if (mismatch.length) rejected.push(id + ': ' + mismatch.join(', '));
          else eligible.push(id);
        }
        if (!eligible.length)
          throw new KitchenError('E_DECL', 'no binding can adopt ' + previousBinding + ' with the deployed model; mismatches: ' + rejected.join('; '));
        const id = eligible.length === 1 ? eligible[0]! : await chooseBindingId(new AmbiguousBinding(eligible,
          'several bindings can adopt ' + previousBinding + ': ' + eligible.join(', ') + '; use update --binding <id>'), targetTemplate, options.ui);
        setField(expected, 'agent.binding', id);
      } else if (reversingAdoption) {
        const historical = rollback && implicitBinding(chosenBinding(rollback.decl.agent)) ? rollback.decl.agent : undefined;
        const model = options.model ?? exactBuild?.decl.agent.model ?? oldAgent.model;
        // A retained release identifies the implicit auth choice. Otherwise a legacy
        // subscription template can supply the API-key alternative for a responses route.
        const auth = historical ? historical.auth : oldAgent.provider === 'openai-responses' &&
          'provider' in targetTemplate.agent && offersCodexLogin({ agent: targetTemplate.agent }) ? 'api-key' : undefined;
        expected.agent = { model, ...(auth && { auth }), ...(options.binding && { binding: options.binding }) };
      } else if (options.binding !== undefined || (table && wasExplicit && sameModel)) {
        setField(expected, 'agent.binding', options.binding ?? previousBinding);
      }
      route = await chooseBinding(validateInstanceDeclaration(expected).agent, targetTemplate, options.ui);
      if (reversingAdoption) {
        const mismatch = adoptionMismatches(deployed.decl, prior!, route, route.agent.model === oldAgent.model &&
          (!exactBuild || exactBuild.decl.agent.model === route.agent.model));
        if (mismatch.length)
          throw new KitchenError('E_DECL', 'cannot reverse adoption to ' + route.agent.binding + '; mismatches: ' +
            mismatch.join(', ') + '. ' + REVERSE_ADOPTION_HINT);
      }
    } catch (error) {
      if (!adopting && error instanceof AmbiguousBinding)
        throw new KitchenError('E_DECL', error.message + '; use update --binding <id>');
      declarationFailure(error, 'invalid update declaration');
    }
    targetBinding = route.agent.binding;
    if (options.bundle && (targetBinding !== previousBinding || route.agent.model !== oldAgent.model || trackingNames(route).length))
      throw new KitchenError('E_DECL', 'bundle update requires the same model and binding and exact CLI pins');
    if (exactBuild && (chosenBinding(exactBuild.decl.agent) !== targetBinding || exactBuild.decl.agent.model !== route.agent.model))
      throw new KitchenError('E_DECL', 'the retained build uses another binding or model; select its exact model and binding with --model and --binding');
    setField(expected, 'agent.binding', targetBinding);
    if (explicit || options.model !== undefined) setField(expected, 'agent.model', route.agent.model);
    const storage = adopting || (previousBinding === targetBinding ? oldAgent.legacy_storage :
      rollback && chosenBinding(rollback.decl.agent) === targetBinding && rollback.decl.agent.legacy_storage);
    if (storage) expected.agent = { ...expected.agent, legacy_storage: true };
    if (previousBinding === targetBinding) {
      if (route.agent.provider !== oldAgent.provider || !same(slots(route.agent), slots(oldAgent)))
        throw new KitchenError('E_DECL', 'the deployed binding cannot change provider or credential slots in place; declare a new binding');
    } else if (!relabeling) {
      if (!explicit) throw new KitchenError('E_DECL', 'this template has no model table; add one or reinstall');
      if (options.model === undefined || route.agent.model === oldAgent.model)
        throw new KitchenError('E_DECL', 'a binding switch needs an explicit different --model and a declared target binding');
      bindingSwitch = { from: previousBinding, to: targetBinding };
      const approved = route.switch_from?.includes(previousBinding) ??
        (route.plugin !== undefined || deployed.decl.plugin !== undefined ||
         canonicalJson(route.profile ?? null) === canonicalJson(deployed.decl.profile ?? null));
      if (!approved) throw new KitchenError('E_DECL', 'binding switch ' + previousBinding + ' → ' + targetBinding +
        ' is not allowed by the target (different profile without a plugin, or excluded by switch_from)', { binding_switch: bindingSwitch });
    }
    const bindingAdoption = relabeling ? { from: previousBinding, to: targetBinding } : undefined;
    const track = trackingNames(route);
    // A retained build's CLI belongs only to that route.
    const retained = rollback && chosenBinding(rollback.decl.agent) === targetBinding ? rollback : undefined;
    if (track.length && options.to && !retained && !relabeling)
      throw new KitchenError('E_DECL', '--to cannot resolve latest; use a retained build ID or template commit with a frozen CLI pin of the selected binding');
    if (rollback && (!rollback.policy.template || !sameRef(rollback.policy.template, target)))
      throw new KitchenError('E_INPUT_DIGEST', 'rollback template does not match the retained release');
    const freshPins = !track.length ? {} : retained && !adopting ? frozenPins(route, retained.decl)
      : relabeling ? frozenPins(route, deployed.decl) : await resolveLatest(route, options.fetchSeams?.transport);
    delete expected.cli_pins;
    if (Object.keys(freshPins).length) expected.cli_pins = freshPins;
    const frozenChanged = canonicalJson(layer.cli_pins ?? null) !== canonicalJson(expected.cli_pins ?? null);
    let declaration: Declaration;
    try { declaration = resolveDeclarations(validateInstanceDeclaration(expected), authored); }
    catch (error) { declarationFailure(error, 'template: template.yaml is not UTF-8'); }
    if (!sameTemplate || options.model !== undefined) lowered = overModelLimit(expected as unknown as Document, targetTemplate);
    if (options.bundle) {
      // The new seed belongs to future fresh installs. Do not silently drop, add or retype a live resource.
      const resources = (d: Declaration) => Object.fromEntries(Object.entries(d.state ?? {}).map(([key, r]) => [key, r.kind]));
      if (!same(resources(deployed.decl), resources(declaration)))
        throw new KitchenError('E_DECL', 'bundle update requires the same state resources');
    }
    if (relabeling && (declaration.paths.secrets_file !== deployed.decl.paths.secrets_file ||
        codexHome(declaration) !== codexHome(deployed.decl)))
      throw new KitchenError('E_DECL', 'legacy binding adoption requires unchanged credential and Codex home paths');
    // The way back to a release from before it: that one would find a password in the keys that it does not know.
    if (deployed.decl.module_secrets && !targetTemplate.module_secrets) throw new KitchenError('E_DECL', 'that release has no Web UI for this agent, and the agent runs with one now. Turn it off first: run the install command of the release it is on, go through the questions and take the tick at Web UI away. Then go to the other release');
    summary = pinChanges(pinView(deployed.decl, { pin: previous, bytes: deployed.templateBytes }, true),
      pinView(declaration, { pin: target, bytes: manifest }));
    if (bindingSwitch) {
      const before = deployed.decl;
      const { codex: _previousCodex, ...beforeTools } = before.tools;
      const { codex: _targetCodex, ...targetTools } = declaration.tools;
      if (canonicalJson(beforeTools) !== canonicalJson(targetTools))
        throw new KitchenError('E_DECL', 'binding switch cannot change the managed unit’s tools');
      if (canonicalJson([before.home, before.user, before.name, before.paths.base, before.paths.root, before.paths.unit_dir,
        before.paths.data_dir, before.paths.state, before.paths.resources ?? {}, before.state ?? {}, before.agreed ?? {}]) !==
          canonicalJson([declaration.home, declaration.user, declaration.name, declaration.paths.base, declaration.paths.root, declaration.paths.unit_dir,
            declaration.paths.data_dir, declaration.paths.state, declaration.paths.resources ?? {}, declaration.state ?? {}, declaration.agreed ?? {}]))
        throw new KitchenError('E_DECL', 'binding switch must preserve the deployed state paths, resources and frozen agreements');
      if (before.paths.secrets_file === declaration.paths.secrets_file)
        throw new KitchenError('E_DECL', 'binding switch requires separate credential files');
    }
    cliDiff = CLI_NAMES.flatMap(name => {
      const before = deployed.decl.agent_clis?.[name]?.pin, after = declaration.agent_clis?.[name]?.pin;
      const from = before && 'version' in before ? before.version : 'none', to = after && 'version' in after ? after.version : 'none';
      return from !== to ? [name + ' ' + from + ' → ' + to] : [];
    });
    selected = retained?.policy.agent_clis;
    if (selected) {
      for (const name of CLI_NAMES) {
        if (selected[name]?.source === 'system') cliWarnings.push(name + ': rollback cannot restore a system CLI; it is outside connectome-kitchen control');
      }
      if (cliChecks(rollback!.decl, selected, uid).some(check => !check.ok &&
            CLI_NAMES.some(name => check.name === 'agent_cli.' + name && selected?.[name]?.source === 'system')))
        throw new KitchenError('E_CHECK', 'the historical system CLI has changed; rollback cannot restore it and will not switch builds');
    }
    const sameSystem = !!rollback || CLI_NAMES.every(name => {
      const policy = declaration.agent_clis?.[name];
      if (!policy || policy.source === 'pinned') return true;
      const proposed = systemCli(name, declaration, uid, policy.min_version), before = deployed.policy.agent_clis?.[name];
      return canonicalJson(proposed ?? null) === canonicalJson(before?.source === 'system' ? before : null) &&
        (policy.source !== 'system' || proposed !== undefined);
    });
    const agentChanged = canonicalJson({ ...deployed.decl.agent, binding: previousBinding }) !==
      canonicalJson({ ...declaration.agent, binding: targetBinding });
    const selectionChanged = (!!options.bundle || explicit || reversingAdoption || options.model !== undefined) &&
      canonicalJson(layer.agent ?? null) !== canonicalJson(expected.agent ?? null);
    const alreadyDeployed = sameTemplate && !agentChanged && !summary['agent_clis'] && sameSystem && (!rollback || rollback.id === deployed.id);
    if (alreadyDeployed) {
      step = 'fetch';
      const aligned = sameRef(layer.extends, target) && !frozenChanged && !selectionChanged;
      done({ status: 0, core: { bytes_verified: true, no_op: aligned } });
      if (aligned || options.planOnly) {
        step = 'declaration';
        assertDeclaration(original);
        return { status: 0, core: receipt() };
      }
    } else {
      step = 'transition';
      if (layer.paths.data_dir !== deployed.decl.paths.data_dir || layer.paths.state !== deployed.decl.paths.state ||
          !same(layer.paths.resources ?? {}, deployed.decl.paths.resources ?? {}))
        throw new KitchenError('E_DECL', 'update requires the deployed state and DATA_DIR paths');
    }
    step = 'declaration';
    if (frozenChanged || selectionChanged) {
      const doc = readDocument(reencoded === undefined ? original.bytes : Buffer.from(reencoded));
      if (selectionChanged) doc.agent = expected.agent!;
      delete doc.cli_pins;
      if (expected.cli_pins) doc.cli_pins = expected.cli_pins;
      reencoded = JSON.stringify(doc, null, 2) + '\n';
    }
    if (!selectionChanged && !layer.agent?.binding && expected.agent) {
      delete expected.agent.binding;
      if (!Object.keys(expected.agent).length) delete expected.agent;
    }
    const bytes = Buffer.from(sameRef(layer.extends, target) && reencoded === undefined
      ? utf8.decode(original.bytes) : rewriteTemplatePin(reencoded ?? utf8.decode(original.bytes), target));
    if (answered.size && caller.scrubber.unsafe(bytes.toString('utf8')))
      throw new KitchenError('E_DECL', 'the candidate declaration cannot be written safely');
    candidateBytes = bytes;
    const candidate = callerFromBytes(bytes, caller);
    // Only the pins (and the closed answers, and a setting that the target does not have) change semantically.
    if (canonicalJson(candidate.layer) !== canonicalJson(expected))
      throw new KitchenError('E_DECL', 'the candidate changes more than the template pin and collected answers');
    const publishDeclaration = () => {
      enter('declaration');
      if (reencoded !== undefined && options.ui) noteJsonRewrite(options.ui, original.bytes);
      if (bytes.equals(original.bytes)) {
        assertDeclaration(original);
        location = 'target';
        done({ status: 0, core: { changed: false } });
        return original;
      }
      const published = replaceDeclaration(original, bytes, layer.tools.bun);
      edited = published;
      location = 'target';
      changes.push(alreadyDeployed ? 'declaration realigned to the deployed release' : 'declaration pinned to target');
      if (answered.size) changes.push('declaration answers applied');
      if (dropped.length) changes.push('declaration settings removed: ' + dropped.join(', '));
      syncDeclarationDirectory(original.file);
      done({ status: 0, core: { changed: true, ...(alreadyDeployed ? { realigned: true } : {}) } });
      return published;
    };
    if (alreadyDeployed) {
      publishDeclaration();
      return { status: 0, core: receipt() };
    }

    // Keep the ordinary release identity (inputs.dir is the live one, even in the preview).
    const ctx: Context = { ...candidate, decl: declaration, ...(selected && { agentClis: selected }),
      ...(bindingAdoption && { bindingAdoption }), template: { pin: target, bytes: manifest } };
    let choice: LoginChoice | undefined;
    if (bindingSwitch) {
      step = 'transition';
      for (const [side, plugin] of [['deployed', deployed.decl.plugin], ['target', declaration.plugin]] as const) {
        if (plugin && !plugin.capabilities.includes('switch_preflight'))
          throw new KitchenError('E_DECL', side + ' plugin does not declare switch_preflight; this binding switch is unsupported');
      }
      // A preview shows the proposed switch without opening state under the new route.
      if (options.planOnly) {
        done({ status: 0, core: { binding_switch: bindingSwitch, stopped_verify_required: true, changed: false } });
        assertDeclaration(original);
        return { status: 0, core: receipt() };
      }
      options.ui?.note('Binding switch: ' + JSON.stringify({ model: summary.model, route: summary.route }));
      ctx.bindingSwitch = { pair: bindingSwitch, recheck: stoppedBindingGuard(ctx, deployed) };
    }
    const toProfile = profileOf(declaration), fromProfile = deployed.policy.profile;
    const hookNeedsInputs = (bindingSwitch || fromProfile.id === toProfile.id) && fromProfile.sha256 !== toProfile.sha256 &&
      (toProfile.id === null || fromProfile.id !== toProfile.id || fromProfile.version !== toProfile.version) &&
      // An opted-in target has no pair gate (its Host admission decides), so no upgrade hook is run.
      declaration.launch !== 'stable' && declaration.plugin?.capabilities.includes('check');
    let previewStore: string | undefined;
    if (options.planOnly || hookNeedsInputs || (bindingSwitch && declaration.plugin)) {
      step = 'fetch';
      scratch = fs.mkdtempSync(path.join(layer.home, '.kitchen-update-'));
      previewStore = path.join(scratch, 'inputs');
      const preview = await fetchInputs({ ...candidate, changes: [] }, { scratch_not_owned: [], template: null },
        () => { throw new Error('a preview has no fetch checkpoint'); },
        // The write-phase fetch seam is reserved for the real store; transport/Git use the same boundary.
        { ...(options.fetchSeams?.transport ? { transport: options.fetchSeams.transport } : {}) },
        { checkout, preview: { store: previewStore, transitionOnly: !options.planOnly } });
      if (preview.status !== 0) done(preview);
    }

    enter('transition');
    let preflight = {};
    if (bindingSwitch) {
      ctx.bindingSwitch!.recheck();
      requireExistingState(ctx);
      preflight = switchPreflight(ctx, deployed, previewStore);
    }
    const compatibility = updateTransition(ctx, deployed, hookNeedsInputs ? previewStore : undefined);
    if (!bindingSwitch) requireExistingState(ctx);
    done({ status: 0, core: { ...compatibility, ...preflight } });
    if (options.planOnly) {
      steps.fetch = { status: 0, core: { bytes_verified: true, preview: true, changed: false } };
      enter('plan');
      let result: Outcome;
      try { result = await plan(ctx, previewStore); }
      catch (error) {
        result = reportError(error);
        Object.assign(result.core, cliSkipReceipt(ctx));
      }
      diffSelection(ctx.agentClis);
      done(result);
      step = 'declaration';
      assertDeclaration(original);
      return { status: 0, core: receipt() };
    }

    if (bindingSwitch) {
      enter('credentials');
      ctx.bindingSwitch!.recheck();
      const file = declaration.paths.secrets_file;
      const names = secretNames(declaration), made = madeSecretNames(declaration), multiline = fileSecretNames(declaration), rules = secretValueRules(declaration);
      const ui = options.ui;
      if (file === original.file) throw new KitchenError('E_DECL', 'the secrets file cannot name the declaration');
      requireAncestors(file, uid, caller.host ?? realHost);
      const asked = names.filter(name => !made.includes(name));
      if (!options.descriptor && !ui?.interview && asked.length)
        throw new KitchenError('E_SECRETS', 'a binding switch needs fresh credentials for ' + asked.join(', ') + '; use --secrets-fd or --interactive');
      if (offersCodexLogin(declaration)) {
        if (!ui?.interview) throw new KitchenError('E_SECRETS', 'switching to a local Codex binding requires --interactive login');
        const login = await chooseCodexAuth(ui);
        if (login.method === 'api-key') throw new Error('unavailable login choice');
        choice = login;
      }
      const creds = await collectSecrets(file, uid, names, { ...(ui && { ui }), scrubber: caller.scrubber, multiline, made, rules, running: () => deployedSecrets(layer.paths.root, uid, made, []),
        ...(options.descriptor && { descriptor: options.descriptor }) }, true);
      if (!('content' in creds)) throw new Error('binding switch must collect fresh credentials');
      if (caller.scrubber.unsafe(bytes.toString('utf8')))
        throw new KitchenError('E_DECL', 'the candidate declaration cannot be written safely');
      assertDeclaration(original);
      ctx.bindingSwitch!.recheck();
      safeDirectory(path.dirname(file), uid, true);
      if (occupied(file)) {
        if (readKitchenSecrets(file, uid, names, caller.scrubber, multiline, rules).values === 'invalid')
          throw new KitchenError('E_SECRETS', 'the target binding credential file is not a usable private file; relocate it before retrying');
        replaceDeclaration(snapshotDeclaration(file), Buffer.from(creds.content), layer.tools.bun);
      } else if (!publishNewFile(file, creds.content, '.kitchen-secrets-', layer.tools.bun)) {
        throw new KitchenError('E_SECRETS', 'a target credential file appeared; retry');
      }
      changes.push('fresh credential source for binding ' + targetBinding);
      syncDeclarationDirectory(file);
      done({ status: 0, core: { binding: targetBinding, changed: true } });
    }
    // What the connectors that are on drive, in the versions of the target: gone for before anything of the agent is touched.
    const programs = connectorProgramNeed(declaration), lacking = programs && checkPrerequisites(programs).find(found => found.state !== 'ok');
    if (programs && lacking) {
      step = 'fetch';
      if (options.ui?.interview) await ensurePrerequisites(programs, options.ui);
      else throw withInstallCommands(new KitchenError('E_HOST_PREREQ', lacking.detail), programs);
    }
    options.ui?.interview?.close();

    const published = publishDeclaration();

    enter('fetch');
    const fetchFacts: FetchFacts = { scratch_not_owned: [], template: null };
    candidate.changes = [];
    let fetched: Outcome;
    try {
      fetched = await fetchInputs(candidate, fetchFacts, () => fetchCheckpoint(candidate, fetchFacts), options.fetchSeams, { checkout });
    } catch (error) { fetched = fetchError(error); }
    Object.assign(fetched.core, { changed: candidate.changes.length > 0, changes: candidate.changes,
      template: fetchFacts.template, scratch_not_owned: fetchFacts.scratch_not_owned });
    changes.push(...candidate.changes);
    if (fetchFacts.receiptPath) {
      try {
        const line = receiptLine('fetch', candidate.declSha256, fetched);
        if (caller.scrubber.unsafe(line)) throw new Error('unsafe receipt');
        writeAtomic(fetchFacts.receiptPath, line);
      } catch {
        fetched = { status: lateFailureStatus(fetched.status), core: { ...fetched.core, kept_receipt: 'checkpoint only',
          ...(fetched.status === 0 ? { error_code: 'E_RECEIPT', msg: 'the fetch receipt could not be completed' } : { receipt_error_code: 'E_RECEIPT' }) } };
      }
    }
    done(fetched);

    const operations = [
      ['plan', plan], ['prepare', (v: Context) => prepare(v, true)], ['verify', verify],
      ['start', (v: Context) => start(v, options.descriptor, activation)],
    ] as const;
    for (const [name, run] of operations) {
      if (name === 'start' && choice) {
        enter('login');
        ctx.bindingSwitch!.recheck();
        assertDeclaration(published);
        const loginContext = { ...ctx, changes: [] };
        try { done(await bindCodexLocked(loginContext, selected ?? {}, options.ui!, choice)); }
        finally { changes.push(...loginContext.changes); }
      }
      enter(name);
      ctx.bindingSwitch?.recheck();
      // A new invocation would resolve the verified store afresh and keep its own effects.
      assertDeclaration(published);
      const context = resolveCaller({ ...candidate, changes: [], ...(ctx.bindingSwitch && { bindingSwitch: ctx.bindingSwitch }), ...(bindingAdoption && { bindingAdoption }), ...(selected && { agentClis: selected }),
        ...(cliSystemSkips && { cliSystemSkips }) });
      let result: Outcome;
      try {
        result = await run(context);
        selected = context.agentClis;
        cliSystemSkips = context.cliSystemSkips;
        if (name === 'plan') diffSelection(selected);
      } catch (error) {
        result = reportError(error);
        if (name === 'plan' || name === 'prepare') Object.assign(result.core, cliSkipReceipt(context));
      }
      changes.push(...context.changes);
      Object.assign(result.core, { changed: context.changes.length > 0, changes: context.changes,
        binding: chosenBinding(context.decl.agent), ...(context.release ? { profile: context.release.policy.profile, policy_sha256: context.release.sha256 } : {}) });
      done(result);
    }
    step = 'declaration';
    assertDeclaration(published);
  } catch (error) {
    if (!failure) {
      failed = step;
      failure = step === 'fetch' ? fetchError(error) : reportError(error);
      steps[step] = failure;
    }
    if (edited && (activation.state === 'not_started' || activation.state === 'rolled_back')) {
      try {
        enter('restore');
        replaceDeclaration(edited, original.bytes, layer.tools.bun);
        location = 'original';
        changes.push('original declaration restored');
        syncDeclarationDirectory(original.file);
        steps.restore = { status: 0, core: { changed: true } };
      } catch (restore) {
        steps.restore = reportError(restore);
        // Do not mask the step that failed, or overwrite someone's later edit.
      }
    }
    try {
      const bytes = snapshotDeclaration(original.file).bytes;
      location = bytes.equals(original.bytes) ? 'original' : candidateBytes && bytes.equals(candidateBytes) ? 'target' : 'other';
      if (location === 'target' && !edited && step === 'declaration')
        changes.push('target declaration present after unconfirmed publication');
    } catch { location = 'other'; }
  } finally {
    options.ui?.interview?.close();
    try { git?.close(); } catch { /* private scratch cleanup cannot mask the lifecycle outcome */ }
    try { if (scratch) fs.rmSync(scratch, { recursive: true, force: true }); }
    catch { /* private scratch cleanup cannot mask the lifecycle outcome */ }
    finally { if (lock !== undefined) fs.closeSync(lock); }
  }
  return failure ? { status: failure.status, core: { ...failure.core, ...receipt() } } : { status: 0, core: receipt() };
}

function fetchError(error: unknown): Outcome {
  const result = reportError(error);
  if (result.status === 1 && result.core['error_code'] === 'E_TEMPLATE') result.core['error_code'] = 'E_FETCH';
  return result;
}
