/** The CLI's local artifacts are part of the engine's retire transaction, but not its ownership manifest. */
import fs from 'node:fs';
import path from 'node:path';
import { DeployError, run, syncDirectory } from '../deploy.js';
import { dispatch } from '../engine.js';
import { onDisk, retirementBytes, type RetireOptions } from '../retire.js';
import { canonical, dict } from '../pylike/pydump.js';
import { lockKitchen, readAdmitted, stableLaunchArgv, type Caller, type Outcome } from './ops.js';
import { guardArgv } from './guard.js';
import { boundary } from './run-boundary.js';
import { sha256 } from './recipe.js';
import { locatorMatches, locatorPath } from './release.js';
import { renameNoReplace, stateTargets } from './state.js';

const conflict = (): never => { throw new DeployError('the local check artifacts do not match their ownership records', 'E_UNIT_CONFLICT'); };

export function remove(caller: Caller): Outcome {
  const { layer, keep, unit } = caller, { paths, tools } = layer;
  const dropin = path.join(paths.unit_dir, unit + '.d', '50-kitchen-local-check.conf');
  const record = path.join(keep, 'local-check.json'), locator = locatorPath(keep);
  const files = [dropin, record, locator];
  const aside = (file: string) => path.join(path.dirname(file), '.' + path.basename(file) + '.retiring');
  const mode = (file: string) => file === record ? 0o600 : file === locator ? 0o400 : undefined;
  const bytes = (file: string, actual = file) => retirementBytes(actual, 1 << 20, mode(file));
  const present = (file: string) => onDisk(file) || onDisk(aside(file));
  const kitchen: NonNullable<RetireOptions['kitchen']> = {
    paths: files,
    preflight() {
      if (files.some(file => onDisk(aside(file)))) return conflict();
      const approved = new Map<string, string>();
      let digests: string[] = [];
      if (onDisk(record)) {
        const content = bytes(record);
        const data = JSON.parse(content.toString('utf8'));
        if (Object.keys(data).length !== 3 || data.schema !== 'connectome.kitchen-local-check/v1' ||
            data.file !== dropin || !Array.isArray(data.sha256s) || data.sha256s.length < 1 || data.sha256s.length > 8 ||
            !data.sha256s.every((digest: unknown) => typeof digest === 'string' && /^[0-9a-f]{64}$/u.test(digest))) return conflict();
        digests = data.sha256s;
        approved.set(record, sha256(content));
      }
      if (onDisk(dropin)) {
        const digest = sha256(bytes(dropin));
        if (!digests.includes(digest)) return conflict();
        approved.set(dropin, digest);
      }
      if (onDisk(locator)) {
        if (!locatorMatches(keep, layer, caller.uid)) return conflict();
        approved.set(locator, sha256(bytes(locator)));
      }
      return approved;
    },
    present,
    matches(file, digest) {
      const held = aside(file);
      if (onDisk(file) && onDisk(held)) return false;
      try { return sha256(bytes(file, onDisk(held) ? held : file)) === digest; } catch { return false; }
    },
    remove(file, digest, changed) {
      // As in first-start rollback: move without replacement, check what was moved, and only unlink those bytes.
      // A deterministic aside lets a killed process's successor verify and finish the same rename.
      const held = aside(file);
      if (!kitchen.matches(file, digest)) return conflict();
      if (!onDisk(held) && renameNoReplace(tools.bun, file, held) !== 'renamed') return conflict();
      let ours = false;
      try { ours = sha256(bytes(file, held)) === digest; } catch { /* refuse */ }
      if (!ours) {
        if (renameNoReplace(tools.bun, held, file) === 'exists') changed('foreign file kept at ' + held);
        return conflict();
      }
      fs.unlinkSync(held);
      changed('removed ' + file);
      syncDirectory(path.dirname(file));
    },
  };
  // A stable unit (a file of its own, no link into a build) is retired with the root's launcher. Remove deletes
  // no release: every build stays, the one `admitted` names with its check revisions and its own secret files included,
  // and so do `admitted`, `launch.nonce` and a `launch.hold`. A start remove stops cannot use anything else.
  const unitFile = path.join(paths.unit_dir, unit);
  const stable = (() => { try { return fs.lstatSync(unitFile).isFile(); } catch { return false; } })();
  const admitted = stable ? readAdmitted(paths.root, caller.uid) : null;
  const retained = {
    builds: path.join(paths.root, 'builds'), engine_state: path.join(paths.root, 'state'),
    // Connector secret files are kept (never deleted without proof they are the engine's); the next start refuses them.
    secret_files: stable ? path.join(paths.root, 'builds', '<id>', 'secret-files') : path.join(paths.root, 'state', 'secret-files'),
    ...(stable ? { launch: { admitted: admitted?.release ?? null, records: ['admitted', 'launch.nonce', 'launch.hold'].map(leaf => path.join(paths.root, leaf)) } } : {}),
    data_dir: paths.data_dir, state: paths.state,
    resources: 'extends' in layer ? Object.values(paths.resources ?? {}) : stateTargets(layer).filter(target => target.kind !== 'data_dir').map(target => target.path),
    secrets_file: paths.secrets_file, store: layer.inputs.dir,
    cook_checkout: path.join(paths.base, '.kitchen', 'cook', ...('extends' in layer || !layer.pins.cook ? [] : [layer.pins.cook.commit])),
  };
  const fd = onDisk(keep) ? lockKitchen(caller) : null;
  try {
    // Only the instance's location/manager is needed. No template, recipe, store, secrets, plugin, or cook is opened.
    // The engine reads the deployed lock on a fresh retirement, not these compatibility fields of the apply envelope.
    const guard = guardArgv(unit, tools.systemctl, 'remove', fd === null ? '/dev/null' : path.join(keep, 'systemctl-calls.log'));
    const request = dict({
      base: paths.base, root: paths.root, unit_dir: paths.unit_dir,
      config: dict({ name: layer.name, state_dir: paths.data_dir, secrets_file: paths.secrets_file }),
      versions: dict({}),
      engines: dict({ cook: dict({ entrypoint: '/dev/null', runtime: '/dev/null', bun: '/dev/null', node: process.execPath }) }),
      systemctl: guard,
    });
    const [receipt, status] = dispatch(dict({ contract: 'connectome.kitchen/v1', command: 'retire', request }), null, {
      ...(caller.host ? { host: caller.host } : {}),
      kitchen_secrets: { register: caller.scrubber.register },
      ...(stable ? { stable_launch: { check: stableLaunchArgv(keep) } } : {}),
      retire: { kitchen, ...(caller.retireCheckpoint ? { checkpoint: caller.retireCheckpoint } : {}) },
      run: boundary({ guard }, run),
    });
    const core = JSON.parse(canonical(receipt.get('core')!)) as Outcome['core'];
    if (Array.isArray(core['changes'])) caller.changes.push(...core['changes'] as string[]);
    return { status, core: { ...core, retained } };
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}
