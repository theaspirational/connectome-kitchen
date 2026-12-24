/**
 * The stable launcher. Not in the oracle: the engine option `stable_launch` (off by default, so the
 * oracle's launch path and vectors are unchanged) installs a unit written once, whose text depends on the root only:
 * `ExecCondition=<root>/launch check` and `ExecStart=<root>/launch run` (with Cook's run.sh arguments, `--headless`). Nothing in the unit or the launcher names a
 * build, and there is no drop-in: an update only changes `current` and restarts.
 *
 * Admission gates the start. systemd finishes a start job only after `ExecCondition=` has exited, so `systemctl
 * start|restart` returns after the verdict: a refused release exits 78 (1-254: the unit is skipped, inactive, and never
 * restarted automatically, unlike a failed ExecStartPre) and its run.sh does not start; an admitted one leaves the
 * marker `.launched` in the release and the record `<root>/admitted`: the release and the digest of the check revision
 * that admitted it. The engine counts an activation only when the unit is active and `admitted` names the candidate and
 * the digest of the check this option writes for it, so a verdict of an earlier check (the build re-prepared with
 * another argv) never counts. After a start it issued, it also requires its own activation nonce (`launch.nonce`,
 * written after the activation's changes and before its `restart`, read first by the check), so an admission another
 * start made earlier (an operator's, before a secret rotation) never counts for that activation. A check that refuses leaves the marker `.refused` in the release (a later check removes it as it begins): the engine then neither
 * restores nor restarts anything (the unit stays stopped; the operator decides).
 *
 * Check revisions are content-addressed and immutable: prepare writes `<build>/checks/<sha256>` (0500) once and never
 * rewrites it, and points `<build>/check.sha256` at it. The launcher reads the pointer once, verifies the revision's
 * digest, runs exactly that file and records exactly that digest, so a re-prepare that moves the pointer mid-start
 * changes neither what this start runs nor what it records.
 *
 * One start takes everything from one resolved release. `check` resolves `current` once; `run` reads `admitted`
 * once (written by the same start's check; systemd runs no other start of the unit in between). Each reads only that
 * directory: `launch.env` (DATA_DIR, the working directory, and the codex paths, which the unit used to carry),
 * `secrets.env` (whose secret-file paths name the release's own `secret-files/`), its check revision and `run.sh`.
 *
 * `<root>/launch.hold` refuses every start (check mode, before `current` is read). The engine writes it, then stops the
 * unit, before it decides on a rollback: no start already running survives the stop, and none after it gets past the
 * hold, so the marker it then inspects and the pointer it restores cannot race a start.
 *
 * The hold is set before every start the engine issues: armed, it names that start's nonce
 * (`<nonce>\n`), and exactly one check may pass it: the first that reads that nonce, which makes it a plain hold (empty)
 * before it reads `current` or runs anything, or refuses if it cannot. So whatever happens after that check began, the
 * hold is already set, even if the root can no longer be written; the engine removes it only once the start is proven
 * (health) or decided. A hold of any other content refuses every start.
 *
 * The check is per build, written at prepare: `exec <the caller's argv> <build>`. The engine runs nothing of it and
 * gives it no other input; what it checks is the caller's (Kitchen: its local build verify and, where the build's Host
 * has one, the Host admission). It must not start `verify --local`, and `verify --local` never starts it.
 */

import { MAC } from './io/platform.js';

/** A refused option or path; the engine reports it as a DeployError with this message. */
export class StableLaunchError extends Error {}

