import { MATERIALIZER, checkPrebuiltRecipe, hostBun, runtimePin, stageHost, verifyHost } from './prebuilt.js';
import { accountInfo } from '../io/account.js';
import { serviceChat } from './service-chat.js';
/**
 * Kitchen: `plan | prepare | verify | start | readback` for one declaration, on the engine's
 * `dispatch` (src/engine.ts). See docs/kitchen-cli.md for the implemented contract.
 *
 * Each op returns a `core` for the receipt and an exit status: 0 done (verify/readback: all green), 1 refused or failed,
 * 2 unusable invocation or declaration, 3 a check ran and is not green (nothing was changed).
 */
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { adapterContract, COOK_COMMIT } from '../cook.js';
import { verifyStandaloneRuntime } from '../standalone-stdio.js';
import { ActivationFailed, DeployError, Deployment, freshOutcome, LAUNCH_REFUSALS, releaseSecretFiles, SecretFileRefused, stableRoot, cook_argv, check_external_command, check_external_data_arg, external_paths, make_directory } from '../deploy.js';
import { SafeError } from '../errors.js';
import * as cookFailure from '../cook-failure.js';
import { HEAP_FLAG, heapRefusal } from '../pylike/tarfile.js';
import { checkPrerequisites, connectorNodeNeed, connectorProgramNeed } from './prerequisites.js';
import { bunCheck, pythonCheck, runtimeAccepted, runtimeCheck, runtimeCheckName, systemBunPath } from './system-tools.js';
import { item } from '../pylike/py.js';
import type { ActivationCheck, Run, RunOptions } from '../deploy.js';
import type { RetireOptions } from '../retire.js';
import { run as engineRun } from '../deploy.js';
import { cook_words, dispatch, type EngineOptions } from '../engine.js';
import { isComing, isStopped, RELEASE_PROPERTIES, releaseLinkMatches, showsRelease, showUnit, showUnitProperties } from '../io/unit-state.js';
import { installed, requireShared } from './shared-store.js';
import { realHost } from '../io/host.js';
import type { Host } from '../io/host.js';
import { canonical, dict } from '../pylike/pydump.js';
import { loads } from '../pylike/pyjson.js';
import type { PyDict, PyValue } from '../pylike/py.js';
import { cliChecks, codexHome, provisionAgentClis, resolveAgentClis, type CliFacts, type CliSystemSkips } from './agent-cli.js';
import { DeclError, chosenBinding, isGitHost, isNpmHost, isSystemEngine, directSecretNames, fileSecretNames, implicitBinding, secretValueRules, offersCodexLogin, readCallerDeclaration, readTemplateDeclaration, resolveDeclarations, resourcePath, secretFiles, secretNames, unitName } from './decl.js';
import type { Declaration } from './decl.js';
import { KitchenError, REVERSE_ADOPTION_HINT } from './errors.js';
import { releaseSecretsLeft, removeOwnedBuildEnvironment, sweepBuildEnvironments } from './owned-build.js';
import { observationView } from './observation.js';
import { isAccountHome } from './process.js';
import { CLI_PATH, guardArgv, kitchenEntry, type GuardMode } from './guard.js';
import { boundary, type RunPermit } from './run-boundary.js';
import { readSecretEnvironment } from '../io/secret-environment.js';
import { activationSecrets, readKitchenSecrets, SecretScrubber } from './secrets.js';
import type { SecretFile, ValidSecretFile } from './secrets.js';
import { checkInputs, inputPath, inputView, readRecipeObject, readPluginObject, readTemplateObject,
  requireInputs, templateView, type VerifiedTemplate } from './inputs.js';
import { git, checkStore, journaledScratch, occupied, prepareState, recoverScratch, renameNoReplace, requireAncestors,
  inUse, stateChecks, stateTargets, statePreflight, readbackResources, writePrivate, treeInventory, snapshot, copyIsPrivate, type Check, type StateSeams } from './state.js';
import { credential_shaped } from '../lock.js';
import { lockFd, lockTool, MAC } from '../io/platform.js';
import { inspectCommand, loggedIn, unitDirectory } from '../io/launchd.js';
import { backupChecks, renewBackups } from './backup.js';
import { lostConversation, withLost, type Ran } from './conversation.js';
import { adoptionPending } from './adopt-record.js';
import { MAC_TMPDIR } from './process.js';
import { refusalWords, runHostAdmission, runtimeRecipePath } from './host-admission.js';
import { checkHostRepository, ensureHostRepository, hostRepoPath, hostRepositoryCheck, plannedHostGit } from './host-git.js';
import type { HostGitSeams } from './host-git.js';
import type { HostAdmissionRequest, HostAdmissionSchema, HostAdmissionVerdict } from './host-admission.js';
import { ADMITTED, COOK_RUN_ARGS, formerUnitText, HOLD, LAUNCHED, launcherText, unitText, type StableLaunch } from '../stable-launch.js';
import { parseJson, UNSAFE_INTEGER } from './yaml.js';
import type { Json } from './yaml.js';
import { canonicalJson, isObj, pruneConnectors, renderRecipe, sha256, type Obj } from './recipe.js';
import { existingRecipe, existingRelease, locatorMatches, locatorPath, openedBytes, profileOf, publishLocator, publishRecipe, publishRelease,
  BindingRecordMismatch, DeployedHomeMismatch, retainedReleases, readCurrentRelease, readReleasePlugin, recipePath, releasePolicy, RECIPE_LIMIT, RELEASE_RECORD_LIMIT, type ReleasePolicy } from './release.js';

import { PLUGIN_LIMIT, PROTOCOL, pluginFailure, runPlugin, templateChecks } from './plugin.js';
import type { BindingSwitch, CheckRequest, ReadFields, MilestoneResult, StateResult, Failure, Request } from './plugin.js';

export const OPS = ['fetch', 'plan', 'prepare', 'verify', 'start', 'readback', 'remove', 'update'] as const;
export type Op = typeof OPS[number];

// The systemd user manager's default PATH, modelled for template checks.
const UNIT_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
const STATE_LOCK = '.state-lock';
export const DECL_LIMIT = 1 << 20;

export interface Outcome { core: Record<string, unknown>; status: number; meta?: Record<string, unknown>; }

function sha256File(file: string): string {
  const hash = createHash('sha256'), fd = fs.openSync(file, 'r'), buffer = Buffer.alloc(1 << 20);
  try { for (let read; (read = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0;) hash.update(buffer.subarray(0, read)); } finally { fs.closeSync(fd); }
  return hash.digest('hex');
}
const plain = (value: PyValue): unknown => JSON.parse(canonical(value));
const executable = (file: string): boolean => { try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); } catch { return false; } };

// ---------------------------------------------------------------------------------------------------------------------
// The declaration and the account

export interface Context {
  decl: Declaration;
  declSha256: string;
  template?: VerifiedTemplate;
  /** The policy is calculated once for this operation and shared by the two engine naming routes. */
  release?: ReleasePolicy;
  agentClis?: CliFacts;
  /** Set only by stopped update, after its binding and state-identity gates. */
  bindingSwitch?: { pair: BindingSwitch; recheck: () => void };
  /** Only update may authorize relabeling between an implicit route and an equal declared binding. */
  bindingAdoption?: BindingSwitch;
  cliSystemSkips?: CliSystemSkips;
  uid: number;
  /** What this op has changed so far, in order: a failure reports it (`changed`, `changes`), nothing is hidden. */
  changes: string[];
  scrubber: SecretScrubber;
  /** Test-only request observation and post-read boundary; never set by the CLI. */
  secretSeams?: { engineRequest?(body: PyDict): void; afterRead?(): void };
  unit: string;
  /** Where kitchen keeps its own files: the lock, receipts, the memory marker, the service-manager log. */
  keep: string;
  /**
   * In-process tests only (test/unit/kitchen-*.test.js): the adapter started in place of this install's own, as the
   * deploy corpus does (test/corpus/adapter_seam.mjs). Not reachable from the CLI. It is no part of the build's name.
   */
  adapter?: readonly string[];
  /** In-process tests only: the engine's host model, as test/kitchen/driver.mjs hands it in. Default: the host. */
  host?: Host;
  /** Test-only prepare transaction boundaries; never set by CLI or environment. */
  stateSeams?: StateSeams;
  /** In-process tests only: a local fixture repository in place of the Git-form Host's https source. Never set by the CLI. */
  hostGitSeams?: HostGitSeams;
  retireCheckpoint?: NonNullable<RetireOptions['checkpoint']>;
  /**
   * The engine's `stable_launch` option for this op, once `stableLaunchOf` has resolved the declaration's
   * `launch: stable` opt-in (undefined: not yet; null: off). Every engine call of the op passes it.
   */
  stable?: StableLaunch | null;
}

export type Caller = Omit<Context, 'decl' | 'release' | 'template'> & { layer: ReturnType<typeof readCallerDeclaration> };
export type OpOptions = Pick<Context, 'adapter' | 'host' | 'stateSeams' | 'secretSeams' | 'retireCheckpoint' | 'hostGitSeams'> & { scrubber?: SecretScrubber };

export function declarationFailure(error: unknown, utf8: string, extra: Record<string, unknown> = {}): never {
  if (error instanceof DeclError) {
    // A wrong-layer key is a known schema word and can be named. An arbitrary unknown key
    // (even one not recognized by the credential scan) is not safe to echo in a receipt.
    const detail = error.detail === 'key is not allowed'
      ? (error.layer ?? 'resolved') + ': an unknown key (the schema is closed)' : error.message;
    throw new KitchenError('E_DECL', detail, { ...extra, ...(error.detail.startsWith('slice-1 cutover') ? { cutover: true } : {}) });
  }
  if (error instanceof TypeError) throw new KitchenError('E_DECL', utf8, extra);
  throw error;
}

/**
 * Locate the agent without needing the template object. Deployed-only paths can stop here. `retiring` (`connectome remove`
 * only) reads a declaration that names a stable-unit unset name, so a deployment that already holds one can be retired.
 */
export function loadCaller(declPath: string, options: OpOptions = {}, retiring = false): Caller {
  if (!path.isAbsolute(declPath)) throw new KitchenError('E_CONTRACT', '--decl must be an absolute path');
  let bytes: Buffer;
  try {
    const info = fs.statSync(declPath);
    if (!info.isFile() || info.size > DECL_LIMIT) throw new Error('size');
    bytes = fs.readFileSync(declPath);
  } catch { throw new KitchenError('E_DECL', 'the declaration cannot be read as a file of at most 1 MiB'); }
  return callerFromBytes(bytes, options, retiring);
}

export function callerFromBytes(bytes: Buffer, options: OpOptions = {}, retiring = false): Caller {
  let layer: Caller['layer'];
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    layer = readCallerDeclaration(text, { retiring });
  } catch (error) { declarationFailure(error, 'the declaration is not UTF-8'); }
  const uid = process.geteuid!();
  if (uid === 0) throw new KitchenError('E_HOST_PREREQ', 'kitchen never runs as root: run it as the agent\'s own account');
  if (!('extends' in layer) && !layer.pins.cook && !retiring)
    throw new KitchenError('E_DECL', 'a prebuilt Host requires an instance pinned to a bundle release');
  if (accountInfo().username !== layer.user) throw new KitchenError('E_DECL', 'user is not the account kitchen runs as');
  if (!isAccountHome(layer.home))
    throw new KitchenError('E_DECL', 'home must be the account home or a private subtree of it');
  const keep = path.join(layer.paths.root, 'kitchen');
  // O1: never take a lock, open a log or keep a receipt on a slice-1 root.
  requireAncestors(path.join(keep, '.path-check'), uid, realHost);
  if (occupied(path.join(keep, 'memory.json')) || occupied(path.join(keep, '.lock')) ||
    (!occupied(path.join(keep, STATE_LOCK)) && (occupied(path.join(layer.paths.root, 'current'))
      || occupied(path.join(layer.paths.root, 'builds')) || occupied(path.join(keep, 'unit-decl')))))
    throw new KitchenError('E_DECL', 'slice-1 or unrecognized root: retire it using the slice-1 procedure when ready and deploy at a fresh root', { cutover: true });
  return { ...options, layer, declSha256: sha256(bytes), uid, unit: unitName(layer), keep, changes: [], scrubber: options.scrubber ?? new SecretScrubber() };
}

export function resolveCaller({ layer, ...base }: Caller): Context {
  if (!('extends' in layer)) return { ...base, decl: layer };
  const template = readTemplateObject(layer, layer.extends, base.uid);
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(template.bytes);
    const decl = resolveDeclarations(layer, readTemplateDeclaration(text));
    return { ...base, decl, template };
  } catch (error) {
    declarationFailure(error, 'template: template.yaml is not UTF-8', { template: templateView(template.pin) });
  }
}

export const load = (declPath: string): Context => resolveCaller(loadCaller(declPath));

export const gitUsage = (decl: Declaration) => decl.git
  ? { git: Object.values(decl.state ?? {}).some(entry => entry.kind === 'git') ? 'used' : 'unused' } : {};

// ---------------------------------------------------------------------------------------------------------------------
// Inputs, the recipe and the host

export interface RecipeFacts {
  bytes: Buffer;
  sha256: string;
  externals: Record<string, string[]>;
  /**
   * The recipe names fleet child recipes, which Cook walks and Kitchen does not, and some delivered name is not one
   * the parent recipe alone makes Cook list: Kitchen declares nothing for it (cookRequirements), so only a child recipe
   * can; if none does, Cook's lock omits it and the engine refuses the build (prepare explains that refusal).
   */
  /** The delivered names Kitchen leaves to a walked child recipe to declare (empty unless Cook walks children). */
  childTreeUndeclared: string[];
}

export function checkRecipe(decl: Declaration): RecipeFacts {
  const bytes = readRecipeObject(decl, RECIPE_LIMIT);
  if (sha256(bytes) !== decl.agent.recipe.sha256) throw new KitchenError('E_INPUT_DIGEST', 'agent.recipe is not the pinned bytes');
  const recipe = parseRecipe(bytes);
  renderRecipe(recipe, decl);
  const operator = recipe.requirements;
  if (!(operator === undefined || (isObj(operator) && Object.keys(operator).length === 0)))
    throw new KitchenError('E_RECIPE', 'the recipe must not declare secret requirements; declare environment names in agent.secrets');
  // Only the effective copy (parsed from the pinned bytes above) gains entries, and only when Cook walks no recipe but
  // this one (cookRequirements): the block above is empty, so no entry Cook merges with is replaced or shadowed.
  const added = decl.pins.cook ? cookRequirements(decl, recipe) : {};
  if (Object.keys(added).length) recipe.requirements = { ...((operator ?? {}) as Obj), ...added };
  const effective = Buffer.from(canonicalJson(recipe));
  if (effective.length > RECIPE_LIMIT) throw new KitchenError('E_RECIPE', 'the effective recipe exceeds the size limit');
  return effectiveFacts(decl, recipe, effective, sha256(effective));
}

/**
 * The recipe is strict JSON that admits any finite number (agent options such as a temperature are fractions); every
 * other Kitchen document stays integer-only. The pin is checked over the original bytes before this runs. The effective
 * recipe is re-serialized from the parsed value, so a number keeps its value but takes the canonical spelling: `1.250`
 * is written `1.25`, `1e-3` `0.001`, an integral value written with a fraction or an exponent (`1.0`, `2e3`) as
 * the integer (`1`, `2000`), and `-0` as `0`. An integral value beyond ±(2^53−1) is refused however it is spelled
 * (`1e20`), so the effective recipe always reads back with the same values.
 */
function parseRecipe(bytes: Buffer): Obj {
  let recipe: Json;
  try { recipe = parseJson(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes), { numbers: 'finite' }); }
  catch (error) {
    // Only this fixed reason is shown: other parse messages may quote the recipe's own keys.
    const detail = error instanceof Error && error.message === UNSAFE_INTEGER ? ': ' + UNSAFE_INTEGER : '';
    throw new KitchenError('E_RECIPE', 'the recipe is not strict JSON' + detail);
  }
  if (!isObj(recipe)) throw new KitchenError('E_RECIPE', 'the recipe must be a JSON object');
  return recipe;
}

/** The content rules apply even to a pinned recipe whose binding slots have not been rendered. */
export function validatePinnedRecipe(bytes: Buffer, decl?: Declaration): void {
  const recipe = parseRecipe(bytes);
  if (decl) pruneConnectors(recipe, decl);
  scanRecipe(recipe, decl ? recipeReferences(decl) : new Map());
}

/**
 * The only recipe members that may hold a credential-named name and a `${NAME}` placeholder, each with the one exact
 * value it may hold: a declared file binding's env entry of its own server (the engine puts the file's path in that
 * name), a declared websocket server's token, and a Host module's password (the engine puts the secret in that name).
 * Keyed by member path.
 */
type RecipeReferences = ReadonlyMap<string, string>;
// JSON of the segment list: one encoding per path, whatever a key holds (the strict reader admits an escaped NUL in a
// key, so a delimiter-joined string could make two different member paths equal).
const memberPath = (parts: readonly string[]): string => JSON.stringify(parts);
const TOKEN_TRANSPORT = 'tokenTransport';
function recipeReferences(decl: Declaration): RecipeReferences {
  const allowed = new Map<string, string>();
  for (const [server, entry] of Object.entries(decl.connector_secrets ?? {})) {
    for (const { env } of entry.files ?? []) allowed.set(memberPath(['mcpServers', server, 'env', env]), '${' + env + '}');
    if (entry.token !== undefined) {
      allowed.set(memberPath(['mcpServers', server, 'token']), '${' + entry.token + '}');
      // Not a credential: the delivery mode of the token, which must be 'header' (effectiveFacts).
      allowed.set(memberPath(['mcpServers', server, TOKEN_TRANSPORT]), 'header');
    }
  }
  for (const [module, { password }] of Object.entries(decl.module_secrets ?? {}))
    allowed.set(memberPath(['modules', module, 'basicAuth', 'password']), '${' + password + '}');
  return allowed;
}

function scanRecipe(r: Obj, references: RecipeReferences): void {
  const need = (condition: boolean, message: string): void => { if (!condition) throw new KitchenError('E_RECIPE', message); };
  // Reject token-, key-, secret- or password-named bindings and credential-shaped strings
  // anywhere. Nothing of the recipe is quoted back: neither a name nor a value nor a pointer.
  // A declared connector reference (above) is the one exception, and only with its exact value; a token server's
  // tokenTransport is checked by effectiveFacts instead.
  const scan = (value: Json, at: readonly string[]): void => {
    const parentKey = at.length ? at[at.length - 1]! : null;
    if (typeof value === 'string') {
      need(!credential_shaped(value), 'the recipe holds a credential-shaped value: tokens never belong in a recipe');
      need(!value.includes('${') || references.get(memberPath(at)) === value, 'the recipe must be literal: no interpolation placeholders');
    }
    else if (Array.isArray(value)) value.forEach((entry, index) => scan(entry, [...at, String(index)]));
    else if (isObj(value)) for (const [key, entry] of Object.entries(value)) {
      need(!credential_shaped(key), 'the recipe holds a credential-shaped key');
      need(!key.includes('${'), 'the recipe must be literal: no interpolation placeholders');
      const declared = references.get(memberPath([...at, key]));
      if (declared !== undefined && entry === declared) { scan(entry, [...at, key]); continue; }
      if (parentKey !== null && ENV_MAPS.has(parentKey)) need(!sensitiveEnvName(key), 'the recipe binds an environment variable named as a credential (a token, key, secret or password); secrets never come through the recipe');
      // A token server's delivery mode with another value is refused by effectiveFacts, with its own value-free rule.
      else if (!(declared !== undefined && key === TOKEN_TRANSPORT))
        need(!(typeof entry === 'string' && entry !== '' && isSensitiveField(key)), 'the recipe sets a field named as a credential (a token, key, secret or password); secrets never come through the recipe');
      scan(entry, [...at, key]);
    }
  };
  scan(r, []);
}

/** A ws:// or wss:// url as the runtime parses it (WHATWG URL), with a host and no user information. */
function websocketUrl(text: string): boolean {
  if (!/^wss?:\/\/[^\s@/?#\\]+(?:[/?#][^\s\\]*)?$/u.test(text)) return false;
  let url: URL;
  try { url = new URL(text); } catch { return false; }
  return (url.protocol === 'ws:' || url.protocol === 'wss:') && url.hostname !== '' && url.username === '' && url.password === '';
}

/**
 * Cook 33ca463 lists in its lock's `credentials` only the names it finds itself (src/lockfile.ts:163-174
 * `credentialNames`): every `${NAME}` or `${NAME:-default}` in a string leaf of the recipe (src/env-collector.ts:34, the
 * Host's own pattern), the Anthropic pair for any agent provider but openai-codex (src/prompts.ts:28-42, :97-107), and
 * the `exposeAs` name of each `requirements` entry. The engine refuses a lock that omits a name the deployment delivers
 * (src/lock.ts `read_lock`, "lock omits a declared required secret"). So every delivered name Cook would not find
 * itself is declared to Cook as a requirement of the effective recipe, exactly as the generated recipe does
 * (src/cook.ts `recipe_from_spec`): `{exposeAs: NAME, required: false}`, a name only, no value, nothing to resolve.
 * A deployment whose names Cook already finds gets no block, so its effective recipe keeps its bytes and digest. Only a
 * recipe Cook walks alone gets a block (walksChildRecipes below).
 * The block reaches the Host's configuration as Cook ships it (Cook hashes that output into its lock); the Host at
 * 0d316aaa reads no `requirements` and only logs the key name as ignored (src/recipe.ts:2001-2004, :2285-2290). Keeping
 * it there is a compatibility choice, not a provenance necessity: a scoped lowering of the runtime copy that rebinds
 * the lock's output row (as src/standalone-stdio.ts does) could strip it, at the cost of another adapter rewrite.
 */
const COOK_REFERENCE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-[^}]*)?\}/gu;
const COOK_PROVIDER_NAMES = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];
/**
 * Whether Cook may walk a recipe besides this one. Cook 33ca463 `walkRecipe` (src/walker.ts:49-87) visits the parent,
 * then every `modules.fleet.children[].recipe`, depth-first, and merges `requirements` over all walked recipes by key,
 * the first declaration's `exposeAs` winning (src/requirements.ts:76-103, parent first). Kitchen reads no child recipe,
 * so an entry it added to the parent could change what a child's requirement of the same key exposes. Read as the
 * adapter reads it (src/cook.ts `refers_to_recipes`): any `children` but an empty list counts, whether or not fleet
 * is enabled.
 */
export function walksChildRecipes(recipe: Obj): boolean {
  const modules = recipe.modules, fleet = isObj(modules) ? modules.fleet : undefined;
  const children = isObj(fleet) ? fleet.children : undefined;
  return children !== undefined && !(Array.isArray(children) && children.length === 0);
}
/**
 * The cook-only requirements Kitchen adds to the effective recipe: none when Cook walks child recipes (walksChildRecipes;
 * their names are then theirs to declare, and a missing one is refused at prepare, `childTreeUndeclared`).
 */
export function cookRequirements(decl: Declaration, recipe: Obj): Obj {
  if (walksChildRecipes(recipe)) return {};
  return Object.fromEntries(cookUndeclared(decl, recipe).map(name => [name, { exposeAs: name, required: false }]));
}
/** The delivered names Cook would not list from this recipe alone. */
function cookUndeclared(decl: Declaration, recipe: Obj): string[] {
  const referenced = new Set<string>();
  const walk = (value: Json): void => {
    if (typeof value === 'string') for (const match of value.matchAll(COOK_REFERENCE)) referenced.add(match[1]!);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (isObj(value)) Object.values(value).forEach(walk);
  };
  for (const [key, value] of Object.entries(recipe)) if (key !== 'requirements') walk(value);
  const agent = recipe.agent;
  if (!(isObj(agent) && agent.provider === 'openai-codex')) for (const name of COOK_PROVIDER_NAMES) referenced.add(name);
  const names = [...new Set([...directSecretNames(decl), ...secretFiles(decl).map(file => file.env)])].sort();
  return names.filter(name => !referenced.has(name));
}

