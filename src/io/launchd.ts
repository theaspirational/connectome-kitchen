/**
 * The service manager of macOS behind the words Kitchen already speaks. Every manager call of the engine and of Kitchen
 * goes through the guard (src/kitchen/guard.ts) as `systemctl --user <verb>`; on macOS the guard answers it here with
 * launchctl(1). So the unit's text, its enablement link, the ownership records, the launcher and every proof before a stop
 * are the same on both systems; only what a verb does differs.
 *
 * The stable unit (src/stable-launch.ts) in the account's unit directory stays the definition. `daemon-reload` renders it
 * as `~/Library/LaunchAgents/<unit without .service>.plist`, which launchd loads at login, and removes that file when the
 * unit or its enablement link is gone. No other text is understood: a build-bound unit, a drop-in or a plist Kitchen did
 * not write is refused.
 *
 * What systemd does by itself, START does in the job, since launchd has no ExecCondition= and no start bound:
 * `<launcher> check` first, bounded by TimeoutStartSec=; a refusal ends the job with 0, so it stays stopped and is not
 * restarted; an admitted start becomes `<launcher> run` in the same process. It runs so on every start: Kitchen's, the
 * login's and launchd's own restart after a failure. A start is `activating`, without a main process, until then, and
 * `start`/`restart` return after the verdict.
 *
 * What launchd does not give, and is therefore different on macOS: an agent runs only while its account is logged in at
 * the screen (the gui domain; no linger); a Host that keeps failing is started again every ten seconds without a limit;
 * launchd ends a job's process group, not a control group, so `stop` also ends the descendants the job had when it was
 * asked; a stop launchd does by itself (logout) gives a job at most 60 seconds and does not reach those.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { accountInfo } from './account.js';
import { MAC } from './platform.js';
import { UNSET_NAMES, unitText } from '../stable-launch.js';

const UNIT = /^([A-Za-z0-9_-][A-Za-z0-9_.@-]*)\.service$/u;
/** The first word after `sh -c`: the job's command line carries it until START has become the launcher's `run`. */
export const STARTING = 'connectome-start';
/** The seconds between SIGTERM and SIGKILL: the most launchd grants an agent (it cuts a longer ExitTimeOut to this). */
const STOP_SECONDS = 60;
const LOG_LIMIT = 10 << 20;

/** `$1` log, `$2` seconds, `$3` launcher, then run.sh's arguments. */
const START = [
  'umask 077',
  'log=$1 left=$(($2 * 5)) launcher=$3',
  'shift 3',
  'mkdir -p "${log%/*}"',
  '[ "$(stat -f %z "$log" 2>/dev/null || echo 0)" -lt ' + LOG_LIMIT + ' ] || mv -f "$log" "$log.1"',
  'exec >>"$log" 2>&1',
  'echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) start"',
  '"$launcher" check &',
  'check=$!',
  'while kill -0 $check 2>/dev/null; do',
  '  [ $left -gt 0 ] || { echo "the launch check gave no verdict in time"; exit 1; }',
  '  left=$((left - 1))',
  '  sleep 0.2',
  'done',
  'wait $check || { echo "the launch check refused this start: $?"; exit 0; }',
  'exec "$launcher" run "$@"',
].join('\n');

export interface UnitDefinition { readonly launcher: string; readonly args: readonly string[]; readonly seconds: number; }

/** The stable unit exactly as Kitchen writes it, or null. */
export function readStableUnit(text: string): UnitDefinition | null {
  const launcher = /^ExecCondition=(\S+) check$/mu.exec(text)?.[1], run = /^ExecStart=(\S+) run((?: \S+)*)$/mu.exec(text);
  const seconds = /^TimeoutStartSec=([0-9]+)s$/mu.exec(text)?.[1];
  if (!launcher || !run || !seconds || run[1] !== launcher) return null;
  const args = run[2]!.split(' ').filter(Boolean);
  try { return unitText(launcher, args) === text ? { launcher, args, seconds: Number(seconds) } : null; } catch { return null; }
}

const xml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
export const MARKER = '<!-- Written by kitchen, which rewrites or removes it. -->';

