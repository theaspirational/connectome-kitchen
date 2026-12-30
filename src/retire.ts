/** TS-only retirement. The journal grants no permission to stop a different invocation. */
import fs from 'node:fs';
import path from 'node:path';
import { atomic_write, Deployment, DeployError, make_directory, syncDirectory } from './deploy.js';
import { isComing, isStopped, showUnitProperties } from './io/unit-state.js';
import { eq, item } from './pylike/py.js';
import type { PyDict } from './pylike/py.js';
import { dict } from './pylike/pydump.js';

const PROPERTIES = ['LoadState', 'FragmentPath', 'DropInPaths', 'ActiveState', 'SubState', 'MainPID',
  'InvocationID', 'NeedDaemonReload'] as const;
type View = Record<typeof PROPERTIES[number], string>;
type Step = 'stopped' | 'removed' | 'reloaded';
type RecordValue = { kind: 'file'; sha256: string } | { kind: 'link'; target: string };
type Entry = { path: string } & RecordValue;
type Journal = { version: 1; unit: string; build: string; manager: View; engine: Entry[]; kitchen: Entry[] };
const SHA = /^[0-9a-f]{64}$/u;
const INVOCATION = /^(?!0{32}$)[0-9a-f]{32}$/u;
const running = (v: View): boolean => v.ActiveState === 'active' || v.ActiveState === 'activating';
const processIdentity = (v: View): boolean => INVOCATION.test(v.InvocationID) &&
  /^[1-9][0-9]{0,9}$/u.test(v.MainPID) && Number(v.MainPID) <= 0x7fffffff;
const dropins = (v: View): string[] => [...new Set(v.DropInPaths.split(/\s+/u).filter(Boolean))].sort();
const conflict = (detail: string): never => { throw new DeployError(detail, 'E_UNIT_CONFLICT'); };
const unconfirmed = (): never => { throw new DeployError('the manager did not confirm retirement; inspect the unit and retry', 'E_UNIT'); };
const ownKeys = (v: unknown, keys: readonly string[]): boolean =>
  v !== null && typeof v === 'object' && !Array.isArray(v) &&
  Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));

export function onDisk(file: string): boolean {
  try { fs.lstatSync(file); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}

const PRIVATE_LIMIT = 1 << 20;
export function retirementBytes(file: string, limit = PRIVATE_LIMIT, mode?: number): Buffer {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.uid !== process.geteuid!() ||
        (mode !== undefined && (st.mode & 0o7777) !== mode) || st.size > limit) return conflict('unsafe retirement file');
    const bytes = Buffer.alloc(st.size);
    for (let offset = 0; offset < bytes.length;) {
      const n = fs.readSync(fd, bytes, offset, bytes.length - offset, null);
      if (n === 0) return conflict('retirement file shrank while being read');
      offset += n;
    }
    if (fs.readSync(fd, Buffer.alloc(1), 0, 1, null) !== 0) return conflict('retirement file grew while being read');
    return bytes;
  } finally { fs.closeSync(fd); }
}

export interface RetireOptions {
  /** Kitchen supplies ownership facts for its three fixed files, not engine artifacts or stop permission. */
  kitchen?: {
    /** Fixed paths (drop-in, record, locator); the drop-in comes first. */
    paths: readonly string[];
    preflight(): ReadonlyMap<string, string>;
    /** Device-local compare and removal, including the drop-in's rename-aside recovery. */
    present(file: string): boolean;
    matches(file: string, digest: string): boolean;
    remove(file: string, digest: string, changed: (entry: string) => void): void;
  };
  /** In-process test seams only. */
  checkpoint?(point: 'journaled' | 'after-stop' | 'unlinked' | 'artifact-removed' | 'removed' | 'reloaded', file?: string): void;
}

export interface RetireFacts {
  classification: 'absent' | 'deployed' | 'partial' | null;
  build_dir: string | null;
  unit: string;
  stopped: boolean;
  confirmed: boolean;
  changes: string[];
  remaining: string[];
  recovery?: string;
}
export const retireFacts = (unit: string): RetireFacts =>
  ({ classification: null, build_dir: null, unit, stopped: false, confirmed: false, changes: [], remaining: [] });