function effectiveFacts(decl: Declaration, r: Obj, bytes: Buffer, digest: string): RecipeFacts {
  const need = (condition: boolean, message: string): void => { if (!condition) throw new KitchenError('E_RECIPE', message); };
  if (!decl.pins.cook) {
    if (walksChildRecipes(r)) throw new KitchenError('E_RECIPE', 'prebuilt Host does not walk fleet children');
    checkPrebuiltRecipe(r);
  }
  const requirements = r.requirements;
  // Absent, empty, or exactly the block checkRecipe adds for this declaration and this recipe: nothing else.
  need(requirements === undefined || (isObj(requirements) && (Object.keys(requirements).length === 0
    || canonicalJson(requirements) === canonicalJson(cookRequirements(decl, r)))),
  'the recipe must not declare secret requirements; declare environment names in agent.secrets');
  scanRecipe(Object.fromEntries(Object.entries(r).filter(([key]) => key !== 'requirements')), recipeReferences(decl));
  const agent = r.agent, servers = r.mcpServers;
  need(isObj(agent), 'the recipe has no agent');
  const a = agent as Obj;
  need(decl.agent.provider !== 'mock' || (decl.agent.secrets?.length ?? 0) === 0, 'mock declares no provider secrets');
  need(a.provider === decl.agent.provider && a.model === decl.agent.model, 'the effective recipe agent must match the declaration');
  const pins = decl.externals ?? {};
  need(servers === undefined || isObj(servers), 'mcpServers must map server names to records');
  const mcp = (servers ?? {}) as Obj;
  const connectors = decl.connector_secrets ?? {};
  const tokens = Object.entries(connectors).filter(([, entry]) => entry.token !== undefined);
  // A module's password is where the Host looks for it, or its page would answer without one.
  for (const [module, { username, password }] of Object.entries(decl.module_secrets ?? {})) {
    const auth = isObj(r.modules) && isObj(r.modules[module]) ? (r.modules[module] as Obj).basicAuth : undefined;
    need(isObj(auth) && auth.username === username && auth.password === '${' + password + '}',
      'a Host module with a declared password takes it in basicAuth, with the declared user name, and only as the reference to it');
  }
  // Connector secrets and a module's password reach the Host's environment; no server may take that whole environment.
  need(Object.keys(connectors).length + Object.keys(decl.module_secrets ?? {}).length === 0 || Object.values(mcp).every(srv => !isObj(srv) || srv.inheritEnv !== true),
    'with ' + (Object.keys(connectors).length ? 'connector' : 'module') + ' secrets declared, no recipe server may inherit the Host environment');
  need(Object.keys(mcp).length === Object.keys(pins).length + tokens.length, 'the recipe must name exactly the declared external and token servers');
  for (const [name, { token }] of tokens) {
    const entry = Object.hasOwn(mcp, name) ? mcp[name] : undefined;
    need(isObj(entry), 'the recipe is missing a declared token server');
    const srv = entry as Obj;
    need(srv.command === undefined && srv.args === undefined && srv.env === undefined && srv.inheritEnv === undefined && srv.source === undefined,
      'a token server is a websocket url server: no command, args, env or source');
    // The framework picks the transport from an explicit `transport` first (stdio needs no url), then from the url's
    // scheme as `new URL` reads it (agent-framework aa134e75 src/mcpl/protocol-family.ts:547-603).
    need(srv.transport === undefined || srv.transport === 'websocket', 'a token server takes only the websocket transport');
    need(typeof srv.url === 'string' && websocketUrl(srv.url), 'a token server needs a ws:// or wss:// url without user information');
    // What would defeat this dial at the pin, never quoted: a fragment, which the dial refuses (agent-framework aa134e75
    // src/mcpl/transport.ts:972-974); `protocol`, which a network server may not set, and `credentialRequired`, which
    // forbids a static token (src/mcpl/protocol-family.ts:726-733, :766-781); and `access`, whose identity provider's
    // credential the Host attaches and the dial prefers to the declared token (connectome-host 0d316aaa
    // src/index.ts:505-516; transport.ts:697-719).
    need(!(srv.url as string).includes('#') && srv.protocol === undefined && (srv.credentialRequired === undefined || srv.credentialRequired === false)
      && srv.access === undefined && srv.accessProvider === undefined,
      'a token server dials its url with its declared token only: no fragment, protocol, credentialRequired or access');
    need(srv.token === '${' + token + '}', 'a token server takes its token only as the reference to its declared secret');
    // The token goes in the upgrade request's Authorization header, never in the url. At the pinned framework an
    // absent, null or 'query' tokenTransport appends it to the url as `?token=` (agent-framework aa134e75
    // src/mcpl/transport.ts:975-978, protocol-family.ts:805-808), any other value but 'header' is refused (:809-811), and
    // 'header' with a url `token` parameter of its own is refused (:812-815; userinfo is refused above). The token's value
    // must be one a header carries as configured: decl.ts secretValueRules.
    let urlToken = true;
    try { urlToken = new URL(srv.url as string).searchParams.has('token'); } catch { /* refused above */ }
    need(srv.tokenTransport === 'header' && !urlToken,
      'a token server sends its token as a header only, so it needs tokenTransport header and a url without a token parameter');
  }
  const externals: Record<string, string[]> = Object.create(null);
  for (const [name, pin] of Object.entries(pins)) {
    const entry = Object.hasOwn(mcp, name) ? mcp[name] : undefined;
    need(isObj(entry), 'the recipe is missing a declared external server');
    const srv = entry as Obj;
    need(isObj(srv.source) && Object.keys(srv.source).length === 1 && srv.source.external === true,
      'each external server source must be {"external": true}');
    need(srv.command === pin.command && srv.url === undefined, 'an external server requires its pinned stdio command and no url');
    need(Array.isArray(srv.args) && srv.args.every(arg => typeof arg === 'string'), 'external args must be a list of strings');
    const args = srv.args as string[];
    if (pin.script === undefined) {
      need(pin.data !== undefined && args.length === 2 && args[0] === 'serve' && args[1] === resourcePath(decl, pin.data),
        'standalone launcher args must be serve followed by the declared state path');
      need(srv.env === undefined && srv.inheritEnv === undefined && srv.sourceMeta === undefined
        && (srv.transport === undefined || srv.transport === 'stdio') && (srv.protocol === undefined || srv.protocol === 'legacy'),
        'standalone launcher requires legacy stdio and no recipe environment overrides');
    } else {
      need(args[0] === pin.script, 'external args[0] must be the pinned script');
    }
    if (pin.script !== undefined && pin.data !== undefined) {
      const data = resourcePath(decl, pin.data), at = args.indexOf(data);
      need(at > 0 && !args[at - 1]!.startsWith('-') && args.filter(arg => arg === data).length === 1
        && !args.some(arg => arg !== data && arg.includes(data)), 'external data must be bound once as a plain positional argument');
    }
    need(srv.env === undefined || (isObj(srv.env) && Object.values(srv.env).every(value => typeof value === 'string')),
      'external env must map names to strings');
    need(srv.inheritEnv === undefined || typeof srv.inheritEnv === 'boolean', 'external inheritEnv must be a boolean');
    for (const { env } of connectors[name]?.files ?? []) {
      need(isObj(srv.env) && srv.env[env] === '${' + env + '}', 'a declared connector secret file must be referenced by its server env');
    }
    externals[name] = args;
  }
  return { bytes, sha256: digest, externals, childTreeUndeclared: walksChildRecipes(r) ? cookUndeclared(decl, r) : [] };
}

/** Mappings whose keys are environment variable or header names. */
const ENV_MAPS = new Set(['env', 'environment', 'headers']);
const SENSITIVE_WORDS = new Set(['token', 'tokens', 'secret', 'secrets', 'password', 'passwords', 'passwd', 'pass', 'passphrase', 'apikey', 'key', 'keys',
  'credential', 'credentials', 'auth', 'authtoken', 'authorization', 'bearer', 'cookie', 'pat', 'private', 'privatekey']);
const words = (name: string): string[] => name.replace(/([a-z0-9])([A-Z])/gu, '$1 $2').toLowerCase().split(/[^a-z0-9]+/u).filter(Boolean);
/** An environment binding named as a credential: `EXAMPLE_API_TOKEN`, `GITHUB_PAT`, `SSH_KEY`, `DB_PASSWORD`, `GITHUBTOKEN`. */
export function sensitiveEnvName(name: string): boolean {
  return words(name).some(word => SENSITIVE_WORDS.has(word)) || /token|secret|passw|apikey|api_key|private_?key|access_?key|credential/iu.test(name);
}
/** A recipe field named as a credential and set to text: `apiKey`, `authToken`, `password`, `client_secret`. */
export function isSensitiveField(name: string): boolean {
  const parts = words(name);
  const has = (word: string): boolean => parts.includes(word);
  return parts.some(word => ['token', 'secret', 'password', 'passwd', 'passphrase', 'apikey', 'credential', 'credentials', 'bearer', 'cookie', 'authorization'].includes(word))
    || (has('key') && (has('api') || has('private') || has('access') || has('secret') || has('auth') || parts.length === 1));
}

/** Interactive state must never double as a service deployment. Recheck under the agent lock. */
export function requireForeground(ctx: Context): void {
  const { paths, launch } = ctx.decl;
  if (launch !== 'tui') throw new KitchenError('E_CONTRACT', 'chat requires launch: tui on a separate agent');
  if ([path.join(paths.root, 'current'), path.join(paths.unit_dir, ctx.unit), path.join(paths.unit_dir, ctx.unit + '.d'),
    locatorPath(ctx.keep), path.join(ctx.keep, 'retire.json'), path.join(ctx.keep, 'retire-step')].some(file => occupied(file)))
    throw new KitchenError('E_UNIT_CONFLICT', 'service or retirement files exist for this name; choose a fresh name for interactive use');
}

function hostChecks(ctx: Context, withLinger: boolean): Check[] {
  const { decl } = ctx;
  const checks: Check[] = [];
  // On macOS the service manager runs the stable unit only (src/io/launchd.ts): a build-bound one has no equivalent there.
  checks.push({ name: 'host.platform', ok: MAC ? process.arch === 'arm64' && (decl.launch !== undefined || isNpmHost(decl.pins.host)) : process.platform === 'linux' && process.arch === 'x64',
    detail: process.platform + ' ' + process.arch + (MAC && decl.launch === undefined ? ': a service on macOS needs launch: stable' : '') });
  // Kitchen's own runtime: Bun; Node for the Git form (whose archive reader is verified on Node only) and older releases.
  checks.push({ name: runtimeCheckName(), ...runtimeCheck(decl) });
  // A system Bun (pins.bun: {min_version}) is checked by version before anything is written.
  const bun = bunCheck(decl);
  if (bun) checks.push({ name: 'host.bun', ...bun });
  // The machine's Python for the shared venvs (pins.python), by version, tag, venv module and root control.
  const python = pythonCheck(decl);
  if (python) checks.push({ name: 'host.python', ...python });
  if (decl.launch === 'tui') {
    const missing = [decl.tools.git, decl.tools.bun, lockTool()].filter(tool => !executable(tool));
    checks.push({ name: 'host.tools', ok: !missing.length, detail: missing.length ? 'not executable: ' + missing.join(', ') : 'git, Bun, flock' });
    for (const server of Object.keys(decl.externals ?? {})) checks.push(externalInstalled(ctx, server), ...externalNode(ctx, server));
    requireForeground(ctx);
    return checks;
  }
  if (MAC) {
    const ok = decl.paths.unit_dir === unitDirectory();
    checks.push({ name: 'host.unit_dir', ok, detail: ok ? 'the unit directory connectome-kitchen gives launchd its agents from' : 'paths.unit_dir must be ' + unitDirectory() });
  } else {
    const runtime = process.env['XDG_RUNTIME_DIR'];
    let runtimeOk = false;
    try { runtimeOk = typeof runtime === 'string' && fs.statSync(runtime).isDirectory() && fs.statSync(runtime).uid === ctx.uid; } catch { /* no */ }
    checks.push({ name: 'host.xdg_runtime_dir', ok: runtimeOk, detail: runtimeOk ? 'the runtime directory of this account\'s user manager' : 'XDG_RUNTIME_DIR must name this account\'s runtime directory' });
  }
  try {
    check_external_command('env', decl.tools.env, false, null, ctx.host ?? realHost);
    checks.push({ name: 'host.env', ok: true, detail: 'the local-check environment launcher is root-maintained' });
  } catch {
    checks.push({ name: 'host.env', ok: false, detail: 'tools.env must name a root-maintained executable' });
  }
  const tools = [decl.tools.systemctl, decl.tools.loginctl, decl.tools.git, decl.tools.bun, lockTool()];
  const missing = tools.filter(tool => !executable(tool));
  checks.push({ name: 'host.tools', ok: missing.length === 0, detail: missing.length ? 'not executable: ' + missing.join(', ') : path.basename(decl.tools.systemctl) + ', git, Bun (no-replace rename), flock' });
  for (const server of Object.keys(decl.externals ?? {})) checks.push(externalInstalled(ctx, server), ...externalNode(ctx, server));
  if (withLinger) checks.push(lingerCheck(decl));
  return checks;
}

/**
 * External launchers are root-maintained; an interpreter's script is not executable. Check before writing
 * anything. An external server's private data is checked by the engine rules once state exists.
 */
/** A connector that runs on the machine's Node (externals.<id>.node), the root-owned one at /usr/local/bin/node, or that drives programs of other makers (externals.<id>.programs). */
function externalNode(ctx: Pick<Context, 'decl'>, server: string): Check[] {
  const externals = { [server]: ctx.decl.externals![server]! }, need = connectorNodeNeed({ externals }), programs = connectorProgramNeed({ ...ctx.decl, externals });
  return [...(need ? checkPrerequisites(need).map(found => ({ name: 'host.external.' + server + '.node', ok: found.state === 'ok', detail: found.detail })) : []),
    ...(programs ? checkPrerequisites(programs).map(found => ({ name: 'host.external.' + server + '.program', ok: found.state === 'ok', detail: found.detail })) : [])];
}

function externalInstalled(ctx: Context, server: string): Check {
  const name = 'host.external.' + server, host = ctx.host ?? realHost, { command, script } = ctx.decl.externals![server]!;
  try {
    check_external_command(server, command, false, null, host);
    if (script === undefined) return { name, ok: true, detail: 'standalone launcher is root-maintained (the engine\'s external-server rule)' };
    const checked = check_external_command(server, script, true, null, host);
    if ((host.lstat(checked).mode & 0o111) !== 0) return { name, ok: false, detail: 'external script is executable: the engine runs only non-executable data as an interpreter\'s script' };
    return { name, ok: true, detail: 'command and script are root-maintained (the engine\'s external-server rule)' };
  } catch (error) {
    if (!(error instanceof SafeError)) throw error;
    const code = String(error.code);
    return { name, ok: false, detail: code + ': ' + (EXTERNAL_WORDS[code] ?? 'the engine refuses the external server') };
  }
}

/**
 * Whether the account's services can run now. Linger is checked by verify and enabled by prepare when needed. macOS has
 * none: launchd runs an account's agents in its login session, which only a person can open.
 */
export function lingerCheck(decl: Declaration): Check {
  if (MAC) {
    const ok = loggedIn(decl.tools.systemctl);
    return { name: 'host.login_session', ok, detail: ok ? 'this account is logged in; its agents run while it stays so'
      : 'log in to this account at the Mac\'s screen once (fast user switching keeps it logged in): launchd runs an account\'s agents only then' };
  }
  const name = 'host.linger';
  if (!executable(decl.tools.loginctl)) return { name, ok: false, detail: 'loginctl is not executable at tools.loginctl' };
  const done = spawnSync(decl.tools.loginctl, ['show-user', decl.user, '--property=Linger', '--value'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 });
  return done.status === 0 && (done.stdout ?? '').trim() === 'yes' ? { name, ok: true, detail: 'Linger=yes' }
    : { name, ok: false, detail: 'Linger is not enabled: run prepare' };
}

const lingerCommand = (decl: Declaration): string[] => [decl.tools.sudo, '-n', decl.tools.loginctl, 'enable-linger', decl.user];

export function lingerStep(decl: Declaration) {
  const state = lingerCheck(decl).ok ? 'yes' : 'no';
  if (state === 'yes') return { state_before: state, command: null, ran: false, state_after: state };
  if (MAC) throw new KitchenError('E_HOST_PREREQ', lingerCheck(decl).detail);
  const command = lingerCommand(decl);
  const done = spawnSync(command[0]!, command.slice(1), { stdio: 'ignore', timeout: 30000 });
  if (done.status !== 0 || !lingerCheck(decl).ok)
    throw new KitchenError('E_SUDO', 'could not enable user linger through sudo -n');
  return { state_before: state, command, ran: true, state_after: 'yes' };
}

function importRecord(ctx: Context, request_id: string, made_at: string) {
  const { decl, template } = ctx;
  if (!template) throw new Error('missing release pin');
  return { schema: 'connectome.kitchen-build/v2', request_id, made_at, materializer: MATERIALIZER, template: template.pin,
    runtime: { ...runtimePin(decl), source: 'release', archive_verified: true, tree_verified: true, commit_verified: false },
    local_action: 'materialization', adapter_calls: 0, isolated: null };
}

function recordedImport(ctx: Context, id: string) {
  try {
    const data = parseJson(openedBytes(buildRecordPath(ctx, id), ctx.uid, 0o600, 4096).toString());
    if (!isObj(data) || typeof data.made_at !== 'string') return null;
    const expected = importRecord(ctx, id, data.made_at);
    return canonicalJson(data) === canonicalJson(expected) ? expected : null;
  } catch { return null; }
}

function importCheck(ctx: Context, build: string, recipe: RecipeFacts | null): Check {
  const ok = !!recipe && !!recordedImport(ctx, path.basename(build)) &&
    verifyHost(ctx.decl, build, ctx.uid, recipe.bytes, ctx.agentClis);
  return { name: 'host.prebuilt', ok, detail: ok ? 'verified release tree and local materialization'
    : 'the prebuilt Host, local materialization or import record does not match the release' };
}
/**
 * How one build was made, observed when cook ran for it (`<root>/kitchen/builds/<request_id>.json`, one per build):
 * the policy the declaration requested then, and whether every adapter call of that run was in fact wrapped in a network
 * namespace of its own. Written only by a prepare in which the engine ran cook for that build; an engine cache hit
 * writes nothing, so a build is never labelled by a declaration it was not made with.
 */
interface BuildRecord { schema: 'connectome.kitchen-build/v1'; request_id: string; requested: 'public' | 'none'; isolated: boolean; adapter_calls: number; made_at: string; }
const buildRecordPath = (ctx: Context, requestId: string): string => path.join(ctx.keep, 'builds', requestId + '.json');
function readBuildRecord(ctx: Context, requestId: unknown): BuildRecord | null {
  if (typeof requestId !== 'string' || !/^[0-9a-f]{64}$/u.test(requestId)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(buildRecordPath(ctx, requestId), 'utf8')) as BuildRecord;
    return data.schema === 'connectome.kitchen-build/v1' && data.request_id === requestId && (data.requested === 'public' || data.requested === 'none') && typeof data.isolated === 'boolean' ? data : null;
  } catch { return null; }
}
function writeBuildRecord(ctx: Context, record: BuildRecord): void { writePrivate(buildRecordPath(ctx, record.request_id), JSON.stringify(record, null, 2) + '\n'); }
/**
 * The network label of a build is how it was MADE (its record), not merely what its policy requests.
 * `declared` is the policy requested; `made_with` and `isolated` are the record's. A build
 * with no record is never called offline.
 */
function networkOf(ctx: Context, requestId: unknown): Record<string, unknown> {
  const built = typeof requestId === 'string' && /^[0-9a-f]{64}$/u.test(requestId) && builtAlready(ctx, requestId);
  if (!ctx.decl.pins.cook) {
    const imported = built ? recordedImport(ctx, requestId) : null;
    return { declared: 'none', made_with: imported ? MATERIALIZER : null, isolated: null, built,
      record: imported ? 'present' : built ? 'missing' : 'not built', offline: !!imported,
      ...(imported && { provenance: imported }),
      label: imported ? 'release archive and Host tree verified; local materialization only, no Cook or build isolation'
        : built ? 'no matching Host import record' : 'prebuilt Host requested; no local build' };
  }
  const record = readBuildRecord(ctx, requestId);
  if (record === null) {
    // `built` is whether the build is there; `record` whether kitchen knows how it was made. A build made before kitchen
    // kept records, or by another caller of the engine, is built with its record missing.
    return { declared: ctx.decl.build.network, made_with: null, isolated: null, built, record: built ? 'missing' : 'not built', offline: false,
      label: built ? 'this build exists, and kitchen has no record of how it was made (made before kitchen kept build records, or not by kitchen): it is not called offline'
        : ctx.decl.build.network === 'public' ? 'first build may fetch public dependencies from their registries (B26); it is not an offline build'
          : 'no record of this build being made in a network namespace: it is not called offline until prepare has made it so' };
  }
  const made = record.isolated
    ? { offline: true, label: 'this build was made with cook in a network namespace with no interface (observed for every adapter call)' }
    : { offline: false, label: 'this build was made with build.network ' + record.requested + ' and without a network namespace: it may have fetched public dependencies (B26); it is not an offline build' };
  return { declared: ctx.decl.build.network, made_with: record.requested, isolated: record.isolated, built, record: 'present', ...made };
}
/** Whether the build is already made: then prepare runs no cook for it, and an offline label needs its record. */
const builtAlready = (ctx: Context, requestId: string): boolean => fs.existsSync(path.join(ctx.decl.paths.root, 'builds', requestId, '.prepared'));
/** An offline declaration for a build that exists and was not observed made offline: prepare refuses it (E_OFFLINE). */
const offlineRefused = (ctx: Context, requestId: string): boolean => ctx.decl.build.network === 'none' && builtAlready(ctx, requestId) &&
  (ctx.decl.pins.cook ? readBuildRecord(ctx, requestId)?.isolated !== true : !recordedImport(ctx, requestId) && !strandedImport(ctx, requestId));
/**
 * A prebuilt build marked prepared with no import record file at all: an import interrupted before its record was
 * written (an older Kitchen wrote the record only after the engine's `.prepared`). It is not trusted, and prepare
 * materializes it again from the verified release, but only while neither `current` nor `admitted` names it: a
 * build that may run is never rewritten. A record that is present and does not match is refused, never replaced.
 */
function strandedImport(ctx: Context, requestId: string): boolean {
  if (ctx.decl.pins.cook || !/^[0-9a-f]{64}$/u.test(requestId) || !builtAlready(ctx, requestId) || occupied(buildRecordPath(ctx, requestId))) return false;
  const root = ctx.decl.paths.root, build = path.join(root, 'builds', requestId);
  try {
    // Never activated: the engine's manifest owns the build directory and nothing in it (no unit file), and no
    // environment file was delivered into it. Anything else is not an interrupted import; it is left as it is.
    const manifest = parseJson(openedBytes(path.join(root, 'state', 'ownership.json'), ctx.uid, 0o600, RELEASE_RECORD_LIMIT).toString('utf8'));
    if (!isObj(manifest) || !Array.isArray(manifest.entries)) return false;
    const mine = manifest.entries.filter(entry => !isObj(entry) || typeof entry.path !== 'string' ||
      entry.path === build || entry.path.startsWith(build + '/'));
    if (mine.length !== 1 || !isObj(mine[0]) || mine[0].path !== build || mine[0].kind !== 'directory' ||
        occupied(path.join(build, 'secrets.env'))) return false;
    const real = fs.realpathSync(build);
    if (occupied(path.join(root, 'current')) && fs.realpathSync(path.join(root, 'current')) === real) return false;
    if (!occupied(path.join(root, ADMITTED))) return true;
    // An unreadable admitted record may name this build: keep it.
    const admitted = readAdmitted(root, ctx.uid);
    return admitted !== null && ![build, real].includes(path.resolve(admitted.release));
  } catch { return false; }
}
const UNSHARE = ['/usr/bin/unshare', '--map-current-user', '--net', '--'];
function canIsolateNetwork(): boolean {
  const done = spawnSync(UNSHARE[0]!, [...UNSHARE.slice(1), '/bin/true'], { stdio: 'ignore', env: { PATH: '/usr/bin:/bin' }, timeout: 10000 });
  return done.status === 0;
}

// ---------------------------------------------------------------------------------------------------------------------
// The engine request (docs/plans/kitchen-cli.md §3.4; DATA_DIR, the store, is the engine's state_dir)

const cookCheckout = (decl: Declaration): string => path.join(decl.paths.base, '.kitchen', 'cook', decl.pins.cook!.commit);
/** `plan` names the Git-form Host's expected commit and tree, and says it neither fetched nor checked them. */
const hostGitPlan = (decl: Declaration): { host_git?: Record<string, unknown> } => {
  const planned = plannedHostGit(decl);
  return planned ? { host_git: planned } : {};
};

function externalDataArgs(decl: Declaration, recipe: RecipeFacts) {
  return Object.keys(decl.externals ?? {}).sort().flatMap(server => {
    const pin = decl.externals![server]!;
    return pin.data === undefined ? [] :
    [{ server, command: pin.command, args: recipe.externals[server]!, path: resourcePath(decl, pin.data), kind: 'dir',
      ...(pin.script === undefined ? { launcher_sha256: pin.sha256 } : {}) }];
  });
}

function releaseOptions(ctx: Context, recipe?: RecipeFacts): { release_policy: string } {
  if (!ctx.release) {
    if (!recipe) throw new Error('the engine request must have an effective recipe before it can be named');
    ctx.release = releasePolicy(ctx.decl, recipe.sha256, { ...(ctx.template && { template: ctx.template }),
      ...(ctx.agentClis && { agentClis: ctx.agentClis }) });
  }
  return { release_policy: ctx.release.sha256 };
}


async function selectClis(ctx: Context, inputDecl = ctx.decl): Promise<CliFacts> {
  return ctx.agentClis ??= await resolveAgentClis(inputDecl, ctx.uid, ctx.keep, ctx.cliSystemSkips ??= {});
}

export const cliSkipReceipt = (ctx: Context) => ctx.cliSystemSkips && Object.keys(ctx.cliSystemSkips).length
  ? { agent_cli_system_skips: ctx.cliSystemSkips } : {};

export function engineRequest(ctx: Context, recipe: RecipeFacts, guardMode: GuardMode, guardLog: string): Map<string, PyValue> {
  const { decl } = ctx;
  if (decl.agent_clis && !ctx.agentClis) throw new Error('select agent CLIs before naming the engine request');
  const bun = isSystemEngine(decl.pins.bun) ? systemBunPath(decl) : inputPath(decl, decl.pins.bun);
  const data = externalDataArgs(decl, recipe);
  const clis = ctx.agentClis ?? {};
  releaseOptions(ctx, recipe);
  const { cook, packages } = decl.pins;
  const request = {
    base: decl.paths.base, root: decl.paths.root, unit_dir: decl.paths.unit_dir,
    config: {
      name: decl.name, activation: 'start', ...(decl.agent.binding && { agent_binding: decl.agent.binding }), state_dir: decl.paths.data_dir, secrets_file: decl.paths.secrets_file,
      ...(Object.keys(clis).length ? { agent_clis: clis } : {}),
      ...(offersCodexLogin(decl) ? { codex_home: codexHome(decl) } : {}),
      ...(directSecretNames(decl).length ? { required_secrets: directSecretNames(decl) } : {}),
      ...(secretFiles(decl).length ? { secret_files: secretFiles(decl) } : {}),
      ...(data.length ? { external_data_args: data } : {}),
      recipe_file: { path: recipePath(ctx.keep, recipe.sha256), sha256: recipe.sha256 },
      ...(cook ? { cook: {
        // The Git form: the agent's private repository of the pinned commit, never the declared source (host-git.ts).
        host_repo: isGitHost(decl.pins.host) ? hostRepoPath(decl, decl.pins.host) : inputPath(decl, decl.pins.host), connector_state: {},
        host_dependencies: Object.keys(packages).sort().map(key => packages[key]!).map(entry => ({
          name: entry.name, archive: inputPath(decl, entry), sha256: entry.sha256, version: entry.version,
          ...(entry.commit === undefined ? { kind: 'artifact' } : { kind: 'git_commit', commit: entry.commit }),
        })),
      } } : { prebuilt_host: runtimePin(decl) }),
    },
    versions: { runtime: { 'connectome-host': decl.pins.host.commit,
      ...(cook && { 'agent-framework': packages['agent-framework']!.commit, cook: cook.commit }) } },
    engines: cook ? { cook: { entrypoint: path.join(cookCheckout(decl), 'bin', 'cook'), runtime: bun, bun, node: process.execPath } } : {},
    systemctl: guardArgv(ctx.unit, ctx.decl.tools.systemctl, guardMode, guardLog),
  };
  const body = loads(JSON.stringify(request)) as Map<string, PyValue>;
  body.set('operator_files', dict({ 'cook-recipe.json': recipe.bytes.toString('base64') }));
  return body;
}

