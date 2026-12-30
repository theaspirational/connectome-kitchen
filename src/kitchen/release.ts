/** Release records are beside the builds. The engine's current link selects the only deployed policy. */
import { validCliRecords } from '../agent-cli-record.js';
import { codexHome, type CliFacts } from './agent-cli.js';
import fs from 'node:fs';
import path from 'node:path';
import { deploymentRequestId } from '../deploy.js';
import type { Host } from '../io/host.js';
import { canonical } from '../pylike/pydump.js';
import { loads } from '../pylike/pyjson.js';
import { isDict } from '../pylike/py.js';
import { implicitBinding, isGitHost, isSystemEngine, modelBindings, offersCodexLogin, readStoredDeclaration, readStoredTemplate, selectAgent, unitName, validateTemplateReference } from './decl.js';
import type { BundleHostPin, Declaration } from './decl.js';
import { KitchenError } from './errors.js';
import { canonicalJson, isObj, sha256 } from './recipe.js';
import { occupied, renameNoReplace, requireAncestors, stateTargets } from './state.js';
import { PLUGIN_LIMIT } from './plugin.js';
import { isAccountHome } from './process.js';
import { parseJson } from './yaml.js';
import { TEMPLATE_LIMIT, type VerifiedTemplate } from './inputs.js';

const POLICY = 'connectome.kitchen-release/v1';
const BINDING = 'connectome.kitchen-release-binding/v1';
const LOCATOR = 'connectome.kitchen-unit-locator/v1';
const SHA = /^[0-9a-f]{64}$/u;
export const RELEASE_RECORD_LIMIT = 8 << 20;
const LOCATOR_LIMIT = 16 << 10;
export const RECIPE_LIMIT = 8 << 20;

export function profileOf(decl: Declaration) {
  const stackPin = <T extends { input: string; url?: string }>(pin: T) => {
    const { input: _input, url: _url, ...stack } = pin;
    return stack;
  };
  const { node, bun, host, cook, packages } = decl.pins;
  // How an assembled archive came together is not part of what it is.
  const archive = <T extends BundleHostPin & { assembly?: unknown }>({ assembly: _assembly, ...pin }: T) => pin;
  // A Git-form Host is its commit and tree; the URL, like a bundle's input name and url, is only where it came from.
  const semantic = { pins: { ...(node && { node }), bun: isSystemEngine(bun) ? bun : stackPin(bun), host: isGitHost(host) ? { commit: host.commit, tree: host.tree } : stackPin(archive(host)), ...(cook && { cook: stackPin(cook) }),
    packages: Object.values(packages ?? {}).map(stackPin).sort((a, b) => a.name < b.name ? -1 : a.name === b.name ? 0 : 1) },
    externals: Object.fromEntries(Object.entries(decl.externals ?? {}).map(([name, { data: _data, package: pkg, node: _node, ...pin }]) =>
      [name, { ...pin, ...(pkg && { package: stackPin(pkg) }) }])) };
  return { id: decl.profile?.id ?? null, version: decl.profile?.version ?? null, sha256: sha256(canonicalJson(semantic)) };
}

export function releasePolicy(declaration: Declaration, recipe_sha256: string, options: {
  pluginSha256?: string; template?: VerifiedTemplate; agentClis?: CliFacts;
} = {}) {
  const policy = { schema: POLICY, declaration, template: options.template?.pin ?? null,
    ...(options.agentClis && Object.keys(options.agentClis).length ? { agent_clis: options.agentClis } : {}),
    plugin_sha256: options.pluginSha256 ?? declaration.plugin?.sha256 ?? null, recipe_sha256, profile: profileOf(declaration),
    frozen: Object.fromEntries(stateTargets(declaration).map(t => [t.key, {
      list_sha256: sha256(JSON.stringify(t.frozen)), agreed: declaration.agreed?.[t.key] ?? 'marker',
    }])) };
  const bytes = canonicalJson(policy);
  if (Buffer.byteLength(bytes) > RELEASE_RECORD_LIMIT) throw new KitchenError('E_DECL', 'the release policy exceeds the record size limit');
  return { policy, bytes, sha256: sha256(bytes), templateBytes: options.template?.bytes ?? null };
}
export type ReleasePolicy = ReturnType<typeof releasePolicy>;

