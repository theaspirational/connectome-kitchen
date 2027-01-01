/**
 * An agent whose Host looks after itself (src/kitchen/host-agent.ts), where that Host is a build of the template's own that no
 * registry has: `pins.host.packed`. Its release comes whole in the template's archive, laid out as npm lays one out, and under a
 * version of its own, so the Host's own setup, switch, way back and doctor take it as any other. What it has beside the other form:
 *
 *   ~/connectome/NAME/memory                    a memory with a Git history of its own, made here once and copied with every switch
 *                     connectome-host/recipes/  a recipe for each release: the program and its settings go over, and back, in one go
 *                     connectome-host/own-code/ its own builds, where it may change its program
 *                     system/…/programs/bun-…   its own copy of Bun, which macOS knows it by
 *
 * Its connectors are the shared packages of /opt/connectome. Before anything is stopped, the new release checks the new settings
 * over the conversation as it is (`host_admission` of the template's plugin).
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { provisionAgentClis, resolveAgentClis } from './agent-cli.js';
import { rejoinBackup, renewBackups } from './backup.js';
import { isPackedHost, offersCodexLogin, type Declaration } from './decl.js';
import { KitchenError } from './errors.js';
import { applied, bringDown, bringUp, call, command, current, environmentFor, host, interruption, journal, keepAfterLogout, keyFile, list, logOf, own, PACKAGE, PENDING, put, read, recipeOf,
  recordOf, restore, rootOf, running, said, serviceOf, SwitchError, switchTo, takeBack, workOf, write, type Applied, type ApplyOptions, type Before, type Files } from './host-agent.js';
import { digestFd, openObject } from './inputs.js';
import { ensureKeep, lockKitchen, packedAdmission, packedInputs, packedState, type Context, type Outcome } from './ops.js';
import { copyBun, hostRecipe } from './prebuilt.js';
import { isObj } from './recipe.js';
import { memoryPlaces } from './session-memory.js';
import { occupied } from './state.js';
import { treeDigest, unpack } from './store.js';
import { systemBunPath } from './system-tools.js';
import { agentCommand, homely, typed } from './typed.js';
import { fdPath } from '../io/platform.js';

const parts = (version: string): [number[], string, number] => { const [, core, name = '', build] = /^(\d+\.\d+\.\d+)(?:-([a-z]+)\.(\d+))?$/u.exec(version) ?? [undefined, '0.0.0']; return [core!.split('.').map(Number), name, Number(build ?? 0)]; };
/** Which of two releases is the newer one: 1.2.3-memory.9 comes before 1.2.3-memory.10, and both before 1.2.3. */
export function isNewer(a: string, b: string): boolean {
  const [x, xs, xn] = parts(a), [y, ys, yn] = parts(b), at = x.findIndex((each, i) => each !== y[i]);
  return at >= 0 ? x[at]! > y[at]! : xs !== ys ? xs === '' || (ys !== '' && xs > ys) : xn > yn;
}

const appOf = (work: string, version: string) => path.join(rootOf(work), 'releases', version, PACKAGE);

/** The release of the template, checked, at `to`. */
async function unpackRelease(ctx: Context, to: string): Promise<void> {
  const pin = ctx.decl.pins.host;
  if (!isPackedHost(pin)) throw new Error('not a packed Host');
  const made = path.join(own(path.join(ctx.decl.paths.root, 'programs')), '.host.new');
  for (const each of [made, to]) fs.rmSync(each, { recursive: true, force: true });
  fs.mkdirSync(made, { mode: 0o755 });
  fs.chmodSync(made, 0o755);
  const fd = openObject(ctx.decl, { key: 'pins.host', ...pin }, ctx.uid);
  try {
    if (digestFd(fd, 1 << 30) !== pin.sha256) throw new KitchenError('E_INPUT_DIGEST', pin.input + ' is not the pinned one');
    await unpack(fdPath(fd), made);
  } finally { fs.closeSync(fd); }
  if (treeDigest(made) !== pin.tree_sha256 || !fs.lstatSync(path.join(made, PACKAGE, 'src/index.ts'), { throwIfNoEntry: false })?.isFile()) throw new KitchenError('E_INPUT_DIGEST', 'pins.host: not the pinned release');
  // Its files are on the disk before its name is: after a power cut, a name that is there is a whole release.
  call('/bin/sync', []);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.renameSync(made, to);
}

