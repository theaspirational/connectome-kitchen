/**
 * `connectome delete AGENT` and `connectome uninstall`. Both first show every path that goes, what stays and why, and what of a
 * memory is in no backup; then they ask, at a terminal only. What goes is what an agent's declaration names and Kitchen's
 * marks prove, never a guess: anything else in the agent's folder is shown by name and goes only on a second yes.
 *
 * There is no journal. The declaration goes last, so the same command finishes a deletion that was cut off, and each
 * directory is renamed aside (`.NAME.deleting`) before it is emptied, so that one half gone is never taken for a whole one.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { accountInfo } from '../io/account.js';
import { loginDomain, MARKER, readJob, readStableUnit } from '../io/launchd.js';
import { ADMIN_BIN, ADMIN_LIB, MAC } from '../io/platform.js';
import { APPARMOR_PROFILE } from './programs.js';
import { CODEX_STATE } from './agent-cli.js';
import { backupMarker, backupUnits, endJob } from './backup.js';
import { DECL_SCHEMA, TOOL_DEFAULTS } from './decl.js';
import { KitchenError } from './errors.js';
import { loadCaller, lockKitchen, type Caller, type OpOptions, type Outcome } from './ops.js';
import { MAC_TMPDIR } from './process.js';
import { APP_ID, appInfo } from './prebuilt.js';
import type { KitchenUI } from './prompt.js';
import { endHostService, isHostAgent, ownService, serviceFolder, serviceOf } from './host-agent.js';
import { remove } from './retire.js';
import { occupied } from './state.js';
import { agentCommand, agents, homely, ownName } from './typed.js';

/** `link`: only the link goes, and what it leads to stays. */
export interface Part { path: string; what: string; files: number; bytes: number; link?: string }
export interface Kept { path: string; why: string }
export interface AgentPlan {
  name: string; decl: string; folder: string;
  /** Its background service, where it has one. */
  unit: string | null;
  /** In the order they go; `settings`, by which a deletion that was cut off is found again, after them. */
  parts: Part[]; settings: Part[];
  /** In the agent's folder, and not put there by Kitchen or the agent. */
  strangers: Part[];
  stays: Kept[]; memory: string[]; /** What each memory holds. */ holds: Record<string, string>; backups: string[]; empty: string[];
}
export interface UninstallPlan { agents: AgentPlan[]; orphans: string[]; parts: Part[]; memory: string[]; stays: Kept[]; empty: string[]; machine: string[]; notes: string[] }
export interface DeleteSeams {
  home?: string; tmp?: string; mac?: boolean; machine?: readonly string[]; systemctl?: string; agents?: Map<string, string>;
  /** Runs `sudo argv`; asks for the password on the terminal. */
  sudo?: (argv: readonly string[]) => { status: number | null; stdout: string };
  processes?: () => string;
  /** Whether macOS took back what the person answered about Connectome. */
  privacy?: (home: string) => boolean;
}
/** The account's home and temporary directory, and which of the two systems this is. */
interface Where { home: string; tmp: string; mac: boolean; /** Where the installer's own working files can be: `tmp`, and on macOS the login session's. */ temps: string[] }
const whereOf = ({ home, tmp, mac }: DeleteSeams): Where => ({ home: home ?? accountInfo().homedir, ...tempsOf(tmp), mac: mac ?? MAC });
function tempsOf(given?: string): { tmp: string; temps: string[] } {
  const tmp = fs.realpathSync(given ?? (MAC ? MAC_TMPDIR : '/tmp')), session = given === undefined && MAC ? (call('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR']).stdout ?? '').trim() : '';
  return { tmp, temps: [tmp, ...(session.startsWith('/') && isDir(fs.realpathSync(session)) ? [fs.realpathSync(session)] : [])] };
}
export interface DeleteOptions { planOnly: boolean; changes: string[]; seams?: DeleteSeams }

const inside = (file: string, dir: string) => file.startsWith(dir + '/');
/** In ~/.local/share/connectome: what an installer without administrator rights keeps there. This very program runs on the Bun, so it goes last. */
const OWN_PROGRAMS = ['.releases', '.bun', '.start-file'];
const overlap = (a: string, b: string) => a === b || inside(a, b) || inside(b, a);
const list = (dir: string): string[] => { try { return fs.readdirSync(dir).sort(); } catch { return []; } };
const isDir = (file: string) => fs.lstatSync(file, { throwIfNoEntry: false })?.isDirectory() === true;
const many = (count: number, one: string, more = one + 's') => count + ' ' + (count === 1 ? one : more);
const sizeOf = (bytes: number) => bytes < 1000 ? many(bytes, 'byte') : bytes < 1e6 ? Math.round(bytes / 1e3) + ' KB' : bytes < 1e9 ? (bytes / 1e6).toFixed(1) + ' MB' : (bytes / 1e9).toFixed(1) + ' GB';

/** Whether only real directories of this account lead from the home directory to `file`: nothing is deleted through a link. */
function plainWay(file: string, home: string): boolean {
  if (!inside(file, home)) return false;
  for (let dir = path.dirname(file); dir !== home; dir = path.dirname(dir)) if (occupied(dir) && (!isDir(dir) || !mine(dir))) return false;
  return true;
}
const NOT_PLAIN = 'it is not in directories of this account alone, so connectome-kitchen does not delete there';
/** What Kitchen's store of inputs consists of (fetch.ts). */
const STORE = ['objects', 'staged', '.tmp', '.lock', 'SHA256SUMS'];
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

