/**
 * `kitchen delete AGENT` and `kitchen uninstall`. Both first show every path that goes, what stays and why, and what of a
 * memory is in no backup; then they ask, at a terminal only. What goes is what an agent's declaration names and Kitchen's
 * marks prove, never a guess: anything else in the agent's folder is shown by name and goes only on a second yes.
 *
 * There is no journal. The declaration goes last, so the same command finishes a deletion that was cut off, and each
 * directory is renamed aside (`.NAME.deleting`) before it is emptied, so that one half gone is never taken for a whole one.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { accountInfo } from '../io/account.js';
import { loginDomain, MARKER, readJob, readStableUnit } from '../io/launchd.js';
import { ADMIN_BIN, MAC } from '../io/platform.js';
import { CODEX_STATE } from './agent-cli.js';
import { backupMarker, backupUnits } from './backup.js';
import { TOOL_DEFAULTS } from './decl.js';
import { KitchenError } from './errors.js';
import { loadCaller, lockKitchen, type Caller, type OpOptions, type Outcome } from './ops.js';
import { MAC_TMPDIR } from './process.js';
import type { KitchenUI } from './prompt.js';
import { remove } from './retire.js';
import { occupied } from './state.js';
import { agents, homely } from './typed.js';

/** `link`: only the link goes, and what it leads to stays. */
export interface Part { path: string; what: string; files: number; bytes: number; link?: string }
export interface Kept { path: string; why: string }
export interface AgentPlan {
  name: string; decl: string; folder: string;
  /** In the order they go; `settings`, by which a deletion that was cut off is found again, after them. */
  parts: Part[]; settings: Part[];
  /** In the agent's folder, and not put there by Kitchen or the agent. */
  strangers: Part[];
  stays: Kept[]; memory: string[]; backups: string[]; empty: string[];
}
export interface UninstallPlan { agents: AgentPlan[]; orphans: string[]; parts: Part[]; stays: Kept[]; empty: string[]; machine: string[]; notes: string[] }
export interface DeleteSeams {
  home?: string; tmp?: string; mac?: boolean; machine?: readonly string[]; systemctl?: string; agents?: Map<string, string>;
  /** Runs `sudo argv`; asks for the password on the terminal. */
  sudo?: (argv: readonly string[]) => { status: number | null; stdout: string };
  processes?: () => string;
  privacy?: () => void;
}
/** The account's home and temporary directory, and which of the two systems this is. */
interface Where { home: string; tmp: string; mac: boolean }
const whereOf = ({ home, tmp, mac }: DeleteSeams): Where => ({ home: home ?? accountInfo().homedir, tmp: fs.realpathSync(tmp ?? (MAC ? MAC_TMPDIR : '/tmp')), mac: mac ?? MAC });
export interface DeleteOptions { planOnly: boolean; changes: string[]; seams?: DeleteSeams }

const inside = (file: string, dir: string) => file.startsWith(dir + '/');
const overlap = (a: string, b: string) => a === b || inside(a, b) || inside(b, a);
const list = (dir: string): string[] => { try { return fs.readdirSync(dir).sort(); } catch { return []; } };
const isDir = (file: string) => fs.lstatSync(file, { throwIfNoEntry: false })?.isDirectory() === true;
const many = (count: number, one: string, more = one + 's') => count + ' ' + (count === 1 ? one : more);
const sizeOf = (bytes: number) => bytes < 1000 ? bytes + ' bytes' : bytes < 1e6 ? Math.round(bytes / 1e3) + ' KB' : bytes < 1e9 ? (bytes / 1e6).toFixed(1) + ' MB' : (bytes / 1e9).toFixed(1) + ' GB';

/** Whether only real directories of this account lead from the home directory to `file`: nothing is deleted through a link. */
function plainWay(file: string, home: string): boolean {
  if (!inside(file, home)) return false;
  for (let dir = path.dirname(file); dir !== home; dir = path.dirname(dir)) if (occupied(dir) && (!isDir(dir) || !mine(dir))) return false;
  return true;
}
const NOT_PLAIN = 'it is not in directories of this account alone, so connectome-kitchen does not delete there';
const DELETING = /^\..+\.deleting$/u;
const aside = (file: string) => path.join(path.dirname(file), '.' + path.basename(file) + '.deleting');
const there = (file: string) => occupied(file) || occupied(aside(file));

/** Links are counted and never followed. */
function measure(file: string, total = { files: 0, bytes: 0 }): { files: number; bytes: number } {
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (info?.isDirectory()) for (const name of list(file)) measure(path.join(file, name), total);
  else if (info) { total.files++; total.bytes += info.size; }
  return total;
}
function part(file: string, what: string): Part {
  const link = fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() ? fs.readlinkSync(file) : undefined;
  return { path: file, what, ...measure(aside(file), measure(file)), ...(link !== undefined && { link }) };
}