/**
 * The build's name as the engine gives it, without asking the engine to plan: `plan` cannot run before the secrets
 * file exists (the engine refuses E_SECRETS_MODE, also in check mode), and a clean machine has none until `prepare`
 * writes `{}`. The words are those of `dispatch` (src/engine.ts); `prepare` holds the name it gives
 * against the engine's own build directory, so a drift between the two is a refusal and not a silent rename.
 */
export function nameBuild(ctx: Context, body: Map<string, PyValue>): { request_id: string | null; error_code?: string; cook_identity?: string[] } {
  try {
    const words = ctx.decl.pins.cook ? cook_words(item(item(body, 'engines') as PyDict, 'cook') as PyDict) : [];
    const cook_identity = ctx.decl.pins.cook ? [adapterContract(item(body, 'config')), ...words] as string[] : [MATERIALIZER];
    const dep = new Deployment({ root: item(body, 'root') as string, unit_dir: item(body, 'unit_dir') as string, config: item(body, 'config'), versions: item(body, 'versions'),
      cook_command: words, cook_identity, ...releaseOptions(ctx), kitchen_secrets: ctx.scrubber, check: true, base: item(body, 'base') as string, host: ctx.host ?? realHost,
      ...(ctx.stable ? { stable_launch: ctx.stable } : {}) });
    if (Buffer.byteLength(canonical(dep.spec)) > RELEASE_RECORD_LIMIT)
      throw new KitchenError('E_RECIPE', 'the normalized deployment spec exceeds the release record limit');
    return { request_id: dep.request_id, cook_identity };
  } catch (error) {
    if (error instanceof SafeError) return { request_id: null, error_code: String(error.code) };
    throw error;
  }
}

/**
 * The first words of the cook command the CLI starts: this Node (the Git form runs Kitchen on Node), the heap the
 * adapter's archive reader requires, and this install. The adapter is a Node of its own and inherits no flag, so it gets
 * the heap on its command line whatever this process runs under. No part of the build's name (ruling D5).
 */
export const ownAdapter = (): readonly string[] => [process.execPath, HEAP_FLAG, CLI_PATH];

type SecretsUndo = NonNullable<ActivationFailed['secrets_undo']>;
interface EngineCall { status: number; core: PyDict; receipt: PyDict; activationFailure?: ActivationFailed; secretFileRefusal?: string;
  /** The fixed words of a refusal that is the host's to lift, not the engine's verdict: this Node's heap limit is below what the archive reader requires. */
  hostRefusal?: string;
  /** What the engine's undo of its own secret files did when the activation failed before its rollback began. */
  secretsUndo?: SecretsUndo; }

function callEngine(ctx: Context, command: 'plan' | 'apply', body: Map<string, PyValue>, options: Pick<EngineOptions, 'start_inactive' | 'restore_inactive' | 'check_activation'> & { preparationOnly?: boolean; secrets?: Map<string, string>; run?: Run; adapterBuild?: string; materialize?: (build: string) => void; health?: RunPermit['health'];
    gate?: (verb: string, invoke: () => void) => void; log?: (line: Record<string, unknown>) => void } = {}): EngineCall {
  let activationFailure: ActivationFailed | undefined, secretFileRefusal: string | undefined, secretsUndo: SecretsUndo | undefined;
  let hostRefusal: string | undefined;
  const undoOf = (error: unknown) => {
    const undo = (error as { secrets_undo?: SecretsUndo | null } | null)?.secrets_undo;
    if (undo) secretsUndo = undo;
  };
  const request = dict({ contract: 'connectome.kitchen/v1', command, request: body });
  const adapter = ctx.adapter ?? ownAdapter();
  const guard = item(body, 'systemctl') as string[];
  const build = options.adapterBuild;
  const permit: RunPermit = { guard, ...(options.health ? { health: options.health } : {}),
    ...(build === undefined || !ctx.decl.pins.cook ? {} : { adapter: { cwd: build,
      argv: cook_argv([...adapter, ...cook_words(item(item(body, 'engines') as PyDict, 'cook') as PyDict)], build, ctx.decl.paths.data_dir) } }) };
  ctx.secretSeams?.engineRequest?.(request);
  const [receipt, status] = dispatch(request, options.secrets ?? null, {
    kitchen_secrets: { register: ctx.scrubber.register, plan_preparation_only: options.preparationOnly === true || ctx.decl.launch === 'tui' },
    host: ctx.host ?? realHost,
    ...releaseOptions(ctx),
    adapter,
    ...(!ctx.decl.pins.cook && { prebuilt: { identity: MATERIALIZER, ...(options.materialize && { materialize: options.materialize }) } }),
    run: boundary(permit, options.run ?? engineRun, options.gate),
    ...(options.start_inactive ? { start_inactive: true } : {}),
    ...(options.restore_inactive ? { restore_inactive: true } : {}),
    ...(options.check_activation ? { check_activation: options.check_activation } : {}),
    // An opted-in agent's every engine call (plan, prepare, activate) holds the same stable_launch option.
    ...(ctx.stable ? { stable_launch: ctx.stable } : {}),
    // The engine's own words for a refusal go to the account's private log only; the receipt keeps the closed code.
    refused: error => {
      if (error instanceof ActivationFailed) activationFailure = error;
      undoOf(error);
      // A fixed, value-free message the operator needs to act on (a kept or replaced connector secret file).
      if (error instanceof SecretFileRefused) secretFileRefusal = error.message;
      options.log?.({ engine_refused: error.code ?? null, reason: error.message });
    },
    unexpected: error => {
      undoOf(error);
      hostRefusal = heapRefusal(error) ?? hostRefusal;
      options.log?.({ engine_unexpected: String((error as Error)?.message ?? error) });
    },
  });
  return { status, core: receipt.get('core') as PyDict, receipt, ...(activationFailure ? { activationFailure } : {}),
    ...(secretFileRefusal ? { secretFileRefusal } : {}), ...(hostRefusal ? { hostRefusal } : {}), ...(secretsUndo ? { secretsUndo } : {}) };
}

/**
 * A failed cook step of prepare in fixed words: the step, how its command ended, and where the end of what it wrote is
 * kept (`cook-failure.ts`). The path is the only thing of that file a receipt holds.
 */
function cookFailed(apply: Record<string, unknown>, build: string, uid: number): { msg: string; cook_log?: string } | null {
  if (apply['error_code'] !== 'E_COOK_FAILED') return null;
  const step = apply['cook_step'], exit = apply['cook_exit'], log = cookFailure.kept(build, uid);
  const where = step === 'adapter' ? 'the cook adapter ended without a diagnostic' : 'cook failed' + (typeof step === 'string' ? ' at ' + step : '');
  const ended = typeof exit !== 'number' ? '' : exit < 0 ? ' (ended by signal ' + String(-exit) + ')' : ' (exit status ' + String(exit) + ')';
  return { msg: 'the engine failed in prepare: ' + where + ended + (log === null ? '' : '; the end of its output is kept in ' + log),
    ...(log === null ? {} : { cook_log: log }) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Kitchen's own files

export function ensureKeep(ctx: Pick<Context, 'uid' | 'keep' | 'changes'> & { decl: Pick<Declaration, 'paths'> }): void {
  // As the engine makes them (`make_directory`): missing parents 0755, the root and kitchen's own directory 0700.
  const fresh = !occupied(ctx.keep);
  make_directory(ctx.decl.paths.root);
  make_directory(ctx.keep);
  if (fresh) ctx.changes.push('directory ' + ctx.keep);
  for (const directory of [ctx.decl.paths.base, ctx.decl.paths.root, ctx.keep]) {
    const info = fs.lstatSync(directory);
    if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== ctx.uid) throw new KitchenError('E_HOST_PREREQ', directory + ' must be a directory of this account');
  }
  if ((fs.lstatSync(ctx.keep).mode & 0o7777) !== 0o700) throw new KitchenError('E_HOST_PREREQ', 'the kitchen directory under the root must be mode 0700');
}
/** What a Kitchen operation that finds this agent's kitchen lock held says (stderr) before it waits for it. */
export const LOCK_WAIT = 'kitchen: another connectome-kitchen operation on this agent (prepare, start, update, remove, login or readback) '
  + 'holds its kitchen lock; this one waits for it to finish and does nothing until then: ';

/**
 * The kitchen lock under the root: one per agent, held for a whole mutating op (prepare, start: activate and reapply,
 * update: switch and rollback, remove, login), so no two of them run on one agent at once. The engine takes its own,
 * separate root lock. A held lock is not waited on silently: the second op says why it waits (LOCK_WAIT), then waits.
 */
export function lockKitchen(ctx: Pick<Context, 'keep' | 'uid'>, existing = false): number {
  let fd: number | undefined;
  const file = path.join(ctx.keep, STATE_LOCK);
  try {
    fd = fs.openSync(file, (existing ? 0 : fs.constants.O_CREAT) |
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK, 0o600);
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.uid !== ctx.uid || info.nlink !== 1 || (info.mode & 0o7777) !== 0o600) throw new Error('not a private lock file');
    // One try without waiting so a wait is never silent.
    if (lockFd(fd, false) === 'held') {
      process.stderr.write(LOCK_WAIT + file + '\n');
      realHost.lock(fd);
    }
  } catch { if (fd !== undefined) fs.closeSync(fd); throw new KitchenError('E_HOST_PREREQ', 'the kitchen lock cannot be taken'); }
  return fd;
}

export function privateLog(ctx: Context): (line: Record<string, unknown>) => void {
  const file = path.join(ctx.keep, 'kitchen.log');
  return line => {
    try {
      const text = JSON.stringify({ at: new Date().toISOString(), ...line }) + '\n';
      if (!ctx.scrubber.unsafe(text)) fs.appendFileSync(file, text, { mode: 0o600 });
    } catch { /* the log is best effort */ }
  };
}

const RECEIPT = /^(\d{3,})-[a-z]+\.json$/u;
/** Allocate a fresh receipt number (`NNN-<op>.json`, 0600). Only fetch may finalize its own checkpoint in place. */
export function keepReceipt(ctx: Pick<Context, 'keep' | 'uid'>, op: string, line: string): string {
  const directory = path.join(ctx.keep, 'receipts');
  // Fetches sharing a root need not share a store lock.
  try { fs.mkdirSync(directory, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  const info = fs.lstatSync(directory);
  if (!info.isDirectory() || info.uid !== ctx.uid || (info.mode & 0o7777) !== 0o700) throw new Error('unsafe receipt directory');
  for (;;) {
    const last = fs.readdirSync(directory).reduce((max, leaf) => {
      const number = Number(RECEIPT.exec(leaf)?.[1] ?? 0);
      return Number.isSafeInteger(number) ? Math.max(max, number) : max;
    }, 0);
    if (last === Number.MAX_SAFE_INTEGER) throw new Error('receipt numbers exhausted');
    const file = path.join(directory, String(last + 1).padStart(3, '0') + '-' + op + '.json');
    try { writePrivate(file, line, 'wx'); return file; } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
}

/** The operator secrets file: `{}`, mode 0600 in a 0700 directory, created only where nothing is. */
function ensureSecretsFile(ctx: Context): 'created' | 'present' {
  const file = ctx.decl.paths.secrets_file;
  if (occupied(file)) return 'present';
  writePrivate(file, '{}\n', 'wx');
  return 'created';
}

const secretsFile = (ctx: Context): SecretFile =>
  readKitchenSecrets(ctx.decl.paths.secrets_file, ctx.uid, secretNames(ctx.decl), ctx.scrubber, fileSecretNames(ctx.decl), secretValueRules(ctx.decl));

function secretsCheck(file: SecretFile): Check & { values: SecretFile['values'] } {
  return { name: 'secrets_file', ok: file.values !== 'invalid', values: file.values,
    detail: file.values === 'invalid' ? file.reason : file.values };
}

/**
 * The engine's own path for a secret file (deploy.ts `_secret_file_path`): `<root>/state/secret-files/<env>`, or, for an
 * agent on the stable launcher (`launch: stable`), the release's own `<build>/secret-files/<env>`: a start of that
 * release reads only its own files, and nothing of an opted-in agent reads `state/secret-files`.
 */
const secretFilePath = (decl: Declaration, env: string, build: string): string =>
  decl.launch === 'stable' ? path.join(build, 'secret-files', env) : path.join(decl.paths.root, 'state', 'secret-files', env);

/**
 * The installed environment holds exactly the declared names, each file-bound name exactly the engine's path for its
 * file; and each such file is there as the engine leaves it: a regular, single-link, agent-owned 0600 file in an
 * agent-owned 0700 directory. Nothing is read from a secret file, and no diagnostic names a value.
 */
function environmentCheck(ctx: Context, build: string): Check[] {
  const files = secretFiles(ctx.decl);
  let ok = false;
  try {
    ok = readSecretEnvironment(path.join(build, 'secrets.env'), ctx.uid, directSecretNames(ctx.decl), ctx.scrubber,
      new Map(files.map(file => [file.env, secretFilePath(ctx.decl, file.env, build)])), secretValueRules(ctx.decl)) !== null;
  } catch { /* a fixed, value-free diagnostic below */ }
  const checks: Check[] = [{ name: 'secrets.env', ok, detail: ok ? 'environment names match' : 'unusable installed environment file' }];
  if (files.length) {
    let private_ = false;
    try {
      const directory = fs.lstatSync(path.dirname(secretFilePath(ctx.decl, files[0]!.env, build)));
      private_ = directory.isDirectory() && directory.uid === ctx.uid && (directory.mode & 0o7777) === 0o700 &&
        files.every(({ env }) => {
          const info = fs.lstatSync(secretFilePath(ctx.decl, env, build));
          return info.isFile() && info.nlink === 1 && info.uid === ctx.uid && (info.mode & 0o7777) === 0o600;
        });
    } catch { /* missing: red below */ }
    checks.push({ name: 'secret_files', ok: private_, detail: private_ ? 'each connector secret file is private to the agent'
      : 'a connector secret file is missing or not a private agent-owned file' });
  }
  return checks;
}

function preparePreflight(ctx: Context): ReturnType<typeof statePreflight> {
  const { decl, uid } = ctx, host = ctx.host ?? realHost;
  for (const directory of [decl.paths.root, ctx.keep, decl.paths.unit_dir, ...(decl.pins.cook ? [path.dirname(cookCheckout(decl))] : [])])
    requireAncestors(path.join(directory, '.path-check'), uid, host);
  const entries = statePreflight(decl, uid, host);
  const file = decl.paths.secrets_file, parent = path.dirname(file);
  const present = occupied(file);
  const check = present ? secretsCheck(secretsFile(ctx)) : null;
  if (check && !check.ok) throw new KitchenError('E_SECRETS', check.detail, { checks: [check], secrets_file: check });
  requireAncestors(file, uid, host);
  if (occupied(parent)) {
    const info = fs.lstatSync(parent);
    if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o7777) !== 0o700)
      throw new KitchenError('E_SECRETS', 'the secrets file directory must be 0700 and owned by this account');
  }
  return entries;
}

const pointer = (ctx: Pick<Context, 'decl'>): string | null => { try { return fs.readlinkSync(path.join(ctx.decl.paths.root, 'current')); } catch { return null; } };

// ---------------------------------------------------------------------------------------------------------------------
// The stable launcher (opt-in per agent: `launch: stable`; src/stable-launch.ts)

/** What the agent's plugin names for a Host with a supported admission preflight (the core names no strategy). */
export interface HostPreflight { readonly script: string; readonly schema: HostAdmissionSchema; }

/** The argv Kitchen hands the engine as `stable_launch.check`; the engine appends the build. Not `verify --local`. */
export const stableLaunchArgv = (keep: string): string[] => [...kitchenEntry(), 'launch-check', '--locator', locatorPath(keep)];

/**
 * The Host admission check the agent's plugin declares (hook `host_admission`: the script inside the Host app and its
 * verdict schema), or null when the plugin has no such capability or names none. The request carries the pinned Host
 * commit as information only; Kitchen requires no particular pin or pair. Throws when the plugin cannot answer.
 */
export function namedPreflight(decl: Declaration, bytes: Buffer | null): HostPreflight | null {
  const pin = decl.plugin;
  if (!pin?.capabilities.includes('host_admission')) return null;
  if (bytes === null) throw new Error('the plugin bytes are not the pinned ones');
  if (!pinnedNode(decl)) throw new Error('the pinned Node is not this one');
  const answer = runPlugin(process.execPath, bytes, pin.sha256,
    { protocol: PROTOCOL, hook: 'host_admission', config: pin.config ?? {}, host: { commit: decl.pins.host.commit } });
  if ('failure' in answer) throw new Error('the plugin answer failed protocol validation: ' + answer.failure);
  return answer.result.preflight;
}

/** The fixed refusal of the opt-in; nothing has been written when it is raised. */
export const OPT_IN_REFUSED = 'launch: stable is refused: ';

/**
 * Resolves the declaration's `launch: stable` opt-in for this op (once) and returns the engine option, or null when the
 * agent has not opted in (today's agents: nothing changes, not a byte). The opt-in is refused (E_DECL, before anything
 * is written) unless the agent's plugin names a Host admission check (`host_admission`, which the memory strategy's
 * plugin answers, for any Host commit). An agent without one gets the build verify only, which Kitchen does not
 * call a check of state compatibility, and keeps the build-bound unit.
 */
export function stableLaunchOf(ctx: Context, pluginBytes: Buffer | null): StableLaunch | null {
  if (ctx.stable !== undefined) return ctx.stable;
  if (ctx.decl.launch !== 'stable') return ctx.stable = null;
  const refuse = (detail: string): never => { throw new KitchenError('E_DECL', OPT_IN_REFUSED + detail, { launch: { opt_in: 'refused', detail } }); };
  if (!ctx.decl.plugin?.capabilities.includes('host_admission'))
    refuse('the agent\'s plugin names no Host admission preflight (capability host_admission); without one an agent has the build verify only, which is not a check of state compatibility');
  let preflight: HostPreflight | null = null;
  try { preflight = namedPreflight(ctx.decl, pluginBytes); }
  catch { refuse('the agent\'s plugin could not name the Host admission preflight'); }
  // Which check runs is the plugin's (script and verdict schema), never a list of pins: the target release's own Host
  // app then carries that script or is refused at prepare (script-missing: not activatable), at any pin.
  if (preflight === null) refuse('the agent\'s plugin names no Host admission check (script and verdict schema) for this release');
  return ctx.stable = { check: stableLaunchArgv(ctx.keep) };
}

/** The stable unit file and the root's launcher, as the engine writes them. */
const stableFiles = (decl: Declaration, unit: string) => {
  const launcher = path.join(decl.paths.root, 'launch');
  return { unit: path.join(decl.paths.unit_dir, unit), unitText: unitText(launcher, COOK_RUN_ARGS), formerUnitText: formerUnitText(launcher, COOK_RUN_ARGS),
    launcher, launcherText: launcherText(decl.paths.root) };
};
/** What `start` alone repairs: the stable unit is exactly the one an earlier Kitchen release wrote, without UnsetEnvironment=. */
export const FORMER_UNIT_DETAIL = 'the stable unit is the one an earlier connectome-kitchen release wrote, without UnsetEnvironment= (the manager\'s environment still '
  + 'reaches the launcher, run.sh and the Host): run connectome start, which rewrites it, reloads and restarts the service; '
  + 'update and verify do not rewrite it, and remove retires it as it is';
/** A stable agent whose unit file is exactly the former text (no UnsetEnvironment=), owned by this account. */
export function formerStableUnit(decl: Declaration, unit: string, uid: number): boolean {
  if (decl.launch !== 'stable') return false;
  const files = stableFiles(decl, unit);
  return holds(files.unit, files.formerUnitText, uid, 0o644);
}
const holds = (file: string, text: string, uid: number, mode: number): boolean => {
  try {
    const info = fs.lstatSync(file);
    return info.isFile() && info.uid === uid && (info.mode & 0o7777) === mode && fs.readFileSync(file, 'utf8') === text;
  } catch { return false; }
};

/**
 * The manager loaded the stable unit: the root's unit file, with no drop-in and no environment file,
 * and nothing pending. It names no release: `current` (the check) and `admitted` (the run) do.
 */
function stableFragment(ctx: Pick<Context, 'decl' | 'unit'>, state: Readonly<Record<typeof RELEASE_PROPERTIES[number], string>>): boolean {
  const { unit } = stableFiles(ctx.decl, ctx.unit);
  return state.LoadState === 'loaded' && state.FragmentPath === unit && state.DropInPaths.trim() === '' && state.EnvironmentFiles === '';
}

/** Readers of a deployed unit: the build-bound link and drop-in, or (stable) the unit file of the root. */
function fragmentShows(ctx: Pick<Context, 'decl' | 'unit'>, build: string, state: Readonly<Record<typeof RELEASE_PROPERTIES[number], string>>): boolean {
  return ctx.decl.launch === 'stable' ? stableFragment(ctx, state) && pointer(ctx) !== null : releaseFragment(ctx, build, state);
}

/** `<root>/admitted`: the release the last launch check admitted (the one a `run` starts), its check revision and nonce. */
export function readAdmitted(root: string, uid: number): { release: string; check_sha256: string; nonce: string } | null {
  try {
    const file = path.join(root, ADMITTED), info = fs.lstatSync(file);
    if (!info.isFile() || info.uid !== uid) return null;
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    if (lines.length !== 4 || lines[3] !== '' || !path.isAbsolute(lines[0]!) || !/^[0-9a-f]{64}$/u.test(lines[1]!) || !/^[0-9a-f]{32}$/u.test(lines[2]!)) return null;
    return { release: lines[0]!, check_sha256: lines[1]!, nonce: lines[2]! };
  } catch { return null; }
}

/** What verify, start and readback report of a stable unit: the unit file and launcher on disk and loaded, as written. */
function stableUnitReport(ctx: Context): Check {
  const name = 'unit.launch', files = stableFiles(ctx.decl, ctx.unit);
  let link = false;
  try { link = fs.lstatSync(files.unit).isSymbolicLink(); } catch { /* absent */ }
  if (link) return { name, ok: false, detail: 'the deployed unit is bound to a build (a link and drop-ins): launch: stable needs the one-time migration, which connectome-kitchen does not do' };
  if (holds(files.unit, files.formerUnitText, ctx.uid, 0o644)) return { name, ok: false, detail: FORMER_UNIT_DETAIL };
  if (!holds(files.unit, files.unitText, ctx.uid, 0o644) || !holds(files.launcher, files.launcherText, ctx.uid, 0o700))
    return { name, ok: false, detail: 'the stable unit file or the root\'s launcher is missing or not the bytes the engine writes' };
  const state = showUnitProperties(guardArgv(ctx.unit, ctx.decl.tools.systemctl, 'readonly', '/dev/null'), ctx.unit, [...RELEASE_PROPERTIES]);
  if (!state || state.NeedDaemonReload !== 'no' || !stableFragment(ctx, state))
    return { name, ok: false, detail: 'the service manager has not loaded the stable unit as written (fragment, no drop-in, no environment file, no pending reload)' };
  return { name, ok: true, detail: 'the unit runs the launch check of the release current names before every start (ExecCondition), and the release that check admitted' };
}

/** What an opted-in agent's receipts say of its launcher: which release current names, and which one the last check admitted. */
function launchView(ctx: Pick<Context, 'decl' | 'uid'>) {
  const root = ctx.decl.paths.root;
  return { stable: true, current: pointer(ctx), admitted: readAdmitted(root, ctx.uid), hold: occupied(path.join(root, HOLD)) };
}

/** Kitchen's record of a release's Host admission at prepare: `<keep>/admissions/<id>.json` (the verdict only). */
const admissionRecordPath = (keep: string, id: string): string => path.join(keep, 'admissions', id + '.json');
export interface AdmissionRecord {
  schema: 'connectome.kitchen-host-admission/v1'; request_id: string; phase: 'prepare'; preliminary: true; script: string;
  host_commit: string; ok: boolean; reason: string | null; codes: readonly string[]; checks: HostAdmissionVerdict['checks']; made_at: string;
}
export function readAdmissionRecord(keep: string, id: string): AdmissionRecord | null {
  try {
    const data = JSON.parse(openedBytes(admissionRecordPath(keep, id), process.geteuid!(), 0o600, 1 << 20).toString('utf8')) as AdmissionRecord;
    return data.schema === 'connectome.kitchen-host-admission/v1' && data.request_id === id && typeof data.ok === 'boolean' ? data : null;
  } catch { return null; }
}
/** The fixed words of a verdict: green, or the reason and the schema's codes. */
const admissionWords = (verdict: Pick<AdmissionRecord, 'ok' | 'reason' | 'codes'>): string => verdict.ok ? 'admitted'
  : 'refused ' + refusalWords(verdict);

/** verify: a release of an opted-in agent is activatable only on a green recorded Host admission of its prepare. */
function admissionCheck(ctx: Context, id: string): Check {
  const record = readAdmissionRecord(ctx.keep, id);
  if (record === null) return { name: 'host.admission', ok: false, detail: 'release ' + id + ': no Host admission recorded at prepare: run prepare (not activatable)' };
  return { name: 'host.admission', ok: record.ok, detail: 'release ' + id + ': the Host admission at prepare ' + admissionWords(record)
    + (record.ok ? '; preliminary: every start runs a fresh one against DATA_DIR (the launch check)' : ': not activatable') };
}

/**
 * prepare, opted in: the Host admission of the prepared release B, before anything activates it. It reads only (its
 * runtime recipe, DATA_DIR, the Host app of B) and touches no live release: no current move, no unit write, no start.
 * Its environment is B's as the launcher will give it, from what prepare has: the unit's names, B's launch.env values,
 * the operator secrets file's direct values and B's own secret-file paths. It is preliminary: the delivered secrets and
 * DATA_DIR may change before the start, whose launch check runs a fresh admission of B; that one decides.
 */
function prepareAdmission(ctx: Context, id: string, build: string, pluginBytes: Buffer | null, values: ReadonlyMap<string, string>): AdmissionRecord {
  const { decl } = ctx;
  let preflight: HostPreflight | null = null;
  try { preflight = namedPreflight(decl, pluginBytes); } catch { /* refused below */ }
  let verdict: HostAdmissionVerdict;
  if (preflight === null) verdict = { ok: false, reason: 'script-missing', status: null, codes: [], checks: [] };
  else {
    const env: Record<string, string> = { HOME: decl.home, USER: decl.user, LOGNAME: decl.user, PATH: UNIT_PATH, DATA_DIR: decl.paths.data_dir };
    if (offersCodexLogin(decl)) env['CODEX_HOME'] = codexHome(decl);
    const codex = ctx.agentClis?.['codex']?.path;
    if (offersCodexLogin(decl) && codex !== undefined) env['CODEX_BINARY'] = codex;
    for (const name of directSecretNames(decl)) { const value = values.get(name); if (value !== undefined) env[name] = value; }
    for (const file of secretFiles(decl)) env[file.env] = secretFilePath(decl, file.env, build);
    try {
      verdict = runHostAdmission({ ...(!decl.pins.cook && { prebuilt: true }), bun: hostBun(decl, build), app: hostAppDir(build, readLock(build, ctx.uid), ctx.uid),
        script: preflight.script, schema: preflight.schema, dataDir: decl.paths.data_dir, recipe: runtimeRecipePath(decl.paths.root, id), env });
    } catch { verdict = { ok: false, reason: 'start-failed', status: null, codes: [], checks: [] }; }
  }
  const record: AdmissionRecord = { schema: 'connectome.kitchen-host-admission/v1', request_id: id, phase: 'prepare', preliminary: true,
    script: preflight?.script ?? '', host_commit: decl.pins.host.commit, ok: verdict.ok, reason: verdict.ok ? null : verdict.reason,
    codes: verdict.ok ? [] : verdict.codes, checks: verdict.checks, made_at: new Date().toISOString() };
  writePrivate(admissionRecordPath(ctx.keep, id), JSON.stringify(record, null, 2) + '\n');
  ctx.changes.push('host admission record ' + id);
  return record;
}

// ---------------------------------------------------------------------------------------------------------------------
// The local check of every start

const LOCAL_CHECK_DROPIN = '50-kitchen-local-check.conf';
const SYSTEMD_WORD = /^\/[A-Za-z0-9_./:@+-]+$/u;

/**
 * On every start of the unit, by kitchen or by the service manager itself (a restart on failure, a boot, an operator's
 * `systemctl --user restart`), kitchen's local checks run before the Host: `ExecStartPre=` runs `connectome verify --local`
 * (no build, no engine plan, no Review, no model call), and a red check fails the start. It is kitchen's own drop-in
 * beside the engine's `90-connectome-env.conf`; the drop-in is not an engine-managed artifact.
 */
export function localCheckDropin(ctx: Context): { file: string; body: string } {
  const words = [ctx.decl.tools.env, ctx.decl.home, process.execPath, CLI_PATH, locatorPath(ctx.keep)];
  if (!words.every(word => SYSTEMD_WORD.test(word)))
    throw new KitchenError('E_HOST_PREREQ', 'the local check of every start needs connectome-kitchen\'s runtime, the kitchen CLI and the root at paths without whitespace or special characters');
  return { file: path.join(ctx.decl.paths.unit_dir, ctx.unit + '.d', LOCAL_CHECK_DROPIN),
    body: '# Written by kitchen: its local checks run before the Host on every start of this unit. A red check fails the start.\n'
      + '[Service]\nExecStartPre=' + localCheckCommand(ctx) + '\n' };
}
/** The command line of the local check, as the drop-in has it and the service manager shows it (`argv[]=`). */
const localCheckCommand = ({ decl, keep }: Context): string => [decl.tools.env, '-i', 'HOME=' + decl.home, 'USER=' + decl.user,
  'LOGNAME=' + decl.user, 'PATH=/usr/bin:/bin', 'LC_ALL=C', ...kitchenEntry(), 'verify', '--local', '--locator', locatorPath(keep)].join(' ');

/**
 * Kitchen's ownership record of the drop-in (`<root>/kitchen/local-check.json`): the digests of every body kitchen has
 * published at that path, the next one written BEFORE it is published. A file at the drop-in path is kitchen's only if
 * its bytes are one of them, or exactly the body kitchen would write now. Anything else there is the operator's.
 * Kitchen never replaces a body at that path, not even one of its own. See docs/kitchen-cli.md, "Updating the local check".
 */
interface LocalCheckRecord { schema: 'connectome.kitchen-local-check/v1'; file: string; sha256s: string[]; }
const localCheckRecordPath = (ctx: Context): string => path.join(ctx.keep, 'local-check.json');
function readLocalCheckRecord(ctx: Context, file: string): LocalCheckRecord | null {
  try {
    const data = JSON.parse(openedBytes(localCheckRecordPath(ctx), ctx.uid, 0o600, 1 << 20).toString('utf8')) as LocalCheckRecord;
    return Object.keys(data).length === 3 && data.schema === 'connectome.kitchen-local-check/v1' && data.file === file &&
      Array.isArray(data.sha256s) && data.sha256s.length >= 1 && data.sha256s.length <= 8 &&
      data.sha256s.every(entry => typeof entry === 'string' && /^[0-9a-f]{64}$/u.test(entry)) ? data : null;
  } catch { return null; }
}
/** Records `digest` as kitchen's; the write is an effect of the op the moment it is made (`changes`), whatever follows. */
function claimLocalCheck(ctx: Context, file: string, digest: string): void {
  const owned = readLocalCheckRecord(ctx, file)?.sha256s ?? [];
  const record: LocalCheckRecord = { schema: 'connectome.kitchen-local-check/v1', file, sha256s: [...owned.filter(entry => entry !== digest), digest].slice(-8) };
  const text = JSON.stringify(record, null, 2) + '\n';
  try { if (fs.readFileSync(localCheckRecordPath(ctx), 'utf8') === text) return; } catch { /* not there yet */ }
  writePrivate(localCheckRecordPath(ctx), text);
  ctx.changes.push('ownership record ' + localCheckRecordPath(ctx));
}

type DropinState = { kind: 'absent' } | { kind: 'current' } | { kind: 'ours-other' } | { kind: 'unmanaged' };
/** What is at the drop-in path: nothing, kitchen's current body, a body kitchen published earlier, or someone else's. */
function dropinState(ctx: Context): DropinState {
  const { file, body } = localCheckDropin(ctx);
  let info: fs.Stats;
  try { info = fs.lstatSync(file); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'absent' }; return { kind: 'unmanaged' }; }
  if (!info.isFile() || info.uid !== ctx.uid) return { kind: 'unmanaged' };
  const bytes = fs.readFileSync(file);
  if (bytes.toString('utf8') === body) return { kind: 'current' };
  return readLocalCheckRecord(ctx, file)?.sha256s.includes(sha256(bytes)) ? { kind: 'ours-other' } : { kind: 'unmanaged' };
}

