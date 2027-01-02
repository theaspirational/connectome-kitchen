/**
 * The command connectome on Windows: makes an agent of the release's template, keeps it running, opens its chat, updates and removes it.
 * Run by the Bun beside it. The questions, the template's rules and the recipe are Kitchen's own; what Kitchen does through systemd,
 * launchd, owners and modes is done here in a plainer way, for Kitchen's engine is made of those.
 *
 * Everything is in one folder of the person's profile, which Windows keeps to them, SYSTEM and the administrators:
 *   connectome\<name>\       agent.yaml, conversation\, memory\, secrets\, system\
 *   connectome\.program\     bin\connectome.cmd, builds\<version>\, services\
 * Every agent stays on the version it was made with, its own Host included, until `connectome update <name>`: agent.yaml names it, and
 * that version's own program runs it. So agents of different versions live side by side.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { directSecretNames, fileSecretNames, madeSecretNames, offersCodexLogin, readTemplateDeclaration, resolveDeclarations, secretFiles, secretNames, secretValueRules,
  templateFor, validateInstanceDeclaration, webUi, type ResolvedDeclaration, type TemplateDeclaration } from '../kitchen/decl.js';
import { signInDocument, type ChatGptTokens } from '../kitchen/chatgpt-login.js';
import { KitchenError } from '../kitchen/errors.js';
import { collectSecrets, interview, type Installed, whatToChange } from '../kitchen/install.js';
import { WayBack } from '../kitchen/way-back.js';
import { signInToChatGpt, WayIn } from '../kitchen/way-in.js';
import { field, keptDigests, droppedSettings, setField, type Document } from '../kitchen/install-answers.js';
import { starterInstance } from '../kitchen/new.js';
import { openKitchenUI, type KitchenUI } from '../kitchen/prompt.js';
import { renderRecipe, type Obj } from '../kitchen/recipe.js';
import { SecretScrubber } from '../kitchen/secrets.js';
import { choosePort } from '../kitchen/web.js';

const BUILD = import.meta.dirname, PROGRAM = path.resolve(BUILD, '..', '..'), ROOT = path.dirname(PROGRAM), SELF = path.join(BUILD, 'connectome.mjs');
interface Build { version: string; from: string; release: string; commit: string; template_sha256: string; versions: Record<string, string> }
const build = JSON.parse(fs.readFileSync(path.join(BUILD, 'build.json'), 'utf8')) as Build;
const HOST = path.join(BUILD, 'host'), MEDIA = path.join(BUILD, 'media'), PYTHON = path.join(BUILD, 'python');
const flags = (at: string): string[] => ['--no-install', '--no-env-file', '--config=' + path.join(at, 'empty.toml')];
const BUN = flags(BUILD);
const system = (...names: string[]): string => path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', ...names);
const powershell = system('WindowsPowerShell', 'v1.0', 'powershell.exe');
const hostModule = (file: string): Promise<any> => import(pathToFileURL(path.join(HOST, file)).href);

/** What is used of Bun, which runs this. */
declare const Bun: { readonly version: string; which(name: string): string | null; sleepSync(ms: number): void; sleep(ms: number): Promise<void>; YAML: { parse(text: string): unknown } };

class Say extends Error {}
const out = (text: string): void => { process.stdout.write(text + '\n'); };
const reason = (error: unknown): string => error instanceof KitchenError ? error.detail : error instanceof Error ? error.message : String(error);

/** An antivirus or an editor has a file open for a moment, and Windows then refuses to rename or remove it. */
function whenFree<T>(call: () => T): T {
  for (let left = 50; ; left--) try { return call(); } catch (error) {
    if (!left || !['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    Bun.sleepSync(200);
  }
}
const rename = (from: string, to: string): void => whenFree(() => fs.renameSync(from, to));
/** Git's objects are read-only files, which Windows does not remove as they are. */
function removeAll(dir: string): void {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) if (entry.isFile() && !entry.isSymbolicLink()) try { fs.chmodSync(path.join(entry.parentPath, entry.name), 0o666); } catch { /* told below */ }
  whenFree(() => fs.rmSync(dir, { recursive: true, force: true }));
}
function writeWhole(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.new', text, { mode: 0o600 });
  rename(file + '.new', file);
}

/* ---- agents ---- */

// What Windows itself does not take as a folder's name is refused with the rest.
const NAME = /^[a-z][a-z0-9-]{0,30}$/u, DEVICE = /^(?:con|prn|aux|nul|com\d|lpt\d)$/u;
const folder = (name: string): string => path.join(ROOT, name);
const agents = (): string[] => fs.readdirSync(ROOT, { withFileTypes: true }).filter(e => e.isDirectory() && NAME.test(e.name) && fs.existsSync(path.join(ROOT, e.name, 'agent.yaml'))).map(e => e.name).sort();

function pick(name?: string): string {
  const all = agents();
  if (name !== undefined) {
    if (all.includes(name)) return name;
    throw new Say('There is no agent "' + name + '".' + (all.length ? ' Agents here: ' + all.join(', ') + '.' : ' Make one with: connectome install'));
  }
  if (all.length === 1) return all[0]!;
  throw new Say(all.length ? 'Which agent? Name one of: ' + all.join(', ') + '.' : 'There is no agent yet. Make one with: connectome install');
}

/** agent.yaml, as the person may have changed it. */
function settings(name: string, file = path.join(folder(name), 'agent.yaml')): Document {
  let doc: unknown;
  try { doc = Bun.YAML.parse(fs.readFileSync(file, 'utf8')); } catch (error) { throw new Say(file + ' cannot be read: ' + reason(error)); }
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) throw new Say(file + ' is not a list of settings.');
  const { version } = doc as Document;
  if (typeof version !== 'string' || !/^[\w.-]{1,60}$/u.test(version) || /^\.+$/u.test(version)) throw new Say(file + ': version is missing or is not one.');
  return doc as Document;
}
const KEPT = ['version', 'name', 'agent', 'settings', 'git'];
function save(name: string, doc: Document): void {
  const kept = Object.fromEntries(KEPT.flatMap(key => doc[key] === undefined ? [] : [[key, doc[key]]]));
  writeWhole(path.join(folder(name), 'agent.yaml'), JSON.stringify(kept, null, 2) + '\n');
}