/** Never through a link. A build's directories can be read-only: they are its account's own. */
function erase(file: string): void {
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!info) return;
  if (!info.isDirectory()) { fs.unlinkSync(file); return; }
  if ((info.mode & 0o700) !== 0o700) fs.chmodSync(file, 0o700);
  for (const name of fs.readdirSync(file)) erase(path.join(file, name));
  fs.rmdirSync(file);
}
function wipe({ path: file }: Part, { home, tmp }: Where, changes: string[]): void {
  if (!inside(file, home) && !inside(file, tmp)) throw new Error('outside the account');
  const held = aside(file);
  try {
    if (!there(file)) return;
    erase(held);
    if (isDir(file)) { fs.renameSync(file, held); erase(held); } else if (occupied(file)) fs.unlinkSync(file);
  } catch (error) {
    throw new KitchenError('E_FAILED', 'could not delete ' + file + ' (' + String((error as NodeJS.ErrnoException).code ?? 'unknown') + '). Run the same command again once that is corrected: it goes on from here');
  }
  changes.push('deleted ' + file);
}
function prune(dirs: readonly string[], changes: string[]): void {
  for (const dir of dirs) {
    if (!isDir(dir)) continue;
    const left = list(dir);
    if (left.length === 1 && left[0] === '.DS_Store') fs.unlinkSync(path.join(dir, left[0]));
    try { fs.rmdirSync(dir); } catch { continue; /* something is in it */ }
    changes.push('deleted ' + dir);
  }
}

const SSH = 'ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10';
/** What of this memory is in no other place. Asks its backup, and says so where that gives no answer. */
function memoryLines(repo: string, home: string, git: string): string[] {
  const run = (...args: string[]) => {
    const done = spawnSync(git, ['-C', repo, '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], { encoding: 'utf8', timeout: 25_000, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 << 20,
      env: { PATH: '/usr/bin:/bin', HOME: home, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_ALLOW_PROTOCOL: 'https:ssh:file', GIT_SSH_COMMAND: SSH } });
    return done.status === 0 ? done.stdout.trim() : null;
  };
  const at = homely(repo), all = Number(run('rev-list', '--count', 'HEAD') ?? 0), url = run('config', '--local', '--get', 'remote.origin.url');
  const open = (run('status', '--porcelain') ?? '').split('\n').filter(Boolean).length;
  const loose = open ? [at + ' has ' + many(open, 'change') + ' that ' + (open === 1 ? 'is' : 'are') + ' in no commit.'] : [];
  if (!url) return ['There is no backup of ' + at + ' (' + many(all, 'commit') + '). Once it is deleted, nothing brings it back.', ...loose];
  const said = run('ls-remote', '--quiet', '--', url, 'refs/heads/main');
  const sha = said === null ? null : /^[0-9a-f]{40,64}(?=\t)/u.exec(said)?.[0];
  const missing = said === null ? null : sha === undefined ? all : Number(run('rev-list', '--count', 'HEAD', '^' + sha) ?? NaN);
  const stays = ' The copy there is not deleted: that repository is yours to keep or to delete.';
  if (missing === null) return ['The backup of ' + at + ' at ' + url + ' did not answer, so it may lack the newest commits.' + stays, ...loose];
  if (Number.isNaN(missing)) return ['The backup of ' + at + ' at ' + url + ' holds another history than this one, so this one may be in no other place.' + stays, ...loose];
  if (missing) return [many(missing, 'commit') + ' of ' + at + ' ' + (missing === 1 ? 'is' : 'are') + ' not in its backup at ' + url + '. To send ' + (missing === 1 ? 'it' : 'them') + ' there first, leave this and run:', '  git -C ' + at + ' push origin main', stays.trim(), ...loose];
  return ['The backup of ' + at + ' at ' + url + ' has every commit of it.' + stays, ...loose];
}

const isRepo = (dir: string) => isDir(path.join(dir, '.git'));
/** Kitchen leaves its mark in every state directory it makes. */
const marked = (dir: string) => isDir(dir) && (occupied(path.join(dir, '.kitchen-origin')) || (isRepo(dir) && occupied(path.join(dir, '.git/kitchen-origin'))) || !list(dir).length);
/** What `/session new` puts beside a memory: a memory of the new conversation's own, also after that conversation is gone. */
const ownMemories = (memory: string) => list(path.dirname(memory)).filter(name => name.startsWith(path.basename(memory) + '-') &&
  /^[0-9a-f]{8}$/u.test(name.slice(path.basename(memory).length + 1))).map(name => path.join(path.dirname(memory), name)).filter(isRepo);

const backupFiles = (home: string, unitDir: string, name: string, mac: boolean) => mac ? [path.join(home, 'Library/LaunchAgents', name + '.plist')]
  : [path.join(unitDir, name + '.timer'), path.join(unitDir, name + '.service')];
const okfyScratch = (memory: string, tmp: string) => {
  try { return path.join(tmp, 'okfy-publication-' + process.getuid!() + '-' + createHash('sha256').update(fs.realpathSync(memory)).digest('hex').slice(0, 32)); } catch { return null; }
};
const mine = (file: string) => fs.lstatSync(file, { throwIfNoEntry: false })?.uid === process.getuid!();

/** Every place that a declaration names, and its folder. */
const placesOf = ({ layer: { paths, inputs } }: Caller, decl: string) => [paths.root, paths.data_dir, paths.state, ...Object.values(paths.resources ?? {}), paths.secrets_file, inputs.dir, decl];

