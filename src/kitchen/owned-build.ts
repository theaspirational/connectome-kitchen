import fs from 'node:fs';
import path from 'node:path';
import { createdIdentity, readSecretsModel, releaseSecretFiles, SECRETS_MODEL_RECORD } from '../deploy.js';
import { openParent } from '../io/fs-safe.js';
import { fdPath } from '../io/platform.js';
import type { Host } from '../io/host.js';
import { openedBytes, RELEASE_RECORD_LIMIT } from './release.js';
import { isObj } from './recipe.js';
import { requireAncestors } from './state.js';
import { parseJson } from './yaml.js';

type Unproved = { status: 'not_owned' | 'absent' | 'unsafe_environment' };
type Owned = { status: 'owned'; file: string; dev: bigint; ino: bigint };
const sameInode = (a: fs.BigIntStats, b: { dev: bigint; ino: bigint }): boolean => a.dev === b.dev && a.ino === b.ino;
const ownedLeaf = (info: fs.BigIntStats, uid: number): boolean => info.isFile() && info.uid === BigInt(uid) && info.nlink === 1n;
const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT';

/** Inspect, or act synchronously on the proven leaf while its parent and file descriptors are pinned. */
export function proveOwnedBuildEnvironment(root: string, id: string, uid: number, host: Host): Unproved | Owned;
export function proveOwnedBuildEnvironment<T>(root: string, id: string, uid: number, host: Host,
  onOwned: (leaf: string, proof: Owned, directoryFd: number) => T): Unproved | T;
export function proveOwnedBuildEnvironment<T>(root: string, id: string, uid: number, host: Host,
  onOwned?: (leaf: string, proof: Owned, directoryFd: number) => T): Unproved | Owned | T {
  if (!/^[0-9a-f]{64}$/u.test(id)) return { status: 'not_owned' };
  const build = path.join(root, 'builds', id);
  const file = path.join(build, 'secrets.env');
  let dir: number | undefined;
  try {
    let anchor: string;
    try {
      requireAncestors(file, uid, host);
      const info = fs.lstatSync(build, { bigint: true });
      if (!info.isDirectory() || info.uid !== BigInt(uid)) return { status: 'not_owned' };
      dir = openParent(file).fd;
      const pinned = fs.fstatSync(dir, { bigint: true });
      if (!sameInode(pinned, info) || pinned.uid !== BigInt(uid)) return { status: 'not_owned' };
      anchor = fdPath(dir);
      const manifestFile = path.join(root, 'state', 'ownership.json');
      requireAncestors(manifestFile, uid, host);
      const manifest = parseJson(openedBytes(manifestFile, uid, 0o600, RELEASE_RECORD_LIMIT).toString('utf8'));
      if (!isObj(manifest) || manifest.version !== 1 || !Array.isArray(manifest.entries) ||
          Object.keys(manifest).length !== 2) return { status: 'not_owned' };
      const entries = manifest.entries.filter(entry => isObj(entry) && entry.path === build);
      const entry = entries[0];
      if (entries.length !== 1 || !isObj(entry) || Object.keys(entry).length !== 2 || entry.kind !== 'directory')
        return { status: 'not_owned' };
      if (openedBytes(path.join(anchor, '.prepared'), uid, 0o600, 64).toString('utf8') !== id)
        return { status: 'not_owned' };
      const bindingFile = path.join(root, 'kitchen', 'releases', id, 'binding.json');
      requireAncestors(bindingFile, uid, host);
      const binding = parseJson(openedBytes(bindingFile, uid, 0o400, RELEASE_RECORD_LIMIT).toString('utf8'));
      if (!isObj(binding) || binding.schema !== 'connectome.kitchen-release-binding/v1' || binding.request_id !== id)
        return { status: 'not_owned' };
    } catch { return { status: 'not_owned' }; }

    const leaf = path.join(anchor, 'secrets.env');
    let fd: number;
    try { fd = fs.openSync(leaf, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); }
    catch (error) { return { status: missing(error) ? 'absent' : 'unsafe_environment' }; }
    try {
      let info: fs.BigIntStats;
      try { info = fs.fstatSync(fd, { bigint: true }); }
      catch { return { status: 'unsafe_environment' }; }
      if (!ownedLeaf(info, uid)) return { status: 'unsafe_environment' };
      const proof: Owned = { status: 'owned', file, dev: info.dev, ino: info.ino };
      return onOwned ? onOwned(leaf, proof, dir!) : proof;
    } finally { fs.closeSync(fd); }
  } finally { if (dir !== undefined) fs.closeSync(dir); }
}

