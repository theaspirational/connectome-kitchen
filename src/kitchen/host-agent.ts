/**
 * An agent whose Host looks after itself. Its template pins a release of the Host as npm has it (pins.host.version), and
 * nothing of that Host is changed: it has its own installation in the agent's folder (connectome-host/), its own service, its
 * own switch to another release with a copy of the data and a way back, and its own doctor. Kitchen brings what stands above
 * that: which release it is (the template says it), the connectors, the settings that the person chose, and the keys.
 *
 *   ~/connectome/NAME/agent.yaml        what the person chose, and the template
 *                     recipe.json       those settings, as the Host reads them
 *                     .env              the keys, and what the Host's own environment holds (0600)
 *                     conversation/     its data: what was said, its memory, its files
 *                     connectome-host/  the Host's own installation
 *                     secrets/          the files with its connectors' keys, and its sign-in to ChatGPT
 *                     system/           Kitchen's: what it was built from, its connectors, records
 *
 * One of the two owns each thing. The version is the template's: the Host is shown a registry with that release alone (`offered`),
 * so its own Update offers nothing else, and the switch itself is the Host's. A change that leaves the Host's release as it is, of
 * a setting or a connector, is no switch for the Host, so there the way back is here: what was before is put back when the agent
 * does not come up with the new.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import { accountInfo } from '../io/account.js';
import { MAC } from '../io/platform.js';
import { accountPath } from './account-path.js';
import { codexHome, provisionAgentClis, resolveAgentClis } from './agent-cli.js';
import { rejoinBackup } from './backup.js';
import { assemble, ASSEMBLY_LIMIT, readAssembly } from './assemble.js';
import { directSecretNames, isNpmHost, isPackedHost, offersCodexLogin, secretFiles, secretNames, type Declaration, type TemplateDeclaration } from './decl.js';
import { systemTransport, type Transport } from './download.js';
import { KitchenError } from './errors.js';
import { openObject, readBoundedFd } from './inputs.js';
import { lineChat } from './line-chat.js';
import { isObj, renderRecipe } from './recipe.js';
import { RECIPE_LIMIT } from './release.js';
import { ensureKeep, lockKitchen, packedChecks, resolveCaller, type Caller, type Context, type Outcome } from './ops.js';
import type { KitchenUI } from './prompt.js';
import { treeDigest } from './store.js';
import { serviceChat } from './service-chat.js';
import { memoryPlaces } from './session-memory.js';
import { occupied } from './state.js';
import { bunVersion, systemBunPath, versionAtLeast } from './system-tools.js';
import { agentCommand, homely, named, typed } from './typed.js';
import { parseJson } from './yaml.js';

export const PACKAGE = 'node_modules/@animalabs/connectome-host';
/** The first Host whose own command, service and switch do what is asked of them here; tried with it and with every one pinned since. */
export const OLDEST = '0.32.0';
const RECORD = 'host-agent.json', SCHEMA = 'connectome.host-agent/v1';
export const PENDING = 'host-agent.before.json';
/** How long the Host's own switch may take: the turns under way get two minutes, then the copy and the trial. */
const SWITCH_MS = 6 * 60_000;

/** The agent's folder, which is also where its Host works. */
export const workOf = (decl: Pick<Declaration, 'paths'>): string => path.dirname(decl.paths.data_dir);
export const rootOf = (work: string) => path.join(work, 'connectome-host');
/** What Kitchen has put there: the names it wrote into .env, and what runs. */
export interface Applied { schema: typeof SCHEMA; host: { version: string; tree: string }; connectors: string | null; names: string[]; template: string | null;
  /** Of a build of the template's own (packed-host.ts): the copy of Bun that its service runs on. */
  bun?: string;
  /** And the names in .env that each of its releases reads, for the way back. */
  releases?: Record<string, string[]>;
  /** Its settings as they run: what is chosen once is read here, and not in a file that a person may have edited since. */
  settings?: Record<string, string> }