/** `goes`: it is deleted in the same go, so what the two share is not kept for it. */
interface Other { name: string; places: readonly string[]; goes?: boolean }
function surveyAgent(caller: Caller, decl: string, others: readonly Other[], where: Where): AgentPlan {
  const { home, tmp, mac } = where;
  const { layer, unit } = caller, { paths, inputs, tools } = layer, folder = path.dirname(decl), label = unit.replace(/\.service$/u, '');
  const parts: Part[] = [], stays: Kept[] = [], repos: string[] = [];
  const add = (file: string, what: string, made: boolean = true) => {
    const ours = made || fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() === true;
    if (!there(file) || parts.some(each => each.path === file)) return;
    const user = others.find(({ places }) => places.some(place => overlap(place, file)));
    if (user && !user.goes) { stays.push({ path: file, why: 'the agent ' + user.name + ' uses it too' }); return; }
    // In the agent's folder it is shown with what else Kitchen did not put there.
    if (!ours && occupied(file)) { if (!inside(file, folder)) stays.push({ path: file, why: 'connectome-kitchen did not make it' }); return; }
    if (!plainWay(file, home)) { stays.push({ path: file, why: NOT_PLAIN }); return; }
    const found = part(file, what);
    parts.push(found);
    if (found.link !== undefined) stays.push({ path: path.resolve(path.dirname(file), found.link), why: homely(file) + ' is only a link to it' });
  };
  const memory = (dir: string, what: string, own = false) => {
    const scratch = okfyScratch(dir, tmp);
    add(dir, what, own || marked(dir));
    if (parts.some(each => each.path === dir)) {
      if (isRepo(dir)) repos.push(dir);
      if (scratch && there(scratch) && mine(scratch)) parts.push(part(scratch, 'working files of its memory'));
    }
  };
  for (const each of Object.values(paths.resources ?? {})) {
    memory(each, 'its memory, with its history');
    for (const own of ownMemories(each)) memory(own, 'the memory of another of its conversations', true);
  }
  add(paths.data_dir, 'what you and it have said', marked(paths.data_dir));
  for (const name of [path.basename(paths.secrets_file), ...list(path.dirname(paths.secrets_file)).filter(each => each.startsWith(path.basename(paths.secrets_file) + '.binding-'))])
    add(path.join(path.dirname(paths.secrets_file), name), 'the keys for its model and connectors');
  for (const name of list(paths.state)) {
    const file = path.join(paths.state, name);
    if (name.startsWith(CODEX_STATE)) add(file, 'the sign-in for its model');
    else if (isRepo(file)) memory(file, 'its memory, with its history');
    else if (!DELETING.test(name)) add(file, 'state of its connectors', marked(file));
    else add(path.join(paths.state, name.slice(1, -'.deleting'.length)), 'what a deletion that was cut off left');
  }
  const STORE = ['objects', 'staged', '.tmp', '.lock', 'SHA256SUMS'], stored = list(inputs.dir);
  if (stored.includes('objects') && stored.every(name => STORE.includes(name))) add(inputs.dir, 'what it was built from');
  else for (const name of STORE) add(path.join(inputs.dir, name), 'what it was built from');
  if (occupied(aside(inputs.dir))) add(inputs.dir, 'what it was built from');
  if (mac) for (const name of [label + '.log', label + '.log.1']) add(path.join(home, 'Library/Logs/connectome', name), 'the log of its service');
  // Kitchen's own records and lock are in the root, so it goes after the rest.
  if (inside(paths.base, folder)) add(path.join(paths.base, '.kitchen'), 'its own copy of its program');
  add(paths.root, 'its own copy of its program, and the records of connectome-kitchen', occupied(path.join(paths.root, 'kitchen')) || (isDir(paths.root) && !list(paths.root).length));

  const settings: Part[] = [], strangers: Part[] = [], hollow: string[] = [];
  // The folder is the agent's where its data and program are in it. A settings file elsewhere says nothing about its neighbours.
  const whole = inside(folder, home) && inside(paths.root, folder) && inside(paths.data_dir, folder);
  const file = path.basename(decl);
  for (const name of list(folder)) if (name === file || name === file + '.terminal' || (whole && name === '.DS_Store') || name.startsWith('.kitchen-'))
    settings.push(part(path.join(folder, name), 'its settings'));
  settings.sort((a, b) => Number(a.path === decl) - Number(b.path === decl));
  const known = [...parts, ...settings].map(each => each.path);
  const look = (dir: string) => {
    for (const name of list(dir)) {
      const at = path.join(dir, name);
      if (known.some(each => each === at || aside(each) === at || inside(at, each))) continue;
      const other = others.find(({ places }) => places.some(place => overlap(place, at)));
      if (other) { if (!other.goes) stays.push({ path: at, why: 'it belongs to the agent ' + other.name }); continue; }
      if (name === '.DS_Store' || DELETING.test(name) || /\.kitchen-new-/u.test(name)) { parts.splice(-1, 0, part(at, 'left over')); continue; }
      if (isDir(at) && (known.some(each => inside(each, at)) || !measure(at).files)) { hollow.push(at); look(at); continue; }
      strangers.push(part(at, 'not made by connectome-kitchen'));
    }
  };
  if (whole) look(folder);
  else {
    const rest = list(folder).filter(name => !settings.some(each => path.basename(each.path) === name) && !parts.some(each => overlap(each.path, path.join(folder, name))));
    if (rest.length && folder !== home) stays.push({ path: folder, why: 'it holds ' + many(rest.length, 'other thing') });
  }
  const output = path.join(paths.root, 'workspace/output'), made = measure(output);
  const backups = repos.map(repo => backupUnits(repo, '', tools.git).name).filter(name => backupFiles(home, paths.unit_dir, name, mac).some(occupied) || there(path.join(home, 'Library/Logs', name + '.log')));
  const linked = path.join(home, 'connectome', layer.name);
  if (linked !== folder && occupied(linked) && fs.lstatSync(linked).isSymbolicLink() && path.resolve(path.dirname(linked), fs.readlinkSync(linked)) === folder)
    settings.push(part(linked, 'the link by which kitchen finds it'));
  return { name: layer.name, decl, folder, parts, settings, strangers, stays, backups,
    memory: [...repos.flatMap(repo => memoryLines(repo, home, tools.git)), ...(made.files ? [many(made.files, 'file') + ' that the agent made for you ' + (made.files === 1 ? 'is' : 'are') + ' in ' + homely(output) + '. Copy what you want to keep.'] : [])],
    empty: [...hollow.reverse(), paths.state, inputs.dir, paths.base, ...SCATTERED.map(dir => path.join(home, dir))].filter(dir => inside(dir, home)) };
}