/** Starts this command of the version that the agent is on, where that is another one. */
async function byItsOwn(name: string, verb: string): Promise<void> {
  const version = settings(name)['version'] as string;
  if (version === build.version) return;
  const its = path.join(PROGRAM, 'builds', version);
  if (!fs.existsSync(path.join(its, 'build.json'))) throw new Say(name + ' was made with version ' + version + ', which is not here any more. Move it to this one with: connectome update ' + name);
  process.on('SIGINT', () => {});
  const child = spawn(path.join(its, 'bun.exe'), [...flags(its), path.join(its, 'connectome.mjs'), verb, name], { stdio: 'inherit' });
  process.exit(await new Promise<number>((yes, no) => { child.once('error', no); child.once('exit', code => yes(code ?? 1)); }));
}

/* ---- what the template makes of it ---- */

const templateText = (): string => fs.readFileSync(path.join(MEDIA, 'template.yaml'), 'utf8');
/** Without the questions about the agent's own program: run.sh runs the program that it could change, and Windows has none. */
const unasked = <T extends Pick<TemplateDeclaration, 'install'>>(of: T): T =>
  of.install ? { ...of, install: { ...of.install, prompts: of.install.prompts.filter(each => !each.key.startsWith('settings.own_code')) } } : of;
function readTemplate(): TemplateDeclaration {
  const template = unasked(readTemplateDeclaration(templateText())), { variants } = template;
  return variants ? { ...template, variants: { ...variants, of: Object.fromEntries(Object.entries(variants.of).map(([kind, each]) => [kind, unasked(each)])) } } : template;
}
const reference = () => ({ source: 'bundle:main', commit: build.commit, sha256: build.template_sha256 });

/** The agent's declaration, by Kitchen's own rules. Those know POSIX paths only, so they are given such, and the real ones take their place. */
function resolve(doc: Document, template: TemplateDeclaration): ResolvedDeclaration {
  const name = doc['name'] as string, { version: _version, user: _user, home: _home, paths: _paths, inputs: _inputs, ...own } = doc;
  const usual = starterInstance(reference(), templateFor(doc['settings'] as Record<string, string> | undefined, template).state, name, 'agent', '/home/agent', '/home/agent/connectome/' + name);
  return resolveDeclarations(validateInstanceDeclaration({ ...usual, ...own } as never), template);
}

function recipe(name: string, doc: Document, template: TemplateDeclaration): Obj {
  const decl = resolve(doc, template), dir = folder(name), externals = decl.externals as Record<string, { command: string; script?: string }> | undefined;
  decl.paths.data_dir = path.join(dir, 'conversation');
  // With the letters that the folder has on the disk: the memory is known by its path.
  const memory = path.join(dir, 'memory');
  if (decl.paths.resources) for (const key of Object.keys(decl.paths.resources)) decl.paths.resources[key] = fs.existsSync(memory) ? fs.realpathSync.native(memory) : memory;
  const made = JSON.parse(fs.readFileSync(path.join(MEDIA, decl.agent.recipe.input), 'utf8')) as Obj;
  const telegram = path.join(BUILD, 'telegram', 'dist', 'src', 'index.js');
  if (externals?.['memory']) externals['memory'].command = path.join(PYTHON, 'Scripts', 'okfy-mcp.exe');
  if (externals?.['telegram']) Object.assign(externals['telegram'], { command: process.execPath, script: telegram });
  renderRecipe(made, decl as never);
  const servers = made['mcpServers'] as Record<string, Obj>, extensions = made['extensions'] as Record<string, Obj> | undefined;
  // Where a part came from is for the build alone: the Host takes it as it stands, as on Linux and macOS (prebuilt.ts).
  delete made['requirements'];
  for (const each of [...Object.values(servers), ...Object.values(extensions ?? {})]) delete each['source'];
  // Pages are UTF-8, whatever code page this Windows has.
  if (servers['memory']) servers['memory']['env'] = { PYTHONUTF8: '1' };
  if (servers['telegram']) Object.assign(servers['telegram'], { args: [...BUN, telegram], sourceMeta: { external: true } });
  // The release's Shell is a terminal of Linux and macOS. Here it is PowerShell, one command at a time.
  if (servers['shell']) servers['shell'] = { command: process.execPath, args: [...BUN, path.join(BUILD, 'powershell-server.mjs')], toolPrefix: 'powershell', sourceMeta: { external: true } };
  for (const extension of Object.values(extensions ?? {})) {
    extension['path'] = path.join(HOST, ...(extension['path'] as string).split('/'));
    const ordinary = (extension['config'] as Obj)['ordinaryConnectors'] as Obj | undefined;
    if (ordinary?.['shell']) ordinary['shell'] = { kind: 'open' };
  }
  return made;
}

/* ---- Git and the memory ---- */

