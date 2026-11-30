import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

/** Bounded manager reads; a failed or ambiguous answer is not positive evidence. */
export function showUnit(systemctl: readonly string[], unit: string, property: string, timeout = 5000): string | null {
  const result = spawnSync(systemctl[0]!, [...systemctl.slice(1), 'show', '-p', property, '--value', unit],
    { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', timeout, killSignal: 'SIGKILL', maxBuffer: 64 << 10 });
  return result.status === 0 ? result.stdout.trim() : null;
}

/** One manager view: do not assemble stop permission from properties of different invocations. */
export function showUnitProperties<const P extends string>(
  systemctl: readonly string[], unit: string, properties: readonly P[],
): Record<P, string> | null {
  const result = spawnSync(systemctl[0]!, [...systemctl.slice(1), 'show', '-p', properties.join(','), '--all', unit],
    { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 64 << 10 });
  if (result.status !== 0) return null;
  const values = new Map<string, string>();
  for (const line of result.stdout.trimEnd().split('\n')) {
    const cut = line.indexOf('='), key = line.slice(0, cut);
    if (cut < 0 || values.has(key) || !properties.includes(key as P)) return null;
    values.set(key, line.slice(cut + 1));
  }
  return values.size === properties.length ? Object.fromEntries(values) as Record<P, string> : null;
}

export const isStopped = (unit: Readonly<Record<string, string | null>>): boolean =>
  (unit['ActiveState'] === 'inactive' || unit['ActiveState'] === 'failed') &&
  (unit['SubState'] === 'dead' || unit['SubState'] === 'failed') && unit['MainPID'] === '0';

export const RELEASE_PROPERTIES = ['LoadState', 'FragmentPath', 'DropInPaths', 'EnvironmentFiles', 'NeedDaemonReload'] as const;

/** Systemd can report the lookup path of a linked unit, not the build file it opened.
 * That path is stable across releases. Use the manager's loaded release-specific environment
 * file as well: reading the symlink alone would misidentify a cached previous definition.
 * Only the single non-optional managed environment file is unambiguous release evidence. */
export function showsRelease(view: Readonly<Record<typeof RELEASE_PROPERTIES[number], string>>,
  link: string, source: string, environmentFile: string): boolean {
  return view.LoadState === 'loaded' && (view.FragmentPath === link || view.FragmentPath === source) &&
    view.DropInPaths.split(/\s+/u).includes(link + '.d/90-connectome-env.conf') &&
    view.EnvironmentFiles === environmentFile + ' (ignore_errors=no)';
}

/** Separately prove that the installed link is direct and still resolves to the expected file. */
export function releaseLinkMatches(link: string, source: string): boolean {
  try { return fs.readlinkSync(link) === source && fs.realpathSync(link) === source && fs.lstatSync(source).isFile(); }
  catch { return false; }
}

export function pidGone(pid: string): boolean {
  if (pid === '0') return true;
  if (!/^[1-9][0-9]{0,9}$/u.test(pid) || Number(pid) > 0x7fffffff) return false;
  try { process.kill(Number(pid), 0); return false; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; }
}