/** Where the agents of releases up to v0.1.0-rc.5 have their parts, one of each kind for them all. */
const SCATTERED = ['.local/state/connectome', '.local/share/connectome-state', '.config/connectome-secrets', 'kitchen-inputs', '.local/share/connectome'];
const partLine = ({ path: file, what, files, bytes, link }: Part) => '  ' + homely(file) + '  (' + what + (link !== undefined ? ': only the link' : files > 1 ? ', ' + many(files, 'file') + ', ' + sizeOf(bytes) : bytes ? ', ' + sizeOf(bytes) : '') + ')';
function showAgent(ui: KitchenUI, plan: AgentPlan, unit: string | null): void {
  ui.section('Agent ' + plan.name);
  ui.plain('This is deleted:');
  if (unit) ui.plain('  ' + unit + '  (its background service, stopped first)');
  if (plan.backups.length) ui.plain('  ' + many(plan.backups.length, 'backup schedule') + ' of its memory');
  for (const each of [...plan.parts, ...plan.settings]) ui.plain(partLine(each));
  if (plan.memory.length) { ui.plain(''); for (const line of plan.memory) ui.plain(line); }
  showStays(ui, plan.stays);
  if (plan.strangers.length) {
    ui.plain('');
    ui.plain('These are in its folder too, and connectome-kitchen did not put them there:');
    for (const each of plan.strangers) ui.plain(partLine(each));
  }
}
function showStays(ui: KitchenUI, stays: readonly Kept[]): void {
  if (!stays.length) return;
  ui.plain('');
  ui.plain('This stays:');
  for (const { path: file, why } of stays) ui.plain('  ' + homely(file) + '  (' + why + ')');
}

/** Turns one backup schedule off and removes its files, where they are Kitchen's own. */
function endBackup(name: string, home: string, unitDir: string, systemctl: string, mac: boolean, changes: string[]): void {
  const files = backupFiles(home, unitDir, name, mac).filter(occupied);
  for (const file of files) if (!fs.lstatSync(file).isFile() || !(mac ? fs.readFileSync(file, 'utf8').includes(MARKER) : fs.readFileSync(file, 'utf8').startsWith(backupMarker + '\n')))
    throw new KitchenError('E_UNIT_CONFLICT', file + ' was not written by connectome-kitchen, or was changed since. Remove it yourself and run this again');
  if (files.length) {
    if (mac) endJob(name, systemctl);
    else for (const args of [['disable', '--now', name + '.timer'], ['stop', name + '.service']])
      if (files.some(file => file.endsWith(args.at(-1)!)) && call(systemctl, ['--user', ...args]).status !== 0) throw new KitchenError('E_UNIT', 'the backup schedule ' + name + ' could not be turned off');
    for (const file of files) { fs.unlinkSync(file); changes.push('deleted ' + file); }
    if (!mac) call(systemctl, ['--user', 'daemon-reload']);
  }
  const log = path.join(home, 'Library/Logs', name + '.log');
  if (mac && occupied(log)) { fs.unlinkSync(log); changes.push('deleted ' + log); }
}
const call = (file: string, args: readonly string[]) => spawnSync(file, args, { encoding: 'utf8', timeout: 90_000, stdio: ['ignore', 'pipe', 'ignore'] });
/** launchd ends the job before it answers, or a moment after. */
function endJob(label: string, launchctl: string): void {
  const at = loginDomain() + '/' + label, loaded = () => readJob(call(launchctl, ['print', at]).stdout ?? '') !== null;
  call(launchctl, ['bootout', at]);
  for (let tries = 0; loaded(); tries++) {
    if (tries > 350) throw new KitchenError('E_UNIT', 'launchd did not end ' + label);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
  }
}