/** git.exe, or nothing. The registry too: a Git that was installed just now is not on this window's PATH yet. */
function findGit(): string | undefined {
  const on = Bun.which('git.exe');
  if (on) return on;
  for (const key of ['HKCU\\Software\\GitForWindows', 'HKLM\\Software\\GitForWindows']) {
    const said = spawnSync(system('reg.exe'), ['query', key, '/v', 'InstallPath'], { encoding: 'utf8', windowsHide: true }).stdout ?? '';
    const dir = /InstallPath\s+REG_SZ\s+(.+?)\s*$/mu.exec(said)?.[1], file = dir && path.join(dir, 'cmd', 'git.exe');
    if (file && fs.existsSync(file)) return file;
  }
  return undefined;
}

/** The empty memory of a new agent: the template's first pages with their history, an identity of its own and its name. */
function makeMemory(at: string, doc: Document, template: TemplateDeclaration): void {
  const decl = resolve(doc, template), [, state] = Object.entries(decl.state ?? {}).find(([, each]) => each.kind === 'git') ?? [];
  if (!state || state.kind !== 'git') return;
  const git = findGit();
  if (!git) throw new Say('Its memory is a Git repository, and this computer has no Git. Install it from https://git-scm.com and run this again.');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/iu.test(key)));
  // Nothing of this account's own Git settings: no hook, no signing, and above all no other line ends.
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL', GIT_TERMINAL_PROMPT: '0', PYTHONUTF8: '1', PATH: path.dirname(git) + path.delimiter + (process.env['PATH'] ?? '') });
  const run = (...args: string[]): string => {
    const done = spawnSync(git, args, { env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    if (done.status !== 0) throw new Say('Its memory could not be made: git ' + args[args[0] === '-C' ? 2 : 0] + ' failed: ' + (done.stderr || String(done.error ?? done.status)).trim());
    return done.stdout.trim();
  };
  const seed = state.seed, within = (...args: string[]): string => run('-C', at, ...args);
  run('init', '--quiet', '--initial-branch=main', at);
  for (const [key, value] of Object.entries({ 'core.autocrlf': 'false', 'core.eol': 'lf', 'core.symlinks': 'false', 'core.longpaths': 'true', 'maintenance.autoDetach': 'false', 'gc.autoDetach': 'false', 'user.name': decl.git!.name, 'user.email': decl.git!.email })) within('config', '--local', key, value);
  within('fetch', '--quiet', '--no-tags', '--no-write-fetch-head', path.join(MEDIA, seed.input), '+refs/heads/*:refs/connectome-seed/*');
  within('checkout', '--quiet', '-B', 'main', seed.commit);
  for (const ref of within('for-each-ref', '--format=%(refname)', 'refs/connectome-seed').split(/\r?\n/u).filter(Boolean)) within('update-ref', '-d', ref);
  const minted = spawnSync(path.join(PYTHON, 'Scripts', 'okfy.exe'), ['migrate', 'seed-uid', at], { env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  if (minted.status !== 0 || !/"bundle_uid"/u.test(minted.stdout)) throw new Say('Its memory could not be made: OKFy ended with ' + minted.status + ': ' + (minted.stderr || String(minted.error ?? '')).trim().slice(0, 1000));
  const first = state.first_note;
  if (first) {
    const file = path.join(at, ...first.path.split('/')), called = decl.settings?.[first.parameter] ?? decl.parameters?.[first.parameter]?.default ?? '';
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, first.lines.map(line => line.replaceAll('{}', () => called) + '\n').join(''), { flag: 'wx' });
    within('add', '--', first.path);
    within('commit', '--quiet', '--no-verify', '-m', 'Add ' + first.path + ' from the installation\'s answers');
  }
  if (within('status', '--porcelain') !== '') throw new Say('Its memory could not be made: what was written is not what is committed.');
}

/* ---- keys ---- */

const keysFile = (name: string): string => path.join(folder(name), 'secrets', 'keys', 'keys.json');
const signIn = (name: string): string => path.join(folder(name), 'secrets', 'sign-in', 'codex');
function keys(name: string): Record<string, string> {
  try { return JSON.parse(fs.readFileSync(keysFile(name), 'utf8')) as Record<string, string>; } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new Say('The keys in ' + keysFile(name) + ' cannot be read: ' + reason(error));
  }
}
/** The keys that the agent needs: those that it has stay, those that are missing are asked for or made, and the rest goes. */
async function askKeys(decl: ResolvedDeclaration, have: Record<string, string>, ui: KitchenUI, scrubber: SecretScrubber): Promise<Record<string, string>> {
  const needed = secretNames(decl), missing = needed.filter(name => have[name] === undefined), made: Record<string, string> = {};
  for (const name of needed) if (have[name] !== undefined) made[name] = have[name];
  if (missing.length) {
    if (missing.some(name => !madeSecretNames(decl).includes(name))) ui.section('The keys of its connectors');
    const given = await collectSecrets(path.join(PROGRAM, 'none'), 0, missing, { scrubber, ui, multiline: fileSecretNames(decl), made: madeSecretNames(decl), rules: secretValueRules(decl), former: () => new Map(Object.entries(have)) }, true);
    if ('content' in given) Object.assign(made, JSON.parse(given.content) as Record<string, string>);
  }
  return made;
}
/** Keeps the tokens where the Host reads them. */
const keepSignIn = (name: string, tokens: ChatGptTokens): void => writeWhole(path.join(signIn(name), 'auth.json'), JSON.stringify(signInDocument(tokens), null, 2) + '\n');
/** In the person's own browser. The address holds no password. */
const openPage = (url: string): void => { if (!process.env['CONNECTOME_NO_BROWSER']) spawn(system('rundll32.exe'), ['url.dll,FileProtocolHandler', url], { stdio: 'ignore', detached: true }).once('error', () => {}).unref(); };

/* ---- the service: src/cli/windows-service.ts of the Host ---- */

interface Unit { name: string; file: string }
const unit = (name: string): Unit => ({ name: 'connectome-' + name, file: path.join(PROGRAM, 'services', name + '.json') });
const logOf = (name: string): string => path.join(folder(name), 'system', 'host.log');
const service = (): Promise<any> => hostModule('src/cli/windows-service.ts');
/** As the Host itself names it, and the chat wants it: with the letters that the folder has on the disk. */
const dataDir = (name: string): string => fs.realpathSync.native(path.join(folder(name), 'conversation'));

/** Has the service run the agent as its settings say, from this sign-in on, and waits until the agent answers. */
async function start(name: string, patience = 180_000): Promise<number> {
  const dir = folder(name), doc = settings(name), file = path.join(dir, 'system', 'recipe.json'), { installWindowsUnit, windowsHostPid, windowsUnitState } = await service();
  const folders = (resolve(doc, readTemplate()).agent.bindings ?? []).flatMap(each => each.folder ? [path.join('conversation', each.folder)] : []);
  for (const sub of ['conversation', 'system', ...folders]) fs.mkdirSync(path.join(dir, sub), { recursive: true });
  writeWhole(file, JSON.stringify(recipe(name, doc, readTemplate()), null, 2) + '\n');
  const before = fs.statSync(logOf(name), { throwIfNoEntry: false })?.size ?? 0;
  await installWindowsUnit({ unit: unit(name), bun: process.execPath, entry: SELF, recipe: file, work: dataDir(name), dataDir: dataDir(name), log: logOf(name) }, () => {});
  const { openSocket } = await hostModule('src/cli/host-socket.ts');
  for (const until = Date.now() + patience; Date.now() < until; await Bun.sleep(500)) {
    const pid = await windowsHostPid(unit(name)) as number | null;
    const host = pid === null ? null : await openSocket(path.join(dataDir(name), 'ipc.sock'), 2000).catch(() => null);
    if (host && !('reason' in host)) { const ours = host.ready.pid === pid; host.close(); if (ours) { writeWhole(path.join(dir, 'system', 'running.yaml'), JSON.stringify(doc, null, 2) + '\n'); return pid!; } }
    const state = await windowsUnitState(unit(name));
    if (!('unasked' in state) && state.state === 'not running') break; // it ended in order, so it is not started again
    if ((fs.readFileSync(logOf(name)).subarray(before).toString('utf8').match(/\[service\] The host ended/gu) ?? []).length >= 4) break; // about ten seconds of trying
  }
  const said = fs.readFileSync(logOf(name)).subarray(before).toString('utf8').trim().split(/\r?\n/u).slice(-15).join('\n');
  throw new Say(name + ' does not come up. The end of ' + logOf(name) + ':\n' + said);
}
const stop = async (name: string): Promise<void> => { await (await service()).removeWindowsUnit(unit(name)); };
const running = async (name: string): Promise<number | null> => await (await service()).windowsHostPid(unit(name)) as number | null;

/** The Host's own process: the supervisor starts this command with the recipe, and it becomes the Host, which has to be this very process. */
async function run(file: string, rest: string[]): Promise<void> {
  const name = path.basename(path.dirname(path.dirname(file))), decl = resolve(settings(name), readTemplate()), have = keys(name);
  // The person's own environment without what would send this agent elsewhere or give it another key.
  for (const key of Object.keys(process.env)) if (/^(?:ANTHROPIC|OPENAI|OPENROUTER|CODEX|CLAUDE|BUN|GIT|PYTHON)(?:_|$)|^(?:MODEL|NODE_OPTIONS|PYTHON\w+)$/iu.test(key)) delete process.env[key];
  for (const key of directSecretNames(decl)) if (have[key] !== undefined) process.env[key] = have[key];
  for (const { secret, env } of secretFiles(decl)) {
    const at = path.join(folder(name), 'secrets', 'keys', env + '.txt');
    writeWhole(at, have[secret] ?? '');
    process.env[env] = at;
  }
  if (offersCodexLogin(decl)) process.env['CODEX_HOME'] = signIn(name);
  // A connector of an agent that was ended, not stopped, left this. The supervisor runs one Host at a time, so it is nobody's now.
  fs.rmSync(path.join(folder(name), 'conversation', 'telegram-state.json.lock'), { recursive: true, force: true });
  const git = findGit();
  process.env['PATH'] = [...(git ? [path.dirname(git)] : []), process.env['PATH'] ?? ''].join(path.delimiter);
  process.env['PYTHONUTF8'] = '1';
  const entry = path.join(HOST, 'src', 'index.ts');
  process.argv = [process.execPath, entry, file, ...rest];
  await import(pathToFileURL(entry).href);
}

/* ---- a new agent, or other settings for one ---- */

const installed: Installed = {
  stands: doc => fs.existsSync(path.join(folder(String(doc['name'])), 'system', 'running.yaml')),
  setting: (doc, setting) => { try { return field(settings('', path.join(folder(String(doc['name'])), 'system', 'running.yaml')), 'settings.' + setting) as string | undefined; } catch { return undefined; } },
  taken: (_home, name, own) => DEVICE.test(name) || (folder(name) !== own && fs.existsSync(folder(name))),
};

async function install(given: string | undefined, shown: KitchenUI, scrubber: SecretScrubber): Promise<void> {
  const way = new WayBack(shown), { ui } = way, wayIn = new WayIn(ui, () => way.live(), scrubber, openPage);
  if (!ui.interview) throw new Say('The questions need a terminal. Run connectome install in a window of its own.');
  const all = agents(), ask = ui.interview, template = readTemplate(), git = findGit(), at = (who: string) => folder(who);
  // Nothing is made or changed until everything is answered, so a person can go back to any of the questions.
  const { old, was, called, doc, decl, have, next } = await way.through(async () => {
    let old: string | undefined;
    if (given !== undefined) { if (all.includes(given)) old = given; else if (!NAME.test(given) || DEVICE.test(given) || fs.existsSync(folder(given))) throw new Say(given + ': use up to 31 small Latin letters, digits and hyphens, from a letter, and a name that is free.'); }
    else if (all.length) {
      const other = 'A new agent beside ' + (all.length > 1 ? 'them' : 'it'), choices = [...all.map(name => name + ': change its settings'), other];
      const picked = await ask.select('What do you want to set up?', choices, choices[0]);
      if (picked == null) throw new Say('Nothing was changed.');
      old = picked === other ? undefined : all[choices.indexOf(picked)];
    }
    if (old) await byItsOwn(old, 'install');
    const was = old ? settings(old) : undefined, name = old ?? given ?? 'agent';
    const base = { ...starterInstance(reference(), template.state, name, '', path.dirname(ROOT), at(name)), ...was } as unknown as Document;
    // Bundle Memory is a Git repository. Without Git the one way to remember that needs none is left.
    const kinds = template.variants, plain = kinds && Object.entries(kinds.of).find(([, each]) => !Object.values(each.state ?? {}).some(state => state.kind === 'git'))?.[0];
    const narrowed = !old && !git && kinds && plain !== undefined;
    if (narrowed) {
      (ui.warning ?? ui.note)('This computer has no Git, and Bundle Memory, the memory of notes, is a Git repository. So this agent remembers by summaries alone. To choose, press Ctrl+C, install Git from https://git-scm.com and run connectome install again. An agent keeps the memory that it was made with.');
      setField(base, 'settings.' + kinds.setting, plain);
    }
    const scope = old ? await whatToChange(ask, template, false) : {};
    ui.section(old ? scope.only ? 'What ' + old + ' may use' : 'Change ' + old : 'A new agent');
    const chosen = narrowed ? templateFor({ [kinds.setting]: plain }, template) : template;
    const asked = narrowed && chosen.install ? { ...chosen, install: { ...chosen.install, prompts: chosen.install.prompts.filter(each => each.key !== 'settings.' + kinds.setting) } } : chosen;
    return await way.through(async () => {
      const first = way.asked, answers = await interview(structuredClone(base), asked, !old, { answers: null, ...scope }, { ui, connect: route => wayIn.ask(route, new Map(Object.entries(old ? keys(old) : {})), old !== undefined && fs.existsSync(path.join(signIn(old), 'auth.json'))) }, [], old && at(old), installed);
      if (narrowed) setField(answers, 'settings.' + kinds.setting, plain);
      const called = given ?? answers['name'] as string, doc: Document = { ...answers, name: called, version: build.version };
      await choosePort(doc, templateFor(doc['settings'] as Record<string, string>, template), old && path.join(at(old), 'agent.yaml'));
      const decl = resolve(doc, template);
      const have = old ? keys(old) : {}, next = await askKeys(decl, { ...have, ...Object.fromEntries(wayIn.keys) }, ui, scrubber);
      ui.success('That is all there is to answer');
      ui.section('Look through your answers');
      await way.review(first, old ? 'Yes, change it so' : 'Yes, set it up');
      return { old, was, called, doc, decl, have, next };
    });
  });
  way.end();
  const dir = at(called);
  ui.success(Object.keys(next).length ? 'Kept in ' + keysFile(called) + ', which only your account can read' : 'Ready');

  ui.section(old ? 'Start it with its new settings' : 'Make it and start it');
  if (!old) {
    // Made beside and renamed: a folder with agent.yaml is always a whole agent.
    const scratch = path.join(ROOT, '.new-' + process.pid), done = ui.spinner('Make its folder' + (decl.state ? ' and its empty memory' : ''));
    try {
      fs.mkdirSync(path.join(scratch, 'conversation'), { recursive: true });
      if (decl.state) makeMemory(path.join(scratch, 'memory'), doc, template);
      rename(scratch, dir);
      done(true);
    } catch (error) { done(false); throw error; } finally { removeAll(scratch); }
  }
  writeWhole(keysFile(called), JSON.stringify(next) + '\n');
  save(called, doc);
  if (offersCodexLogin(decl)) {
    if (wayIn.signedIn) keepSignIn(called, wayIn.signedIn);
    else if (!fs.existsSync(path.join(signIn(called), 'auth.json'))) { keepSignIn(called, await signInToChatGpt(ui, openPage)); ui.success('Signed in to ChatGPT'); }
  }
  const wait = ui.spinner('Start it, and have Windows start it whenever you sign in');
  try { await start(called); wait(true); } catch (error) {
    wait(false);
    if (was && old) {
      save(old, was); writeWhole(keysFile(old), JSON.stringify(have) + '\n');
      try { await start(old); } catch { throw error; }
      throw new Say(reason(error) + '\nIt has its settings of before again, and runs with them.');
    }
    throw new Say(reason(error) + '\nWhat was made of it stays in ' + dir + '. Try again with: connectome start ' + called + '\nOr delete it with: connectome delete ' + called);
  }
  const title = decl.settings?.['display_name'] ?? called;
  ui.success(title + ' is running');
  if (webUi(decl as never)) try { await showWeb(called, ui); } catch (error) { ui.note('Its Web UI is not there: ' + reason(error) + ' Everything else is done.'); }
  for (const [what, how] of [['Talk to it:', 'chat'], ['Stop it (what it remembers stays):', 'stop'], ...(webUi(decl as never) ? [['Open its Web UI, and see the login and password again:', 'web']] : []), ['Change what it may use, and its settings:', 'configure']]) { ui.plain(''); ui.plain(what!); ui.plain('  connectome ' + how + ' ' + called); }
  ui.plain(''); ui.plain(title + ' lives in one folder, ' + dir + ':');
  for (const [part, what] of [['conversation', 'what you and it have said'], ...(decl.state ? [['memory', 'what it remembers: notes with a Git history, for you to read too']] : []), ['agent.yaml', 'its settings'], ['secrets', 'the keys and sign-ins for its model']]) ui.plain('  ' + part!.padEnd(14) + what);
  ui.plain('');
  if (await ask.confirm('Talk to ' + title + ' now?', true)) { fs.writeFileSync(NEXT, called); process.exit(CHAT); } // this process holds the terminal's input, so connectome.cmd opens the chat after it
}
/** What connectome.cmd hears as "open the chat now", and the agent whose chat it is. */
const CHAT = 87, NEXT = path.join(PROGRAM, 'next-chat');

/* ---- the rest ---- */

async function chat(name: string): Promise<void> {
  await byItsOwn(name, 'chat');
  let pid = await running(name);
  if (pid === null) { out('Starting ' + name + '...'); pid = await start(name); }
  process.on('SIGINT', () => {});
  const child = spawn(process.execPath, [...BUN, path.join(HOST, 'src', 'attach.ts'), String(pid)], { stdio: 'inherit', env: { ...process.env, DATA_DIR: dataDir(name) } });
  const code = await new Promise<number>((yes, no) => { child.once('error', no); child.once('exit', status => yes(status ?? 1)); });
  if (code !== 0) throw new Say('The chat ended with ' + code + '. The agent\'s log: ' + logOf(name));
  out((await running(name)) === null ? name + ' is stopped. Start it again with: connectome start ' + name : name + ' goes on running. Come back with: connectome chat ' + name);
}

async function showWeb(name: string, ui: KitchenUI): Promise<void> {
  const page = webUi(resolve(settings(name), readTemplate()) as never);
  if (!page) throw new Say('The Web UI of ' + name + ' is off. To turn it on: connectome configure ' + name);
  const address = 'http://' + (page.host === '0.0.0.0' ? '127.0.0.1' : page.host) + ':' + page.port + '/', password = keys(name)[page.secret] ?? '';
  const headers = { authorization: 'Basic ' + Buffer.from(page.username + ':' + password).toString('base64') };
  let status: number | undefined;
  for (const until = Date.now() + 60_000; Date.now() < until && status === undefined; await Bun.sleep(500)) status = (await fetch(address, { headers, redirect: 'manual' }).catch(() => undefined))?.status;
  if (status !== 200) throw new Say((status === undefined ? 'Nothing answers at ' + address : address + ' answered with ' + status + ', so another program may have that port') + '. The agent\'s log: ' + logOf(name) + '.');
  ui.section('Its Web UI');
  ui.credentials?.([['Address', address], ['User name', page.username], ['Password', password]]);
  openPage(address);
}

/** Starts the Host once with a stand-in model. It also has Windows look through the new files now and not at the first chat. */
async function check(): Promise<void> {
  const dir = path.join(PROGRAM, '.check-' + process.pid); fs.mkdirSync(dir, { recursive: true });
  try {
    readTemplate();
    const memory = spawnSync(path.join(PYTHON, 'Scripts', 'okfy.exe'), ['--help'], { encoding: 'utf8', windowsHide: true, env: { ...process.env, PYTHONUTF8: '1' } });
    if (memory.status !== 0) throw new Say('The memory tool does not start here (' + memory.status + '): ' + (memory.stderr || String(memory.error ?? '')).slice(-2000));
    const file = path.join(dir, 'recipe.json'), marker = 'connectome-check';
    fs.writeFileSync(file, JSON.stringify({ name: 'Check', agent: { name: 'check', provider: 'mock', systemPrompt: 'Check.', mock: { echoMode: false, defaultResponse: marker } }, modules: { subagents: false, lessons: false, retrieval: false, wake: false, workspace: false, webui: false } }));
    const child = spawn(process.execPath, [...BUN, path.join(HOST, 'src', 'index.ts'), file, '--no-tui'], { cwd: dir, env: { ...process.env, DATA_DIR: path.join(dir, 'data') }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let text = ''; for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (d: string) => { text += d; });
    child.stdin.on('error', () => {}); child.stdin.end('hello\n');
    const timer = setTimeout(() => child.kill(), 240_000), code = await new Promise(r => { child.once('error', () => r(-1)); child.once('close', r); }); clearTimeout(timer);
    if (code !== 0 || !text.includes(marker)) throw new Say('The Host does not start here (' + code + '):\n' + text.slice(-2000));
  } finally { removeAll(dir); }
}

/* ---- versions ---- */

const MOVED = ['conversation', 'memory', 'agent.yaml'];
/** Stops the agent and puts its conversation, memory and settings of now into `to`. Its private memories of other conversations lie beside memory. */
const own = (name: string): string[] => fs.readdirSync(folder(name)).filter(each => MOVED.includes(each) || each.startsWith('memory-'));
function copy(from: string, to: string, what: string[]): void {
  removeAll(to); fs.mkdirSync(to, { recursive: true });
  for (const each of what) fs.cpSync(path.join(from, each), path.join(to, each), { recursive: true });
}
/** Gives the agent what `from` holds, in place of what it has, which goes to `aside`. */
function put(name: string, from: string, aside: string): void {
  removeAll(aside); fs.mkdirSync(aside, { recursive: true });
  for (const each of own(name)) rename(path.join(folder(name), each), path.join(aside, each));
  for (const each of fs.readdirSync(from)) fs.cpSync(path.join(from, each), path.join(folder(name), each), { recursive: true });
}

/** Moves one agent to this version. What it has is copied first: a newer Host may write what an older one cannot read. If it does not come up, it is as it was. */
async function move(name: string): Promise<void> {
  const before = settings(name), dir = folder(name), version = before['version'] as string;
  if (version === build.version) return out(name + ' is on ' + build.version + ' already. For a newer release, run its installer.');
  const kept = path.join(dir, 'system', 'before-' + build.version), old = path.join(PROGRAM, 'builds', version);
  // Its memory was made by the template of before, so the digests are those of then.
  const then = path.join(old, 'media', 'template.yaml'), was = fs.existsSync(then) ? readTemplateDeclaration(fs.readFileSync(then, 'utf8')).parameters : undefined;
  const mine = before['settings'] as Record<string, string> | undefined;
  const digests = keptDigests(mine ?? {}, was, readTemplate().parameters), gone = droppedSettings({ layer: mine ?? {}, parameters: was }, readTemplate().parameters);
  const next = { ...before, version: build.version, ...((digests.length > 0 || gone.length > 0) && { settings: { ...Object.fromEntries(Object.entries(mine ?? {}).filter(([key]) => !gone.includes(key))), ...Object.fromEntries(digests) } }) };
  resolve(next, readTemplate()); // what the new version does not take is told before anything stops
  out('Moving ' + name + ' from ' + version + ' to ' + build.version + '. What it has is copied first...');
  const ran = (await running(name)) !== null;
  await stop(name);
  copy(dir, kept, own(name));
  try {
    save(name, next);
    await start(name);
    if (!ran) await stop(name);
  } catch (error) {
    await stop(name).catch(() => {});
    put(name, kept, path.join(dir, 'system', 'failed-' + build.version));
    const back = spawnSync(path.join(old, 'bun.exe'), [...flags(old), path.join(old, 'connectome.mjs'), 'start', name], { stdio: 'ignore' });
    throw new Say(reason(error) + '\n' + name + (back.status === 0 ? ' runs on ' + version + ' again, with everything as it was.' : ' has version ' + version + ' again, with everything as it was, and does not run. Start it with: connectome start ' + name));
  }
  out(name + ' is on ' + build.version + (ran ? ' and runs' : '') + '. To go back to ' + version + ' as it was: connectome back ' + name);
}

/** The way back to the version before the last move, with the conversation and the memory of then. Those of now are kept beside. */
async function back(name: string): Promise<void> {
  const version = settings(name)['version'] as string, kept = path.join(folder(name), 'system', 'before-' + version);
  if (!fs.existsSync(path.join(kept, 'agent.yaml'))) throw new Say('There is no copy of ' + name + ' from before ' + version + '.');
  const to = settings(name, path.join(kept, 'agent.yaml'))['version'] as string, its = path.join(PROGRAM, 'builds', to), aside = path.join(folder(name), 'system', 'after-' + version);
  if (!fs.existsSync(path.join(its, 'build.json'))) throw new Say('Version ' + to + ' is not here any more.');
  out('This puts ' + name + ' back on ' + to + ' as it was before the update. What it was told and what it learned since then goes to ' + aside + '.');
  if (!await yesNo('Go back?')) throw new Say('Nothing was changed.');
  await stop(name);
  put(name, kept, aside);
  rename(kept, kept.replace('before-', 'used-'));
  await byItsOwn(name, 'start');
}

async function yesNo(question: string): Promise<boolean> {
  const ui = openKitchenUI(new SecretScrubber(), false);
  if (!ui.interview) throw new Say('This needs a terminal.');
  try { return await ui.interview.confirm(question); } finally { ui.interview.close(); }
}

async function remove(name: string | undefined): Promise<void> {
  if (name === undefined) throw new Say('Name the agent to delete: connectome delete <name>');
  pick(name);
  const dir = folder(name);
  if (fs.lstatSync(dir).isSymbolicLink()) throw new Say(dir + ' is a link. Remove it yourself.');
  out('This deletes ' + dir + ' for good: its conversation, its memory, its files and its keys.');
  const ui = openKitchenUI(new SecretScrubber(), false);
  if (!ui.interview) throw new Say('This needs a terminal.');
  const typed = await ui.interview.text('Type its name to delete it'); ui.interview.close();
  if (typed !== name) throw new Say('Nothing was deleted.');
  await stop(name);
  removeAll(dir);
  out(name + ' is deleted.');
}

async function uninstall(): Promise<void> {
  if (path.basename(PROGRAM) !== '.program' || !fs.existsSync(path.join(PROGRAM, 'bin', 'connectome.cmd'))) throw new Say(PROGRAM + ' is not an installation of connectome.');
  const all = agents();
  out('This removes the program from ' + PROGRAM + ' and from your PATH.' + (all.length ? ' Your agents stop, and their folders stay in ' + ROOT + ': ' + all.join(', ') + '.' : ''));
  if (!await yesNo('Remove it?')) throw new Say('Nothing was removed.');
  for (const name of all) await stop(name);
  const quoted = (text: string) => "'" + text.replaceAll("'", "''") + "'";
  const script = "$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true); $p = [string]$k.GetValue('Path', '', 'DoNotExpandEnvironmentNames');"
    + "$q = (($p -split ';') | Where-Object { $_ -and $_ -ne " + quoted(path.join(PROGRAM, 'bin')) + " }) -join ';'; if ($q -ne $p) { $k.SetValue('Path', $q, 'ExpandString') }; $k.Close();"
    + "[Environment]::SetEnvironmentVariable('CONNECTOME_REFRESH', $null, 'User')";
  if (spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { stdio: 'ignore', windowsHide: true }).status !== 0) throw new Say('Your PATH could not be changed. Nothing was removed.');
  out('Removed. New windows no longer know the command connectome.');
  // Windows does not delete a program that runs: connectome.cmd, which started this one, does it after.
  process.exit(88);
}

async function list(): Promise<void> {
  const { windowsUnitState, startsAtSignIn } = await service(), rows: string[] = [];
  for (const name of agents()) {
    const doc = settings(name), state = await windowsUnitState(unit(name)), asked = startsAtSignIn(unit(name)) as string;
    rows.push([name, 'unasked' in state ? state.unasked : state.state, String(field(doc, 'agent.model') ?? ''), doc['version'],
      ...(asked === 'off' ? ['turned off under Startup apps of Windows, so it does not start when you sign in'] : [])].join('   '));
  }
  out(rows.join('\n') || 'No agents yet. Make one with: connectome install');
}

const HELP = `connectome: agents on this computer. ${build.version}

  connectome install [name]    make an agent, or change the settings of one
  connectome configure [name]  change what it may use, down to every single tool, and its settings
  connectome chat [name]       talk to it; /detach or closing the window leaves it running
  connectome start [name]      run it, now and whenever you sign in to Windows
  connectome stop [name]       stop it; what it remembers stays
  connectome web [name]        its page in your browser, with the login and password
  connectome login [name]      sign in to ChatGPT again
  connectome list              the agents here, and whether they run
  connectome update [name]     move an agent to this version, with a copy of what it has
  connectome back [name]       go back to the version and the copy from before that
  connectome delete <name>     delete an agent with its conversation and memory
  connectome uninstall         remove the program, not the agents
  connectome version

With one agent its name can be left out. Everything is in ${ROOT}`;

async function main([verb = 'help', ...rest]: string[]): Promise<void> {
  if (verb === '--supervise') return (await hostModule('src/cli/windows-supervisor.ts')).supervise(rest[0] ?? '');
  if (path.isAbsolute(verb)) return run(verb, rest);
  if (rest.length > 1 || rest.some(word => word.startsWith('-'))) throw new Say('Too many words. See: connectome help');
  const [name] = rest, scrubber = new SecretScrubber(), withUi = async (act: (ui: KitchenUI) => Promise<void>) => { const ui = openKitchenUI(scrubber, false); try { await act(ui); } finally { ui.interview?.close(); } };
  switch (verb) {
    case 'install': case 'new': return withUi(ui => install(name, ui, scrubber));
    case 'configure': case 'setup': { const one = pick(name); return withUi(ui => install(one, ui, scrubber)); }
    case 'chat': return chat(pick(name));
    case '--chat': { const next = fs.readFileSync(NEXT, 'utf8'); fs.rmSync(NEXT); return chat(pick(next)); }
    case 'start': { const one = pick(name); await byItsOwn(one, 'start'); await start(one); return out(one + ' runs.'); }
    case 'stop': { const one = pick(name); await stop(one); return out(one + ' is stopped, and does not start when you sign in. Start it with: connectome start ' + one); }
    case 'web': { const one = pick(name); await byItsOwn(one, 'web'); return withUi(ui => showWeb(one, ui)); }
    case 'login': { const one = pick(name); if (!offersCodexLogin(resolve(settings(one), readTemplate()))) throw new Say(one + ' does not use ChatGPT.'); return withUi(async ui => { keepSignIn(one, await signInToChatGpt(ui, openPage)); ui.success('Signed in to ChatGPT'); }); }
    case 'list': case 'status': return list();
    case 'update': return move(pick(name));
    case 'back': return back(pick(name));
    case 'delete': return remove(name);
    case 'uninstall': return uninstall();
    case 'version': case '--version': return out(build.version + ' (' + build.release + ', Host ' + build.versions['host'] + ', OKFy ' + build.versions['okfy'] + ', Bun ' + Bun.version + ')');
    case 'check': return check();
    case 'help': case '--help': case '-h': return out(HELP);
    default: throw new Say('There is no "connectome ' + verb + '" on Windows. See: connectome help');
  }
}
if (import.meta.main) {
  const serves = process.argv[2] === '--supervise' || path.isAbsolute(process.argv[2] ?? '');
  main(process.argv.slice(2)).then(() => { if (!serves) process.exit(0); }, error => {
    process.stderr.write((error instanceof Say ? error.message : error instanceof KitchenError ? error.detail : error?.stack ?? String(error)) + '\n');
    process.exit(1);
  });
}
