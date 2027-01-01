/** Only this child needs Bun. Run with no project config, install hooks or inherited environment. */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { accountPath } from './account-path.js';
import { ADMIN_BIN, MAC } from '../io/platform.js';

export const SYSTEM_BUN = ADMIN_BIN + '/bun';
/**
 * Where an installer without administrator rights keeps its Buns, each in a folder of its version: an agent goes on with the one
 * it has while another agent, or this program, takes a newer one.
 */
export const OWN_BUNS = '.local/share/connectome/.bun';
/** The Bun that runs this, where it is one of those. */
export function ownBun(home = os.homedir()): string | undefined { return process.execPath.startsWith(path.join(home, OWN_BUNS) + '/') ? process.execPath : undefined; }
const executable = (file: string) => {
  try { return fs.statSync(file).isFile() && (fs.accessSync(file, fs.constants.X_OK), true); } catch { return false; }
};
/**
 * The account's Bun: the first `bun` in an absolute PATH directory, else the fixed system path, one next to the Node
 * binary, or the official installer's ~/.bun/bin/bun. A declaration's `tools.bun` overrides it. The administrator
 * always uses the fixed system path, regardless of the account's PATH.
 */
export function defaultBun(env: NodeJS.ProcessEnv = { PATH: accountPath(), HOME: os.homedir() }): string {
  if (process.geteuid?.() === 0) return SYSTEM_BUN;
  const own = env['HOME'] ? ownBun(env['HOME']) : undefined;
  if (own) return own;
  const onPath = (env['PATH'] ?? '').split(':').filter(dir => path.isAbsolute(dir)).map(dir => path.join(dir, 'bun'));
  const home = env['HOME'] && path.isAbsolute(env['HOME']) ? [path.join(env['HOME'], '.bun', 'bin', 'bun')] : [];
  // On macOS the prerequisites' own Bun comes first: a Homebrew or ~/.bun one is the user's to upgrade.
  return [...(MAC ? [SYSTEM_BUN] : []), ...onPath, SYSTEM_BUN, path.join(path.dirname(process.execPath), 'bun'), ...home].find(executable) ?? SYSTEM_BUN;
}

const CALL = MAC ? `
import { dlopen, ptr, read } from "bun:ffi";
const { symbols } = dlopen("/usr/lib/libSystem.B.dylib", {
  renamex_np: { args: ["ptr","ptr","u32"], returns: "i32" },
  __error: { args: [], returns: "ptr" }
});
const [flag, from, to] = process.argv.slice(1);
const a = Buffer.from(from + "\\0"), b = Buffer.from(to + "\\0");
const errno = symbols.__error();
const rc = symbols.renamex_np(ptr(a), ptr(b), Number(flag));
console.log(rc === 0 ? 0 : read.i32(errno) || -1);
` : `
import { dlopen, ptr, read } from "bun:ffi";
const { symbols } = dlopen("libc.so.6", {
  renameat2: { args: ["i32","ptr","i32","ptr","u32"], returns: "i32" },
  __errno_location: { args: [], returns: "ptr" }
});
const [flag, from, to] = process.argv.slice(1);
const a = Buffer.from(from + "\\0"), b = Buffer.from(to + "\\0");
const errno = symbols.__errno_location();
const rc = symbols.renameat2(-100, ptr(a), -100, ptr(b), Number(flag));
console.log(rc === 0 ? 0 : read.i32(errno) || -1);
`;

/** Distinguish an unavailable operation from an interrupted child with unknown outcome. */
export function atomicRename(bun: string, from: string, to: string, operation: 'publish' | 'exchange') {
  const result = spawnSync(bun, ['--no-install', '--no-env-file', '--config=/dev/null', '-e', CALL,
    // RENAME_NOREPLACE and RENAME_EXCHANGE of renameat2; RENAME_EXCL and RENAME_SWAP of renamex_np.
    MAC ? operation === 'publish' ? '4' : '2' : operation === 'publish' ? '1' : '2', from, to], {
    cwd: '/', env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent', LC_ALL: 'C' },
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30000,
  });
  if (result.status !== 0) return result.error && !result.pid ? 'unavailable' : 'unknown';
  switch (result.stdout.trim()) {
    case '0': return 'renamed';
    case '2': return 'missing';
    case '17': case '39': case '66': return 'exists';
    default: return /^\d+$/u.test(result.stdout.trim()) ? 'unavailable' : 'unknown';
  }
}