function eraseAgent(plan: AgentPlan, caller: Caller, where: Where, alsoStrangers: boolean, changes: string[]): Kept[] {
  const { home, mac } = where;
  const { layer, unit, keep } = caller, unitFile = path.join(layer.paths.unit_dir, unit);
  caller.changes = changes;
  if (!occupied(layer.paths.root) && ownUnit(unitFile)?.startsWith(layer.paths.root + '/')) endOrphan(unit, layer.paths.unit_dir, home, layer.tools.systemctl, mac, changes);
  else {
    const stopped = remove(caller);
    if (stopped.status !== 0) throw new KitchenError(String(stopped.core['error_code'] ?? 'E_UNIT'), 'the agent could not be stopped, so none of its files was deleted: ' + String(stopped.core['msg'] ?? 'the service manager did not confirm it'));
  }
  // An agent that runs in its terminal holds this lock while it runs.
  const fd = occupied(keep) ? lockKitchen(caller, true) : null;
  try {
    if (occupied(unitFile)) throw new KitchenError('E_UNIT', 'the agent was started again meanwhile, so none of its files was deleted. Run this again');
    for (const name of plan.backups) endBackup(name, home, layer.paths.unit_dir, layer.tools.systemctl, mac, changes);
    for (const each of [...(alsoStrangers ? plan.strangers : []), ...plan.parts]) wipe(each, where, changes);
  } finally { if (fd !== null) fs.closeSync(fd); }
  prune(plan.empty, changes);
  for (const each of plan.settings) wipe(each, where, changes);
  prune([plan.folder, path.join(home, 'connectome')], changes);
  return [...plan.stays, ...(alsoStrangers || !plan.strangers.length ? [] : [{ path: plan.folder, why: 'it holds what connectome-kitchen did not put there' }])];
}

/** The launcher that a stable unit exactly as Kitchen writes it names, or null. */
function ownUnit(file: string): string | null {
  try { return fs.lstatSync(file).isFile() ? readStableUnit(fs.readFileSync(file, 'utf8'))?.launcher ?? null : null; } catch { return null; }
}
/** The service of an agent whose folder was deleted by hand. Its text proves that it is Kitchen's; there is nothing else to check. */
function endOrphan(unit: string, unitDir: string, home: string, systemctl: string, mac: boolean, changes: string[]): void {
  const label = unit.replace(/\.service$/u, ''), plist = path.join(home, 'Library/LaunchAgents', label + '.plist');
  if (mac) endJob(label, systemctl);
  else if (call(systemctl, ['--user', 'stop', unit]).status !== 0) throw new KitchenError('E_UNIT', 'the service ' + unit + ' could not be stopped');
  const files = [path.join(unitDir, 'default.target.wants', unit), path.join(unitDir, unit)];
  if (mac && occupied(plist) && fs.readFileSync(plist, 'utf8').includes(MARKER)) files.unshift(plist);
  for (const file of files) if (occupied(file)) { fs.unlinkSync(file); changes.push('deleted ' + file); }
  if (!mac) { call(systemctl, ['--user', 'daemon-reload']); call(systemctl, ['--user', 'reset-failed', unit]); }
}

const TERMINAL = ' asks before it deletes anything, so it needs a terminal. --plan-only shows what it would delete';
async function agree(ui: KitchenUI, op: string, word: string, strangers: number): Promise<boolean> {
  const ask = ui.interview!;
  ui.plain('');
  const also = strangers ? await ask.confirm('Delete what connectome-kitchen did not put there too (' + many(strangers, 'entry', 'entries') + ' above)?') : false;
  const said = (await ask.text('There is no way back. To delete, type ' + word) ?? '').trim();
  if (said !== word) throw new KitchenError('E_ABORTED', op + ': that was not ' + word + ', so nothing was deleted');
  return also;
}
const agentView = ({ name, decl, parts, settings, strangers, stays, memory, backups }: AgentPlan) => ({ name, decl, deletes: [...parts, ...settings], not_ours: strangers, stays, memory, backup_schedules: backups });

export async function deleteAgent(decl: string, options: OpOptions, ui: KitchenUI, { planOnly, changes, seams = {} }: DeleteOptions): Promise<Outcome> {
  const where = whereOf(seams), { home } = where, caller = loadCaller(decl, options, true);
  const all = seams.agents ?? agents(), others = [...all].filter(([, file]) => file !== decl).flatMap(([name, file]) => {
    try { return [{ name, places: placesOf(loadCaller(file, options, true), file) }]; } catch { return [{ name, places: [path.dirname(file)] }]; }
  });
  const plan = surveyAgent(caller, decl, others, where), unit = path.join(caller.layer.paths.unit_dir, caller.unit);
  if (planOnly) return { status: 0, core: { changed: false, plan_only: true, agents: [agentView(plan)] } };
  if (!ui.interview) throw new KitchenError('E_CONTRACT', 'kitchen delete' + TERMINAL);
  showAgent(ui, plan, occupied(unit) ? homely(unit) : null);
  const also = await agree(ui, 'kitchen delete', plan.name, plan.strangers.length);
  const done = ui.spinner('Delete ' + plan.name);
  let stays: Kept[];
  try { stays = eraseAgent(plan, caller, where, also, changes); done(true); } catch (error) { done(false); throw error; }
  if (plan.strangers.length && !also) showStays(ui, stays.slice(-1));
  ui.plain(plan.name + ' is deleted.' + (others.length ? ' ' + (others.length === 1 ? 'The agent ' + others[0]!.name + ' stays' : 'The other agents stay') + ' as ' + (others.length === 1 ? 'it was.' : 'they were.')
    : ' connectome-kitchen and Connectome stay, for the next agent. To remove them too:'));
  if (!others.length) ui.plain('  kitchen uninstall');
  return { status: 0, core: { changed: true, deleted: plan.name, changes, stays } };
}