/** The folders of its memories: they are copied with its conversation at each switch, and go back with it. */
const memoriesOf = memoryPlaces;
/** What the Host puts aside inside a memory is no part of its history. */
function keepOut(memory: string): void {
  const file = path.join(memory, '.git/info/exclude'), line = '/.connectome-update/', text = read(file);
  if (!text.split('\n').includes(line)) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text + (text && !text.endsWith('\n') ? '\n' : '') + line + '\n'); }
}
/** The Host's setup, run from the release in `from`. Run again it changes the places of its state alone. */
function setup(ctx: Context, bun: string, from: string): void {
  const { decl } = ctx, places = memoriesOf(decl);
  places.forEach(keepOut);
  const done = call(bun, ['--no-env-file', path.join(from, PACKAGE, 'src/update/setup.ts'), '--root', rootOf(workOf(decl)), ...places.flatMap(each => ['--extra-state', each])], from, 180_000, { DATA_DIR: decl.paths.data_dir });
  if (done.status !== 0) throw new KitchenError('E_FAILED', 'the Host\'s own setup stopped: ' + said(done));
}
const placesKnown = (ctx: Context): boolean => {
  try { return JSON.stringify((JSON.parse(read(path.join(rootOf(workOf(ctx.decl)), 'install.json'))) as { extraState?: unknown }).extraState) === JSON.stringify(memoriesOf(ctx.decl)); } catch { return false; }
};

/** What the Host reads. `others`: the names in .env of the releases that stay for the way back, whose keys stay with them. `mine`: those of this release alone. */
function filesFor(ctx: Context, secrets: ReadonlyMap<string, string>, recipe: Buffer, app: string, codex: string | undefined, others: readonly string[]): Files & { mine: string[] } {
  const { decl } = ctx, work = workOf(decl), made = hostRecipe(decl, app, recipe), ownCode = isObj(made.modules) ? made.modules.ownCode : undefined;
  // Its .env has the keys of the release before too, and that one may have had another way to its model: the recipe says which is this one's.
  const credential = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_GATE_TOKEN', 'CODEX_GATE_TOKEN'].find(name => decl.agent.secrets?.includes(name)) ?? (offersCodexLogin(decl) ? 'login' : undefined);
  if (credential !== undefined && isObj(made.agent)) made.agent.credential = credential;
  const files = environmentFor(ctx, secrets, codex, [['CONNECTOME_UPDATE_CHECK', '0'],
    ...(isObj(ownCode) && ownCode.on === true ? [['CONNECTOME_OWN_CODE_COMMAND', '~/.local/bin/connectome code ' + path.basename(work)] as const] : [])]);
  const now = read(path.join(work, '.env')).split('\n'), before = [...new Set(others)].filter(name => !files.names.includes(name));
  const kept = now.filter(line => before.some(name => line.startsWith(name + '='))), [first, ...rest] = files.env.split('\n');
  return { ...files, recipe: JSON.stringify(made, null, 2) + '\n', env: [first, ...kept, ...rest].join('\n'), names: [...files.names, ...before], mine: files.names };
}