/** Read bounded bytes from a single descriptor; don't follow a final link or wait on a special file. */
export function openedBytes(file: string, uid: number, mode: number, limit: number): Buffer {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.uid !== uid || info.nlink !== 1 || (info.mode & 0o7777) !== mode || info.size > limit)
      throw new Error('not a usable release file');
    const bytes = Buffer.alloc(info.size);
    let i = 0;
    while (i < bytes.length) {
      const n = fs.readSync(fd, bytes, i, bytes.length - i, null);
      if (n === 0) throw new Error('release file shrank');
      i += n;
    }
    if (fs.readSync(fd, Buffer.alloc(1), 0, 1, null) !== 0) throw new Error('release file grew');
    return bytes;
  } finally { fs.closeSync(fd); }
}
const decode = (bytes: Buffer) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
const closed = (value: unknown, keys: string[]) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

function privateDir(directory: string, uid: number): void {
  const info = fs.lstatSync(directory);
  if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o7777) !== 0o700) throw new Error('not a private release directory');
}
function createsDir(directory: string, uid: number): void {
  if (!occupied(directory)) fs.mkdirSync(directory, { mode: 0o700 });
  try { privateDir(directory, uid); } catch { throw new KitchenError('E_STATE_EXISTS', 'the release or recipe parent is not a private directory'); }
}

export const recipePath = (keep: string, digest: string) => path.join(keep, 'recipes', digest + '.json');
export const locatorPath = (keep: string) => path.join(keep, 'unit-locator');
const releases = (keep: string) => path.join(keep, 'releases');

const equalFile = (file: string, uid: number, expected: Buffer, limit: number) => openedBytes(file, uid, 0o400, limit).equals(expected);

function existingFile(file: string, bytes: Buffer, uid: number, limit: number, conflict: () => KitchenError): boolean {
  try {
    if (!occupied(file)) return false;
    if (equalFile(file, uid, bytes, limit)) return true;
  } catch { /* foreign */ }
  throw conflict();
}