// ---------------------------------------------------------------------------------------------------------------------
// uninstall

/** Whether another account has an agent or Kitchen: then what they share stays. Else deletes `$3`..., all outside the homes. */
const ROOT = [
  'set -eu', 'PATH=/usr/bin:/bin:/usr/sbin:/sbin', 'export PATH', 'mine=$1 mac=$2 kept=$(mktemp)', 'shift 2',
  'if [ "$mac" = yes ]; then dscl . -list /Users NFSHomeDirectory; else getent passwd | awk -F: \'{print $1, $6}\'; fi | while read -r who home; do',
  '  [ "$home" != "$mine" ] && [ -d "$home" ] || continue',
  '  for each in "$home"/connectome/*/agent.yaml "$home/bundle-memory/agent.yaml" "$home/.local/share/connectome/.kitchen"; do',
  '    [ ! -e "$each" ] || { echo "$who"; break; }',
  '  done',
  'done >"$kept"',
  'if [ -s "$kept" ]; then sort -u "$kept"; rm -f "$kept"; exit 0; fi',
  'rm -f "$kept"',
  'for each; do rm -rf -- "$each"; done',
  'for each in /usr/local/libexec /root/.bun/install/cache /root/.bun/install /root/.bun /nonexistent/.bun/install/cache /nonexistent/.bun/install /nonexistent/.bun /nonexistent $([ "$mac" = no ] || echo /opt); do',
  '  [ ! -d "$each" ] || rmdir -- "$each" 2>/dev/null || :',
  'done',
].join('\n');
/** Bun's own cache of the programs it ran, which it makes again; as root, it wrote one more for Kitchen's helper. */
const BUN_CACHE = '.bun/install/cache/@t@';

