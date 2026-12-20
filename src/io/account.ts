import fs from 'node:fs';
import os from 'node:os';
import { spawnSync } from 'node:child_process';

export interface AccountInfo { uid: number; gid: number; username: string; homedir: string; shell: string | null }

let cached: AccountInfo | undefined;

/**
 * The effective account's entry in the password database (getpwuid), never HOME or USER from the environment: inherited
 * variables cannot choose the account. Node's `os.userInfo()` reads the database; Bun's takes the home directory and the
 * name from HOME and USER, so on Bun the entry is read with getent(1), which follows NSS, or else from /etc/passwd.
 */
export function accountInfo(): AccountInfo {
  if (cached) return cached;
  const uid = process.geteuid!();
  if (process.versions['bun'] === undefined) {
    const info = os.userInfo();
    return cached = { uid: info.uid, gid: info.gid, username: info.username, homedir: info.homedir, shell: info.shell };
  }
  let line: string | undefined;
  const out = spawnSync('/usr/bin/getent', ['passwd', String(uid)], { cwd: '/', encoding: 'utf8', env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
    timeout: 10_000, killSignal: 'SIGKILL', maxBuffer: 1 << 16, stdio: ['ignore', 'pipe', 'ignore'] });
  if (out.status === 0) line = out.stdout.split('\n')[0];
  else try { line = fs.readFileSync('/etc/passwd', 'utf8').split('\n').find(entry => entry.split(':')[2] === String(uid)); } catch { /* none */ }
  const fields = line?.split(':');
  if (!fields || fields.length !== 7 || fields[2] !== String(uid) || !fields[0] || !fields[5]!.startsWith('/'))
    throw new Error('getpwuid(): uid not found: ' + uid);
  return cached = { uid, gid: Number(fields[3]), username: fields[0]!, homedir: fields[5]!, shell: fields[6] || null };
}