/** Refuses while another file system is mounted in what goes: its files are somewhere else, and would go with it. */
function refuseMounts(parts: readonly Part[]): void {
  const at = MAC ? (call('/sbin/mount', []).stdout ?? '').split('\n').flatMap(line => / on (\/.*) \([^()]*\)$/u.exec(line)?.[1] ?? [])
    : fs.readFileSync('/proc/self/mountinfo', 'utf8').split('\n').flatMap(line => line.split(' ')[4] ?? []).map(each => each.replace(/\\([0-7]{3})/gu, (_, code: string) => String.fromCharCode(parseInt(code, 8))));
  const found = at.find(mount => parts.some(({ path: file }) => mount === file || inside(mount, file) || inside(mount, aside(file))));
  if (found) throw new KitchenError('E_HOST_PREREQ', 'another file system is mounted at ' + found + ', and deleting would delete its files. Unmount it and run this again. Nothing was deleted');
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
function wipe({ path: file }: Part, { home, temps }: Where, changes: string[]): void {
  if (![home, ...temps].some(dir => inside(file, dir))) throw new Error('outside the account');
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
const gitIn = (repo: string, home: string, git: string) => (...args: string[]): string | null => {
    const done = spawnSync(git, ['-C', repo, '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], { encoding: 'utf8', timeout: 25_000, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 << 20,
      env: { PATH: '/usr/bin:/bin', HOME: home, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_ALLOW_PROTOCOL: 'https:ssh:file', GIT_SSH_COMMAND: SSH } });
    return done.status === 0 ? done.stdout.trimEnd() : null;
};
/** What a memory holds, to see whether that changed. */
function memoryState(repo: string, home: string, git: string): string {
  const run = gitIn(repo, home, git);
  return JSON.stringify([run('for-each-ref'), run('rev-parse', 'HEAD'), run('stash', 'list'), run('status', '--porcelain', '--untracked-files=all')]);
}
/** What of this memory is in no other place. Asks its backup, and says so where that gives no answer. */
function memoryLines(repo: string, home: string, git: string): string[] {
  const run = gitIn(repo, home, git);
  const at = homely(repo), count = (...what: string[]) => { const said = run('rev-list', '--count', ...what); return said === null ? null : Number(said); };
  // Every branch, not only the one that is checked out. What is stashed is said by itself.
  const REFS = ['--exclude=refs/stash', '--all'], all = count(...REFS), url = run('config', '--local', '--get', 'remote.origin.url'), status = run('status', '--porcelain', '--untracked-files=all', '--ignored'), stashes = run('stash', 'list');
  if (all === null || status === null || stashes === null) return ['The history of ' + at + ' cannot be read, so it is not known what of it is in no other place.'];
  // A cache is left out of Git, and is made again.
  const rows = status.split('\n').filter(row => row && !/^!! \.(?:[a-z]+-)?cache\//u.test(row)), hidden = rows.filter(row => row.startsWith('!! ')).length, open = rows.length - hidden;
  const stashed = stashes.split('\n').filter(Boolean).length;
  const loose = [...(open ? [at + ' has ' + many(open, 'change') + ' that ' + (open === 1 ? 'is' : 'are') + ' in no commit.'] : []),
    ...(stashed ? [at + ' has ' + many(stashed, 'stash', 'stashes') + ', which no backup has.'] : []),
    ...(hidden ? [at + ' has ' + many(hidden, 'entry', 'entries') + ' that its .gitignore keeps out of the backup.'] : [])];
  if (!url) return ['There is no backup of ' + at + ' (' + many(all, 'commit') + '). Once it is deleted, nothing brings it back.', ...loose];
  const said = run('ls-remote', '--quiet', '--', url, 'refs/heads/main', 'refs/heads/memory-*'), stays = ' The copy there is not deleted: that repository is yours to keep or to delete.';
  if (said === null) return ['The backup of ' + at + ' at ' + url + ' did not answer, so it may lack the newest commits.' + stays, ...loose];
  // Of the memories on branches of their own, one that is newer there than here says nothing of what is missing there.
  const without = [...said.matchAll(/^([0-9a-f]{40,64})\t(.*)$/gmu)].filter(([, sha, ref]) => ref === 'refs/heads/main' || run('cat-file', '-e', sha + '^{commit}') !== null).map(([, sha]) => '^' + sha);
  // `mai[n]`: a name without a pattern in it stands for the branches below it, and as a plain ref it is an error where it is not there.
  const missing = count(...REFS, ...without), main = count('--branches=mai[n]', '--branches=memory-*', ...without), several = !!run('for-each-ref', '--count=1', '--format=x', 'refs/heads/memory-*');
  if (missing === null || main === null) return ['The backup of ' + at + ' at ' + url + ' holds another history than this one, so this one may be in no other place.' + stays, ...loose];
  if (missing) return [many(missing, 'commit') + ' of ' + at + ' ' + (missing === 1 ? 'is' : 'are') + ' not in its backup at ' + url + '.' + (main < missing ? ' ' + many(missing - main, 'of these is', 'of these are') + ' on another branch.' : '')
    + (main ? ' To send what is ' + (several ? 'of the memory' : 'on its main branch') + ' there first, leave this and run:' : ''), ...(main ? ['  git -C ' + at + ' push origin main' + (several ? " 'refs/heads/memory-*:refs/heads/memory-*'" : '')] : []), stays.trim(), ...loose];
  return ['The backup of ' + at + ' at ' + url + ' has every commit of it.' + stays, ...loose];
}
/** The Git repositories in `dir`, not those within one: a memory is one, whatever else says of it. */
function reposIn(dir: string): string[] {
  if (!isDir(dir)) return [];
  return isRepo(dir) ? [dir] : list(dir).flatMap(name => reposIn(path.join(dir, name)));
}

const isRepo = (dir: string) => isDir(path.join(dir, '.git'));
/** Kitchen leaves its mark in every state directory it makes. */
const marked = (dir: string) => isDir(dir) && (occupied(path.join(dir, '.kitchen-origin')) || (isRepo(dir) && occupied(path.join(dir, '.git/kitchen-origin'))) || !list(dir).length);
/** What `/session new` puts beside a memory: a memory of the new conversation's own, also after that conversation is gone. */
const ownMemories = (memory: string) => list(path.dirname(memory)).filter(name => name.startsWith(path.basename(memory) + '-') &&
  /^[0-9a-f]{8}$/u.test(name.slice(path.basename(memory).length + 1))).map(name => path.join(path.dirname(memory), name)).filter(isRepo);

const backupFiles = (home: string, unitDir: string, name: string, mac: boolean) => mac ? [path.join(home, 'Library/LaunchAgents', name + '.plist')]
  : [path.join(unitDir, name + '.timer'), path.join(unitDir, name + '.service')];
/** What the server of a memory keeps in the temporary directory, each named after the account and the memory's path. */
const scratchOf = (memory: string, tmp: string): string[] => {
  let named: string;
  try { named = '-' + process.getuid!() + '-' + createHash('sha256').update(path.join(fs.realpathSync(path.dirname(memory)), path.basename(memory))).digest('hex').slice(0, 32); } catch { return []; }
  return [...new Set(list(tmp).map(name => DELETING.test(name) ? name.slice(1, -'.deleting'.length) : name))].filter(name => name.endsWith(named)).map(name => path.join(tmp, name));
};
const mine = (file: string) => fs.lstatSync(file, { throwIfNoEntry: false })?.uid === process.getuid!();

/** Every place that a declaration names, and its folder. */
const placesOf = ({ layer: { paths, inputs } }: Caller, decl: string) => [paths.root, paths.data_dir, paths.state, ...Object.values(paths.resources ?? {}), paths.secrets_file, inputs.dir, decl];

/** `goes`: it is deleted in the same go, so what the two share is not kept for it. */
interface Other { name: string; places: readonly string[]; goes?: boolean }
function surveyAgent(caller: Caller, decl: string, others: readonly Other[], where: Where, brief = false): AgentPlan {
  const { home, tmp, mac } = where;
  const { layer, unit } = caller, { paths, inputs, tools } = layer, folder = path.dirname(decl), label = unit.replace(/\.service$/u, '');
  // The folder is the agent's where its data and program are in it. A settings file elsewhere says nothing about its neighbours.
  const whole = inside(folder, home) && inside(paths.root, folder) && inside(paths.data_dir, folder);
  const parts: Part[] = [], stays: Kept[] = [];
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
    // First: while the memory is there, or half of it, its name is known, and theirs with it.
    for (const scratch of scratchOf(dir, tmp)) if (mine(occupied(scratch) ? scratch : aside(scratch)) && !parts.some(each => each.path === scratch)) parts.push(part(scratch, 'working files of its memory'));
    add(dir, what, own || marked(dir));
  };
  for (const each of Object.values(paths.resources ?? {})) {
    memory(each, 'its memory, with its history');
    for (const own of ownMemories(each)) memory(own, 'the memory of another of its conversations', true);
  }
  add(paths.data_dir, 'what you and it have said', isHostAgent(caller) || marked(paths.data_dir));
  for (const name of [path.basename(paths.secrets_file), ...list(path.dirname(paths.secrets_file)).filter(each => each.startsWith(path.basename(paths.secrets_file) + '.binding-') || /^\.kitchen-(?:secrets|declaration)-/u.test(each))])
    add(path.join(path.dirname(paths.secrets_file), name), 'the keys for its model and connectors');
  for (const name of list(paths.state)) {
    const file = path.join(paths.state, name);
    if (DELETING.test(name)) add(path.join(paths.state, name.slice(1, -'.deleting'.length)), 'what a deletion that was cut off left');
    else if (name.startsWith(CODEX_STATE)) add(file, 'the sign-in for its model');
    else if (isRepo(file) && marked(file)) {
      memory(file, 'its memory, with its history');
      for (const own of ownMemories(file)) memory(own, 'the memory of another of its conversations', true);
    }
  }
  for (const name of list(paths.state)) if (!DELETING.test(name)) add(path.join(paths.state, name), 'state of its connectors', marked(path.join(paths.state, name)));
  const stored = list(inputs.dir);
  if (stored.includes('objects') && stored.every(name => STORE.includes(name))) add(inputs.dir, 'what it was built from');
  else for (const name of STORE) add(path.join(inputs.dir, name), 'what it was built from');
  if (occupied(aside(inputs.dir))) add(inputs.dir, 'what it was built from');
  const itself = isHostAgent(caller) ? serviceOf(folder, home) : undefined;
  if (itself) {
    add(path.join(folder, 'recipe.json'), 'its settings, as Connectome reads them');
    add(path.join(folder, '.env'), 'the keys for its model and connectors');
    add(path.join(folder, 'secrets/connectors'), 'the keys for its connectors');
    add(path.join(folder, 'connectome-host'), 'its own Connectome, with the copies of its data from updates');
    add(path.join(folder, 'logs'), 'the log of its service');
  }
  const service = itself?.file ?? path.join(paths.unit_dir, unit), starts = itself ? null : rootOfUnit(service), foreign = itself ? occupied(itself.file) && !ownService(folder) : starts !== null && starts !== paths.root;
  if (mac && !foreign) for (const name of [label + '.log', label + '.log.1']) add(path.join(home, 'Library/Logs/connectome', name), 'the log of its service');
  // Kitchen's own records and lock are in the root, so it goes after the rest.
  if (whole && inside(paths.base, folder)) add(path.join(paths.base, '.kitchen'), 'its own copy of its program');
  add(paths.root, 'its own copy of its program, and the records of connectome-kitchen', occupied(path.join(paths.root, 'kitchen')) || (isDir(paths.root) && !list(paths.root).length));

  const settings: Part[] = [], strangers: Part[] = [], hollow: string[] = [];
  const file = path.basename(decl);
  if (!plainWay(decl, home)) stays.push({ path: decl, why: NOT_PLAIN });
  else for (const name of list(folder)) if (name === file || name === file + '.terminal' || (whole && name === '.DS_Store') || name.startsWith('.kitchen-'))
    settings.push(part(path.join(folder, name), 'its settings'));
  settings.sort((a, b) => Number(a.path === decl) - Number(b.path === decl));
  const known = [...parts, ...settings].map(each => each.path), places = placesOf(caller, decl);
  const look = (dir: string) => {
    for (const name of list(dir)) {
      const at = path.join(dir, name);
      if (known.some(each => each === at || aside(each) === at || inside(at, each))) continue;
      const other = others.find(({ places }) => places.some(place => overlap(place, at)));
      if (other) { if (!other.goes) stays.push({ path: at, why: 'it belongs to the agent ' + other.name }); continue; }
      if (name === '.DS_Store' || DELETING.test(name) || /\.kitchen-new-/u.test(name)) { parts.splice(-1, 0, part(at, 'left over')); continue; }
      if (isDir(at) && (places.some(each => inside(each, at)) || known.some(each => inside(each, at)))) { hollow.push(at); look(at); continue; }
      if (isDir(at) && !measure(at).files) { parts.splice(-1, 0, part(at, 'an empty folder')); continue; }
      strangers.push(part(at, 'not made by connectome-kitchen'));
    }
  };
  if (whole) look(folder);
  else {
    const rest = list(folder).filter(name => !settings.some(each => path.basename(each.path) === name) && !parts.some(each => overlap(each.path, path.join(folder, name))));
    if (rest.length && folder !== home) stays.push({ path: folder, why: 'it holds ' + many(rest.length, 'other thing') });
  }
  const shared = path.join(paths.root, 'workspace'), files = measure(shared).files;
  const repos = [...parts.filter(each => each.path !== paths.root && !inside(inputs.dir, each.path) && each.path !== inputs.dir), ...strangers].flatMap(each => reposIn(each.path));
  const backups = repos.map(repo => backupUnits(repo, '', tools.git).name).filter(name => backupFiles(home, paths.unit_dir, name, mac).some(occupied) || there(path.join(home, 'Library/Logs', name + '.log')));
  for (const name of list(path.join(home, 'connectome'))) {
    const at = path.join(home, 'connectome', name);
    if (at !== folder && fs.lstatSync(at).isSymbolicLink() && path.resolve(path.dirname(at), fs.readlinkSync(at)) === folder) settings.push(part(at, 'the link by which kitchen finds it'));
  }
  for (const name of backups) ownBackup(name, home, paths.unit_dir, mac);
  refuseMounts([...parts, ...settings, ...strangers]);
  return { name: layer.name, decl, folder, unit: foreign || !occupied(service) ? null : service, parts, settings, strangers, stays, backups,
    holds: Object.fromEntries(repos.map(repo => [repo, memoryState(repo, home, tools.git)])),
    memory: brief ? [] : [...repos.flatMap(repo => memoryLines(repo, home, tools.git)), ...(files ? [many(files, 'file') + ' that you gave the agent or that it made for you ' + (files === 1 ? 'is' : 'are') + ' in ' + homely(shared) + '. Copy what you want to keep.'] : [])],
    empty: [...hollow.reverse(), paths.state, inputs.dir, paths.base, ...SCATTERED.map(dir => path.join(home, dir))].filter(dir => inside(dir, home)) };
}

/** Where the agents of releases up to v0.1.0-rc.5 have their parts, one of each kind for them all. */
const SCATTERED = ['.local/state/connectome', '.local/share/connectome-state', '.config/connectome-secrets', 'kitchen-inputs', '.local/share/connectome'];
const partLine = ({ path: file, what, files, bytes, link }: Part) => '  ' + homely(file) + '  (' + what + (link !== undefined ? ': only the link' : files > 1 ? ', ' + many(files, 'file') + ', ' + sizeOf(bytes) : bytes ? ', ' + sizeOf(bytes) : '') + ')';
function showAgent(ui: KitchenUI, plan: AgentPlan): void {
  ui.section('Agent ' + plan.name);
  ui.plain('This is deleted:');
  if (plan.unit) ui.plain('  ' + homely(plan.unit) + '  (its background service, stopped first)');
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

/** The files of a backup schedule; refuses one that is not as Kitchen wrote it, which is looked at before anything is asked. */
function ownBackup(name: string, home: string, unitDir: string, mac: boolean): string[] {
  const files = backupFiles(home, unitDir, name, mac).filter(occupied);
  for (const file of files) if (!fs.lstatSync(file).isFile() || !(mac ? fs.readFileSync(file, 'utf8').includes(MARKER) : fs.readFileSync(file, 'utf8').startsWith(backupMarker + '\n')))
    throw new KitchenError('E_UNIT_CONFLICT', file + ' was not written by connectome-kitchen, or was changed since. Remove it yourself and run this again. Nothing was deleted');
  return files;
}
function endBackup(name: string, home: string, unitDir: string, systemctl: string, mac: boolean, changes: string[]): void {
  const files = ownBackup(name, home, unitDir, mac);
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

function eraseAgent(plan: AgentPlan, caller: Caller, again: () => AgentPlan, where: Where, alsoStrangers: boolean, changes: string[]): Kept[] {
  const { home, mac } = where;
  const { layer, unit, keep } = caller, unitFile = path.join(layer.paths.unit_dir, unit);
  caller.changes = changes;
  const itself = isHostAgent(caller) ? serviceOf(plan.folder, home) : undefined;
  // A service of this name that starts another agent's program is that agent's.
  const starts = itself ? null : rootOfUnit(unitFile), foreign = itself ? occupied(itself.file) && !ownService(plan.folder) : starts !== null && starts !== layer.paths.root;
  if (itself) endHostService(plan.folder, changes);
  else if (foreign) { /* nothing of this one runs */ }
  else if (!occupied(layer.paths.root) && starts !== null) endOrphan(unit, layer.paths.unit_dir, home, layer.tools.systemctl, mac, changes);
  else {
    const stopped = remove(caller);
    if (stopped.status !== 0) throw new KitchenError(String(stopped.core['error_code'] ?? 'E_UNIT'), 'the agent could not be stopped, so none of its files was deleted: ' + String(stopped.core['msg'] ?? 'the service manager did not confirm it') + (typeof stopped.core['recovery'] === 'string' ? '. ' + stopped.core['recovery'] : ''));
  }
  // An agent that runs in its terminal holds this lock while it runs.
  const fd = occupied(keep) ? lockKitchen(caller, true) : null;
  try {
    if (!foreign && occupied(itself?.file ?? unitFile)) throw new KitchenError('E_UNIT', 'the agent was started again meanwhile, so none of its files was deleted. Run this again');
    // The agent went on while the question was open. What it, or anybody, has put there since was not in the list.
    const shown = new Set([...plan.parts, ...plan.settings, ...plan.strangers].map(each => each.path)), now = again();
    const late = [...now.parts, ...now.strangers].find(each => !shown.has(each.path) && !inside(each.path, where.tmp) && !inside(each.path, path.join(home, 'Library/Logs')));
    if (late) throw new KitchenError('E_ABORTED', late.path + ' came while the question was open, so none of its files was deleted. The agent is stopped. Run this again to see the whole list');
    const changed = Object.keys(now.holds).find(repo => now.holds[repo] !== plan.holds[repo]);
    if (changed) throw new KitchenError('E_ABORTED', changed + ' was written to while the question was open, so none of its files was deleted. The agent is stopped. Run this again to see what of it is in no backup');
    for (const name of plan.backups) endBackup(name, home, layer.paths.unit_dir, layer.tools.systemctl, mac, changes);
    for (const each of [...(alsoStrangers ? plan.strangers : []), ...plan.parts]) wipe(each, where, changes);
  } finally { if (fd !== null) fs.closeSync(fd); }
  prune(plan.empty, changes);
  for (const each of plan.settings) wipe(each, where, changes);
  prune([plan.folder, path.join(home, 'connectome')], changes);
  return [...plan.stays, ...(alsoStrangers || !plan.strangers.length ? [] : [{ path: plan.folder, why: 'it holds what connectome-kitchen did not put there' }])];
}

/** The root of the agent that a unit of Kitchen's starts: a stable one by its text, a build-bound one by the build it is a link into. Null for any other. */
function rootOfUnit(file: string): string | null {
  try {
    const info = fs.lstatSync(file);
    if (info.isSymbolicLink()) return /^(\/.+)\/builds\/[0-9a-f]{64}\/(?:managed-units\/)?connectome-[^/]+\.service$/u.exec(fs.readlinkSync(file))?.[1] ?? null;
    const launcher = info.isFile() ? readStableUnit(fs.readFileSync(file, 'utf8'))?.launcher : undefined;
    return launcher === undefined ? null : path.dirname(launcher);
  } catch { return null; }
}
/** The service of an agent whose folder was deleted by hand. Its text, or where it leads, proves that it is Kitchen's; there is nothing else to check. */
function endOrphan(unit: string, unitDir: string, home: string, systemctl: string, mac: boolean, changes: string[]): void {
  const label = unit.replace(/\.service$/u, ''), plist = path.join(home, 'Library/LaunchAgents', label + '.plist');
  if (mac) endJob(label, systemctl);
  // A unit that leads nowhere is not loaded: systemd refuses to stop it, and says that it does not run.
  else if (call(systemctl, ['--user', 'stop', unit]).status !== 0 && !/^ActiveState=(?:inactive|failed)$/mu.test(call(systemctl, ['--user', 'show', '-p', 'ActiveState', unit]).stdout ?? '')) throw new KitchenError('E_UNIT', 'the service ' + unit + ' could not be stopped');
  const dropins = path.join(unitDir, unit + '.d'); // a build-bound unit's
  // The unit last: by it a cut-off deletion is found again.
  const files = [...['90-connectome-env.conf', '50-kitchen-local-check.conf'].map(name => path.join(dropins, name)), path.join(unitDir, 'default.target.wants', unit),
    ...(mac && occupied(plist) && fs.readFileSync(plist, 'utf8').includes(MARKER) ? [plist] : []), path.join(unitDir, unit)];
  for (const file of files) if (occupied(file)) { fs.unlinkSync(file); changes.push('deleted ' + file); }
  prune([dropins], changes);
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

/** `of`: the settings that it is a copy of. `unread`: its own cannot be read, so nobody knows what it uses. */
interface Copy extends Kept { of?: string; unread?: true }
/**
 * The agents of this account that anything leads to: ~/connectome, a folder directly in the home, and the services.
 * `copies`: folders that only look like one. The paths in agent.yaml are whole, so a copied folder names the places of the first.
 */
function findAgents(options: OpOptions, unitDir: string, home: string, given?: Map<string, string>, asked?: string): { found: [string, string][]; orphans: string[]; hidden: { root: string; unit: string }[]; copies: Copy[] } {
  const found: [string, string][] = [...(given ?? agents())], orphans: string[] = [], hidden: { root: string; unit: string }[] = [], copies: Copy[] = [];
  const known = (file: string) => found.some(([, each]) => each === file);
  for (let i = found.length - 1; i > 0; i--) if (found.findIndex(([, file]) => file === found[i]![1]) < i) found.splice(i, 1);
  // One in a folder directly in the home, as releases up to v0.1.0-rc.5 made it, and as --dir may. macOS asks the person before a
  // program looks into the folders left out here.
  for (const name of list(home).filter(each => !/^(?:Desktop|Documents|Downloads|Library|Movies|Music|Pictures|Public)$/u.test(each))) {
    const file = path.join(home, name, 'agent.yaml');
    try { if (fs.statSync(file).size > 1 << 20 || !fs.readFileSync(file, 'utf8').includes(DECL_SCHEMA) || known(fs.realpathSync(file))) continue; } catch { continue; }
    // Nothing but its place says that it is an agent of this account: it may be a backup, or come from another computer.
    try {
      const { paths } = loadCaller(file, options, true).layer;
      if ([paths.root, paths.data_dir, paths.state, paths.secrets_file].some(there)) found.push([name, fs.realpathSync(file)]);
      else copies.push({ path: path.dirname(file), why: 'nothing is installed where its agent.yaml says' });
    } catch (error) { copies.push({ path: path.dirname(file), why: 'its agent.yaml cannot be used here (' + (error instanceof KitchenError ? error.detail : 'unknown') + ')', unread: true }); }
  }
  const load = (file: string) => { try { return loadCaller(file, options, true).layer.paths.root; } catch { return undefined; } };
  // The first of a copy may be where nothing else leads to: the person named it, or the paths of the copy do.
  for (const file of [asked, ...found.map(([, each]) => { const root = load(each); return root && path.join(root, '../../../agent.yaml'); })])
    if (file && !known(file) && load(file) !== undefined && (file === asked || inside(load(file)!, path.dirname(file)))) found.push([path.basename(path.dirname(file)), file]);
  for (const [name, file] of [...found]) {
    const root = load(file), same = root === undefined ? [] : found.filter(([, each]) => load(each) === root);
    const first = same.find(([, each]) => inside(root!, path.dirname(each))) ?? same.find(([, each]) => each === asked) ?? same[0];
    if (!first || first[1] === file) continue;
    found.splice(found.findIndex(([, each]) => each === file), 1);
    copies.push({ path: path.dirname(file), of: first[1],
      why: inside(root!, path.dirname(first[1])) ? 'it is a copy of ' + homely(path.dirname(first[1])) + ' (the agent ' + first[0] + ') or of its settings, and no agent runs from it'
        : 'its agent.yaml names the same agent as the one in ' + homely(path.dirname(first[1])) });
  }
  const ours = (file: string) => { try { return fs.lstatSync(file).isFile() && fs.readFileSync(file, 'utf8').includes(MARKER); } catch { return false; } };
  const roots = found.flatMap(([, file]) => { try { return [loadCaller(file, options, true).layer.paths.root]; } catch { return []; } });
  for (const name of list(unitDir).filter(each => /^connectome-.+\.service$/u.test(each))) {
    const root = rootOfUnit(path.join(unitDir, name));
    if (!root || roots.includes(root)) continue;
    const file = path.join(root, '../../../agent.yaml');
    let theirs: string | undefined;
    try { theirs = loadCaller(file, options, true).layer.paths.root; } catch { /* below */ }
    if (theirs === root) found.push([path.basename(root), file]); else if (occupied(root)) hidden.push({ root, unit: name }); else orphans.push(name);
  }
  // One whose Host looks after itself, by the folder that its service runs in.
  const services = path.join(home, '.config/systemd/user'), items = path.join(home, 'Library/LaunchAgents');
  for (const file of [...list(services).filter(each => /^connectome-.+\.service$/u.test(each)).map(each => path.join(services, each)), ...list(items).filter(each => /^com\.animalabs\.connectome\..+\.plist$/u.test(each)).map(each => path.join(items, each))]) {
    const settings = path.join(serviceFolder(file) || '/nowhere', 'agent.yaml');
    try { if (!found.some(([, each]) => fs.realpathSync(each) === fs.realpathSync(settings)) && isHostAgent(loadCaller(settings, options, true))) found.push([path.basename(path.dirname(settings)), fs.realpathSync(settings)]); } catch { /* not of connectome-kitchen */ }
  }
  // A login item whose unit is gone (macOS).
  for (const name of list(path.join(home, 'Library/LaunchAgents'))) {
    const unit = /^(connectome-.+)\.plist$/u.exec(name)?.[1];
    if (unit && !occupied(path.join(unitDir, unit + '.service')) && !orphans.includes(unit + '.service') && ours(path.join(home, 'Library/LaunchAgents', name))) orphans.push(unit + '.service');
  }
  return { found, orphans, hidden, copies };
}

export async function deleteAgent(decl: string, options: OpOptions, ui: KitchenUI, { planOnly, changes, seams = {} }: DeleteOptions): Promise<Outcome> {
  try { decl = fs.realpathSync(decl); } catch { /* loadCaller says it */ }
  const where = whereOf(seams), { home } = where, caller = loadCaller(decl, options, true), { found, hidden, copies } = findAgents(options, caller.layer.paths.unit_dir, home, seams.agents, decl);
  const copy = copies.find(({ path: folder, of }) => of !== undefined && folder === path.dirname(decl));
  if (copy) throw new KitchenError('E_DECL', homely(copy.path) + ' is not an agent: ' + copy.why + '. Nothing was deleted. That folder is yours to delete; for the agent: ' + agentCommand('delete', copy.of!));
  const others = [...found.filter(([, file]) => file !== decl).map(([name, file]) => {
    try { return { name, places: placesOf(loadCaller(file, options, true), file) }; } catch { return { name, places: [path.dirname(file), path.join(home, 'kitchen-inputs')] }; }
  // Of these and of the next the settings are not known, and they can use what the agents of before one folder share.
  }), ...hidden.filter(({ root }) => root !== caller.layer.paths.root).map(({ root }) => ({ name: path.basename(root), places: [root, path.join(home, 'kitchen-inputs')] }))];
  const unread = copies.filter(each => each.unread).map(each => ({ name: path.basename(each.path), places: [each.path, path.join(home, 'kitchen-inputs')] }));
  const survey = (brief = false) => {
    const found = surveyAgent(caller, decl, [...others, ...unread], where, brief);
    found.stays.push(...copies.filter(({ of }) => of === decl).map(({ path, why }) => ({ path, why })));
    return found;
  }, plan = survey();
  if (planOnly) return { status: 0, core: { changed: false, plan_only: true, agents: [agentView(plan)] } };
  if (!ui.interview) throw new KitchenError('E_CONTRACT', 'connectome delete' + TERMINAL);
  showAgent(ui, plan);
  const also = await agree(ui, 'connectome delete', plan.name, plan.strangers.length);
  const done = ui.spinner('Delete ' + plan.name);
  let stays: Kept[];
  try { stays = eraseAgent(plan, caller, () => survey(true), where, also, changes); done(true); } catch (error) { done(false); throw error; }
  if (plan.strangers.length && !also) showStays(ui, stays.slice(-1));
  ui.plain(plan.name + ' is deleted.' + (others.length ? ' ' + (others.length === 1 ? 'The agent ' + others[0]!.name + ' stays' : 'The other agents stay') + ' as ' + (others.length === 1 ? 'it was.' : 'they were.')
    : ' connectome-kitchen and Connectome stay, for the next agent. To remove them too:'));
  if (!others.length) ui.plain('  connectome uninstall');
  return { status: 0, core: { changed: true, deleted: plan.name, changes, stays } };
}

// ---------------------------------------------------------------------------------------------------------------------
// uninstall

/** Whether another account has an agent or Kitchen: then what they share stays. Else deletes `$3`..., all outside the homes. */
const ROOT = [
  'set -eu', 'PATH=/usr/bin:/bin:/usr/sbin:/sbin', 'export PATH', 'mine=$1 mac=$2 kept=$(mktemp)', 'shift 2',
  'if [ "$mac" = yes ]; then dscl . -list /Users NFSHomeDirectory; else getent passwd | awk -F: \'{print $1, $6}\'; fi | while read -r who home; do',
  '  [ "$home" != "$mine" ] && [ -d "$home" ] || continue',
  '  for each in "$home"/connectome/*/agent.yaml "$home/.local/share/connectome/.kitchen"; do',
  '    [ ! -e "$each" ] || { echo "$who"; break; }',
  '  done',
  'done >"$kept"',
  // The accounts of a directory service are not in that list. Their homes are here.
  'for home in /home/* /Users/*; do',
  '  [ "$home" != "$mine" ] || continue',
  '  for each in "$home"/connectome/*/agent.yaml "$home/.local/share/connectome/.kitchen"; do [ ! -e "$each" ] || { echo "${home##*/}"; break; }; done',
  'done >>"$kept"',
  'if [ -s "$kept" ]; then sort -u "$kept"; rm -f "$kept"; exit 0; fi',
  'rm -f "$kept"',
  // On a Mac kitchen itself runs on what is in bin: with that last, a deletion that was cut off can be run again.
  'for each; do [ ! -d "$each" ] || find "$each" -mindepth 1 -maxdepth 1 ! -name bin -exec rm -rf -- {} +; done',
  'for each; do case $each in /etc/apparmor.d/*) apparmor_parser -R "$each" 2>/dev/null || :;; esac; done',
  'for each; do rm -rf -- "$each"; done',
  'for each in /usr/local/libexec /root/.bun/install/cache /root/.bun/install /root/.bun /nonexistent/.bun/install/cache /nonexistent/.bun/install /nonexistent/.bun /nonexistent $([ "$mac" = no ] || echo /opt); do',
  '  [ ! -d "$each" ] || rmdir -- "$each" 2>/dev/null || :',
  'done',
].join('\n');
/** Bun's own cache of the programs it ran, which it makes again; as root, it wrote one more for Kitchen's helper. */
const BUN_CACHE = '.bun/install/cache/@t@', MAC_BUN_CACHE = 'Library/Caches/bun/@t@';

export async function uninstall(options: OpOptions, ui: KitchenUI, { planOnly, changes, seams = {} }: DeleteOptions): Promise<Outcome> {
  const where = whereOf(seams), { home, temps, mac } = where, systemctl = seams.systemctl ?? TOOL_DEFAULTS.systemctl, uid = process.getuid!();
  const at = (...words: string[]) => path.join(home, ...words), unitDir = at('.config/systemd/user');
  const { found, orphans, hidden, copies } = findAgents(options, unitDir, home, seams.agents), callers: { name: string; file: string; caller: Caller }[] = [];
  const cannot = (what: string) => { throw new KitchenError('E_DECL', what + '. Nothing was deleted'); };
  if (hidden.length) {
    const { root, unit } = hidden[0]!;
    cannot('there is another agent, whose program is in ' + root + '. Delete it first: connectome delete --decl /full/path/to/its/agent.yaml. If that file is gone, end its service instead (' +
      (mac ? 'launchctl bootout gui/$(id -u)/' + unit.replace(/\.service$/u, '') : 'systemctl --user disable --now ' + unit) + '), delete ' + path.join(unitDir, unit) + ', copy what you want to keep of its memory and conversation and delete the rest yourself, and run this again');
  }
  for (const [name, file] of found) {
    try { callers.push({ name, file, caller: loadCaller(file, options, true) }); }
    catch (error) { cannot('the settings of the agent ' + name + ' cannot be used (' + (error instanceof KitchenError ? error.detail : 'unknown') + '). Correct ' + file + ', or delete that folder yourself, and run this again'); }
  }
  const surveys = callers.map(({ caller, file }) => (brief = false) => surveyAgent(caller, file, callers.filter(each => each.caller !== caller)
    .map(each => ({ name: each.name, places: placesOf(each.caller, each.file), goes: true })), where, brief));
  const plans = surveys.map(survey => survey());

  const parts: Part[] = [], stays: Kept[] = copies.map(({ path, why }) => ({ path, why })), notes: string[] = [];
  const covered = (file: string) => plans.some(plan => [...plan.parts, ...plan.settings].some(each => each.path === file || inside(file, each.path)) || (plan.folder !== home && inside(file, plan.folder)));
  const add = (file: string, what: string) => { if (there(file) && !covered(file)) { if (plainWay(file, home)) parts.push(part(file, what)); else stays.push({ path: file, why: NOT_PLAIN }); } };
  // What an agent whose settings are gone has left, where Kitchen's marks prove it.
  const share = at('.local/share/connectome');
  const lost = new Set<string>(), GONE = 'left by an agent whose settings are not found', UNKNOWN = 'connectome-kitchen cannot tell whose it is';
  for (const [dir, ours] of [[share, (file: string) => occupied(path.join(file, 'kitchen'))], [at('.local/state/connectome'), marked],
    [at('.local/share/connectome-state'), (file: string) => list(file).every(name => marked(path.join(file, name)) || name.startsWith(CODEX_STATE) || DELETING.test(name))]] as const)
    // One that a deletion renamed aside is Kitchen's, whatever is left of it.
    for (const name of new Set(list(dir).map(each => DELETING.test(each) ? each.slice(1, -'.deleting'.length) : each))) {
      const file = path.join(dir, name);
      if (name === '.kitchen' || OWN_PROGRAMS.includes(name) || covered(file) || plans.some(plan => plan.parts.some(each => inside(each.path, file)))) continue;
      if (occupied(aside(file)) || ours(file)) { add(file, GONE); lost.add(name); } else stays.push({ path: file, why: UNKNOWN });
    }
  // Settings that cannot be read may be of just that agent: nobody deletes its memory by a mistake in its agent.yaml.
  const mistaken = lost.size ? copies.find(each => each.unread) : undefined;
  if (mistaken) cannot('there is what an agent has left whose settings are not found (' + [...lost].join(', ') + '), and they may be in ' + homely(mistaken.path) + ': ' + mistaken.why + '. Correct that file, or, if it is of another agent, move that folder out of your home for now, and run this again');
  // The keys go first: the names of their agents are read from the rest.
  const rest = parts.splice(0);
  for (const name of list(at('.config/connectome-secrets'))) {
    const file = at('.config/connectome-secrets', name);
    if (covered(file)) continue;
    if (/^\.kitchen-(?:secrets|declaration)-/u.test(name) || lost.has(name.replace(/\.json(?:\.binding-[a-z0-9-]+)?$/u, ''))) add(file, 'the keys ' + GONE); else stays.push({ path: file, why: UNKNOWN });
  }
  parts.push(...rest);
  const inputs = at('kitchen-inputs'), stored = list(inputs);
  if (!occupied(inputs)) add(inputs, 'what agents were built from'); // renamed aside by a deletion that was cut off
  if (stored.length && !covered(inputs) && !stored.every(name => covered(path.join(inputs, name)))) {
    if (stored.includes('objects') && stored.every(name => STORE.includes(name))) add(inputs, 'what agents were built from'); else stays.push({ path: inputs, why: UNKNOWN });
  }
  const backups = [...new Set(list(mac ? at('Library/LaunchAgents') : unitDir).flatMap(name => /^(kitchen-backup-[0-9a-f]{20})\.(?:timer|service|plist)$/u.exec(name)?.[1] ?? []))].filter(name => !plans.some(plan => plan.backups.includes(name)));
  if (mac) for (const name of list(at('Library/Logs')).filter(each => each === 'connectome' || /^kitchen-backup-[0-9a-f]{20}\.log$/u.test(each))) add(at('Library/Logs', name), 'logs');
  // One that a deletion renamed aside counts as itself.
  const names = (dir: string) => [...new Set(list(dir).map(each => DELETING.test(each) ? each.slice(1, -'.deleting'.length) : each))];
  for (const dir of temps) for (const name of names(dir).filter(each => new RegExp('^[a-z]+-publication-' + uid + '-[0-9a-f]{32}$', 'u').test(each) || /^(?:connectome-install\.|kitchen-(?:prerequisites|template)-)[A-Za-z0-9]{6}$/u.test(each)))
    if (mine(occupied(path.join(dir, name)) ? path.join(dir, name) : aside(path.join(dir, name))) && !covered(path.join(dir, name))) parts.push(part(path.join(dir, name), 'working files'));
  for (const name of names(home).filter(each => /^\.kitchen-update-[A-Za-z0-9]{6}$/u.test(each))) add(at(name), 'working files');
  const rootCaches = mac && occupied(at(MAC_BUN_CACHE)) && !(plainWay(at(MAC_BUN_CACHE), home) && mine(at(MAC_BUN_CACHE))) ? [at(MAC_BUN_CACHE)] : []; // sudo keeps HOME there
  for (const name of mac && !rootCaches.length ? [MAC_BUN_CACHE, BUN_CACHE] : [BUN_CACHE]) add(at(name), "Bun's cache of the programs it ran, which it makes again when it needs it");
  // Of a deletion that was cut off after its settings.
  for (const name of list(at('connectome'))) {
    const file = at('connectome', name);
    if (covered(file)) continue;
    const to = fs.existsSync(file) ? fs.realpathSync(file) : null;
    if (to === null || (isDir(to) && !list(to).length)) { add(file, 'left over'); if (to !== null && to !== file) add(to, 'left over'); }
  }
  const own: Part[] = [], launcher = at('.local/bin/kitchen'), record = path.join(share, '.kitchen/launcher.json');
  if (ownName(path.dirname(launcher))) own.push(part(at('.local/bin/connectome'), 'the connectome command')); // first: it leads to the next
  if (occupied(launcher)) {
    let ours = false;
    try { ours = fs.lstatSync(launcher).isFile() && JSON.parse(fs.readFileSync(record, 'utf8')).sha256 === createHash('sha256').update(fs.readFileSync(launcher)).digest('hex'); } catch { /* not ours */ }
    if (ours) own.push(part(launcher, 'the same command by its other name')); else stays.push({ path: launcher, why: 'connectome-kitchen did not write it as it is' });
  }
  if (there(path.join(share, '.kitchen'))) own.push(part(path.join(share, '.kitchen'), 'connectome-kitchen'));
  for (const name of OWN_PROGRAMS) if (there(path.join(share, name))) own.push(part(path.join(share, name), 'what the installer brought'));

  const machine = (seams.machine ?? (mac ? ['/opt/connectome'] : ['/opt/connectome', '/usr/local/sbin/kitchen-store', '/usr/local/libexec/kitchen-store.mjs', APPARMOR_PROFILE]))
    .concat(seams.machine ? [] : list('/opt').filter(name => /^connectome-[a-z-]+-v0\.1\.0-rc\.[1-5]$/u.test(name)).map(name => '/opt/' + name))
    .concat(rootCaches).filter(occupied);
  const using = (seams.processes?.() ?? call('/bin/ps', ['-axo', 'pid=,uid=,args=']).stdout ?? '').split('\n').map(line => /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line)).filter(row => row !== null)
    .some(row => Number(row[2]) !== uid && Number(row[2]) !== 0 && row[3]!.includes('/opt/connectome/'));
  if (!mac) {
    const tools = ['bun', 'node', 'codex'].map(name => ADMIN_BIN + '/' + name).concat(ADMIN_LIB + '/bun-global').filter(occupied);
    if (tools.length) notes.push('Programs that others may use too stay: ' + tools.join(', ') + ', and the Python packages of the system.');
    if (/^Linger=yes$/mu.test(call(TOOL_DEFAULTS.loginctl, ['show-user', accountInfo().username, '-p', 'Linger']).stdout ?? ''))
      notes.push('This account may go on running services after you log out, as its agents needed. If nothing else needs that: sudo loginctl disable-linger ' + accountInfo().username);
    notes.push('What the services wrote to the system journal goes when the journal is rotated.');
  }
  // One installed with --dir before rc.7 may have no link in ~/connectome.
  notes.push('An agent in a folder of its own choice (--dir) that is stopped, or runs only in its terminal, is in this list only if its folder is directly in ~, or ~/connectome has a link to it. Delete such a one first: connectome delete --decl /full/path/to/its/agent.yaml');
  const memory = parts.filter(each => inside(each.path, share) || each.path.includes('/connectome')).flatMap(each => reposIn(each.path)).flatMap(repo => memoryLines(repo, home, TOOL_DEFAULTS.git));
  for (const name of backups) ownBackup(name, home, unitDir, mac);
  refuseMounts([...parts, ...own]);
  const empty = [...['default.target.wants', 'timers.target.wants'].map(name => path.join(unitDir, name)), unitDir, at('.config/systemd'),
    share, at('.local/share/connectome-state'), at('.local/state/connectome'), at('.config/connectome-secrets'), at('kitchen-inputs'), at('connectome'),
    ...[BUN_CACHE, ...(mac ? [MAC_BUN_CACHE] : [])].flatMap(name => [path.dirname(at(name)), path.dirname(path.dirname(at(name)))]).filter(dir => /bun/u.test(dir)), at('.bun'),
    at('.local/bin'), at('.local/share'), at('.local/state'), at('.local'), at('.config')];
  const plan: UninstallPlan = { agents: plans, orphans, parts: [...parts, ...own], memory, stays, empty, machine: using ? [] : machine, notes };
  if (planOnly) return { status: 0, core: { changed: false, plan_only: true, agents: plans.map(agentView), deletes: plan.parts, services: orphans, backup_schedules: backups, memory, machine: plan.machine, ...(mac && { privacy: true }), stays, notes } };
  if (!ui.interview) throw new KitchenError('E_CONTRACT', 'connectome uninstall' + TERMINAL);

  for (const each of plans) { showAgent(ui, each); ui.plain(''); }
  ui.section('connectome-kitchen and Connectome');
  ui.plain('This is deleted:');
  for (const name of orphans) ui.plain('  ' + homely(path.join(unitDir, name)) + '  (the service of an agent whose folder is gone)');
  if (backups.length) ui.plain('  ' + many(backups.length, 'backup schedule') + ' of a memory that is gone');
  for (const each of plan.parts) ui.plain(partLine(each));
  for (const each of plan.machine) ui.plain('  ' + each + '  (the programs of this computer that the agents share, with an administrator password)');
  if (mac) ui.plain('  the answers you gave macOS about what Connectome may use');
  if (memory.length) { ui.plain(''); for (const line of memory) ui.plain(line); }
  showStays(ui, [...stays, ...(using ? machine.map(file => ({ path: file, why: 'an agent of another account of this computer is running on it' })) : [])]);
  if (plan.machine.length) ui.plain('If another account of this computer has an agent, ' + plan.machine[0] + ' stays for it.');
  for (const line of notes) ui.plain(line);
  const also = await agree(ui, 'connectome uninstall', 'uninstall', plans.reduce((sum, each) => sum + each.strangers.length, 0));

  const left = [...stays];
  // First: macOS knows an application's answers by the application, which goes with its agent.
  if (mac && !(seams.privacy ?? forgetPrivacy)(home)) left.push({ path: 'System Settings > Privacy & Security', why: 'macOS did not let go of what you answered about Connectome. You can remove it there' });
  const step = <T>(label: string, work: () => T): T => { const done = ui.spinner(label); try { const value = work(); done(true); return value; } catch (error) { done(false); throw error; } };
  for (const [index, each] of plans.entries()) left.push(...step('Delete ' + each.name, () => eraseAgent(each, callers[index]!.caller, () => surveys[index]!(true), where, also, changes)));
  step('Delete the rest of this account', () => {
    for (const name of orphans) endOrphan(name, unitDir, home, systemctl, mac, changes);
    for (const name of backups) endBackup(name, home, unitDir, systemctl, mac, changes);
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
    else if (users.length) left.push(...plan.machine.map(file => ({ path: file, why: 'the account ' + users.join(', ') + ' of this computer has an agent or connectome-kitchen, which run on it' })));
    else changes.push(...plan.machine.map(file => 'deleted ' + file));
  }
  // The command and its program last: until then the same command goes on with what was cut off. (On a Mac it needs
  // /opt/connectome/bin too, which ROOT deletes a moment before.)
  const start = path.join(share, '.start-file'), named = occupied(start) ? fs.readFileSync(start, 'utf8').trim() : '';
  for (const each of own) if (each.path !== at('.local/bin/connectome') || ownName(at('.local/bin'))) wipe(each, where, changes);
  forgetPath(home, named, changes);
  // What was between the parts of agents that were in one another's folder.
  const folders = plans.map(each => each.folder).filter(dir => inside(dir, home));
  const above = (file: string): string[] => { const dir = path.dirname(file); return folders.some(each => dir === each || inside(dir, each)) ? [dir, ...above(dir)] : []; };
  prune([...new Set([...plans.flatMap(each => [...each.empty, ...[...each.parts, ...each.settings].flatMap(({ path: file }) => above(file)), ...above(each.folder)]), ...folders])].sort((a, b) => b.length - a.length), changes);
  prune(empty, changes);
  if (byHand) { ui.failure('Not deleted, because that needs an administrator'); ui.plain('In an administrator\'s account, and only if no other account of this computer has an agent, run:'); ui.plain('  ' + byHand); }
  showStays(ui, left);
  ui.plain(byHand ? 'Everything of this account is deleted.' : 'connectome-kitchen, Connectome and ' + (plans.length ? 'every agent' : 'what the agents had left') + ' of this account are deleted.');
  return { status: byHand ? 1 : 0, core: { changed: true, changes, stays: left, ...(byHand && { error_code: 'E_SUDO', msg: 'an administrator has to delete ' + plan.machine.join(', '), admin_command: byHand }) } };
}

/**
 * tccutil(1) takes the identifier only of an application that LaunchServices knows, and launchd starts an agent's program
 * without telling it. So it is told of a bare application of that identifier first, in the home: under /private/tmp it takes none.
 */
function forgetPrivacy(home: string): boolean {
  const register = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
  const dir = path.join(home, '.kitchen-update-' + randomBytes(3).toString('hex')), app = path.join(dir, 'Connectome.app');
  try {
    fs.mkdirSync(dir, { mode: 0o700 });
    fs.mkdirSync(path.join(app, 'Contents/MacOS'), { recursive: true });
    fs.writeFileSync(path.join(app, 'Contents/Info.plist'), appInfo());
    fs.copyFileSync('/usr/bin/true', path.join(app, 'Contents/MacOS/Connectome'));
    call(register, ['-f', app]);
    return call('/usr/bin/tccutil', ['reset', 'All', APP_ID]).status === 0;
  } catch { return false; }
  finally { call(register, ['-u', app]); fs.rmSync(dir, { recursive: true, force: true }); }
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

/** The line by which an installer without administrator rights lets a shell find the command (the template's install.sh, command_line), which keeps the name of the file. */
function forgetPath(home: string, named: string, changes: string[]): void {
  const LINE = 'export PATH="$HOME/.local/bin:$PATH" # connectome', FISH = 'fish_add_path -g "$HOME/.local/bin" # connectome';
  for (const file of new Set([...['.zshrc', '.bashrc', '.bash_profile', '.bash_login', '.profile', '.config/fish/conf.d/connectome.fish'].map(name => path.join(home, name)), ...(path.isAbsolute(named) ? [named] : [])])) {
    const info = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!info?.isFile() || info.uid !== process.getuid!() || info.size > 1 << 20) continue;
    // Byte for byte: the rest of it is the person's, in whatever letters.
    const text = fs.readFileSync(file, 'latin1'), rest = text.split('\n').filter(line => line !== LINE && line !== FISH).join('\n');
    if (rest === text) continue;
    if (rest) { const fresh = file + '.kitchen-new'; fs.rmSync(fresh, { force: true }); fs.writeFileSync(fresh, rest, { encoding: 'latin1', flag: 'wx', mode: info.mode & 0o777 }); fs.renameSync(fresh, file); } else fs.unlinkSync(file);
    changes.push('took its line out of ' + file);
  }
}