export async function uninstall(options: OpOptions, ui: KitchenUI, { planOnly, changes, seams = {} }: DeleteOptions): Promise<Outcome> {
  const where = whereOf(seams), { home, tmp, mac } = where, systemctl = seams.systemctl ?? TOOL_DEFAULTS.systemctl, uid = process.getuid!();
  const at = (...words: string[]) => path.join(home, ...words), unitDir = at('.config/systemd/user');
  const found = [...(seams.agents ?? agents())];
  // The one place of an agent of releases up to v0.1.0-rc.5.
  if (!seams.agents && occupied(at('bundle-memory/agent.yaml')) && !found.some(([, file]) => file === at('bundle-memory/agent.yaml'))) found.push(['bundle-memory', at('bundle-memory/agent.yaml')]);
  const callers: { name: string; file: string; caller: Caller }[] = [], orphans: string[] = [];
  const cannot = (what: string) => { throw new KitchenError('E_DECL', what + '. Nothing was deleted'); };
  for (const [name, file] of found) {
    try { callers.push({ name, file, caller: loadCaller(file, options, true) }); }
    catch (error) { cannot('the settings of the agent ' + name + ' cannot be used (' + (error instanceof KitchenError ? error.detail : 'unknown') + '). Correct ' + file + ', or delete that folder yourself, and run this again'); }
  }
  for (const name of list(unitDir).filter(each => /^connectome-.+\.service$/u.test(each))) {
    const launcher = ownUnit(path.join(unitDir, name));
    if (launcher === null || callers.some(({ caller }) => caller.unit === name)) continue;
    const root = path.dirname(launcher), file = path.join(root, '../../../agent.yaml');
    if (!occupied(root)) { orphans.push(name); continue; }
    let caller: Caller | undefined;
    try { caller = loadCaller(file, options, true); } catch { /* below */ }
    if (caller?.layer.paths.root !== root) cannot('there is another agent, whose program is in ' + root + '. Delete it first: kitchen delete --decl /full/path/to/its/agent.yaml');
    callers.push({ name: caller!.layer.name, file, caller: caller! });
  }
  const plans = callers.map(({ caller, file }) => surveyAgent(caller, file, callers.filter(each => each.caller !== caller)
    .map(each => ({ name: each.name, places: placesOf(each.caller, each.file), goes: true })), where));

  const parts: Part[] = [], stays: Kept[] = [], notes: string[] = [];
  const covered = (file: string) => plans.some(plan => [...plan.parts, ...plan.settings].some(each => each.path === file || inside(file, each.path)) || (plan.folder !== home && inside(file, plan.folder)));
  const add = (file: string, what: string) => { if (there(file) && !covered(file)) { if (plainWay(file, home)) parts.push(part(file, what)); else stays.push({ path: file, why: NOT_PLAIN }); } };
  // What an agent whose settings are gone has left, where Kitchen's marks prove it.
  const share = at('.local/share/connectome');
  for (const [dir, ours] of [[share, (file: string) => occupied(path.join(file, 'kitchen'))], [at('.local/state/connectome'), marked],
    [at('.local/share/connectome-state'), (file: string) => list(file).every(name => marked(path.join(file, name)) || name.startsWith(CODEX_STATE))]] as const)
    for (const name of list(dir)) {
      const file = path.join(dir, name);
      if (name === '.kitchen' || covered(file) || plans.some(plan => plan.parts.some(each => inside(each.path, file)))) continue;
      if (ours(file)) add(file, 'left by an agent whose settings are gone'); else stays.push({ path: file, why: 'connectome-kitchen cannot tell whose it is' });
    }
  const backups = [...new Set(list(mac ? at('Library/LaunchAgents') : unitDir).flatMap(name => /^(kitchen-backup-[0-9a-f]{20})\.(?:timer|service|plist)$/u.exec(name)?.[1] ?? []))].filter(name => !plans.some(plan => plan.backups.includes(name)));
  if (mac) for (const name of list(at('Library/Logs')).filter(each => each === 'connectome' || /^kitchen-backup-[0-9a-f]{20}\.log$/u.test(each))) add(at('Library/Logs', name), 'logs');
  for (const name of list(tmp).filter(each => each.startsWith('okfy-publication-' + uid + '-') || /^connectome-install\.[A-Za-z0-9]{6}$/u.test(each)))
    if (mine(path.join(tmp, name)) && !covered(path.join(tmp, name))) parts.push(part(path.join(tmp, name), 'working files'));
  for (const name of mac ? ['Library/Caches/bun/@t@', BUN_CACHE] : [BUN_CACHE]) add(at(name), "Bun's cache of the programs it ran, which it makes again when it needs it");
  // Of a deletion that was cut off after its settings.
  for (const name of list(at('connectome'))) {
    const file = at('connectome', name);
    if (!fs.existsSync(file) || (isDir(file) && !list(file).length)) add(file, 'left over');
  }
  const own: Part[] = [], launcher = at('.local/bin/kitchen'), record = path.join(share, '.kitchen/launcher.json');
  if (occupied(launcher)) {
    let ours = false;
    try { ours = fs.lstatSync(launcher).isFile() && JSON.parse(fs.readFileSync(record, 'utf8')).sha256 === createHash('sha256').update(fs.readFileSync(launcher)).digest('hex'); } catch { /* not ours */ }
    if (ours) own.push(part(launcher, 'the kitchen command')); else stays.push({ path: launcher, why: 'connectome-kitchen did not write it as it is' });
  }
  if (there(path.join(share, '.kitchen'))) own.push(part(path.join(share, '.kitchen'), 'connectome-kitchen'));

  const machine = (seams.machine ?? (mac ? ['/opt/connectome'] : ['/opt/connectome', '/usr/local/sbin/kitchen-store', '/usr/local/libexec/kitchen-store.mjs']))
    .concat(seams.machine ? [] : list('/opt').filter(name => /^connectome-bundle-memory-v0\.1\.0-rc\.[1-5]$/u.test(name)).map(name => '/opt/' + name)).filter(occupied);
  const using = (seams.processes?.() ?? call('/bin/ps', ['-axo', 'pid=,uid=,args=']).stdout ?? '').split('\n').map(line => /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line)).filter(row => row !== null)
    .some(row => Number(row[2]) !== uid && Number(row[2]) !== 0 && row[3]!.includes('/opt/connectome/'));
  if (!mac) {
    const tools = ['bun', 'node', 'codex'].map(name => ADMIN_BIN + '/' + name).filter(occupied);
    if (tools.length) notes.push('Programs that others may use too stay: ' + tools.join(', ') + ', and the Python packages of the system.');
    if (/^Linger=yes$/mu.test(call(TOOL_DEFAULTS.loginctl, ['show-user', accountInfo().username, '-p', 'Linger']).stdout ?? ''))
      notes.push('This account may go on running services after you log out, as its agents needed. If nothing else needs that: sudo loginctl disable-linger ' + accountInfo().username);
    notes.push('What the services wrote to the system journal goes when the journal is rotated.');
  }
  const empty = [...['default.target.wants', 'timers.target.wants'].map(name => path.join(unitDir, name)), unitDir, at('.config/systemd'),
    share, at('.local/share/connectome-state'), at('.local/state/connectome'), at('.config/connectome-secrets'), at('kitchen-inputs'), at('connectome'),
    ...[BUN_CACHE, ...(mac ? ['Library/Caches/bun/@t@'] : [])].flatMap(name => [path.dirname(at(name)), path.dirname(path.dirname(at(name)))]).filter(dir => /bun/u.test(dir)), at('.bun'),
    at('.local/bin'), at('.local/share'), at('.local/state'), at('.local'), at('.config')];
  const plan: UninstallPlan = { agents: plans, orphans, parts: [...parts, ...own], stays, empty, machine: using ? [] : machine, notes };
  if (planOnly) return { status: 0, core: { changed: false, plan_only: true, agents: plans.map(agentView), deletes: plan.parts, services: orphans, backup_schedules: backups, machine: plan.machine, stays, notes } };
  if (!ui.interview) throw new KitchenError('E_CONTRACT', 'kitchen uninstall' + TERMINAL);

  for (const [index, each] of plans.entries()) {
    const unit = path.join(callers[index]!.caller.layer.paths.unit_dir, callers[index]!.caller.unit);
    showAgent(ui, each, occupied(unit) ? homely(unit) : null);
    ui.plain('');
  }
  ui.section('connectome-kitchen and Connectome');
  ui.plain('This is deleted:');
  for (const name of orphans) ui.plain('  ' + homely(path.join(unitDir, name)) + '  (the service of an agent whose folder is gone)');
  if (backups.length) ui.plain('  ' + many(backups.length, 'backup schedule') + ' of a memory that is gone');
  for (const each of plan.parts) ui.plain(partLine(each));
  for (const each of plan.machine) ui.plain('  ' + each + '  (the programs of this computer that the agents share, with an administrator password)');
  if (mac) ui.plain('  the answers you gave macOS about what Connectome may use');
  showStays(ui, [...stays, ...(using ? machine.map(file => ({ path: file, why: 'an agent of another account of this computer is running on it' })) : [])]);
  if (plan.machine.length) ui.plain('If another account of this computer has an agent, ' + plan.machine[0] + ' stays for it.');
  for (const line of notes) ui.plain(line);
  const also = await agree(ui, 'kitchen uninstall', 'uninstall', plans.reduce((sum, each) => sum + each.strangers.length, 0));

  const left = [...stays];
  const step = <T>(label: string, work: () => T): T => { const done = ui.spinner(label); try { const value = work(); done(true); return value; } catch (error) { done(false); throw error; } };
  for (const [index, each] of plans.entries()) left.push(...step('Delete ' + each.name, () => eraseAgent(each, callers[index]!.caller, where, also, changes)));
  step('Delete the rest of this account', () => {
    for (const name of orphans) endOrphan(name, unitDir, home, systemctl, mac, changes);
    for (const name of backups) endBackup(name, home, unitDir, systemctl, mac, changes);
    if (mac) (seams.privacy ?? (() => { call('/usr/bin/tccutil', ['reset', 'All', 'connectome-kitchen.connectome-agent']); }))();
    for (const each of parts) wipe(each, where, changes);
  });
  let byHand: string | undefined;
  if (plan.machine.length) {
    const sudo = seams.sudo ?? sudoOf(ui);
    ui.note('sudo asks for the password of ' + accountInfo().username + ', to delete ' + plan.machine.join(', ') + '. connectome-kitchen does not see it.');
    const targets = [...plan.machine, ...(seams.machine ? [] : ['/root', '/nonexistent'].map(dir => dir + '/' + BUN_CACHE))];
    const done = sudo(['-v']).status === 0 ? sudo(['/bin/sh', '-c', ROOT, 'kitchen-uninstall', home, mac ? 'yes' : 'no', ...targets]) : null;
    const users = done?.stdout.trim().split('\n').filter(Boolean) ?? [];
    if (done?.status !== 0) byHand = 'sudo rm -rf ' + plan.machine.join(' ');
    else if (users.length) left.push(...plan.machine.map(file => ({ path: file, why: 'the account ' + users.join(', ') + ' of this computer has an agent that runs on it' })));
    else changes.push(...plan.machine.map(file => 'deleted ' + file));
  }
  // The command and its program last: until then the same command goes on with what was cut off.
  for (const each of own) wipe(each, where, changes);
  prune(empty, changes);
  if (byHand) { ui.failure('Not deleted, because that needs an administrator'); ui.plain('In an administrator\'s account, run:'); ui.plain('  ' + byHand); }
  showStays(ui, left);
  ui.plain(byHand ? 'Everything of this account is deleted.' : 'connectome-kitchen, Connectome and ' + (plans.length ? 'every agent' : 'what the agents had left') + ' of this account are deleted.');
  return { status: byHand ? 1 : 0, core: { changed: true, changes, stays: left, ...(byHand && { error_code: 'E_SUDO', msg: 'an administrator has to delete ' + plan.machine.join(', '), admin_command: byHand }) } };
}

function sudoOf(ui: KitchenUI): NonNullable<DeleteSeams['sudo']> {
  return argv => {
    const restore = ui.interview?.release?.(), asks = argv[0] === '-v';
    try {
      const out = spawnSync('/usr/bin/sudo', argv, { cwd: '/', encoding: 'utf8', stdio: ['inherit', asks ? 2 : 'pipe', 2], env: { PATH: '/usr/sbin:/usr/bin:/sbin:/bin', HOME: accountInfo().homedir, LC_ALL: 'C' } });
      return { status: out.error ? -1 : out.status, stdout: out.stdout ?? '' };
    } finally { restore?.(); }
  };
}
