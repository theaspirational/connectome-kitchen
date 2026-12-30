import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

/** Bounded manager reads; a failed or ambiguous answer is not positive evidence. */
export function showUnit(systemctl: readonly string[], unit: string, property: string, timeout = 5000): string | null {
  const result = spawnSync(systemctl[0]!, [...systemctl.slice(1), 'show', '-p', property, '--value', unit],
    { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', timeout, killSignal: 'SIGKILL', maxBuffer: 64 << 10 });
  return result.status === 0 ? result.stdout.trim() : null;
}

/** Properties systemd prints as one line per entry and omits, even under --all, when empty (systemd 255:
 * `show -p EnvironmentFiles --all` prints no line for a unit without one). Entries are joined with a newline,
 * so several files never equal one expected value. Every other property must appear exactly once. */
const LIST_PROPERTIES: ReadonlySet<string> = new Set(['EnvironmentFiles']);

/** One manager view: do not assemble stop permission from properties of different invocations. */
export function showUnitProperties<const P extends string>(
  systemctl: readonly string[], unit: string, properties: readonly P[],
): Record<P, string> | null {
  const result = spawnSync(systemctl[0]!, [...systemctl.slice(1), 'show', '-p', properties.join(','), '--all', unit],
    { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 64 << 10 });
  if (result.status !== 0) return null;
  return parseShow(result.stdout, properties);
}

/** Parse `systemctl show -p A,B --all` output; null unless every requested scalar property appears exactly once. */
export function parseShow<const P extends string>(stdout: string, properties: readonly P[]): Record<P, string> | null {
  const values = new Map<string, string>();
  for (const property of properties) if (LIST_PROPERTIES.has(property)) values.set(property, '');
  const seen = new Set<string>();
  for (const line of stdout.trim() === '' ? [] : stdout.trimEnd().split('\n')) {
    const cut = line.indexOf('='), key = line.slice(0, cut);
    if (cut < 0 || !properties.includes(key as P)) return null;
    if (LIST_PROPERTIES.has(key)) {
      const value = line.slice(cut + 1);
      values.set(key, seen.has(key) ? values.get(key) + '\n' + value : value);
    } else {
      if (values.has(key)) return null;
      values.set(key, line.slice(cut + 1));
    }
    seen.add(key);
  }
  return values.size === properties.length ? Object.fromEntries(values) as Record<P, string> : null;
}

export const isStopped = (unit: Readonly<Record<string, string | null>>): boolean =>
  (unit['ActiveState'] === 'inactive' || unit['ActiveState'] === 'failed') &&
  (unit['SubState'] === 'dead' || unit['SubState'] === 'failed') && unit['MainPID'] === '0';

/** The manager is starting the unit by itself: it waits for the next run after one that failed (launchd ten seconds each time, without
 * a limit), or the check before that run is under way. The unit has no main process then, so there is no run to tell from another. */
export const isComing = (unit: Readonly<Record<string, string | null>>): boolean => unit['ActiveState'] === 'activating' && unit['MainPID'] === '0';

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
