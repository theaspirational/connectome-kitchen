/**
 * Transactional, unprivileged deployment engine.
 * Port of `oracle/module_utils/connectome_deploy.py` (a49b5dc), the branches a deployment without a catalog takes.
 *
 * The deployment corpus checks adapter output, takeover, build reuse and updates.
 * Known limits:
 *   - catalog mode. A configuration with an active catalog is refused in `validate_config` (the oracle goes on);
 *   - `~user` expansion of `root`, `base` and `unit_dir`;
 *   - the exact exception class of a wrongly typed value where the oracle answers with its generic failure anyway.
 * `docs/port-notes.md` has the list.
 *
 * The oracle reads owners and the account's home through `Path.lstat` and `pwd.getpwuid`; here every such read goes
 * through a `Host` (`src/io/host.ts`). Line references are to `connectome_deploy.py`.
 */
import { validCliRecords } from './agent-cli-record.js';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { isDirectory, isLink, isRegular, permissions, realHost } from './io/host.js';
import type { Account, Host, PathInfo } from './io/host.js';
import { openSecretFile, SecretReadError } from './io/secret-files.js';
import { readSecretEnvironment, SECRET_LIMIT, usableValues } from './io/secret-environment.js';
import type { KitchenSecretsPolicy } from './io/secret-environment.js';
import { isComing, isStopped, pidGone, RELEASE_PROPERTIES, releaseLinkMatches, showsRelease, showUnit, showUnitProperties } from './io/unit-state.js';
import * as inputs from './inputs.js';
import { standaloneNames, verifyStandaloneRuntime } from './standalone-stdio.js';
import { digest, LockError, read_lock } from './lock.js';
import { agreed_drift } from './drift.js';
import type { AgreedDrift } from './drift.js';
import { SafeError, adapter_envelope, cook_exit, diagnostic } from './errors.js';
import * as failure from './cook-failure.js';
import type { Diagnostic } from './errors.js';
import {
  dependency_inputs, dependency_provenance, FRAMEWORK, framework_provenance, provenance_record, records_metadata, validate_provenance,
} from './archive.js';
import { compare } from './pylike/json.js';
import { comparePaths } from './pylike/path.js';
import * as pathio from './pylike/pathio.js';
import * as pathlib from './pylike/pathlib.js';
import {
  PyAttributeError, PyKeyError, PyOSError, PyTypeError, PyValueError,
  dictGet, eq, keysEqual, isDict, isList, isStr, item, iterate, strIn, subscript, truthy, typeName,
} from './pylike/py.js';
import type { PyDict, PyValue } from './pylike/py.js';
import { canonical, dict } from './pylike/pydump.js';
import { loads } from './pylike/pyjson.js';
import * as subprocess from './pylike/subprocess.js';
import { splitlines, strip } from './pylike/text.js';
import { contains, space } from './pylike/unicode.js';
import { ADMITTED, CHECK_MODE, CHECKING, COOK_RUN_ARGS, cookRunArgs, formerLauncherText, formerUnitText, NONCE, checkText, HELD_CHECK, HOLD, LAUNCH_CHECK, LAUNCH_CHECKS, LAUNCH_ENV, LAUNCH_NAMES, LAUNCHED, launchEnvText, launcherText, REFUSED, RUN_SCRIPT, shellDiffers, stableLaunch, StableLaunchError, unitText, UNSET_NAMES } from './stable-launch.js';
import type { StableLaunch } from './stable-launch.js';

/** Kitchen's record of the secret files the engine wrote (`_secret_identities`): its schema, and a bound on its size. */
const SECRET_IDENTITY_SCHEMA = 'connectome.secret-file-identities/v1';
const SECRET_IDENTITY_LIMIT = 64 << 10;

export { canonical };

/**
 * A secret file's identity as the engine records it right after it wrote the file (`<dev>:<ino>:<ctime ns>:<size>`,
 * lstat: a link is its own identity). Kitchen's sweep (src/kitchen/owned-build.ts) compares against the same value.
 */
export function secretFileIdentity(file: string): string {
  const info = fs.lstatSync(file, { bigint: true });
  return [info.dev, info.ino, info.ctimeNs, info.size].map(String).join(':');
}

/**
 * The engine's record of the secret files it wrote (`secret-files.identity.json`): each name and the identity its file had
 * right after the write. Empty when there is no record; throws when the record is unusable (not agent-owned 0600, not
 * the closed schema). Names and identities only, never a value.
 */
export function readSecretIdentities(file: string, uid: number): Map<string, string> {
  const opened = openSecretFile(file, uid, 0o600, SECRET_IDENTITY_LIMIT);
  if (opened === null) return new Map();
  const data: unknown = JSON.parse(opened.bytes.toString('utf8'));
  if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new Error('unusable');
  const { schema, files, ...rest } = data as Record<string, unknown>;
  if (schema !== SECRET_IDENTITY_SCHEMA || Object.keys(rest).length || files === null || typeof files !== 'object' || Array.isArray(files)) throw new Error('unusable');
  const result = new Map<string, string>();
  for (const [name, identity] of Object.entries(files as Record<string, unknown>)) {
    if (!/^[A-Z_][A-Z0-9_]*$/u.test(name) || typeof identity !== 'string' || !/^\d+:\d+:\d+:\d+$/u.test(identity)) throw new Error('unusable');
    result.set(name, identity);
  }
  return result;
}

/**
 * The secrets model, for stable_launch and for every activation in a root that has held
 * a stable release (stableRoot, so it holds after a stable → opt-off switch too). The secret files of an activation
 * (the release's `secrets.env`, and the connector files `secret-files/<ENV>`: the release's own under stable_launch, the
 * oracle's `<state>/secret-files` otherwise) are written only by creating a new file of the engine's own: a private
 * temporary, linked to the name (link(2) never replaces: EEXIST is a refusal). The engine never overwrites, and never
 * deletes, a file it did not create in the same activation; a file it created is removed (a failed activation's undo)
 * only while it is still that inode, which the engine holds open until the activation ends, so the inode cannot be
 * reused. An existing file of unknown origin is a refusal decided before any change (SecretFileRefused 'exists'); files
 * that already hold exactly what the activation needs are left as they are, and nothing is written.
 *
 * The model's record: one record, `<root>/state/secrets-model.json` (SECRETS_MODEL_RECORD), written
 * before the first secret file of the model and never removed by the engine or Kitchen. (b) Its presence keeps the root
 * under the model for good: pruning launch metadata or clearing the shared secret files does not bring the oracle's
 * sweep back. (c) Its entries are the origin of each file the engine created (the inode as it was right after the
 * create: dev, ino, ctime, size): an existing file is used as it is only if it is that inode and holds exactly what is
 * needed; a byte-identical file of unknown origin is refused. The record only ever allows leaving a file as it is: no
 * write, replace or delete is decided from it.
 */
export interface SecretPlan {
  /** Create the release's secrets.env (it is absent); false: it already holds exactly what is needed. */
  readonly env: boolean;
  /** The connector files (stable_launch, names under `<build>/secret-files`) to create; the others hold what is needed. */
  readonly files: readonly string[];
}
/** Nothing to write: every file is already there with exactly what the activation needs. */
const inPlace = (plan: SecretPlan): boolean => !plan.env && !plan.files.length;

/** The secrets model's record, under `<root>/state`: its presence marks a root that has held a stable release. */
export const SECRETS_MODEL_RECORD = 'secrets-model.json';
const SECRETS_MODEL_SCHEMA = 'connectome.secrets-model/v1';
const SECRETS_MODEL_LIMIT = 1 << 20;
/** The origin of a file the engine created: its inode right after the create (`<dev>:<ino>:<ctime ns>:<size>`). */
export const createdIdentity = (info: fs.BigIntStats): string => [info.dev, info.ino, info.ctimeNs, info.size].map(String).join(':');

/**
 * The secrets model's record: each secret file the engine created (absolute path) with its origin identity. Null when
 * there is no record; throws when it is unusable (not agent-owned 0600, not the closed schema). Paths only, no value.
 */
export function readSecretsModel(file: string, uid: number): Map<string, string> | null {
  const opened = openSecretFile(file, uid, 0o600, SECRETS_MODEL_LIMIT);
  if (opened === null) return null;
  const data: unknown = JSON.parse(opened.bytes.toString('utf8'));
  if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new Error('unusable');
  const { schema, files, ...rest } = data as Record<string, unknown>;
  if (schema !== SECRETS_MODEL_SCHEMA || Object.keys(rest).length || files === null || typeof files !== 'object' || Array.isArray(files)) throw new Error('unusable');
  const result = new Map<string, string>();
  for (const [file, identity] of Object.entries(files as Record<string, unknown>)) {
    if (!file.startsWith('/') || typeof identity !== 'string' || !/^\d+:\d+:\d+:\d+$/u.test(identity)) throw new Error('unusable');
    result.set(file, identity);
  }
  return result;
}

/** A build that was ever a stable_launch release: prepare wrote its launch files there (or the hold set its pointer aside). */
export function stableRelease(build: string): boolean {
  for (const leaf of [LAUNCH_CHECK, LAUNCH_CHECKS, LAUNCH_ENV, HELD_CHECK]) {
    try { fs.lstatSync(pathlib.joinPath(build, leaf)); return true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return true; }
  }
  return false;
}

/**
 * A root that has held a stable release: the secrets model applies to every activation in it, the oracle's unit included
 * (after a stable → opt-off switch). The model's record (`state/secrets-model.json`, never removed) says so for
 * good; without it, a build with launch files does. Anything unreadable counts as one (fail closed).
 */
export function stableRoot(root: string): boolean {
  try { fs.lstatSync(pathlib.joinPath(pathlib.joinPath(root, 'state'), SECRETS_MODEL_RECORD)); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return true; }
  const builds = pathlib.joinPath(root, 'builds');
  let ids: string[];
  try { ids = fs.readdirSync(builds); } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ENOENT'; }
  return ids.some(id => stableRelease(pathlib.joinPath(builds, id)));
}