/**
 * macOS lists a background item by the last word of its program's path (Login Items, and a notice when it is added), so
 * that is a link to env(1) called Connectome beside the launcher, not `env`. The plists of rc.5 and before start `env`
 * itself; they are accepted, and rewritten at the next start.
 */
const ENV = '/usr/bin/env';
export const named = (unit: UnitDefinition): string => path.join(path.dirname(unit.launcher), 'Connectome');
export function nameProgram(link: string): void {
  const found = fs.lstatSync(link, { throwIfNoEntry: false });
  if (!found) fs.symlinkSync(ENV, link);
  else if (!found.isSymbolicLink() || fs.readlinkSync(link) !== ENV) throw new Error(link + ' was not written by connectome-kitchen');
}
export function programArguments(unit: UnitDefinition, log: string, program = named(unit)): string[] {
  return [program, ...UNSET_NAMES.flatMap(name => ['-u', name]), '/bin/sh', '-c', START, STARTING, log, String(unit.seconds), unit.launcher, ...unit.args];
}

/** A launch agent. `every`: run it now and then every so many seconds; else keep it running unless it ends with 0. */
export function plistText(label: string, words: readonly string[], log: string | null, { every }: { every?: number } = {}): string {
  const string = (text: string) => '<string>' + xml(text) + '</string>';
  const entry = (name: string, ...value: string[]) => ['  <key>' + name + '</key>', ...value.map(line => '  ' + line)];
  const dict = (values: Record<string, string>) => ['<dict>', ...Object.entries(values).flatMap(([name, value]) => ['  <key>' + name + '</key>', '  ' + value]), '</dict>'];
  return ['<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">', MARKER,
    '<plist version="1.0">', '<dict>',
    ...entry('Label', string(label)),
    ...entry('ProgramArguments', '<array>', ...words.map(word => '  ' + string(word)), '</array>'),
    // One real temporary directory for every process of the agent: macOS's own TMPDIR is per login session, /tmp is a link.
    ...entry('EnvironmentVariables', ...dict({ LANG: string('C.UTF-8'), PATH: string('/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'), TMPDIR: string('/private/tmp') })),
    ...entry('RunAtLoad', '<true/>'),
    ...(every === undefined ? [
      ...entry('KeepAlive', ...dict({ SuccessfulExit: '<false/>' })),
      ...entry('ExitTimeOut', '<integer>' + STOP_SECONDS + '</integer>'),
      // launchd's own default is 256 open files; systemd's user services get 1024.
      ...entry('SoftResourceLimits', ...dict({ NumberOfFiles: '<integer>4096</integer>' })),
    ] : entry('StartInterval', '<integer>' + every + '</integer>')),
    ...(log === null ? [] : [...entry('StandardOutPath', string(log)), ...entry('StandardErrorPath', string(log))]),
    '</dict>', '</plist>', ''].join('\n');
}

export interface Job { readonly path: string; readonly pid: string | null; readonly state: string; readonly end: string | null; readonly runs: number; readonly args: string; }

/** The first level of `launchctl print <domain>/<label>`; null if it does not read as a job. */
export function readJob(text: string): Job | null {
  const field = (name: string) => new RegExp('^\\t' + name + ' = (.*)$', 'mu').exec(text)?.[1]?.trim() ?? null;
  const file = field('path'), state = field('state');
  if (file === null || state === null) return null;
  // How the last run ended: an exit code, or in its place the signal that killed it. Neither before the first end.
  const pid = field('pid'), exit = field('last exit code'), signal = field('last terminating signal');
  return { path: file, state, pid: pid !== null && /^[1-9][0-9]*$/u.test(pid) ? pid : null,
    end: signal ?? (exit === null || exit.startsWith('(never') ? null : exit), runs: Number(field('runs') ?? 0) || 0,
    args: /^\targuments = \{\n([\s\S]*?)^\t\}$/mu.exec(text)?.[1] ?? '' };
}