/** Whether the local check is on disk as `start` would install it, for this declaration (bytes only). */
function localCheckOnDisk(ctx: Context): boolean {
  try { return dropinState(ctx).kind === 'current' && locatorMatches(ctx.keep, ctx.decl, ctx.uid); } catch { return false; }
}

/**
 * The service manager's `ExecStartPre` property, record by record: systemd shows each command as
 * `{ path=<file> ; argv[]=<words> ; ignore_errors=<yes|no> ; ... }`. Whitespace around the braces and the `;`
 * separators is not significant. Anything that does not read as such records (a brace or a `;` inside a command line,
 * a field without `=`, a record without `path`, `argv[]` or `ignore_errors`) is `null`: not understood, so not taken up.
 */
export function execRecords(value: string): { path: string; argv: string; ignore_errors: string }[] | null {
  const text = value.trim();
  if (text === '') return [];
  const records: { path: string; argv: string; ignore_errors: string }[] = [];
  const shape = /\{([^{}]*)\}\s*/gyu;
  let at = 0;
  for (let match; (match = shape.exec(text)) !== null;) {
    at = shape.lastIndex;
    const fields = new Map<string, string>();
    for (const field of match[1]!.split(';')) {
      const word = field.trim();
      const equals = word.indexOf('=');
      if (equals <= 0) return null;
      const key = word.slice(0, equals);
      if (fields.has(key)) return null;
      fields.set(key, word.slice(equals + 1));
    }
    const file = fields.get('path'), argv = fields.get('argv[]'), ignore = fields.get('ignore_errors');
    if (file === undefined || argv === undefined || (ignore !== 'yes' && ignore !== 'no')) return null;
    records.push({ path: file, argv, ignore_errors: ignore });
  }
  return at === text.length ? records : null;
}

/**
 * Whether the service manager has taken the local check up: matching bytes on disk are not enough. The manager
 * must list the drop-in among the unit's `DropInPaths`, show kitchen's command among its effective `ExecStartPre` as a
 * BLOCKING command (`ignore_errors=no` in the same record: a failure fails the start), and not need a daemon-reload
 * (`NeedDaemonReload=no`): only then does its next start run the check before the Host and stop on a red one. A value
 * kitchen cannot read as records is not taken up (fail closed).
 */
export function localCheckLoaded(ctx: Context): { loaded: boolean; detail: string } {
  const { file } = localCheckDropin(ctx);
  const show = (property: string) => showUnit(guardArgv(ctx.unit, ctx.decl.tools.systemctl, 'readonly', '/dev/null'), ctx.unit, property);
  const dropins = show('DropInPaths'), pre = show('ExecStartPre'), pending = show('NeedDaemonReload');
  if (dropins === null || pre === null || pending === null) return { loaded: false, detail: 'the service manager did not answer for the unit' };
  if (!dropins.split(/\s+/u).includes(file)) return { loaded: false, detail: 'the service manager has not loaded the drop-in (DropInPaths): a daemon-reload is pending' };
  const records = execRecords(pre);
  if (records === null) return { loaded: false, detail: 'the service manager\'s ExecStartPre is not in a form kitchen reads ({ path=... ; argv[]=... ; ignore_errors=... }): not counted as taken up' };
  const command = localCheckCommand(ctx);
  const mine = records.filter(record => record.argv === command && record.path === ctx.decl.tools.env);
  if (mine.length === 0) return { loaded: false, detail: 'the service manager\'s effective ExecStartPre does not hold kitchen\'s local check for this declaration (a later drop-in may reset ExecStartPre=)' };
  if (!mine.some(record => record.ignore_errors === 'no'))
    return { loaded: false, detail: 'the service manager runs kitchen\'s local check with its failure ignored (ignore_errors=yes, an ExecStartPre=- line): a red check would not stop the start' };
  if (pending !== 'no') return { loaded: false, detail: 'the service manager needs a daemon-reload for this unit (NeedDaemonReload=' + pending + ')' };
  return { loaded: true, detail: 'loaded by the service manager (DropInPaths; ExecStartPre holds it with ignore_errors=no; NeedDaemonReload=no)' };
}

/** The unit's local check as `verify` and `readback` report it: on disk for this declaration, and taken up. */
function localCheckReport(ctx: Context): Check {
  const name = 'unit.local_check';
  if (!localCheckOnDisk(ctx)) {
    const state = (() => { try { return dropinState(ctx).kind; } catch { return 'unmanaged'; } })();
    return { name, ok: false, detail: state === 'unmanaged' ? 'something kitchen did not write is at the local check\'s drop-in path: start refuses to replace it'
      : state === 'ours-other' ? 'the local check\'s drop-in is one kitchen published earlier, for another installation of connectome-kitchen, Node or root: kitchen does not replace it; update it as docs/kitchen-cli.md says ("Updating the local check")'
        : !locatorMatches(ctx.keep, ctx.decl, ctx.uid) ? 'the deployed unit\'s local check has no matching locator: start refuses rather than recreating it'
          : 'the drop-in for the unit\'s local check is missing' };
  }
  const uptake = localCheckLoaded(ctx);
  return { name, ok: uptake.loaded, detail: uptake.loaded ? 'the unit runs connectome verify --local for this declaration before the Host on every start; ' + uptake.detail
    : 'on disk, and not taken up: ' + uptake.detail + '; start reloads it' };
}

/**
 * Installs the local check: the locator, then the drop-in, each change recorded the moment it is made. A file
 * at the drop-in path that kitchen did not write refuses before anything is written (`E_UNIT_CONFLICT`); so does a body
 * kitchen published earlier that is not the one it would write now: kitchen cannot replace a file conditionally and
 * atomically (an operator saving it between kitchen's look and its rename would lose the edit), so that update is the
 * operator's. Only a first claim is published, with a no-replace rename.
 */
function installLocalCheck(ctx: Context, { upgrade, stopped }: { upgrade: boolean; stopped: boolean }): void {
  const { file, body } = localCheckDropin(ctx);
  const before = dropinState(ctx);
  if (before.kind === 'unmanaged')
    throw new KitchenError('E_UNIT_CONFLICT', 'something kitchen did not write is at the drop-in path of the local check (' + LOCAL_CHECK_DROPIN + '): it is not replaced; nothing was written');
  if (before.kind === 'ours-other')
    throw new KitchenError('E_UNIT_CONFLICT', 'the drop-in of the local check (' + LOCAL_CHECK_DROPIN + ') is a body kitchen published earlier, not the one it would write now (the installation of connectome-kitchen, Node or the root moved): kitchen does not replace it; nothing was written. Update it as docs/kitchen-cli.md says ("Updating the local check")');
  if (upgrade) {
    // Only the operator can move an earlier drop-in aside. Never adopt a file or
    // recreate the locator during an upgrade, even if the unit is stopped.
    const record = readLocalCheckRecord(ctx, file);
    if (!record || !locatorMatches(ctx.keep, ctx.decl, ctx.uid) ||
        (before.kind === 'current' && !record.sha256s.includes(sha256(body))))
      throw new KitchenError('E_UNIT_CONFLICT', 'an upgrade requires the recorded local check and matching locator');
    if (before.kind === 'current') return;
    if (!stopped) throw new KitchenError('E_UNIT_CONFLICT', 'only a stopped upgrade may claim a missing local-check drop-in');
  } else {
    publishLocator(ctx.keep, ctx.decl, ctx.uid, change => ctx.changes.push(change));
    if (before.kind === 'current') { claimLocalCheck(ctx, file, sha256(body)); return; }
  }
  const directory = path.dirname(file);
  if (!occupied(directory)) { make_directory(directory); ctx.changes.push('directory ' + directory); }
  const info = fs.lstatSync(directory);
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== ctx.uid) throw new KitchenError('E_HOST_PREREQ', 'the unit\'s drop-in directory must be a real directory of this account');
  claimLocalCheck(ctx, file, sha256(body));
  const temporary = path.join(directory, '.' + LOCAL_CHECK_DROPIN + '.' + randomBytes(6).toString('hex'));
  try {
    fs.writeFileSync(temporary, body, { mode: 0o644, flag: 'wx' });
    fs.chmodSync(temporary, 0o644);
    if (renameNoReplace(ctx.decl.tools.bun, temporary, file) === 'exists')
      throw new KitchenError('E_UNIT_CONFLICT', 'something appeared at the drop-in path of the local check while kitchen wrote it: it is not replaced');
  } finally { if (occupied(temporary)) fs.rmSync(temporary, { force: true }); }
  ctx.changes.push('local check ' + file);
}

/**
 * The local check's own drop-in is removed again where a first start failed and took the unit back out: kitchen's
 * bytes only. The file is first renamed aside (a name the manager does not load), and only the renamed file is read:
 * what kitchen then unlinks is exactly what it read. A file that turns out not to be kitchen's is put back with a
 * no-replace rename, or, if something is at the path again by then, left aside and reported, never deleted.
 */
function removeLocalCheck(ctx: Context): string | null {
  const { file } = localCheckDropin(ctx);
  const state = dropinState(ctx).kind;
  if (state !== 'current' && state !== 'ours-other') return null;
  const aside = path.join(path.dirname(file), '.' + LOCAL_CHECK_DROPIN + '.removed-' + randomBytes(6).toString('hex'));
  try { if (renameNoReplace(ctx.decl.tools.bun, file, aside) === 'exists') return null; }
  catch { return occupied(file) ? 'the local check\'s drop-in could not be moved aside to be removed: it is left in place' : null; }
  let ours = false;
  try {
    const info = fs.lstatSync(aside);
    ours = info.isFile() && info.uid === ctx.uid && (readLocalCheckRecord(ctx, file)?.sha256s.includes(sha256(fs.readFileSync(aside))) === true);
  } catch { ours = false; }
  if (!ours) {
    if (renameNoReplace(ctx.decl.tools.bun, aside, file) === 'exists') return 'a file that is not kitchen\'s was at the local check\'s drop-in path; it is kept at ' + aside;
    return null;
  }
  fs.rmSync(aside, { force: true });
  try { fs.rmdirSync(path.dirname(file)); } catch { /* not empty, or gone */ }
  return 'local check removed again: the first start was taken back';
}

function guard(ctx: Context, mode: GuardMode, ...args: string[]): ReturnType<typeof spawnSync> {
  const [node, ...prefix] = guardArgv(ctx.unit, ctx.decl.tools.systemctl, mode, path.join(ctx.keep, 'systemctl-calls.log'));
  return spawnSync(node!, [...prefix, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 120000 });
}

// ---------------------------------------------------------------------------------------------------------------------
// The ops

function lingerPlan(decl: Declaration): Record<string, unknown> {
  const enabled = lingerCheck(decl).ok;
  return enabled || MAC ? { state: enabled ? 'yes' : 'no', step: null }
    : { state: 'no', step: { op: 'prepare', command: lingerCommand(decl), run: 'when prepare preflight is green' } };
}

/** The runtime is this process's executable (Bun, or a Node a template declares); either pin form (system-tools.ts). */
const pinnedNode = (decl: Declaration): boolean => runtimeAccepted(decl);

function pluginAgent(decl: Declaration) {
  const { provider, model, binding } = decl.agent;
  return { name: decl.name, provider, model, ...(binding && !implicitBinding(binding) && { binding }) };
}

function pluginCheckRequest(ctx: Context, recipe: RecipeFacts, phase:
  { phase: 'plan' | 'local' } | { phase: 'verify'; binding_switch?: BindingSwitch } | { phase: 'prepare'; fresh: readonly string[] } |
  { phase: 'upgrade'; transition: Extract<CheckRequest, { phase: 'upgrade' }>['transition'] },
  targets = Object.fromEntries(stateTargets(ctx.decl).map(t => [t.key, inUse(ctx.decl, t)]))): CheckRequest {
  const { decl } = ctx;
  const agent = { ...pluginAgent(decl), secrets: decl.agent.secrets ?? [] };
  const { data_dir, ...state } = targets;
  return {
    protocol: PROTOCOL, hook: 'check', config: decl.plugin?.config ?? {}, agent, git: decl.git ?? null,
    paths: { data_dir: data_dir!, state }, recipe: parseRecipe(recipe.bytes),
    unit_env: { HOME: decl.home, USER: decl.user, LOGNAME: decl.user, PATH: UNIT_PATH },
    tools: { git: decl.tools.git }, externals: Object.fromEntries(Object.entries(decl.externals ?? {})
      .map(([name, { package: _pkg, node: _node, ...pin }]) => [name, pin])),
    ...phase,
  };
}

function checkPlugin(ctx: Context, bytes: Buffer | null, recipe: RecipeFacts | null,
  phase: 'plan' | 'verify' | 'local' | 'prepare',
  view?: { paths: Readonly<Record<string, string>>; fresh: readonly string[] }): Check[] {
  const pin = ctx.decl.plugin;
  if (!pin) return [];
  if (bytes === null) return [pluginFailure('digest')];
  if (!recipe || !pin.capabilities.includes('check')) return [];
  if (!pinnedNode(ctx.decl)) return [pluginFailure('node_pin')];
  const request = pluginCheckRequest(ctx, recipe, phase === 'prepare' ? { phase, fresh: view!.fresh }
    : phase === 'verify' ? { phase, ...(ctx.bindingSwitch && { binding_switch: ctx.bindingSwitch.pair }) } : { phase }, view?.paths);
  const answer = runPlugin(process.execPath, bytes, pin.sha256, request);
  return 'failure' in answer ? [pluginFailure(answer.failure)] : templateChecks(answer.result.checks);
}

/** `plan`: what prepare would do. Writes nothing; the engine runs in check mode without its lock. */
export async function plan(ctx: Context, previewStore?: string): Promise<Outcome> {
  if (!ctx.bindingSwitch) preventDirectSwitch(ctx);
  const { decl } = ctx;
  const verified = requireShared(decl);
  const preview = previewStore !== undefined && !checkInputs(decl, ctx.uid).every(row => row.ok);
  const inputDecl = preview ? { ...decl, inputs: { dir: previewStore } } : decl;
  const plugin = readPluginObject(inputDecl, ctx.uid, PLUGIN_LIMIT);
  const inputs = requireInputs(inputDecl, ctx.uid, plugin?.row);
  const recipe = checkRecipe(inputDecl);
  const clis = await selectClis(ctx, inputDecl);
  stableLaunchOf(ctx, plugin?.bytes ?? null);
  const host = hostChecks(ctx, true);
  const body = engineRequest(ctx, recipe, 'readonly', '/dev/null');
  const named = nameBuild(ctx, body);
  const secretsThere = occupied(decl.paths.secrets_file);
  const secret = secretsThere ? secretsCheck(secretsFile(ctx)) : null;
  // Keep the candidate's real request ID/policy; only the read-only engine call
  // for an unstaged candidate must point its archive readers at the scratch store.
  const engineBody = preview ? engineRequest({ ...ctx, decl: inputDecl }, recipe, 'readonly', '/dev/null') : body;
  const called = secret?.ok ? callEngine(ctx, 'plan', engineBody) : null;
  const resources = statePreflight(decl, ctx.uid, ctx.host ?? realHost)
    .map(({ target, present }) => ({ key: target.key, path: target.path, kind: target.kind,
      would: present ? 'verify (created by this kitchen earlier)' : 'create', seed_commit: target.seed?.commit ?? null,
      ...(target.init && !present ? { init: Object.keys(target.init).join() + ': the pinned runtime mints a new bundle_uid in the scratch' } : {}) }));
  const engine = called === null
    ? { deferred: 'the secrets file is not there yet, and the engine plans only with one; prepare writes {} (0600, in a 0700 directory) and then asks the engine' }
    : plain(called.core) as Record<string, unknown>;
  const prepare = (engine['prepare'] ?? null) as Record<string, unknown> | null;
  const checks = [...(secret ? [secret] : []), ...externalChecks(ctx, null, verified), ...checkPlugin(ctx, plugin?.bytes ?? null, recipe, 'plan')];
  const core = { externals: externalsReceipt(ctx, checks), checks, changed: false, ...(preview ? { preview_inputs: true } : {}), request_id: named.request_id, build_dir: named.request_id === null ? null : path.join(decl.paths.root, 'builds', named.request_id),
    would_prepare: prepare ? prepare['changed'] === true || resources.some(resource => resource.would === 'create')
      || (named.request_id !== null && strandedImport(ctx, named.request_id)) : true, secrets_file: secret ?? { values: 'invalid', detail: 'absent: prepare creates {}' },
    ...(Object.keys(clis).length ? { agent_clis: clis } : {}),
    ...cliSkipReceipt(ctx),
    ...(ctx.stable ? { launch: { stable: true, check: ctx.stable.check } } : {}),
    engine: { plan: engine }, inputs: inputs.map(inputView), ...hostGitPlan(decl), host, state: resources, network: networkOf(ctx, named.request_id),
    linger: decl.launch === 'tui' ? { required: false } : lingerPlan(decl),
    cook: decl.pins.cook ? { checkout: cookCheckout(decl), commit: decl.pins.cook.commit, reviewed_tree_of: COOK_COMMIT } : null };
  if (secret && !secret.ok) return { core: { ...core, error_code: 'E_SECRETS', msg: secret.detail }, status: 2 };
  if (checks.some(check => !check.ok && check.name.startsWith('template.')))
    return { core: { ...core, error_code: 'E_CHECK', msg: 'a template check is red' }, status: 3 };
  if (named.request_id === null) return { core: { ...core, error_code: 'E_ENGINE', msg: 'the engine refuses this request', engine_error_code: named.error_code ?? null }, status: 1 };
  if (called !== null && called.status !== 0) return { core: { ...core, error_code: 'E_ENGINE', msg: called.secretFileRefusal ?? 'the engine refused the plan', engine_error_code: engine['error_code'] ?? null }, status: 1 };
  if (offlineRefused(ctx, named.request_id))
    return { core: { ...core, would_prepare: 'refuse (E_OFFLINE)', error_code: 'E_OFFLINE', msg: 'build.network is none, and this build exists without a record of being made offline: prepare would refuse' }, status: 1 };
  return { core, status: 0 };
}

