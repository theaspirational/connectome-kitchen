import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { KitchenError } from './errors.js';
import { isPrebuilt, type Declaration } from './decl.js';
import { hostBun } from './prebuilt.js';
import type { Outcome } from './ops.js';

/** Only the released Host knows its terminal protocol and renderer. */
export function serviceChat(decl: Declaration, app: string, pid: string, terminal: number, term: string, uid: number): Outcome {
  const script = path.join(app, 'src', 'attach.ts');
  const st = fs.lstatSync(script, { throwIfNoEntry: false });
  if (!st?.isFile() || st.uid !== uid || (st.mode & 0o022) || fs.realpathSync(script) !== script)
    throw new KitchenError('E_CHECK', 'The deployed Host lacks a usable native TUI client. Update the Host before attaching.');
  const flags = isPrebuilt(decl.pins.host) ? ['--no-install', '--config=/dev/null'] : [];
  const child = spawnSync(hostBun(decl, path.dirname(app)), [...flags, '--no-env-file', script, pid], {
    cwd: app, stdio: [terminal, 1, 2],
    env: { HOME: decl.home, USER: decl.user, LOGNAME: decl.user, PATH: '/usr/local/bin:/usr/bin:/bin',
      DATA_DIR: decl.paths.data_dir, TERM: term, LANG: 'C.UTF-8' },
  });
  if (child.status !== 0 && child.signal !== 'SIGINT')
    throw new KitchenError('E_FAILED', 'Connectome TUI could not attach or exited unsuccessfully');
  return { status: 0, core: { changed: false, attached: true } };
}
