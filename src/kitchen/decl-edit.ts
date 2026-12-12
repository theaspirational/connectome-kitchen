/** Safe snapshot and compare-and-replace for an installer or update declaration edit. */
import fs from 'node:fs';
import path from 'node:path';
import { atomicRename } from './atomic.js';
import { realHost } from '../io/host.js';
import { KitchenError } from './errors.js';
import { readBoundedFd } from './inputs.js';
import { DECL_LIMIT } from './ops.js';
import { requireAncestors } from './state.js';

type Info = fs.BigIntStats;
export interface DeclarationSnapshot { file: string; info: Info; bytes: Buffer; }
const noFollow = fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;
const fields = (info: Info) => [info.dev, info.ino, info.mode, info.uid, info.gid, info.nlink, info.size, info.mtimeNs, info.ctimeNs];
function same(a: Info, b: Info): boolean {
  const other = fields(b);
  return fields(a).every((value, index) => value === other[index]);
}
const changed = () => new KitchenError('E_DECL', 'the declaration changed since it was read; it was not replaced');

export function snapshotDeclaration(file: string): DeclarationSnapshot {
  file = path.resolve(file);
  const uid = process.geteuid!();
  requireAncestors(file, uid, realHost);
  try {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | noFollow);
    try {
      const info = fs.fstatSync(fd, { bigint: true });
      if (!info.isFile() || info.uid !== BigInt(uid) || info.nlink !== 1n || (info.mode & 0o022n) !== 0n)
        throw new Error('unsafe file');
      const bytes = readBoundedFd(fd, DECL_LIMIT);
      if (!same(info, fs.lstatSync(file, { bigint: true }))) throw changed();
      return { file, info, bytes };
    } finally { fs.closeSync(fd); }
  } catch (error) {
    if (error instanceof KitchenError) throw error;
    throw new KitchenError('E_DECL', 'a declaration edit needs a real, single-linked file of this account, at most 1 MiB');
  }
}

export function assertDeclaration(snapshot: DeclarationSnapshot): void {
  let now: DeclarationSnapshot;
  try { now = snapshotDeclaration(snapshot.file); } catch { throw changed(); }
  if (!same(now.info, snapshot.info) || !now.bytes.equals(snapshot.bytes)) throw changed();
}

export function distinctReceipt(file: string, receipt: string | null): void {
  if (receipt === null) return;
  const entry = (name: string): string => {
    const absolute = path.resolve(name);
    try { return path.join(fs.realpathSync(path.dirname(absolute)), path.basename(absolute)); }
    catch { return absolute; }
  };
  const other = entry(receipt);
  let real = file;
  try { real = fs.realpathSync(file); } catch { /* unusable declaration */ }
  if (other === entry(file) || other === real)
    throw new KitchenError('E_CONTRACT', '--receipt must not name the declaration');
}

// Linux has no inode-conditional rename. Use exchange, not a rename that destroys the
// displaced entry: a last-moment racing name is put back if the candidate is still ours.
// No ordinary kitchen writer can race this (we hold the kitchen lock); a non-cooperating
// same-account writer must not work on either path during the exchange/confirmation.
function displacedMatches(staged: string, previous: DeclarationSnapshot): boolean {
  try {
    const displaced = snapshotDeclaration(staged);
    // Exchange updates ctime. All other fields and the entire contents must match.
    const expected = fields(previous.info).slice(0, -1), actual = fields(displaced.info);
    return expected.every((value, i) => value === actual[i]) && displaced.bytes.equals(previous.bytes);
  } catch { return false; }
}

/** The new bytes and metadata are complete before touching the live entry. */
export function replaceDeclaration(previous: DeclarationSnapshot, bytes: Buffer, bun: string): DeclarationSnapshot {
  if (bytes.length > DECL_LIMIT) throw new KitchenError('E_DECL', 'the candidate declaration exceeds 1 MiB');
  const { file, info } = previous, parent = path.dirname(file);
  assertDeclaration(previous);
  const scratch = fs.mkdtempSync(path.join(parent, '.kitchen-declaration-'));
  const staged = path.join(scratch, 'declaration');
  let retain = false;
  try {
    const fd = fs.openSync(staged, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, bytes);
      const made = fs.fstatSync(fd, { bigint: true });
      if (made.uid !== info.uid || made.gid !== info.gid) fs.fchownSync(fd, Number(info.uid), Number(info.gid));
      fs.fchmodSync(fd, Number(info.mode & 0o7777n));
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    const candidate = fs.lstatSync(staged, {bigint: true});
    assertDeclaration(previous);
    retain = true;
    const swap = atomicRename(bun, staged, file, 'exchange');
    if (swap !== 'renamed') {
      retain = swap === 'unknown';
      if (swap === 'missing') throw changed();
      throw new KitchenError('E_DECL', retain ? 'declaration replacement could not be confirmed, inspect ' + scratch
        : 'atomic declaration replacement requires Bun and Linux renameat2 exchange');
    }
    if (!displacedMatches(staged, previous)) {
      const current = fs.lstatSync(file, {bigint: true, throwIfNoEntry: false});
      if (current?.dev === candidate.dev && current.ino === candidate.ino && atomicRename(bun, staged, file, 'exchange') === 'renamed') {
        retain = false;
        throw changed();
      }
      throw new KitchenError('E_DECL', 'declaration changed during exchange, inspect ' + scratch);
    }
    const published = snapshotDeclaration(file);
    if (published.info.dev !== candidate.dev || published.info.ino !== candidate.ino || !published.bytes.equals(bytes))
      throw new KitchenError('E_DECL', 'declaration changed after exchange, inspect ' + scratch);
    retain = false;
    return published;
  } finally {
    if (!retain) {
      try { fs.unlinkSync(staged); } catch { /* absent or replaced; never recursively remove */ }
      try { fs.rmdirSync(scratch); } catch { /* another entry is left alone */ }
    }
  }
}

export function syncDeclarationDirectory(file: string): void {
  const fd = fs.openSync(path.dirname(file), fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | noFollow);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
