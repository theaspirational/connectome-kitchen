import fs from 'node:fs';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { MAC } from './platform.js';

export interface AccountInfo { uid: number; gid: number; username: string; homedir: string; shell: string | null }

let cached: AccountInfo | undefined;

/**
 * The effective account's entry in the password database (getpwuid), never HOME or USER from the environment: inherited
 * variables cannot choose the account. Node's `os.userInfo()` reads the database; Bun's takes the home directory and the
 * name from HOME and USER, so on Bun the entry is read with getent(1), which follows NSS, or else from /etc/passwd, and on
 * macOS with `id -P`, which asks Directory Services (its entry has three more fields before the full name).
 */
export function accountInfo(): AccountInfo {
  if (cached) return cached;
  // No numbers on Windows, where Windows itself sets the variables that this reads, and a name there, which may have spaces and any letters, is no account's as the recipes mean it.
  if (process.platform === 'win32') return cached = { uid: 0, gid: 0, username: 'windows', homedir: os.userInfo().homedir, shell: null };
  const uid = process.geteuid!();
  if (process.versions['bun'] === undefined) {
    const info = os.userInfo();
    return cached = { uid: info.uid, gid: info.gid, username: info.username, homedir: info.homedir, shell: info.shell };
  }
  let line: string | undefined;
  const [tool, args] = MAC ? ['/usr/bin/id', ['-P']] : ['/usr/bin/getent', ['passwd', String(uid)]];
  const out = spawnSync(tool as string, args as string[], { cwd: '/', encoding: 'utf8', env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
    timeout: 10_000, killSignal: 'SIGKILL', maxBuffer: 1 << 16, stdio: ['ignore', 'pipe', 'ignore'] });
  if (out.status === 0) line = out.stdout.split('\n')[0];
  else try { line = fs.readFileSync('/etc/passwd', 'utf8').split('\n').find(entry => entry.split(':')[2] === String(uid)); } catch { /* none */ }
  let fields = line?.split(':');
  if (MAC && fields?.length === 10) fields = [...fields.slice(0, 4), ...fields.slice(7)];
  if (!fields || fields.length !== 7 || fields[2] !== String(uid) || !fields[0] || !fields[5]!.startsWith('/'))
    throw new Error('getpwuid(): uid not found: ' + uid);
  return cached = { uid, gid: Number(fields[3]), username: fields[0]!, homedir: fields[5]!, shell: fields[6] || null };
}