function layOutCook(ctx: Context, log: (line: Record<string, unknown>) => void = () => {}): Record<string, unknown> {
  const { decl } = ctx;
  const pin = decl.pins.cook!;
  const target = cookCheckout(decl);
  const bundle = inputPath(decl, pin);
  const verifyCheckout = (directory: string): boolean => {
    const head = git(decl.tools.git, ['-C', directory, 'rev-parse', 'HEAD']);
    const status = git(decl.tools.git, ['-C', directory, 'status', '--porcelain', '--untracked-files=normal']);
    return head.status === 0 && head.stdout.trim() === pin.commit && status.status === 0 && status.stdout.trim() === '' && fs.existsSync(path.join(directory, 'bin', 'cook'));
  };
  const parent = path.dirname(target);
  const prefix = '.' + pin.commit.slice(0, 12) + '.kitchen-new-';
  if (occupied(target)) {
    if (!verifyCheckout(target)) throw new KitchenError('E_INPUT_DIGEST', 'the laid-out cook checkout is not pins.cook.commit, or not clean; not repaired');
    // As for the pack: a layout interrupted after publication leaves a journaled scratch, recovered or counted on reuse.
    const recovery = recoverScratch(decl, parent, prefix, ctx.uid, log);
    if (recovery.recovered) ctx.changes.push('removed ' + recovery.recovered + ' temporary cook checkout(s) of an interrupted prepare');
    return { path: target, created: false, commit: pin.commit, recovered_temporary: recovery.recovered, uncertain_temporary_left: recovery.uncertain };
  }
  if (!occupied(parent)) ctx.changes.push('directory ' + parent);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const recovery = recoverScratch(decl, parent, prefix, ctx.uid, log);
  const temporary = journaledScratch(decl, parent, prefix, 'cook checkout');
  const scratch = temporary.dir;
  try {
    for (const args of [['clone', '--quiet', '--no-checkout', '--no-hardlinks', bundle, scratch + '/c'], ['-C', scratch + '/c', 'bundle', 'verify', '--quiet', bundle],
      ['-C', scratch + '/c', 'checkout', '--quiet', '--detach', pin.commit]]) {
      if (git(decl.tools.git, args).status !== 0) throw new KitchenError('E_INPUT_DIGEST', 'the cook bundle does not give pins.cook.commit');
    }
    if (!verifyCheckout(scratch + '/c')) throw new KitchenError('E_INPUT_DIGEST', 'the cook bundle does not give a clean checkout of pins.cook.commit with bin/cook');
    // No-replace, as the pack: what arrived at the path meanwhile is not replaced, and must itself be the pinned checkout.
    if (renameNoReplace(decl.tools.bun, scratch + '/c', target) === 'exists' && !verifyCheckout(target))
      throw new KitchenError('E_INPUT_DIGEST', 'something that is not the pinned cook checkout appeared at its path; not replaced');
  } finally { temporary.release(); }
  if (recovery.recovered) ctx.changes.push('removed ' + recovery.recovered + ' temporary cook checkout(s) of an interrupted prepare');
  ctx.changes.push('cook checkout ' + target);
  return { path: target, created: true, commit: pin.commit, recovered_temporary: recovery.recovered, uncertain_temporary_left: recovery.uncertain };
}

const CHILD_TREE_REFUSAL = 'the recipe names fleet child recipes (modules.fleet.children), which Cook walks and connectome-kitchen does not: '
  + 'connectome-kitchen declares no runtime-only agent secret to Cook for such a recipe tree, and the lock Cook made omits one; '
  + 'connector_secrets with runtime-only agent secrets is unsupported with child recipes unless a walked recipe declares each name';

const LOCK_READ_LIMIT = 4 * 1024 * 1024;
/**
 * Whether the lock file positively lacks one of `names` in its `credentials` and `requirements[].envName`, as read_lock
 * checks them (src/lock.ts, 'lock omits a declared required secret'). False whenever that is not established: no names,
 * an unreadable, unsafe, oversized or malformed lock. Names only; no value is read out of the lock.
 */
function lockOmitsAny(file: string, uid: number, names: readonly string[]): boolean {
  if (names.length === 0) return false;
  let lock: Json;
  try {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const info = fs.fstatSync(fd);
      if (!info.isFile() || info.uid !== uid || info.nlink !== 1 || info.size > LOCK_READ_LIMIT) return false;
      const bytes = Buffer.alloc(info.size);
      for (let at = 0; at < bytes.length;) {
        const n = fs.readSync(fd, bytes, at, bytes.length - at, null);
        if (n === 0) return false;
        at += n;
      }
      lock = parseJson(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } finally { fs.closeSync(fd); }
  } catch { return false; }
  if (!isObj(lock) || !Array.isArray(lock.credentials) || !Array.isArray(lock.requirements)) return false;
  const declared = new Set<Json>(lock.credentials.filter(name => typeof name === 'string'));
  for (const requirement of lock.requirements) {
    if (!isObj(requirement) || typeof requirement.envName !== 'string') return false;
    declared.add(requirement.envName);
  }
  return names.some(name => !declared.has(name));
}

/** Prepare all state first, then ensure the secrets file and ask the engine to build without activating. */
export async function prepare(ctx: Context, updateLockHeld = false): Promise<Outcome> {
  const { decl } = ctx;
  if (!updateLockHeld) preventDirectSwitch(ctx);
  requireShared(decl);
  const plugin = readPluginObject(decl, ctx.uid, PLUGIN_LIMIT);
  const inputs = requireInputs(decl, ctx.uid, plugin?.row);
  if (plugin?.bytes === null) throw new KitchenError('E_STATE_CHECK', 'template.plugin: digest',
    { checks: [pluginFailure('digest')], inputs: inputs.map(inputView) });
  const bytes = plugin?.bytes ?? null;
  const recipe = checkRecipe(decl);
  // An opt-in to the stable launcher is refused here, before anything is written, unless it can hold.
  stableLaunchOf(ctx, bytes);
  const host = hostChecks(ctx, false);
  const badHost = host.find(check => !check.ok);
  if (badHost) throw new KitchenError('E_HOST_PREREQ', badHost.detail, { host });
  if (decl.pins.cook && decl.build.network === 'none' && !canIsolateNetwork())
    throw new KitchenError('E_OFFLINE', 'build.network is none, and this host cannot give cook a network namespace of its own (unshare --map-current-user --net); declare build.network: public to build with public dependencies, labelled not offline');
  // Do not record (let alone run) linger until every preflight has passed.
  preparePreflight(ctx);
  requireLaunchers(ctx);
  const clis = await selectClis(ctx);
  const named = nameBuild(ctx, engineRequest(ctx, recipe, 'readonly', '/dev/null'));
  if (named.request_id === null) throw new KitchenError('E_ENGINE', 'the engine refuses this request before anything is written', { engine_error_code: named.error_code ?? null });
  if (offlineRefused(ctx, named.request_id))
    throw new KitchenError('E_OFFLINE', 'build.network is none, and this build exists without a record of being made offline: it cannot be called offline now; nothing was written');
  existingRelease(ctx.keep, named.request_id, ctx.release!, named.cook_identity!, bytes, ctx.uid);
  existingRecipe(ctx.keep, recipe.bytes, recipe.sha256, ctx.uid);
  // The Git-form Host, before anything else is written: fetched only where build.network is public; with none, only
  // a copy already in the agent's store, else E_OFFLINE. Checked (commit, tree, every object) before it is used.
  const hostGit = isGitHost(decl.pins.host) ? ensureHostRepository(decl, ctx.uid, { network: decl.build.network === 'public',
    ...(ctx.hostGitSeams && { seams: ctx.hostGitSeams }), host: ctx.host ?? realHost, note: change => ctx.changes.push(change) }) : null;
  const linger = decl.launch === 'tui' ? { required: false, ran: false } : lingerStep(decl);
  if (linger.ran) ctx.changes.push('user linger enabled');
  ensureKeep(ctx);
  const fd = updateLockHeld ? null : lockKitchen(ctx);
  const log = privateLog(ctx);
  let stagedHost: Awaited<ReturnType<typeof stageHost>> | undefined;
  try {
    log({ op: 'prepare', step: 'start', decl_sha256: ctx.declSha256 });
    // Again under the kitchen lock: a prepare that finished while this one waited for the lock may have made the build.
    if (offlineRefused(ctx, named.request_id))
      throw new KitchenError('E_OFFLINE', 'build.network is none, and this build exists without a record of being made offline (it was made while this prepare waited for the kitchen lock): it cannot be called offline now', { network: networkOf(ctx, named.request_id) });
    existingRelease(ctx.keep, named.request_id, ctx.release!, named.cook_identity!, bytes, ctx.uid);
    existingRecipe(ctx.keep, recipe.bytes, recipe.sha256, ctx.uid);
    const buildPath = path.join(decl.paths.root, 'builds', named.request_id);
    const stranded = strandedImport(ctx, named.request_id);
    if (!decl.pins.cook) {
      if (!builtAlready(ctx, named.request_id) || stranded) stagedHost = await stageHost(decl, ctx.keep, ctx.uid, buildPath, recipe.bytes);
      else if (!importCheck(ctx, buildPath, recipe).ok)
        throw new KitchenError('E_INPUT_DIGEST', 'the prepared Host differs from its verified release; not replaced');
    }
    const preflight = preparePreflight(ctx);
    if (updateLockHeld) requireExistingState(ctx, preflight);
    const staged = prepareState(decl, ctx.uid, preflight, view =>
      [...checkPlugin(ctx, bytes, recipe, 'prepare', view), ...(ctx.stateSeams?.duringCheck?.(view) ?? [])],
    { note: change => ctx.changes.push(change), log, host: ctx.host ?? realHost, ...(ctx.stateSeams ? { seams: ctx.stateSeams } : {}) });
    for (const { folder } of decl.agent.bindings ?? []) {
      const at = folder && path.join(decl.paths.data_dir, folder);
      if (at && !occupied(at)) { fs.mkdirSync(at, { mode: 0o700 }); ctx.changes.push('folder ' + at); }
    }
    const external = externalChecks(ctx, recipe);
    const badExternal = external.find(check => !check.ok);
    if (badExternal) throw new KitchenError('E_RECIPE', badExternal.detail, { checks: [badExternal] });
    const note = (change: string) => ctx.changes.push(change);
    await provisionAgentClis(decl, clis, ctx.keep, ctx.uid, note);
    publishRelease(ctx.keep, named.request_id!, ctx.release!, named.cook_identity!, bytes, ctx.uid, note);
    publishRecipe(decl.tools.bun, ctx.keep, recipe.bytes, recipe.sha256, ctx.uid, note);
    const cook = decl.pins.cook ? layOutCook(ctx, log) : null;
    if (hostGit) {
      // Again under the kitchen lock, just before the engine hands it to cook.
      const again = checkHostRepository(decl, ctx.uid, ctx.host ?? realHost);
      if (again.state !== 'ok') throw new KitchenError(again.state === 'missing' ? 'E_INPUT_STORE' : again.code, 'pins.host.git: ' + again.detail, { host_git: { ...hostGit, verified: false } });
    }
    const secrets = ensureSecretsFile(ctx);
    if (secrets === 'created') ctx.changes.push('secrets file ' + decl.paths.secrets_file);
    const secretSource = secretsFile(ctx), secret = secretsCheck(secretSource);
    if (!secret.ok) throw new KitchenError('E_SECRETS', secret.detail, { secrets_file: secret });
    if (stranded) {
      // Again just before the engine: still stranded under the lock. Without its marker the engine discards the
      // inactive build and materializes it afresh; the record then comes from that materialization only.
      if (!strandedImport(ctx, named.request_id)) throw new KitchenError('E_INPUT_DIGEST', 'the prepared Host changed during prepare; not replaced');
      fs.unlinkSync(path.join(buildPath, '.prepared'));
      log({ op: 'prepare', step: 'rematerialize', request_id: named.request_id });
      ctx.changes.push('interrupted Host import ' + named.request_id + ' discarded for materialization');
    }
    const planned = callEngine(ctx, 'plan', engineRequest(ctx, recipe, 'readonly', '/dev/null'), { log });
    if (planned.status !== 0) throw new KitchenError('E_ENGINE', planned.secretFileRefusal ?? planned.hostRefusal ?? 'the engine refused the plan', { engine: { plan: plain(planned.core) } });
    // What the build's network was, observed: every adapter call (the one that runs cook) is counted, and those wrapped in a namespace.
    const observed = { adapter: 0, isolated: 0 };
    const run: Run = (argv: readonly string[], options: RunOptions = {}) => {
      if (options.adapter) { observed.adapter++; if (decl.build.network === 'none') observed.isolated++; }
      return engineRun(options.adapter && decl.build.network === 'none' ? [...UNSHARE, ...argv] : argv, options);
    };
    let imported = false;
    const previousBuild = occupied(buildPath);
    const applied = callEngine(ctx, 'apply', (() => { const body = engineRequest(ctx, recipe, 'readonly', path.join(ctx.keep, 'systemctl-calls.log')); body.set('phase', 'prepare'); return body; })(), { run, log, adapterBuild: buildPath,
      ...(stagedHost && { materialize(build: string) {
        stagedHost!.materialize(build);
        imported = true;
        // Recorded from this materialization, before the engine marks the build prepared: an interruption after
        // `.prepared` can no longer leave a prepared import without its record.
        writePrivate(buildRecordPath(ctx, path.basename(build)), JSON.stringify(importRecord(ctx, path.basename(build), new Date().toISOString())) + '\n');
        ctx.changes.push('Host import record ' + path.basename(build));
      } }) });
    const engine = { plan: plain(planned.core), apply: plain(applied.core) };
    const store = checkStore(decl.paths.data_dir, ctx.uid, applied.status === 0);
    const prepared = (engine.apply as Record<string, unknown>)['prepare'] as Record<string, unknown> | undefined;
    if (prepared?.['changed'] === true || observed.adapter > 0 || (!previousBuild && occupied(buildPath))) ctx.changes.push('build ' + named.request_id);
    if (prepared && named.request_id !== path.basename(String(prepared['build_dir'])))
      throw new KitchenError('E_ENGINE', 'the engine named the build otherwise than kitchen does: kitchen and the engine disagree on the request words', { engine });
    const requestId = prepared ? path.basename(String(prepared['build_dir'])) : null;
    // A hit needs its own matching record; never infer import or isolation from the current policy.
    const cacheHitRefused = applied.status === 0 && requestId !== null && !imported && observed.adapter === 0 && offlineRefused(ctx, requestId);
    if (applied.status === 0 && requestId && !decl.pins.cook) {
      if (!verifyHost(decl, buildPath, ctx.uid, recipe.bytes, clis))
        throw new KitchenError('E_INPUT_DIGEST', 'the prepared Host or local materialization differs from the release');
    }
    // Cook records remain v1.
    if (applied.status === 0 && requestId !== null && observed.adapter > 0) {
      writeBuildRecord(ctx, { schema: 'connectome.kitchen-build/v1', request_id: requestId, requested: decl.build.network, isolated: observed.isolated === observed.adapter, adapter_calls: observed.adapter, made_at: new Date().toISOString() });
      ctx.changes.push('build record ' + requestId);
    }
    if (applied.status === 0) for (const name of renewBackups(decl)) ctx.changes.push('backup schedule ' + name + ': the memories of other conversation branches go along');
    const core = { externals: externalsReceipt(ctx, external), changed: ctx.changes.length > 0, changes: ctx.changes,
      request_id: requestId, build_dir: prepared?.['build_dir'] ?? null, engine, inputs: inputs.map(inputView), ...(hostGit && { host_git: hostGit }), host,
      ...(Object.keys(clis).length ? { agent_clis: clis } : {}),
      ...cliSkipReceipt(ctx),
      state: staged.resources,
      checks: [...staged.checks, ...external], secrets_file: { ...secret, setup: secrets }, cook, network: networkOf(ctx, requestId), linger };
    const engineCode = (engine.apply as Record<string, unknown>)['error_code'] ?? null;
    // Cook's lock is refused, and the lock Cook made in this prepare itself lacks a name Kitchen left for the child
    // recipes to declare (checkRecipe): say so. Any other lock refusal (provenance, schema, ...) is the engine's, below.
    if (applied.status !== 0 && engineCode === 'E_LOCK_INVALID' && observed.adapter > 0
      && lockOmitsAny(path.join(buildPath, 'connectome.lock'), ctx.uid, recipe.childTreeUndeclared))
      return { core: { ...core, error_code: 'E_RECIPE', msg: CHILD_TREE_REFUSAL, engine_error_code: engineCode }, status: 1 };
    // A doubtful tree prepare would discard is left in place; the engine's fixed message names it for cleanup.
    if (applied.status !== 0) {
      // Where cook ran in this prepare and failed, the receipt says at which step and how, and names the private file.
      const cook = observed.adapter > 0 ? cookFailed(engine.apply as Record<string, unknown>, buildPath, ctx.uid) : null;
      return { core: { ...core, error_code: 'E_ENGINE', msg: applied.secretFileRefusal ?? applied.hostRefusal ?? cook?.msg ?? 'the engine refused or failed in prepare',
        engine_error_code: engineCode, ...(cook?.cook_log ? { cook_log: cook.cook_log } : {}) }, status: 1 };
    }
    if (cacheHitRefused) return { core: { ...core, error_code: 'E_OFFLINE', msg: 'build.network is none, and the engine found this build already made, without a record of being made offline: it is not an offline build' }, status: 1 };
    const cli = cliChecks(decl, clis, ctx.uid);
    if (cli.some(check => !check.ok)) return { core: { ...core, checks: [...core.checks, ...cli], error_code: 'E_CHECK',
      msg: 'the agent CLI changed during prepare' }, status: 3 };
    if (!store.ok) return { core: { ...core, error_code: 'E_DATA_DIR', msg: store.detail }, status: 1 };
    if (ctx.stable && requestId !== null) {
      // B's Host admission, after its build and before anything can activate it. Red: not activatable.
      const values = secretSource.values === 'invalid' ? new Map<string, string>() : secretSource.map;
      const admission = prepareAdmission(ctx, requestId, String(prepared!['build_dir']), bytes, values);
      const launch = { stable: true, check: ctx.stable.check, host_admission: { phase: 'prepare', preliminary: true, ok: admission.ok,
        reason: admission.reason, codes: admission.codes, script: admission.script, record: admissionRecordPath(ctx.keep, requestId) } };
      const done = { ...core, changed: ctx.changes.length > 0, changes: ctx.changes, launch };
      if (!admission.ok) return { core: { ...done, error_code: 'E_CHECK', msg: 'release ' + requestId + ' is prepared, and its Host admission '
        + admissionWords(admission) + (admission.reason === 'script-missing' ? ': the build\'s Host has no supported admission preflight' : '')
        + ': not activatable' }, status: 3 };
      return { core: done, status: 0 };
    }
    return { core, status: 0 };
  } finally {
    if (fd !== null) fs.closeSync(fd);
    stagedHost?.close();
  }
}

interface Verified { checks: Check[]; requestId: string | null; buildDir: string | null; prepared: boolean; recipe: RecipeFacts | null; engine: unknown; engineRefused: boolean; deployed: Deployed | null; pluginBytes: Buffer | null }

const EXTERNAL_WORDS: Record<string, string> = {
  E_EXTERNAL_COMMAND: 'an external command, script or argument is not root-maintained or not a regular file',
  E_EXTERNAL_ACCESS: 'an external command, script or argument is not accessible by this account',
  E_EXTERNAL_DATA_ARG: 'the engine refuses the private data argument: check its pinned launcher, exact invocation and private 0700 directory within the account home',
  E_LOCK_INVALID: 'the recipe server is not the external server kitchen declares',
};

function launcherCheck(ctx: Pick<Context, 'decl'>, server: string): Check {
  const pin = ctx.decl.externals![server]!;
  const file = pin.script ?? pin.command, label = pin.script === undefined ? 'executable' : 'script';
  let ok = false;
  try { ok = fs.lstatSync(file).isFile() && sha256File(file) === pin.sha256; } catch { /* unreadable */ }
  return { name: 'external.' + server + '.launcher', ok, detail: ok ?
    'launcher verified, external server commit expected but not verified: the launcher ' + label + ' is the pinned bytes' :
    'launcher NOT verified: the ' + label + ' is unreadable, not regular or not the pinned bytes' };
}

export function externalsReceipt(ctx: Pick<Context, 'decl'>, checks?: Check[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(ctx.decl.externals ?? {}).map(([server, { commit, command, script, package: pkg }]) => {
    const launcher_verified = (checks === undefined ? launcherCheck(ctx, server) : checks.find(check => check.name === 'external.' + server + '.launcher'))?.ok ?? null;
    const provenance = launcher_verified === true ? 'launcher verified, external server commit expected but not verified'
      : (launcher_verified === false ? 'launcher NOT verified' : 'launcher not checked by this op') + ', external server commit not verified';
    const tree = pkg?.tree_sha256;
    const tree_verified = tree ? (checks === undefined ? packageCheck(tree) : checks.find(check => check.name === 'package.' + tree))?.ok ?? null : null;
    return [server, { commit, command, ...(tree && { tree_sha256: tree, tree_verified }), ...(script === undefined ? {} : { script }), launcher_verified, commit_verified: false, provenance }];
  }));
}

function packageCheck(tree: string): Check {
  const name = 'package.' + tree;
  try {
    const ok = installed(tree);
    return { name, ok, detail: ok ? 'verified the entire shared package' : 'shared package missing, run connectome fetch' };
  } catch (error) {
    if (!(error instanceof KitchenError)) throw error;
    return { name, ok: false, detail: error.detail };
  }
}

function requireLaunchers(ctx: Context): void {
  const bad = Object.keys(ctx.decl.externals ?? {}).map(server => launcherCheck(ctx, server)).find(check => !check.ok);
  if (bad) throw new KitchenError('E_RECIPE', bad.detail, { checks: [bad] });
}

function externalChecks(ctx: Context, recipe: RecipeFacts | null, verified?: Set<string>): Check[] {
  const { decl } = ctx;
  const host = ctx.host ?? realHost;
  const checks: Check[] = [];
  const checked = new Set<string>();
  for (const [server, pin] of Object.entries(decl.externals ?? {})) {
    const tree = pin.package?.tree_sha256;
    if (tree && !checked.has(tree)) {
      checks.push(verified?.has(tree) ? { name: 'package.' + tree, ok: true, detail: 'verified the entire shared package' } : packageCheck(tree));
      checked.add(tree);
    }
    checks.push(launcherCheck(ctx, server));
    if (recipe === null) continue;
    const name = 'external.' + server + '.engine';
    try {
      const lock = loads(JSON.stringify({ external: [{ name: server, command: pin.command }] })) as PyDict;
      const data = loads(JSON.stringify(externalDataArgs(decl, recipe).filter(entry => entry.server === server)));
      for (const [key, file, arg, privateData] of external_paths(lock, loads(recipe.bytes.toString('utf8')), data, host)) {
        if (privateData) check_external_data_arg(key, file, null, null, 'dir', host);
        else check_external_command(key, file, arg, null, host);
      }
      checks.push({ name, ok: true, detail: 'the engine external-server rules hold' });
    } catch (error) {
      if (!(error instanceof SafeError)) throw error;
      const code = String(error.code);
      checks.push({ name, ok: false, detail: code + ': ' + (EXTERNAL_WORDS[code] ?? 'the engine refuses the external server') });
    }
  }
  return checks;
}

/** Generic checks that can change after prepare and need no build. */
const HOST_SERVERS_LIMIT = 1 << 20;
/**
 * With connector secrets, each recipe server's routing must be the recipe's. The Host takes a server whose id its
 * working directory's mcpl-servers.json also defines from that file, and lets the recipe override only some fields, not
 * `env`, and not an `inheritEnv` the recipe leaves out (connectome-host 0d316aaa src/index.ts:493-497 and
 * src/mcpl-config.ts:78-188). The working directory is the data directory (the unit's and the launcher's). Red when the
 * file defines any recipe server, or cannot be read as strict JSON; nothing of the file is shown.
 */
function hostServersFileCheck(decl: Declaration, uid: number, cwd = decl.paths.data_dir): Check[] {
  if (!Object.keys(decl.connector_secrets ?? {}).length) return [];
  const servers = [...Object.keys(decl.externals ?? {}),
    ...Object.entries(decl.connector_secrets ?? {}).filter(([, entry]) => entry.token !== undefined).map(([name]) => name)];
  const file = path.join(cwd, 'mcpl-servers.json');
  const red = (detail: string): Check[] => [{ name: 'host.mcpl_servers', ok: false, detail }];
  let bytes: Buffer;
  try {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK | fs.constants.O_NOCTTY);
    try {
      const info = fs.fstatSync(fd);
      if (!info.isFile() || info.uid !== uid || info.size > HOST_SERVERS_LIMIT) return red('the Host server file is not a plain agent-owned file');
      bytes = fs.readFileSync(fd);
    } finally { fs.closeSync(fd); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [{ name: 'host.mcpl_servers', ok: true, detail: 'no Host server file in the data directory' }];
    return red('the Host server file is not a plain agent-owned file');
  }
  let defined: unknown;
  try { defined = (JSON.parse(bytes.toString('utf8')) as { mcplServers?: unknown } | null)?.mcplServers; }
  catch { return red('the Host server file is not strict JSON, so it may define a recipe server'); }
  const overrides = defined !== null && typeof defined === 'object' && servers.some(server => Object.hasOwn(defined as object, server));
  return overrides ? red('the Host server file defines a recipe server, which would replace its connector secret routing')
    : [{ name: 'host.mcpl_servers', ok: true, detail: 'the Host server file defines no recipe server' }];
}

function localChecks(ctx: Context, recipe: RecipeFacts | null, secret: SecretFile): Check[] {
  const { decl } = ctx;
  const checks = stateChecks(decl, ctx.uid, ctx.host ?? realHost);
  checks.push(...hostServersFileCheck(decl, ctx.uid));
  checks.push(secretsCheck(secret));
  checks.push(...externalChecks(ctx, recipe));
  return checks;
}

export function matchingRelease(ctx: Context, deployed: Deployed | null): Deployed | undefined {
  const declaration = canonicalJson(ctx.decl);
  const matches = (release: Deployed) => canonicalJson(release.decl) === declaration &&
    canonicalJson(release.policy.template) === canonicalJson(ctx.template?.pin ?? null);
  if (deployed && matches(deployed)) return deployed;
  let latest: Deployed | undefined, latestTime = -Infinity;
  for (const release of retainedReleases(ctx.decl.paths.root, ctx.uid, ctx.host ?? realHost)) {
    if (!matches(release)) continue;
    let time: number;
    try { time = fs.lstatSync(path.join(release.build, '.prepared')).mtimeMs; } catch { continue; }
    if (time > latestTime) { latest = release; latestTime = time; }
  }
  return latest;
}