/** The release secret files present in a build (secrets.env, secret-files and each entry of it): paths only, never read. */
export function releaseSecretFiles(build: string): string[] {
  const out: string[] = [];
  const there = (file: string): boolean => {
    try { fs.lstatSync(file); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ENOENT'; }
  };
  const env = pathlib.joinPath(build, 'secrets.env'), directory = pathlib.joinPath(build, 'secret-files');
  if (there(env)) out.push(env);
  if (!there(directory)) return out;
  try {
    if (!fs.lstatSync(directory).isDirectory()) return [...out, directory];
    const leaves = fs.readdirSync(directory).sort();
    return leaves.length ? [...out, ...leaves.map(leaf => pathlib.joinPath(directory, leaf))] : [...out, directory];
  } catch { return [...out, directory]; }
}

/** A file the engine created in this activation: its path and an open descriptor of its inode (the identity it holds). */
interface CreatedFile { readonly path: string; readonly fd: number; }
/** A directory the engine created in this activation (removed by the undo only while empty). */
interface CreatedDirectory { readonly path: string; readonly ino: bigint; readonly dev: bigint; }

/**
 * Create `file` with `content` (0600) as a new file of the engine's own: a private temporary in the same directory,
 * linked to the name. An existing name (any kind, a dangling link included) is SecretFileRefused('exists'): nothing is
 * replaced. Returns a read-only descriptor of the new inode, which the caller keeps open as its identity.
 */
export function createSecretFile(file: string, content: Uint8Array | string): number {
  const directory = pathlib.parent(file);
  const temporary = pathio.mkstemp(directory, '.create-');
  let fd: number | null = temporary.fd;
  try {
    fs.fchmodSync(fd, 0o600);
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
    try { fs.linkSync(temporary.path, file); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new SecretFileRefused('exists');
      throw error;
    }
    const held = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const mine = fs.fstatSync(fd, { bigint: true }), named = fs.fstatSync(held, { bigint: true });
    if (mine.dev !== named.dev || mine.ino !== named.ino) { fs.closeSync(held); throw new SecretFileRefused('exists'); }
    return held;
  } finally {
    if (fd !== null) { fs.closeSync(fd); fd = null; }
    pathio.unlinkMissingOk(temporary.path);
    syncDirectory(directory);
  }
}

/**
 * Undo one file this activation created: move whatever is at the name aside (rename is atomic), then delete it only if
 * it is the inode the engine holds open. Anything else (an operator's file that replaced it) is linked back to the name,
 * never deleted: link(2) replaces nothing, so if the name was taken again meanwhile, it stays at the aside path, which is
 * reported. Never reads a value.
 */
export function removeCreatedFile(created: CreatedFile): { status: 'removed' | 'absent' | 'kept'; path: string } {
  const directory = pathlib.parent(created.path), leaf = pathlib.name(created.path);
  const aside = pathlib.joinPath(directory, '.' + leaf + '.undo-' + randomBytes(8).toString('hex'));
  try { fs.renameSync(created.path, aside); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { status: 'absent', path: created.path };
    throw error;
  }
  const mine = fs.fstatSync(created.fd, { bigint: true }), there = fs.lstatSync(aside, { bigint: true });
  if (mine.dev === there.dev && mine.ino === there.ino) {
    fs.unlinkSync(aside);
    syncDirectory(directory);
    return { status: 'removed', path: created.path };
  }
  try {
    if (there.isDirectory()) {
      // link(2) takes no directory: move it back only while the name is still free (a directory is never deleted).
      try { fs.lstatSync(created.path); return { status: 'kept', path: aside }; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return { status: 'kept', path: aside }; }
      fs.renameSync(aside, created.path);
    } else {
      fs.linkSync(aside, created.path);
      fs.unlinkSync(aside);
    }
  } catch { return { status: 'kept', path: aside }; }
  syncDirectory(directory);
  return { status: 'kept', path: created.path };
}

const sha256 = (content: Uint8Array | string): string => createHash('sha256').update(content).digest('hex');
const EMPTY: PyDict = new Map();
/** `value.items()` / `value.values()` / `value.keys()`: `AttributeError` on anything that is not a dict. */
function mapping(value: PyValue): PyDict {
  if (!isDict(value)) throw new PyAttributeError("'" + typeName(value) + "' object has no attribute 'items'");
  return value;
}
/** `list == list` / `x in list` on values the model compares structurally. */
const within = (needle: PyValue, list: PyValue): boolean => iterate(list).some(entry => eq(entry, needle));
/** `[dict(entry) for entry in records]`. */
const copies = (records: PyValue): PyValue[] => iterate(records).map(entry => new Map(mapping(entry)));

/** The error `core` a refusal makes public (contract 2.4): the closed diagnostic and the optional closed keys. */
export interface PublicError extends Diagnostic { unit?: string; scope?: string; ancestor_path?: string; external_server?: string; }

/** deploy.py:31-32 */
export class DeployError extends SafeError {
  override get pyName(): string { return 'DeployError'; }
  override public(): PublicError { return super.public(); }
}

/**
 * A runner's refusal of a command it did not send (Kitchen's gate before a start): the manager was never asked. Every
 * other failure of a start leaves its outcome unknown; stable_launch counts only this one as no start issued.
 */
export class NotDispatched extends DeployError {}

/**
 * A secret file refused and left as it is; the message is fixed and value-free (Kitchen shows it). Kitchen, opt-off:
 * `kept`, a file under `secret-files/` no deployed release names and this activation did not write (a file `remove`
 * kept, a crash's leftover, an operator's); `changed`, the deployed release names it but it is not the file the engine
 * recorded. The secrets model (stable_launch, or a build that was a stable release): `exists`, a release secret file
 * the activation would have to write is already there and does not hold exactly what it needs (an operator's, an
 * earlier activation's with other values, a rotation); `discard`, prepare would discard a build that holds secret files;
 * `record`, the model's record would grow past the limit its own reader accepts.
 */
export class SecretFileRefused extends DeployError {
  /** `discard`: the doubtful tree, left in place for separate cleanup, and the secret files found in it. */
  readonly left: { readonly tree: string; readonly files: readonly string[] } | null;
  constructor(readonly kind: 'kept' | 'changed' | 'exists' | 'discard' | 'record', left: { tree: string; files: string[] } | null = null) {
    super(kind === 'kept'
      ? 'connector secret files are present that no deployed release proves the engine wrote (remove keeps them); inspect and delete them under the state directory\'s secret-files, then start again; not repaired'
      : kind === 'changed' ? 'a connector secret file of the deployed release is not the one the engine wrote; inspect and delete it, then start again; not repaired'
        : kind === 'exists' ? 'an existing secret file of the release (its secrets.env or secret-files) does not hold exactly what this activation needs, and the engine never overwrites or deletes a file it did not create in the same activation (an operator\'s file, or one written earlier with other values: a secret rotation): kept as it is, nothing changed; inspect it, delete the release\'s secrets.env and secret-files yourself if they are to be replaced, then start again'
          : kind === 'record' ? 'the secrets model record (state/secrets-model.json) would exceed its reader\'s limit of ' + SECRETS_MODEL_LIMIT
            + ' bytes: not written, and the secret files this activation created are undone; delete the record\'s entries for files that no longer exist (never the record itself), then start again'
          : 'the build to discard holds secret files (its secrets.env or secret-files), which the engine never deletes: kept, nothing changed; inspect and delete them, then prepare again'
            + (left ? ' (left in place for separate cleanup: ' + left.tree + ')' : ''));
    this.left = left;
  }
}

/** Closed tool identity and numeric status only; never command output. deploy.py:35-45 */
export class UnitVerificationFailed extends DeployError {
  declare returncode: number | null;
  constructor(returncode: number | null = null) {
    super('systemd-analyze ' + (returncode === null ? 'unavailable' : 'exited ' + returncode), 'E_UNIT_VERIFY');
    this.returncode = returncode;
  }
  override get pyName(): string { return 'UnitVerificationFailed'; }
  override public(): PublicError {
    const result = super.public();
    result.msg += ' (' + this.message + ')';
    return result;
  }
}

/** Activation context built only from fixed steps and sanitized causes. deploy.py:48-58 */
export class ActivationFailed extends DeployError {
  /** stable_launch: true when no rollback was made by design (`refused` says why), not because recovery failed. */
  readonly rollback_refused: boolean;
  /** stable_launch: the fixed code of that decision (CHECK_REFUSED, ...), or null. */
  readonly refusal: LaunchRefusal | null;
  /**
   * The secrets model: what the undo of this activation's own secret files removed, kept (not its own), and left (a
   * directory it made that now holds a file it did not create, or is not that directory: never deleted, for separate
   * cleanup). Paths only.
   */
  secrets_undo: { readonly removed: readonly string[]; readonly kept: readonly string[]; readonly left: readonly string[] } | null = null;
  constructor(readonly step: string, cause: SafeError, readonly restored: boolean, refused: string | null = null,
    /** stable_launch, CHECK_UNDECIDED: what the engine read back after it stopped the unit, before it reported. */
    readonly reconciled: LaunchReconciled | null = null) {
    super('activation failed at ' + step + ': ' + cause.message + '; ' + (restored ? 'previous deployment restored'
      : refused ?? 'rollback recovery also failed') + (reconciled?.fresh ? '; ' + freshOutcome(reconciled.fresh) : ''),
    restored ? cause.code : 'E_DEPLOY_FAILED');
    this.rollback_refused = !restored && refused !== null;
    this.refusal = this.rollback_refused ? (Object.entries(LAUNCH_REFUSALS).find(([, text]) => text === refused)?.[0] as LaunchRefusal | undefined) ?? null : null;
  }
  override get pyName(): string { return 'ActivationFailed'; }
  override public(): PublicError {
    const result = super.public();
    result.msg += ' (' + this.message + ')';
    return result;
  }
}

/** stable_launch: why a failed activation is not rolled back by pointer. */
export const ROLLBACK_REFUSED = 'automatic rollback refused: a start of the unit (one this activation issued, or another start once '
  + 'current named the release) may have launched a release (run.sh) '
  + 'that may have written state; the unit is stopped and nothing is started again, the previous release included; current is '
  + 'left as it is; the reconciliation says what was found; the operator decides';
/** stable_launch: why a failed fresh launch check of the active release (its check changed) is not rolled back. */
export const FRESH_CHECK_FAILED = 'no automatic rollback: the active release was restarted for a fresh launch check of its '
  + 'changed check, which did not admit it or it did not become healthy; current still names it; the operator decides';

/**
 * stable_launch: why an activation whose candidate its launch check refused is neither restored nor restarted. Every
 * activation path (first install, switch, reapply with rotated secrets, start of a stopped unit) ends here on a refusal.
 */
export const CHECK_REFUSED = 'no automatic restore or restart: the launch check refused the release (run.sh did not start); '
  + 'the unit stays stopped, and current and the secrets are left as they are; the operator decides';

/**
 * stable_launch: why an activation whose candidate's launch check began and gave no verdict (killed by systemd's start
 * timeout, or by a stop) is neither restored nor restarted. run.sh did not start (no `.launched`); whether the check
 * would have refused is not known, so this is no CHECK_REFUSED. The engine first stops the unit and reads back the
 * nonce, `admitted` and the markers (ActivationFailed.reconciled); it then starts nothing, the previous release included.
 */
export const CHECK_UNDECIDED = 'no automatic restore or restart: the launch check of the release began and gave no verdict '
  + '(start timeout or stopped; run.sh did not start); the unit is stopped, current still names the release; the operator decides';

/** stable_launch: the fixed codes of the activations that are not rolled back by design, and their messages. */
export const LAUNCH_REFUSALS = { CHECK_REFUSED, ROLLBACK_REFUSED, FRESH_CHECK_FAILED, CHECK_UNDECIDED } as const;
export type LaunchRefusal = keyof typeof LAUNCH_REFUSALS;
/**
 * stable_launch: what the engine read back, after the hold and before (process) and after (the rest) its stop, once an
 * activation that issued a start failed, another start began a check of the candidate, or the stop failed. Never a
 * value. A start may have launched something (a timeout on the restart, current moved between the check and the run):
 * this, not the candidate's markers alone, decides that nothing is restored or started. With `unit_stopped` false no
 * code is given: the recovery failed, the hold stays.
 */
export interface LaunchReconciled {
  /**
   * The nonce of the restart this activation sent, or may have sent (null: it sent none: none armed, the nonce or its
   * hold not written, or the restart refused before it was sent). Whether `admitted` records the nonce this activation
   * armed (written to `launch.nonce`, sent or not: a check that read it admitted a release), and for which release.
   */
  readonly nonce: string | null; readonly admitted_release: string | null; readonly admitted_nonce_matches: boolean;
  /**
   * `admitted` is no longer what it was when this activation last armed a nonce (with none: when the candidate's
   * markers were cleared): a check began since (it removes the record first).
   */
  readonly admitted_changed: boolean;
  /** The candidate's markers: a check of it admitted it, the latest check of it refused it, a check of it began. */
  readonly launched: boolean; readonly refused: boolean; readonly checking: boolean;
  /** The service manager's view before the stop (null: it did not answer): the unit's state and main process. */
  readonly process: { readonly active_state: string; readonly main_pid: string } | null;
  /**
   * After the stop: the manager shows the unit stopped with no main process, loaded from this root's unit file (or not
   * loaded at all, never from another fragment), and the process seen before is gone.
   */
  readonly unit_stopped: boolean;
  /** FRESH_CHECK_FAILED only (no stop was issued): what the facts prove about the active release. See FreshReconciled. */
  readonly fresh?: FreshReconciled;
}

/**
 * stable_launch, a failed fresh restart of the active release (FRESH_CHECK_FAILED): read back without a stop. `running`:
 * the restart this activation issued started the release (`admitted` names it with this nonce, its `.launched`), its main
 * process is the same and alive at both reads, `current` names it, and no other release's check began since the nonce
 * (every check marks its release `.checking` first): it is left running, nothing is held or stopped. `not_running`: its
 * check refused it, the unit is shown stopped with no main process at both reads (skipped: never restarted
 * automatically), `admitted` carries no nonce of this restart, and no other release's check began: left as it is.
 * Anything else is `uncertain`: the launch hold is set so that nothing starts automatically (in the root, or, if the
 * root cannot be written, by setting the release's check pointer aside), the unit is not stopped, and nothing is
 * started. `held` is what the engine read back afterwards: if no hold could be set, it is false and the report says so.
 */
export interface FreshReconciled {
  readonly outcome: 'running' | 'not_running' | 'uncertain';
  readonly current_names_release: boolean;
  /** The manager's view after the files were read (null: it did not answer). */
  readonly process_after: { readonly active_state: string; readonly main_pid: string } | null;
  /** Other releases whose check began since this activation's nonce (null: not established). */
  readonly other_checks: readonly string[] | null;
  /** Read back, never assumed: whether a hold refuses every start now, and where (null: none). */
  readonly held: boolean;
  readonly hold: 'root' | 'release' | null;
}

/** The fixed sentence Kitchen and the engine add to FRESH_CHECK_FAILED for each outcome (freshOutcome adds the hold). */
export const FRESH_OUTCOMES = {
  running: 'reconciled: the release is running, started by this restart and admitted by its check; no other release started; it is left running (not stopped)',
  not_running: 'reconciled: the check refused the release; the unit is stopped and no other release started; nothing is started',
  uncertain: 'reconciled: whether the release runs, or whether another release started, could not be proven; nothing is stopped and nothing is started; the operator decides',
} as const;
/** What a hold the engine read back means, as the engine and Kitchen report it. Never "set" unless it was read back. */
export const HOLD_STATES = {
  root: 'the launch hold is set (' + HOLD + '): no start passes it until the operator removes it',
  release: 'the launch hold is set: the root could not be written, so the release\'s check pointer was set aside (' + HELD_CHECK
    + '; the launcher refuses a release without one, and prepare writes it again): no start passes it',
  none: 'the launch hold is NOT set: it could not be written (neither the root nor the release could be written), so a later start '
    + '(Restart=, an operator\'s) is not refused; this is not fail-closed; the operator decides',
} as const;
/** FRESH_CHECK_FAILED's sentence: the outcome, and the hold as read back (`held`, `hold`). */
export function freshOutcome(fresh: Pick<FreshReconciled, 'outcome' | 'held' | 'hold'>): string {
  return FRESH_OUTCOMES[fresh.outcome] + '; ' + (fresh.held ? HOLD_STATES[fresh.hold ?? 'root'] : fresh.outcome === 'uncertain' ? HOLD_STATES.none : 'no hold');
}

/** stable_launch's own refusals, as the engine's. */
function asDeployError<T>(make: () => T): T {
  try { return make(); } catch (error) { throw error instanceof StableLaunchError ? new DeployError(error.message) : error; }
}

/** Unit names and scopes have passed the closed input/unit-name schema. deploy.py:61-70 */
export class UnitActive extends DeployError {
  declare unit: string; declare scope: string;
  constructor(unit: string, scope = 'user', code = 'E_UNIT_ACTIVE') {
    super('unit is active: ' + unit, code);
    this.unit = unit; this.scope = scope;
  }
  override get pyName(): string { return 'UnitActive'; }
  override public(): PublicError {
    const result: PublicError = { ...super.public(), unit: this.unit, scope: this.scope };
    result.msg += ' (' + this.scope + ': ' + this.unit + ')';
    return result;
  }
}

/** Only a locally inspected directory path, never tool output, is public. deploy.py:73-80 */
export class AncestorWritable extends DeployError {
  declare path: string;
  constructor(path: string) {
    super('group/other-writable ancestor: ' + path, 'E_ANCESTOR_WRITABLE');
    this.path = path;
  }
  override get pyName(): string { return 'AncestorWritable'; }
  override public(): PublicError { return { ...super.public(), ancestor_path: this.path }; }
}

/** deploy.py:83-90 */
export function check_ancestors(path: string, host: Host = realHost): void {
  for (const parent of pathio.parents(path).reverse()) {
    let info: PathInfo;
    try { info = host.lstat(parent); } catch (error) {
      if (error instanceof PyOSError && error.errno === 'ENOENT') continue;
      throw error;
    }
    if (isDirectory(info) && (info.mode & 0o022)) throw new AncestorWritable(parent);
  }
}

/** Only the lock-validated server name is public, never the path or reason. deploy.py:93-100 */
export class ExternalCommandUnsafe extends DeployError {
  declare server: PyValue;
  constructor(name: PyValue, reason: string, code = 'E_EXTERNAL_COMMAND') {
    super('unsafe external server path: ' + reason, code);
    this.server = name;
  }
  override get pyName(): string { return 'ExternalCommandUnsafe'; }
  override public(): PublicError { return { ...super.public(), external_server: this.server as string }; }
}

/** Cook's external-server rule: a flag's =value, or a bare arg naming a file. deploy.py:103-110 */
export function path_like_arg(arg: string): string | null {
  const cut = arg.indexOf('=');
  const value = arg.startsWith('-') ? (cut < 0 ? '' : arg.slice(cut + 1)) : arg;
  if (!value || /^[a-z][a-z0-9+.-]*:\/\//iu.test(value)) return null;
  if (value.includes('/') || value.startsWith('.') || value.startsWith('~') || /\.(?:[cm]?js|ts|py)\n?$/u.test(value)) return value;
  return null;
}

/**
 * Resolve like realpath, but lstat every visited component and link. deploy.py:113-177
 *
 * The path, every link in its chain, every directory traversed and the final target must be root-owned; directories
 * and the target must not be group/other-writable. The agent account must be able to read and traverse every
 * directory and read and execute the command; a path argument may be a readable file or a readable, traversable
 * directory.
 */
export function check_external_command(name: PyValue, command: string, arg = false, account: Account | null = null, host: Host = realHost): string {
  const { uid, groups } = account ?? host.account();
  const allowed = (info: PathInfo, bits: number): boolean => {
    const shift = info.uid === uid ? 6 : groups.has(info.gid) ? 3 : 0;
    return ((info.mode >> shift) & bits) === bits;
  };
  const inspect = (path: string, last: boolean): PathInfo => {
    let info: PathInfo;
    try { info = host.lstat(path); } catch (error) {
      if (error instanceof PyOSError) throw new ExternalCommandUnsafe(name, 'missing or unreadable path');
      throw error;
    }
    if (info.uid !== 0) throw new ExternalCommandUnsafe(name, 'not root-owned');
    if (isLink(info)) return info;
    const directory = isDirectory(info);
    if (!(last ? isRegular(info) || (arg && directory) : directory)) throw new ExternalCommandUnsafe(name, last ? 'not a regular file' : 'not a directory');
    if (info.mode & 0o022) throw new ExternalCommandUnsafe(name, 'group/other-writable');
    if (!allowed(info, directory || !arg ? 0o5 : 0o4)) throw new ExternalCommandUnsafe(name, 'not readable/executable by the agent account', 'E_EXTERNAL_ACCESS');
    return info;
  };
  let current = '/';
  inspect(current, false);
  let pending = pathlib.pathParts(command).slice(1);
  let links = 0;
  while (pending.length) {
    const part = pending.shift()!;
    if (part === '' || part === '.') continue;
    if (part === '..') {
      // current is always a fully inspected real directory.
      current = pathlib.parent(current);
      continue;
    }
    const candidate = pathlib.joinPath(current, part);
    const info = inspect(candidate, !pending.length);
    if (isLink(info)) {
      links += 1;
      if (links > 40) throw new ExternalCommandUnsafe(name, 'too many symbolic links');
      const target = pathlib.pathStr(pathio.readlink(candidate));
      const absolute = pathlib.isAbsolute(target);
      if (absolute) current = '/';
      pending = [...(absolute ? pathlib.pathParts(target).slice(1) : pathlib.pathParts(target)), ...pending];
      if (!pending.length) throw new ExternalCommandUnsafe(name, 'not a regular file');
      continue;
    }
    current = candidate;
  }
  if (current === '/') throw new ExternalCommandUnsafe(name, 'not a regular file');
  return current;
}

/** Private argv data only; never read content, follow links or repair modes. deploy.py:180-214 */
export function check_external_data_arg(name: PyValue, value: PyValue, account: Account | null = null, home: string | null = null, kind: PyValue = 'file', host: Host = realHost): string {
  const unsafe = (): never => { throw new ExternalCommandUnsafe(name, 'invalid private data argument', 'E_EXTERNAL_DATA_ARG'); };
  if (!inputs.external_data_path(value) || !(kind === 'file' || kind === 'dir')) unsafe();
  const path = pathlib.pathStr(value as string);
  const { uid, groups } = account ?? host.account();
  try {
    const info = host.lstat(path);
    if (!(kind === 'file' ? isRegular(info) : isDirectory(info))) unsafe();
    // Root-maintained paths never use the private-data exception.
    if (info.uid === 0) return check_external_command(name, value as string, true, account, host);
    const base = pathlib.pathStr(home !== null ? home : host.home(uid));
    if (!pathlib.isAbsolute(base) || !pathlib.isRelativeTo(path, base) || path === base || info.uid !== uid
      || permissions(info) !== (kind === 'file' ? 0o600 : 0o700)) unsafe();
    for (const parent of pathio.parents(path).reverse()) {
      const ancestor = host.lstat(parent);
      const owners = pathlib.isRelativeTo(parent, base) ? [0, uid] : [0];
      if (!isDirectory(ancestor) || !owners.includes(ancestor.uid) || (ancestor.mode & 0o022)) unsafe();
      const shift = ancestor.uid === uid ? 6 : groups.has(ancestor.gid) ? 3 : 0;
      if (((ancestor.mode >> shift) & 0o5) !== 0o5) throw new ExternalCommandUnsafe(name, 'ancestor denies agent access', 'E_EXTERNAL_ACCESS');
    }
    // Owner read/traverse is guaranteed by the exact 0600/0700 modes above.
    return path;
  } catch (error) {
    if (error instanceof PyOSError || error instanceof PyKeyError) return unsafe();
    throw error;
  }
}

/** `(name, path, is_arg, private_data)` of deploy.py:217. */
export type ExternalPath = [name: PyValue, path: string, arg: boolean, private_data: boolean];

/** (name, path, is_arg, private_data) with exact invocation and positional/flag binding. deploy.py:217-291 */
export function external_paths(lock: PyDict, recipe: PyValue, data_args: PyValue = [], host: Host = realHost): ExternalPath[] {
  try {
    inputs.validate_external_data_args([...iterate(data_args)]);
  } catch (error) {
    if (error instanceof inputs.ExternalDataArgError) throw new DeployError('invalid private data declaration', 'E_EXTERNAL_DATA_ARG');
    throw error;
  }
  const declared = iterate(data_args) as PyDict[];
  const servers = isDict(recipe) ? dictGet(recipe, 'mcpServers') : null;
  const external = iterate(dictGet(lock, 'external', [])).map(record => subscript(record, 'name'));
  const argsOf = (server: PyDict): PyValue => dictGet(server, 'args', []);
  const sourced = (server: PyValue): server is PyDict => isDict(server) && isDict(dictGet(server, 'source')) && strIn('external', dictGet(server, 'source'));
  for (const entry of declared) {
    const server = isDict(servers) ? dictGet(servers, item(entry, 'server') as string) : null;
    if (!(within(item(entry, 'server'), external) && sourced(server)
      && eq(dictGet(server, 'command'), item(entry, 'command'))
      && eq(argsOf(server), item(entry, 'args'))
      && !eq(item(entry, 'path'), dictGet(server, 'command'))
      && (within(item(entry, 'path'), argsOf(server))
        || (entry.has('flag') && within((item(entry, 'flag') as string) + '=' + (item(entry, 'path') as string), argsOf(server)))))) {
      throw new ExternalCommandUnsafe(item(entry, 'server'), 'unbound data argument', 'E_EXTERNAL_DATA_ARG');
    }
  }
  const exemption = (server: PyValue, path: string): PyDict | undefined => {
    let found: PyDict | undefined;
    for (const entry of declared) if (eq(item(entry, 'server'), server) && item(entry, 'path') === path) found = entry;
    return found;
  };
  const result: ExternalPath[] = [];
  for (const record of iterate(dictGet(lock, 'external', []))) {
    const name = subscript(record, 'name'), command = subscript(record, 'command');
    const server = isDict(servers) ? dictGet(servers, name as string) : null;
    if (!(sourced(server) && eq(dictGet(server, 'command'), command) && isList(argsOf(server)) && (argsOf(server) as PyValue[]).every(isStr))) {
      throw new DeployError('external server differs from the installed recipe', 'E_LOCK_INVALID');
    }
    const args = argsOf(server) as string[];
    result.push([name, command as string, false, false]);
    const data = declared.find(entry => eq(item(entry, 'server'), name));
    if (data?.has('launcher_sha256')) {
      // inputs validated [serve, exact dir]; above bound the full invocation
      // to the installed recipe. Check the executable itself, not a script
      // passed to an interpreter.
      const source = dictGet(server, 'source') as PyDict;
      const transport = dictGet(server, 'transport'), protocol = dictGet(server, 'protocol');
      if (source.size !== 1 || item(source, 'external') !== true ||
          ['url', 'env', 'inheritEnv'].some(key => server.has(key)) ||
          (server.has('transport') && transport !== 'stdio') ||
          (server.has('protocol') && protocol !== 'legacy')) {
        throw new ExternalCommandUnsafe(name, 'standalone launcher requires legacy stdio', 'E_EXTERNAL_DATA_ARG');
      }
      const checked = check_external_command(name, command as string, false, null, host);
      if (isLink(host.lstat(command as string))) {
        throw new ExternalCommandUnsafe(name, 'standalone launcher is a symlink');
      }
      let digest: string | undefined;
      try { digest = sha256(fs.readFileSync(checked)); } catch { /* unreadable */ }
      if (digest !== item(data, 'launcher_sha256')) throw new ExternalCommandUnsafe(name, 'standalone launcher digest mismatch');
    } else if (data !== undefined) {
      // Only these resolved interpreter targets consume args[0] as a script. Check the lstat-walk's real target, not a symlink alias.
      try {
        const interpreter = pathlib.name(check_external_command(name, command as string, false, null, host));
        if (!['node', 'python3', 'bun'].includes(interpreter) && !/^python3\.[0-9]+$/u.test(interpreter)) throw new PyValueError();
      } catch (error) {
        if (error instanceof PyValueError) throw new ExternalCommandUnsafe(name, 'invalid private data interpreter', 'E_EXTERNAL_DATA_ARG');
        throw error;
      }
      // args[0] is immediately after the interpreter: no interpreter options (not even --) or option values can
      // precede this script. It is non-executable data for the pinned interpreter.
      const script = args.length ? args[0]! : '';
      try {
        if (!script.startsWith('/')) throw new PyValueError();
        const checked = check_external_command(name, script, true, null, host);
        const info = host.lstat(checked);
        if (!isRegular(info) || (info.mode & 0o111)) throw new PyValueError();
      } catch (error) {
        if (error instanceof PyValueError || error instanceof PyOSError) throw new ExternalCommandUnsafe(name, 'invalid first-argument script', 'E_EXTERNAL_DATA_ARG');
        throw error;
      }
    }
    args.forEach((raw, index) => {
      const value = path_like_arg(raw);
      if (value === null) return;
      if (!value.startsWith('/')) throw new ExternalCommandUnsafe(name, 'relative path argument');
      const entry = exemption(name, value);
      const flag = entry ? dictGet(entry, 'flag') as string | null : null;
      const private_data = entry !== undefined && (raw === value || (flag !== null && raw === flag + '=' + value));
      if (private_data) {
        const bound = flag
          ? raw === flag + '=' + value || (index > 0 && args[index - 1] === flag)
          : index > 0 && !args[index - 1]!.startsWith('-');
        if (index < 1 || !bound) throw new ExternalCommandUnsafe(name, 'unbound data position or flag', 'E_EXTERNAL_DATA_ARG');
      }
      result.push([name, value, true, private_data]);
    });
  }
  return result;
}

/** Set exact modes only on directories this call creates, never repair. deploy.py:294-306 */
export function make_directory(path: string, mode = 0o700): void {
  path = pathlib.pathStr(path);
  if (!pathio.exists(pathlib.parent(path))) make_directory(pathlib.parent(path), 0o755);
  try {
    pathio.mkdir(path, mode);
  } catch (error) {
    if (!(error instanceof PyOSError && error.errno === 'EEXIST')) throw error;
    if (!pathio.isDir(path) || pathlib.isSymlink(path)) throw new DeployError('refusing non-directory or symlinked directory');
    return;
  }
  // mkdir's mode is masked by umask; chmod only our new directory.
  pathio.chmod(path, mode);
}

/** deploy.py:313-324 */
/** The Codex CLI recorded for a build whose Host runs one. */
function codexCli(config: PyDict): string | undefined {
  const row = config.has('agent_clis') ? (dictGet(config, 'agent_clis') as PyDict).get('codex') : undefined;
  return row === undefined ? undefined : dictGet(row, 'path') as string;
}

export function atomic_write(path: string, content: string | Uint8Array, mode = 0o600, durable = false): void {
  path = pathlib.pathStr(path);
  make_directory(pathlib.parent(path));
  const temporary = pathio.mkstemp(pathlib.parent(path), '.write-');
  let fd: number | null = temporary.fd;
  try {
    fs.fchmodSync(fd, mode);
    fs.writeFileSync(fd, content);
    if (durable) fs.fsyncSync(fd);
    fs.closeSync(fd); fd = null;
    pathio.replace(temporary.path, path);
    if (durable) syncDirectory(pathlib.parent(path));
  } finally {
    if (fd !== null) fs.closeSync(fd);
    if (pathio.osPathExists(temporary.path)) pathio.unlink(temporary.path);
  }
}

/** Make a preceding name change durable. Do not follow a replaced directory link. */
export function syncDirectory(directory: string): void {
  const fd = fs.openSync(directory, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

/** deploy.py:327-338 */
export function link(path: string, target: string): void {
  path = pathlib.pathStr(path);
  make_directory(pathlib.parent(path));
  const temporary = pathio.mkstemp(pathlib.parent(path), '.link-');
  fs.closeSync(temporary.fd);
  try {
    pathio.unlink(temporary.path);
    pathio.symlink(temporary.path, target);
    pathio.replace(temporary.path, path);
  } finally {
    pathio.unlinkMissingOk(temporary.path);
  }
}

/** deploy.py:341-344 */
export function identifier(value: PyValue): string {
  if (!isStr(value) || !/^[a-z0-9][a-z0-9-]{0,62}$/u.test(value)) throw new DeployError('invalid agent or connector identifier');
  return value;
}

/** `catalog.active(config)` (catalog.py:30-31). The catalog module is not ported; this is its one predicate. */
export function catalog_active(config: PyValue): boolean {
  return !strIn('recipe_file', config) && truthy(dictGet(config, 'catalog'));
}

/** deploy.py:347-362 */
export function validate_config(config: PyValue): void {
  try {
    inputs.validate(config);
  } catch (error) {
    if (error instanceof inputs.ExternalDataArgError) throw new DeployError(error.message, 'E_EXTERNAL_DATA_ARG');
    if (error instanceof PyValueError) throw new DeployError(error.message);
    throw error;
  }
  if (strIn('agent_binding', config)) {
    const binding = dictGet(config, 'agent_binding');
    if (!isStr(binding) || !/^[a-z][a-z0-9-]{0,31}$/u.test(binding)) throw new DeployError('invalid agent binding id');
  }
  if (strIn('agent_clis', config) && !validCliRecords(dictGet(config, 'agent_clis')))
    throw new DeployError('invalid agent CLI records');
  if (strIn('codex_home', config)) {
    Deployment._systemd_path(dictGet(config, 'codex_home') as string);
    // CODEX_BINARY goes with a Codex CLI record; a Host that signs in itself has neither.
    if (environment_names(config).some(name => name === 'CODEX_BINARY' || name === 'CODEX_HOME'))
      throw new DeployError('invalid Codex runtime configuration');
  }
  // NOT PORTED: catalog mode. The oracle goes on into connectome_catalog here; this engine has no such module yet.
  if (catalog_active(config)) throw new DeployError('catalog deployments are not ported to this engine');
  identifier(dictGet(config, 'name', 'example'));
  for (const name of iterate(dictGet(config, 'connectors', EMPTY))) {
    identifier(name);
    if (!isStr(name) || !/^[a-z0-9][a-z0-9_-]{0,62}$/u.test(name)) throw new DeployError('invalid connector identifier');
  }
  if (strIn('host_dependencies', dictGet(config, 'cook', EMPTY))) {
    // Shape/duplicate preflight only; archive IO remains in the plan/adapter.
    dependency_inputs(config, '1'.repeat(40));
  }
}

/** `Path(value).expanduser()`: `~` and `~/...` only; another account's home is not looked up. */
function expanduser(value: string, host: Host): string {
  const path = pathlib.pathStr(value);
  if (!path.startsWith('~')) return path;
  if (path !== '~' && !path.startsWith('~/')) throw new DeployError('home of another account is not expanded');
  const home = process.env['HOME'] ?? host.home(host.account().uid);
  return pathlib.pathStr(home + path.slice(1));
}

/** deploy.py:365-370 */
export function base_path(value: string, host: Host = realHost): string {
  // Do not silently trust a redirected base (including symlinked ancestors).
  const path = pathlib.pathStr(pathlib.abspath(expanduser(value, host)));
  if (pathlib.resolve(path) !== path) throw new DeployError('symlinked base directory is unsupported');
  return path;
}

/** deploy.py:373-377 */
export function inside(root: string, value: string): string {
  const path = pathlib.joinPath(root, value);
  if (!pathlib.isRelativeTo(pathlib.resolve(path), pathlib.resolve(root))) throw new DeployError('artifact path escapes base');
  return path;
}

export interface RunOptions { cwd?: string | null; adapter?: boolean; unit_verify?: boolean; stdin?: subprocess.Stream; env?: Readonly<Record<string, string>> | null; timeout?: number; }
export type Run = (argv: readonly string[], options?: RunOptions) => void;

/** deploy.py:380-398 */
export function run(argv: readonly string[], { cwd = null, adapter = false, unit_verify = false, env = null, stdin = 'inherit', timeout }: RunOptions = {}): void {
  // Only prepare may accept the adapter's closed JSON envelope. Systemctl and health output cannot impersonate adapter diagnostics.
  let result: subprocess.Completed;
  try {
    result = subprocess.run(argv, { cwd, env, stdin, stdout: 'ignore', stderr: adapter ? 'pipe' : 'ignore', ...(timeout === undefined ? {} : { timeout }) });
  } catch (error) {
    if (!(error instanceof PyOSError)) throw error;
    if (unit_verify) throw new UnitVerificationFailed();
    throw new DeployError('command unavailable', adapter ? 'E_COOK_FAILED' : 'E_DEPLOY_FAILED');
  }
  if (result.returncode) {
    if (unit_verify) throw new UnitVerificationFailed(result.returncode);
    if (adapter) {
      const safe = adapter_envelope(result.stderr.subarray(0, 65537));
      if (safe === null) {
        // Not in the oracle. The adapter itself ended without its envelope (killed, out of memory, an error of the
        // runtime): the end of what it wrote is kept in the build as a failed cook's is, and the receipt says how the
        // process ended. The public words are the fallback's, as before.
        if (cwd !== null) failure.keep(cwd, result.stderr);
        throw new DeployError(diagnostic('E_COOK_FAILED').msg, 'E_COOK_FAILED', null, 'adapter', cook_exit(result.returncode));
      }
      throw new DeployError(safe.msg, safe.error_code, safe.cook_error_code ?? null, safe.cook_step, safe.cook_exit ?? null);
    }
    throw new DeployError('command failed (output redacted)');
  }
}

const decodeSecretText = (bytes: Buffer): string =>
  new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes).replace(/\r\n?/gu, '\n');

const SECRET_NAME = /^[A-Z_][A-Z0-9_]*$/u;
const uniqueNamesSorted = (names: Iterable<string>): string[] => [...new Set(names)].sort(compare);

/** deploy.py:401-412 */
export function direct_secret_names(config: PyValue): string[] {
  const entries = [...mapping(dictGet(config, 'connectors', EMPTY)).values(), ...mapping(dictGet(config, 'modules', EMPTY)).values()];
  const names: PyValue[] = [...iterate(dictGet(config, 'required_secrets', []))];
  for (const entry of entries) names.push(...iterate(dictGet(entry, 'required_secrets', [])));
  if (names.some(name => !isStr(name) || !SECRET_NAME.test(name))) throw new DeployError('invalid secret name');
  if (names.includes('DATA_DIR') || names.includes('WORKSPACE_DIR')) throw new DeployError('secret names overlap runtime state environment');
  return uniqueNamesSorted(names as string[]);
}

/** deploy.py:415-420 */
export function secret_names(config: PyValue): string[] {
  const direct = direct_secret_names(config);
  const records = iterate(dictGet(config, 'secret_files', []));
  if (records.some(record => direct.includes(subscript(record, 'env') as string))) throw new DeployError('secret file environment name conflicts with direct secret delivery');
  return uniqueNamesSorted([...direct, ...records.map(record => subscript(record, 'secret') as string)]);
}

/** deploy.py:423-429 */
export function environment_names(config: PyValue): string[] {
  if (truthy(dictGet(config, 'secret_files'))) secret_names(config); // Also reject direct/file destination collisions in standalone adapters.
  return uniqueNamesSorted([...direct_secret_names(config), ...iterate(dictGet(config, 'secret_files', [])).map(record => subscript(record, 'env') as string)]);
}

/** deploy.py:432-450 */
export function resolve_pins(config: PyValue, versions: PyValue): PyDict {
  const runtime = subscript(versions, 'runtime');
  const connectors: PyDict = new Map();
  const result: PyDict = dict({ runtime, connectors });
  for (const [name, entry] of strIn('recipe_file', config) ? EMPTY : mapping(dictGet(config, 'connectors', EMPTY))) {
    let value = versions;
    try {
      const reference = subscript(entry, 'pin_ref');
      if (!isStr(reference)) throw new PyAttributeError("object has no attribute 'split'");
      for (const part of reference.split('.')) value = subscript(value, part);
    } catch (error) {
      if (error instanceof PyKeyError || error instanceof PyTypeError) throw new DeployError('unknown connector pin reference');
      throw error;
    }
    connectors.set(name, value);
  }
  if (strIn('prebuilt_host', config)) {
    const host = dictGet(config, 'prebuilt_host');
    if (!isDict(host) || !keysEqual(host, new Set(['commit', 'sha256', 'tree_sha256'])) ||
        !isDict(runtime) || !keysEqual(runtime, new Set(['connectome-host'])) ||
        !eq(item(host, 'commit'), item(runtime, 'connectome-host')) || !strIn('recipe_file', config) || strIn('cook', config) ||
        !digest(item(host, 'commit'), 40) || item(host, 'commit') === '0'.repeat(40) ||
        !digest(item(host, 'sha256')) || !digest(item(host, 'tree_sha256')))
      throw new DeployError('invalid prebuilt Host pins');
    return result;
  }
  const cook = dictGet(config, 'cook', EMPTY);
  // Only the modern recipe path with an explicit framework artifact can omit a source commit.
  // The artifact SHA-256 lives in config, not in the commit-only runtime pin map.
  const artifact = isDict(runtime) && !runtime.has('agent-framework') && strIn('recipe_file', config)
    && !strIn('framework_archive', cook) && dependency_inputs(config, null)
      .some(entry => item(entry, 'name') === FRAMEWORK && item(entry, 'kind') === 'artifact');
  const keys = artifact ? ['connectome-host', 'cook'] : ['connectome-host', 'agent-framework', 'cook'];
  const pins = [...keys.map(key => subscript(runtime, key)), ...connectors.values()];
  if (pins.some(pin => !isStr(pin) || !/^[a-f0-9]{40}$/u.test(pin) || pin === '0'.repeat(40))) throw new DeployError('unresolved or invalid full commit pin');
  return result;
}

/** `str.format_map` for the cook command: `{name}` fields and doubled braces; any other field is refused. */
function format_map(template: string, substitutions: Readonly<Record<string, string>>): string {
  return template.replace(/\{\{|\}\}|\{([^{}]*)\}|[{}]/gu, (match, name: string | undefined) => {
    if (match === '{{') return '{';
    if (match === '}}') return '}';
    if (name === undefined) throw new PyValueError('Single brace encountered in format string');
    if (!Object.hasOwn(substitutions, name)) throw new PyKeyError(name);
    return substitutions[name]!;
  });
}

const canonicalPath = (value: PyValue): value is string =>
  // eslint-disable-next-line no-control-regex
  isStr(value) && pathlib.isAbsolute(value) && value === pathlib.abspath(value) && !/[\u0000-\u001f\u007f]/u.test(value);
const whitespace = (char: string): boolean => contains(space, char);
/** `str.split()`. */
function words(text: string): string[] {
  const result: string[] = [];
  let word = '';
  for (const char of text) {
    if (!whitespace(char)) { word += char; continue; }
    if (word) result.push(word);
    word = '';
  }
  if (word) result.push(word);
  return result;
}
/** `shutil.which(name)` for a bare command name. */
function which(name: string): string | null {
  for (const directory of (process.env['PATH'] ?? '/bin:/usr/bin').split(':')) {
    const candidate = (directory || '.') + '/' + name;
    try { if (fs.statSync(candidate).isFile() && pathio.executable(candidate)) return candidate; } catch { /* next */ }
  }
  return null;
}
const ASCII_SPACE = /^[ \t\n\r\v\f]+|[ \t\n\r\v\f]+$/gu;

/** The actual adapter argv for this build; these substitutions never enter the request identity. */
export function cook_argv(command: PyValue, build: string, state_dir: string): string[] {
  const substitutions = { recipe: inside(build, 'deployment.json'), build_dir: build, state_dir };
  return (iterate(command) as string[]).map(arg => {
    if (!isStr(arg)) throw new PyAttributeError("object has no attribute 'format_map'");
    return format_map(arg, substitutions);
  });
}

function lockHealth(lock: PyDict | null): readonly string[] | null {
  const health = lock?.get('health') ?? null;
  const command = isDict(health) ? dictGet(health, 'command') : null;
  return isList(command) && command.length > 0 && command.every(isStr) ? command : null;
}

/** A planned file or link: its ownership record and, for a file, its text. */
export type Artifact = [record: PyDict, content: string | null];
export type Artifacts = Map<string, Artifact>;
/** Optional policy for a library caller to check the effective activation before any activation writes. */
export type ActivationCheck = (plan: {
  lock_health: readonly [build: string, command: readonly string[]][];
  build: string; previous: string | null; units: ReadonlyMap<string, string>; artifacts: ReadonlyMap<string, Artifact>; unchanged: boolean;
}) => void;
type ActivationPlan = [lock: PyDict, units: Map<string, string>, previous: string | null, previous_lock: PyDict | null, previous_units: Map<string, string>, artifacts: Artifacts];

export interface DeploymentOptions {
  root: string; unit_dir: string; config: PyValue; versions: PyValue;
  /**
   * The adapter argv with `{recipe}`, `{build_dir}` and `{state_dir}` fields: the command that is started. It is also
   * what stands for cook in the request identity (deploy.py:482), unless `cook_identity` is given.
   */
  cook_command: PyValue;
  /** Kitchen-only: populate a fresh engine-owned build instead of spawning an adapter. */
  materialize?: (build: string) => void;
  /**
   * What stands for cook in the request identity in place of `cook_command`. Not in the oracle (ruling D5): `src/engine.ts`
   * gives the adapter's contract name here, where the command names the paths of Node and of the adapter. It is never started.
   */
  cook_identity?: PyValue;
  /** Optional kitchen policy digest; affects the name, never the adapter spec. */
  release_policy?: string;
  /** Retirement validates the deployed release, not the requested build or its runtime inputs. */
  retire_only?: boolean;
  kitchen_secrets?: KitchenSecretsPolicy;
  systemctl?: PyValue; check?: boolean; base?: string | null; operator_files?: PyValue; analyze_command?: readonly string[] | null;
  /** Who owns a path and where the account's home is. */
  host?: Host;
  /** `connectome_deploy.run`, replaceable as the oracle's tests replace it. */
  run?: Run;
  /**
   * Not in the oracle (src/drift.ts): the operator's agreed drift of the build `current` names, as the takeover runner
   * read it. Null or absent: every build is read as before.
   */
  agreed_drift?: PyValue;
  /**
   * Not in the oracle (src/stable-launch.ts): a unit written once whose `ExecStart=` is the fixed launcher
   * `<root>/launch`, and a launch check per build. Null or absent (the default): the oracle's build-bound unit, as before,
   * but for the proof before the stop of a unit _install retires (a declared divergence: _install, _recovery_stop).
   */
  stable_launch?: StableLaunch | null;
}

/** The engine's naming formula, also used to verify the binding of a prepared kitchen release. */
export function deploymentRequestId(spec: PyDict, cook: PyValue, release_policy?: string): string {
  if (release_policy !== undefined && (typeof release_policy !== 'string' || !/^[0-9a-f]{64}$/u.test(release_policy)))
    throw new DeployError('release_policy must be a sha256 digest');
  return sha256(canonical(dict({ spec, cook, ...(release_policy === undefined ? {} : { release_policy }) })));
}

/** deploy.py:453-1301 */
export class Deployment {
  readonly host: Host; readonly runner: Run;
  readonly base: string; readonly root: string; readonly unit_dir: string;
  readonly config: PyDict; readonly activation: PyValue; readonly operator_files: PyValue; readonly pins: PyDict;
  readonly materialize: DeploymentOptions['materialize'];
  readonly cook_command: PyValue; readonly systemctl: string[]; readonly analyze_command: readonly string[] | null; readonly check: boolean;
  rendered_units = new Map<string, string>();
  /**
   * stable_launch: per path, the bytes an earlier Kitchen release wrote there, which retire accepts as owned when the
   * ownership record holds exactly them: the unit (formerUnitText) and the root's launcher (formerLauncherText).
   */
  former_artifacts = new Map<string, string>();
  readonly names: string[]; readonly spec: PyDict; readonly request_id: string;
  readonly builds: string; readonly build: string; readonly current: string; readonly state: string;
  readonly state_dir: string; readonly secrets_file: string; readonly manifest_path: string;
  owned = new Map<string, PyDict>();
  readonly kitchen_secrets: KitchenSecretsPolicy | undefined;
  readonly agreed_drift: AgreedDrift | null;
  /** stable_launch: the option, and the launcher it installs (null: off). */
  readonly stable: StableLaunch | null;
  readonly launcher: string;
  /** stable_launch: the link to the release the last launch check admitted, and the hold that refuses every start. */
  readonly admitted: string; readonly hold: string;
  /**
   * stable_launch: the nonce this activation last armed for a start of its own (null: none yet): the hold names it and,
   * once written, `launch.nonce` too. Armed is not issued: the restart may never have been sent (dispatched_nonce).
   * Health counts only an admission that records it: the verdict of the check of that start, never an earlier admission.
   */
  launch_nonce: string | null = null;
  /**
   * stable_launch: the nonce of the last start this activation sent to the manager, or may have sent (its call failed
   * with its outcome unknown). Null: none was sent: nothing armed, the nonce or its hold could not be written, or the
   * runner refused the restart before sending it (NotDispatched). Only this counts as a start this activation issued.
   */
  dispatched_nonce: string | null = null;
  /**
   * stable_launch: the bytes of `admitted` when launch_nonce was written, or, before any nonce, when the candidate's
   * markers were cleared (null: there was no record).
   */
  _admitted_at_nonce: string | null = null;
  /** stable_launch: when this activation's nonce was written (the file's change time), for _other_checks. */
  _nonce_mtime: bigint | null = null;

  constructor({ root, unit_dir, config, versions, cook_command, cook_identity, materialize, release_policy, retire_only = false, kitchen_secrets, systemctl = null, check = false, base = null, operator_files = null, analyze_command = null, host = realHost, run: runner = run, agreed_drift: drift = null, stable_launch = null }: DeploymentOptions) {
    // This constructor must stay mutation-free: the caller creates the root/serialization lock only AFTER all identifiers are validated.
    this.host = host; this.runner = runner; this.kitchen_secrets = kitchen_secrets;
    validate_config(config);
    const settings = config as PyDict;
    this.base = base_path(base !== null ? base : root, host);
    this.root = inside(this.base, pathlib.pathStr(pathlib.abspath(expanduser(root, host))));
    this.unit_dir = base_path(unit_dir, host);
    this.config = settings;
    this.activation = dictGet(settings, 'activation', 'start');
    this.operator_files = operator_files;
    this.pins = retire_only ? new Map() : resolve_pins(settings, versions);
    this.cook_command = cook_command;
    this.materialize = materialize;
    this.systemctl = truthy(systemctl) ? iterate(systemctl) as string[] : ['systemctl', '--user'];
    // None discovers the host verifier; an explicit argv is injectable like cook/systemctl. An empty argv models an unavailable optional verifier.
    this.analyze_command = analyze_command;
    this.check = check;
    try {
      this.agreed_drift = drift === null ? null : agreed_drift(drift);
    } catch (error) {
      if (error instanceof LockError) throw new DeployError(error.message, 'E_LOCK_INVALID');
      throw error;
    }
    this.names = secret_names(settings);
    // Runtime activation policy is not cook input or release identity. An explicit start/empty list must also match legacy request/lock bytes.
    const build_config: PyDict = new Map([...settings].filter(([key]) => key !== 'activation' && key !== 'exclusive_with'));
    this.spec = dict({ config: build_config, pins: this.pins });
    // Deployment request identity differs from cook's emitted build identity.
    this.request_id = deploymentRequestId(this.spec, cook_identity === undefined ? cook_command : cook_identity, release_policy);
    this.builds = inside(this.root, 'builds');
    this.build = inside(this.builds, this.request_id);
    this.current = retire_only ? pathlib.joinPath(this.root, 'current') : inside(this.root, 'current');
    this.stable = asDeployError(() => stableLaunch(stable_launch));
    // stable_launch: secrets.env is sourced (with `set -a`) after the unit's UnsetEnvironment=, so a direct secret or a
    // file's environment name the unit unsets would reach run.sh's bash and the Host. Refused here, before any plan,
    // write or read of a secrets.env, for a release prepared before this rule too.
    if (this.stable && !retire_only && environment_names(settings).some(name => (UNSET_NAMES as readonly string[]).includes(name)))
      throw new DeployError('stable_launch: a secret or secret file environment name is one the stable unit unsets (' + UNSET_NAMES.join(' ') + ')');
    this.launcher = pathlib.joinPath(this.root, 'launch');
    this.admitted = pathlib.joinPath(this.root, ADMITTED); this.hold = pathlib.joinPath(this.root, HOLD);
    // Deployment bookkeeping is not agent/runtime state.
    this.state = inside(this.root, 'state');
    let value = dictGet(settings, 'state_dir');
    if (!canonicalPath(value)) throw new DeployError('state_dir must be a canonical absolute path outside the deployment root');
    this.state_dir = pathlib.pathStr(pathlib.abspath(value));
    const home = pathlib.pathStr(host.home(process.geteuid!()));
    const name = dictGet(settings, 'name', 'example');
    if (!isStr(name)) throw new PyTypeError('can only concatenate str');
    value = dictGet(settings, 'secrets_file', pathlib.joinPath(pathlib.joinPath(home, '.config/connectome-secrets'), name + '.json'));
    if (!canonicalPath(value)) throw new DeployError('secrets_file must be a canonical absolute path');
    this.secrets_file = pathlib.pathStr(pathlib.abspath(value));
    if (!retire_only) {
      this._path_preflight();
      this._validate_state();
    }
    this.manifest_path = pathlib.joinPath(this.state, 'ownership.json');
    this.lock_path();
  }

  /** deploy.py:505-511 */
  _path_preflight(): void {
    for (const path of [this.root, this.state_dir, this.secrets_file, this.unit_dir]) {
      Deployment._systemd_path(path);
      check_ancestors(path, this.host);
    }
    // Root and unit_dir become parents of installed files too.
    for (const path of [this.root, this.unit_dir]) check_ancestors(pathlib.joinPath(path, '.path-check'), this.host);
  }

  /** deploy.py:513-528 */
  validate_paths(): void {
    this._path_preflight();
    validate_config(this.config);
    base_path(this.base, this.host);
    base_path(this.unit_dir, this.host);
    base_path(this.state, this.host);
    inside(this.base, this.root);
    for (const path of [this.builds, this.build, this.current, this.state]) inside(this.root, path);
    // Containment alone permits aliases within the tree. Check every build and state parent before mkdir, recursive cleanup or any other write.
    for (const path of [this.root, this.builds, this.build, this.state]) {
      base_path(path, this.host);
      this._safe_parent(pathlib.joinPath(path, '.path-check'));
    }
    this._validate_state();
    this.lock_path();
  }

  /** deploy.py:530-543 */
  _validate_state(): void {
    // Reject both lexical and resolved overlaps, including links into builds.
    for (const path of [this.state_dir, pathlib.resolve(this.state_dir)]) {
      if (pathlib.isRelativeTo(path, this.root) || pathlib.isRelativeTo(this.root, path)) {
        throw new DeployError('state_dir must be outside and separate from the deployment root/builds');
      }
    }
    if (pathlib.isRelativeTo(this.unit_dir, this.state_dir) || pathlib.isRelativeTo(this.state_dir, this.unit_dir)) {
      throw new DeployError('state_dir must be separate from unit_dir');
    }
    base_path(this.state_dir, this.host);
    this._safe_parent(pathlib.joinPath(this.state_dir, '.path-check'));
    if (pathio.exists(this.state_dir)) {
      const info = this.host.lstat(this.state_dir);
      if (!isDirectory(info) || permissions(info) !== 0o700 || info.uid !== process.geteuid!()) {
        throw new DeployError('state_dir must be a real directory, mode 0700, owned by the agent account; not repaired');
      }
    }
  }

  /** deploy.py:545-548 */
  _ensure_state(): void {
    this._validate_state();
    make_directory(this.state_dir);
    this._validate_state();
  }

  /** deploy.py:550-562 */
  _check_secrets_file(): void {
    const path = this.secrets_file;
    let valid: boolean;
    try {
      valid = pathlib.resolve(pathlib.parent(path)) === pathlib.parent(path);
      const directory = this.host.lstat(pathlib.parent(path)), info = this.host.lstat(path);
      valid = valid && isDirectory(directory) && permissions(directory) === 0o700 && directory.uid === process.geteuid!()
        && isRegular(info) && permissions(info) === 0o600 && info.uid === process.geteuid!();
    } catch (error) {
      if (!(error instanceof PyOSError)) throw error;
      valid = false;
    }
    if (!valid) {
      throw new DeployError('secrets file check failed: require non-symlink directory 0700 and regular file 0600, both owned by the agent account (see plan secrets_file); not repaired', 'E_SECRETS_MODE');
    }
  }

  /** deploy.py:564-570 */
  _read_secrets(): PyDict {
    this._check_secrets_file();
    try {
      const opened = openSecretFile(this.secrets_file, process.geteuid!(), 0o600);
      if (opened === null) throw new PyOSError('ENOENT');
      const values = loads(decodeSecretText(opened.bytes));
      return new Map(this.names.map(name => [name, subscript(values, name)]));
    } catch (error) {
      if (error instanceof SecretReadError || error instanceof TypeError || error instanceof PyOSError || error instanceof PyValueError || error instanceof PyKeyError || error instanceof PyTypeError) {
        throw new DeployError('agent secrets file lookup failed (values redacted)');
      }
      throw error;
    }
  }

  /** deploy.py:572-617 */
  plan(): PyDict {
    const result: PyDict = dict({ state_dir: this.state_dir, secrets_file: this.secrets_file, budgets: dictGet(this.config, 'budgets', new Map()) });
    if (this.activation === 'install_only') result.set('activation', this.activation);
    if (truthy(dictGet(this.config, 'exclusive_with'))) result.set('exclusive_with', item(this.config, 'exclusive_with'));
    if (truthy(dictGet(this.config, 'external_data_args'))) result.set('external_data_args', copies(item(this.config, 'external_data_args')));
    if (this.config.has('recipe_file')) result.set('recipe_file', new Map(mapping(item(this.config, 'recipe_file'))));
    if (truthy(dictGet(this.config, 'secret_files'))) {
      result.set('secret_files', iterate(item(this.config, 'secret_files')).map(record => {
        const copy = new Map(mapping(record));
        copy.set('path', this._secret_file_path(item(copy, 'env') as string));
        return copy;
      }));
    }
    const framework = dictGet(subscript(this.pins, 'runtime'), 'agent-framework');
    const prepared = pathlib.isFile(pathlib.joinPath(this.build, '.prepared'));
    if (strIn('framework_archive', dictGet(this.config, 'cook', EMPTY))) {
      const lock = pathlib.joinPath(this.build, 'framework.lock.json');
      if (prepared) {
        result.set('framework_archive', pathlib.isFile(lock)
          ? validate_provenance(loads(pathlib.readText(lock)), this.config, framework)
          : dict({ provenance: 'not_recorded_legacy_build' }));
      } else result.set('framework_archive', framework_provenance(this.config, framework));
    }
    if (records_metadata(this.config)) {
      if (prepared) {
        const data = this._lock();
        const entries = dependency_inputs(this.config, framework);
        const recorded = iterate(dictGet(data, 'hostDependencies', []));
        result.set('host_dependencies', entries.slice(0, recorded.length).map((entry, index) => {
          const merged = new Map(entry);
          merged.set('version', subscript(recorded[index]!, 'version'));
          return provenance_record(merged);
        }));
      } else result.set('host_dependencies', dependency_provenance(this.config, framework));
    }
    return result;
  }

  /** deploy.py:619-620 */
  lock_path(): string { return inside(this.root, '.deploy-lock'); }

  /** deploy.py:622-640 */
  _exclusive_status(refuse = false): PyValue[] {
    const result: PyValue[] = [];
    for (const record of iterate(dictGet(this.config, 'exclusive_with', [])) as PyDict[]) {
      const command = this.systemctl.filter(arg => arg !== '--user' && arg !== '--system');
      const scope = item(record, 'scope') as string, unit = item(record, 'unit') as string;
      let state: subprocess.Completed | null;
      try {
        state = subprocess.run([...command, '--' + scope, 'is-active', unit], { stdout: 'pipe', stderr: 'ignore' });
      } catch (error) {
        if (!(error instanceof PyOSError)) throw error;
        state = null;
      }
      let value = state ? strip(Array.from(state.stdout, byte => (byte < 128 ? String.fromCharCode(byte) : '�')).join('')) : 'unavailable';
      if (!state || !['active', 'activating', 'reloading', 'deactivating', 'inactive', 'failed', 'unknown'].includes(value) || ![0, 3, 4].includes(state.returncode)) {
        if (refuse) throw new DeployError('cannot inspect exclusive unit');
        value = 'unavailable';
      }
      if (refuse && !['inactive', 'failed', 'unknown'].includes(value)) throw new UnitActive(unit, scope, 'E_UNIT_EXCLUSIVE');
      const row = new Map(record);
      row.set('state', value);
      result.push(row);
    }
    return result;
  }

  /** deploy.py:642-653 */
  _refuse_active(names: Iterable<string>): void {
    for (const name of uniqueNamesSorted(names)) {
      this._unit_path(name);
      let result: subprocess.Completed;
      try {
        result = subprocess.run([...this.systemctl, 'show', '-p', 'ActiveState', '--value', name], { stdout: 'pipe', stderr: 'ignore' });
      } catch (error) {
        if (!(error instanceof PyOSError)) throw error;
        throw new DeployError('cannot inspect unit state');
      }
      if (result.returncode) throw new DeployError('cannot inspect unit state');
      const state = result.stdout.toString('latin1').replace(ASCII_SPACE, '');
      if (state !== 'inactive' && state !== 'failed') throw new UnitActive(name);
    }
  }

  /** Read-only guard, including before the caller creates root/lock files. deploy.py:655-668 */
  preflight_activation(): void {
    if (this.check) return;
    if (this.activation === 'start') {
      this._exclusive_status(true);
      return;
    }
    const names = new Set(['connectome-' + (dictGet(this.config, 'name', 'example') as string) + '.service']);
    const builds = new Set<string>(pathlib.isSymlink(this.current) ? [pathlib.resolve(this.current)] : []);
    if (pathlib.isFile(pathlib.joinPath(this.build, '.prepared'))) builds.add(this.build);
    for (const build of builds) for (const name of this._units(build, this._lock(build)).keys()) names.add(name);
    this._refuse_active(names);
  }

  /** deploy.py:670-676 */
  _staged(): boolean {
    const path = pathlib.joinPath(this.state, 'activation');
    this._safe_parent(path);
    if (pathlib.isSymlink(path) || (pathio.exists(path) && (!pathlib.isFile(path) || pathlib.readText(path) !== 'install_only\n'))) {
      throw new DeployError('invalid activation bookkeeping');
    }
    return pathio.exists(path);
  }

  /** deploy.py:678-685 */
  _status(result: PyDict): PyDict {
    if (truthy(dictGet(this.config, 'external_data_args'))) result.set('external_data_args', copies(item(this.config, 'external_data_args')));
    if (this.activation === 'install_only' && !this.check) {
      result.set('activation', 'install_only'); result.set('unit_state', 'inactive');
      if (truthy(dictGet(this.config, 'exclusive_with'))) result.set('exclusive_with', this._exclusive_status());
    }
    return result;
  }

  /** `json.loads((build / 'deployment.json').read_text())`. */
  private recorded(build: string): PyValue { return loads(pathlib.readText(pathlib.joinPath(build, 'deployment.json'))); }

  /** deploy.py:687-747 */
  _lock(build: string | null = null, recordedOnly = false): PyDict {
    build = build ?? this.build;
    inside(this.builds, build);
    const own = !recordedOnly && build === this.build;
    let config: PyDict = own ? this.config : this._config(build);
    let pin = dictGet(own ? subscript(this.pins, 'runtime')
      : subscript(subscript(this.recorded(build), 'pins'), 'runtime'), 'agent-framework');
    const framework_lock = pathlib.joinPath(build, 'framework.lock.json');
    const archived = (): boolean => strIn('framework_archive', dictGet(config, 'cook', EMPTY));
    let recorded: PyValue = null;
    if (archived() && pathio.exists(framework_lock)) {
      try {
        recorded = validate_provenance(loads(pathlib.readText(framework_lock)), config, pin);
      } catch (error) {
        if (error instanceof PyOSError || error instanceof PyValueError) throw new DeployError('invalid framework provenance', 'E_LOCK_INVALID');
        throw error;
      }
    }
    // The agreed drift is of one build that runs, by its name; never of the build this request makes.
    const agreed = !own && this.agreed_drift !== null && pathlib.name(build) === this.agreed_drift.build ? this.agreed_drift.files : null;
    let data: PyDict;
    try {
      data = read_lock(inside(build, 'connectome.lock'), {
        // With an agreed drift the operator recipe is held below (`_agreed_recipe`), against the agreed digest. The lock
        // reader holds everything else as it does without one: its operator-recipe rows are all it skips without
        // `recipe_file`, and nothing else of it reads that key (`check_dependencies` does not).
        config: agreed === null ? config : new Map([...config].filter(([key]) => key !== 'recipe_file')), framework_pin: pin, framework_record: recorded,
        host_pin: own ? subscript(subscript(this.pins, 'runtime'), 'connectome-host') : null,
        required_names: own ? environment_names(config) : [],
      });
    } catch (error) {
      if (error instanceof LockError) throw new DeployError(error.message, 'E_LOCK_INVALID');
      throw error;
    }
    if (agreed !== null) this._agreed_recipe(build, data, config, agreed);
    const state = dictGet(data, 'state');
    if (!truthy(state)) throw new DeployError('cook lock must declare configured external state_dir', 'E_LOCK_STATE_PATH');
    const recorded_state = subscript(state, 'path');
    if (!isStr(recorded_state)) throw new PyTypeError('expected str, bytes or os.PathLike object');
    const path = pathlib.pathStr(recorded_state);
    const expected = own ? this.state_dir : pathlib.pathStr(item(this._config(build), 'state_dir') as string);
    if (!pathlib.isAbsolute(path) || recorded_state !== expected) throw new DeployError('cook state does not match configured state_dir', 'E_LOCK_STATE_PATH');
    base_path(path, this.host); // Previous/rollback locks must not alias state either.
    if (pathlib.isRelativeTo(pathlib.resolve(path), pathlib.resolve(this.root))) throw new DeployError('state must be outside deployment root/builds', 'E_LOCK_STATE_PATH');
    config = own ? this.config : this._config(build);
    if (archived() && (pathio.exists(framework_lock) || dictGet(subscript(item(config, 'cook'), 'framework_archive'), 'registry_release') === true)) {
      // Legacy gitHead-only builds predate the sidecar; do not adopt the registry exception without a provenance record.
      // Use recorded request pin for retained builds, not today's pins.
      pin = subscript(subscript(subscript(this.recorded(build), 'pins'), 'runtime'), 'agent-framework');
      let sidecar: PyValue;
      try {
        sidecar = loads(pathlib.readText(framework_lock));
      } catch (error) {
        if (error instanceof PyOSError || error instanceof PyValueError) throw new DeployError('framework provenance lock missing or malformed', 'E_LOCK_INVALID');
        throw error;
      }
      const wanted = validate_provenance(sidecar, config, pin);
      if (!iterate(dictGet(data, 'hostDependencies', [])).some(dep => ['name', 'version', 'sha256'].every(key => eq(subscript(dep, key), subscript(wanted, key))))) {
        throw new DeployError('framework provenance lock mismatch', 'E_LOCK_INVALID');
      }
    }
    try {
      // With an agreed drift the installed copy is held to the agreed digest; `_agreed_recipe` above held the lock and
      // the build's deployment.json to the recorded one, and refused an agreed digest that is the recorded one.
      const drifted = agreed?.get('cook-recipe.json');
      inputs.installed(build, drifted === undefined ? config : new Map([...config, ['recipe_file', new Map<string, PyValue>([['path', subscript(item(config, 'recipe_file'), 'path')], ['sha256', drifted]])]]));
    } catch (error) {
      if (error instanceof PyValueError) throw new DeployError(error.message, 'E_LOCK_INVALID');
      throw error;
    }
    // Role lock view; the request's deployment.json retains this opt-in. Do not claim cook emitted it or rewrite cook's build identity.
    if (truthy(dictGet(config, 'external_data_args'))) data.set('external_data_args', copies(item(config, 'external_data_args')));
    return data;
  }

  /**
   * Not in the oracle (src/drift.ts). The operator-recipe rows of `map_lock` (src/lock.ts; lock.py:147-158) for a build
   * with an agreed drift: the installed recipe is read as strictly, against the agreed digest, which must not be the
   * recorded one; the lock must record the operator digest of the build's deployment.json and the installed path, as
   * without a drift. A drift of anything but the recipe of a build that has one is refused.
   */
  _agreed_recipe(build: string, lock: PyDict, config: PyDict, agreed: ReadonlyMap<string, string>): void {
    if (!config.has('recipe_file') || [...agreed.keys()].some(name => name !== 'cook-recipe.json')) {
      throw new DeployError('agreed drift names a file the build does not hold to a digest', 'E_LOCK_INVALID');
    }
    const actual = agreed.get('cook-recipe.json')!;
    try {
      inputs.validate(config);
      const pinned = item(config, 'recipe_file'), recipe = item(lock, 'recipe');
      const path = pathlib.joinPath(pathlib.pathStr(pathlib.fspath(build)), 'cook-recipe.json');
      if (eq(actual, subscript(pinned, 'sha256'))) throw new PyValueError('agreed drift of an unchanged file');
      inputs.read_file(path, new Map<string, PyValue>([['path', subscript(pinned, 'path')], ['sha256', actual]]));
      if (!(eq(subscript(recipe, 'sha256'), subscript(pinned, 'sha256')) && eq(subscript(recipe, 'path'), path))) throw new PyValueError('operator recipe provenance mismatch');
    } catch (error) {
      if (!(error instanceof PyValueError)) throw error;
      throw new DeployError('the running build is not its agreed drift', 'E_LOCK_INVALID');
    }
  }

  private prepared(changed: boolean, drift: PyDict | null): PyDict {
    const result = dict({ changed, build_dir: this.build, secret_names: [...this.names], plan: this.plan() });
    if (drift !== null) result.set('agreed_drift', drift);
    return result;
  }

  /**
   * Not in the oracle (src/drift.ts). With an agreed drift: hold the build `current` names to it now, before anything
   * is prepared or activated, and say what was agreed. The drift must name that build, not the requested one; the
   * whole reading of its lock is the one `_activation_plan` makes (`_lock`), with the agreed digests in place of the
   * recorded ones for the files named, so any other difference still refuses. Returns null without a drift.
   */
  _agreed_drift(): PyDict | null {
    if (this.agreed_drift === null) return null;
    const running = inside(this.builds, this.agreed_drift.build);
    if (running === this.build) throw new DeployError('an agreed drift is of the running build, never of the requested one', 'E_LOCK_INVALID');
    if (!pathlib.isSymlink(this.current) || pathlib.resolve(this.current) !== running) throw new DeployError('an agreed drift names a build that current does not name', 'E_LOCK_INVALID');
    const lock = this._lock(running);
    const locked = (file: string): PyValue => {
      if (file === 'cook-recipe.json') return subscript(item(lock, 'recipe'), 'sha256');
      throw new DeployError('agreed drift names a file the build does not hold to a digest', 'E_LOCK_INVALID');
    };
    return dict({
      build: this.agreed_drift.build,
      files: [...this.agreed_drift.files].map(([file, actual]) => dict({ path: file, locked_sha256: locked(file), actual_sha256: actual })),
    });
  }

  /** deploy.py:749-816 */
  prepare(): PyDict {
    this.validate_paths();
    this.preflight_activation();
    this._check_secrets_file();
    this._load_ownership();
    this._check_build_ownership();
    const drift = this._agreed_drift();
    const supplied = this.config.has('recipe_file');
    if (!this.check && !supplied) this._ensure_state();
    const marker = inside(this.build, '.prepared');
    if (pathlib.isFile(marker) && pathlib.readText(marker) === this.request_id) {
      if (!this.check && supplied) this._ensure_state();
      // The secrets model: a stable prepare marks the root for good (the record is never removed).
      if (!this.check && this.stable) this._model_mark();
      // stable_launch: the build id does not cover the option, so a prepared build whose launch files are not this
      // option's (another check argv) gets them again; the old check is never reused.
      const stale = this.stable !== null && !this._launch_files_match(this.build);
      if (stale && !this.check) this._write_launch_files(this.build);
      if (!stale || !this.check) this._activation_plan();
      return this.prepared(stale, drift);
    }
    let payloads: Map<string, Uint8Array>;
    try {
      payloads = inputs.payloads(this.config, this.operator_files);
    } catch (error) {
      if (error instanceof PyValueError) throw new DeployError(error.message);
      throw error;
    }
    if (this.check) return this.prepared(true, drift);
    if (this.config.has('prebuilt_host') !== !!this.materialize) throw new DeployError('missing or unexpected Host materializer');
    if (!this.materialize && !truthy(this.cook_command)) throw new DeployError('configure a pinned cook adapter command');
    if (supplied) this._ensure_state();
    if (pathlib.isSymlink(this.current) && pathlib.resolve(this.current) === this.build) throw new DeployError('refusing to rebuild active directory');
    // stable_launch: the release a launcher's run may still read (`admitted` names it) is never discarded either.
    if (this.stable && this._admitted_release() === this.build) throw new DeployError('refusing to rebuild the admitted release');
    if ([...this.owned.keys()].some(path => path !== this.build && pathlib.isRelativeTo(path, this.build))) {
      throw new DeployError('refusing to rebuild a directory with manifest-owned unit files');
    }
    if (pathio.exists(this.build)) {
      // _check_build_ownership refused unknown directories, even if they contained a plausible .prepared marker.
      // Only our own incomplete, inactive request directory may be recursively discarded.
      // The secrets model: a build holding any secret file is a doubtful tree (files this operation did not create): never
      // discarded, left in place and reported for separate cleanup. Known limit: a file arriving between this scan and
      // the rmtree below is deleted with the tree (docs/kitchen-cli.md, "Known limits").
      if (this._modeled()) {
        const files = releaseSecretFiles(this.build);
        if (files.length) throw new SecretFileRefused('discard', { tree: this.build, files });
      }
      pathio.rmtree(this.build);
    }
    make_directory(this.root);
    make_directory(this.builds);
    make_directory(this.build);
    make_directory(this.state);
    // The secrets model: a stable prepare marks the root for good, before anything of the release is written.
    if (this.stable) this._model_mark();
    this.owned.set(this.build, dict({ kind: 'directory' }));
    this._save_ownership(); // persist ownership before invoking cook
    const recipe = inside(this.build, 'deployment.json');
    atomic_write(recipe, canonical(this.spec));
    if (supplied) this._write_input(pathlib.joinPath(this.build, 'cook-recipe.json'), payloads.get('cook-recipe.json')!, 0o600);
    if (this.materialize) this.materialize(this.build);
    else this.runner(cook_argv(this.cook_command, this.build, this.state_dir), { cwd: this.build, adapter: true });
    const provenance = ['agent_clis', 'agent_binding'].filter(key => this.config.has(key));
    if (provenance.length) {
      // Cook keeps its lock identity; Kitchen adds its selection before marking the build prepared.
      const file = inside(this.build, 'connectome.lock');
      const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      try {
        const info = fs.fstatSync(fd);
        if (!info.isFile() || info.uid !== process.geteuid!() || info.nlink !== 1 || info.size > (8 << 20))
          throw new DeployError('invalid Cook lock for agent selection provenance', 'E_LOCK_INVALID');
        const lock = loads(fs.readFileSync(fd, 'utf8'), { object_pairs_hook: pairs => {
          const data = new Map(pairs);
          if (data.size !== pairs.length) throw new DeployError('duplicate Cook lock field', 'E_LOCK_INVALID');
          return data;
        } });
        if (!isDict(lock) || ['agent_clis', 'agent_binding'].some(key => lock.has(key)))
          throw new DeployError('Cook lock conflicts with agent selection provenance', 'E_LOCK_INVALID');
        for (const key of provenance) lock.set(key, item(this.config, key));
        atomic_write(file, canonical(lock), 0o600);
      } finally { fs.closeSync(fd); }
    }
    // stable_launch: the build's launch files, before it is marked prepared (the launcher refuses a build without them).
    if (this.stable) this._write_launch_files(this.build);
    // Surface safe ownership diagnostics before the secret activation step, and before creating env/current/service state.
    this._activation_plan();
    atomic_write(inside(this.build, '.prepared'), this.request_id);
    return this.prepared(true, drift);
  }

  /** deploy.py:818-821 */
  _config(build: string): PyDict {
    const config = subscript(loads(pathlib.readText(inside(build, 'deployment.json'))), 'config');
    validate_config(config);
    return config as PyDict;
  }

  /** deploy.py:823-855 */
  _units(build: string, lock: PyDict): Map<string, string> {
    const units = dictGet(lock, 'units'); // planned extension: explicit path+digest records
    if (units === null) {
      const launch = dictGet(lock, 'launch', EMPTY);
      if (dictGet(launch, 'kind') !== 'script') throw new DeployError('host script launcher required');
      const script = pathlib.resolve(inside(build, subscript(launch, 'script') as string));
      if (!pathlib.isFile(script)) throw new DeployError('missing launcher');
      // stable_launch: the launcher starts the release's run.sh only, and the unit, installed as a file, names no build.
      if (this.stable && script !== pathlib.joinPath(build, RUN_SCRIPT)) throw new DeployError('stable_launch starts only the build\'s ' + RUN_SCRIPT);
      const name = identifier(dictGet(this._config(build), 'name', 'example'));
      const unit = this.stable ? this._unit_path('connectome-' + name + '.service') : inside(build, 'connectome-' + name + '.service');
      // stable_launch: one text per root, so rendering any release's unit gives the same bytes.
      const body = this.stable ? asDeployError(() => unitText(Deployment._systemd_path(this.launcher)))
        : '[Unit]\nDescription=Connectome agent\n[Service]\nType=simple\nWorkingDirectory='
        + Deployment._systemd_path(item(this._config(build), 'state_dir') as string) + '\nExecStart='
        + Deployment._systemd_path(script) + '\nRestart=on-failure\n[Install]\nWantedBy=default.target\n';
      this.rendered_units.set(unit, body);
      if (this.stable) this.former_artifacts.set(unit, asDeployError(() => formerUnitText(Deployment._systemd_path(this.launcher))));
      return new Map([[pathlib.name(unit), unit]]);
    }
    if (this.stable) return this._stable_lock_unit(build, lock, units);
    const result = new Map<string, string>();
    for (const entry of iterate(units)) {
      const path = pathlib.resolve(inside(build, subscript(entry, 'path') as string));
      const leaf = pathlib.name(path);
      if (!/^[A-Za-z0-9_.@-]+\.service$/u.test(leaf) || result.has(leaf)) throw new DeployError('invalid or duplicate user unit');
      const content = pathlib.readBytes(path);
      if (sha256(content) !== subscript(entry, 'sha256')) throw new DeployError('unit output digest mismatch');
      // Install our own copy, so every installed unit file has exact manifest ownership; cook's original output is not adopted.
      const installed = inside(build, 'managed-units/' + leaf);
      this.rendered_units.set(installed, new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(content));
      result.set(leaf, installed);
    }
    if (!result.size) throw new DeployError('no units to activate');
    return result;
  }

  /**
   * stable_launch with a unit Cook exports (`launch.userUnit`, which the lock reader turns into one `units` record,
   * as Kitchen's builds have it): exactly one unit, its bytes as recorded, and the launch script the
   * build's run.sh. Cook's unit names the build (WorkingDirectory, ExecStart), so it is not installed: its name is kept
   * and the root's stable unit, which names no build, is installed under it, as for the host script launcher.
   */
  _stable_lock_unit(build: string, lock: PyDict, units: PyValue): Map<string, string> {
    const records = iterate(units);
    if (records.length !== 1) throw new DeployError('stable_launch needs exactly one user unit');
    const launch = dictGet(lock, 'launch', EMPTY);
    if (dictGet(launch, 'kind') !== 'script') throw new DeployError('host script launcher required');
    const script = pathlib.resolve(inside(build, subscript(launch, 'script') as string));
    if (script !== pathlib.joinPath(build, RUN_SCRIPT) || !pathlib.isFile(script)) throw new DeployError('stable_launch starts only the build\'s ' + RUN_SCRIPT);
    const record = records[0]!, exported = pathlib.resolve(inside(build, subscript(record, 'path') as string)), leaf = pathlib.name(exported);
    if (!/^[A-Za-z0-9_.@-]+\.service$/u.test(leaf)) throw new DeployError('invalid or duplicate user unit');
    if (sha256(pathlib.readBytes(exported)) !== subscript(record, 'sha256')) throw new DeployError('unit output digest mismatch');
    // The Host starts as Cook's unit starts it (run.sh --headless, not batch mode); a unit that starts it otherwise is refused.
    const args = cookRunArgs(pathlib.readText(exported), build);
    if (args === null) throw new DeployError('stable_launch: the exported unit does not start the build\'s ' + RUN_SCRIPT + ' as Cook does (/bin/bash, ' + COOK_RUN_ARGS.join(' ') + ')');
    const unit = this._unit_path(leaf);
    this.rendered_units.set(unit, asDeployError(() => unitText(Deployment._systemd_path(this.launcher), args)));
    this.former_artifacts.set(unit, asDeployError(() => formerUnitText(Deployment._systemd_path(this.launcher), args)));
    return new Map([[leaf, unit]]);
  }

  /** deploy.py:857-865 */
  static _systemd_path(value: string): string {
    // EnvironmentFile/WorkingDirectory take paths, not shell-quoted words. Refuse specifiers, globs, escapes, whitespace
    // and other ambiguous input instead of attempting directive-dependent escaping.
    if (!isStr(value) || !/^\/[A-Za-z0-9_./:@+-]+$/u.test(value)) {
      throw new DeployError('systemd paths require an absolute literal path without whitespace or special characters', 'E_SYSTEMD_PATH');
    }
    return value;
  }

  /** deploy.py:867-875 */
  _write_input(path: string, content: Uint8Array, mode: number): void {
    this._safe_parent(path);
    if (pathio.exists(path) || pathlib.isSymlink(path)) throw new DeployError('operator input destination already exists');
    make_directory(pathlib.parent(path));
    // Byte mode is essential: no JSON reserialization or newline conversion.
    pathio.writeExclusive(path, content, mode);
  }

  /** deploy.py:877-881 */
  _environment_path(build: string): string { return pathlib.joinPath(build, 'secrets.env'); }

  /** Opt-off only (the oracle's write): a build under the secrets model gets its files from _create_secrets. */
  _write_environment(env_path: string, text: string): void {
    atomic_write(env_path, text);
  }

  /** The secrets model applies to this activation: stable_launch, or a root that has held a stable release. */
  _modeled(): boolean { return this.stable !== null || stableRoot(this.root); }

  /** The secrets model's record: `<root>/state/secrets-model.json`. */
  _model_record(): string { return pathlib.joinPath(this.state, SECRETS_MODEL_RECORD); }

  /** The origins the record holds (empty without a record); an unusable record is a refusal, never repaired. */
  _model_origins(): Map<string, string> {
    try { return readSecretsModel(this._model_record(), process.geteuid!()) ?? new Map(); }
    catch { throw new DeployError('the secrets model record (state/secrets-model.json) is unusable; not repaired'); }
  }

  /** Write the record (agent-owned 0600, durable); `files` replaces its entries. Metadata only: never a value. */
  _model_write(files: ReadonlyMap<string, string>): void {
    if (pathlib.isSymlink(this._model_record())) throw new DeployError('the secrets model record (state/secrets-model.json) is unusable; not repaired');
    const entries = [...files].sort(([a], [b]) => compare(a, b));
    const text = JSON.stringify({ schema: SECRETS_MODEL_SCHEMA, files: Object.fromEntries(entries) }) + '\n';
    // Never write a record its own reader would refuse (readSecretsModel, SECRETS_MODEL_LIMIT bytes at most).
    if (Buffer.byteLength(text, 'utf8') > SECRETS_MODEL_LIMIT) throw new SecretFileRefused('record');
    atomic_write(this._model_record(), text, 0o600, true);
  }

  /** The root has held a stable release (or holds one now): the record exists from here on (it is never removed). */
  _model_mark(): void {
    try { fs.lstatSync(this._model_record()); return; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new DeployError('the secrets model record (state/secrets-model.json) is unusable; not repaired'); }
    this._model_write(new Map());
  }

  /** The secrets model: the files this activation created (open descriptors: their identity), and the directory. */
  _created_files: CreatedFile[] = [];
  _created_directories: CreatedDirectory[] = [];
  /** The secrets model: what the last undo removed, kept and left (null: none ran). */
  secrets_undo: { removed: string[]; kept: string[]; left: string[] } | null = null;

  /**
   * The secrets model, before any change: each of the release's secret files now, against what this activation needs:
   * `env`, and under stable_launch the connector files `names` (its own secret-files) with their `values` (null in
   * check mode, which has none). A file that already holds exactly those bytes (regular, agent-owned, 0600, one link)
   * is left as it is, but only if it is of known origin (the record names it with the identity of the inode
   * the engine created, and it is still that inode, unchanged); an absent one is to be created (SecretPlan); any other
   * (a byte-identical file of unknown origin, an operator's file, one written earlier with other values: a rotation, a
   * link, a directory, an undeclared entry, a directory not agent-owned 0700) is SecretFileRefused('exists'), never
   * overwritten nor deleted. In check mode a well-formed file of known origin counts as holding what is needed (its bytes
   * cannot be compared). Never registers a value.
   */
  _secret_plan(env_path: string, env: string, names: readonly string[] | null, values: ReadonlyMap<string, Buffer> | null): SecretPlan {
    const uid = process.geteuid!(), origins = this._model_origins();
    const absent = (file: string, bytes: Buffer | undefined): boolean => {
      let fd: number;
      try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK | fs.constants.O_NOCTTY); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new SecretFileRefused('exists');
        try { fs.lstatSync(file); } catch (missing) { if ((missing as NodeJS.ErrnoException).code === 'ENOENT') return true; }
        throw new SecretFileRefused('exists');
      }
      try {
        // One descriptor for the origin and the bytes: what is compared is what was identified.
        const info = fs.fstatSync(fd, { bigint: true });
        if (!info.isFile() || info.uid !== BigInt(uid) || info.nlink !== 1n || (info.mode & 0o7777n) !== 0o600n
          || origins.get(file) !== createdIdentity(info)) throw new SecretFileRefused('exists');
        if (bytes !== undefined && !fs.readFileSync(fd).equals(bytes)) throw new SecretFileRefused('exists');
        return false;
      } finally { fs.closeSync(fd); }
    };
    const files: string[] = [];
    if (names !== null) {
      const directory = this._secret_directory();
      let leaves: string[] = [];
      try {
        const info = fs.lstatSync(directory);
        if (!info.isDirectory() || (info.mode & 0o777) !== 0o700 || info.uid !== uid) throw new SecretFileRefused('exists');
        leaves = fs.readdirSync(directory);
      } catch (error) {
        if (error instanceof SecretFileRefused) throw error;
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new SecretFileRefused('exists');
      }
      if (leaves.some(leaf => !names.includes(leaf))) throw new SecretFileRefused('exists');
      for (const name of [...names].sort(compare)) {
        const value = values === null ? undefined : values.get(name) ?? Buffer.alloc(0);
        if (absent(pathlib.joinPath(directory, name), value)) files.push(name);
      }
    }
    return { env: absent(env_path, values === null ? undefined : Buffer.from(env, 'utf8')), files };
  }

  /**
   * The secrets model, the only write: create what the plan names as new files of the engine's own (each linked from a
   * private temporary; a name taken since the plan is SecretFileRefused('exists')), connector files first, secrets.env
   * last. On any failure, what this call created is undone (_undo_secrets) and the failure is thrown.
   */
  _create_secrets(env_path: string, env: string, plan: SecretPlan, values: ReadonlyMap<string, Uint8Array>): void {
    try {
      if (plan.files.length) {
        const directory = this._secret_directory();
        this._safe_parent(pathlib.joinPath(directory, '.path-check'));
        try {
          fs.mkdirSync(directory, 0o700);
          const info = fs.lstatSync(directory, { bigint: true });
          this._created_directories.push({ path: directory, dev: info.dev, ino: info.ino });
          fs.chmodSync(directory, 0o700);
        } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
        const info = fs.lstatSync(directory);
        if (!info.isDirectory() || (info.mode & 0o777) !== 0o700 || info.uid !== process.geteuid!()) throw new SecretFileRefused('exists');
        for (const name of plan.files) {
          const file = pathlib.joinPath(directory, name), value = values.get(name);
          if (value === undefined) throw new DeployError('secret provider must return exactly the declared names');
          this._created_files.push({ path: file, fd: createSecretFile(file, value) });
        }
      }
      if (plan.env) this._created_files.push({ path: env_path, fd: createSecretFile(env_path, env) });
      // The origin of each file created, from the inode the engine holds (not from the name), before any use.
      if (this._created_files.length) {
        const origins = this._model_origins();
        for (const created of this._created_files) origins.set(created.path, createdIdentity(fs.fstatSync(created.fd, { bigint: true })));
        this._model_write(origins);
      }
    } catch (error) {
      try { this._undo_secrets(); } catch { /* the first failure is reported; what is left stays */ }
      // The failure carries what the undo removed, kept and left, so Kitchen reports a directory left in place.
      if (error !== null && typeof error === 'object') Object.assign(error, { secrets_undo: this.secrets_undo });
      throw error;
    }
  }

  /**
   * The secrets model: undo this activation's own secret files, newest first: each goes only while it is still the inode
   * this activation created (removeCreatedFile); anything else at its name is kept and listed. The directory goes only if
   * this activation made it and it is empty. Never touches a file this activation did not create.
   */
  _undo_secrets(): { removed: string[]; kept: string[]; left: string[] } {
    const report = this.secrets_undo ?? { removed: [], kept: [], left: [] };
    this.secrets_undo = report;
    while (this._created_files.length) {
      const created = this._created_files.pop()!;
      try {
        const done = removeCreatedFile(created);
        if (done.status === 'removed') report.removed.push(created.path);
        else if (done.status === 'kept') report.kept.push(done.path);
      } finally { fs.closeSync(created.fd); }
    }
    while (this._created_directories.length) {
      const made = this._created_directories.pop()!;
      // rmdir(2) removes an empty directory only. A doubtful one (it holds a file this activation did not create,
      // or it is no longer the directory made) is never deleted: left as it is and reported for separate cleanup.
      try {
        const info = fs.lstatSync(made.path, { bigint: true });
        if (info.isDirectory() && info.dev === made.dev && info.ino === made.ino) fs.rmdirSync(made.path);
        else report.left.push(made.path);
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') report.left.push(made.path); }
    }
    report.removed.sort(compare); report.kept.sort(compare); report.left.sort(compare);
    return report;
  }

  /** The secrets model: the activation is over; the identities it held are released (the files stay). */
  _release_created(): void {
    for (const created of this._created_files.splice(0)) { try { fs.closeSync(created.fd); } catch { /* closed */ } }
    this._created_directories = [];
  }

  /** deploy.py:883-895 */
  _check_environment_file(name: string, build: string): void {
    const expected = Deployment._systemd_path(this._environment_path(build));
    let result: subprocess.Completed;
    try {
      result = subprocess.run([...this.systemctl, 'show', '-p', 'EnvironmentFiles', '--value', name], { stdout: 'pipe', stderr: 'ignore' });
    } catch (error) {
      if (!(error instanceof PyOSError)) throw error;
      throw new DeployError('cannot inspect unit environment file', 'E_ENVIRONMENT_FILE');
    }
    // stable_launch: the launcher alone reads the release's environment; the manager must read no environment file.
    if (this.stable) {
      if (result.returncode || result.stdout.toString('latin1').trim() !== '') throw new DeployError('stable unit reads an environment file', 'E_ENVIRONMENT_FILE');
      return;
    }
    // systemctl show is the documented machine-readable manager view, not the on-disk text. Require this exact non-optional file in every unit.
    const accepted = new RegExp('(?:^|[ \\t\\n\\r\\v\\f])' + expected.replace(/[^A-Za-z0-9_/]/gu, '\\$&') + ' \\(ignore_errors=no\\)(?:[ \\t\\n\\r\\v\\f]|$)').test(result.stdout.toString('latin1'));
    if (result.returncode || !accepted) throw new DeployError('required unit environment file not accepted', 'E_ENVIRONMENT_FILE');
  }

  /** deploy.py:897-928 */
  _health(units: Map<string, string>, lock: PyDict | null, build: string): void {
    if (this.activation === 'install_only') {
      this._lock(build);
      if (!pathlib.isSymlink(this.current) || pathlib.resolve(this.current) !== build) throw new DeployError('current does not point at installed release');
      for (const name of units.keys()) {
        if (!pathlib.isFile(this._unit_path(name))) throw new DeployError('installed unit file missing');
        this._check_environment_file(name, build);
      }
      this._refuse_active(units.keys());
      let analyze = this.analyze_command;
      if (analyze === null) {
        const executable = which('systemd-analyze');
        analyze = executable ? [executable] : [];
      }
      if (analyze.length && units.size) this.runner([...analyze, '--user', 'verify', ...[...units.keys()].map(name => this._unit_path(name))], { unit_verify: true });
      return;
    }
    for (const name of units.keys()) {
      this.runner([...this.systemctl, 'is-active', '--quiet', name]);
      if (secret_names(this._config(build)).length) this._check_environment_file(name, build);
    }
    // stable_launch: active is not enough; the start that made it active must be this release's, admitted by its check.
    if (this.stable && units.size && !this._admitted(build, this.launch_nonce)) throw new DeployError('stable_launch: the running start was not admitted for this release');
    const health = dictGet(lock, 'health', dictGet(this._config(build), 'health', new Map()));
    const command = dictGet(health, 'command');
    if (truthy(command)) {
      if (!isList(command)) throw new DeployError('health command must be argv');
      this.runner(command as string[], { cwd: build });
    }
  }

  /** deploy.py:930-931 */
  _secret_file_path(env: string): string { return pathlib.joinPath(this._secret_directory(), env); }

  /**
   * Where the secret files of this activation live. stable_launch: in the release, `<build>/secret-files`, so a start
   * of another release never reads them (its secrets.env names its own); otherwise the oracle's shared directory.
   */
  _secret_directory(): string { return pathlib.joinPath(this.stable ? this.build : this.state, 'secret-files'); }

  /** deploy.py:933-939 */
  _secret_file_snapshot(previous: string | null, config: PyDict): [Map<string, Buffer>, Set<string>] {
    const after = iterate(dictGet(config, 'secret_files', [])).map(record => subscript(record, 'env') as string);
    // stable_launch: the files are the candidate release's own, so the names under its authority are its own.
    const old = this.stable ? [] : previous ? iterate(dictGet(this._config(previous), 'secret_files', [])) : [];
    const before = this.stable ? after : old.map(record => subscript(record, 'env') as string);
    // Kitchen: authority over a managed name comes only from the deployed release (`current`, whose build names the
    // file) and from this activation's own writes (_secret_files_written). Nothing else is evidence: not a retired
    // build, not the identity record alone (reusable metadata), not the bytes. See _inspect_secret_files.
    this._secret_files_deployed = new Set(before);
    const prior = new Set(before);
    if (!prior.size && !after.length) return [new Map(), new Set()];
    // As the oracle: only the previous release's names are inspected now; the union is only for the writes that follow.
    // A file already at a candidate-only name is refused, never read nor overwritten (on Kitchen, as kept, first).
    return [this._inspect_secret_files(prior), new Set([...prior, ...after])];
  }

  /** Kitchen: the deployed release's file names, set by _secret_file_snapshot for this activation. */
  _secret_files_deployed: ReadonlySet<string> = new Set();
  /** Kitchen: the names this process wrote in this activation, so its own rollback can replace or delete them. */
  readonly _secret_files_written = new Set<string>();

  /**
   * Kitchen only: the engine's record of the secret files of the deployed release,
   * `<state>/secret-files.identity.json` (agent-owned, 0600, beside the files' directory): each name with the device,
   * inode, change time and size its file had right after the engine wrote it. Names and file identities only: no value,
   * and no build is read. It is a change detector under the deployed release's authority, not proof of ownership on its
   * own: a file created in the same clock tick on a reused inode with the same size can match. Retirement deletes it.
   */
  _secret_identity_path(): string { return pathlib.joinPath(this.stable ? this.build : this.state, 'secret-files.identity.json'); }

  static _secret_file_identity(file: string): string { return secretFileIdentity(file); }

  _secret_identities(): Map<string, string> {
    try { return readSecretIdentities(this._secret_identity_path(), process.geteuid!()); }
    catch { throw new DeployError('the secret file identity record is unusable; not repaired'); }
  }

  _write_secret_identities(identities: ReadonlyMap<string, string>): void {
    const record = this._secret_identity_path();
    if (!identities.size) {
      if (pathio.exists(record)) { pathio.unlink(record); syncDirectory(this.state); }
      return;
    }
    const files = Object.fromEntries([...identities].sort(([a], [b]) => compare(a, b)));
    atomic_write(record, JSON.stringify({ schema: SECRET_IDENTITY_SCHEMA, files }) + '\n', 0o600, true);
  }

  /** deploy.py:941-957 */
  _inspect_secret_files(allowed: ReadonlySet<string>): Map<string, Buffer> {
    const directory = this._secret_directory();
    this._safe_parent(pathlib.joinPath(directory, '.path-check'));
    if (!pathio.exists(directory)) return new Map();
    let info = this.host.lstat(directory);
    if (!isDirectory(info) || permissions(info) !== 0o700 || info.uid !== process.geteuid!()) {
      throw new DeployError('secret file directory must be agent-owned mode 0700; not repaired');
    }
    const identities = this.kitchen_secrets ? this._secret_identities() : null;
    const result = new Map<string, Buffer>();
    for (const name of pathio.listdir(directory)) {
      const path = pathlib.joinPath(directory, name);
      // Kitchen: a file is the engine's only under the deployed release's authority or this activation's own write,
      // and only if it is still the file recorded then; checked before anything of it is read. Any other file (one
      // remove kept, an operator's, a crash's leftover) is refused and left as it is, never adopted or overwritten.
      if (identities !== null) {
        if (!this._secret_files_deployed.has(name) && !this._secret_files_written.has(name)) throw new SecretFileRefused('kept');
        let same = false;
        try { same = identities.get(name) === Deployment._secret_file_identity(path); } catch { /* not proven */ }
        if (!same) throw new SecretFileRefused('changed');
      }
      info = this.host.lstat(path);
      if (!allowed.has(name) || !isRegular(info) || permissions(info) !== 0o600 || info.uid !== process.geteuid!()) {
        throw new DeployError('secret file must be declared, regular and agent-owned mode 0600; not repaired');
      }
      try {
        const opened = openSecretFile(path, process.geteuid!(), 0o600);
        if (!opened) throw new Error();
        result.set(name, opened.bytes);
      } catch { throw new DeployError('secret file must be declared, regular and agent-owned mode 0600; not repaired'); }
    }
    return result;
  }

  /** deploy.py:959-969 */
  _set_secret_files(content: ReadonlyMap<string, Uint8Array>, allowed: ReadonlySet<string>): void {
    const existing = this._inspect_secret_files(allowed);
    const directory = this._secret_directory();
    // Kitchen: the identity record follows each change, so this activation's rollback finds every file it wrote proven.
    const identities = this.kitchen_secrets ? new Map([...this._secret_identities()].filter(([name]) => existing.has(name))) : null;
    if (content.size) make_directory(directory);
    for (const env of existing.keys()) if (!content.has(env)) {
      pathio.unlink(this._secret_file_path(env));
      if (identities?.delete(env)) this._write_secret_identities(identities);
    }
    for (const [env, value] of content) {
      atomic_write(this._secret_file_path(env), value);
      if (identities) {
        this._secret_files_written.add(env);
        identities.set(env, Deployment._secret_file_identity(this._secret_file_path(env)));
        this._write_secret_identities(identities);
      }
    }
    if (identities && !identities.size) this._write_secret_identities(identities);
    if (pathio.exists(directory) && !pathio.listdir(directory).length) pathio.rmdir(directory);
  }

  /** deploy.py:971-976 */
  _unit_path(name: string): string {
    if (!isStr(name) || !/^[A-Za-z0-9_.@-]+\.service$/u.test(name)) throw new DeployError('invalid user unit');
    // Unit links intentionally point outside unit_dir; contain their parents, and check the leaf's ownership separately before replacing/removing it.
    return pathlib.joinPath(this.unit_dir, name);
  }

  /** deploy.py:978-983 */
  _dropin(name: string): string {
    this._unit_path(name);
    const directory = pathlib.joinPath(this.unit_dir, name + '.d');
    if (pathlib.isSymlink(directory)) throw new DeployError('refusing symlinked drop-in directory (aliased parent or escape)');
    return pathlib.joinPath(directory, '90-connectome-env.conf');
  }

  /** deploy.py:985-991 */
  static _file_record(content: string): PyDict { return dict({ kind: 'file', sha256: sha256(content) }); }
  static _link_record(target: string): PyDict { return dict({ kind: 'link', target }); }

  /** deploy.py:993-998 */
  _safe_parent(path: string): void {
    const parent = pathlib.parent(path);
    if (pathlib.resolve(parent) !== parent) throw new DeployError('refusing symlinked artifact parent directory');
    if (pathio.parents(path).some(ancestor => pathio.exists(ancestor) && !pathio.isDir(ancestor))) throw new DeployError('refusing non-directory artifact parent');
    check_ancestors(path, this.host);
  }

  /** deploy.py:1000-1007 */
  _matches(path: string, record: PyDict): boolean {
    this._safe_parent(path);
    const kind = item(record, 'kind');
    if (kind === 'directory') return pathio.exists(path) && isDirectory(this.host.lstat(path));
    if (kind === 'link') return pathlib.isSymlink(path) && pathio.readlink(path) === item(record, 'target');
    return pathio.exists(path) && isRegular(this.host.lstat(path)) && sha256(pathlib.readBytes(path)) === item(record, 'sha256');
  }

  /** deploy.py:1009-1040 */
  _load_ownership(): void {
    this._read_ownership();
    this._verify_ownership();
  }

  _read_ownership(): void {
    this.owned = new Map();
    if (pathlib.isSymlink(this.manifest_path)) throw new DeployError('refusing symlinked ownership manifest');
    if (!pathio.exists(this.manifest_path)) return;
    if (!isRegular(this.host.lstat(this.manifest_path))) throw new DeployError('invalid ownership manifest; regular file required');
    try {
      const data = loads(pathlib.readText(this.manifest_path));
      if (!isDict(data) || data.size !== 2 || !data.has('version') || !data.has('entries')
        || !eq(item(data, 'version'), loads('1')) || !isList(item(data, 'entries'))) throw new PyValueError();
      for (const entry of item(data, 'entries') as PyValue[]) {
        if (!isDict(entry)) throw new PyValueError();
        const raw = item(entry, 'path');
        if (!isStr(raw)) throw new PyTypeError('expected str, bytes or os.PathLike object');
        const path = pathlib.pathStr(raw);
        const record: PyDict = new Map([...entry].filter(([key]) => key !== 'path'));
        const kind = record.get('kind');
        const hex = (value: PyValue | undefined): boolean => {
          if (!isStr(value)) throw new PyTypeError('expected string or bytes-like object');
          return /^[a-f0-9]{64}$/u.test(value);
        };
        const valid = (record.size === 2 && record.has('target') && kind === 'link' && isStr(record.get('target')))
          || (record.size === 2 && record.has('sha256') && kind === 'file' && hex(record.get('sha256')))
          || (record.size === 1 && kind === 'directory' && pathlib.parent(path) === this.builds && /^[a-f0-9]{64}$/u.test(pathlib.name(path)));
        if (!valid || !pathlib.isAbsolute(path) || path !== pathlib.abspath(path) || this.owned.has(path)
          || !(path === this.current || pathlib.isRelativeTo(path, this.builds) || pathlib.isRelativeTo(path, this.unit_dir)
            || (path === this.launcher && kind === 'file'))) throw new PyValueError();
        this.owned.set(path, record);
      }
    } catch (error) {
      if (error instanceof DeployError) throw error;
      if (error instanceof PyValueError || error instanceof PyTypeError || error instanceof PyKeyError) {
        throw new DeployError('invalid ownership manifest; operator recovery required');
      }
      throw error;
    }
  }

  /** deploy.py:1042-1044 */
  _check_build_ownership(): void {
    const record = this.owned.get(this.build);
    if (pathio.exists(this.build) && !(record !== undefined && eq(record, dict({ kind: 'directory' })))) {
      throw new DeployError('refusing unmanaged build directory; no matching ownership manifest entry');
    }
  }

  /** deploy.py:1046-1050 */
  _missing_unit_link(path: string, record: PyDict): boolean {
    // systemctl disable removes unit/enablement symlinks. Recreate only recorded, absent unit-dir links; never adopt a replacement or a file.
    return item(record, 'kind') === 'link' && pathlib.isRelativeTo(path, this.unit_dir)
      && pathlib.name(path).endsWith('.service') && !pathio.exists(path) && !pathlib.isSymlink(path);
  }

  /** deploy.py:1052-1055 */
  _verify_ownership(): void {
    for (const [path, record] of this.owned) {
      if (!this._matches(path, record) && !this._missing_unit_link(path, record)) {
        throw new DeployError('refusing unmanaged, modified or missing artifact; ownership mismatch');
      }
    }
  }

  /** deploy.py:1057-1059 */
  _save_ownership(durable = false): void {
    const entries = [...this.owned].sort(([a], [b]) => comparePaths(a, b)).map(([path, record]) => new Map<string, PyValue>([['path', path], ...record]));
    atomic_write(this.manifest_path, canonical(dict({ version: loads('1'), entries })), 0o600, durable);
  }

  /**
   * Before a rollback is reported restored: the ownership record on disk is the one held for the files now. A save that
   * failed after its file was written (_put) leaves the record on disk behind that file, and a later put of the same
   * bytes is a no-op that saves nothing. Saved durably, then read back: the persisted record must equal the one held,
   * and every entry must match its file. Anything else throws: the restore is not confirmed.
   */
  _persist_ownership(): void {
    const held = this.owned;
    let read: Map<string, PyDict>;
    try {
      this._save_ownership(true);
      this._read_ownership();
      read = this.owned;
    } finally { this.owned = held; }
    if (read.size !== held.size || [...held].some(([path, record]) => { const persisted = read.get(path); return persisted === undefined || !eq(persisted, record); }))
      throw new DeployError('the ownership record read back is not the one held; operator recovery required');
    this._verify_ownership();
  }

  private owns(path: string, record: PyDict): boolean {
    const held = this.owned.get(path);
    return held !== undefined && eq(held, record) && this._matches(path, record);
  }

  /** deploy.py:1061-1071 */
  _put(path: string, record: PyDict, content: string | null = null): void {
    // Callers preflight the entire transaction before the first mutation.
    this._preflight(new Map([[path, [record, content]]]));
    if (this.owns(path, record)) return;
    if (item(record, 'kind') === 'link') link(path, item(record, 'target') as string);
    else {
      if (content === null) throw new PyTypeError("write() argument must be str, not None");
      atomic_write(path, content, this.rendered_units.has(path) ? 0o644 : path === this.launcher ? 0o700 : 0o600);
    }
    this.owned.set(path, record);
    this._save_ownership();
  }

  /** deploy.py:1073-1083 */
  _remove(path: string, afterUnlink?: () => void): void {
    const record = this.owned.get(path);
    if (record === undefined) throw new DeployError('refusing to remove unmanaged or modified artifact');
    if (this._missing_unit_link(path, record)) { /* already gone */ }
    else if (this._matches(path, record)) { pathio.unlink(path); afterUnlink?.(); }
    else throw new DeployError('refusing to remove unmanaged or modified artifact');
    this.owned.delete(path);
    this._save_ownership(afterUnlink !== undefined);
  }

  /** deploy.py:1085-1121 */
  _enable_links(name: string, source: string): Artifacts {
    // Do not let `systemctl enable` implicitly replace untracked links. Support a small explicit Install subset, with no specifier expansion.
    const body = this.rendered_units.get(source) ?? pathlib.readText(source);
    let section: string | null = null;
    const settings = new Map<string, string[]>();
    const result: Artifacts = new Map();
    for (const raw of splitlines(body)) {
      const line = strip(raw);
      if (!line || line.startsWith('#') || line.startsWith(';')) continue;
      if (line.startsWith('[') && line.endsWith(']')) { section = line; continue; }
      if (section !== '[Install]') continue;
      const cut = line.indexOf('=');
      const key = strip(cut < 0 ? line : line.slice(0, cut)), value = cut < 0 ? '' : line.slice(cut + 1);
      if (cut < 0 || !['WantedBy', 'RequiredBy', 'Alias'].includes(key)) throw new DeployError('unsupported unit Install directive; use explicit target links');
      if (!strip(value)) settings.set(key, []);
      else settings.set(key, [...(settings.get(key) ?? []), ...words(value)]);
    }
    for (const [key, targets] of settings) {
      for (const target of targets) {
        if (!/^[A-Za-z0-9_@-]+\.(?:target|service)$/u.test(target)) throw new DeployError('unsupported unit Install target or alias');
        const path = key === 'Alias' ? this._unit_path(target)
          : pathlib.joinPath(pathlib.joinPath(this.unit_dir, target + (key === 'WantedBy' ? '.wants' : '.requires')), name);
        result.set(path, [Deployment._link_record(source), null]);
      }
    }
    return result;
  }

  /** deploy.py:1123-1148 */
  _artifacts(units: ReadonlyMap<string, string>, build: string): Artifacts {
    const result: Artifacts = new Map();
    const same = (a: Artifact, b: Artifact): boolean => eq(a[0], b[0]) && a[1] === b[1];
    for (const [name, source] of units) {
      const enable_links = this._enable_links(name, source);
      const additions: Artifacts = this.activation === 'start' ? enable_links : new Map();
      const rendered = this.rendered_units.get(source);
      if (rendered !== undefined) additions.set(source, [Deployment._file_record(rendered), rendered]);
      // stable_launch: the unit file itself is the source (installed once, no link to a build).
      if (!this.stable) additions.set(this._unit_path(name), [Deployment._link_record(source), null]);
      const config = this._config(build), codexHome = config.get('codex_home');
      const provider = codexHome === undefined ? '' : '\nEnvironment=CODEX_HOME=' + Deployment._systemd_path(codexHome as string)
        + (codexCli(config) === undefined ? '' : '\nEnvironment=CODEX_BINARY=' + Deployment._systemd_path(codexCli(config)!));
      const body = '[Service]\nEnvironment=DATA_DIR=' + Deployment._systemd_path(item(config, 'state_dir') as string)
        + provider + '\nEnvironmentFile=' + Deployment._systemd_path(this._environment_path(build)) + '\n';
      // stable_launch: no drop-in. Its values are the release's; the launcher takes them from the release it resolved.
      if (!this.stable) additions.set(this._dropin(name), [Deployment._file_record(body), body]);
      for (const [path, artifact] of additions) {
        const present = result.get(path);
        if (present !== undefined && !same(present, artifact)) throw new DeployError('conflicting unit installation paths');
        result.set(path, artifact);
      }
    }
    if (this.stable) {
      const text = asDeployError(() => launcherText(Deployment._systemd_path(this.root)));
      result.set(this.launcher, [Deployment._file_record(text), text]);
      this.former_artifacts.set(this.launcher, asDeployError(() => formerLauncherText(Deployment._systemd_path(this.root))));
    }
    return result;
  }

  /** deploy.py:1150-1156 */
  _preflight(artifacts: Artifacts): void {
    base_path(this.unit_dir, this.host);
    this._verify_ownership();
    for (const path of artifacts.keys()) {
      this._safe_parent(path);
      if (!this.owned.has(path) && (pathio.exists(path) || pathlib.isSymlink(path))) {
        throw new DeployError('refusing unmanaged artifact; no matching ownership manifest entry');
      }
    }
  }

  /**
   * deploy.py:1158-1186. `old_build`: the build `old_units` were installed from (the previous release on the way forward,
   * the candidate on the way back), the one whose unit a stop of an old unit must show loaded (_recovery_stop).
   */
  _install(units: ReadonlyMap<string, string>, old_units: ReadonlyMap<string, string>, build: string, planned?: Artifacts,
    service: 'restart' | 'start' | 'none' = 'restart', afterReload?: () => void, old_build: string = build): void {
    // Exclusivity guards starting a unit, not restoring the files of a unit that will stay stopped.
    if (this.activation === 'start' && service !== 'none') this._exclusive_status(true);
    const artifacts = planned ?? this._artifacts(units, build);
    this._preflight(artifacts);
    // stable_launch: the unit is written once; with nothing to write or remove, an update reloads nothing.
    const reload = !this.stable || [...artifacts].some(([path, [record]]) => !this.owns(path, record))
      || [...this.owned.keys()].some(path => pathlib.isRelativeTo(path, this.unit_dir) && !artifacts.has(path));
    for (const [name, source] of old_units) {
      if (units.has(name)) continue;
      // Disable by deleting only our recorded enable links below; systemctl disable may delete additional, unowned aliases.
      if (!this.owned.has(this._unit_path(name)) || this.activation !== 'start') continue;
      // The file on disk owned proves nothing about what the manager loaded under the name since, so the unit is proven
      // right before the stop (_recovery_stop). stable_launch: a unit rename is refused, so this stop is only ever a
      // rollback's (a first install taken back, after the recovery's own stop and its removal of current); the stable
      // unit file is one per root: neither the source nor the build enters the proof. The build-bound unit (a declared
      // divergence from the oracle, which stops unproven here): a first install taken back (its only stop), a rollback
      // that retires the candidate's renamed unit, or an activation that retires the previous release's: the link to
      // that source, its drop-in and that build's environment file. Not proven: no stop; a failed recovery (on the way
      // forward, a failed activation, rolled back).
      this._recovery_stop(name, source, this.stable ? this.build : old_build);
    }
    // Remove only exact manifest-owned unit-dir artifacts, including enable links. Generated unit files in old builds remain tracked and retained.
    for (const path of [...this.owned.keys()]) {
      if (pathlib.isRelativeTo(path, this.unit_dir) && !artifacts.has(path)) {
        this._remove(path);
        const parent = pathlib.parent(path);
        if (parent !== this.unit_dir && pathio.exists(parent) && !pathio.listdir(parent).length) pathio.rmdir(parent);
      }
    }
    if (artifacts.size) make_directory(this.unit_dir);
    for (const [path, [record, content]] of artifacts) this._put(path, record, content);
    if (reload) this.runner([...this.systemctl, 'daemon-reload']);
    afterReload?.();
    if (this.activation === 'start' && service !== 'none') {
      this._exclusive_status(true);
      // stable_launch: never a start (a no-op on a unit another start made active); a restart through the check, bound
      // to a fresh nonce written after every change of this activation. The hold (a rollback's, or one a crash left) is
      // replaced by one armed for that nonce: this start's check takes it (a plain hold) before it runs anything. Armed
      // is not issued: only a restart sent (or whose call failed with its outcome unknown) counts (_dispatch).
      if (this.stable && units.size) {
        service = 'restart';
        // A run that the manager is bringing by itself would take what is armed here for this start: it is ended first.
        for (const [name, source] of units) {
          const shown = this._loaded_unit_state(name);
          if (shown !== null && isComing(shown)) this._recovery_stop(name, source, this.build);
        }
        this._new_nonce();
      }
      for (const name of units.keys()) {
        if (this.stable) this._dispatch([...this.systemctl, service, name]);
        else this.runner([...this.systemctl, service, name]);
      }
    }
  }

  /** deploy.py:1188-1215 */
  _activation_plan(): ActivationPlan {
    const lock = this._lock();
    // The legacy bridge trusts host-installed servers as root-maintained files.
    if (truthy(dictGet(lock, 'external')) || truthy(dictGet(this.config, 'external_data_args'))) {
      let recipe: PyValue;
      try {
        recipe = loads(pathlib.readText(inside(this.build, 'cook-recipe.json')));
      } catch (error) {
        if (error instanceof PyOSError || error instanceof PyValueError) throw new DeployError('external servers require the installed recipe', 'E_LOCK_INVALID');
        throw error;
      }
      const data_args = dictGet(this.config, 'external_data_args', []);
      const kind = (name: PyValue, path: string): PyValue => {
        let found: PyValue | undefined;
        for (const entry of iterate(data_args)) if (eq(subscript(entry, 'server'), name) && subscript(entry, 'path') === path) found = subscript(entry, 'kind');
        if (found === undefined) throw new PyKeyError(path);
        return found;
      };
      for (const [name, path, arg, private_data] of external_paths(lock, recipe, data_args, this.host)) {
        if (private_data) check_external_data_arg(name, path, null, null, kind(name, path), this.host);
        else check_external_command(name, path, arg, null, this.host);
      }
      try { verifyStandaloneRuntime(this.build, recipe, standaloneNames(this.config), lock); }
      catch { throw new DeployError('invalid standalone runtime recipe output', 'E_LOCK_INVALID'); }
    }
    const units = this._units(this.build, lock);
    const previous = pathlib.isSymlink(this.current) ? pathlib.resolve(this.current) : null;
    const previous_lock = previous ? this._lock(previous) : null;
    const previous_units = previous ? this._units(previous, previous_lock!) : new Map<string, string>();
    if (this.activation === 'install_only' && !this.check) this._refuse_active([...units.keys(), ...previous_units.keys()]);
    if (this.stable) this._stable_preflight(units, previous, previous_units);
    const artifacts = this._artifacts(units, this.build);
    // Include current and generated units before env/pointer/service changes.
    this._preflight(new Map([...artifacts, [this.current, [Deployment._link_record(this.build), null]]]));
    return [lock, units, previous, previous_lock, previous_units, artifacts];
  }

  /**
   * stable_launch, before any change: the candidate holds this option's launch files, and the way back is a pointer. A
   * unit still bound to a build (a link into it), or a previous release without launch files, needs a one-time
   * migration, which the engine does not do (the operator removes the deployment first). A unit rename is refused: a rollback holds and stops
   * the candidate's unit only, so a start of the old name could race it.
   */
  _stable_preflight(units: ReadonlyMap<string, string>, previous: string | null, previous_units: ReadonlyMap<string, string>): void {
    if (!this._launch_files_match(this.build))
      throw new DeployError('stable_launch: the build\'s launch files are missing or not this option\'s (another check argv); prepare it again with this stable_launch');
    const installed = [...this.owned.keys()].filter(path => pathlib.parent(path) === this.unit_dir)
      .map(path => pathlib.name(path)).filter(name => name.endsWith('.service'));
    if ([...previous_units.keys(), ...installed].some(name => !units.has(name)))
      throw new DeployError('stable_launch: the unit name would change (the configured name differs from the deployed unit\'s); a rename is refused while stable_launch is on');
    for (const name of units.keys()) {
      const held = this.owned.get(this._unit_path(name));
      if (held !== undefined && item(held, 'kind') !== 'file')
        throw new DeployError('stable_launch: the installed unit is bound to a build; migrate it first (not done by the engine)');
    }
    if (previous !== null && previous !== this.build && !this._launchable(previous))
      throw new DeployError('stable_launch: the deployed release has no launch files, so it is no rollback target; migrate it first (not done by the engine)');
  }

  /** stable_launch: the launch files of a build under this option, from the build's own configuration. */
  _launch_files(build: string): { check: string; digest: string; env: string } {
    const config = this._config(build), values = new Map<typeof LAUNCH_NAMES[number], string>([['DATA_DIR', Deployment._systemd_path(item(config, 'state_dir') as string)]]);
    const codexHome = config.get('codex_home');
    if (codexHome !== undefined) values.set('CODEX_HOME', Deployment._systemd_path(codexHome as string));
    if (codexHome !== undefined && codexCli(config) !== undefined) values.set('CODEX_BINARY', Deployment._systemd_path(codexCli(config)!));
    const check = asDeployError(() => checkText(this.stable!, build));
    return { check, digest: sha256(check), env: asDeployError(() => launchEnvText(values)) };
  }

  /**
   * The check revision as prepare writes it: `<build>/checks/<digest>`, 0500, created once (a link from a private
   * temporary, so the name never shows partial bytes) and never rewritten. An existing revision is only verified; one
   * whose bytes or mode differ is refused, not repaired. Then the pointer `check.sha256` names it, and launch.env.
   */
  _write_launch_files(build: string): void {
    const { check, digest, env } = this._launch_files(build), directory = pathlib.joinPath(build, LAUNCH_CHECKS);
    make_directory(directory);
    const held = this.host.lstat(directory);
    if (!isDirectory(held) || held.uid !== process.geteuid!() || permissions(held) !== 0o700)
      throw new DeployError('stable_launch: the build\'s check revisions are not a private directory');
    const revision = pathlib.joinPath(directory, digest);
    if (!this._revision_holds(revision, check)) {
      if (pathlib.isSymlink(revision) || pathio.exists(revision))
        throw new DeployError('stable_launch: a check revision of this build was changed; it is never rewritten (prepare a fresh build)');
      const temporary = pathio.mkstemp(directory, '.write-');
      let fd: number | null = temporary.fd;
      try {
        fs.fchmodSync(fd, CHECK_MODE);
        fs.writeFileSync(fd, check);
        fs.fsyncSync(fd);
        fs.closeSync(fd); fd = null;
        try { fs.linkSync(temporary.path, revision); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
      } finally {
        if (fd !== null) fs.closeSync(fd);
        if (pathio.osPathExists(temporary.path)) pathio.unlink(temporary.path);
      }
      // A concurrent prepare may have made the same name first: it holds these bytes, or the build is refused.
      if (!this._revision_holds(revision, check)) throw new DeployError('stable_launch: a check revision of this build was changed; it is never rewritten (prepare a fresh build)');
      syncDirectory(directory);
    }
    atomic_write(inside(build, LAUNCH_CHECK), digest + '\n', 0o600, true);
    atomic_write(inside(build, LAUNCH_ENV), env, 0o600);
  }

  /** A check revision: a regular agent-owned file, 0500, with exactly these bytes (so its name is its digest). */
  _revision_holds(revision: string, check: string): boolean {
    try {
      const info = this.host.lstat(revision);
      return isRegular(info) && info.uid === process.geteuid!() && permissions(info) === CHECK_MODE
        && fs.readFileSync(revision, 'utf8') === check;
    } catch { return false; }
  }

  /** Each launch file of the build is a regular agent-owned file with exactly this option's bytes and mode. */
  _launch_files_match(build: string): boolean {
    const { check, digest, env } = this._launch_files(build);
    try {
      for (const [leaf, text] of [[LAUNCH_CHECK, digest + '\n'], [LAUNCH_ENV, env]]) {
        const file = pathlib.joinPath(build, leaf!), info = this.host.lstat(file);
        if (!isRegular(info) || info.uid !== process.geteuid!() || permissions(info) !== 0o600 || fs.readFileSync(file, 'utf8') !== text) return false;
      }
    } catch { return false; }
    return this._check_revision(build) === digest && this._revision_holds(pathlib.joinPath(pathlib.joinPath(build, LAUNCH_CHECKS), digest), check);
  }

  /**
   * The digest of the check revision the build names (whatever option wrote it), if the pointer is a regular agent-owned
   * 0600 file naming a revision that is a regular agent-owned 0500 file whose bytes have that digest; else null.
   */
  _check_revision(build: string): string | null {
    try {
      const pointer = pathlib.joinPath(build, LAUNCH_CHECK), info = this.host.lstat(pointer);
      if (!isRegular(info) || info.uid !== process.geteuid!() || permissions(info) !== 0o600) return null;
      const named = /^([0-9a-f]{64})\n$/u.exec(fs.readFileSync(pointer, 'utf8'))?.[1];
      if (named === undefined) return null;
      const directory = pathlib.joinPath(build, LAUNCH_CHECKS), revision = pathlib.joinPath(directory, named), held = this.host.lstat(revision);
      const parent = this.host.lstat(directory);
      if (!isDirectory(parent) || parent.uid !== process.geteuid!()) return null;
      if (!isRegular(held) || held.uid !== process.geteuid!() || permissions(held) !== CHECK_MODE) return null;
      return sha256(fs.readFileSync(revision)) === named ? named : null;
    } catch { return null; }
  }

  /** A release the launcher would start: its launch files are regular, agent-owned files (of whatever option). */
  _launchable(build: string): boolean {
    if (this._check_revision(build) === null) return false;
    try {
      const info = this.host.lstat(pathlib.joinPath(build, LAUNCH_ENV));
      return isRegular(info) && info.uid === process.geteuid!() && permissions(info) === 0o600;
    } catch { return false; }
  }

  /** stable_launch: whether a launch check admitted this release (run.sh may have started) since its marker was removed. */
  _launched(build: string): boolean {
    const marker = pathlib.joinPath(build, LAUNCHED);
    return pathlib.isSymlink(marker) || pathio.exists(marker);
  }

  /** stable_launch: whether the latest launch check of this release refused it (a later check removes the marker). */
  _refused(build: string): boolean {
    const marker = pathlib.joinPath(build, REFUSED);
    return pathlib.isSymlink(marker) || pathio.exists(marker);
  }

  /** stable_launch: whether a launch check of this release began since its marker was removed (it may have no verdict). */
  _checking(build: string): boolean {
    const marker = pathlib.joinPath(build, CHECKING);
    return pathlib.isSymlink(marker) || pathio.exists(marker);
  }

  /** stable_launch: from here, the markers say what a check decided about this release during this activation. */
  _clear_markers(build: string): void {
    for (const leaf of [LAUNCHED, REFUSED, CHECKING]) pathio.unlinkMissingOk(pathlib.joinPath(build, leaf));
  }

  /**
   * The release `<root>/admitted` names (its first line), whatever check wrote it, or null when there is no such regular
   * agent-owned record. A launcher's `run` starts exactly that release, so it is the release a start may still use.
   */
  _admitted_release(): string | null {
    try {
      const record = this.host.lstat(this.admitted);
      if (!isRegular(record) || record.uid !== process.geteuid!()) return null;
      const first = fs.readFileSync(this.admitted, 'utf8').split('\n')[0]!;
      return pathlib.isAbsolute(first) ? first : null;
    } catch { return null; }
  }

  /** stable_launch, after the hold and before the stop: the manager's view of the units' state and main process. */
  _seen_process(units: ReadonlyMap<string, string>): LaunchReconciled['process'] {
    let seen: LaunchReconciled['process'] = null;
    for (const name of units.keys()) {
      const view = showUnitProperties(this.systemctl, name, ['ActiveState', 'SubState', 'MainPID']);
      if (view === null || !/^(?:0|[1-9][0-9]{0,9})$/u.test(view.MainPID)) return null;
      // A main process anywhere counts (stable_launch has one unit; a running one is never hidden by a later one).
      if (seen === null || seen.main_pid === '0') seen = { active_state: view.ActiveState, main_pid: view.MainPID };
    }
    return seen;
  }

  /**
   * stable_launch, after the hold and the stop: what the engine reads back before it decides anything about a failed
   * activation that issued a start. The process seen before the stop must be gone (a bounded wait, as _stop_candidate),
   * and the unit shown stopped must be this root's: loaded from its unit file, or not loaded at all. The state of a
   * same-name unit from another fragment proves nothing about the candidate's: not shown stopped.
   */
  _reconcile(build: string, units: ReadonlyMap<string, string>, seen: LaunchReconciled['process']): LaunchReconciled {
    let release: string | null = null, matches = false, now: string | null = null;
    try { now = fs.readFileSync(this.admitted, 'utf8'); } catch { /* no record */ }
    if (now !== null) {
      const lines = now.split('\n');
      if (lines.length === 4 && lines[3] === '') { release = lines[0]!; matches = this.launch_nonce !== null && lines[2] === this.launch_nonce; }
    }
    const stopped = () => [...units.keys()].every(name => {
      const view = showUnitProperties(this.systemctl, name, ['ActiveState', 'SubState', 'MainPID', 'LoadState', 'FragmentPath']);
      return view !== null && isStopped(view)
        && (view.FragmentPath === this._unit_path(name) || (view.LoadState === 'not-found' && view.FragmentPath === ''));
    }) && (seen === null || pidGone(seen.main_pid));
    let unit_stopped = stopped();
    for (const until = performance.now() + 2000; !unit_stopped && performance.now() < until; unit_stopped = stopped())
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    return { nonce: this.dispatched_nonce, admitted_release: release, admitted_nonce_matches: matches,
      admitted_changed: now !== this._admitted_at_nonce, launched: this._launched(build), refused: this._refused(build),
      checking: this._checking(build), process: seen, unit_stopped };
  }

  /**
   * stable_launch: the decision on a failed activation that issued a start, or during which another start began a check
   * of the candidate, from its reconciliation alone (the unit shown stopped). Something may
   * have launched (the candidate's `.launched`, an admission carrying this activation's nonce, whichever release it
   * names, a main process, or a manager that did not answer): ROLLBACK_REFUSED. Else the candidate's latest check
   * refused it: CHECK_REFUSED. Else a check began (the candidate's `.checking`, or `admitted` changed since the nonce) with no
   * verdict: CHECK_UNDECIDED. Only with none of these (the start failed before any check began) is it null: the
   * previous release may be restored and restarted.
   */
  static _launch_decision(found: LaunchReconciled): string | null {
    if (found.launched || found.admitted_nonce_matches || found.process === null || found.process.main_pid !== '0') return ROLLBACK_REFUSED;
    if (found.refused) return CHECK_REFUSED;
    if (found.checking || found.admitted_changed) return CHECK_UNDECIDED;
    return null;
  }

  /**
   * stable_launch: the releases other than `build` whose check began since this activation's nonce: the launcher marks
   * the release it resolved `.checking` before it runs that check. A marker written in the nonce's clock tick counts.
   * Null when that cannot be read.
   */
  _other_checks(build: string): string[] | null {
    if (this._nonce_mtime === null) return null;
    try {
      const out: string[] = [];
      for (const id of fs.readdirSync(this.builds).sort()) {
        const other = pathlib.joinPath(this.builds, id);
        if (other === build) continue;
        for (const leaf of [CHECKING, LAUNCHED, REFUSED]) {
          let info: fs.BigIntStats;
          try { info = fs.lstatSync(pathlib.joinPath(other, leaf), { bigint: true }); }
          catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
          if (info.mtimeNs >= this._nonce_mtime || info.ctimeNs >= this._nonce_mtime) { out.push(other); break; }
        }
      }
      return out;
    } catch { return null; }
  }

  /**
   * stable_launch, a failed fresh restart of the active release: the facts, read before anything is changed and without
   * a stop (FreshReconciled). Only `uncertain` changes anything: the hold, so that nothing starts automatically.
   */
  _reconcile_fresh(build: string, units: ReadonlyMap<string, string>): LaunchReconciled {
    const before = this._seen_process(units);
    let release: string | null = null, matches = false, now: string | null = null;
    try { now = fs.readFileSync(this.admitted, 'utf8'); } catch { /* no record */ }
    if (now !== null) {
      const lines = now.split('\n');
      if (lines.length === 4 && lines[3] === '') { release = lines[0]!; matches = this.launch_nonce !== null && lines[2] === this.launch_nonce; }
    }
    const launched = this._launched(build), refused = this._refused(build), checking = this._checking(build);
    let pointer: string | null = null;
    try { pointer = fs.readlinkSync(this.current); } catch { /* not established */ }
    const others = this._other_checks(build), after = this._seen_process(units);
    const named = pointer === build, alone = others !== null && others.length === 0;
    const running = before !== null && after !== null && before.active_state === 'active' && after.active_state === 'active'
      && before.main_pid !== '0' && before.main_pid === after.main_pid && !pidGone(before.main_pid);
    const stopped = before !== null && after !== null && before.main_pid === '0' && after.main_pid === '0'
      && before.active_state === 'inactive' && after.active_state === 'inactive';
    const outcome: FreshReconciled['outcome'] = named && alone && running && launched && !refused && matches && release === build ? 'running'
      : named && alone && stopped && refused && !launched && !matches ? 'not_running' : 'uncertain';
    // The hold was armed before the restart (and made plain by the check that took it): uncertain sets it (or keeps it,
    // read back); proven running or refused lifts it, as before. What is reported is what is read back.
    let held: boolean, hold: 'root' | 'release' | null;
    if (outcome === 'uncertain') ({ held, hold } = this._hold(pointer === null ? [build] : [build, pathlib.isAbsolute(pointer) ? pointer : pathlib.joinPath(this.root, pointer)]));
    else {
      try { pathio.unlinkMissingOk(this.hold); } catch { /* read back below */ }
      held = this._held(); hold = held ? 'root' : null;
    }
    return { nonce: this.dispatched_nonce, admitted_release: release, admitted_nonce_matches: matches, admitted_changed: now !== this._admitted_at_nonce,
      launched, refused, checking, process: before, unit_stopped: stopped,
      fresh: { outcome, current_names_release: named, process_after: after, other_checks: others, held, hold } };
  }

  /**
   * stable_launch: the last start's check admitted this release, and the revision it ran is the one the release names
   * now (its digest in the record; the launcher records exactly the digest of the file it ran), so the verdict of an
   * earlier check revision of the same build never counts. The candidate's revision is this option's (the preflight);
   * a previous release keeps the one it was prepared with. With a nonce (a start this activation issued), the record must
   * also carry it: only the verdict of that start's check counts.
   */
  _admitted(build: string, nonce: string | null = null): boolean {
    try {
      const record = this.host.lstat(this.admitted), revision = this._check_revision(build);
      if (!isRegular(record) || record.uid !== process.geteuid!() || revision === null) return false;
      const lines = fs.readFileSync(this.admitted, 'utf8').split('\n');
      return lines.length === 4 && lines[3] === '' && lines[0] === pathlib.resolve(build) && lines[1] === revision
        && /^[0-9a-f]{32}$/u.test(lines[2]!) && (nonce === null || lines[2] === nonce);
    } catch { return false; }
  }

  /**
   * stable_launch, read back: whether the launcher refuses every start now because of `launch.hold`: it is there and is
   * not armed for the nonce `launch.nonce` names (an armed hold lets the one check that reads that nonce through).
   */
  _held(): boolean {
    let text: string;
    try {
      const info = fs.lstatSync(this.hold);
      if (!info.isFile() || info.uid !== process.geteuid!()) return true;
      text = fs.readFileSync(this.hold, 'utf8');
    } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ENOENT'; }
    let nonce: string | null = null;
    try { nonce = fs.readFileSync(pathlib.joinPath(this.root, NONCE), 'utf8').split('\n')[0]!; } catch { /* none: every start refuses */ }
    return nonce === null || !/^[0-9a-f]{32}$/u.test(nonce) || !text.startsWith(nonce + '\n');
  }

  /**
   * stable_launch: hold every start, and read it back. The root's plain hold; if that cannot be written (and is not
   * already set: a check took the armed hold), the check pointer of each release a start would read (`builds`: the
   * candidate and the one current names) is set aside (HELD_CHECK): the launcher refuses a release without one. `held`
   * false: no hold could be set, and the caller says so.
   */
  _hold(builds: readonly string[]): { held: boolean; hold: 'root' | 'release' | null } {
    try { atomic_write(this.hold, '', 0o600, true); } catch { /* read back below */ }
    if (this._held()) return { held: true, hold: 'root' };
    let all = builds.length > 0;
    for (const build of new Set(builds)) {
      const pointer = pathlib.joinPath(build, LAUNCH_CHECK);
      try { fs.renameSync(pointer, pathlib.joinPath(build, HELD_CHECK)); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') all = false; }
      try { fs.lstatSync(pointer); all = false; } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') all = false; }
    }
    return all ? { held: true, hold: 'release' } : { held: false, hold: null };
  }

  /** stable_launch: the bytes of `admitted` now (null: no record). */
  _admitted_bytes(): string | null {
    try { return fs.readFileSync(this.admitted, 'utf8'); } catch { return null; }
  }

  /**
   * stable_launch: send a start bound to the armed nonce. From the call on it counts as issued (dispatched_nonce), its
   * outcome unknown if the call fails, unless the runner refused it before sending it (NotDispatched: the manager was
   * never asked). A check another start began meanwhile, through the armed hold too, leaves its markers all the same.
   */
  _dispatch(argv: string[]): void {
    const before = this.dispatched_nonce;
    this.dispatched_nonce = this.launch_nonce;
    try { this.runner(argv); }
    catch (error) {
      if (error instanceof NotDispatched) this.dispatched_nonce = before;
      throw error;
    }
  }

  /** stable_launch: the start this activation issued is proven (health) or decided; its hold goes. */
  _release_hold(): void { if (this.stable) pathio.unlinkMissingOk(this.hold); }

  /**
   * stable_launch: whether the plain hold there now is the one that the running start's own check made of its armed hold,
   * left because the engine that issued the start was cut before it could prove it. The check makes it after it read the
   * nonce and before it admits; a hold that a person or a failed recovery set is written later and stays. The caller has
   * proven this build running and holds the lock, so no other activation is under way.
   */
  _left_by_start(): boolean {
    try {
      const [nonce, hold, admitted] = [pathlib.joinPath(this.root, NONCE), this.hold, this.admitted].map(file => fs.lstatSync(file, { bigint: true }));
      if (!hold!.isFile() || hold!.uid !== BigInt(process.geteuid!()) || hold!.size !== 0n || hold!.mtimeNs < nonce!.mtimeNs || hold!.mtimeNs > admitted!.mtimeNs) return false;
      return this._admitted(this.build, fs.readFileSync(pathlib.joinPath(this.root, NONCE), 'utf8').split('\n')[0]!);
    } catch { return false; }
  }

  /**
   * stable_launch: a fresh activation nonce, written after this activation's changes and just before the restart it
   * issues. First the hold, armed for that nonce only (before the nonce file, so no start that read an older nonce passes
   * it): the one check that reads this nonce makes it a plain hold before it reads current, so from then on the hold is
   * set whatever happens; the engine removes it once the start is proven (_release_hold) or decided.
   */
  _new_nonce(): void {
    this._admitted_at_nonce = this._admitted_bytes();
    this.launch_nonce = randomBytes(16).toString('hex');
    atomic_write(this.hold, this.launch_nonce + '\n', 0o600, true);
    atomic_write(pathlib.joinPath(this.root, NONCE), this.launch_nonce + '\n', 0o600);
    try { this._nonce_mtime = fs.statSync(pathlib.joinPath(this.root, NONCE), { bigint: true }).mtimeNs; } catch { this._nonce_mtime = null; }
  }

  /** The manager loaded this release's unit: the build-bound link and environment file, or (stable) the one unit file. */
  _shows_release(state: Readonly<Record<typeof RELEASE_PROPERTIES[number], string>>, name: string, source: string, build: string): boolean {
    const link = this._unit_path(name);
    if (!this.stable) return showsRelease(state, link, source, this._environment_path(build)) && releaseLinkMatches(link, source);
    const record = this.owned.get(link);
    return state.LoadState === 'loaded' && state.FragmentPath === link && state.EnvironmentFiles === ''
      && record !== undefined && item(record, 'kind') === 'file' && this._matches(link, record);
  }

  /**
   * A stopped rollback must never stop a same-name unit loaded from another fragment. `sending` is called just before a
   * stop is sent: a failure before it is a failed proof (no stop was sent), not a stop whose outcome is unknown.
   */
  _stop_candidate(units: ReadonlyMap<string, string>, started: ReadonlyMap<string, string | null>,
    previousBeforeReload?: { build: string; units: ReadonlyMap<string, string> }, sending?: () => void): void {
    for (const [name, source] of units) {
      const link = this._unit_path(name), originalPid = started.get(name);
      const previous = previousBeforeReload?.units.get(name);
      const state = this._recovery_stop(name, source, this.build, { loaded: true, settled: true, sending,
        // A reload that did not complete may still have loaded the candidate. Skip the stop only with
        // positive proof of the distinct, still-stopped previous definition, even if disk is ahead.
        skip: shown => {
          if (!previousBeforeReload || previous === undefined || previous === source ||
              !showsRelease(shown, link, previous, this._environment_path(previousBeforeReload.build))) return false;
          if (isStopped(shown)) return true;
          throw new DeployError('previous stopped release not confirmed');
        } });
      if (state === null) continue;
      // systemctl stop is synchronous; briefly allow the manager to settle after the job.
      const until = performance.now() + 2000;
      while (!this._is_inactive(name, source, this.build) || !pidGone(state.MainPID) ||
          (originalPid !== undefined && (originalPid === null || !pidGone(originalPid)))) {
        if (performance.now() >= until) throw new DeployError('candidate inactivity not confirmed');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      }
    }
  }

  /**
   * The one way the engine stops a unit, in a recovery, a rollback or _install's retirement of a unit no longer configured,
   * under stable_launch and the build-bound unit alike (retire.ts has its own proof). Right before the stop, the manager shows what it loaded under the name; a proof made earlier, before
   * other recovery work, does not count. The stop is sent only if that is this release's unit (_shows_release: under
   * stable_launch, the root's unit file, its bytes still the owned record's; `settled`: also no reload pending and a main
   * process read). A unit not loaded at all and stopped needs no stop: none is sent and null is returned (not with
   * `loaded`, where the unit must be shown loaded). `skip` may decide from the state read that no stop is needed (true),
   * or throw. Anything else (another fragment, no answer, a proof that throws) sends no stop: a DeployError, a failed
   * recovery for the caller, never a stop whose outcome is unknown. `sending` is called just before the stop is sent, so
   * a caller can tell that refusal from a stop that was sent and failed (its reply lost included), which propagates.
   */
  _recovery_stop(name: string, source: string, build: string, { loaded = false, settled = false, skip, sending }: {
    loaded?: boolean; settled?: boolean; skip?: (state: NonNullable<ReturnType<Deployment['_loaded_unit_state']>>) => boolean;
    sending?: (() => void) | undefined;
  } = {}): NonNullable<ReturnType<Deployment['_loaded_unit_state']>> | null {
    const state = this._loaded_unit_state(name);
    if (state !== null && skip?.(state)) return null;
    if (!loaded && state !== null && state.LoadState === 'not-found' && state.FragmentPath === '' && isStopped(state)) return null;
    let shown = false;
    try {
      shown = state !== null && (!settled || (state.NeedDaemonReload === 'no' && /^(?:0|[1-9][0-9]{0,9})$/u.test(state.MainPID)))
        && this._shows_release(state, name, source, build);
    } catch { /* not shown */ }
    if (!shown) throw new DeployError('cannot prove the candidate fragment before stop');
    sending?.();
    this.runner([...this.systemctl, 'stop', name], { timeout: 120_000 });
    return state;
  }

  private _loaded_unit_state(name: string) {
    return showUnitProperties(this.systemctl, name, ['ActiveState', 'SubState', 'MainPID', ...RELEASE_PROPERTIES]);
  }

  _is_inactive(name: string, source: string, build: string): boolean {
    const state = this._loaded_unit_state(name);
    return state !== null && state.NeedDaemonReload === 'no' && isStopped(state) && this._shows_release(state, name, source, build);
  }

  /** deploy.py:1217-1301. The secrets model: the identities of the files this activation created are held until it ends. */
  activate(secrets: PyValue = null, check_activation?: ActivationCheck, options: { start_inactive?: boolean; restore_inactive?: boolean } = {}): PyDict {
    this.secrets_undo = null;
    try { return this._activate(secrets, check_activation, options); }
    finally { this._release_created(); }
  }

  _activate(secrets: PyValue, check_activation: ActivationCheck | undefined, {
    start_inactive = false, restore_inactive = false,
  }: { start_inactive?: boolean; restore_inactive?: boolean }): PyDict {
    this.validate_paths();
    this.preflight_activation();
    this._check_secrets_file();
    this.launch_nonce = null; this.dispatched_nonce = null;
    if (secrets === null) {
      if (this.kitchen_secrets && !this.check) throw new DeployError('kitchen activation requires a bound secret map', 'E_SECRETS_MODE');
      secrets = this.check ? new Map() : this._read_secrets();
    }
    this.rendered_units = new Map();
    this.former_artifacts = new Map();
    this._load_ownership();
    this._check_build_ownership();
    this._agreed_drift();
    const supplied = new Set(iterate(secrets) as string[]);
    if ((supplied.size !== this.names.length || !this.names.every(name => supplied.has(name))) && !this.check) {
      throw new DeployError('secret provider must return exactly the declared names');
    }
    const values = mapping(secrets) as Map<string, PyValue>;
    if ([...values.values()].some(value => !isStr(value))) throw new DeployError('secret provider must return exactly the declared names');
    const given = values as Map<string, string>;
    const direct = direct_secret_names(this.config);
    if (direct.some(name => given.has(name) && /[\u0000\n\r]/u.test(given.get(name)!))) throw new DeployError('multiline/NUL env secrets are unsupported');
    // stable_launch: sh reads the unit environment (the launcher), and Kitchen and systemd's rules read it back: one meaning only.
    if (this.stable && direct.some(name => given.has(name) && shellDiffers(given.get(name)!)))
      throw new DeployError('stable_launch: a direct secret value with $ or ` is read differently by sh; unsupported');
    // A plan of a build that prepare has yet to make, or whose launch files it has yet to write for this option's check (a
    // release retained from another Kitchen version, say, that an update goes back to), has nothing more to look at.
    if (this.check && (!pathlib.isFile(pathlib.joinPath(this.build, '.prepared')) || this.stable && !this._launch_files_match(this.build))) return dict({ changed: true });
    const [lock, units, previous, previous_lock, previous_units, artifacts] = this._activation_plan();
    const secret_files = iterate(dictGet(this.config, 'secret_files', [])) as PyDict[];
    const file_values = new Map<string, Buffer>();
    if (!this.check) {
      for (const record of secret_files) {
        const value = given.get(item(record, 'secret') as string);
        if (value === undefined) throw new PyKeyError(item(record, 'secret') as string);
        file_values.set(item(record, 'env') as string, Buffer.from(value, 'utf8'));
      }
    }
    const env_values = new Map<string, string>([...given].filter(([name]) => direct.includes(name)));
    for (const record of secret_files) env_values.set(item(record, 'env') as string, Deployment._systemd_path(this._secret_file_path(item(record, 'env') as string)));
    const env = [...env_values].sort(([a], [b]) => compare(a, b))
      .map(([name, value]) => name + '="' + value.replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '"\n').join('');
    const env_path = this._environment_path(this.build);
    let old_env: string | null = null, same_env = false;
    // The secrets model (stable_launch, or a root that has held a stable release): the plan decides, before any change and
    // in check mode too, which of the release's files are left as they are (exactly what is needed) and which are
    // created (absent); anything else is refused here. Nothing of them is read for a restore: nothing is ever overwritten, so nothing is restored.
    // The connector files are the release's own under stable_launch (<build>/secret-files) and the oracle's shared
    // <state>/secret-files after a switch back: the model holds for both.
    const modeled = this._modeled(), modeledFiles = modeled;
    const plan = modeled ? this._secret_plan(env_path, env, secret_files.map(record => item(record, 'env') as string),
      this.check ? null : file_values) : null;
    if (plan !== null) same_env = !plan.env;
    else try {
      const uid = process.geteuid!();
      const policy = this.kitchen_secrets;
      // Secret-file names carry the files' paths, not values: checked as paths, never registered as secrets.
      const opened = policy ? readSecretEnvironment(env_path, uid, direct, policy, new Map(secret_files.map(record =>
        [item(record, 'env') as string, this._secret_file_path(item(record, 'env') as string)])))
        : openSecretFile(env_path, uid);
      if (policy && previous === this.build && opened === null) throw new Error();
      if (opened) {
        old_env = decodeSecretText(opened.bytes);
        same_env = old_env === env && (opened.mode & 0o777) === 0o600;
      }
    } catch { throw new DeployError('unusable existing unit environment file', 'E_ENVIRONMENT_FILE'); }
    // After the unit environment's own check: both only read, and a file refused here is left as it is. Under the
    // secrets model the connector files are decided by the plan above.
    const [file_snapshot, file_names] = modeledFiles ? [new Map<string, Buffer>(), new Set<string>()] : this._secret_file_snapshot(previous, this.config);
    if (this.kitchen_secrets && !this.check) {
      try {
        // A value the engine writes only to a private file may span lines; a direct one may not (refused above too).
        usableValues(given, this.names, this.kitchen_secrets, this.names.filter(name => !direct.includes(name)));
        if (Buffer.byteLength(env) > SECRET_LIMIT) throw new Error();
      } catch { throw new DeployError('unusable bound secrets', 'E_SECRETS_MODE'); }
    }
    const same_units = [...artifacts].every(([path, [record]]) => this.owns(path, record));
    const retired = [...this.owned.keys()].some(path => pathlib.isRelativeTo(path, this.unit_dir) && !artifacts.has(path));
    const same_activation = this._staged() === (this.activation === 'install_only');
    const same_files = modeledFiles ? !plan!.files.length
      : file_values.size === file_snapshot.size && [...file_values].every(([name, value]) => file_snapshot.get(name)?.equals(value) === true);
    const unchanged = previous === this.build && same_env && same_units && !retired && same_files && same_activation;
    if (check_activation) {
      const lock_health: [string, readonly string[]][] = [];
      const candidateHealth = lockHealth(lock), previousHealth = lockHealth(previous_lock);
      if (candidateHealth) lock_health.push([this.build, candidateHealth]);
      if (previous !== null && previous !== this.build && previousHealth) lock_health.push([previous, previousHealth]);
      check_activation({ build: this.build, previous, units, artifacts, unchanged, lock_health });
    }
    // stable_launch: an unchanged reapply counts only on a verdict of this build's current check. Without one (prepare
    // rewrote the check: another argv), the unit is (re)started through the check for a fresh verdict.
    const fresh = this.stable !== null && unchanged && this.activation === 'start' && units.size > 0 && !this._admitted(this.build);
    if (this.check) return dict({ changed: previous !== this.build || !same_units || retired || !same_activation || fresh });
    this._ensure_state();
    // A root under the model keeps its record from here on (it is never removed), whatever is pruned later.
    if (modeled) this._model_mark();
    const startStopped = start_inactive && this.activation === 'start';
    const candidatePids = new Map<string, string | null>();
    const recordPids = () => {
      if (restore_inactive) for (const name of units.keys()) candidatePids.set(name, showUnit(this.systemctl, name, 'MainPID'));
    };
    if (unchanged) {
      if (file_names.size) this._set_secret_files(file_values, file_names);
      if (startStopped) {
        this.runner([...this.systemctl, 'daemon-reload']);
        // stable_launch: a restart (never a start, a no-op on a unit another start made active), bound to a fresh nonce.
        // Arming it may fail (its hold or nonce not written): no restart was sent, and that is reconciled as below.
        if (this.stable) this._clear_markers(this.build);
        try {
          if (this.stable) this._new_nonce();
          for (const name of units.keys()) {
            if (this.stable) this._dispatch([...this.systemctl, 'restart', name]);
            else this.runner([...this.systemctl, fresh ? 'restart' : 'start', name]);
          }
          recordPids();
          this._health(units, lock, this.build);
          this._release_hold();
        } catch {
          // stable_launch: this activation armed a restart, sent or not (the receipt's nonce is only one it sent):
          // whatever failed, a refusal, a check with no verdict or a restart cut off by a timeout after the Host ran, it
          // is reconciled first and decided on that alone. Hold, the unit's state and main process, stop (no start
          // survives it, an automatic restart included), that process gone, then the nonce, admitted and the markers.
          // A possible launch is ROLLBACK_REFUSED; nothing is started again. Only a start that failed before any check
          // began, with the unit shown stopped, is back to where it was (stopped, current unchanged): that, and nothing
          // else, is reported as restored.
          if (this.stable) {
            const failed = new DeployError('start or health failed');
            if (!this._hold([this.build]).held)
              throw new ActivationFailed('start of stopped unit', new DeployError('start or health failed; ' + HOLD_STATES.none), false);
            const seen = this._seen_process(units);
            // Before the stop, as for an upgrade: the manager shows the unit loaded from this root's unit file, or not
            // loaded at all and stopped (nothing to stop). Anything else (another fragment, no answer) sends no stop: no
            // lost stop reply but a failed recovery; the hold stays and nothing is read back from that unit.
            for (const [name, source] of units) {
              let sent = false;
              try { this._recovery_stop(name, source, this.build, { sending: () => { sent = true; } }); }
              catch {
                if (!sent) throw new ActivationFailed('start of stopped unit', failed, false);
                // A stop that failed (a lost reply included) may still have taken effect: it is read back all the same.
              }
            }
            const reconciled = this._reconcile(this.build, units, seen), decision = Deployment._launch_decision(reconciled);
            // Not shown stopped: the hold stays and nothing starts; a failed recovery, no verdict.
            if (!reconciled.unit_stopped) throw new ActivationFailed('start of stopped unit', failed, false, null, reconciled);
            pathio.unlinkMissingOk(this.hold);
            if (decision !== null) throw new ActivationFailed('start of stopped unit', failed, false, decision, reconciled);
            throw new ActivationFailed('start of stopped unit', failed, restore_inactive, null, reconciled);
          }
          try { if (restore_inactive) this._stop_candidate(units, candidatePids); }
          catch { throw new ActivationFailed('start of stopped unit', new DeployError('start or health failed'), false); }
          throw new ActivationFailed('start of stopped unit', new DeployError('start or health failed'), restore_inactive);
        }
        return this._status(dict({ changed: true, started: [...units.keys()] }));
      }
      if (fresh) {
        // Only a running unit is restarted; a stopped one stays stopped (start_inactive starts it) and fails as before.
        for (const name of units.keys()) this.runner([...this.systemctl, 'is-active', '--quiet', name]);
        this._exclusive_status(true);
        this._clear_markers(this.build);
        try {
          this._new_nonce();
          for (const name of units.keys()) this._dispatch([...this.systemctl, 'restart', name]);
          this._health(units, lock, this.build);
          this._release_hold();
        } catch (error) {
          // Its release stays current: nothing to roll back to. This activation issued a restart, so the facts are
          // reconciled before anything is reported or changed (_reconcile_fresh): a release proven running is left
          // running (no stop for a clean state), a refused one stays skipped; anything unproven is held, nothing starts.
          const reconciled = this._reconcile_fresh(this.build, units);
          throw new ActivationFailed('fresh launch check', error instanceof SafeError ? new DeployError(diagnostic(error.code, error.cook_error_code).msg, error.code)
            : new DeployError('unexpected activation exception (details redacted)'), false, FRESH_CHECK_FAILED, reconciled);
        }
        return this._status(dict({ changed: true }));
      }
      this._health(units, lock, this.build);
      if (this.stable && this._left_by_start()) this._release_hold();
      return this._status(dict({ changed: false }));
    }
    // stable_launch: from here, the markers mean a check admitted (or refused) the candidate during this activation, and
    // a change of `admitted` means a check began since.
    if (this.stable) { this._clear_markers(this.build); this._admitted_at_nonce = this._admitted_bytes(); }
    // The secrets model: the only write is a create (no replace); a file already in place is not written. A name taken meanwhile (by
    // anyone, at any time since the plan) is SecretFileRefused('exists'), with this activation's own files undone.
    if (plan === null) this._write_environment(env_path, env);
    else if (!inPlace(plan)) this._create_secrets(env_path, env, plan, file_values);
    let step = 'secret files', candidateReloaded = false;
    try {
      if (file_names.size) this._set_secret_files(file_values, file_names);
      // stable_launch: an installed launcher is replaced before current moves (a former one included), so every check of
      // the candidate once current names it is this launcher's: it removes an earlier check's `.refused` as it begins,
      // and the markers read back give the verdict of the candidate's latest check.
      if (this.stable && this.owned.has(this.launcher)) {
        step = 'unit installation';
        const [record, content] = artifacts.get(this.launcher)!;
        this._put(this.launcher, record, content);
      }
      step = 'release pointer';
      this._put(this.current, Deployment._link_record(this.build));
      step = 'unit installation';
      this._install(units, previous_units, this.build, check_activation ? artifacts : undefined,
        startStopped ? 'start' : 'restart', () => { candidateReloaded = true; }, previous ?? this.build);
      step = 'health';
      recordPids();
      this._health(units, lock, this.build);
      if (this.launch_nonce !== null) this._release_hold();
      step = 'activation state';
      if (this.activation === 'install_only') atomic_write(pathlib.joinPath(this.state, 'activation'), 'install_only\n');
      else pathio.unlinkMissingOk(pathlib.joinPath(this.state, 'activation'));
    } catch (error) {
      // Use only closed diagnostics, never exception text, command argv, stderr or environment values. Preserve the
      // *first* failure even when recovery fails too; public() still uses the existing code.
      const cause: SafeError = error instanceof UnitVerificationFailed ? error
        : error instanceof SafeError ? new DeployError(diagnostic(error.code, error.cook_error_code).msg, error.code)
          : new DeployError('unexpected activation exception (details redacted)');
      const stoppedRollback = previous !== null && restore_inactive && this.activation === 'start';
      // stable_launch: this activation issued a start (sent, or its call failed with its outcome unknown): it may have
      // launched something. A nonce armed for a restart never sent (its write failed, or the runner refused the restart
      // before sending it) is no start. The process is read before the stop, everything else after it; nothing is
      // decided before that.
      const started = this.stable !== null && this.dispatched_nonce !== null;
      // stable_launch, no start issued: a start this activation did not issue (an operator's, the manager's) may still
      // have begun a check of the candidate once current named it. Read after the stop, so the markers are final.
      const begun = () => this._launched(this.build) || this._refused(this.build) || this._checking(this.build)
        || (this._admitted_release() === pathlib.resolve(this.build) && this._admitted_bytes() !== this._admitted_at_nonce);
      let seen: LaunchReconciled['process'] = null, unheld = false, unconfirmed = false, stopping = false;
      // The secrets model: every failure below reports what the undo of this activation's own files did (or null).
      const failed = (restored: boolean, refused: string | null = null, reconciled: LaunchReconciled | null = null): ActivationFailed =>
        Object.assign(new ActivationFailed(step, unheld ? new DeployError(cause.message + '; ' + HOLD_STATES.none, cause.code) : cause,
          restored, refused, reconciled), { secrets_undo: this.secrets_undo });
      try {
        // stable_launch, first or update alike: hold, then stop. No start survives the stop and none after it passes the
        // hold, so the markers read next are final and the pointer restored below races no start. A candidate a check
        // admitted may have written state: nothing is rolled back (current keeps naming it; the unit stays stopped). A
        // candidate its check refused is not rolled back either (the operator decides, CHECK_REFUSED).
        // On any failure here or in the recovery below the hold stays: nothing starts until the operator decides.
        if (this.stable && !this._hold([this.build]).held) { unheld = true; throw new DeployError('not held'); }
        if (this.stable) seen = this._seen_process(units);
        if (stoppedRollback) this._stop_candidate(units, candidatePids, candidateReloaded ? undefined : { build: previous, units: previous_units },
          () => { stopping = true; });
        else if (this.stable) for (const [name, source] of units)
          if (pathlib.isSymlink(this._unit_path(name)) || pathio.exists(this._unit_path(name))) {
            // The file on disk proves nothing about what the manager loaded under the name. Before the stop, as for a
            // stopped upgrade: the unit is loaded from this root's unit file; or it is not loaded at all and stopped
            // (nothing to stop). Anything else (another fragment, no answer) sends no stop: a failed recovery.
            this._recovery_stop(name, source, this.build, { sending: () => { stopping = true; } });
          }
      } catch {
        // stable_launch, held: a stop that was sent and failed (a lost reply included) may still have taken effect; read
        // back below. No stop sent, because the unit under the name could not be shown to be the candidate's (another
        // fragment, a pending reload): that is no lost stop reply but a failed recovery. The hold stays, and nothing is
        // judged from the state of a unit that may not be the candidate's.
        if (!this.stable || unheld || !stopping) throw failed(false);
        unconfirmed = true;
      }
      // stable_launch, a start issued, or a check of the candidate begun by another start (its markers, or an admission
      // of it, since they were cleared): reconcile first (the nonce, admitted, the candidate's markers, the process seen
      // before the stop and its end), then decide from that alone. Anything that says a check began or something may
      // have run is not rolled back: no restore and no start, the previous release included; the unit stays stopped and
      // current is left as it is. A candidate its check refused is not rolled back either (CHECK_REFUSED). The hold is
      // removed only once the reconciliation shows the unit stopped; otherwise it stays, nothing starts, and that is a
      // failed recovery (no code): no verdict is claimed about a unit not shown stopped. A failed stop is read back too;
      // with no start issued and no check of the candidate begun, that only proves the stop (the process was A's).
      if (started || unconfirmed || (this.stable && begun())) {
        const reconciled = this._reconcile(this.build, units, seen);
        if (!reconciled.unit_stopped) throw failed(false, null, reconciled);
        const decision = started || begun() ? Deployment._launch_decision(reconciled) : null;
        if (decision !== null) {
          pathio.unlinkMissingOk(this.hold);
          throw failed(false, decision, reconciled);
        }
      }
      try {
        if (file_names.size) this._set_secret_files(file_snapshot, file_names);
        // The secrets model: nothing was overwritten, so nothing is restored; only this activation's own files go.
        if (modeled) this._undo_secrets();
        if (previous) {
          if (plan === null && previous === this.build && old_env !== null) this._write_environment(env_path, old_env);
          this._put(this.current, Deployment._link_record(previous));
          // stable_launch: the ownership record is persisted and read back before the previous release is restarted
          // (or, stopped, confirmed): a restore is never reported over a record that does not hold the files. Its
          // launcher and unit file are the same for every release, so the restore's puts of them save nothing
          // (_persist_ownership). The oracle's build-bound artifacts differ per build: each put there saves the record.
          this._install(previous_units, units, previous, undefined, stoppedRollback ? 'none' : 'restart', () => { if (this.stable) this._persist_ownership(); },
            this.build);
          if (stoppedRollback) {
            for (const [name, source] of previous_units) {
              if (!this._is_inactive(name, source, previous)) throw new DeployError('previous stopped release not confirmed');
            }
            // Kitchen independently confirms the previous release's blocking local check uptake.
          } else this._health(previous_units, previous_lock, previous);
        } else {
          this._remove(this.current);
          this._install(new Map(), units, this.build);
          if (this.stable) this._persist_ownership();
        }
        if (this.stable) pathio.unlinkMissingOk(this.hold);
      } catch {
        // stable_launch: a failed recovery leaves a hold that refuses every start. The restore may have armed one for
        // the previous release's restart (_new_nonce), which a later start would pass if that restart was never sent or
        // failed before its check: it is made a plain hold again (or, the root not writable, the check pointers of the
        // candidate and the previous release are set aside) and read back; if none holds, the report says so.
        if (this.stable && !this._hold(previous ? [this.build, previous] : [this.build]).held) unheld = true;
        throw failed(false);
      }
      throw failed(true);
    }
    return this._status(dict({ changed: true, build_dir: this.build, build_id: subscript(subscript(lock, 'build'), 'id'),
      ...(startStopped ? { started: [...units.keys()] } : {}) }));
  }
}