/** The launcher's exit status when it refuses to start a release (`EX_CONFIG`): `run.sh` did not start. */
export const LAUNCH_REFUSED = 78;
/** The leaf naming the release's launch check revision (`<sha256>\n`, 0600), written at prepare. */
export const LAUNCH_CHECK = 'check.sha256';
/** The directory of the release's check revisions: `<sha256>` files, 0500, each written once and never rewritten. */
export const LAUNCH_CHECKS = 'checks';
/** The mode of a check revision: readable and executable by the agent, writable by no one. */
export const CHECK_MODE = 0o500;
/** The leaf of the release's own unit-level values (DATA_DIR, working directory, codex paths), written at prepare. */
export const LAUNCH_ENV = 'launch.env';
/** The marker the launcher leaves in a release once its check admitted it, before its `run.sh` can start. */
export const LAUNCHED = '.launched';
/**
 * The marker the launcher leaves in a release when its check refused it (exit non-zero): run.sh did not start. The next
 * check of the release removes it as it begins (after `.checking`), so it is the verdict of the latest check only;
 * `.checking` and `.launched` stay, the evidence that some check began or admitted it.
 */
export const REFUSED = '.refused';
/**
 * The marker the launcher leaves in a release just before it runs the release's check revision.
 * With neither `.launched` nor `.refused` beside it, the check began and gave no verdict: systemd's start timeout
 * (TIMEOUT_START) or a stop killed it. That is no known refusal; the engine neither claims one nor starts anything.
 */
export const CHECKING = '.checking';
/**
 * The unit's bound on one start (`TimeoutStartSec=`): systemd ends a start job whose ExecCondition has not exited by
 * then (it kills the check; the unit fails and nothing of the release has run). The same value as systemd's default
 * (DefaultTimeoutStartSec=90s), written out so a changed manager default does not change it. Kitchen's own check
 * bounds the Host admission well inside it (src/kitchen/launch-check.ts), so a slow Host check is a refusal (78).
 */
export const TIMEOUT_START = '90s';
/**
 * Root leaves: the record of the last check's admission (`<build>\n<sha256 of its check>\n<nonce>\n`), and the hold that
 * refuses every start.
 */
export const ADMITTED = 'admitted';
export const HOLD = 'launch.hold';
/**
 * The release's check pointer set aside (`check.sha256.held`): the engine's hold when the root's cannot be written. The
 * launcher refuses a release without its pointer; prepare writes the pointer again.
 */
export const HELD_CHECK = 'check.sha256.held';
/**
 * Root leaf: the engine's activation nonce (32 hex digits and a newline, 0600). The engine writes a fresh one after all
 * of an activation's changes and just before the restart it issues; the launcher's check reads it first and records it
 * in `admitted`, so the engine counts only an admission by a check that began after that activation's changes.
 */
export const NONCE = 'launch.nonce';
/** The names launch.env may set; the launcher makes them readonly before it reads secrets.env. */
export const LAUNCH_NAMES = ['DATA_DIR', 'CODEX_HOME', 'CODEX_BINARY'] as const;
/** The only launcher script a stable launch starts, relative to the release. */
export const RUN_SCRIPT = 'run.sh';

/** The option: the argv of the build's launch check, to which the engine appends the build directory. */
export interface StableLaunch { readonly check: readonly string[]; }

/** A word the launcher or the check holds in single quotes: no quote, whitespace, glob or other shell syntax. */
const WORD = /^[A-Za-z0-9_./:@+=,-]+$/u;
const quote = (word: string): string => "'" + word + "'";

export function stableLaunch(value: unknown): StableLaunch | null {
  if (value === null || value === undefined) return null;
  const check = (value as { check?: unknown }).check;
  if (typeof value !== 'object' || Object.keys(value).length !== 1 || !Array.isArray(check) || !check.length
    || !check.every(word => typeof word === 'string' && WORD.test(word)) || !String(check[0]).startsWith('/'))
    throw new StableLaunchError('stable_launch.check must be an argv of plain words, the first an absolute path');
  return { check: Object.freeze([...check as string[]]) };
}

/**
 * The fixed launcher of a root. `readonly` keeps a name in `launch.env` or `secrets.env` from replacing the release it
 * was read from or its unit-level values (an assignment to it ends the shell, so nothing starts).
 */
export function launcherText(root: string): string { return launcher(root, true); }

