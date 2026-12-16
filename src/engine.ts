/**
 * Contract v1 `plan`, `apply` and TS-only `retire` (CONTRACT.md 2.3, 2.4) on the TS engine.
 * The counterpart of `dispatch` in `oracle/shim/kitchen_v1.py`, which wraps the Python engine the same way.
 *
 * STATUS: library entry for the deploy corpus and for a rehearsal. It is not the operational CLI (`src/cli.ts` still
 * refuses; phase 7), and `spawn` is not ported.
 */
import fs from 'node:fs';
import type { KitchenSecretsPolicy } from './io/secret-environment.js';
import { fileURLToPath } from 'node:url';
import { CONTRACT, VERSION } from './contract.js';
import { merge_layers } from './config.js';
import { adapterContract } from './cook.js';
import { Deployment, DeployError, make_directory } from './deploy.js';
import type { ActivationCheck, Run } from './deploy.js';
import type { StableLaunch } from './stable-launch.js';
import { SafeError, diagnostic } from './errors.js';
import { onDisk, retire, retireFacts, type RetireOptions } from './retire.js';
import type { Host } from './io/host.js';
import { realHost } from './io/host.js';
import { isDict, isStr, item, keysEqual, keysWithin } from './pylike/py.js';
import type { PyDict, PyValue } from './pylike/py.js';
import { dict } from './pylike/pydump.js';

const KEYS: Readonly<Record<string, ReadonlySet<string>>> = {
  plan: new Set(['base', 'root', 'unit_dir', 'layers', 'config', 'versions', 'engines', 'systemctl', 'operator_files']),
  retire: new Set(['base', 'root', 'unit_dir', 'layers', 'config', 'versions', 'engines', 'systemctl', 'operator_files']),
  apply: new Set(['base', 'root', 'unit_dir', 'layers', 'config', 'versions', 'engines', 'systemctl', 'operator_files', 'phase']),
};
const ENVELOPE = new Set(['contract', 'command', 'request']);
const COOK = new Set(['cook']);
const TOOLS = new Set(['entrypoint', 'runtime', 'bun', 'node']);

/** An unusable invocation or envelope: exit status 2, `E_CONTRACT`. */
export class ContractError extends Error {}

export interface EngineOptions {
  /** Internal, not a wire command. No adapter argv or Cook identity for these requests. */
  prebuilt?: { identity: string; materialize?: (build: string) => void };
  host?: Host;
  /**
   * The first words of the cook command, `[interpreter, ...its options, adapter script]`: what is started. Default: this
   * Node and `cook-adapter.js` beside this file. They are no part of the request identity (ruling D5).
   */
  adapter?: readonly string[];
  /**
   * The words that stand for the adapter in the request identity. Kitchen selects its adapter contract from the config.
   * The deploy corpus hands in the two words of the oracle's shim for one of its runs, so that the
   * build has the oracle's name and the two trees can be held byte for byte.
   */
  identity?: readonly string[];
  /** Optional kitchen policy digest, not a request field. */
  release_policy?: string;
  /** Opt-in for kitchen's opened secret environment policy. Not part of the wire request or identity. */
  kitchen_secrets?: KitchenSecretsPolicy & {
    /** The next locked apply, not its preparation check, reads the old environment. */
    plan_preparation_only?: boolean;
  };
  /** `connectome_deploy.run`, replaceable as the oracle's tests replace it. */
  run?: Run;
  /** Optional in-process policy, applied to the effective activation in both plan and apply. Not a request field. */
  check_activation?: ActivationCheck;
  /** Start a positively stopped unit, including on an unchanged apply. TS only. */
  start_inactive?: boolean;
  /** Restore positive inactivity on rollback instead of restarting the previous release. TS only. */
  restore_inactive?: boolean;
  /**
   * The operator's agreed drift of the build that runs (src/drift.ts), handed in by the takeover runner. Not a request
   * field and not in the oracle: absent, nothing changes. Given, `plan` and `apply` hold that build to it before they
   * prepare or activate anything, and `prepare` in the receipt says what was agreed (`agreed_drift`).
   */
  agreed_drift?: PyValue;
  /**
   * Not a request field and not in the oracle (src/stable-launch.ts): a unit written once that starts the fixed launcher
   * `<root>/launch`, and a launch check per build running this argv and the build directory. Absent: nothing changes.
   */
  stable_launch?: StableLaunch | null;
  /** In-process retirement policy and test checkpoints, never fields of the wire request. */
  retire?: RetireOptions;
  /** Told of a failure that is not a `SafeError`, before it becomes the generic refusal. For tests; nothing is returned. */
  unexpected?: (error: unknown) => void;
  /**
   * Told of a refusal before it is reduced to its closed diagnostic: the engine's own fixed message is no part of a
   * receipt, and a caller on the host may keep it in a private log. Nothing is returned and the receipt is the same.
   */
  refused?: (error: SafeError) => void;
}

