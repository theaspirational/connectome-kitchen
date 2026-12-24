/** The same manager policy as scripts/takeover/systemctl-guard. */
import { spawnSync, type SpawnSyncOptions } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchd } from '../io/launchd.js';
import { MAC } from '../io/platform.js';

const moduleFile = fileURLToPath(import.meta.url);
/** The installed bundle may be renamed (bootstrap calls it kitchen.mjs). Dist is the development layout. */
export const CLI_PATH = path.extname(moduleFile) === '.mjs' ? moduleFile : fileURLToPath(new URL('../cli.js', import.meta.url));

export const GUARD_MODE = '__guard';
// stable-start: a running unit on the stable launcher. As start (restart only, never start), plus stop of
// this unit: on a failed activation the engine holds every start and stops the unit before it reads what the launch
// check decided, and then restores or starts nothing unless no check began (src/deploy.ts). Takeover never uses it.
const modes = ['readonly', 'start', 'first-start', 'stopped-upgrade', 'remove', 'stable-start'] as const;
export type GuardMode = typeof modes[number];
/** The guard's own second process on macOS, for a call it has admitted and logged. */
const LAUNCHD = 'launchd';
/**
 * The words that start this runtime on a Kitchen child. Bun reads `.env` files and bunfig.toml from the working directory
 * and may install missing packages on import; Kitchen's own children run without any of them. Node takes no such words.
 */
export const RUNTIME_FLAGS: readonly string[] = process.versions['bun'] !== undefined ? ['--no-install', '--no-env-file', '--config=/dev/null'] : [];
/** This runtime and this install, as a child's first words: `<runtime> [flags] <kitchen CLI>`. */
export const kitchenEntry = (): string[] => [process.execPath, ...RUNTIME_FLAGS, CLI_PATH];
const guardEntry = () => [...kitchenEntry(), GUARD_MODE] as const;
export const guardArgv = (unit: string, systemctl: string, mode: GuardMode, log: string) =>
  [...guardEntry(), mode, log, unit, systemctl, '--user'];

export const sameWords = (actual: readonly string[], expected: readonly string[]) =>
  actual.length === expected.length && expected.every((word, index) => actual[index] === word);

export function guardVerb(argv: readonly string[], prefix: readonly string[]): string | undefined {
  const entry = guardEntry();
  if (!sameWords(argv.slice(0, entry.length), entry) || !sameWords(argv.slice(0, prefix.length), prefix)) return undefined;
  const [mode, , unit] = prefix.slice(entry.length);
  const verb = argv[prefix.length];
  const words = argv.slice(prefix.length - 1); // Include the fixed --user in the policy check.
  if (allowedVerb(mode!, unit!, words) !== verb) return undefined;
  if (verb === 'show' || verb === 'is-active') return verb;
  if (verb === 'daemon-reload' && words.length === 2) return verb;
  if (words.length === 3 && words[2] === unit) return verb;
  return undefined;
}

function allowedVerb(mode: string, unit: string, args: readonly string[]): string | undefined {
  if (!modes.some(choice => choice === mode)) return undefined;
  const words = args.filter(word => !word.startsWith('-'));
  // The shell skips leading empty words while looking for a verb, but counts
  // every non-option after the verb, including an empty operand.
  const index = words.findIndex(word => word !== '');
  if (index < 0) return undefined;
  const verb = words[index], operands = words.slice(index + 1);
  if (verb === 'is-active' || verb === 'show') return verb;
  if (mode === 'remove') {
    if (sameWords(args, ['--user', 'daemon-reload'])) return 'daemon-reload';
    if (sameWords(args, ['--user', 'stop', unit])) return 'stop';
  } else if (mode !== 'readonly') {
    if (verb === 'daemon-reload' && operands.length === 0) return verb;
    if (operands.length === 1 && operands[0] === unit &&
        (verb === 'restart' || (mode === 'stable-start' ? verb === 'stop' : mode !== 'start' && (verb === 'start' || verb === 'stop')))) return verb;
  }
  return undefined;
}

export function systemctlGuard([mode, log, unit, real, ...args]: readonly string[]): number {
  if (mode === undefined || log === undefined || unit === undefined || real === undefined) return 2;
  if (MAC && mode === LAUNCHD) return launchd(real, args, unit);
  const allowed = allowedVerb(mode, unit, args) !== undefined;
  process.umask(0o077);
  try {
    const timestamp = new Date().toISOString().replace(/\.\d{3}Z$/u, 'Z');
    fs.appendFileSync(log, [timestamp, mode, allowed ? 'allowed' : 'refused', args.join(' ')].join(' ') + '\n', { mode: 0o600 });
  } catch { return 2; } // Match shell redirection failure; never contact the manager without the audit.
  if (!allowed) return 97;
  // macOS has no systemctl: `real` is launchctl, and the admitted call is answered in its terms (src/io/launchd.ts). A
  // start or a stop is several of launchd's steps, so it runs in a session of its own: once asked for, it is carried out
  // like systemd's, whatever happens to the Kitchen that asked (an interrupt, a closed terminal, a kill).
  if (MAC) {
    if (!['start', 'restart', 'stop'].some(verb => args.includes(verb))) return launchd(real, args, unit);
    const [runtime, ...words] = guardEntry(), options: SpawnSyncOptions & { detached: true } = { detached: true, stdio: 'inherit' };
    return spawnSync(runtime!, [...words, LAUNCHD, log, unit, real, ...args], options).status ?? 1;
  }
  // Node's execve aborts on a failed exec (even ENOENT/EACCES). Let the
  // platform shell do just the final exec, like the takeover guard, so it
  // can report 126/127 even if the target disappears at the point of exec.
  // The command is fixed; all words are positional and never parsed as code.
  // No extra child remains: both execs preserve the same PID.
  try { process.execve!('/bin/sh', ['/bin/sh', '-c', 'exec "$@"', 'kitchen-systemctl', real, ...args], process.env); }
  catch { /* execve unavailable */ }
  return 127;
}