export const recordOf = (keep: string) => path.join(keep, RECORD);
export function applied(keep: string): Applied | null {
  let text: string;
  try { text = fs.readFileSync(recordOf(keep), 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  try {
    const record = JSON.parse(text) as Applied;
    if (record.schema === SCHEMA && typeof record.host.version === 'string' && Array.isArray(record.names)) return record;
  } catch { /* below */ }
  throw new KitchenError('E_FAILED', recordOf(keep) + ' cannot be read. Run the install command again');
}
/** Whether the agent of these settings is, or is about to be, of this form. */
export function isHostAgent(caller: Caller): boolean {
  if (occupied(recordOf(caller.keep))) return true;
  try { return isNpmHost(resolveCaller(caller).decl.pins.host); } catch { return false; }
}
/** Whether a change of this agent was cut off: what it was meant to have is then offered again, though it is not new. */
export function unfinished(caller: Pick<Caller, 'keep' | 'layer'>): boolean {
  if (occupied(path.join(caller.keep, PENDING))) return true;
  const template = 'extends' in caller.layer ? caller.layer.extends.commit : null, noted = applied(caller.keep);
  return noted !== null && noted.template !== undefined && noted.template !== template;
}

// ---------------------------------------------------------------------------------------------------------------------
// The Host's own command, and its service

/** The Host's name for the service of an installation, made from its folder's name (connectome-host src/cli/service-unit.ts). */
export function serviceOf(work: string, home = accountInfo().homedir): { name: string; file: string } {
  const slug = path.basename(work).toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '');
  const name = MAC ? 'com.animalabs.connectome.' + slug : 'connectome-' + slug + '.service';
  return { name, file: MAC ? path.join(home, 'Library/LaunchAgents', name + '.plist') : path.join(home, '.config/systemd/user', name) };
}
/** The folder that a service of that name runs in, whoever wrote it; null where there is no such service, '' where it does not say. */
export function serviceFolder(file: string): string | null {
  const text = read(file);
  if (!text) return null;
  return file.endsWith('.plist') ? (/<key>WorkingDirectory<\/key>\s*<string>([^<]*)<\/string>/u.exec(text)?.[1] ?? '').replace(/&(amp|lt|gt|quot|apos);/gu, (_, name: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[name]!)
    : (/^WorkingDirectory=(.*)$/mu.exec(text)?.[1] ?? '').replaceAll('%%', '%');
}
/** Two folders can give one name (~/a/bob and ~/connectome/bob): a service is this agent's only if it runs in this one's folder. */
export const ownService = (work: string): boolean => { const folder = serviceFolder(serviceOf(work).file); return !!folder && sameFolder(folder, work); };
const sameFolder = (a: string, b: string): boolean => { if (a === b) return true; try { return fs.realpathSync(a) === fs.realpathSync(b); } catch { return false; } };
export const logOf = (work: string): string => MAC ? 'tail -n 50 ' + homely(path.join(work, 'logs/agent.log')) : 'journalctl --user -u ' + serviceOf(work).name + ' -n 50';

/** What the person's own terminal would give the command, and no more: the service gets its PATH from here. */
function environment(): NodeJS.ProcessEnv {
  const { homedir, username } = accountInfo(), runtime = '/run/user/' + process.getuid!();
  return { PATH: accountPath() || '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin', HOME: homedir, USER: username, LOGNAME: username, LANG: 'C.UTF-8',
    ...(!MAC && fs.existsSync(runtime) && { XDG_RUNTIME_DIR: runtime, DBUS_SESSION_BUS_ADDRESS: 'unix:path=' + runtime + '/bus' }) };
}
export const call = (program: string, args: readonly string[], cwd = '/', timeout = 90_000, more: NodeJS.ProcessEnv = {}) => {
  const done = spawnSync(program, args, { cwd, env: { ...environment(), ...more }, encoding: 'utf8', timeout, maxBuffer: 16 << 20, stdio: ['ignore', 'pipe', 'pipe'] });
  return { status: done.status, out: done.stdout ?? '', err: done.stderr ?? '' };
};
/** The Bun that the agent runs on, and its Host's command with it. */
export const bunOf = (ctx: Pick<Context, 'decl' | 'keep'>): string => applied(ctx.keep)?.bun ?? systemBunPath(ctx.decl);
export const command = (work: string) => path.join(rootOf(work), 'connectome');
/** The Host's command for this installation, and what it said. Bun is given, since the command looks for one on the PATH. */
export const host = (ctx: Pick<Context, 'decl' | 'keep'>, args: readonly string[], timeout?: number, bun = bunOf(ctx)) => {
  const work = workOf(ctx.decl);
  return call(bun, ['--no-env-file', command(work), ...args], work, timeout);
};
export const said = ({ out, err }: { out: string; err: string }) => (err.trim() || out.trim()).split('\n').slice(-6).join('\n').slice(0, 2000);

/** The same command with the person's terminal: `connectome send`, `connectome doctor` and the rest of the Host's own words. */
export function hostCommand(caller: Caller, args: readonly string[]): number {
  const ctx = resolveCaller(caller), work = workOf(ctx.decl);
  if (!occupied(command(work))) throw new KitchenError('E_NOT_PREPARED', 'the agent is not installed yet');
  const done = spawnSync(bunOf(ctx), ['--no-env-file', command(work), ...args], { cwd: work, env: { ...environment(), ...(process.env['TERM'] && { TERM: process.env['TERM'] }) }, stdio: ['ignore', 'inherit', 'inherit'] });
  return done.status ?? 1;
}

/** `update back`: the Host answers that it goes back before it has, so this waits until it is done. */
export async function hostBack(caller: Caller, args: readonly string[]): Promise<number> {
  const ctx = resolveCaller(caller), work = workOf(ctx.decl), before = journal(work).length, status = hostCommand(caller, args);
  // Without one of the two words it is only said what is offered.
  if (status !== 0 || !args.some(word => word === 'keep' || word === 'restore')) return status;
  // One that does not run goes back with its next start, which is now.
  if (!running(work)) { const lock = lockKitchen(ctx); try { bringUp(ctx); } catch (error) { process.stderr.write((error instanceof KitchenError ? error.detail : String(error)) + '\n'); } finally { fs.closeSync(lock); } }
  for (const end = Date.now() + SWITCH_MS; Date.now() < end; await wait(300)) {
    const news = journal(work).slice(before), failed = news.find(each => each.step === 'fallback' || each.outcome === 'refused' || each.outcome === 'failed');
    if (failed) { process.stderr.write('It did not go back' + (failed.reason ? ': ' + failed.reason : '') + '. It has Connectome ' + current(work) + ' still.\n'); return 1; }
    if (news.some(each => each.step === 'commit' && each.outcome === 'ok')) {
      const mark = news.find(each => each.step === 'go-back' && each.mark)?.mark ?? '';
      process.stdout.write('\nIt is done: the agent runs Connectome ' + current(work) + ' again.\n');
      if (isPackedHost(ctx.decl.pins.host)) for (const line of memoryPlaces(ctx.decl).flatMap(each => rejoinBackup(ctx.decl, each, mark))) process.stdout.write(line + '\n');
      return 0;
    }
  }
  process.stderr.write('This takes longer than it should. connectome doctor says how the agent is.\n');
  return 1;
}

/** `verify` and `readback`: the Host's doctor, and what only Kitchen knows of such an agent. */
export function checkHostAgent(caller: Caller): number {
  const ctx = resolveCaller(caller), pin = ctx.decl.pins.host, status = hostCommand(caller, ['doctor']);
  if (!isPackedHost(pin)) return status;
  const work = workOf(ctx.decl), runs = current(work), noted = applied(ctx.keep), checks = packedChecks(ctx, work);
  const tree = runs === noted?.host.version ? treeOf(path.join(rootOf(work), 'releases', runs)) === noted.host.tree : undefined;
  if (tree !== undefined) checks.push({ name: 'host.release', ok: tree, detail: tree ? 'the program is the one that was installed' : 'files of the program were changed after it was installed. Run the install command again: it puts them right' });
  const build = /\/(own-[0-9a-f]{16})$/u.exec(linkOf(path.join(rootOf(work), 'own-code/current')))?.[1];
  if (build) checks.push({ name: 'own_code', ok: true, detail: 'the agent runs its own build ' + build + '. connectome code shows what it changed' });
  process.stdout.write('\nIts memory, connectors and backup:\n' + checks.map(({ name, ok, detail }) => (ok ? '✓ ' : '✗ ') + name + ': ' + named(detail) + '\n').join(''));
  return status || (checks.every(({ ok }) => ok) ? 0 : 3);
}

const lingers = () => MAC || fs.existsSync('/var/lib/systemd/linger/' + accountInfo().username);
/** Linux ends an account's services when it logs out, unless it lingers. Most systems let an account turn that on for itself. */
export function keepAfterLogout(changes: string[]): void {
  if (lingers()) return;
  if (!fs.existsSync('/run/systemd/system')) throw new KitchenError('E_HOST_PREREQ', 'this system does not run systemd, which keeps the agent running');
  call('/usr/bin/loginctl', ['--no-ask-password', 'enable-linger']);
  if (lingers()) { changes.push('this account\'s services go on after it logs out'); return; }
  throw new KitchenError('E_SUDO', 'this system does not let your account keep programs running after you log out. An administrator allows it once, with the command below; then run this again',
    { admin_command: 'sudo loginctl enable-linger ' + accountInfo().username });
}
/** `steadily`: not one that ends and is started again. */
export const running = (work: string, steadily = false): boolean => ownService(work) && serviceRuns(serviceOf(work).name, steadily);
/** Whether the service manager has this service running, or on its way up. */
export function serviceRuns(name: string, steadily = false): boolean {
  if (MAC) {
    const state = /^\tstate = (.*)$/mu.exec(call('/bin/launchctl', ['print', 'gui/' + process.getuid!() + '/' + name]).out)?.[1];
    // Between two runs of a Host that keeps failing launchd waits ten seconds: that agent is not stopped.
    return steadily ? state === 'running' : state !== undefined && state !== 'not running' && !state.startsWith('SIG');
  }
  return (steadily ? /^active$/u : /^(?:active|activating|reloading)$/u).test(call('/usr/bin/systemctl', ['--user', 'is-active', name]).out.trim());
}
/** How long a start may take beyond the minute that the Host's own `service install` waits. */
const LATE_MS = 4 * 60_000;
/** The Host writes its service, starts it and waits until the agent answers. */
export function bringUp(ctx: Context, bun = bunOf(ctx)): void {
  const work = workOf(ctx.decl), there = serviceFolder(serviceOf(work).file);
  if (there !== null && !ownService(work)) throw new KitchenError('E_DECL_EXISTS', 'the service ' + serviceOf(work).name + ' belongs to what is in ' + homely(there || serviceOf(work).file) + '. An agent in a folder of another name can run beside it');
  if (MAC) call('/bin/launchctl', ['enable', 'gui/' + process.getuid!() + '/' + serviceOf(work).name]);
  const done = host(ctx, ['service', 'install', path.join(work, 'recipe.json')], 180_000, bun);
  // Slow is not broken: a long conversation on a slow disk. While the same process goes on, it is given more time.
  if (done.status !== 0 && /may still be starting/u.test(done.out + done.err)) {
    const pid = mainPid(work), end = Date.now() + LATE_MS;
    while (pid !== null && !interrupted && Date.now() < end && mainPid(work) === pid) {
      if (host(ctx, ['doctor'], undefined, bun).status === 0) return;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
    }
  }
  if (done.status !== 0) throw new KitchenError('E_UNIT', 'the agent did not come up: ' + said(done) + '\nIts log says more: ' + logOf(work));
}
/** Stops the service, and leaves it off until it is started again. */
export function bringDown(work: string): void {
  const { name } = serviceOf(work);
  if (!ownService(work)) return;
  if (MAC) {
    const target = 'gui/' + process.getuid!() + '/' + name;
    call('/bin/launchctl', ['disable', target]);
    call('/bin/launchctl', ['bootout', target], '/', 120_000);
  } else call('/usr/bin/systemctl', ['--user', 'disable', '--now', name], '/', 120_000);
  // launchd answers while the Host still writes its last words down: gone is when there is no process.
  const there = () => running(work) || mainPid(work) !== null;
  for (let n = 0; n < 100 && there(); n++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
  if (there()) throw new KitchenError('E_UNIT', 'the service ' + name + ' did not stop');
}

// ---------------------------------------------------------------------------------------------------------------------
// What the Host reads

/** A registry with one release in it, so that the Host's own Update can offer that one alone. It reads this with fetch(), as any. */
export const offered = (version: string, bun: string) => 'data:application/json,' + JSON.stringify({ versions: { [version]: { engines: { bun: '>=' + bun } } } }) + '#';
/** Bun reads these files: what it would read otherwise than written is refused, not guessed at. */
function envLine(name: string, value: string): string {
  if (/[\x00-\x1f\x7f$\\]/u.test(value) || (value.includes('"') && value.includes("'"))) throw new KitchenError('E_SECRETS', name + ' has a character that cannot be kept in .env: a $, a \\ or both kinds of quotation mark');
  const quote = value.includes('"') ? "'" : '"';
  return name + '=' + quote + value + quote;
}
export const read = (file: string): string => { try { return fs.readFileSync(file, 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''; throw error; } };
export const keyFile = (work: string, name: string) => path.join(work, 'secrets/connectors', name);

/** What its .env says, lines of the person's own too. */
export const keptLines = (decl: Pick<Declaration, 'paths'>): Map<string, string> => new Map(Object.entries(parseEnv(read(path.join(workOf(decl), '.env'))) as Record<string, string>));
/** The keys that this agent has now, by their names, for a question that is then not asked. */
export function keptSecrets(decl: Declaration): Map<string, string> {
  const work = workOf(decl), env = Object.fromEntries(keptLines(decl)), found = new Map<string, string>();
  for (const name of directSecretNames(decl)) if (env[name]) found.set(name, env[name]);
  for (const { secret } of secretFiles(decl)) { const value = read(keyFile(work, secret)); if (value) found.set(secret, value); }
  return found;
}

/** Keeps the answers of an installation that is not done yet, so that going on with it does not ask for them again. */
export function rememberSecrets(decl: Declaration, secrets: ReadonlyMap<string, string>): void {
  const work = workOf(decl), file = path.join(work, '.env'), files = secretFiles(decl), names = directSecretNames(decl);
  const rest = read(file).split('\n').filter(line => line && line !== NOTE && !names.some(name => line.startsWith(name + '=')));
  put(file, [NOTE, ...names.flatMap(name => secrets.get(name) ? [envLine(name, secrets.get(name)!)] : []), ...rest].join('\n') + '\n');
  if (files.length) own(path.join(work, 'secrets/connectors'));
  for (const { secret } of files) if (secrets.get(secret)) put(keyFile(work, secret), secrets.get(secret)!);
}

export interface Files { recipe: string; env: string; names: string[]; keys: Map<string, string> }
/** The three things that the Host reads, for this declaration. `connectors`: the folder of their tree. */
function filesFor(ctx: Context, secrets: ReadonlyMap<string, string>, connectors: string | null, codex: string | undefined): Files {
  const { decl } = ctx, bun = systemBunPath(decl);
  const recipe = parseJson(object(ctx, 'agent.recipe', decl.agent.recipe, RECIPE_LIMIT).toString('utf8'));
  if (!isObj(recipe)) throw new KitchenError('E_RECIPE', 'the recipe is no JSON object');
  renderRecipe(recipe, decl);
  const servers = isObj(recipe.mcpServers) ? recipe.mcpServers : {};
  for (const [name, { entry }] of Object.entries(decl.connectors ?? {})) {
    const server = servers[name];
    if (!isObj(server) || !connectors) throw new KitchenError('E_RECIPE', 'the recipe has no server ' + name);
    delete server.source;
    Object.assign(server, { command: bun, args: ['--no-install', '--no-env-file', '--config=/dev/null', path.join(connectors, entry), ...(Array.isArray(server.args) ? server.args : [])] });
  }
  for (const [name, server] of Object.entries(servers)) if (isObj(server) && Object.hasOwn(server, 'source')) throw new KitchenError('E_RECIPE', 'connectors.' + name + ' is not declared');
  return { recipe: JSON.stringify(recipe, null, 2) + '\n', ...environmentFor(ctx, secrets, codex) };
}
/** Its keys, and what else the Host finds in its environment. `more`: lines of this form of agent's own. */
export function environmentFor(ctx: Context, secrets: ReadonlyMap<string, string>, codex: string | undefined, more: readonly (readonly [string, string])[] = []): Omit<Files, 'recipe'> {
  const { decl } = ctx, work = workOf(decl), pin = decl.pins.host;
  if (!isNpmHost(pin)) throw new Error('not an npm Host');
  const env = new Map<string, string>(more), keys = new Map<string, string>(), missing = secretNames(decl).filter(name => !secrets.get(name));
  if (missing.length) throw new KitchenError('E_SECRETS', 'there is no value for ' + missing.join(', '));
  for (const name of directSecretNames(decl)) env.set(name, secrets.get(name)!);
  for (const { secret, env: name } of secretFiles(decl)) { env.set(name, keyFile(work, secret)); keys.set(secret, secrets.get(secret)!); }
  if (offersCodexLogin(decl)) { env.set('CODEX_HOME', codexHome(decl)); if (codex) env.set('CODEX_BINARY', codex); }
  const minimum = decl.pins.bun, floor = 'min_version' in minimum ? minimum.min_version : minimum.version;
  env.set('npm_config_registry', offered(pin.version, floor));
  // What the person wrote there stays, and so does what the Host's own setup keeps there.
  const ours = new Set([...env.keys(), ...(applied(ctx.keep)?.names ?? [])]);
  const theirs = read(path.join(work, '.env')).split('\n').filter(line => { const name = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/u.exec(line)?.[1]; return line.trim() !== '' && line !== NOTE && !(name && ours.has(name)); });
  return { env: [NOTE, ...[...env].map(([name, value]) => envLine(name, value)), ...theirs].join('\n') + '\n', names: [...env.keys()], keys };
}
export const NOTE = '# Written by connectome install. Lines of your own below these stay as they are.';

export function object(ctx: Context, key: string, pin: { input: string; sha256: string }, limit: number): Buffer {
  const fd = openObject(ctx.decl, { key, ...pin }, ctx.uid);
  let bytes: Buffer;
  try { bytes = readBoundedFd(fd, limit); } finally { fs.closeSync(fd); }
  if (createHash('sha256').update(bytes).digest('hex') !== pin.sha256) throw new KitchenError('E_INPUT_DIGEST', pin.input + ' is not the pinned one');
  return bytes;
}
export function put(file: string, text: string, mode = 0o600): void {
  const fresh = file + '.kitchen-new';
  fs.rmSync(fresh, { force: true });
  fs.writeFileSync(fresh, text, { mode, flag: 'wx', flush: true });
  fs.renameSync(fresh, file);
}
export const own = (dir: string) => { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); return dir; };

/** The tree of a pin, put together at `to`; one that is there already is looked at instead. Returns whether it was made. */
async function tree(ctx: Context, key: string, pin: { input: string; sha256: string; tree_sha256: string }, to: string, transport: Transport): Promise<boolean> {
  if (occupied(to)) {
    if (treeDigest(to) === pin.tree_sha256) return false;
    fs.rmSync(to, { recursive: true, force: true });
  }
  const made = path.join(own(path.dirname(to)), '.' + path.basename(to) + '.new');
  fs.rmSync(made, { recursive: true, force: true });
  fs.mkdirSync(made);
  await assemble(readAssembly(object(ctx, key, pin, ASSEMBLY_LIMIT)), made, transport);
  if (treeDigest(made) !== pin.tree_sha256) throw new KitchenError('E_INPUT_DIGEST', key + ': what it was put together from gave another tree than the template pins');
  // Its files are on the disk before its name is: after a power cut, a name that is there is a whole tree.
  call('/bin/sync', []);
  fs.renameSync(made, to);
  return true;
}

// ---------------------------------------------------------------------------------------------------------------------
// Installing and changing

interface Line { mark?: string; step?: string; to?: string; outcome?: string; reason?: string }
export const journal = (work: string): Line[] => read(path.join(rootOf(work), 'journal.jsonl')).split('\n').flatMap(line => { try { return line ? [JSON.parse(line) as Line] : []; } catch { return []; } });
const linkOf = (file: string): string => { try { return fs.readlinkSync(file); } catch { return ''; } };
export const current = (work: string): string | null => path.basename(linkOf(path.join(rootOf(work), 'current'))) || null;

/** `over`: the Host has ended the switch, and nothing of it goes on. */
export class SwitchError extends KitchenError { constructor(readonly over: boolean, code: 'E_UNIT' | 'E_CHECK', detail: string) { super(code, detail); } }
/** The Host's own switch: it lets the turns under way end, copies the data, tries the release, and goes back by itself if that fails. */
export async function switchTo(ctx: Context, version: string): Promise<void> {
  const work = workOf(ctx.decl), before = journal(work).length, end = Date.now() + SWITCH_MS;
  let asked = host(ctx, ['update', 'restart', version], 180_000);
  // Turns that did not end in two minutes: ten more, as the Host offers it.
  if (asked.status !== 0 && current(work) !== version && /restart wait/u.test(asked.out + asked.err)) asked = host(ctx, ['update', 'restart', 'wait'], 11 * 60_000);
  if (asked.status !== 0 && !journal(work).slice(before).some(each => each.to === version)) { // else it goes on, though nobody heard the answer
    // The Host holds new turns back while it waits for the switch. Without it, it is to answer again.
    const over = host(ctx, ['update', 'restart', 'resume']).status === 0;
    throw new SwitchError(over, 'E_UNIT', 'the agent did not go over to Connectome ' + version + (interrupted ? ', because it was interrupted' : ': ' + said(asked)));
  }
  for (;; await wait(500)) {
    const news = journal(work).slice(before).filter(each => each.to === version || each.step === 'fallback');
    if (current(work) === version && news.some(each => each.step === 'commit' && each.outcome === 'ok')) return;
    const failed = news.find(each => each.step === 'fallback' || each.outcome === 'refused' || each.outcome === 'failed');
    if (failed) throw new SwitchError(true, 'E_CHECK', 'Host ' + version + ' did not come up with this agent, so the agent went back to the one it had, with its conversation as it was' + (failed.reason ? ': ' + failed.reason : '') + '. Its log says more: ' + logOf(work));
    if (Date.now() > end) throw new KitchenError('E_UNIT', 'the agent\'s switch to Host ' + version + ' has not ended yet. Look again with ' + typed('connectome doctor ' + ctx.decl.name));
  }
}

/**
 * `template`: the commit of the template that this declaration follows. `unchanged` throws if anybody has changed the agent since its
 * settings and keys were read, and `publish` writes its new settings file; both are called while nobody else can change it.
 */
export interface ApplyOptions { ui: KitchenUI; secrets: ReadonlyMap<string, string>; template: string | null; unchanged: () => void; publish: () => void; transport?: Transport }
/** Brings the agent to its declaration: the first time, and at every change. What ran before runs again if it cannot be done. */
export async function applyHostAgent(ctx: Context, options: ApplyOptions): Promise<Outcome> {
  const { decl, changes } = ctx, { ui, transport = systemTransport } = options, work = workOf(decl), root = rootOf(work), pin = decl.pins.host;
  if (!isNpmHost(pin)) throw new Error('not an npm Host');
  if (!versionAtLeast(pin.version, OLDEST)) throw new KitchenError('E_TEMPLATE', 'the template pins Host ' + pin.version + ', and connectome looks after agents from Host ' + OLDEST + ' on: an older one lacks the service or the switch that this needs');
  ensureKeep(ctx);
  const lock = lockKitchen(ctx), ends = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const, noticed = () => { interrupted = true; };
  const goOn = () => { if (interrupted) throw new KitchenError('E_ABORTED', 'it was interrupted'); };
  try {
    const store = own(path.join(decl.paths.root, 'programs')), aside = path.join(store, 'before'), noted = applied(ctx.keep);
    const releaseOf = (version: string) => path.join(root, 'releases', version);
    options.unchanged();
    const there = current(work);
    if (there !== null && there !== pin.version && versionAtLeast(there, pin.version)) throw new KitchenError('E_DECL', 'the agent has Connectome ' + there + ', and this release has the older ' + pin.version + ', which does not read what the newer one writes. To go back to the one it had before: ' + typed(agentCommand('update', path.join(work, 'agent.yaml')) + ' back keep'));
    // The person may have gone back to the release before with the Host's own command since: what runs is what the Host says. Where a
    // change was cut off, it is what ran before that, which is put back below once everything new is here.
    const before = pendingOf(ctx.keep), was = noted && there !== null ? { ...noted, host: before && asideIs(aside, before) ? before.host : there === noted.host.version ? noted.host : { version: there, tree: treeOf(releaseOf(there)) } } : noted;
    const step = async <T>(words: string, run: () => Promise<T>): Promise<T> => {
      goOn();
      const done = ui.spinner(words);
      try { const value = await run(); done(true); return value; } catch (error) { done(false); throw error; }
    };
    keepAfterLogout(changes);

    // Everything that is new is brought first, beside what runs.
    const fresh = path.join(store, 'host-' + pin.tree_sha256.slice(0, 16)), release = releaseOf(pin.version);
    const same = was?.host.version === pin.version && was.host.tree === pin.tree_sha256 && occupied(release);
    const connectors = decl.pins.connectors ? path.join(store, 'connectors-' + decl.pins.connectors.tree_sha256.slice(0, 16)) : null;
    await step(same ? 'Look at its programs' : 'Download Connectome ' + pin.version, async () => {
      const placed = !same && was !== null && was.host.version !== pin.version && occupied(release) && treeDigest(release) === pin.tree_sha256;
      if (!same && !placed && await tree(ctx, 'pins.host', pin, fresh, transport)) changes.push('Host ' + pin.version);
      if (connectors && await tree(ctx, 'pins.connectors', decl.pins.connectors!, connectors, transport)) changes.push('its connectors');
    });
    const clis = await resolveAgentClis(decl, ctx.uid, ctx.keep, {});
    if (offersCodexLogin(decl)) await provisionAgentClis(decl, clis, ctx.keep, ctx.uid, change => changes.push(change));
    own(decl.paths.data_dir);
    for (const { folder } of decl.agent.bindings ?? []) if (folder) own(path.join(decl.paths.data_dir, folder));
    let files = filesFor(ctx, options.secrets, connectors, clis.codex?.path);
    const record: Applied = { schema: SCHEMA, host: { version: pin.version, tree: pin.tree_sha256 }, connectors: decl.pins.connectors?.tree_sha256 ?? null, names: files.names, template: options.template };
    const [recipe, env] = [path.join(work, 'recipe.json'), path.join(work, '.env')];

    // Until here nothing of the agent has changed. From here on, whoever interrupts gets what ran before: nothing stops halfway.
    interrupted = false;
    for (const signal of ends) process.on(signal, noticed);
    const cutOff = takeBack(ctx.keep, work, store);
    if (!was || !occupied(command(work))) {
      await step('Start it', async () => {
        write(work, files);
        // The Host's setup finishes what an earlier run of it left undone, but keeps the release that it began with.
        if (!noted && there !== null && there !== pin.version) { bringDown(work); fs.rmSync(root, { recursive: true, force: true }); }
        const done = call(bunOf(ctx), ['--no-env-file', path.join(fresh, PACKAGE, 'src/update/setup.ts'), '--root', root], fresh, 180_000, { DATA_DIR: decl.paths.data_dir });
        if (done.status !== 0) throw new KitchenError('E_FAILED', 'the Host\'s own setup stopped: ' + said(done));
        changes.push('its own installation of the Host ' + root);
        bringUp(ctx);
        changes.push('service ' + serviceOf(work).file);
      });
    } else {
      // What ran before, kept on the disk until what is new runs: a change that is cut off is finished, or taken back, from here.
      const old: Before = { host: was.host, recipe: read(recipe), env: read(env), names: [...new Set([...was.names, ...files.names])], keys: [...files.keys.keys()].map(name => [name, read(keyFile(work, name))]) };
      const switched = was.host.version !== pin.version, repacked = !switched && was.host.tree !== pin.tree_sha256;
            if (switched) await step('Go over to Connectome ' + pin.version, async () => {
        // It is the running Host that switches.
        if (!running(work, true)) bringUp(ctx);
        if (occupied(fresh)) { fs.rmSync(release, { recursive: true, force: true }); fs.renameSync(fresh, release); }
        const line = (text: string) => text.split('\n').find(each => each.startsWith('npm_config_registry='))!, offer = (text: string) => put(env, read(env).split('\n').map(each => each.startsWith('npm_config_registry=') ? text : each).join('\n')), had = line(read(env));
        offer(line(files.env));
        // Of the releases that it has, the Host goes over to the newest. One that its person went back from is not to be it.
        for (const name of list(path.join(root, 'releases'))) if (/^\d/u.test(name) && name !== pin.version && name !== there && versionAtLeast(name, pin.version)) fs.rmSync(releaseOf(name), { recursive: true, force: true });
        try { await switchTo(ctx, pin.version); } catch (error) {
          // The Host goes over to the newest release that it has: one that did not come up is not to stay in the way of the next.
          if (had && error instanceof SwitchError && error.over && current(work) !== pin.version) { offer(had); fs.rmSync(release, { recursive: true, force: true }); }
          throw error;
        }
        // From here on this Host runs, whatever comes of the rest.
        put(recordOf(ctx.keep), JSON.stringify({ ...was, host: record.host }) + '\n');
        // The one before stays for the way back, and older ones go.
        for (const name of list(path.join(root, 'releases'))) if (/^\d/u.test(name) && name !== pin.version && name !== was.host.version) fs.rmSync(releaseOf(name), { recursive: true, force: true });
        // The person's own lines, as they are now: the switch can wait a long time for a turn.
        files = filesFor(ctx, options.secrets, connectors, clis.codex?.path);
        old.env = old.env.split('\n').map(each => each.startsWith('npm_config_registry=') ? line(files.env) : each).join('\n');
        old.host = record.host;
        changes.push('Host ' + was.host.version + ' to ' + pin.version);
      });
      if (interrupted && switched) throw new KitchenError('E_CHECK', 'it was interrupted. The agent runs Connectome ' + pin.version + ' now, with its settings and connectors as before');
      const now = { recipe: read(recipe), env: read(env) };
      if (cutOff || repacked || files.recipe !== now.recipe || files.env !== now.env || [...files.keys].some(([name, value]) => read(keyFile(work, name)) !== value) || !running(work, true) || !read(serviceOf(work).file).includes(bunOf(ctx)))
        await step('Start it with what is new', async () => {
          put(path.join(ctx.keep, PENDING), JSON.stringify(old) + '\n');
          if (repacked) { bringDown(work); if (occupied(release)) fs.rmSync(aside, { recursive: true, force: true }); fs.renameSync(release, aside); fs.renameSync(fresh, release); }
          write(work, files);
          try { goOn(); bringUp(ctx); goOn(); } catch (error) {
            const cut = interrupted;
            interrupted = false;
            restore(work, old);
            if (repacked) { bringDown(work); fs.renameSync(release, fresh); fs.renameSync(aside, release); }
            try { bringUp(ctx); } catch { throw error; }
            fs.rmSync(path.join(ctx.keep, PENDING), { force: true });
            const why = error instanceof KitchenError ? error.detail : '';
            throw new KitchenError('E_CHECK', cut ? 'it was interrupted, so the agent runs as before' : switched ? 'the agent runs Connectome ' + pin.version + ' now, but it did not come up with the rest of what is new, so its settings and connectors are as before. ' + why : 'the agent did not come up with what is new, so it runs as before. ' + why);
          }
          changes.push('its settings');
        });
    }
    put(recordOf(ctx.keep), JSON.stringify(record) + '\n');
    let unpublished: unknown;
    try { options.publish(); } catch (error) { unpublished = error; }
    fs.rmSync(path.join(ctx.keep, PENDING), { force: true });
    // Kitchen's sign that an agent is installed at these paths.
    const sign = path.join(decl.paths.root, 'current');
    if (!occupied(sign)) fs.symlinkSync(path.join(root, 'current'), sign);
    // Keys that nothing reads any more, and programs that nothing runs.
    for (const name of list(path.join(work, 'secrets/connectors'))) if (!files.keys.has(name)) fs.rmSync(keyFile(work, name), { force: true });
    for (const name of list(store)) if (path.join(store, name) !== connectors) fs.rmSync(path.join(store, name), { recursive: true, force: true });
    if (unpublished) throw new KitchenError('E_DECL', 'the agent runs with what is new, but its settings file was changed meanwhile and stays as it is: ' + homely(path.join(work, 'agent.yaml')) + '. Run the install command again to go through its settings');
    return { status: 0, core: { changed: changes.length > 0, changes, host: pin.version } };
  } finally { for (const signal of ends) process.off(signal, noticed); fs.closeSync(lock); }
}
let interrupted = false;
/** From `watch` on, a signal is noted and stops nothing by itself: the change ends, or is taken back, where it can. */
export const interruption = { seen: () => interrupted, forget: () => { interrupted = false; }, watch(): () => void {
  const ends = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const, noticed = () => { interrupted = true; };
  interrupted = false;
  for (const signal of ends) process.on(signal, noticed);
  return () => { for (const signal of ends) process.off(signal, noticed); };
} };
/** What the Host reads, put in its place: a key without a value goes. */
export function write(work: string, given: { recipe: string; env: string; keys: ReadonlyMap<string, string> }): void {
  if (given.keys.size) own(path.join(work, 'secrets/connectors'));
  for (const [name, value] of given.keys) if (value) put(keyFile(work, name), value); else fs.rmSync(keyFile(work, name), { force: true });
  put(path.join(work, '.env'), given.env);
  put(path.join(work, 'recipe.json'), given.recipe);
}
/** What ran before a change that has not ended: `names` are the lines of .env that are Kitchen's, before and after it. */
export interface Before { /** Of an agent of packed-host.ts, where each release has its own recipe. */ packed?: true; host: { version: string; tree: string }; recipe: string; env: string; names: string[]; keys: [string, string][] }
/** Puts it back. The person's own lines of .env stay as they are now. */
export function restore(work: string, before: Before): void {
  const names = new Set(before.names), ours = (line: string) => { const name = /^([A-Za-z_][A-Za-z0-9_]*)=/u.exec(line)?.[1]; return name !== undefined && names.has(name); };
  const theirs = read(path.join(work, '.env')).split('\n').filter(line => line && line !== NOTE && !ours(line));
  write(work, { recipe: before.recipe, env: [NOTE, ...before.env.split('\n').filter(ours), ...theirs].join('\n') + '\n', keys: new Map(before.keys) });
}
/** The recipe of one release, which its Host reads in place of recipe.json (connectome-host src/update/contract.ts). */
export const recipeOf = (work: string, version: string): string => path.join(rootOf(work), 'recipes', version + '.json');
const treeOf = (dir: string): string => occupied(dir) ? treeDigest(dir) : '';
/** Whether the release that ran before lies aside, whole. */
const asideIs = (aside: string, { host }: Before): boolean => occupied(aside) && treeOf(aside) === host.tree;
/**
 * A change that was cut off (a power cut, a kill): what ran before is put back in its place. It says whether there was one. The
 * note of it stays until the agent has started again.
 */
export function takeBack(keep: string, work: string, store: string): boolean {
  const before = pendingOf(keep), aside = path.join(store, 'before');
  if (!before) return false;
  if (before.packed) {
    // Where the Host has gone over meanwhile, the rest belongs to the release that it runs now.
    if (current(work) === before.host.version) { restore(work, before); put(recipeOf(work, before.host.version), before.recipe); }
    return true;
  }
  if (asideIs(aside, before)) {
    const release = path.join(rootOf(work), 'releases', before.host.version);
    bringDown(work);
    fs.rmSync(release, { recursive: true, force: true });
    fs.renameSync(aside, release);
  }
  restore(work, before);
  return true;
}
export function pendingOf(keep: string): Before | null {
  const text = read(path.join(keep, PENDING));
  if (!text) return null;
  try { const before = JSON.parse(text) as Before; if (before.recipe && typeof before.env === 'string' && Array.isArray(before.keys) && Array.isArray(before.names) && typeof before.host.tree === 'string') return before; } catch { /* below */ }
  throw new KitchenError('E_FAILED', path.join(keep, PENDING) + ' cannot be read. It is what the agent ran with before a change that was cut off. Look at it, and delete it to go on without a way back');
}
export const list = (dir: string): string[] => { try { return fs.readdirSync(dir); } catch { return []; } };

// ---------------------------------------------------------------------------------------------------------------------
// The commands

export function installed(caller: Caller): Context {
  if (!applied(caller.keep)) throw new KitchenError('E_NOT_PREPARED', 'the agent is not installed yet. Run the install command again: it goes on where it stopped');
  return resolveCaller(caller);
}
export function startHostAgent(caller: Caller): Outcome {
  const ctx = installed(caller), lock = lockKitchen(ctx, true);
  try {
    if (running(workOf(ctx.decl), true)) return { status: 0, core: { changed: false } };
    keepAfterLogout(caller.changes);
    takeBack(ctx.keep, workOf(ctx.decl), path.join(ctx.decl.paths.root, 'programs'));
    bringUp(ctx);
    fs.rmSync(path.join(ctx.keep, PENDING), { force: true });
    return { status: 0, core: { changed: true } };
  } finally { fs.closeSync(lock); }
}
/** For something that the Host reads only at its start. A stopped agent stays stopped. */
export function restartHostAgent(caller: Caller): void {
  if (!applied(caller.keep)) return;
  const ctx = installed(caller), lock = lockKitchen(ctx, true);
  try { if (running(workOf(ctx.decl))) bringUp(ctx); } finally { fs.closeSync(lock); }
}
export function stopHostAgent(caller: Caller): Outcome {
  const { decl } = resolveCaller(caller), work = workOf(decl);
  if (!applied(caller.keep) && !ownService(work)) installed(caller); // which says what to do
  const changed = running(work), lock = lockKitchen(caller, true);
  try { bringDown(work); } finally { fs.closeSync(lock); }
  return { status: 0, core: { changed, retained: { state: decl.paths.data_dir, data_dir: decl.paths.data_dir, secrets_file: path.join(work, '.env'), builds: rootOf(work) } } };
}
/** For good: stops the service and takes its file away. The Host's own files are the caller's to delete. */
export function endHostService(work: string, changes: string[]): void {
  const { name, file } = serviceOf(work);
  if (!ownService(work)) return;
  bringDown(work);
  fs.unlinkSync(file);
  if (!MAC) { call('/usr/bin/systemctl', ['--user', 'daemon-reload']); call('/usr/bin/systemctl', ['--user', 'reset-failed', name]); }
  changes.push('deleted ' + file);
}
export async function chatHostAgent(caller: Caller, file: string, terminal: number, term: string): Promise<Outcome> {
  const ctx = installed(caller), { decl } = ctx, work = workOf(decl);
  if (!running(work)) throw new KitchenError('E_UNIT', 'the agent is stopped. Start it with ' + typed(agentCommand('start', file)));
  if (isPackedHost(decl.pins.host)) { // whose own terminal client comes with it, as released, whatever the agent runs
    const pid = mainPid(work), app = path.join(rootOf(work), 'releases', current(work) ?? '', PACKAGE), bun = bunOf(ctx);
    if (pid === null) throw new KitchenError('E_UNIT', 'the agent is starting, or keeps ending. Its log says more: ' + logOf(work));
    return serviceChat(decl, app, pid, terminal, term, caller.uid, { version: bunVersion(bun) ?? undefined, sha256: createHash('sha256').update(fs.readFileSync(bun)).digest('hex') }, bun);
  }
  await lineChat(decl.paths.data_dir, caller.uid, terminal);
  return { status: 0, core: { changed: false } };
}
/** The process that the service runs, or null. */
export function mainPid(work: string): string | null {
  const { name } = serviceOf(work);
  const pid = MAC ? /^\s*pid = (\d+)$/mu.exec(call('/bin/launchctl', ['print', 'gui/' + process.getuid!() + '/' + name]).out)?.[1]
    : call('/usr/bin/systemctl', ['--user', 'show', '-p', 'MainPID', '--value', name]).out.trim();
  return pid && pid !== '0' ? pid : null;
}

/** The release that an agent runs where that is not the one that Kitchen brought last: its person went back from that one. */
export function wentBackTo(caller: Pick<Caller, 'keep'>, work: string): string | undefined {
  const runs = current(work);
  return runs !== null && applied(caller.keep)?.host.version !== runs ? runs : undefined;
}
/** What an update would bring, in the person's words. */
export function whatIsNew(from: TemplateDeclaration, to: TemplateDeclaration, back?: string): string[] {
  const version = (template: TemplateDeclaration) => isNpmHost(template.pins.host) ? template.pins.host.version : '';
  const lines = back !== undefined && back !== version(to) ? ['Connectome ' + back + ' to ' + version(to) + (version(from) === version(to) ? ', the one that you went back from' : '')]
    : version(from) !== version(to) ? ['Connectome ' + version(from) + ' to ' + version(to)] : [];
  if (version(from) === version(to) && isNpmHost(from.pins.host) && isNpmHost(to.pins.host) && from.pins.host.tree_sha256 !== to.pins.host.tree_sha256) lines.push('smaller packages that Connectome runs on');
  const names = Object.keys(to.connectors ?? {}).filter(name => from.connectors?.[name]?.commit !== to.connectors![name]!.commit);
  if (names.length) lines.push('newer connectors: ' + names.join(', '));
  if (!lines.length && from.pins.connectors?.tree_sha256 !== to.pins.connectors?.tree_sha256) lines.push('smaller packages that its connectors run on');
  if (from.agent.recipe.sha256 !== to.agent.recipe.sha256) lines.push('how the agent is set up');
  if (to.install?.tools && !from.install?.tools) lines.push('what the agent may use is in categories, and every single tool can be turned off: connectome configure');
  return lines;
}
