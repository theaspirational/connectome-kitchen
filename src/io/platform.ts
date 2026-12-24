/**
 * The two machines Kitchen runs on: Linux x64 (services and terminal agents) and macOS arm64 (terminal agents only,
 * `launch: tui`; there is no systemd). What the kernels name differently is here; every caller stays the same.
 */
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

export const MAC = process.platform === 'darwin';

/**
 * Where the administrator's root-owned tools live: bun, node, codex and, on macOS, python3.12. On macOS everything
 * Kitchen's prerequisites install is under /opt/connectome, beside the shared store, so nothing lands on the user's PATH
 * and removing that one directory removes it all.
 */
export const ADMIN_BIN = MAC ? '/opt/connectome/bin' : '/usr/local/bin';
export const ADMIN_LIB = MAC ? '/opt/connectome/lib' : '/usr/local/lib';
export const ADMIN_STORE = MAC ? '/opt/connectome/sbin/kitchen-store' : '/usr/local/sbin/kitchen-store';
export const SYSTEM_DIRS: readonly string[] = [ADMIN_BIN, '/usr/bin'];

/**
 * A path that names the open object itself, whatever its name was: procfs on Linux, volfs (device and inode, which the
 * open descriptor keeps from being reused) on macOS. Opening it makes a new open file; a directory's can take a leaf.
 */
export function fdPath(fd: number): string {
  if (!MAC) return '/proc/self/fd/' + fd;
  const info = fs.fstatSync(fd, { bigint: true });
  return '/.vol/' + info.dev + '/' + info.ino;
}

/** A path that opens the terminal behind `fd` anew (its own read position and flags). */
export function terminalPath(fd: number): string {
  if (!MAC) return '/proc/self/fd/' + fd;
  const out = spawnSync('/usr/bin/tty', [], { encoding: 'utf8', stdio: [fd, 'pipe', 'ignore'], timeout: 10_000 });
  const name = out.stdout?.trim() ?? '';
  if (out.status !== 0 || !/^\/dev\/[A-Za-z0-9/]+$/u.test(name)) throw new Error('not a terminal');
  return name;
}

const FLOCK = '/usr/bin/flock';
// flock(2) on the inherited descriptor, as util-linux flock(1) does: the lock belongs to the open file and outlives the child.
const LOCK = `
import { dlopen } from "bun:ffi";
const { symbols } = dlopen("/usr/lib/libSystem.B.dylib", { flock: { args: ["i32", "i32"], returns: "i32" } });
process.exit(symbols.flock(3, Number(process.argv.at(-1))) === 0 ? 0 : 1);
`;
/** The program that takes locks: flock(1) on Linux, the Bun Kitchen runs on on macOS, which has no flock(1). */
export const lockTool = (): string => MAC ? process.execPath : FLOCK;
/** Takes the exclusive lock on `fd`'s open file: 'held' if another holds it and `wait` is false. */
export function lockFd(fd: number, wait: boolean): 'locked' | 'held' {
  const args = MAC ? ['--no-install', '--no-env-file', '--config=/dev/null', '-e', LOCK, wait ? '2' : '6']
    : [...(wait ? [] : ['--nonblock']), '--exclusive', '3'];
  const done = spawnSync(lockTool(), args, { stdio: ['ignore', 'ignore', 'ignore', fd] });
  if (!done.error && done.status === 0) return 'locked';
  if (!done.error && done.status === 1 && !wait) return 'held';
  throw new Error('flock failed');
}