/**
 * The root's launcher exactly as an earlier Kitchen release wrote it: launcherText, except that a check does not remove
 * an earlier check's `.refused` as it begins. Only these bytes, for the same root, are recognised as the engine's own
 * former launcher: `remove` retires it as owned (the ownership record holds them); an activation replaces it before
 * `current` moves. Nothing writes it.
 */
export function formerLauncherText(root: string): string { return launcher(root, false); }

/**
 * What macOS spells differently in the launcher; the Linux words, and so its bytes, stay. A move onto a name never
 * follows a link there (`-T`, `-h`), and a directory at one of these names was refused before the move.
 */
const WORDS = MAC ? { move: 'mv -fh --', resolve: 'realpath --', digest: 'shasum -a 256' }
  : { move: 'mv -fT --', resolve: 'readlink -e --', digest: 'sha256sum' };

function launcher(root: string, retireRefusal: boolean): string {
  if (!WORD.test(root) || !root.startsWith('/')) throw new StableLaunchError('the stable launcher needs a root of plain path characters');
  const refuse = 'exit ' + LAUNCH_REFUSED;
  return [
    '#!/bin/sh',
    '# Written by the connectome engine (stable_launch). It names no release. "check" (ExecCondition) reads current once,',
    '# runs the check revision that release names (verified against its digest) and, admitted, marks it and records it,',
    '# that digest and the nonce it read first (' + NONCE + ') in admitted; "run" (ExecStart) reads admitted once.',
    '# Each takes launch.env, secrets.env, its check and run.sh from that one release. A refusal exits ' + LAUNCH_REFUSED + ' before run.sh.',
    '# A hold (' + HOLD + ') refuses every start but one: the first that reads the nonce the hold names, which first makes it a plain hold.',
    'set -u',
    'root=' + quote(root),
    'readonly root',
    'case ${1-} in',
    'check)',
    '  rm -f -- "$root/' + ADMITTED + '" || ' + refuse,
    '  [ -f "$root/' + NONCE + '" ] && [ ! -L "$root/' + NONCE + '" ] && [ -O "$root/' + NONCE + '" ] || ' + refuse,
    '  IFS= read -r n <"$root/' + NONCE + '" || ' + refuse,
    '  [ ${#n} -eq 32 ] || ' + refuse,
    '  case $n in *[!0-9a-f]*) ' + refuse + ' ;; esac',
    '  if [ -e "$root/' + HOLD + '" ] || [ -L "$root/' + HOLD + '" ]; then',
    '    h=',
    '    [ -f "$root/' + HOLD + '" ] && [ ! -L "$root/' + HOLD + '" ] && [ -O "$root/' + HOLD + '" ] || ' + refuse,
    '    IFS= read -r h <"$root/' + HOLD + '" || ' + refuse,
    '    [ "$h" = "$n" ] || ' + refuse,
    '    rm -f -- "$root/' + HOLD + '.$$" && : >"$root/' + HOLD + '.$$" && ' + WORDS.move + ' "$root/' + HOLD + '.$$" "$root/' + HOLD + '" || ' + refuse,
    '  fi',
    '  b=$(' + WORDS.resolve + ' "$root/current") || ' + refuse + ' ;;',
    'run)',
    '  n=',
    '  [ -f "$root/' + ADMITTED + '" ] && [ ! -L "$root/' + ADMITTED + '" ] && [ -O "$root/' + ADMITTED + '" ] || ' + refuse,
    '  IFS= read -r b <"$root/' + ADMITTED + '" || ' + refuse + ' ;;',
    '*) ' + refuse + ' ;;',
    'esac',
    'mode=$1',
    'shift',
    'id=${b#"$root/builds/"}',
    'readonly b id mode n',
    '[ "$root/builds/$id" = "$b" ] && [ ${#id} -eq 64 ] || ' + refuse,
    'case $id in *[!0-9a-f]*) ' + refuse + ' ;; esac',
    '[ -d "$b" ] && [ ! -L "$b" ] || ' + refuse,
    'for leaf in ' + LAUNCH_ENV + ' secrets.env ' + LAUNCH_CHECK + ' ' + RUN_SCRIPT + '; do',
    '  [ -f "$b/$leaf" ] && [ ! -L "$b/$leaf" ] && [ -O "$b/$leaf" ] || ' + refuse,
    'done',
    'sum=',
    'c=',
    'if [ "$mode" = check ]; then',
    '  IFS= read -r sum <"$b/' + LAUNCH_CHECK + '" || ' + refuse,
    '  [ ${#sum} -eq 64 ] || ' + refuse,
    '  case $sum in *[!0-9a-f]*) ' + refuse + ' ;; esac',
    '  [ -d "$b/' + LAUNCH_CHECKS + '" ] && [ ! -L "$b/' + LAUNCH_CHECKS + '" ] && [ -O "$b/' + LAUNCH_CHECKS + '" ] || ' + refuse,
    '  c="$b/' + LAUNCH_CHECKS + '/$sum"',
    '  [ -f "$c" ] && [ ! -L "$c" ] && [ -O "$c" ] && [ ! -w "$c" ] || ' + refuse,
    '  got=$(' + WORDS.digest + ' <"$c") || ' + refuse,
    '  [ "${got%% *}" = "$sum" ] || ' + refuse,
    'fi',
    'readonly sum c',
    'set -a',
    '. "$b/' + LAUNCH_ENV + '"',
    'readonly ' + LAUNCH_NAMES.join(' '),
    '. "$b/secrets.env"',
    'set +a',
    'cd -- "$DATA_DIR" || ' + refuse,
    'if [ "$mode" = check ]; then',
    '  : >"$b/' + CHECKING + '"' + (retireRefusal ? ' && rm -f -- "$b/' + REFUSED + '"' : '') + ' || ' + refuse,
    '  "$c" || { : >"$b/' + REFUSED + '"; ' + refuse + '; }',
    '  : >"$b/' + LAUNCHED + '" || ' + refuse,
    '  rm -f -- "$root/' + ADMITTED + '.$$" && printf \'%s\\n%s\\n%s\\n\' "$b" "$sum" "$n" >"$root/' + ADMITTED + '.$$" \\',
    '    && ' + WORDS.move + ' "$root/' + ADMITTED + '.$$" "$root/' + ADMITTED + '" || ' + refuse,
    '  exit 0',
    'fi',
    'exec "$b/' + RUN_SCRIPT + '" "$@"',
    '',
  ].join('\n');
}