function publishFile(bun: string, file: string, bytes: Buffer, uid: number, limit: number, conflict: () => KitchenError, note: () => void): void {
  if (existingFile(file, bytes, uid, limit, conflict)) return;
  const scratch = fs.mkdtempSync(path.join(path.dirname(file), '.publish-'));
  const staged = path.join(scratch, 'file');
  try {
    fs.writeFileSync(staged, bytes, { flag: 'wx', mode: 0o400 });
    if (renameNoReplace(bun, staged, file) === 'exists') {
      if (!existingFile(file, bytes, uid, limit, conflict)) throw conflict();
    } else note();
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
}

const recipeConflict = () => new KitchenError('E_STATE_EXISTS', 'the effective recipe path holds other bytes or is not a private file');
export function existingRecipe(keep: string, recipe: Buffer, digest: string, uid: number): boolean {
  const file = recipePath(keep, digest), parent = path.dirname(file);
  if (!occupied(parent)) return false;
  try { privateDir(parent, uid); } catch { throw recipeConflict(); }
  return existingFile(file, recipe, uid, RECIPE_LIMIT, recipeConflict);
}

export function publishRecipe(bun: string, keep: string, recipe: Buffer, digest: string, uid: number, note: (change: string) => void): void {
  const file = recipePath(keep, digest);
  createsDir(path.dirname(file), uid);
  publishFile(bun, file, recipe, uid, RECIPE_LIMIT, recipeConflict, () => note('effective recipe ' + file));
}

const bindingOf = (id: string, policy: ReleasePolicy, cook: readonly string[]) =>
  ({ schema: BINDING, request_id: id, policy_sha256: policy.sha256, cook_identity: cook });

function releaseFiles(id: string, policy: ReleasePolicy, cook: readonly string[], plugin: Buffer | null) {
  if ((plugin === null ? null : sha256(plugin)) !== policy.policy.plugin_sha256) throw new Error('unverified release plugin');
  return { 'policy.json': Buffer.from(policy.bytes), 'binding.json': Buffer.from(canonicalJson(bindingOf(id, policy, cook))),
    ...(plugin === null ? {} : { 'plugin.mjs': plugin }),
    ...(policy.templateBytes === null ? {} : { 'template.yaml': policy.templateBytes }) };
}

export function existingRelease(keep: string, id: string, policy: ReleasePolicy, cook: readonly string[], plugin: Buffer | null, uid: number): boolean {
  const parent = releases(keep), target = path.join(parent, id);
  if (!occupied(parent)) return false;
  try {
    privateDir(parent, uid);
    if (!occupied(target)) return false;
    privateDir(target, uid);
    const files = releaseFiles(id, policy, cook, plugin);
    if (fs.readdirSync(target).length === Object.keys(files).length
        && Object.entries(files).every(([leaf, bytes]) => equalFile(path.join(target, leaf), uid, bytes, RELEASE_RECORD_LIMIT))) return true;
  } catch { /* foreign */ }
  throw new KitchenError('E_STATE_EXISTS', 'the release record exists with different bytes or is not private; it is not replaced');
}

export function publishRelease(keep: string, id: string, policy: ReleasePolicy, cook: readonly string[], plugin: Buffer | null, uid: number, note: (change: string) => void): void {
  if (existingRelease(keep, id, policy, cook, plugin, uid)) return;
  const parent = releases(keep), target = path.join(parent, id);
  createsDir(parent, uid);
  const files = releaseFiles(id, policy, cook, plugin);
  const scratch = fs.mkdtempSync(path.join(parent, '.release-'));
  try {
    for (const [leaf, bytes] of Object.entries(files)) fs.writeFileSync(path.join(scratch, leaf), bytes, { flag: 'wx', mode: 0o400 });
    if (renameNoReplace(policy.policy.declaration.tools.bun, scratch, target) === 'exists') {
      if (!existingRelease(keep, id, policy, cook, plugin, uid)) throw new KitchenError('E_STATE_EXISTS', 'a release record appeared during prepare; retry');
    } else note('release record ' + target);
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
}

function locatorOf(decl: Pick<Declaration, 'name' | 'paths'>, uid: number) {
  return { schema: LOCATOR, name: decl.name, root: decl.paths.root, unit: unitName(decl), uid };
}
const locatorBytes = (decl: Pick<Declaration, 'name' | 'paths'>, uid: number) => Buffer.from(canonicalJson(locatorOf(decl, uid)));
export function locatorMatches(keep: string, decl: Pick<Declaration, 'name' | 'paths'>, uid: number): boolean {
  try { return equalFile(locatorPath(keep), uid, locatorBytes(decl, uid), LOCATOR_LIMIT); } catch { return false; }
}
export function publishLocator(keep: string, decl: Declaration, uid: number, note: (change: string) => void): void {
  const file = locatorPath(keep);
  publishFile(decl.tools.bun, file, locatorBytes(decl, uid), uid, LOCATOR_LIMIT,
    () => new KitchenError('E_UNIT_CONFLICT', 'the unit locator holds other bytes or is not private; it is not replaced'),
    () => note('unit locator ' + file));
}

export class DeployedHomeMismatch extends Error {
  constructor() {
    super('the deployed declaration home is not the effective account home or a directory below it; inherited HOME cannot select the account home');
  }
}

export class BindingRecordMismatch extends Error {
  constructor() { super('agent binding id is stale or unknown in the lock or retained release'); }
}

/** Resolve current and prove its release binding before a caller inspects any deployed state. */
export function readCurrentRelease(file: string, uid: number, host: Host) { return readLocatedRelease(file, uid, host, null); }

/** As readCurrentRelease, for the build `given` names (a build of the locator's root), or else the one current names. */
export function readLocatedRelease(file: string, uid: number, host: Host, given: string | null) {
  requireAncestors(file, uid, host);
  const locator = parseJson(decode(openedBytes(file, uid, 0o400, LOCATOR_LIMIT)));
  if (!isObj(locator) || !closed(locator, ['schema', 'name', 'root', 'unit', 'uid']) || locator.schema !== LOCATOR
    || locator.uid !== uid || typeof locator.root !== 'string' || !path.isAbsolute(locator.root)
    || file !== locatorPath(path.join(locator.root, 'kitchen'))) throw new Error('invalid locator');
  const root = locator.root, keep = path.join(root, 'kitchen');
  const build = given ?? fs.readlinkSync(path.join(root, 'current')), id = path.basename(build);
  if (build !== path.join(root, 'builds', id)) throw new Error(given === null ? 'current does not name a build' : 'not a build of this root');
  const release = readPreparedRelease(root, id, uid, host);
  if (!locatorMatches(keep, release.decl, uid)) throw new Error('policy does not match locator');
  return release;
}

/** Read a retained prepared release by build ID, without consulting today's template/registry. */
export function readPreparedRelease(root: string, id: string, uid: number, host: Host) {
  if (!SHA.test(id)) throw new Error('invalid build id');
  const keep = path.join(root, 'kitchen'), build = path.join(root, 'builds', id);
  const specFile = path.join(build, 'deployment.json');
  requireAncestors(specFile, uid, host);
  if (decode(openedBytes(path.join(build, '.prepared'), uid, 0o600, 64)) !== id) throw new Error('not prepared');
  const release = path.join(releases(keep), id);
  requireAncestors(path.join(release, 'policy.json'), uid, host);
  privateDir(releases(keep), uid);
  privateDir(release, uid);
  const policyBytes = openedBytes(path.join(release, 'policy.json'), uid, 0o400, RELEASE_RECORD_LIMIT);
  const binding = parseJson(decode(openedBytes(path.join(release, 'binding.json'), uid, 0o400, RELEASE_RECORD_LIMIT)));
  const policyDigest = sha256(policyBytes);
  if (!isObj(binding) || !closed(binding, ['schema', 'request_id', 'policy_sha256', 'cook_identity'])
    || binding.schema !== BINDING || binding.request_id !== id || binding.policy_sha256 !== policyDigest
    || !Array.isArray(binding.cook_identity) || !binding.cook_identity.every(word => typeof word === 'string'))
    throw new Error('invalid release binding');
  const specText = decode(openedBytes(specFile, uid, 0o600, RELEASE_RECORD_LIMIT));
  const parsed = parseJson(specText);
  const spec = loads(specText);
  if (!isObj(parsed) || !closed(parsed, ['config', 'pins']) || !isObj(parsed.config) || !isObj(parsed.pins)
    || !isDict(spec) || canonical(spec) !== specText || deploymentRequestId(spec, binding.cook_identity, policyDigest) !== id)
    throw new Error('build spec does not match binding');
  const data = parseJson(decode(policyBytes));
  if (!isObj(data) || !isObj(data.declaration) || typeof data.recipe_sha256 !== 'string' || !SHA.test(data.recipe_sha256))
    throw new Error('invalid policy');
  const decl = readStoredDeclaration(canonicalJson(data.declaration));
  let template: VerifiedTemplate | undefined;
  if (data.template !== null) {
    const pin = validateTemplateReference(data.template);
    const bytes = openedBytes(path.join(release, 'template.yaml'), uid, 0o400, TEMPLATE_LIMIT);
    if (sha256(bytes) !== pin.sha256) throw new Error('the release template does not match its digest');
    template = { pin, bytes };
  }
  if (decl.agent.binding !== parsed.config.agent_binding) throw new BindingRecordMismatch();
  if (decl.agent.binding) {
    let selectedLock;
    try { selectedLock = parseJson(decode(openedBytes(path.join(build, 'connectome.lock'), uid, 0o600, RELEASE_RECORD_LIMIT))); }
    catch { throw new BindingRecordMismatch(); }
    if (!isObj(selectedLock) || selectedLock.agent_binding !== decl.agent.binding) throw new BindingRecordMismatch();
    if (template) {
      const authored = readStoredTemplate(decode(template.bytes));
      if (modelBindings(authored) || !implicitBinding(decl.agent.binding)) {
        try {
          const route = selectAgent({ model: decl.agent.model, binding: decl.agent.binding }, authored);
          if (route.agent.provider !== decl.agent.provider) throw new BindingRecordMismatch();
        } catch { throw new BindingRecordMismatch(); }
      }
    }
  }
  let agentClis: CliFacts | undefined;
  if (data.agent_clis !== undefined) {
    if (!validCliRecords(loads(canonicalJson(data.agent_clis))) ||
        canonicalJson(data.agent_clis) !== canonicalJson(parsed.config.agent_clis ?? null))
      throw new Error('invalid CLI records');
    agentClis = data.agent_clis as CliFacts;
  } else if (parsed.config.agent_clis !== undefined) throw new Error('invalid CLI records');
  if ((offersCodexLogin(decl) && decl.agent_clis?.codex !== undefined) !== (agentClis?.codex !== undefined)) throw new Error('invalid CLI records for the provider');
  if ((parsed.config.codex_home ?? null) !== (offersCodexLogin(decl) ? codexHome(decl) : null)) throw new Error('invalid Codex home');
  const expected = releasePolicy(decl, data.recipe_sha256, { ...(template && { template }), ...(agentClis && { agentClis }) });
  if (!policyBytes.equals(Buffer.from(expected.bytes)) || decl.paths.root !== root)
    throw new Error('policy does not match build root');
  if (!isAccountHome(decl.home)) throw new DeployedHomeMismatch();
  return { decl, keep, build, id, directory: release, pins: parsed.pins, ...expected };
}

/** A bad plugin leaf is a protocol digest failure, not a failure to bind the deployed policy. */
export function readReleasePlugin(release: ReturnType<typeof readCurrentRelease>, uid: number): Buffer | null {
  try {
    const bytes = openedBytes(path.join(release.directory, 'plugin.mjs'), uid, 0o400, PLUGIN_LIMIT);
    return sha256(bytes) === release.policy.plugin_sha256 ? bytes : null;
  } catch { return null; }
}

export function* retainedReleases(root: string, uid: number, host: Host) {
  let leaves: string[];
  try { leaves = fs.readdirSync(releases(path.join(root, 'kitchen'))); } catch { return; }
  for (const id of leaves) {
    try { yield readPreparedRelease(root, id, uid, host); } catch { /* incomplete or invalid; not a rollback target */ }
  }
}
