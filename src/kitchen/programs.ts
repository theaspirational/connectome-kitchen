/**
 * Programs of other makers that a connector drives: the Chromium of the browser, the driver of Computer Use. A release does not
 * carry them: its template says where each comes from and its SHA-256 (externals.<id>.programs), and Kitchen gets one only for a
 * connector that is on, the way it gets Bun (src/kitchen/prerequisites.ts). Each is unpacked whole into a folder of root's that is
 * called after that SHA-256, /opt/connectome/programs/<sha256>, so another version lies beside it and no agent is moved under way.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { MAC } from '../io/platform.js';
import { PROGRAM_STORE, type ConnectorProgram, type Declaration, type PinnedProgram, type ProgramSource, type TemplateDeclaration } from './decl.js';

type External = Pick<NonNullable<TemplateDeclaration['externals']>[string], 'programs'>;
type Settings = Pick<Declaration, 'settings' | 'parameters'>;

export const isPinned = (source: ProgramSource | undefined): source is PinnedProgram => source !== undefined && 'url' in source;
/** This machine by the name that a template has for it; null for any other. */
export const programSystem = (platform: string = process.platform, arch: string = process.arch): string | null =>
  platform === 'darwin' && arch === 'arm64' ? 'macos-arm64' : platform === 'linux' && arch === 'x64' ? 'linux-x64' : null;
export const programPath = (pin: Pick<PinnedProgram, 'sha256' | 'path'>): string => PROGRAM_STORE + '/' + pin.sha256 + '/' + pin.path;

let version: number | undefined;
/** The first number of the version of macOS. */
const macVersion = (): number => version ??= Number.parseInt(spawnSync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8', timeout: 10_000 }).stdout ?? '', 10) || 0;

/** Where a program comes from here; undefined where this machine has none. */
export function sourceHere(program: ConnectorProgram, system = programSystem(), release: () => number = macVersion): ProgramSource | undefined {
  const source = system === null ? undefined : program.systems[system];
  return isPinned(source) && source.min_system !== undefined && MAC && release() < Number(source.min_system) ? undefined : source;
}
const holds = ({ when }: ConnectorProgram, { settings, parameters }: Settings): boolean =>
  !when || when.is.includes(settings?.[when.setting] ?? parameters?.[when.setting]?.default ?? '');

/** Whether a connector can run here at all: one that drives programs of other makers needs one of them for this machine. */
export const runsHere = ({ programs }: External, system = programSystem()): boolean => !programs || Object.values(programs).some(each => sourceHere(each, system) !== undefined);

/** What a connector's slot for a program gets: its path, or nothing where its settings or this machine have no use for it. */
export function boundProgram(program: ConnectorProgram, settings: Settings): string {
  const source = holds(program, settings) ? sourceHere(program) : undefined;
  return source === undefined ? '' : isPinned(source) ? programPath(source) : source.at;
}

/** One program that the connectors of an agent need here. */
export interface ProgramNeed { title: string; source: ProgramSource }
/** What the connectors that are on need here. `own`: also what the person installs, which counts only where a choice of it is made. */
export function programNeeds(decl: Pick<Declaration, 'externals'> & Settings, own = false): ProgramNeed[] {
  const needs = new Map<string, ProgramNeed>();
  for (const { programs } of Object.values(decl.externals ?? {})) for (const program of Object.values(programs ?? {})) {
    const source = holds(program, decl) ? sourceHere(program) : undefined;
    if (source && (own || isPinned(source) || source.apt)) needs.set(isPinned(source) ? source.sha256 : source.at, { title: program.title, source });
  }
  return [...needs.values()];
}

/** The answers to a setting (`key`) that stand for a program which the person would have to install first, by its name. */
export function absentChoices(template: Pick<TemplateDeclaration, 'externals'>, key: string, there: (file: string) => boolean = fs.existsSync): Map<string, { title: string; from: string }> {
  const absent = new Map<string, { title: string; from: string }>();
  for (const { programs } of Object.values(template.externals ?? {})) for (const program of Object.values(programs ?? {})) {
    const source = sourceHere(program);
    if (program.when?.setting !== key || !source || isPinned(source) || source.from === undefined || there(source.at)) continue;
    for (const choice of program.when.is) absent.set(choice, { title: program.title, from: source.from });
  }
  return absent;
}

// Ubuntu lets a program make a sandbox of its own only where AppArmor knows the program. This says so for Chromium as unpacked here.
export const APPARMOR_PROFILE = '/etc/apparmor.d/connectome-chromium';
const RESTRICTED = '/proc/sys/kernel/apparmor_restrict_unprivileged_userns';
export const profileText = (program: string): string => '# Written by connectome-kitchen: lets the Chromium of the agents\' browser make its own sandbox.\n' +
  'abi <abi/4.0>,\ninclude <tunables/global>\n\nprofile connectome-chromium ' + PROGRAM_STORE + '/*/' + program + ' flags=(unconfined) {\n  userns,\n}\n';
const read = (file: string): string => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
const parser = (): string | undefined => ['/usr/sbin/apparmor_parser', '/sbin/apparmor_parser'].find(file => fs.existsSync(file));

/** What is still missing of a program: its files, packages of the system, and the word to AppArmor. */
export interface Missing { files: boolean; packages: string[]; profile: boolean }
export function missingOf(source: ProgramSource, installed: (name: string) => boolean = debian): Missing {
  const packages = (source.apt ?? []).filter(name => !installed(name));
  if (!isPinned(source)) return { files: !fs.existsSync(source.at), packages: fs.existsSync(source.at) ? [] : packages, profile: false };
  const files = !fs.existsSync(programPath(source));
  if (files && !MAC && source.url.endsWith('.zip') && !fs.existsSync('/usr/bin/unzip')) packages.push('unzip');
  return { files, packages,
    profile: source.userns === true && read(RESTRICTED).trim() === '1' && parser() !== undefined && read(APPARMOR_PROFILE) !== profileText(source.path) };
}
function debian(name: string): boolean {
  const out = spawnSync('/usr/bin/dpkg-query', ['-W', '-f', '${Status}\n', name], { encoding: 'utf8', timeout: 20_000, env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } });
  return (out.stdout ?? '').split('\n').includes('install ok installed');
}