/** Every check `verify` makes, read-only. `start` runs the same under the kitchen lock before it activates anything. */
async function verification(ctx: Context, source?: ValidSecretFile, log?: ReturnType<typeof privateLog>): Promise<Verified> {
  const { decl } = ctx;
  const names = secretNames(decl);
  const secret: SecretFile = source === undefined ? secretsFile(ctx)
    : source.map.size === names.length && names.every(name => source.map.has(name)) ? source : { values: 'invalid', reason: 'names' };
  const checks: Check[] = [];
  const plugin = readPluginObject(decl, ctx.uid, PLUGIN_LIMIT);
  // The opt-in resolves before any engine call, so each holds the same stable_launch option.
  stableLaunchOf(ctx, plugin?.bytes ?? null);
  const inputs = checkInputs(decl, ctx.uid, plugin?.row);
  for (const row of inputs) checks.push({ name: 'input.' + row.key, ok: row.ok, detail: row.ok ? 'the pinned bytes' : row.why! });
  if (isGitHost(decl.pins.host)) checks.push(hostRepositoryCheck(decl, ctx.uid, ctx.host ?? realHost));
  let recipe: RecipeFacts | null = null;
  if (inputs.every(row => row.ok || row.key === 'plugin')) {
    try { recipe = checkRecipe(decl); checks.push({ name: 'recipe', ok: true, detail: 'pinned recipe matches the declaration' }); }
    catch (error) { if (!(error instanceof KitchenError)) throw error; checks.push({ name: 'recipe', ok: false, detail: error.detail }); }
  }
  checks.push(...hostChecks(ctx, true));
  let requestId: string | null = null, buildDir: string | null = null, prepared = false, engine: unknown = null, engineRefused = false;
  let deployed: Deployed | null = null;
  let currentPresent = false, bindingError: string | undefined;
  if (recipe !== null) {
    const currentFile = path.join(decl.paths.root, 'current');
    currentPresent = occupied(currentFile);
    if (currentPresent) {
      try { deployed = readCurrentRelease(locatorPath(ctx.keep), ctx.uid, ctx.host ?? realHost); }
      catch (error) { if (error instanceof BindingRecordMismatch) bindingError = error.message; }
    }
    if (decl.agent_clis && Object.keys(decl.agent_clis).length && !ctx.agentClis) {
      const retained = matchingRelease(ctx, deployed);
      if (retained?.policy.agent_clis) ctx.agentClis = retained.policy.agent_clis;
    }
    try {
      checks.push(...cliChecks(decl, await selectClis(ctx), ctx.uid));
    } catch (error) {
      if (!(error instanceof KitchenError)) throw error;
      checks.push({ name: 'agent_cli.selection', ok: false, detail: error.detail });
      recipe = null;
    }
  }
  if (recipe !== null) {
    const body = engineRequest(ctx, recipe, 'readonly', '/dev/null');
    // Activation does its own single opened read under the engine lock.
    const called = callEngine(ctx, 'plan', body, {
      preparationOnly: source !== undefined,
      ...(log ? { log: row => log({ op: 'start', step: 'verify engine plan', ...(row['engine_unexpected'] === undefined ? row : { engine_unexpected: true }) }) } : {}),
    });
    engine = plain(called.core);
    engineRefused = called.status !== 0;
    const p = (engine as Record<string, unknown>)['prepare'] as Record<string, unknown> | undefined;
    if (called.status === 0 && p) {
      buildDir = String(p['build_dir']); requestId = path.basename(buildDir);
      prepared = p['changed'] === false && fs.existsSync(path.join(buildDir, '.prepared'));
    }
    checks.push({ name: 'engine.prepared', ok: prepared, detail: prepared ? 'build ' + requestId + ' is prepared; plan has nothing to make' : called.status === 0 ? 'the build is not prepared: run prepare' : called.secretFileRefusal ?? 'the engine refused the plan' });
    if (prepared && requestId !== null) {
      const named = nameBuild(ctx, body);
      let bound = false;
      try { bound = requestId === named.request_id && plugin?.bytes !== null && existingRelease(ctx.keep, requestId, ctx.release!, named.cook_identity!, plugin?.bytes ?? null, ctx.uid); }
      catch { /* missing or invalid release metadata */ }
      checks.push({ name: 'unit.release', ok: bound, detail: bound ? 'the prepared release record matches the request' :
        'the prepared release record is missing or does not match the request' });
    }
    checks.push({ name: 'engine.current', ok: !currentPresent || deployed !== null, detail: !currentPresent
      ? 'nothing is deployed yet (first start)' : deployed === null ? bindingError ?? 'current does not name a valid prepared release of this root'
      : deployed.build === buildDir ? 'current names this build' : 'current names another prepared release of this root' });
  }
  if (recipe === null && deployed?.policy.agent_clis) checks.push(...cliChecks(deployed.decl, deployed.policy.agent_clis, ctx.uid));
  checks.push(...localChecks(ctx, recipe, secret), ...checkPlugin(ctx, plugin?.bytes ?? null, recipe, 'verify'));
  // A stable unit has no local-check drop-in: its ExecCondition runs the release's launch check on every start.
  if (currentPresent) checks.push(ctx.stable ? stableUnitReport(ctx) : localCheckReport(ctx));
  if (ctx.stable && prepared && requestId !== null) checks.push(admissionCheck(ctx, requestId));
  if (requestId && buildDir && !decl.pins.cook) checks.push(importCheck(ctx, buildDir, recipe));
  else if (requestId !== null) {
    const record = readBuildRecord(ctx, requestId);
    const ok = decl.build.network === 'public' || record?.isolated === true;
    checks.push({ name: 'build.network', ok,
      detail: record === null ? (ok ? 'no record of how this build was made: it is labelled not offline' : 'build.network is none, and there is no record of this build being made offline')
        : 'made with build.network ' + record.requested + (record.isolated ? ', in a network namespace' : ', without a network namespace') + (ok ? '' : ', and the declaration now says none: it is not an offline build') });
  }
  return { checks, requestId, buildDir, prepared, recipe, engine, engineRefused, deployed, pluginBytes: plugin?.bytes ?? null };
}

/** `verify`: every check before the first model call. 0 when all are green, 3 otherwise; writes nothing. */
export async function verify(ctx: Context): Promise<Outcome> {
  if (!ctx.bindingSwitch) preventDirectSwitch(ctx);
  const v = await verification(ctx);
  const ok = v.checks.every(check => check.ok);
  const core = { ...(ctx.agentClis && Object.keys(ctx.agentClis).length ? { agent_clis: ctx.agentClis } : {}), externals: externalsReceipt(ctx, v.checks), secrets_file: v.checks.find(check => check.name === 'secrets_file'), changed: false, ok, request_id: v.requestId, build_dir: v.buildDir, checks: v.checks, network: networkOf(ctx, v.requestId),
    ...(ctx.stable ? { launch: launchView(ctx) } : {}) };
  return ok ? { core, status: 0 } : { core: { ...core, error_code: 'E_CHECK', msg: 'not every check is green: ' + v.checks.filter(check => !check.ok).map(check => check.name).join(', ') }, status: 3 };
}

/** The local check never renders, reads the store, contacts the manager or calls the engine. */
export function verifyLocal(locator: string, host: Host = realHost, scrubber = new SecretScrubber()): Outcome {
  const uid = process.geteuid!();
  let release: ReturnType<typeof readCurrentRelease>;
  try {
    if (uid === 0) throw new Error('not an agent account');
    release = readCurrentRelease(locator, uid, host);
    if (release.decl.user !== accountInfo().username) throw new Error('policy must name the agent account');
  } catch (error) {
    const home = error instanceof DeployedHomeMismatch || error instanceof BindingRecordMismatch ? error.message : null;
    return { core: { changed: false, ok: false, local_only: true, error_code: 'E_CHECK', msg: home ?? 'the deployed release binding is not valid',
      checks: [{ name: 'unit.release', ok: false, detail: home ?? 'current, unit locator, release record or build spec do not match' }] }, status: 3 };
  }
  return releaseLocalCheck(release, uid, host, scrubber, 'current names a prepared build bound to this release policy');
}

/**
 * The local build verify of one prepared release: `verify --local` on the build `current` names, and the launch check
 * (src/kitchen/launch-check.ts) on the build its launcher resolved. Reads only; starts nothing (no check, no verify).
 */
export function releaseLocalCheck(release: ReturnType<typeof readCurrentRelease>, uid: number, host: Host, scrubber: SecretScrubber, bound: string): Outcome {
  const { decl, keep, build: current, id, policy } = release;
  const ctx: Context = { decl, keep, unit: unitName(decl), uid, host, scrubber, changes: [], declSha256: sha256(canonicalJson(decl)) };
  if (policy.template && release.templateBytes) ctx.template = { pin: policy.template, bytes: release.templateBytes };
  const checks: Check[] = [{ name: 'unit.release', ok: true, detail: bound }];
  let recipe: RecipeFacts | null = null;
  try {
    const bytes = openedBytes(path.join(current, 'cook-recipe.json'), uid, 0o600, RECIPE_LIMIT);
    if (sha256(bytes) !== policy.recipe_sha256) throw new KitchenError('E_RECIPE', 'the build recipe does not hash to the effective recipe in the release policy');
    recipe = effectiveFacts(decl, parseRecipe(bytes), bytes, policy.recipe_sha256);
    checks.push({ name: 'recipe', ok: true, detail: 'the build recipe hashes to the effective recipe in the release policy' });
  } catch (error) {
    checks.push({ name: 'recipe', ok: false, detail: error instanceof KitchenError ? error.detail : 'the build has no readable private copy of its recipe' });
  }
  if (!decl.pins.cook) checks.push(importCheck({ ...ctx, ...(policy.agent_clis && { agentClis: policy.agent_clis }) }, current, recipe));
  for (const server of Object.keys(decl.externals ?? {})) checks.push(externalInstalled(ctx, server), ...externalNode(ctx, server));
  const standalone = Object.keys(decl.externals ?? {}).filter(name => decl.externals![name]!.script === undefined);
  if (standalone.length && recipe) {
    let ok = false;
    try { verifyStandaloneRuntime(current, loads(recipe.bytes), standalone); ok = true; } catch { /* refuse */ }
    checks.push({ name: 'recipe.standalone_runtime', ok,
      detail: ok ? 'the runtime recipe preserves the pinned standalone invocation' : 'the runtime recipe does not match the pinned standalone invocation' });
  }
  const plugin = decl.plugin ? readReleasePlugin(release, uid) : null;
  const secret = secretsFile(ctx);
  checks.push(...cliChecks(decl, policy.agent_clis ?? {}, uid), ...environmentCheck(ctx, current), ...localChecks(ctx, recipe, secret), ...checkPlugin(ctx, plugin, recipe, 'local'));
  const ok = checks.every(check => check.ok);
  const core = { ...(policy.agent_clis && { agent_clis: policy.agent_clis }), externals: externalsReceipt(ctx, checks), profile: policy.profile, binding: chosenBinding(decl.agent), ...gitUsage(decl),
    template: policy.template === null ? null : observationView(keep, policy.template, uid), secrets_file: secretsCheck(secret), changed: false, ok, local_only: true,
    request_id: id, policy_sha256: release.sha256, current, checks, ...(!decl.pins.cook && { network: networkOf(ctx, id) }) };
  return ok ? { core, status: 0 } : { core: { ...core, error_code: 'E_CHECK', msg: 'not every local check is green: ' + checks.filter(check => !check.ok).map(check => check.name).join(', ') }, status: 3 };
}

function preventDirectSwitch(ctx: Context): void {
  if (!occupied(path.join(ctx.decl.paths.root, 'current'))) return;
  let deployed: Deployed;
  try { deployed = readCurrentRelease(locatorPath(ctx.keep), ctx.uid, ctx.host ?? realHost); }
  catch (error) {
    if (error instanceof BindingRecordMismatch) throw new KitchenError('E_CHECK', error.message);
    // Existing lifecycle diagnostics own missing or invalid release artifacts.
    return;
  }
  const from = chosenBinding(deployed.decl.agent), to = chosenBinding(ctx.decl.agent);
  if (ctx.bindingAdoption?.from === from && ctx.bindingAdoption.to === to) return;
  if (from !== to || deployed.decl.agent.provider !== ctx.decl.agent.provider ||
      deployed.decl.agent.legacy_storage !== ctx.decl.agent.legacy_storage) {
    if (implicitBinding(to))
      throw new KitchenError('E_DECL', deployed.decl.agent.legacy_storage ? REVERSE_ADOPTION_HINT
        : 'this template has no model table; add one or reinstall');
    throw new KitchenError('E_DECL', 'use update to adopt an equal legacy binding, or stopped update --model to switch');
  }
}

const STOP_OPERATOR = '; the operator must keep Review and writers outside the unit cgroup quiescent through activation';

function releaseFragment(ctx: Pick<Context, 'decl' | 'unit'>, build: string,
  state: Readonly<Record<typeof RELEASE_PROPERTIES[number], string>>): boolean {
  const link = path.join(ctx.decl.paths.unit_dir, ctx.unit), source = path.join(build, 'managed-units', ctx.unit);
  return showsRelease(state, link, source, path.join(build, 'secrets.env')) && releaseLinkMatches(link, source);
}

/** Link every manager check to the same interval of inactivity of the deployed unit. */
export function stoppedBindingGuard(ctx: Pick<Context, 'decl' | 'unit'>, deployed: Deployed): () => void {
  const unit = ctx.unit;
  const snapshot = () => {
    const state = showUnitProperties(guardArgv(unit, deployed.decl.tools.systemctl, 'readonly', '/dev/null'), unit,
      ['ActiveState', 'SubState', 'MainPID', 'ControlPID', 'Job', 'Result', 'KillMode',
        'InactiveEnterTimestampMonotonic', ...RELEASE_PROPERTIES]);
    if (!state || !isStopped(state) || state.ActiveState !== 'inactive' || state.ControlPID !== '0' ||
        state.Result !== 'success' || state.KillMode !== 'control-group' || (state.Job !== '' && state.Job !== '0') ||
        !/^(?:0|[1-9][0-9]*)$/u.test(state.InactiveEnterTimestampMonotonic) ||
        !fragmentShows({ ...ctx, decl: deployed.decl }, deployed.build, state) || pointer(ctx) !== deployed.build)
      throw new KitchenError('E_UNIT', 'connectome-kitchen could not confirm the deployed unit is cleanly stopped with no pending manager job' + STOP_OPERATOR);
    if (state.InactiveEnterTimestampMonotonic === '0')
      throw new KitchenError('E_UNIT', 'connectome-kitchen could not confirm a stop interval: the deployed unit must stay enabled ' +
        'and must have stopped at least once since the user manager started' + STOP_OPERATOR);
    return state.InactiveEnterTimestampMonotonic;
  };
  const stoppedSince = snapshot();
  return () => {
    if (snapshot() !== stoppedSince)
      throw new KitchenError('E_UNIT', 'connectome-kitchen detected a different stop interval for the deployed unit; rerun the switch preflight' + STOP_OPERATOR);
  };
}

/**
 * What update may conclude about the deployed release if start fails. On the stable launcher an
 * activation that is not rolled back by design says why (the engine's refusal code, lower case): `check_refused` (B's
 * launch check refused it; nothing of B ran; current names B, the unit is stopped), `check_undecided` (B's check began
 * and gave no verdict, e.g. the start timeout), `rollback_refused` (a start it issued may have launched a release: reconciled), `fresh_check_failed`.
 */
export interface UpdateActivation { state: 'not_started' | 'uncertain' | 'active' | 'rolled_back' | 'check_refused' | 'check_undecided' | 'rollback_refused' | 'fresh_check_failed'; }