/**
 * The arguments Cook's exported unit gives run.sh (`ExecStart=/bin/bash "<build>/run.sh" --headless`): the Host keeps
 * serving instead of running in batch mode and exiting. A stable unit made from Cook's unit passes them on (`run
 * --headless`), so the Host starts as the build-bound unit starts it.
 */
export const COOK_RUN_ARGS: readonly string[] = Object.freeze(['--headless']);

/**
 * The run.sh arguments of Cook's exported unit for `build`, if its one ExecStart= is `/bin/bash "<build>/run.sh"` and
 * then exactly COOK_RUN_ARGS; else null (a unit the stable launcher would not start the same way).
 */
export function cookRunArgs(unit: string, build: string): readonly string[] | null {
  const starts = unit.split('\n').map(line => line.trim()).filter(line => /^ExecStart\s*=/u.test(line));
  const expected = 'ExecStart=/bin/bash "' + build.replace(/\/+$/u, '') + '/' + RUN_SCRIPT + '" ' + COOK_RUN_ARGS.join(' ');
  return starts.length === 1 && starts[0] === expected ? COOK_RUN_ARGS : null;
}

/**
 * Names the stable unit removes from the environment the manager gives its processes (`UnsetEnvironment=`), so that
 * none of them is inherited from the service manager: the Host reads its agent overlay only from its default path in
 * DATA_DIR, and neither the launcher's shell nor run.sh's bash reads a startup file, options or a trace prompt from the
 * manager's environment or a foreign setting. The unit is the one place that covers the check, the launcher (whatever
 * /bin/sh is), run.sh's bash and the Host. launch.env and secrets.env cannot set them (Kitchen reserves the names).
 */