const run = (file: string, args: readonly string[]) =>
  spawnSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20_000, maxBuffer: 16 << 20, env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C' } });
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const read = (file: string) => { try { return fs.readFileSync(file, 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; } };

/** The launchd domain of this account's login session: present while the account is logged in at the screen. */
export const loginDomain = (): string => 'gui/' + process.getuid!();
export const loggedIn = (launchctl: string): boolean => run(launchctl, ['print', loginDomain()]).status === 0;

interface Process { readonly pid: string; readonly started: string; }
/** `pid` and everything below it now. */
function descendants(root: string): Process[] {
  const rows = run('/bin/ps', ['-axo', 'pid=,ppid=,lstart=']).stdout.split('\n').map(line => /^\s*(\d+)\s+(\d+)\s+(.*\S)\s*$/u.exec(line)).filter(row => row !== null);
  const found: Process[] = [];
  for (let level = new Set([root]); level.size;) {
    const next = new Set<string>();
    for (const row of rows) {
      if (level.has(row[1]!)) found.push({ pid: row[1]!, started: row[3]! });
      if (level.has(row[2]!) && row[1] !== row[2]) next.add(row[1]!);
    }
    level = next;
  }
  return found;
}
/** What names one run of the job, in the form systemd names its own: which run it is, its process and that one's start. */
export const invocation = (runs: number, pid: string, started: string): string =>
  createHash('sha256').update([runs, pid, started].join('\n')).digest('hex').slice(0, 32);
const alive = (processes: readonly Process[]): Process[] =>
  processes.filter(({ pid, started }) => run('/bin/ps', ['-o', 'lstart=', '-p', pid]).stdout.trim() === started);

/** Where the units are on both systems: the user manager's own directory on Linux. */
export const unitDirectory = (home = accountInfo().homedir): string => path.join(home, '.config/systemd/user');
/** Where the unit's own words are: launchd's job writes them to a file of this service manager's (Manager.log). */
export const logCommand = (unit: string): string =>
  MAC ? 'tail -n 50 ~/Library/Logs/connectome/' + unit.replace(/\.service$/u, '') + '.log' : 'journalctl --user -n 50 -u ' + unit;
/** What a person types to see the unit. */
export const inspectCommand = (unit: string): string =>
  MAC ? 'launchctl print ' + loginDomain() + '/' + unit.replace(/\.(?:service|timer)$/u, '') : 'systemctl --user status ' + unit;

/**
 * Whether the job's process, by its line in ps(1), is still before the launcher's `run`: launchd's own xpcproxy, or START.
 * While a process becomes another program ps cannot read its words and shows the name alone, in parentheses.
 */
export const startingBy = (command: string): boolean =>
  /^\s*(?:\(.*\)\s*)?$/u.test(command) || /^\S*xpcproxy\b/u.test(command) || command.includes(' ' + STARTING + ' ');

/** For tests on any system: another home than the account's, and what stands in for ps(1) where the job's own line is read. */
export interface LaunchdSeams { readonly home?: string; readonly ps?: string }

class Manager {
  readonly home: string;
  readonly label: string;
  readonly file: string;
  readonly link: string;
  readonly plist: string;
  readonly log: string;
  readonly target: string;
  constructor(readonly launchctl: string, readonly unit: string, readonly seams: LaunchdSeams = {}) {
    const label = UNIT.exec(unit)?.[1];
    if (label === undefined) throw new Error('not a unit name');
    this.label = label;
    this.home = seams.home ?? accountInfo().homedir;
    const units = unitDirectory(this.home);
    this.file = path.join(units, unit);
    this.link = path.join(units, 'default.target.wants', unit);
    this.plist = path.join(this.home, 'Library/LaunchAgents', label + '.plist');
    this.log = path.join(this.home, 'Library/Logs/connectome', label + '.log');
    this.target = loginDomain() + '/' + label;
  }

  /** The loaded job; null when launchd has none of this label. Throws when launchd did not answer. */
  job(): Job | null {
    const shown = run(this.launchctl, ['print', this.target]);
    if (shown.status === 113) return null;
    const job = shown.status === 0 ? readJob(shown.stdout) : null;
    if (job === null) throw new Error('launchctl print ' + this.target + ': ' + (shown.stderr.trim() || 'exit ' + shown.status));
    return job;
  }
  enabled(): boolean { try { return fs.readlinkSync(this.link) === this.file; } catch { return false; } }
  /** What launchd should have on disk for the unit: a plist, or none. */
  wanted(program?: string): string | null {
    const text = read(this.file);
    if (text === null || !this.enabled()) return null;
    const unit = readStableUnit(text);
    if (unit === null) throw new Error(this.file + ' is not a unit connectome-kitchen can run on macOS');
    return plistText(this.label, programArguments(unit, this.log, program), null);
  }
  current(): boolean { const held = read(this.plist); return held === this.wanted() || held === this.wanted(ENV); }
  /** The job is this unit's: loaded from its plist, and starting its launcher. */
  ours(job: Job): boolean {
    const unit = readStableUnit(read(this.file) ?? '');
    return job.path === this.plist && (unit === null || job.args.split('\n').some(line => line.trim() === unit.launcher));
  }

  /** `starting`: the launch check runs. `waiting`: launchd will start the job (again) by itself. */
  phase(job: Job | null): 'running' | 'starting' | 'stopping' | 'waiting' | 'failed' | 'stopped' {
    if (job === null) return 'stopped';
    if (job.pid !== null) {
      if (/^SIG/u.test(job.state)) return 'stopping';
      const command = run(this.seams.ps ?? '/bin/ps', ['-ww', '-o', 'command=', '-p', job.pid]).stdout;
      return startingBy(command) ? 'starting' : 'running';
    }
    if (job.state !== 'not running') return 'waiting';
    return job.end === null || job.end === '0' ? 'stopped' : 'failed';
  }

  properties(): Record<string, string> {
    const job = this.job(), phase = this.phase(job), text = read(this.file);
    const [active, sub] = { running: ['active', 'running'], starting: ['activating', 'condition'], waiting: ['activating', 'auto-restart'],
      stopping: ['deactivating', 'stop-sigterm'], failed: ['failed', 'failed'], stopped: ['inactive', 'dead'] }[phase];
    const known = job !== null || text !== null;
    let current = false;
    try { current = this.current(); } catch { /* a unit that is not understood */ }
    return {
      ActiveState: active!, SubState: sub!, MainPID: phase === 'running' || phase === 'stopping' ? job!.pid! : '0', ControlPID: phase === 'starting' ? job!.pid! : '0',
      LoadState: known ? 'loaded' : 'not-found', FragmentPath: job && !this.ours(job) ? job.path : known ? this.file : '',
      UnitFileState: text === null ? '' : this.enabled() ? 'enabled' : 'disabled', DropInPaths: '', EnvironmentFiles: '', ExecStartPre: '',
      NeedDaemonReload: known && !current ? 'yes' : 'no',
      InvocationID: job?.pid ? invocation(job.runs, job.pid, run('/bin/ps', ['-o', 'lstart=', '-p', job.pid]).stdout.trim()) : '', Job: '', Result: phase === 'failed' ? 'exit-code' : 'success', KillMode: 'control-group',
      // Every start writes to the log first: while the unit is stopped, its time stays that of the end of the last run.
      InactiveEnterTimestampMonotonic: job === null && fs.existsSync(this.log) ? String(fs.statSync(this.log, { bigint: true }).mtimeNs / 1000n) : '0',
    };
  }

  /** The plist follows the unit file; a running job keeps what it was started from until its next start, as in systemd. */
  reload(): void {
    const wanted = this.wanted(), held = read(this.plist);
    if (wanted !== null) nameProgram(named(readStableUnit(read(this.file)!)!));
    if (held === wanted) { if (wanted === null) this.forget(); return; }
    const info = fs.lstatSync(this.plist, { throwIfNoEntry: false });
    if (info && (!info.isFile() || info.uid !== process.getuid!() || !held?.includes(MARKER))) throw new Error(this.plist + ' was not written by connectome-kitchen');
    if (wanted === null) { fs.unlinkSync(this.plist); this.forget(); return; }
    fs.mkdirSync(path.dirname(this.plist), { recursive: true, mode: 0o700 });
    const temporary = path.join(path.dirname(this.plist), '.' + this.label + '.' + process.pid);
    try { fs.writeFileSync(temporary, wanted, { mode: 0o644, flag: 'wx' }); fs.chmodSync(temporary, 0o644); fs.renameSync(temporary, this.plist); }
    finally { fs.rmSync(temporary, { force: true }); }
  }

  /** A unit that is gone and does not run is forgotten, as systemd forgets it: launchd would keep a job that has ended, however it did. */
  private forget(): void {
    try {
      const job = this.job();
      if (job && this.ours(job) && ['stopped', 'failed'].includes(this.phase(job))) run(this.launchctl, ['bootout', this.target]);
    } catch { /* no answer: it is seen when the unit is asked about */ }
  }

  /** Returns when the job, its main process and the descendants it had are gone. */
  stop(): void {
    const job = this.job();
    if (job === null) return;
    if (!this.ours(job)) throw new Error('launchd runs ' + this.label + ' from ' + job.path);
    const processes = job.pid ? descendants(job.pid) : [];
    const sent = run(this.launchctl, ['bootout', this.target]);
    const until = performance.now() + (STOP_SECONDS + 10) * 1000;
    for (let left: Job | null; (left = this.job()) !== null || (job.pid !== null && alive(processes.slice(0, 1)).length);) {
      // bootout returns before the job has ended; what it says matters only if the job stays.
      if (performance.now() >= until) throw new Error('launchctl bootout ' + this.target + ': ' + (sent.stderr.trim() || 'still loaded') + (left ? ' (' + left.state + ')' : ''));
      pause(100);
    }
    for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
      const end = performance.now() + 5000;
      for (const { pid } of alive(processes)) { try { process.kill(Number(pid), signal); } catch { /* gone */ } }
      while (alive(processes).length && performance.now() < end) pause(100);
    }
    if (alive(processes).length) throw new Error('processes of ' + this.label + ' are still running');
  }

  /** Always a new load, so what starts is what is on disk now. Returns after the verdict of its launch check. */
  start(): void {
    const unit = readStableUnit(read(this.file) ?? '');
    if (unit === null || !this.current() || !this.enabled()) throw new Error(this.unit + ' is not loaded as written: daemon-reload first');
    this.reload();
    this.stop();
    const sent = run(this.launchctl, ['bootstrap', loginDomain(), this.plist]);
    if (sent.status !== 0) throw new Error('launchctl bootstrap ' + loginDomain() + ' ' + this.plist + ': ' + (sent.stderr.trim() || 'exit ' + sent.status));
    for (const until = performance.now() + (unit.seconds + 15) * 1000; performance.now() < until; pause(200)) {
      const job = this.job(), phase = this.phase(job);
      if (phase === 'running') return;
      if (job === null) throw new Error(this.label + ' was unloaded while it started');
      if (phase === 'starting' || job.end === null) continue;
      if (phase === 'stopped') return; // refused by its launch check: skipped, as systemd reports a failed condition
      throw new Error(this.label + ' ended while it started: ' + job.end);
    }
    throw new Error(this.label + ' did not start in time');
  }
}

