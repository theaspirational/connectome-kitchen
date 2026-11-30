/** Safe snapshot and compare-and-replace for an installer or update declaration edit. */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { realHost } from '../io/host.js';
import { KitchenError } from './errors.js';
import { readBoundedFd } from './inputs.js';
import { DECL_LIMIT } from './ops.js';
import { sha256 } from './recipe.js';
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
const EXCHANGE = `
import ctypes, hashlib, os, sys

stage, decl = sys.argv[1:3]
expected = tuple(map(int, sys.argv[3:]))
digest = sys.stdin.read()
def fields(s):
    return (s.st_dev, s.st_ino, s.st_mode, s.st_uid, s.st_gid, s.st_nlink, s.st_size, s.st_mtime_ns, s.st_ctime_ns)

def matches(name, exchanged=False):
    try:
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, 'rb') as f:
            before = fields(os.fstat(fd))
            if (before[:-1] != expected[:-1] or (not exchanged and before != expected)):
                return False
            data = f.read((1 << 20) + 1)
            return hashlib.sha256(data).hexdigest() == digest and fields(os.lstat(name)) == before
    except OSError:
        return False

def exchange():
    return rename(-100, os.fsencode(stage), -100, os.fsencode(decl), 2) == 0

if not matches(decl):
    sys.exit(2)
rename = getattr(ctypes.CDLL(None, use_errno=True), "renameat2", None)
if rename is None:
    sys.exit(1)
candidate = fields(os.lstat(stage))[:2]
if not exchange():
    sys.exit(2 if ctypes.get_errno() == 2 else 1)
if matches(stage, exchanged=True):
    sys.exit(0)
try:
    if fields(os.lstat(decl))[:2] == candidate and exchange():
        sys.exit(2)
except OSError:
    pass
sys.exit(3)
`;

/** The new bytes and metadata are complete before touching the live entry. */
export function replaceDeclaration(previous: DeclarationSnapshot, bytes: Buffer, python: string): DeclarationSnapshot {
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
    const swap = spawnSync(python, ['-I', '-S', '-c', EXCHANGE, staged, file, ...fields(info).map(String)],
      { env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' }, input: sha256(previous.bytes), stdio: ['pipe', 'ignore', 'ignore'] });
    if (swap.status === 2) throw changed();
    if (swap.status !== 0) {
      // Unknown child outcome: do not remove a possibly displaced declaration.
      retain = swap.status !== 1;
      throw new KitchenError('E_DECL', retain ? 'declaration replacement could not be confirmed; inspect ' + scratch
        : 'the atomic declaration replacement is unavailable (requires Linux renameat2 exchange)');
    }
    const published = snapshotDeclaration(file);
    if (!published.bytes.equals(bytes)) throw changed();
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
