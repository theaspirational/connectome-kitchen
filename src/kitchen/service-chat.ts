import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { KitchenError } from './errors.js';
import { isPackedHost, isPrebuilt, type Declaration } from './decl.js';
import { hostBun } from './prebuilt.js';
import type { Outcome } from './ops.js';

// Diagnostic candidate for the observed Linux x64 TCG guest. Check the
// deployed runtime, which can differ from the Bun executing Kitchen.
// The CPU brand is a hint, never a prerequisite or an admission check.
function reduceJit(runtime?: { version?: unknown; sha256?: unknown }): boolean {
  if (process.platform !== 'linux' || process.arch !== 'x64' || runtime?.version !== '1.5.0'
      || runtime.sha256 !== '323303f7f3d43ff465f76d452a6a3a4a95c1493f76a4441b3f819f9a4e197f63') return false;
  try {
    const cpus = os.cpus();
    return cpus.length > 0 && cpus.every(cpu => cpu.model.trim() === 'QEMU TCG CPU version 2.5+');
  } catch { return false; }
}

/** Only the released Host knows its terminal protocol and renderer. */
export function serviceChat(decl: Declaration, app: string, pid: string, terminal: number, term: string, uid: number, runtime?: { version?: unknown; sha256?: unknown }, bun = hostBun(decl, path.dirname(app))): Outcome {
  const script = path.join(app, 'src', 'attach.ts');
  const st = fs.lstatSync(script, { throwIfNoEntry: false });
  if (!st?.isFile() || st.uid !== uid || (st.mode & 0o022) || fs.realpathSync(script) !== script)
    throw new KitchenError('E_CHECK', 'The deployed Host lacks a usable native TUI client. Update the Host before attaching.');
  const ours = isPrebuilt(decl.pins.host) || isPackedHost(decl.pins.host), flags = ours ? ['--no-install', '--config=/dev/null'] : [];
  const child = spawnSync(bun, [...flags, '--no-env-file', script, pid], {
    cwd: app, stdio: [terminal, 1, 2],
    env: { HOME: decl.home, USER: decl.user, LOGNAME: decl.user, PATH: '/usr/local/bin:/usr/bin:/bin',
      // Diagnostic control only. Keep Bun FFI available to the native renderer.
      ...(ours && reduceJit(runtime) ? { BUN_JSC_useBaselineJIT: 'false' } : {}),
      DATA_DIR: decl.paths.data_dir, TERM: term, LANG: 'C.UTF-8' },
  });
  if (child.status !== 0 && child.signal !== 'SIGINT') {
    const reason = child.signal ? `signal ${child.signal}`
      : child.status !== null ? `exit ${child.status}` : 'launch or wait failed';
    throw new KitchenError('E_FAILED', `Connectome TUI failed (${reason}). Check conversation history before resending.`);
  }
  return { status: 0, core: { changed: false, attached: true } };
}