/** Root's part, in one line to run by hand too: its own copy of the archive, checked again, unpacked beside its place and then put there. */
function unpackScript(source: PinnedProgram): string {
  const zip = source.url.endsWith('.zip');
  return ['set -eu', 'umask 022', 'PATH=/usr/bin:/bin:/usr/sbin:/sbin', '[ ! -e "$3" ] || exit 0', 'mkdir -p "${3%/*}"', 'find "${3%/*}" -mindepth 1 -maxdepth 1 -name ".install.*" -mtime +0 -exec rm -rf {} + || :', 't=$(mktemp -d "${3%/*}/.install.XXXXXX")', 'trap \'rm -rf "$t"\' EXIT',
    'cp "$1" "$t/archive"', 'got=$(' + (MAC ? 'shasum -a 256' : 'sha256sum') + ' "$t/archive")',
    '[ "${got%% *}" = "$2" ] || { echo "The archive does not match its SHA-256" >&2; exit 1; }', 'mkdir "$t/tree"',
    zip ? MAC ? 'ditto -x -k "$t/archive" "$t/tree"' : 'unzip -q "$t/archive" -d "$t/tree"' : 'tar -xzf "$t/archive" -C "$t/tree" --no-same-owner --no-same-permissions',
    'chown -R 0:0 "$t/tree"', 'chmod -R u+rwX,go+rX,go-w "$t/tree"', 'mv ' + (MAC ? '' : '-T ') + '"$t/tree" "$3" || [ -e "$3" ]',
    // Two at once: the second finds the folder there. On a Mac it leaves its copy inside.
    'rm -rf "$3/tree" || :', '[ -e "$3" ]'].join('; ');
}

/** Root's commands for what is missing. `file`: the archive, downloaded and checked. */
export function programCommands(source: ProgramSource, missing: Missing, file: string): string[][] {
  const apt = ['/usr/bin/env', 'DEBIAN_FRONTEND=noninteractive', '/usr/bin/apt-get'];
  const commands = missing.packages.length ? [[...apt, 'update'], [...apt, 'install', '-y', '--no-install-recommends', ...missing.packages]] : [];
  if (!isPinned(source)) return commands;
  if (missing.files) commands.push(['/bin/sh', '-c', unpackScript(source), 'connectome-program', file, source.sha256, PROGRAM_STORE + '/' + source.sha256]);
  if (missing.profile) commands.push(['/bin/sh', '-c', 'umask 022; printf %s "$1" >"$2" && "$3" -r "$2" || { rm -f "$2"; exit 1; }', 'connectome-program', profileText(source.path), APPARMOR_PROFILE, parser() ?? '/usr/sbin/apparmor_parser']);
  return commands;
}