/** Brings the agent to its declaration: the first time, and at every change. What ran before runs again if it cannot be done. */
export async function applyPackedHost(ctx: Context, options: ApplyOptions): Promise<Outcome> {
  const { decl, changes, keep } = ctx, { ui } = options, work = workOf(decl), root = rootOf(work), pin = decl.pins.host;
  if (!isPackedHost(pin)) throw new Error('not a packed Host');
  const inputs = packedInputs(ctx), { version } = pin;
  ensureKeep(ctx);
  const lock = lockKitchen(ctx), unwatch = interruption.watch();
  const goOn = () => { if (interruption.seen()) throw new KitchenError('E_ABORTED', 'it was interrupted'); };
  const step = async <T>(words: string, run: () => T | Promise<T>): Promise<T> => {
    goOn();
    const done = ui.spinner(words);
    try { const value = await run(); done(true); return value; } catch (error) { done(false); throw error; }
  };
  try {
    options.unchanged();
    const store = own(path.join(decl.paths.root, 'programs')), releaseOf = (name: string) => path.join(root, 'releases', name), release = releaseOf(version), recipe = path.join(work, 'recipe.json'), pending = path.join(keep, PENDING);
    const there = current(work);
    let noted = applied(keep);
    if (there !== null && there !== version && isNewer(there, version)) throw new KitchenError('E_DECL', 'the agent has Connectome ' + there + ', and this release has the older ' + version + ', which does not read what the newer one writes. To go back to the one it had before: ' + typed(agentCommand('update', path.join(work, 'agent.yaml')) + ' back keep'));
    keepAfterLogout(changes);
    // An installation that was cut off after its agent had begun to answer: that agent has a conversation, and gets a way back as any.
    if (noted === null && there !== null && there !== version && occupied(command(work)) && host(ctx, ['doctor']).status === 0) {
      const env = parseEnv(read(path.join(work, '.env')));
      noted = { schema: 'connectome.host-agent/v1', host: { version: there, tree: treeDigest(releaseOf(there)) }, connectors: null, template: null,
        names: environmentFor(ctx, options.secrets, undefined, [['CONNECTOME_UPDATE_CHECK', '0']]).names.filter(name => name in env), bun: serviceBun(work, store) ?? systemBunPath(decl) };
      put(recordOf(keep), JSON.stringify(noted) + '\n');
    }

    // Everything that is new is brought first, beside what runs.
    const first = noted === null || there === null || !occupied(command(work)), same = there === version, fresh = path.join(store, 'host');
    let damaged = false;
    const bun = await step(same && !first ? 'Look at its programs' : 'Unpack Connectome ' + version, async () => {
      if (first) { if (!occupied(fresh) || treeDigest(fresh) !== pin.tree_sha256) await unpackRelease(ctx, fresh); }
      else if (!occupied(release) || treeDigest(release) !== pin.tree_sha256) { damaged = same; await unpackRelease(ctx, same ? fresh : release); changes.push('Host ' + version); }
      return copyBun(decl, store);
    });
    await step(first ? 'Make its memory and its folders' : 'Look at its memory', () => {
      packedState(ctx, inputs);
      for (const { folder } of decl.agent.bindings ?? []) if (folder) own(path.join(decl.paths.data_dir, folder));
    });
    const clis = await resolveAgentClis(decl, ctx.uid, keep, {});
    await provisionAgentClis(decl, clis, keep, ctx.uid, change => changes.push(change));
    const cutOff = takeBack(keep, work, store), codex = clis.codex?.path;
    // The release before this one stays for the way back: the one that runs now, or the one that stayed when this one came.
    const stays = first ? [] : same ? list(path.join(root, 'releases')).filter(name => /^\d/u.test(name) && name !== version && !name.endsWith('.tmp')) : [there];
    const namesOf = (name: string): string[] => noted?.releases?.[name] ?? noted?.names ?? [], others = stays.flatMap(namesOf);
    const make = () => filesFor(ctx, options.secrets, inputs.recipe.bytes, appOf(work, version), codex, others);
    /** Asked of the release that is to start, while the one that runs goes on. */
    const admit = (files: Files, file: string) => {
      const why = packedAdmission(ctx, inputs.plugin, { bun, app: appOf(work, version), recipe: file, cwd: work, env: parseEnv(files.env) as Record<string, string> });
      if (why !== null) throw new KitchenError('E_CHECK', why);
    };
    const record = (files: Files & { mine: string[] }): Applied => ({ schema: 'connectome.host-agent/v1', host: { version, tree: pin.tree_sha256 }, connectors: null, names: files.names, releases: Object.fromEntries([...stays.map(name => [name, namesOf(name)]), [version, files.mine]]), template: options.template, bun, ...(decl.settings && { settings: { ...decl.settings } }) });
    let files: ReturnType<typeof make>;
    if (first) {
      await step('Start it', () => {
        // The Host's setup finishes what an earlier run of it left undone, but keeps the release that it began with.
        if (there !== null && there !== version) { bringDown(work); fs.rmSync(root, { recursive: true, force: true }); }
        setup(ctx, bun, fresh);
        changes.push('its own installation of the Host ' + root);
        files = make();
        own(path.join(root, 'recipes'));
        put(recipeOf(work, version), files.recipe);
        write(work, files);
        admit(files, recipeOf(work, version));
        bringUp(ctx, bun);
        changes.push('service ' + serviceOf(work).file);
      });
      files = files!;
    } else {
      files = make();
      const old: Before = { packed: true, host: { version: there!, tree: same ? pin.tree_sha256 : noted!.host.tree }, recipe: read(recipeOf(work, there!)) || read(recipe), env: read(path.join(work, '.env')), names: [...new Set([...noted!.names, ...files.names])],
        keys: [...files.keys.keys()].map(name => [name, read(keyFile(work, name))]) };
      if (!same) await step('Go over to Connectome ' + version, async () => {
        put(recipeOf(work, version), files.recipe);
        const forget = () => { fs.rmSync(recipeOf(work, version), { force: true }); fs.rmSync(release, { recursive: true, force: true }); };
        try { admit(files, recipeOf(work, version)); goOn(); } catch (error) { forget(); throw error; }
        put(pending, JSON.stringify(old) + '\n');
        // The keys of both releases, whichever of the two runs. Each reads its own recipe.
        write(work, { ...files, recipe: old.recipe });
        try { await goOver(ctx, bun, version); } catch (error) {
          // While it is not known how the switch ended, nothing that it may need is taken away. The next run goes on from here.
          if (current(work) === version || !(error instanceof SwitchError) || !error.over) throw error;
          for (const each of memoriesOf(decl)) rejoinBackup(decl, each);
          restore(work, old);
          // Of the releases that it has, the Host offers the newest: one that did not come up is not to be it.
          forget();
          fs.rmSync(pending, { force: true });
          throw error;
        }
        put(recipe, files.recipe);
        changes.push('Host ' + there + ' to ' + version);
      });
      else {
        const now = { recipe: read(recipeOf(work, version)), env: read(path.join(work, '.env')) };
        if (damaged || cutOff || files.recipe !== now.recipe || files.env !== now.env || [...files.keys].some(([name, value]) => read(keyFile(work, name)) !== value) || !running(work, true) || !read(serviceOf(work).file).includes(bun) || !placesKnown(ctx))
          await step('Start it with what is new', async () => {
            const candidate = path.join(keep, 'recipe.json');
            put(candidate, files.recipe);
            try { if (!damaged) admit(files, candidate); goOn(); } finally { fs.rmSync(candidate, { force: true }); }
            put(pending, JSON.stringify(old) + '\n');
            try {
              if (damaged) { bringDown(work); fs.rmSync(release, { recursive: true, force: true }); fs.renameSync(fresh, release); }
              put(recipeOf(work, version), files.recipe);
              write(work, files);
              if (!placesKnown(ctx)) setup(ctx, bun, release);
              goOn();
              bringUp(ctx, bun);
              goOn();
            } catch (error) {
              const cut = interruption.seen();
              interruption.forget();
              // With the Bun that it ran on: it may be the newer one that it does not come up with.
              try { restore(work, old); put(recipeOf(work, version), old.recipe); bringUp(ctx); } catch { throw error; }
              fs.rmSync(pending, { force: true });
              throw new KitchenError('E_CHECK', cut ? 'it was interrupted, so the agent runs as before' : 'the agent did not come up with what is new, so it runs as before. ' + (error instanceof KitchenError ? error.detail : ''));
            }
            changes.push('its settings');
          });
      }
    }
    put(recordOf(keep), JSON.stringify(record(files)) + '\n');
    let unpublished: unknown;
    try { options.publish(); } catch (error) { unpublished = error; }
    fs.rmSync(pending, { force: true });
    // Kitchen's sign that an agent is installed at these paths.
    const sign = path.join(decl.paths.root, 'current');
    if (!occupied(sign)) fs.symlinkSync(path.join(root, 'current'), sign);
    // Keys that nothing reads any more, and programs that nothing runs.
    for (const name of list(path.join(work, 'secrets/connectors'))) if (!files.keys.has(name) && !files.env.includes(keyFile(work, name))) fs.rmSync(keyFile(work, name), { force: true });
    const program = path.relative(store, bun).split(path.sep)[0]!;
    for (const name of list(store)) if (name !== program) fs.rmSync(path.join(store, name), { recursive: true, force: true });
    for (const name of list(path.join(root, 'releases'))) if (/^\d/u.test(name) && name !== version && !stays.includes(name)) fs.rmSync(releaseOf(name), { recursive: true, force: true });
    for (const name of list(path.join(root, 'recipes'))) if (!occupied(releaseOf(name.replace(/\.json$/u, '')))) fs.rmSync(path.join(root, 'recipes', name), { force: true });
    for (const name of renewBackups(decl)) changes.push('backup schedule ' + name + ': the memories of other conversation branches go along');
    if (unpublished) throw new KitchenError('E_DECL', 'the agent runs with what is new, but its settings file was changed meanwhile and stays as it is: ' + homely(path.join(work, 'agent.yaml')) + '. Run the install command again to go through its settings');
    return { status: 0, core: { changed: changes.length > 0, changes, host: version } };
  } finally { unwatch(); fs.closeSync(lock); }
}

