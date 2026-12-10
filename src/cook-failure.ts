/**
 * What a failed cook step last wrote, kept for the operator. Not in the oracle (`connectome_cook.py` discards it).
 *
 * Nothing a command writes crosses the adapter boundary: the envelope and the receipt hold closed words and, since this
 * file exists, the path of it. The output itself stays on the host, in the build that failed, readable by the account
 * alone: `cook-failure.log`, mode 0600, the last 64 KiB of the command's stderr. The next prepare of the same request
 * discards an incomplete build whole, this file with it; a prepared build never has one.
 *
 * The file is made, never replaced or followed: the build must be a directory of this account with no symbolic link on
 * its path, and the name must not exist (`O_EXCL`, `O_NOFOLLOW`), so a name a command left there, a link included, ends
 * the attempt and nothing is written through it. Keeping the output is best effort; the closed diagnostic is the answer
 * either way.
 */
import fs from 'node:fs';
import path from 'node:path';

export const FAILURE_LOG = 'cook-failure.log';
export const FAILURE_TAIL_BYTES = 65536;

// Userinfo of a URL (what stands between `://` and the at-sign before the host): cook withholds Git's own output, and no
// credential belongs in a URL here, but a tool's error may repeat one it was given.
const USERINFO = /(:\/\/)[^/\s@]+@/gu;

/** Keep the end of `stderr` in the failed build. Returns whether the file was written. */
export function keep(build: string, stderr: Uint8Array): boolean {
  let fd: number | null = null;
  try {
    const directory = fs.lstatSync(build);
    if (!directory.isDirectory() || directory.uid !== process.getuid!() || fs.realpathSync(build) !== build) return false;
    const from = Math.max(0, stderr.length - FAILURE_TAIL_BYTES);
    // One byte is one character (latin-1), so the bytes that are not withheld are written as they came.
    const text = Buffer.from(stderr.buffer, stderr.byteOffset + from, stderr.length - from).toString('latin1');
    fd = fs.openSync(path.join(build, FAILURE_LOG),
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    fs.fchmodSync(fd, 0o600);
    fs.writeFileSync(fd, Buffer.from(text.replace(USERINFO, '$1[withheld]@'), 'latin1'));
    return true;
  } catch {
    return false;
  } finally {
    if (fd !== null) try { fs.closeSync(fd); } catch { /* nothing to do */ }
  }
}

/** The path of the kept output of a failed build, where it is the private file `keep` makes; null otherwise. Never its content. */
export function kept(build: string, uid: number): string | null {
  try {
    const file = path.join(build, FAILURE_LOG), info = fs.lstatSync(file);
    return info.isFile() && info.uid === uid && info.nlink === 1 && (info.mode & 0o7777) === 0o600 ? file : null;
  } catch {
    return null;
  }
}