/** Binds the values once, then verifies and activates the prepared release under the kitchen lock. */
export async function start(ctx: Context, descriptor?: ReadonlyMap<string, unknown>, update?: UpdateActivation): Promise<Outcome> {
  if (ctx.decl.launch === 'tui') throw new KitchenError('E_CONTRACT', 'use connectome chat for a TUI agent');
  if (!occupied(ctx.keep) && !occupied(ctx.decl.paths.secrets_file) && descriptor === undefined && !secretNames(ctx.decl).length)
    throw new KitchenError('E_NOT_PREPARED', 'nothing is prepared under the root: run prepare first');
  const source = secretsFile(ctx);
  let delivery: ValidSecretFile;
  try { delivery = activationSecrets(source, descriptor, secretNames(ctx.decl), ctx.scrubber, fileSecretNames(ctx.decl), secretValueRules(ctx.decl)); }
  catch (error) {
    if (!(error instanceof KitchenError)) throw error;
    throw new KitchenError(error.code, error.detail, { secrets_file: secretsCheck(source) });
  }
  ctx.secretSeams?.afterRead?.();
  if (!occupied(ctx.keep)) throw new KitchenError('E_NOT_PREPARED', 'nothing is prepared under the root: run prepare first');
  const fd = update ? null : lockKitchen(ctx);
  const log = privateLog(ctx);
  try {
    if (!ctx.bindingSwitch) preventDirectSwitch(ctx);
    if (occupied(path.join(ctx.keep, 'retire.json')) || occupied(path.join(ctx.keep, 'retire-step')))
      throw new KitchenError('E_UNIT_CONFLICT', 'retirement is pending: finish connectome remove before starting');
    if (adoptionPending(ctx.keep)) throw new KitchenError('E_ADOPT', 'an adoption was cut in the middle: run the same connectome adopt again before starting');
    ctx.bindingSwitch?.recheck();
    // Verification records the source that supplied the validated map, without reopening it.
    const v = await verification(ctx, delivery, log);
    const externals = externalsReceipt(ctx, v.checks);
    try { return startVerified(ctx, v, externals, log, delivery.map, update); } catch (error) {
      if (error instanceof KitchenError && error.extra['externals'] === undefined)
        throw new KitchenError(error.code, error.detail, { externals, secrets_file: secretsCheck(delivery), ...error.extra });
      throw error;
    }
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

type Profile = Deployed['policy']['profile'];
type AgreementChanges = Record<string, { from: string; to: string }>;
function agreementChanges(from: Declaration, to: Declaration): AgreementChanges {
  return Object.fromEntries([...new Set([...Object.keys(from.agreed ?? {}), ...Object.keys(to.agreed ?? {})])].sort().flatMap(key => {
    const before = from.agreed?.[key] ?? 'marker', after = to.agreed?.[key] ?? 'marker';
    return before === after ? [] : [[key, { from: before, to: after }]];
  }));
}

function checkTransition(ctx: Context, v: Pick<Verified, 'checks' | 'pluginBytes' | 'recipe'>, from: Profile, to: Profile,
  admission: 'required' | 'deferred', sameTemplate = false): Record<string, unknown> {
  if (from.id !== to.id && !ctx.bindingSwitch)
    throw new KitchenError('E_CHECK', 'profile.id changed: an upgrade cannot change agent type',
      { checks: [...v.checks, { name: 'profile.change', ok: false, detail: 'profile.id differs from the deployed release' }] });
  if (from.sha256 === to.sha256) return { compatibility: 'not_required' };
  // Of one template commit, only the person's own settings can differ (a connector turned on): no author owes a version for that.
  if (to.id !== null && from.id === to.id && from.version === to.version && !(sameTemplate && ctx.decl.launch === 'stable'))
    throw new KitchenError('E_DECL', 'the stack digest changed without a new profile version');
  const refused = (detail: string, checks: Check[] = [], compatibility: unknown = 'refused'): never => {
    throw new KitchenError('E_CHECK', detail, { compatibility,
      checks: [...v.checks, ...checks, { name: 'template.compatibility', ok: false, detail }] });
  };
  // An opted-in agent has no pair gate. No plugin is asked to approve the pair (an unknown pair does
  // not on its own block an update); the Host admission check of the exact target release decides, against the actual
  // recipe and state: at prepare (recorded; red = not activatable), in verify and start (`host.admission`, green or
  // nothing starts), and in the launch check of every start (refused or undecided = run.sh never starts). This is no
  // allow: a target that cannot run its check, or whose check does not admit, starts nothing. Before activation
  // (`admission`) the recorded admission of the target must be green here too; an update's transition step, before
  // the target is prepared, only names what decides.
  if (ctx.decl.launch === 'stable') return admissionDecides(ctx, v, from, to, admission);
  const pin = ctx.decl.plugin;
  if (!pin?.capabilities.includes('check')) return refused('the target has no compatibility check', [], 'unsupported');
  if (v.pluginBytes === null || !pinnedNode(ctx.decl)) return refused('the upgrade plugin or pinned Node is not usable');
  const answer = runPlugin(process.execPath, v.pluginBytes, pin.sha256,
    pluginCheckRequest(ctx, v.recipe!, { phase: 'upgrade', transition: { from, to } }));
  if ('failure' in answer) return refused('the upgrade check failed protocol validation: ' + answer.failure, [pluginFailure(answer.failure)]);
  const checks = templateChecks(answer.result.checks), proof = answer.result.compatibility!;
  if (proof.from !== from.sha256 || proof.to !== to.sha256) return refused('the compatibility result names a different transition', checks);
  if (!proof.compatible) return refused('the template did not confirm compatibility: ' + proof.basis, checks, proof);
  if (checks.some(check => !check.ok)) return refused('the upgrade check returned a red check', checks, proof);
  v.checks.push(...checks, { name: 'template.compatibility', ok: true, detail: 'compatibility confirmed: ' + proof.basis });
  return { compatibility: proof };
}

/**
 * `launch: stable`: the transition is decided by the target release's own Host admission check, not by
 * a pair approval. `required` (start, before anything is activated): the opt-in resolved (the plugin names the check)
 * and a green `host.admission` of this exact release is among the verified checks; otherwise refused, nothing starts.
 * `deferred` (update's transition step, before the target is prepared): nothing is approved here; prepare, verify and
 * start check the admission, and the launch check of the start decides.
 */
function admissionDecides(ctx: Context, v: Pick<Verified, 'checks'>, from: Profile, to: Profile, admission: 'required' | 'deferred'): Record<string, unknown> {
  const basis = { from: from.sha256, to: to.sha256, basis: 'host_admission' as const };
  if (admission === 'deferred')
    return { compatibility: { ...basis, decided: false, detail: 'no pair gate: the Host admission check of the target release decides at prepare, verify and start' } };
  const green = ctx.stable != null && v.checks.some(check => check.name === 'host.admission' && check.ok);
  const detail = green ? 'no pair gate: the Host admission of the target release admitted it at prepare; its launch check decides at start'
    : 'no pair gate, and no green Host admission of the target release: nothing starts';
  if (!green) throw new KitchenError('E_CHECK', detail, { compatibility: { ...basis, decided: false },
    checks: [...v.checks, { name: 'template.compatibility', ok: false, detail }] });
  v.checks.push({ name: 'template.compatibility', ok: true, detail });
  return { compatibility: { ...basis, decided: true, detail } };
}

/** Only the pinned plugin(s) of the two routes can approve use of their
 * stopped state. A green ordinary check cannot stand in for this hook. */
export function switchPreflight(ctx: Context, deployed: Deployed, previewStore?: string): Record<string, unknown> {
  const { pair, recheck } = ctx.bindingSwitch!;
  const prior = deployed.decl.plugin, next = ctx.decl.plugin;
  const read = previewStore === undefined ? ctx.decl : { ...ctx.decl, inputs: { dir: previewStore } };
  const plugins = [
    ...(prior ? [{ side: 'deployed', pin: prior, decl: deployed.decl, bytes: () => readReleasePlugin(deployed, ctx.uid) }] : []),
    ...(next && canonicalJson(prior ?? null) !== canonicalJson(next) ?
      [{ side: 'target', pin: next, decl: ctx.decl, bytes: () => readPluginObject(read, ctx.uid, PLUGIN_LIMIT)?.bytes ?? null }] : []),
  ];
  const { data_dir, ...state } = Object.fromEntries(stateTargets(deployed.decl).map(t => [t.key, inUse(deployed.decl, t)]));
  const results = [];
  for (const { side, pin, decl, bytes } of plugins) {
    recheck();
    const fail = (status: 'refused' | 'unknown', reason: string): never => {
      // The reason is shown only if it can be emitted without known credential spellings.
      const detail = ctx.scrubber.unsafe(reason) ? 'plugin reason withheld' : reason;
      throw new KitchenError('E_CHECK', side + ' switch_preflight ' + status + ': ' + detail,
        { switch_preflight: { side, status, reason: detail } });
    };
    const source = bytes();
    if (!pinnedNode(decl)) return fail('unknown', 'pinned Node is not usable');
    if (!source) return fail('unknown', 'the pinned plugin bytes are not usable');
    const answer = runPlugin(process.execPath, source, pin.sha256, { protocol: PROTOCOL, hook: 'switch_preflight',
      ...pair, config: pin.config ?? {}, paths: { data_dir: data_dir!, state } });
    if ('failure' in answer) return fail('unknown', answer.failure);
    if (answer.result.status !== 'ok') return fail(answer.result.status, answer.result.reason);
    recheck();
    results.push({ side, status: 'ok' });
  }
  return results.length ? { switch_preflight: results } : {};
}

// ---------------------------------------------------------------------------------------------------------------------
// What an agent whose Host looks after itself takes from here (src/kitchen/packed-host.ts): its inputs, its state and its checks

/** Everything that stops a change before it writes anything: the shared packages, this machine, the recipe and the plugin. */
export function packedInputs(ctx: Context): { recipe: RecipeFacts; plugin: Buffer | null } {
  const { decl, uid } = ctx;
  requireShared(decl);
  const plugin = readPluginObject(decl, uid, PLUGIN_LIMIT);
  requireInputs(decl, uid, plugin?.row);
  if (plugin?.bytes === null) throw new KitchenError('E_STATE_CHECK', 'template.plugin: digest', { checks: [pluginFailure('digest')] });
  const recipe = checkRecipe(decl), host = hostChecks(ctx, false), bad = host.find(check => !check.ok);
  if (bad) throw new KitchenError('E_HOST_PREREQ', bad.detail, { host });
  requireLaunchers(ctx);
  return { recipe, plugin: plugin?.bytes ?? null };
}
/** Makes the memory and the folder of the conversation where they are not there yet, and checks those that are. The caller holds the lock. */
export function packedState(ctx: Context, { recipe, plugin }: ReturnType<typeof packedInputs>): void {
  const { decl, uid, changes } = ctx, log = privateLog(ctx);
  prepareState(decl, uid, preparePreflight(ctx), view => [...checkPlugin(ctx, plugin, recipe, 'prepare', view), ...(ctx.stateSeams?.duringCheck?.(view) ?? [])],
    { note: change => changes.push(change), log, host: ctx.host ?? realHost, ...(ctx.stateSeams && { seams: ctx.stateSeams }) });
  const bad = externalChecks(ctx, recipe).find(check => !check.ok);
  if (bad) throw new KitchenError('E_RECIPE', bad.detail, { checks: [bad] });
}
/** The Host's own check of a recipe over the conversation as it is, without a start: why it would refuse, or null. `cwd`: where it will run. */
export function packedAdmission(ctx: Context, plugin: Buffer | null, start: { bun: string; app: string; recipe: string; cwd: string; env: Record<string, string> }): string | null {
  const { decl } = ctx, preflight = namedPreflight(decl, plugin);
  if (preflight === null) return null;
  const verdict = runHostAdmission({ prebuilt: true, ...start, script: preflight.script, schema: preflight.schema, dataDir: decl.paths.data_dir,
    env: { USER: decl.user, LOGNAME: decl.user, PATH: UNIT_PATH, ...start.env, HOME: decl.home } });
  return verdict.ok ? null : lostConversation(decl, false) ?? 'the Host\'s check before the start ' + admissionWords(verdict);
}
/** What can be told of the agent from outside its Host: its memory, its connectors and its backup. */
export function packedChecks(ctx: Context, cwd: string): Check[] {
  return [...stateChecks(ctx.decl, ctx.uid, ctx.host ?? realHost), ...hostServersFileCheck(ctx.decl, ctx.uid, cwd), ...externalChecks(ctx, checkRecipe(ctx.decl)), ...backupChecks(ctx.decl)];
}

/** Check the same transition before update can publish its candidate declaration. Start
 * repeats the check against its verified build and manager state, without trusting this result. */
export function updateTransition(ctx: Context, deployed: Deployed, previewStore?: string): Record<string, unknown> {
  const from = deployed.policy.profile, to = profileOf(ctx.decl);
  const v: Pick<Verified, 'checks' | 'recipe' | 'pluginBytes'> = { checks: [], recipe: null, pluginBytes: null };
  if (previewStore !== undefined) {
    const read = { ...ctx.decl, inputs: { dir: previewStore } };
    v.recipe = checkRecipe(read);
    v.pluginBytes = readPluginObject(read, ctx.uid, PLUGIN_LIMIT)?.bytes ?? null;
  }
  return checkTransition(ctx, v, from, to, 'deferred');
}

/** An update verifies resources already owned by this deployment; it cannot initialize them. */
export function requireExistingState(ctx: Context, entries: readonly { present: boolean }[] = statePreflight(ctx.decl, ctx.uid, ctx.host ?? realHost)): void {
  if (entries.some(entry => !entry.present))
    throw new KitchenError('E_STATE_CHECK', 'update requires all target state resources to exist; it does not seed state');
  if (!checkStore(ctx.decl.paths.data_dir, ctx.uid, true).ok)
    throw new KitchenError('E_DATA_DIR', 'update requires the existing DATA_DIR; it is not created or repaired');
}

/** How long a start waits for a run that the manager is bringing by itself: launchd's ten seconds, and the check. */
const COMING_MS = 20_000;

function startVerified(ctx: Context, v: Verified, externals: Record<string, unknown>, log: (line: Record<string, unknown>) => void, secrets: Map<string, string>, update?: UpdateActivation): Outcome {
  const { decl } = ctx, root = decl.paths.root, host = ctx.host ?? realHost;
  const secret = v.checks.find(check => check.name === 'secrets_file');
  // Start owns the uptake gate. For an upgrade it may reload the existing drop-in, never replace it. A stable unit's
  // load (unit.launch) is the engine's to (re)write; a build-bound one under launch: stable is refused below.
  const stable = ctx.stable ?? null;
  const red = v.checks.filter(check => !check.ok && check.name !== 'unit.local_check' && check.name !== 'unit.launch');
  if (!v.engineRefused && red.some(check => check.name === 'engine.prepared'))
    throw new KitchenError('E_NOT_PREPARED', 'the build is not prepared: run prepare first. Nothing was changed', { checks: v.checks,
      ...(v.buildDir && fs.existsSync(path.join(v.buildDir, '.prepared')) ? { built: true } : {}) });
  if (red.length) {
    const first = red[0]!;
    return { core: { externals, secrets_file: secret, changed: false, error_code: 'E_CHECK', msg: 'verify is not green, nothing was started: ' + red.map(check => check.name).join(', '), first_code: /^(?:template|state)\./u.test(first.name) ? 'E_STATE_CHECK' : null, checks: v.checks }, status: 3 };
  }
  const build = v.buildDir!, previous = v.deployed?.build ?? null;
  const first = previous === null, upgrade = !first && previous !== build;
  const activation = first ? 'first' : upgrade ? 'upgrade' : 'same_release';
  if (!first && (stable !== null) !== (v.deployed!.decl.launch === 'stable'))
    throw new KitchenError('E_UNIT', stable ? 'launch: stable: the deployed release ' + path.basename(previous!) + ' runs the build-bound unit (a link and '
      + 'drop-ins); the one-time migration to the stable launcher is not done by connectome-kitchen. Nothing was changed'
      : 'the deployed release ' + path.basename(previous!) + ' runs the stable launcher; leaving it (launch: stable removed) is not done by connectome-kitchen. Nothing was changed',
    { checks: v.checks });
  const activationView = () => showUnitProperties(guardArgv(ctx.unit, decl.tools.systemctl, 'readonly', '/dev/null'),
    ctx.unit, ['ActiveState', 'SubState', 'MainPID', 'UnitFileState', ...RELEASE_PROPERTIES]);
  // Under the stable launcher an agent whose Host keeps failing is replaced also between two of its runs: that is most of
  // its time, and the restart ends whatever comes up meanwhile. A start of the release that is there waits for the run instead.
  let unitBefore = first ? null : activationView();
  if (stable && !first && !upgrade) for (const until = performance.now() + COMING_MS; unitBefore !== null && isComing(unitBefore) && performance.now() < until; unitBefore = activationView())
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
  const running = (unit: NonNullable<ReturnType<typeof activationView>>) => unit.ActiveState === 'active' || (stable !== null && upgrade && isComing(unit));
  const stopped = unitBefore !== null && isStopped(unitBefore);
  const fragment = (target: string) => path.join(target, 'managed-units', ctx.unit);
  const beforeMatches = (unit: ReturnType<typeof activationView>) => unit !== null &&
    previous !== null && fragmentShows(ctx, previous, unit) &&
    (stopped ? isStopped(unit) : running(unit));
  if (!first && !beforeMatches(unitBefore)) {
    // Keep the existing unit diagnostic shape; release evidence is internal to activation.
    const unit = Object.fromEntries(SHOWN.map(key => [key, unitBefore?.[key] ?? null]));
    throw new KitchenError('E_UNIT', 'the manager must show the deployed fragment and a unit that is active or positively stopped', { unit });
  }
  ctx.bindingSwitch?.recheck();
  const transition = upgrade ? checkTransition(ctx, v, v.deployed!.policy.profile, ctx.release!.policy.profile, 'required',
    ctx.release!.policy.template !== null && canonicalJson(v.deployed!.policy.template) === canonicalJson(ctx.release!.policy.template)) : {};
  const agreements = upgrade ? agreementChanges(v.deployed!.decl, decl) : {};
  const agreement = Object.keys(agreements).length ? { agreement_changed: agreements } : {};
  if (Object.keys(agreements).length && !stopped)
    throw new KitchenError('E_UNIT', 'stop the deployed unit before changing agreed; nothing was started', { ...agreement, unit: unitBefore });

  const mode = first ? 'first-start' : stopped ? 'stopped-upgrade' : stable ? 'stable-start' : 'start';
  let serviceStart: { asked: string; ok: boolean } | undefined;
  let installationFailure: unknown, policyRefusal: string | undefined;
  let passedEnvironmentRead = false, localCheckInstalled = false;
  let gate: string | null = null, reloaded = false, unchanged = false;
  const refuseUnit = (reason: string): never => { gate = reason; throw new DeployError(reason); };
  const refusePlan = (reason: string): never => { policyRefusal = reason; throw new DeployError(reason); };
  const health = new Map<string, readonly string[]>();
  const checkActivation: ActivationCheck = plan => {
    passedEnvironmentRead = true;
    unchanged = plan.unchanged;
    // stable_launch: the root's unit file (no link into the build, no drop-in) and launcher; the check is the release's.
    const unitSource = stable ? stableFiles(decl, ctx.unit).unit : fragment(build);
    const expected = stable ? [unitSource, path.join(decl.paths.unit_dir, 'default.target.wants', ctx.unit), stableFiles(decl, ctx.unit).launcher]
      : [fragment(build), path.join(decl.paths.unit_dir, ctx.unit),
        path.join(decl.paths.unit_dir, 'default.target.wants', ctx.unit),
        path.join(decl.paths.unit_dir, ctx.unit + '.d', '90-connectome-env.conf')];
    if (plan.build !== build || plan.previous !== previous) refusePlan('activation build or previous pointer no longer matches verification');
    for (const [target, argv] of plan.lock_health) health.set(target, [...argv]);
    if (plan.units.size !== 1 || plan.units.get(ctx.unit) !== unitSource) refusePlan(stable ? 'activation requires exactly its named stable unit'
      : 'activation requires exactly its named unit in managed-units');
    if (plan.artifacts.size !== expected.length || !expected.every(file => plan.artifacts.has(file)))
      refusePlan('activation requires only WantedBy=default.target for boot activation');
    if (!first && !beforeMatches(activationView())) refuseUnit('the manager no longer shows the verified previous unit and state');
    if (stable) {
      // The launch check locates the agent through the locator (it names no strategy, no release): publish it, or hold.
      try { publishLocator(ctx.keep, decl, ctx.uid, change => ctx.changes.push(change)); }
      catch (error) { installationFailure = error; throw new DeployError('locator installation failed'); }
    } else {
      try { installLocalCheck(ctx, { upgrade, stopped }); localCheckInstalled = true; }
      catch (error) { installationFailure = error; throw new DeployError('local check installation failed'); }
    }
    if (!stable && upgrade && !localCheckOnDisk(ctx))
      refuseUnit('the existing drop-in and locator must match; kitchen does not replace them during an upgrade');
    // A stopped identical apply reloads inside the engine. An unchanged running apply does not.
    if (!stable && (upgrade || (!first && unchanged && !stopped))) {
      let uptake = localCheckLoaded(ctx);
      if (!uptake.loaded) {
        const done = guard(ctx, mode, 'daemon-reload');
        if (done.status === 0) ctx.changes.push('service manager reloaded');
        uptake = localCheckLoaded(ctx);
        if (done.status !== 0 || !uptake.loaded) refuseUnit('cannot take up the existing local check: ' + uptake.detail);
      }
    }
    // Last check before the engine can write the environment, pointer or units.
    if (ctx.bindingSwitch) {
      try { ctx.bindingSwitch.recheck(); }
      catch (error) {
        if (!(error instanceof KitchenError)) throw error;
        refuseUnit(error.detail);
      }
    }
  };
  const body = engineRequest(ctx, v.recipe!, mode, path.join(ctx.keep, 'systemctl-calls.log'));
  body.set('phase', 'activate');
  const gatedRun = (verb: string, invoke: () => void): void => {
    if (verb === 'daemon-reload') {
      reloaded = false;
      try { invoke(); }
      catch (error) { if (unchanged) gate = 'the service manager reload failed'; throw error; }
      reloaded = true;
      ctx.changes.push('service manager reloaded');
    } else if (verb === 'restart' || verb === 'start') {
      const target = pointer(ctx);
      if (stopped && upgrade && target === previous) refuseUnit('cannot start the previous release of a stopped upgrade');
      if (!stable) {
        // stable_launch: no drop-in to take up; an update that writes no unit reloads nothing (NeedDaemonReload says).
        const uptake = localCheckLoaded(ctx);
        if (!reloaded) refuseUnit('no daemon-reload of this activation preceded the start');
        if (!uptake.loaded || !localCheckOnDisk(ctx)) refuseUnit(uptake.detail);
      }
      const state = activationView();
      if (target === null || (target !== build && target !== previous) ||
          !state || state.NeedDaemonReload !== 'no' || !fragmentShows(ctx, target, state))
        refuseUnit('the manager has not loaded the expected fragment for this start');
      log({ op: 'start', step: 'gate before unit start', loaded: true, ...(stable ? { launch: 'stable', release: path.basename(target ?? '') } : {}) });
      serviceStart = { asked: verb + ' ' + ctx.unit, ok: false };
      ctx.changes.push('unit ' + verb + ' requested');
      invoke();
      serviceStart.ok = true;
      ctx.changes.push('unit started');
    } else {
      invoke();
      if (verb === 'stop') ctx.changes.push('unit stop requested');
    }
  };
  if (update) update.state = 'uncertain';
  const applied = callEngine(ctx, 'apply', body, { secrets, gate: gatedRun, health, check_activation: checkActivation,
    start_inactive: stopped, restore_inactive: stopped,
    log: row => {
      // Unsafe old environment refusals leave the private log byte-identical. Other early SafeErrors have engine
      // reasons; an unexpected exception may carry uncontrolled text, so record only the fixed fact.
      if (!passedEnvironmentRead && row['engine_refused'] === 'E_ENVIRONMENT_FILE') return;
      log(row['engine_unexpected'] === undefined ? row : { engine_unexpected: true });
    } });
  if (update && applied.status !== 0 && !applied.activationFailure && pointer(ctx) === previous && serviceStart === undefined)
    update.state = 'not_started';
  if (installationFailure !== undefined) throw installationFailure;
  const engine = plain(applied.core) as Record<string, unknown>;
  const envRefused = engine['error_code'] === 'E_ENVIRONMENT_FILE' && !passedEnvironmentRead;
  if (!envRefused) log({ op: 'start', step: 'activate', activation, request_id: v.requestId, status: applied.status });
  if (engine['changed'] === true) ctx.changes.push('deployment');
  // The secrets model (stable_launch, or a root that has held a stable release): what was created and undone is the
  // engine's to say (rollback.secret_files_undo); nothing is ever written over a file there.
  const modeled = stable !== null || stableRoot(root);
  if (applied.activationFailure && !unchanged && !modeled) ctx.changes.push('candidate secrets.env written during activation');

  const inspect = inspectCommand(ctx.unit) + '; readlink ' + path.join(root, 'current') +
    '; inspect the unit fragment and the environment files of the affected builds';
  const confirm = (target: string, inactive: boolean) => {
    if (stable) {
      // The stable unit names no release: current (what a check reads) and admitted (what its run started) do.
      const state = activationView(), admitted = readAdmitted(root, ctx.uid);
      const confirmed = pointer(ctx) === target && state !== null && state.NeedDaemonReload === 'no' && stableFragment(ctx, state) &&
        (inactive ? isStopped(state) : state.ActiveState === 'active' && admitted?.release === target);
      return { confirmed, detail: confirmed ? 'current, the stable unit, its state and the admitted release confirmed'
        : 'current, the stable unit, its expected state or the admitted release could not be confirmed', inspect,
        uptake: { loaded: confirmed, detail: 'stable launcher: the unit runs the release\'s launch check (ExecCondition) before every start' } };
    }
    const state = activationView(), uptake = localCheckLoaded(ctx);
    const confirmed = pointer(ctx) === target && state !== null && state.NeedDaemonReload === 'no' &&
      releaseFragment(ctx, target, state) && (inactive ? isStopped(state) : state.ActiveState === 'active') &&
      uptake.loaded && localCheckOnDisk(ctx);
    return { confirmed, detail: confirmed ? 'current, fragment, unit state and local check confirmed' :
      'current, fragment, expected unit state or blocking local check could not be confirmed', inspect, uptake };
  };

  let rollback: { confirmed: boolean; detail: string; inspect: string } | null = null;
  // stable_launch: no rollback by design (the engine's refusal code says why); current names the candidate.
  const refusal = applied.activationFailure?.refusal ?? null;
  if (refusal !== null) {
    rollback = { confirmed: false, detail: refusal + ': ' + LAUNCH_REFUSALS[refusal], inspect };
    if (update) update.state = refusal.toLowerCase() as UpdateActivation['state'];
  } else if (applied.activationFailure?.restored || (first && localCheckInstalled && applied.status !== 0)) {
    if (first) {
      const retired = retirement(ctx);
      rollback = applied.activationFailure?.restored === false ? { ...retired, confirmed: false, detail: 'engine rollback failed; ' + retired.detail } : retired;
    } else rollback = confirm(previous!, stopped);
  } else if (applied.activationFailure) rollback = { confirmed: false, detail: 'the engine did not confirm rollback', inspect };

  if (rollback && v.deployed?.policy.agent_clis) {
    const facts = v.deployed.policy.agent_clis;
    const systemChanged = cliChecks(v.deployed.decl, facts, ctx.uid).some(check =>
      !check.ok && Object.entries(facts).some(([name, fact]) => check.name === 'agent_cli.' + name && fact.source === 'system'));
    if (systemChanged) rollback = { ...rollback, confirmed: false,
      detail: rollback.detail + '; connectome-kitchen cannot restore the previous system CLI: it has changed. Set right what stopped the new release, and run the update again' };
  }
  if (update && rollback?.confirmed) update.state = 'rolled_back';
  // The secrets model (stable_launch, or a root that has held a stable release): Kitchen deletes no secret file. The engine's
  // undo removed only the files its activation created (still those inodes) and kept anything else; Kitchen reports it.
  // Also a failure before the rollback began (the origin record's write): its undo may have left a directory.
  const undo = applied.activationFailure?.secrets_undo ?? applied.secretsUndo ?? null;
  const envFile = path.join(build, 'secrets.env');
  let envCleanup: ReturnType<typeof removeOwnedBuildEnvironment> | 'kept_unconfirmed' | 'kept_current' | 'kept' | 'not_created' = 'kept_unconfirmed';
  if (rollback?.confirmed) {
    const onUnlink = () => ctx.changes.push('candidate secrets.env removed after confirmed rollback');
    if (modeled) {
      envCleanup = undo?.removed.includes(envFile) ? 'removed' : undo?.kept.length ? 'kept' : 'not_created';
      if (undo?.removed.length) ctx.changes.push('the engine removed the secret files its activation created');
    } else envCleanup = pointer(ctx) === build ? 'kept_current' : removeOwnedBuildEnvironment(root, v.requestId!, ctx.uid, host, onUnlink);
    if (first) {
      const removed = removeLocalCheck(ctx);
      if (removed !== null) ctx.changes.push(removed);
    }
  }

  const success = applied.status === 0 ? confirm(build, false) : null;
  if (update && success?.confirmed) update.state = 'active';
  // The secrets model: on the stable launcher, and in a root that has held a stable release (a start after the switch
  // back), no superseded release's secret file is deleted (an earlier operation wrote it): they are listed for the
  // operator. Otherwise: the oracle's sweep, as before.
  const cleanup = success?.confirmed ? (modeled ? releaseSecretsLeft(root, v.requestId!, ctx.uid)
    : sweepBuildEnvironments(root, v.requestId!, ctx.uid, host,
      id => ctx.changes.push('superseded secrets.env removed from ' + id))) : null;
  const launch = stable ? { stable: true, release: v.requestId, unit: stableFiles(decl, ctx.unit).unit, launcher: stableFiles(decl, ctx.unit).launcher,
    current: pointer(ctx), admitted: readAdmitted(root, ctx.uid), refusal, ...(applied.activationFailure?.reconciled ? { reconciled: applied.activationFailure.reconciled } : {}) } : null;

  const core = { externals, changed: ctx.changes.length > 0, changes: ctx.changes, request_id: v.requestId, build_dir: build,
    first_start: first, activation, previous, ...transition, ...agreement, engine: { apply: engine },
    started: (engine['activate'] as Record<string, unknown> | undefined)?.['started'] ?? [],
    service_manager_start: serviceStart ?? null, ...(launch ? { local_check: null, launch } : { local_check: { file: localCheckDropin(ctx).file, loaded: success?.uptake.loaded ?? false,
      detail: success?.uptake.detail ?? gate, kept: first && rollback !== null ? !rollback.confirmed : null } }),
    ...(rollback === null ? {} : { rollback: { attempted: applied.activationFailure !== undefined, confirmed: rollback.confirmed,
      detail: rollback.detail, inspect: rollback.confirmed ? null : rollback.inspect, secrets_env: envCleanup,
      ...(modeled && undo ? { secret_files_undo: undo } : {}) } }),
    ...(cleanup === null ? {} : { secrets_cleanup: cleanup }), secrets_file: secret, checks: v.checks, network: networkOf(ctx, v.requestId) };
  if (applied.status !== 0 && refusal !== null) {
    // The release and the refusal code, first: the operator decides (docs/kitchen-cli.md, "The stable launcher").
    // FRESH_CHECK_FAILED: what the reconciliation proved (the release left running, refused, or uncertain and held).
    const fresh = applied.activationFailure?.reconciled?.fresh;
    return { core: { ...core, error_code: 'E_ENGINE', msg: 'release ' + v.requestId + ': ' + refusal + ': ' + LAUNCH_REFUSALS[refusal]
      + (fresh ? '; ' + freshOutcome(fresh) : '') + '. Inspect: ' + inspect, engine_error_code: engine['error_code'] ?? null }, status: 1 };
  }
  if (applied.status !== 0) {
    const back = rollback === null ? '' : rollback.confirmed
      ? '; kitchen confirmed ' + (first ? 'the unit retired' : 'the previous deployment restored') + '; secrets.env: ' + envCleanup
        + (envCleanup === 'kept' && undo ? ' (not created by this activation, kept: ' + undo.kept.join(', ') + ')' : '')
      : '; kitchen could NOT confirm ' + (first ? 'the unit retired' : 'rollback') + ' (' + rollback.detail + '); secrets.env kept. ' +
        (first ? 'Inspect the remaining unit: ' : 'Inspect: ') + rollback.inspect;
    const code = envRefused ? 'E_ENVIRONMENT_FILE' : gate !== null || (unchanged && stopped) ? 'E_UNIT' : 'E_ENGINE';
    const msg = gate !== null ? 'service-manager gate refused: ' + gate +
      (serviceStart === undefined ? '; the unit was not started (no Host turn)' : '') : envRefused ? 'unusable existing unit environment file'
      : policyRefusal ?? (applied.secretFileRefusal !== undefined && modeled
        ? applied.secretFileRefusal + ' (the release\'s secret files now: ' + (releaseSecretFiles(build).join(', ') || 'none') + ')'
        : applied.secretFileRefusal) ?? 'the engine refused or failed in activate';
    const left = undo?.left.length ? '; left in place for separate cleanup (holds files this activation did not create): ' + undo.left.join(', ') : '';
    return { core: { ...core, error_code: code, msg: msg + back + left, engine_error_code: engine['error_code'] ?? null }, status: 1 };
  }
  if (!success?.confirmed)
    return { core: { ...core, error_code: 'E_UNIT', msg: 'activation could not be confirmed: ' + success?.detail +
      '; secrets.env kept. Inspect: ' + inspect }, status: 1 };
  if (cleanup !== null && 'cleanup_failed' in cleanup && cleanup.cleanup_failed.length)
    return { core: { ...core, error_code: 'E_ENGINE', msg: 'the release is active, but environment cleanup could not be completed durably' }, status: 1 };
  return { core, status: 0 };
}

/**
 * After a failed first start: whether kitchen itself confirms the unit retired, as the engine's rollback attempts it.
 * Confirmed only if no `current` pointer, no unit link and no `default.target.wants` link are there (`lstat`: a dangling
 * link counts as there), and the service manager answers that the unit is not active. Anything else (a link left, the
 * manager not answering, the unit active) is incomplete or uncertain: the local check stays, and the operator inspects.
 */
function retirement(ctx: Context): { confirmed: boolean; detail: string; inspect: string } {
  const unitFile = path.join(ctx.decl.paths.unit_dir, ctx.unit), wants = path.join(ctx.decl.paths.unit_dir, 'default.target.wants', ctx.unit);
  const inspect = inspectCommand(ctx.unit) + '; ls -l ' + unitFile + ' ' + wants + ' (docs/kitchen-cli.md, "A first start that failed")';
  const left: string[] = [];
  const there = (file: string): boolean => { try { return occupied(file); } catch { return true; } };
  if (there(unitFile)) left.push('the unit link is there');
  if (there(wants)) left.push('the default.target.wants link is there');
  const state = unitState(ctx), active = state['ActiveState'];
  if (!isStopped(state)) left.push('the service manager did not confirm positive inactivity');
  if (there(path.join(ctx.decl.paths.root, 'current'))) left.push('the current pointer is there');
  return left.length === 0 ? { confirmed: true, detail: 'no current pointer, no unit link, no wants link; the unit is ' + active, inspect }
    : { confirmed: false, detail: left.join('; '), inspect };
}

// ---------------------------------------------------------------------------------------------------------------------
// readback

const SHOWN = ['ActiveState', 'SubState', 'MainPID', 'LoadState', 'UnitFileState', 'FragmentPath'] as const;

export function unitState(ctx: Pick<Context, 'unit' | 'decl'>): Record<string, string | null> {
  const result: Record<string, string | null> = {};
  for (const property of SHOWN) {
    result[property] = showUnit(guardArgv(ctx.unit, ctx.decl.tools.systemctl, 'readonly', '/dev/null'), ctx.unit, property);
  }
  return result;
}
const RUNNING = new Set(['active', 'activating', 'reloading', 'deactivating', 'refreshing']);
const isRunning = (unit: Record<string, string | null>): boolean => RUNNING.has(unit['ActiveState'] ?? '');
// Preserve the slice-1 test helper names after moving their implementation to state.ts.
export { treeInventory, treeDigest } from './state.js';

type Deployed = ReturnType<typeof readCurrentRelease>;
type SectionStatus = 'unsupported' | 'not_read';
type StateSection = { status: SectionStatus | 'ok' | 'red' | 'failed'; template?: StateResult['values']; kitchen: Check[] };
type MilestoneSection = { status: SectionStatus | MilestoneResult['status']; name: string | null; reason: MilestoneResult['reason'];
  fields?: MilestoneResult['fields']; evidence: (ReadFields['evidence'][string] & {
    resource: string; release: ReadFields['release']; record: MilestoneResult['record'];
  }) | null };

/**
 * The Host admission of a prepared release: its pinned Bun, its own Host app, the agent's data directory and
 * the build's runtime recipe, for the script and verdict schema the agent's plugin names. Throws if the build's lock or
 * app is not usable.
 */
export function hostAdmissionRequest(release: ReturnType<typeof readCurrentRelease>, uid: number, script: string,
  schema: HostAdmissionSchema): Omit<HostAdmissionRequest, 'env'> {
  const { decl, build, id } = release;
  return { ...(!decl.pins.cook && { prebuilt: true }), bun: hostBun(decl, build), app: hostAppDir(build, readLock(build, uid), uid), script, schema,
    dataDir: decl.paths.data_dir, recipe: runtimeRecipePath(decl.paths.root, id) };
}

/** Readback hooks and the native client can also execute code from app/. */
function deployedImportCheck(ctx: Context, release: Deployed): Check {
  const { decl, policy, build, templateBytes } = release;
  try {
    if (!templateBytes || !policy.template) throw new Error();
    const bytes = openedBytes(path.join(build, 'cook-recipe.json'), ctx.uid, 0o600, RECIPE_LIMIT);
    if (sha256(bytes) !== policy.recipe_sha256) throw new Error();
    return importCheck({ ...ctx, decl, template: { pin: policy.template, bytes: templateBytes },
      ...(policy.agent_clis && { agentClis: policy.agent_clis }) }, build, effectiveFacts(decl, parseRecipe(bytes), bytes, policy.recipe_sha256));
  } catch { return { name: 'host.prebuilt', ok: false, detail: 'cannot verify the prebuilt release' }; }
}

function readLock(build: string, uid: number): Obj {
  const file = path.join(build, 'connectome.lock'), mode = fs.lstatSync(file).mode & 0o7777;
  if (![0o400, 0o600, 0o644].includes(mode)) throw new Error('unsafe lock mode');
  const lock = parseJson(new TextDecoder('utf-8', { fatal: true }).decode(openedBytes(file, uid, mode, RELEASE_RECORD_LIMIT)));
  if (!isObj(lock)) throw new Error('bad lock');
  return lock;
}

function lockFacts(lock: Obj | null) {
  if (!lock) return null;
  const field = (value: Json | undefined, key: string) => isObj(value) ? value[key] : undefined;
  const word = (value: Json | undefined) => typeof value === 'string' && /^[A-Za-z0-9._@/+:-]{1,128}$/u.test(value)
    && !credential_shaped(value) ? value : null;
  return {
    ...(lock.agent_binding !== undefined && { agent_binding: word(lock.agent_binding) }),
    ...(lock.prebuiltHost && { prebuilt_tree_sha256: word(field(lock.prebuiltHost, 'tree_sha256')) }),
    cook: word(field(lock.cook, 'version')),
    connectome_host: word(field(lock.connectomeHost, 'commit')),
    host_dependencies: Array.isArray(lock.hostDependencies) ? lock.hostDependencies.map(dep => ({
      name: word(field(dep, 'name')), version: word(field(dep, 'version')), sha256: word(field(dep, 'sha256')),
    })) : [],
  };
}

export function hostAppDir(build: string, lock: Obj, uid: number): string {
  const host = lock['connectomeHost'], pinned = isObj(host) ? host['path'] : undefined;
  const app = pinned === undefined ? path.join(build, 'app') : pinned;
  if (typeof app !== 'string' || path.resolve(app) !== app || (app !== build && !app.startsWith(build + '/')))
    throw new Error('bad dependency path');
  for (let dir = app;; dir = path.dirname(dir)) {
    const entry = fs.lstatSync(dir);
    if (!entry.isDirectory() || entry.uid !== uid || (entry.mode & 0o022) !== 0) throw new Error('unsafe dependency directory');
    if (dir === build) return app;
  }
}

async function callerRelease(ctx: Context, deployed: Deployed | null) {
  try {
    requireInputs(ctx.decl, ctx.uid);
    const recipe = checkRecipe(ctx.decl);
    await selectClis(ctx);
    const named = nameBuild(ctx, engineRequest(ctx, recipe, 'readonly', '/dev/null'));
    if (named.request_id !== null) return { release_id: named.request_id, matches_deployed: deployed ? named.request_id === deployed.id : null };
    return { release_id: null, matches_deployed: null, reason: named.error_code ?? 'E_ENGINE' };
  } catch (error) {
    return { release_id: null, matches_deployed: null, reason: error instanceof KitchenError ? error.code : 'E_FAILED' };
  }
}

/** Readback may make a verified private copy, but never publishes it or opens live files while running. */
export async function readback(caller: Caller): Promise<Outcome> {
  const fd = occupied(path.join(caller.keep, STATE_LOCK)) ? lockKitchen(caller) : null;
  try { return await readbackLocked(caller); } finally { if (fd !== null) fs.closeSync(fd); }
}

async function readbackLocked(caller: Caller): Promise<Outcome> {
  let deployed: Deployed | null = null;
  try { deployed = readCurrentRelease(locatorPath(caller.keep), caller.uid, caller.host ?? realHost); }
  catch (error) {
    if (error instanceof BindingRecordMismatch)
      throw new KitchenError('E_CHECK', error.message, { checks: [{ name: 'unit.release', ok: false, detail: error.message }] });
  }
  let candidate: Context | null = null;
  let comparison: Awaited<ReturnType<typeof callerRelease>>;
  try {
    candidate = resolveCaller(caller);
    comparison = await callerRelease(candidate, deployed);
  } catch (error) {
    comparison = { release_id: null, matches_deployed: null, reason: error instanceof KitchenError ? error.code : 'E_FAILED' };
  }
  if (!deployed && !candidate) return { status: 3, core: { changed: false, ok: false, current: null, template: null,
    error_code: 'E_CHECK', msg: 'no valid deployed release binding',
    checks: [{ name: 'unit.release', ok: false, detail: 'no valid deployed release binding' }],
    readback: {
      config: { status: 'red', request_id: null, policy_sha256: null, template: null, profile: null, recipe_sha256: null,
        pins: null, lock: lockFacts(null), caller: comparison },
      state: { status: 'not_read', kitchen: [] },
      running: { status: 'other', ActiveState: null, SubState: null, MainPID: null, local_check_taken_up: false },
      milestone: { status: 'not_read', name: null, reason: null, evidence: null },
    },
  } };
  // The caller locates this unit; its policy must not override the deployed unit's tools, paths, or plugin.
  const ctx: Context = deployed ? { ...caller, decl: deployed.decl, unit: unitName(deployed.decl) } : candidate!;
  if (deployed?.policy.template && deployed.templateBytes)
    ctx.template = { pin: deployed.policy.template, bytes: deployed.templateBytes };
  const { decl, uid } = ctx, checks: Check[] = [];
  const secret = secretsCheck(secretsFile(ctx));
  checks.push(secret);
  checks.push({ name: 'unit.release', ok: deployed !== null, detail: deployed
    ? 'current names a prepared build bound to this release policy' : 'no valid deployed release binding' });
  let lock: Obj | null = null;
  if (deployed) {
    checks.push(...environmentCheck(ctx, deployed.build), ...cliChecks(decl, deployed.policy.agent_clis ?? {}, uid));
    try {
      const recorded = readLock(deployed.build, uid);
      if (canonicalJson(recorded.agent_clis ?? null) === canonicalJson(deployed.policy.agent_clis ?? null)) lock = recorded;
    } catch { /* red below */ }
    if (!decl.pins.cook) {
      const check = deployedImportCheck(ctx, deployed);
      checks.push(check);
      if (!check.ok) lock = null;
    }
    checks.push({ name: 'build.records', ok: lock !== null, detail: lock ? 'deployment.json and connectome.lock read' : 'the build lock is not readable' });
  }
  const unit = unitState(ctx), answered = ['ActiveState', 'SubState', 'MainPID'].every(key => !!unit[key]);
  const running = answered && isRunning(unit), stopped = answered && isStopped(unit);
  checks.push({ name: 'unit.answered', ok: answered, detail: answered ? 'the manager returned the unit state' : 'the manager did not return the unit state' });
  if (answered && !running && !stopped) checks.push({ name: 'unit.state', ok: false, detail: 'the unit is neither running nor positively stopped' });
  const current = deployed?.build ?? null;
  const stableUnit = decl.launch === 'stable';
  if (stableUnit) {
    // The stable unit names no release. What runs is the release `admitted` names (its check admitted it),
    // what the next start checks is the one `current` names; a running unit must be running the current release.
    checks.push(stableUnitReport(ctx));
    const admitted = readAdmitted(decl.paths.root, uid);
    const admittedOk = current !== null && (!running || admitted?.release === current);
    checks.push({ name: 'unit.admitted', ok: admittedOk, detail: admittedOk ? (running ? 'the running start was admitted for the release current names' : 'not running')
      : 'the running start was admitted for another release than current names, or none is recorded' });
  } else {
    let linkOk = false;
    try { linkOk = current !== null && fs.readlinkSync(path.join(decl.paths.unit_dir, ctx.unit)) === path.join(current, 'managed-units', ctx.unit); } catch { /* no link */ }
    checks.push({ name: 'unit.link', ok: linkOk, detail: linkOk ? 'the unit link names the deployed managed unit' : 'the unit link is missing or names something else' });
  }
  const local = deployed && !stableUnit ? localCheckReport(ctx) : null;
  if (local) checks.push(local);
  checks.push(...externalChecks(ctx, null));
  const lost = lostConversation(decl, false);
  if (lost !== null) checks.push({ name: 'conversation', ok: false, detail: lost });
  checks.push(...backupChecks(decl));

  const resources = readbackResources(decl, uid, ctx.host ?? realHost);
  const kitchen = resources.flatMap(resource => resource.checks);
  const pin = decl.plugin;
  const hasState = pin?.capabilities.includes('state') === true;
  const hasMilestone = pin?.capabilities.includes('milestone') === true;
  const state: StateSection = { status: hasState ? 'not_read' : 'unsupported', kitchen };
  const milestone: MilestoneSection = { status: hasMilestone ? 'not_read' : 'unsupported',
    name: hasMilestone ? pin!.milestone! : null, reason: null, evidence: null };
  if (stopped && (hasState || hasMilestone)) {
    const badCopy = (detail: string) => {
      checks.push({ name: 'readback.copy', ok: false, detail });
      if (hasState) { state.status = 'failed'; delete state.template; }
      if (hasMilestone) Object.assign(milestone, { status: 'unknown', reason: 'unreadable', evidence: null });
    };
    if (!deployed || !lock) badCopy('there is no verified prepared build for readback');
    else {
      let scratch: string | undefined;
      try {
        const build_app = hostAppDir(deployed.build, lock, uid);
        const keys = pin!.readback!;
        const selected = keys.map(key => resources.find(resource => resource.key === key)!);
        if (selected.some(resource => !resource.check.ok))
          throw new CopyError('a resource is not a real directory proved to belong to this kitchen');
        scratch = fs.mkdtempSync(path.join(ctx.keep, 'readback-'));
        const view = readbackCopies(ctx, deployed, selected, scratch);
        kitchen.push(...selected.flatMap(({ key, verifyCopy }) => verifyCopy(view.copies[key]!)));
        if (kitchen.some(check => check.name.endsWith('.origin') && !check.ok))
          throw new CopyError('a copied resource does not prove its origin');
        const acceptState = (result: StateResult) => {
          const reported = templateChecks(result.checks);
          checks.push(...reported);
          state.status = [...reported, ...kitchen].every(check => check.ok) ? 'ok' : 'red';
          state.template = result.values;
        };
        const base: ReadFields = { config: pin!.config ?? {}, agent: pluginAgent(decl),
          copies: view.copies, evidence: view.evidence, release: { request_id: deployed.id, policy_sha256: deployed.sha256 }, build_app };
        readbackHooks(deployed, uid, scratch, base, keys[0]!, view.unchanged, state, milestone, acceptState, checks);
      } catch (error) {
        badCopy(error instanceof CopyError ? error.message : error instanceof KitchenError && error.detail === 'a link or a special file'
          ? 'a resource holds a symbolic link or a special file: not copied' : 'a resource or the build dependency path could not be copied or checked');
      } finally {
        if (scratch !== undefined) {
          try { removeReadbackScratch(scratch); } catch { badCopy('the readback scratch could not be removed'); }
        }
      }
    }
  }
  checks.push(...kitchen);
  const receipts = (() => { try { return fs.readdirSync(path.join(ctx.keep, 'receipts')).filter(leaf => RECEIPT.test(leaf)).sort().slice(-10); } catch { return []; } })();
  const template = deployed?.policy.template ? observationView(ctx.keep, deployed.policy.template, uid) : null;
  const config = { status: deployed && lock ? 'ok' : 'red', request_id: deployed?.id ?? null, policy_sha256: deployed?.sha256 ?? null,
    template, profile: deployed?.policy.profile ?? null, recipe_sha256: deployed?.policy.recipe_sha256 ?? null,
    pins: deployed?.pins ?? null, lock: lockFacts(lock), caller: comparison,
    ...(deployed?.policy.agent_clis && { agent_clis: deployed.policy.agent_clis }) };
  const readback = { config, state, running: { status: running ? 'running' : stopped ? 'stopped' : 'other',
    ActiveState: unit['ActiveState'], SubState: unit['SubState'], MainPID: unit['MainPID'], local_check_taken_up: local?.ok ?? false,
    ...(decl.launch === 'stable' ? { launch: launchView(ctx) } : {}) }, milestone };
  const ok = checks.every(check => check.ok);
  const core = { externals: externalsReceipt(ctx, checks), ...gitUsage(decl), binding: chosenBinding(decl.agent), template, changed: false, ok, current, secrets_file: secret, readback, checks, receipts,
    ...(!decl.pins.cook && { network: networkOf(ctx, deployed?.id) }) };
  return ok ? { core, status: 0 } : { core: { ...core, error_code: 'E_CHECK', msg: 'not every readback check is green: ' + checks.filter(check => !check.ok).map(check => check.name).join(', ') }, status: 3 };
}

class CopyError extends Error {}

function readbackCopies(ctx: Context, deployed: Deployed, resources: ReturnType<typeof readbackResources>, scratch: string) {
  const { uid } = ctx;
  fs.chmodSync(scratch, 0o700);
  const before = resources.map(resource => treeInventory(resource.at, uid));
  const copies = Object.fromEntries(resources.map(({ key }) => [key, path.join(scratch, key)]));
  const copied = resources.map(({ key, at }, i) => {
    const copy = copies[key]!;
    snapshot(at, copy, uid);
    if (!copyIsPrivate(copy, scratch, uid)) throw new CopyError('the copy is not private');
    const inventory = treeInventory(copy, uid);
    if (inventory.content !== before[i]!.content) throw new CopyError('the copy does not match the live inventory');
    return inventory;
  });
  if (!resources.every(({ at }, i) => treeInventory(at, uid).sha256 === before[i]!.sha256))
    throw new CopyError('a live resource changed during copying');
  if (!isStopped(unitState(ctx)) || pointer(ctx) !== deployed.build)
    throw new CopyError('the unit left the stopped state or the release changed while it was copied');
  if (!openedBytes(path.join(deployed.build, '.prepared'), uid, 0o600, 64).equals(Buffer.from(deployed.id)))
    throw new CopyError('the deployed build is no longer prepared');
  const evidence = Object.fromEntries(resources.map(({ key }, i) => [key, { copy_inventory_sha256: copied[i]!.sha256 }]));
  const unchanged = () => resources.every(({ key }, i) => {
    try { return copyIsPrivate(copies[key]!, scratch, uid) && treeInventory(copies[key]!, uid).sha256 === copied[i]!.sha256; }
    catch { return false; }
  });
  return { copies, evidence, unchanged };
}

function readbackHooks(deployed: Deployed, uid: number, scratch: string, base: ReadFields, resource: string,
  unchanged: () => boolean, state: StateSection, milestone: MilestoneSection, acceptState: (result: StateResult) => void, checks: Check[]): void {
  const pin = deployed.decl.plugin!;
  const nodeOk = pinnedNode(deployed.decl);
  const invoke = <R extends Request>(request: R) => {
    const bytes = readReleasePlugin(deployed, uid);
    if (bytes === null) return { failure: 'digest' as const };
    if (!nodeOk) return { failure: 'node_pin' as const };
    const answer = runPlugin(process.execPath, bytes, pin.sha256, request, scratch);
    return unchanged() ? answer : { failure: 'copy_changed' as const };
  };
  const failedState = () => { if (state.status !== 'unsupported') { state.status = 'failed'; delete state.template; } };
  const unknownMilestone = () => {
    if (milestone.status !== 'unsupported') Object.assign(milestone, { status: 'unknown', reason: 'unreadable', evidence: null });
  };
  let failure: Failure | null = null;
  if (state.status !== 'unsupported') {
    const answer = invoke({ ...base, protocol: PROTOCOL, hook: 'state' });
    if ('failure' in answer) {
      failure = answer.failure;
      failedState();
      if (failure === 'copy_changed') unknownMilestone();
    } else acceptState(answer.result);
  }
  if (milestone.status !== 'unsupported' && failure !== 'copy_changed') {
    const answer = invoke({ ...base, protocol: PROTOCOL, hook: 'milestone', milestone: pin.milestone!, resource });
    if ('failure' in answer) {
      unknownMilestone();
      if (answer.failure === 'copy_changed') failedState();
      if (failure === null || answer.failure === 'copy_changed') failure = answer.failure;
    } else {
      const { status, reason, fields, record } = answer.result;
      Object.assign(milestone, { status, reason, fields, evidence: { resource, ...base.evidence[resource]!, release: base.release, record } });
    }
  }
  if (failure !== null) checks.push(pluginFailure(failure));
}

/** Modes also belong to disposable directories: make them traversable for removal, never following a link. */
function removeReadbackScratch(scratch: string): void {
  const dev = fs.lstatSync(scratch).dev;
  const visit = (dir: string) => {
    const info = fs.lstatSync(dir);
    if (!info.isDirectory() || info.dev !== dev || info.uid !== process.geteuid!()) return;
    fs.chmodSync(dir, 0o700);
    for (const leaf of fs.readdirSync(dir)) visit(path.join(dir, leaf));
  };
  visit(scratch);
  fs.rmSync(scratch, { recursive: true, force: true });
}

export function runOp(op: Exclude<Op, 'fetch' | 'readback' | 'remove' | 'update'>, ctx: Context, options: { descriptor?: ReadonlyMap<string, unknown> } = {}): Promise<Outcome> {
  switch (op) {
    case 'plan': return plan(ctx);
    case 'prepare': return prepare(ctx);
    case 'verify': return verify(ctx);
    case 'start': return startOrSayWhy(ctx, options.descriptor);
  }
}
/** Whether a Host of this agent ever ran. The stable launcher keeps `current` after a first start that its check refused, so
 * there only an admission tells: `admitted`, which the next check takes away, or a build's mark, which the next `start` does. */
function everRan(ctx: Context, stable: boolean): Ran {
  if (pointer(ctx) === null) return false;
  if (!stable) return true;
  const { root } = ctx.decl.paths, builds = path.join(root, 'builds');
  try {
    return readAdmitted(root, ctx.uid) !== null || fs.readdirSync(builds).some(id => occupied(path.join(builds, id, LAUNCHED))) || 'perhaps';
  } catch { return 'perhaps'; }
}
/** `start`, whose failure says that the conversation is gone, where it is: the Host says it in the service log only. */
async function startOrSayWhy(ctx: Context, descriptor?: ReadonlyMap<string, unknown>): Promise<Outcome> {
  const ran = everRan(ctx, ctx.decl.launch === 'stable');
  try {
    let outcome: Outcome;
    try { outcome = await start(ctx, descriptor); } catch (error) {
      // A stopped agent whose build is complete, but for the launch files that another connectome-kitchen wrote for it (a
      // newer one came with another agent of this account): prepare writes this one's, and builds nothing.
      if (!(error instanceof KitchenError) || error.extra['built'] !== true) throw error;
      if (ran !== false && !isStopped(unitState(ctx)))
        throw new KitchenError(error.code, 'the agent runs as another connectome-kitchen prepared it, and goes on running. For this one to take it over, run connectome stop and then connectome start', error.extra);
      const prepared = await prepare(ctx);
      if (prepared.status !== 0) return prepared;
      outcome = await start(ctx, descriptor);
    }
    const lost = outcome.status === 0 ? null : lostConversation(ctx.decl, ran);
    if (lost !== null) (outcome.core as Record<string, unknown>)['msg'] = withLost(String(outcome.core['msg']), lost, ran);
    return outcome;
  } catch (error) {
    const lost = error instanceof KitchenError ? lostConversation(ctx.decl, ran) : null;
    throw lost === null ? error : new KitchenError((error as KitchenError).code, withLost((error as KitchenError).detail, lost, ran), (error as KitchenError).extra);
  }
}
/** Use the active release's native terminal client or a standalone foreground profile. */
export async function chat(ctx: Context, terminal: number, term: string, descriptor?: ReadonlyMap<string, unknown>): Promise<Outcome> {
  const { decl } = ctx;
  if (decl.launch !== 'tui') {
    let deployed: Deployed, app: string, lock: Obj;
    try {
      deployed = readCurrentRelease(locatorPath(ctx.keep), ctx.uid, ctx.host ?? realHost);
      lock = readLock(deployed.build, ctx.uid);
      app = hostAppDir(deployed.build, lock, ctx.uid);
    } catch { throw new KitchenError('E_NOT_PREPARED', 'No active Host release. Start the agent before opening chat.'); }
    if (!deployed.decl.pins.cook && !deployedImportCheck(ctx, deployed).ok)
      throw new KitchenError('E_CHECK', 'the prebuilt Host differs from the release');
    const ran = everRan(ctx, deployed.decl.launch === 'stable'), lostNow = () => lostConversation(deployed.decl, ran);
    const pid = showUnit(guardArgv(ctx.unit, deployed.decl.tools.systemctl, 'readonly', '/dev/null'), ctx.unit, 'MainPID');
    if (!pid || !/^[1-9][0-9]*$/u.test(pid) || pointer(ctx) !== deployed.build) {
      const lost = lostNow(), why = 'No running Host. Check ' + inspectCommand(ctx.unit);
      throw new KitchenError('E_UNIT', lost !== null && ran === true ? lost : withLost(why, lost, ran));
    }
    const runtime = lock['runtimeBun'];
    try { return serviceChat(deployed.decl, app, pid, terminal, term, ctx.uid, isObj(runtime) ? runtime : undefined); }
    catch (error) {
      // The unit tries again every few seconds, so its process can be one that is about to refuse.
      const lost = lostNow();
      throw lost === null || ran !== true ? error : new KitchenError('E_UNIT', lost);
    }
  }
  requireForeground(ctx);
  if (!occupied(ctx.keep)) throw new KitchenError('E_NOT_PREPARED', 'install the agent first');
  const fd = lockKitchen(ctx, true);
  let files: string | undefined;
  try {
    requireForeground(ctx);
    const delivery = activationSecrets(secretsFile(ctx), descriptor, secretNames(decl), ctx.scrubber, fileSecretNames(decl), secretValueRules(decl));
    const v = await verification(ctx, delivery);
    const failed = v.checks.filter(row => !row.ok);
    if (!v.buildDir || !v.requestId || !v.prepared || failed.length)
      throw new KitchenError('E_CHECK', 'chat requires a verified build: ' + failed.map(row => row.name).join(', '), { checks: failed });
    const build = v.buildDir;
    const script = path.join(build, 'run.sh');
    requireAncestors(script, ctx.uid, ctx.host ?? realHost);
    const info = fs.lstatSync(script, { throwIfNoEntry: false });
    if (!info?.isFile() || info.uid !== ctx.uid || info.nlink !== 1 || (info.mode & 0o022))
      throw new KitchenError('E_CHECK', 'the prepared run.sh is absent or not a private regular file');
    const env: Record<string, string> = { HOME: decl.home, USER: decl.user, LOGNAME: decl.user, PATH: UNIT_PATH,
      DATA_DIR: decl.paths.data_dir, TERM: term, LANG: 'C.UTF-8', ...(MAC && { TMPDIR: MAC_TMPDIR }) };
    if (offersCodexLogin(decl)) {
      if (!occupied(path.join(codexHome(decl), 'auth.json')))
        throw new KitchenError('E_SECRETS', 'sign the agent in to ChatGPT with connectome login before chat');
      env.CODEX_HOME = codexHome(decl);
      if (ctx.agentClis?.codex) env.CODEX_BINARY = ctx.agentClis.codex.path;
    }
    for (const name of directSecretNames(decl)) env[name] = delivery.map.get(name)!;
    for (const { env: name, secret } of secretFiles(decl)) {
      files ??= fs.mkdtempSync(path.join(ctx.keep, '.chat-files-'));
      const file = path.join(files, name);
      fs.writeFileSync(file, delivery.map.get(secret)!, { flag: 'wx', mode: 0o600 });
      env[name] = file;
    }
    if (decl.plugin?.capabilities.includes('host_admission')) {
      const preflight = namedPreflight(decl, v.pluginBytes);
      if (!preflight) throw new KitchenError('E_CHECK', 'missing Host preflight');
      const verdict = runHostAdmission({ ...(!decl.pins.cook && { prebuilt: true }), bun: hostBun(decl, build), app: hostAppDir(build, readLock(build, ctx.uid), ctx.uid),
        script: preflight.script, schema: preflight.schema, dataDir: decl.paths.data_dir, recipe: runtimeRecipePath(decl.paths.root, v.requestId), env });
      if (!verdict.ok) throw new KitchenError('E_CHECK', lostConversation(decl, false) ?? 'the Host\'s check before chat ' + admissionWords(verdict), { codes: verdict.codes });
    }
    // Share the lifetime of the lock with the Host if the supervising CLI is interrupted.
    const child = spawnSync('/bin/bash', [script], { cwd: decl.paths.data_dir, env, stdio: [terminal, 1, 2, fd] });
    if (child.status !== 0 && child.signal !== 'SIGINT') throw new KitchenError('E_FAILED', 'Host exited unsuccessfully', { host_status: child.status });
    return { status: 0, core: { changed: false, launch: 'tui', request_id: v.requestId } };
  } finally {
    try { if (files) fs.rmSync(files, { recursive: true, force: true }); }
    finally { fs.closeSync(fd); }
  }
}