/** The copy of Bun that its service names, where that is one of its own. */
const serviceBun = (work: string, store: string): string | null => read(serviceOf(work).file).split(/[\s"<>]/u).find(word => word.startsWith(store + '/bun-') && occupied(word)) ?? null;

/** The Host's own switch. One that does not come up, or does not answer, cannot make it, so then its next start does. */
async function goOver(ctx: Context, bun: string, version: string): Promise<void> {
  const work = workOf(ctx.decl), from = current(work);
  let asleep = false;
  // A newer Bun first, under the Host that it has: a Host may need it.
  if (!placesKnown(ctx)) setup(ctx, bun, path.join(rootOf(work), 'releases', from!));
  if (!running(work, true) || !read(serviceOf(work).file).includes(bun)) try { bringUp(ctx, bun); } catch { asleep = true; }
  if (!asleep) try { return await switchTo(ctx, version); } catch (error) {
    if (interruption.seen() || current(work) !== from || !(error instanceof SwitchError) || error.over) throw error;
  }
  bringDown(work);
  const before = journal(work).length, asked = call(bun, ['--no-env-file', path.join(rootOf(work), 'start.js'), '--switch', version], work, 180_000, { DATA_DIR: ctx.decl.paths.data_dir });
  if (asked.status !== 0) { try { bringUp(ctx); } catch { /* as before */ } throw new SwitchError(true, 'E_UNIT', 'the agent did not go over to Connectome ' + version + ': ' + said(asked)); }
  let why = '';
  try { bringUp(ctx, bun); } catch (error) { why = error instanceof KitchenError ? '. ' + error.detail : ''; }
  if (current(work) === version) return;
  const failed = journal(work).slice(before).find(each => each.step === 'fallback' || each.outcome === 'refused' || each.outcome === 'failed');
  if (!failed) throw new SwitchError(false, 'E_UNIT', 'the agent\'s switch to Connectome ' + version + ' has not ended yet' + why + '. Look again with ' + typed('connectome doctor ' + path.basename(work)) + ', and run this command again to go on with it');
  if (!running(work, true)) try { bringUp(ctx); } catch { why += '. It is not running: ' + typed('connectome start ' + path.basename(work)) + ' tries again'; }
  throw new SwitchError(true, 'E_CHECK', 'Host ' + version + ' did not come up with this agent, so it has the one before, with its conversation as it was' + (failed.reason ? ': ' + failed.reason : '') + why + '. Its log says more: ' + logOf(work));
}