export const UNSET_NAMES = Object.freeze(['MCPL_AGENT_OVERLAY_FILE', 'BASH_ENV', 'SHELLOPTS', 'BASHOPTS', 'PS4'] as const);

/**
 * The stable unit: the root's launcher only, nothing of a release (no working directory, environment or drop-in).
 * `args` (plain words) follow `run` and reach run.sh: Cook's (COOK_RUN_ARGS) for a unit made from Cook's export.
 */
export function unitText(launcher: string, args: readonly string[] = []): string {
  if (!WORD.test(launcher) || !launcher.startsWith('/')) throw new StableLaunchError('the stable launcher needs a root of plain path characters');
  if (!args.every(word => WORD.test(word))) throw new StableLaunchError('the stable unit passes run.sh plain words only');
  return '[Unit]\nDescription=Connectome agent\n[Service]\nType=simple\nUnsetEnvironment=' + UNSET_NAMES.join(' ') + '\nExecCondition=' + launcher + ' check\nExecStart=' + launcher
    + ' run' + args.map(word => ' ' + word).join('') + '\nTimeoutStartSec=' + TIMEOUT_START + '\nRestart=on-failure\n[Install]\nWantedBy=default.target\n';
}

/**
 * The stable unit exactly as an earlier Kitchen release wrote it: unitText without UnsetEnvironment=. Only these bytes, for
 * the same launcher and run.sh arguments, are recognised as the engine's own former unit: `remove` retires it as owned
 * (the ownership record holds them), and verify and update name `start` as what rewrites it. Nothing writes it.
 */
export function formerUnitText(launcher: string, args: readonly string[] = []): string {
  if (!WORD.test(launcher) || !launcher.startsWith('/')) throw new StableLaunchError('the stable launcher needs a root of plain path characters');
  if (!args.every(word => WORD.test(word))) throw new StableLaunchError('the stable unit passes run.sh plain words only');
  return '[Unit]\nDescription=Connectome agent\n[Service]\nType=simple\nExecCondition=' + launcher + ' check\nExecStart=' + launcher
    + ' run' + args.map(word => ' ' + word).join('') + '\nTimeoutStartSec=' + TIMEOUT_START + '\nRestart=on-failure\n[Install]\nWantedBy=default.target\n';
}

/** A release's unit-level values, as launch.env: DATA_DIR (also the working directory) and the codex paths, if any. */
export function launchEnvText(values: ReadonlyMap<typeof LAUNCH_NAMES[number], string>): string {
  if (!values.has('DATA_DIR')) throw new StableLaunchError('stable_launch needs the release\'s DATA_DIR');
  return [...values].map(([name, value]) => {
    if (!WORD.test(value) || !value.startsWith('/')) throw new StableLaunchError('stable_launch: ' + name + ' must be an absolute path of plain path characters');
    return name + '=' + quote(value) + '\n';
  }).join('');
}

/** The launch check of one build: the caller's argv and the build directory, nothing else. Its revision is its sha256. */
export function checkText(option: StableLaunch, build: string): string {
  if (!WORD.test(build) || !build.startsWith('/')) throw new StableLaunchError('the launch check needs a build path of plain path characters');
  return '#!/bin/sh\n# Written by the connectome engine at prepare (stable_launch): the launch check of this build. The launcher runs it\n'
    + '# with the release\'s environment; a non-zero exit stops the start before run.sh.\n'
    + 'exec ' + [...option.check, build].map(quote).join(' ') + '\n';
}

/** A direct value sh and systemd do not read alike inside double quotes (`$` and backquote expand in sh only). */
export const shellDiffers = (value: string): boolean => /[$`]/u.test(value);