/** One `systemctl --user` call the guard admitted. The exit status is systemctl's. */
export function launchd(launchctl: string, args: readonly string[], unitOfGuard: string, seams?: LaunchdSeams): number {
  const words = args.filter(word => word !== '--user' && word !== '--all' && word !== '--value' && word !== '--quiet');
  const [verb, ...rest] = words, property = rest[0] === '-p' ? rest[1] : undefined;
  const unit = (property === undefined ? rest : rest.slice(2))[0] ?? unitOfGuard;
  try {
    const manager = new Manager(launchctl, unit, seams);
    switch (verb) {
      case 'show': {
        const all = manager.properties(), names = property?.split(',') ?? Object.keys(all);
        if (names.some(name => !Object.hasOwn(all, name))) return 1;
        process.stdout.write(names.map(name => (args.includes('--value') ? '' : name + '=') + all[name] + '\n').join(''));
        return 0;
      }
      case 'is-active': {
        const state = manager.properties()['ActiveState']!;
        if (!args.includes('--quiet')) process.stdout.write(state + '\n');
        return state === 'active' ? 0 : 3;
      }
      case 'daemon-reload': manager.reload(); return 0;
      case 'stop': manager.stop(); return 0;
      case 'restart': manager.start(); return 0;
      case 'start': if (manager.phase(manager.job()) !== 'running') manager.start(); return 0;
      default: return 1;
    }
  } catch (error) {
    process.stderr.write('kitchen launchd: ' + (error as Error).message + '\n');
    return 1;
  }
}
