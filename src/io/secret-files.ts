// Path sources are opened without following the leaf or blocking on a FIFO.
import fs from 'node:fs';

export interface OpenedSecret { bytes: Buffer; mode: number; }

export class SecretReadError extends Error {
  constructor(readonly reason: 'mode' | 'size') { super(reason); }
}

/** Read at most limit + 1 bytes (the last byte is only an EOF probe). */
export function boundedSecretBytes(fd: number, limit: number): Buffer {
  const bytes = Buffer.alloc(limit + 1);
  for (let at = 0; at <= limit;) {
    const n = fs.readSync(fd, bytes, at, bytes.length - at, null);
    if (n === 0) return bytes.subarray(0, at);
    at += n;
  }
  throw new SecretReadError('size');
}

/** Return null for a genuinely absent leaf only. Every decision uses the opened file. */
export function openSecretFile(file: string, uid: number, mode?: number, limit?: number): OpenedSecret | null {
  let fd: number;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK | fs.constants.O_NOCTTY); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new SecretReadError('mode');
  }
  try {
    const info = fs.fstatSync(fd), actual = info.mode & 0o7777;
    if (!info.isFile() || info.uid !== uid || info.nlink !== 1 || (mode !== undefined && actual !== mode))
      throw new SecretReadError('mode');
    if (limit !== undefined && info.size > limit) throw new SecretReadError('size');
    return { bytes: limit === undefined ? fs.readFileSync(fd) : boundedSecretBytes(fd, limit), mode: actual };
  } finally { fs.closeSync(fd); }
}