const pyRecord = (entry: Entry): PyDict => entry.kind === 'link'
  ? Deployment._link_record(entry.target) : dict({ kind: 'file', sha256: entry.sha256 });
const entryOf = (file: string, record: PyDict): Entry => item(record, 'kind') === 'link'
  ? { path: file, kind: 'link', target: item(record, 'target') as string }
  : { path: file, kind: 'file', sha256: item(record, 'sha256') as string };
const validEntry = (e: Entry): boolean => e !== null && typeof e === 'object' &&
  typeof e.path === 'string' && (e.kind === 'file'
    ? ownKeys(e, ['path', 'kind', 'sha256']) && typeof e.sha256 === 'string' && SHA.test(e.sha256)
    : e.kind === 'link' && ownKeys(e, ['path', 'kind', 'target']) && typeof e.target === 'string');

/** Caller holds the engine lock throughout, including kitchen cleanup. */
export function retire(dep: Deployment, facts: RetireFacts, options: RetireOptions = {}): void {
  const { unit } = facts, { kitchen, checkpoint } = options;
  const unitLink = path.join(dep.unit_dir, unit), dropinDir = unitLink + '.d';
  const envDropin = path.join(dropinDir, '90-connectome-env.conf');
  const defaultEnablement = path.join(dep.unit_dir, 'default.target.wants', unit);
  const localDropin = path.join(dropinDir, '50-kitchen-local-check.conf');
  const keep = path.join(dep.root, 'kitchen'), journalFile = path.join(keep, 'retire.json'), stepFile = path.join(keep, 'retire-step');
  const kitchenPaths = [localDropin, path.join(keep, 'local-check.json'), path.join(keep, 'unit-locator')];
  const buildOK = (build: string) => typeof build === 'string' && SHA.test(path.basename(build)) &&
    build === path.join(dep.builds, path.basename(build));
  const show = () => showUnitProperties(dep.systemctl, unit, PROPERTIES);
  const note = (event: string) => { facts.changes.push(event); };
  // stable_launch (src/stable-launch.ts): the unit is a file of its own (no link into a build, no drop-in), installed
  // with the root's launcher. The unit file is then its own source, and the launcher is retired with it. No release is
  // deleted: builds (the one `admitted` names, its check revisions and its secret files included) are retained.
  const stableJournal = (j: Journal): boolean => j.engine.some(e => e.path === unitLink && e.kind === 'file');
  const sourceOf = (j: Journal) => {
    const link = j.engine.find(e => e.path === unitLink);
    return link?.kind === 'link' ? link.target : link?.kind === 'file' ? unitLink : '';
  };
  const managerFragment = (v: View, j: Journal) => v.FragmentPath === sourceOf(j) || v.FragmentPath === unitLink;
  // A lower-priority same-name unit is not ours. Never grant stop permission from this predicate.
  const retiredView = (v: View | null): boolean => {
    if (v === null || !isStopped(v) || !['not-found', 'loaded'].includes(v.LoadState)) return false;
    const fragment = v.FragmentPath;
    if (fragment === unitLink) return false;
    const dir = path.dirname(fragment), build = path.basename(dir) === 'managed-units' ? path.dirname(dir) : dir;
    return path.basename(fragment) !== unit || !buildOK(build);
  };
  let journal: Journal | undefined, resuming = false;

  const validate = (j: Journal): void => {
    if (!ownKeys(j, ['version', 'unit', 'build', 'manager', 'engine', 'kitchen']) || j.version !== 1 || j.unit !== unit ||
        !buildOK(j.build) || !ownKeys(j.manager, PROPERTIES) || !PROPERTIES.every(k => typeof j.manager[k] === 'string') ||
        !Array.isArray(j.engine) || !Array.isArray(j.kitchen) || ![...j.engine, ...j.kitchen].every(validEntry) ||
        new Set([...j.engine, ...j.kitchen].map(e => e.path)).size !== j.engine.length + j.kitchen.length)
      return conflict('invalid retire journal');
    const source = sourceOf(j), stable = stableJournal(j);
    if (!stable && source !== path.join(j.build, 'managed-units', unit) && (kitchen || source !== path.join(j.build, unit)))
      return conflict('the journal does not name the installed unit source');
    for (const e of j.engine) {
      if (!stable && e.path === envDropin && e.kind === 'file') continue;
      if (e.path === dep.current && e.kind === 'link' && e.target === j.build) continue;
      if (stable && (e.path === unitLink || e.path === dep.launcher) && e.kind === 'file') continue;
      if (e.kind !== 'link' || e.target !== source) return conflict('invalid retire artifact');
      if (e.path === unitLink) continue;
      const relative = path.relative(dep.unit_dir, e.path);
      if (path.join(dep.unit_dir, relative) !== e.path ||
          !/^(?:[A-Za-z0-9_@-]+\.service|[A-Za-z0-9_@-]+\.(?:target|service)\.(?:wants|requires)\/[A-Za-z0-9_.@-]+\.service)$/u.test(relative) ||
          (relative.includes('/') && path.basename(relative) !== unit)) return conflict('invalid retire unit link');
    }
    if ((stable ? !j.engine.some(e => e.path === dep.launcher && e.kind === 'file') || j.engine.some(e => e.path === envDropin)
      : !j.engine.some(e => e.path === envDropin && e.kind === 'file')) ||
        j.engine.at(-1)?.path !== dep.current || j.kitchen.some(e => e.kind !== 'file' || !kitchen?.paths.includes(e.path)) ||
        (!running(j.manager) && !isStopped(j.manager)) || (running(j.manager) && !processIdentity(j.manager) && !(stable && isComing(j.manager))) ||
        j.manager.LoadState !== 'loaded' || j.manager.NeedDaemonReload !== 'no' || !managerFragment(j.manager, j) ||
        !dropins(j.manager).every(file => [envDropin, localDropin].includes(file))) return conflict('invalid retire ownership or manager evidence');
  };

  const verifyArtifacts = (j: Journal): void => {
    const allowed = new Map(j.engine.map(e => [e.path, e]));
    for (const [file, held] of dep.owned) {
      const e = allowed.get(file);
      if (e) {
        if (!eq(held, pyRecord(e))) return conflict('an engine manifest record differs from the retire journal');
      } else if (!dep._matches(file, held) || file.startsWith(dep.unit_dir + '/')) {
        return conflict('an engine manifest entry outside the verified retirement set is present or invalid');
      }
    }
    // A build-bound unit's source stays in the retained build; a stable unit is its own source, a journaled artifact
    // checked with the others below (and removed with them).
    if (!dep.owned.has(j.build) || !eq(dep.owned.get(j.build)!, dict({ kind: 'directory' }))
        || (!stableJournal(j) && dep.owned.get(sourceOf(j))?.get('kind') !== 'file'))
      return conflict('the journaled build or its installed unit source is not owned');
    for (const e of j.engine) {
      dep._safe_parent(e.path);
      if (onDisk(e.path) && !dep._matches(e.path, pyRecord(e)))
        return conflict('an engine artifact differs from the retire journal');
    }
    const owned = new Map(j.kitchen.map(e => [e.path, e]));
    for (const file of kitchenPaths) {
      dep._safe_parent(file);
      if ((kitchen?.present(file) ?? onDisk(file)) && !matchesKitchen(file, owned.get(file)))
        return conflict('a local check artifact differs from the retire journal');
    }
  };
  const checkArtifacts = (j: Journal): void => {
    try { verifyArtifacts(j); }
    catch (error) {
      if (error instanceof DeployError && error.code === 'E_UNIT_CONFLICT') throw error;
      return conflict('a retirement artifact or its parent cannot be verified');
    }
  };
  const matchesKitchen = (file: string, entry: Entry | undefined) =>
    entry?.kind === 'file' && kitchen?.matches(file, entry.sha256) === true;

  const beforeStop = (j: Journal, v: View | null): View => {
    if (v === null || v.LoadState !== 'loaded' || v.NeedDaemonReload !== 'no' || v.FragmentPath !== j.manager.FragmentPath ||
        !managerFragment(v, j) || !onDisk(unitLink) || (stableJournal(j)
          ? !dep._matches(unitLink, pyRecord(j.engine.find(e => e.path === unitLink)!)) : fs.realpathSync(unitLink) !== sourceOf(j)) ||
        JSON.stringify(dropins(v)) !== JSON.stringify(dropins(j.manager)) ||
        !dropins(v).every(file => file === envDropin
          ? onDisk(file) && dep._matches(file, pyRecord(j.engine.find(e => e.path === file)!))
          : onDisk(file) && matchesKitchen(file, j.kitchen.find(e => e.path === file))))
      return conflict('cannot prove the manager has loaded just the verified unit and drop-ins; no stop sent');
    // Between two runs nothing runs that could be somebody else's: the manager only waits to start this very unit. The run that
    // comes up right after that look is that unit's next; a journal of an earlier attempt says nothing about a run of today.
    const coming = stableJournal(j) && running(v) && running(j.manager) && (isComing(v) || (isComing(j.manager) && !resuming));
    if (!isStopped(v) && !coming && !(running(v) && running(j.manager) && processIdentity(v) &&
        v.InvocationID === j.manager.InvocationID && v.MainPID === j.manager.MainPID)) {
      return conflict('cannot prove the running invocation is still the one approved by preflight; no stop sent');
    }
    return v;
  };
  const setStep = (step: Step) => atomic_write(stepFile, step + '\n', 0o400, true);
  const heldEngineArtifacts = (j: Journal) => j.engine.filter(e => onDisk(e.path) || dep.owned.has(e.path));
  const remaining = (j: Journal) => [
    ...heldEngineArtifacts(j).map(e => e.path),
    ...kitchenPaths.filter(file => kitchen?.present(file) ?? onDisk(file)),
  ];
  const mayReload = (j: Journal, v: View | null): boolean =>
    v !== null && isStopped(v) && (retiredView(v) || (v.LoadState === 'loaded' && managerFragment(v, j)));

  try {
    for (const file of [journalFile, stepFile]) dep._safe_parent(file);
    if (kitchen && JSON.stringify(kitchen.paths) !== JSON.stringify(kitchenPaths)) return conflict('incorrect local check artifact scope');
    resuming = onDisk(journalFile);
    let step: Step | null = null;
    if (resuming) {
      facts.classification = 'partial';
      try {
        const parsed = JSON.parse(retirementBytes(journalFile, PRIVATE_LIMIT, 0o400).toString('utf8')) as Journal;
        validate(parsed);
        journal = parsed;
      } catch {
        facts.remaining = [journalFile, ...(onDisk(stepFile) ? [stepFile] : [])];
        facts.recovery = 'Inspect ' + journalFile + ' and ' + stepFile +
          '. Only after verifying that the initial journal is torn and no retirement effects occurred, move it aside and retry connectome remove; otherwise restore the verified journal before retrying.';
        return conflict('the retire journal could not be verified');
      }
      facts.build_dir = journal.build;
      if (onDisk(stepFile)) {
        const text = retirementBytes(stepFile, 16, 0o400).toString('utf8');
        if (text !== 'stopped\n' && text !== 'removed\n' && text !== 'reloaded\n') return conflict('invalid retire checkpoint');
        step = text.trim() as Step;
      }
    } else if (onDisk(stepFile)) return conflict('retire checkpoint has no journal');

    for (const file of [dep.current, dep.manifest_path, ...kitchenPaths]) dep._safe_parent(file);
    dep._read_ownership(); // Do not run apply's missing-artifact policy on a retire journal.
    if (!journal) {
      dep._safe_parent(defaultEnablement);
      const held = dep.owned.get(dep.current);
      const build = held?.get('kind') === 'link' ? held.get('target') as string : null;
      if (build === null ? onDisk(dep.current) : !buildOK(build) ||
          (onDisk(dep.current) && !dep._matches(dep.current, held!))) return conflict('current is not owned');
      const approved = kitchen?.preflight() ?? new Map<string, string>();
      const view = show();
      if (!onDisk(dep.current) && !onDisk(unitLink) && !onDisk(envDropin) && !onDisk(defaultEnablement) &&
          ![...dep.owned.keys()].some(file => file.startsWith(dep.unit_dir + '/') && onDisk(file)) &&
          !kitchenPaths.some(file => kitchen?.present(file) ?? onDisk(file)) && retiredView(view)) {
        facts.classification = 'absent'; facts.confirmed = true; return;
      }
      if (build === null || view === null) return conflict('no owned release or manager identity to retire');
      const buildRecord = dep.owned.get(build);
      if (!buildRecord || buildRecord.get('kind') !== 'directory' || !dep._matches(build, buildRecord))
        return conflict('the deployed build is not a manifest-owned directory');
      const units = dep._units(build, dep._lock(build, true));
      if (units.size !== 1 || !units.has(unit)) return conflict('retire requires exactly the named managed unit');
      const installed = new Map([...dep._artifacts(units, build), ...dep._enable_links(unit, units.get(unit)!)]);
      const engine = [...installed].filter(([file]) => file.startsWith(dep.unit_dir + '/') || (dep.stable !== null && file === dep.launcher)).flatMap(([file, [record]]) => {
        // An install-only deployment has no enablement links. A present unowned link is not adopted.
        if (!dep.owned.has(file) && !onDisk(file) && file !== envDropin && file !== unitLink) return [];
        // stable_launch: the stable unit (no UnsetEnvironment=) and the root's launcher (no removal of `.refused` as a
        // check begins) an earlier Kitchen release wrote are the engine's own when the record holds exactly those bytes;
        // each is retired as recorded, and no other bytes are accepted.
        const former = dep.former_artifacts.get(file), owned = dep.owned.get(file);
        const held = owned !== undefined && (eq(owned, record) || (former !== undefined && eq(owned, Deployment._file_record(former))));
        if (!held) return conflict('an installed artifact has no matching ownership record');
        return [entryOf(file, owned)];
      });
      engine.push(entryOf(dep.current, held!));
      journal = { version: 1, unit, build, manager: view, engine, kitchen: kitchenPaths.flatMap(file =>
        approved.has(file) ? [{ path: file, kind: 'file', sha256: approved.get(file)! }] : []) };
      validate(journal);
      facts.build_dir = build;
      checkArtifacts(journal);
      beforeStop(journal, view);
      if (!onDisk(dep.current)) return conflict('the deployed pointer is missing outside a retirement');
      facts.classification = 'deployed';
      make_directory(keep);
      const bytes = JSON.stringify(journal) + '\n';
      if (Buffer.byteLength(bytes) > PRIVATE_LIMIT) return conflict('retire journal exceeds the record limit');
      // Whole or not at all: a journal cut in its writing (a full disk) could be neither followed nor replaced.
      const written = journalFile + '.new';
      fs.rmSync(written, { force: true });
      const fd = fs.openSync(written, 'wx', 0o400);
      try { fs.fchmodSync(fd, 0o400); fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(written, journalFile);
      note('retire journal ' + journalFile);
      syncDirectory(keep);
      checkpoint?.('journaled');
    }

    const j = journal;
    checkArtifacts(j); // Including every kitchen file, before removing any engine file.
    let view = show();
    if (step === null && resuming && retiredView(view) && remaining(j).length === 0) {
      // Crash between deleting the final checkpoint and journal. Never grant stop permission here.
      step = 'reloaded';
    }
    if (step === null) {
      // Recheck bytes after the manager round trip, as well as immediately before unlinks.
      checkArtifacts(j);
      const confirmed = beforeStop(j, view);
      if (running(confirmed)) {
        try { dep.runner([...dep.systemctl, 'stop', unit], { stdin: 'ignore', timeout: 120000 }); }
        catch { return unconfirmed(); }
        facts.stopped = true;
        note('stopped ' + unit);
        checkpoint?.('after-stop');
        view = show();
        if (view === null || !isStopped(view) || view.LoadState !== 'loaded' || view.FragmentPath !== j.manager.FragmentPath)
          return unconfirmed();
      }
      setStep('stopped');
      step = 'stopped';
    } else if (!mayReload(j, view)) return conflict('the unit is not positively stopped after the checkpoint; no stop sent');

    if (step !== 'stopped' && heldEngineArtifacts(j).length !== 0) {
      // An exact journaled artifact may have reappeared. Reconcile it and reload again, never reauthorize stop.
      setStep('stopped');
      step = 'stopped';
    }
    if (step === 'stopped') {
      for (const e of j.engine) {
        checkArtifacts(j);
        if (!onDisk(e.path)) {
          if (!dep.owned.has(e.path)) continue; // Absent on disk and already absent from manifest.
          // A narrowly authorized unlink/manifest gap. Nothing in apply uses this exception.
          dep.owned.delete(e.path);
          dep._save_ownership(true);
          note('reconciled ownership ' + e.path);
        } else {
          // Ownership was already checked against the immutable journal; no new entry is published.
          if (!dep.owned.has(e.path)) dep.owned.set(e.path, pyRecord(e));
          try {
            dep._remove(e.path, () => {
              note('removed ' + e.path);
              syncDirectory(path.dirname(e.path));
              checkpoint?.('unlinked', e.path);
            });
          } catch (error) {
            if (error instanceof DeployError) return conflict('a managed artifact changed during retirement');
            throw error;
          }
          checkpoint?.('artifact-removed', e.path);
        }
      }
      setStep('removed'); step = 'removed';
      checkpoint?.('removed');
    }
    // Check the engine set again before reload, including any late recreation.
    if (heldEngineArtifacts(j).length !== 0) return conflict('retired artifacts reappeared after the removal checkpoint');
    // Once more where the manager still shows the unit after a reload: it may not have taken that up.
    if (step === 'removed' || (!retiredView(show()) && mayReload(j, show()))) {
      checkArtifacts(j);
      if (!mayReload(j, show())) return conflict('the unit changed after the stopped checkpoint; no stop sent');
      try { dep.runner([...dep.systemctl, 'daemon-reload'], { stdin: 'ignore', timeout: 120000 }); }
      catch { return unconfirmed(); }
      note('service manager reloaded');
      dep._save_ownership(true);
      setStep('reloaded');
      checkpoint?.('reloaded');
    }
    if (!retiredView(show())) return unconfirmed();
    checkArtifacts(j);
    if (heldEngineArtifacts(j).length !== 0) return conflict('a retired engine artifact reappeared before confirmation');
    for (const e of j.kitchen) {
      if (e.kind === 'file' && kitchen!.present(e.path)) kitchen!.remove(e.path, e.sha256, note);
    }
    if (kitchen) {
      dep._safe_parent(path.join(dropinDir, '.path-check'));
      try {
        fs.rmdirSync(dropinDir);
        note('removed ' + dropinDir);
        syncDirectory(dep.unit_dir);
      } catch (error) {
        if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      }
    }
    if (kitchen && !stableJournal(j)) {
      // Nothing retains authority over the connector secret files' names: the files stay, since nothing proves each is
      // still the one the engine wrote, and their identity record goes. The next start refuses any file it finds there.
      // stable_launch: the files and their record are the release's own (<build>/secret-files): retained with it.
      const record = dep._secret_identity_path();
      dep._safe_parent(record);
      if (onDisk(record)) {
        fs.unlinkSync(record);
        syncDirectory(path.dirname(record));
        note('removed ' + record);
      }
    }
    if (onDisk(stepFile)) {
      fs.unlinkSync(stepFile);
      syncDirectory(keep);
    }
    fs.unlinkSync(journalFile);
    note('cleared retire journal ' + journalFile);
    syncDirectory(keep);
    facts.confirmed = true;
  } catch (error) {
    if (error instanceof DeployError && (error.code === 'E_UNIT_CONFLICT' || error.code === 'E_UNIT')) throw error;
    if (facts.changes.length === 0) return conflict('the retire journal, deployed release or its artifacts could not be verified');
    return unconfirmed();
  } finally {
    if (journal) {
      try { facts.remaining = remaining(journal); } catch { /* an invalid journal never supplies receipt paths */ }
    }
  }
}