/** The first two words of the cook command a kitchen starts: the Node it runs on and the adapter of its own install. */
export const adapter_command = (): [string, string] => [process.execPath, fileURLToPath(new URL('./cook-adapter.js', import.meta.url))];

/** Adapter CLI words common to dispatch and kitchen's mutation-free naming route. */
export function cook_words(cook: PyDict): PyValue[] {
  return ['--spec', '{recipe}', '--out', '{build_dir}', '--state', '{state_dir}', '--runtime', item(cook, 'runtime'),
    '--entrypoint', item(cook, 'entrypoint'), '--bun-path', item(cook, 'bun'), '--node-path', item(cook, 'node')];
}

export const envelope = (command: PyValue, core: PyDict): PyDict =>
  dict({ contract: CONTRACT, command, core, meta: dict({ kitchen: VERSION, artifact_sha256: null }) });

const get = (request: PyDict, key: string): PyValue => { const value = request.get(key); return value === undefined ? null : value; };

/** kitchen_v1.py:39-91, the `plan` and `apply` commands. Returns the receipt and the exit status. */
export function dispatch(data: PyValue, secrets: PyValue = null, options: EngineOptions = {}): [receipt: PyDict, status: number] {
  if (!isDict(data) || !keysEqual(data, ENVELOPE) || item(data, 'contract') !== CONTRACT) throw new ContractError();
  const command = item(data, 'command'), request = item(data, 'request');
  if (!isStr(command) || !Object.hasOwn(KEYS, command) || !isDict(request) || !keysWithin(request, KEYS[command]!)) throw new ContractError();
  const phase = command === 'retire' ? 'retire' : request.has('phase') ? item(request, 'phase')
    : command === 'plan' && options.kitchen_secrets?.plan_preparation_only ? 'prepare' : 'both';
  let prepared: PyDict | null = null;
  let stage = phase === 'retire' || phase === 'activate' ? phase : 'prepare';
  if (!(phase === 'prepare' || phase === 'activate' || phase === 'both' || phase === 'retire' && command === 'retire')) throw new ContractError();
  if (request.has('layers') === request.has('config')) throw new ContractError();
  const engines = get(request, 'engines');
  const prebuilt = options.prebuilt;
  if (!isDict(engines) || (prebuilt ? engines.size !== 0 : !keysEqual(engines, COOK))) throw new ContractError();
  let words: PyValue[] = [];
  if (!prebuilt) {
    const cook = item(engines, 'cook');
    if (!isDict(cook) || !keysEqual(cook, TOOLS)) throw new ContractError();
    if ([...cook.values()].some(value => !isStr(value) || !value.startsWith('/'))) throw new ContractError();
    words = cook_words(cook);
  }
  // What is started names this Node and this install. What the build is named by does not (ruling D5): the oracle's shim
  // hashes its interpreter and script path there (deploy.py:482), and every other word is the same in both.
  const argv: PyValue[] = prebuilt ? [] : [...(options.adapter ?? adapter_command()), ...words];
  const host = options.host ?? realHost;
  let core: PyDict;
  try {
    const config = request.has('config') ? item(request, 'config') : merge_layers(item(request, 'layers'));
    if (isDict(config) && config.has('prebuilt_host') !== !!prebuilt) throw new ContractError();
    const identity: PyValue[] = prebuilt ? [prebuilt.identity] : [...(options.identity ?? [adapterContract(config)]), ...words];
    const dep = new Deployment({
      root: item(request, 'root') as string, unit_dir: item(request, 'unit_dir') as string, config, versions: item(request, 'versions'),
      cook_command: argv, cook_identity: identity, ...(prebuilt?.materialize && { materialize: prebuilt.materialize }), systemctl: get(request, 'systemctl'), check: command === 'plan', base: get(request, 'base') as string | null,
      operator_files: get(request, 'operator_files'), retire_only: command === 'retire', host, ...(options.run ? { run: options.run } : {}),
      ...(options.kitchen_secrets === undefined ? {} : { kitchen_secrets: options.kitchen_secrets }),
      ...(options.release_policy === undefined ? {} : { release_policy: options.release_policy }),
      ...(options.agreed_drift !== undefined && options.agreed_drift !== null ? { agreed_drift: options.agreed_drift } : {}),
      ...(options.stable_launch ? { stable_launch: options.stable_launch } : {}),
    });
    if (command === 'retire') return dispatchRetire(dep, options);
    let fd: number | null = null;
    try {
      if (command !== 'plan') {
        dep.validate_paths(); dep.preflight_activation(); make_directory(dep.root);
        // Serialize mutations of this agent's user units and current pointer.
        fd = fs.openSync(dep.lock_path(), 'a', 0o666);
        host.lock(fd);
      }
      const done: PyDict = new Map();
      if (phase === 'prepare' || phase === 'both') { prepared = dep.prepare(); done.set('prepare', prepared); }
      if (phase === 'activate' || phase === 'both') { stage = 'activate'; done.set('activate', dep.activate(secrets, options.check_activation, options)); }
      done.set('changed', [...done.values()].some(part => item(part as PyDict, 'changed') === true));
      return [envelope(command, done), 0];
    } finally {
      if (fd !== null) fs.closeSync(fd);
    }
  } catch (error) {
    if (error instanceof SafeError) { options.refused?.(error); core = new Map(Object.entries(error.public())); }
    else { options.unexpected?.(error); core = new Map(Object.entries(diagnostic('E_DEPLOY_FAILED'))); }
  }
  core.set('phase', stage);
  if (prepared !== null) core.set('prepare', prepared);
  return [envelope(command, core), 1];
}

function dispatchRetire(dep: Deployment, options: EngineOptions): [PyDict, number] {
  const unit = 'connectome-' + (dep.config.get('name') ?? 'example') + '.service';
  const facts = retireFacts(unit);
  let fd: number | null = null;
  let error: Record<string, PyValue> | undefined;
  try {
    const lock = dep.lock_path();
    dep._safe_parent(lock);
    if (onDisk(dep.root)) {
      fd = fs.openSync(lock, fs.constants.O_RDONLY | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK, 0o666);
      const info = fs.fstatSync(fd);
      if (!info.isFile() || info.uid !== process.geteuid!() || info.nlink !== 1)
        throw new DeployError('invalid deployment lock', 'E_UNIT_CONFLICT');
      dep.host.lock(fd);
    }
    retire(dep, facts, options.retire);
  } catch (cause) {
    if (cause instanceof SafeError) { options.refused?.(cause); error = { ...cause.public() }; }
    else { options.unexpected?.(cause); error = { ...diagnostic('E_DEPLOY_FAILED') }; }
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
  return [envelope('retire', dict({ ...facts, changed: facts.changes.length !== 0, ...error })), error ? 1 : 0];
}
