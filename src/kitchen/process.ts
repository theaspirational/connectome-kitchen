import fs from 'node:fs';
import { accountInfo } from '../io/account.js';
import { MAC } from '../io/platform.js';

/** Every process of an agent uses the same real directory: macOS's own TMPDIR is per login session, and /tmp is a link. */
export const MAC_TMPDIR = '/private/tmp';

/** Systemd's user-manager location and the effective account, never the inherited shell environment. */
export function resetEnvironment(): void {
  const { homedir, username, uid } = accountInfo();
  const runtime = '/run/user/' + uid;
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, {
    HOME: homedir, USER: username, LOGNAME: username, PATH: '/usr/bin:/bin', LC_ALL: 'C',
    ...(MAC && { TMPDIR: MAC_TMPDIR }),
    XDG_RUNTIME_DIR: runtime, DBUS_SESSION_BUS_ADDRESS: 'unix:path=' + runtime + '/bus',
  });
}

/**
 * Node has no public dup2 API. Reject the system-CA worker at entry instead of racing its file opens
 * between close(0) and open(/dev/null). Check both flag spellings and the Node v24 environment alias.
 */
export function hasSystemCAStartup(): boolean {
  const flag = /(?:^|\s)--use[-_]system[-_]ca(?:[=\s]|$)/u;
  return process.env.NODE_USE_SYSTEM_CA === '1' || process.execArgv.some(word => flag.test(word)) ||
    flag.test((process.env.NODE_OPTIONS ?? '').replaceAll('"', ''));
}

/** The engine has direct subprocess calls as well as those that use kitchen's runner. */
export function nullStdin(): void {
  try { fs.closeSync(0); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EBADF') throw error; }
  const fd = fs.openSync('/dev/null', 'r');
  if (fd !== 0) { fs.closeSync(fd); throw new Error('could not replace stdin'); }
}

/** A declared private installation can use a subtree; inherited HOME cannot choose the account. */
export function isAccountHome(home: string): boolean {
  const account = accountInfo().homedir;
  return home === account || home.startsWith(account + '/');
}