/** Call only after positive confirmation and never for the current build. Never read the values. */
export function removeOwnedBuildEnvironment(root: string, id: string, uid: number, host: Host, onUnlink?: () => void):
  Unproved['status'] | 'removed' | 'cleanup_failed' {
  return proveOwnedBuildEnvironment(root, id, uid, host, (leaf, proof, directoryFd) => {
    try {
      // The kitchen lock serializes kitchen writers. No unlink is conditional on the leaf inode at the syscall boundary.
      const info = fs.lstatSync(leaf, { bigint: true });
      if (!sameInode(info, proof) || !ownedLeaf(info, uid)) return { status: 'unsafe_environment' } as const;
      fs.unlinkSync(leaf);
    } catch (error) { return { status: missing(error) ? 'absent' : 'cleanup_failed' } as const; }
    try { fs.fsyncSync(directoryFd); }
    catch { return { status: 'cleanup_failed' } as const; }
    finally { onUnlink?.(); }
    return { status: 'removed' } as const;
  }).status;
}

export function sweepBuildEnvironments(root: string, current: string, uid: number, host: Host, onUnlink: (id: string) => void) {
  const result = { removed: [] as string[], not_owned: [] as string[], unsafe_environment: [] as string[], cleanup_failed: [] as string[] };
  const builds = path.join(root, 'builds');
  const fd = openParent(path.join(builds, '.scan')).fd;
  try {
    if (fs.fstatSync(fd).uid !== uid) throw new Error('build directory not owned');
    for (const id of fs.readdirSync(fdPath(fd)).sort()) {
      if (id === current) continue;
      const status = removeOwnedBuildEnvironment(root, id, uid, host, () => onUnlink(id));
      if (status !== 'absent') result[status].push(id);
    }
  } finally { fs.closeSync(fd); }
  return result;
}

/**
 * The secrets model, after a confirmed activation of `current` on the stable
 * launcher, or in a root that has held a stable release (after a stable → opt-off switch): Kitchen deletes no secret file
 * of a superseded release. An earlier operation wrote them, and nothing deletes a file it did not create in the same
 * operation (`install` does, after a person's own change of the settings: forgetSupersededSecrets); they are listed (`left`, paths only, never read) for the operator to inspect and delete. `removed` stays
 * empty. The oracle's sweep (sweepBuildEnvironments) runs only for a root that never held a stable release.
 */
export function releaseSecretsLeft(root: string, current: string, uid: number) {
  const result = { removed: [] as string[], left: [] as string[], kept: [current] };
  const builds = path.join(root, 'builds');
  const fd = openParent(path.join(builds, '.scan')).fd;
  let ids: string[];
  try {
    if (fs.fstatSync(fd).uid !== uid) throw new Error('build directory not owned');
    ids = fs.readdirSync(fdPath(fd)).sort();
  } finally { fs.closeSync(fd); }
  for (const id of ids) if (id !== current && /^[0-9a-f]{64}$/u.test(id)) result.left.push(...releaseSecretFiles(path.join(builds, id)));
  result.left.sort();
  return result;
}

/**
 * After a person went through the settings again and `current` runs: the keys in the earlier builds go, so that one they
 * took out is gone, and one they put in anew does not meet its old value there. Only files that the engine's own record
 * proves to be its own, still as it made them. A way back to an earlier build makes them again from the keys of then.
 * The caller holds the kitchen lock. Paths only.
 */
export function forgetSupersededSecrets(root: string, current: string, uid: number): { removed: string[]; left: string[] } {
  const record = readSecretsModel(path.join(root, 'state', SECRETS_MODEL_RECORD), uid), removed: string[] = [], left: string[] = [];
  for (const [file, identity] of record ?? []) {
    const [id, ...rest] = path.relative(path.join(root, 'builds'), file).split('/');
    if (!/^[0-9a-f]{64}$/u.test(id!) || id === current || !(rest.length === 1 ? rest[0] === 'secrets.env' : rest.length === 2 && rest[0] === 'secret-files')) continue;
    try {
      const info = fs.lstatSync(file, { bigint: true });
      if (!ownedLeaf(info, uid) || createdIdentity(info) !== identity) continue;
      fs.unlinkSync(file); removed.push(file);
      if (rest.length === 2) try { fs.rmdirSync(path.dirname(file)); } catch { /* it holds another */ }
    } catch (error) { if (!missing(error)) left.push(file); }
  }
  return { removed, left };
}
