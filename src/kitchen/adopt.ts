/**
 * `connectome adopt`: a new agent goes on with the conversation of an older one, whose memory was of another kind (another
 * strategy's), over a memory that the older agent filled beforehand.
 *
 * The older agent and its folder are only read, and stay the way back. What is taken: the store of its active session,
 * whole, and the commits it made on a copy of the new agent's own memory (`git clone`), as a fast-forward. The Host
 * then begins its account at the end of that conversation by itself (its memory's first start).
 *
 * Everything is looked at and the conversation copied and compared before the new agent is stopped. From the record
 * (adopt.json) on, a run that is cut is finished by the same command, and `start` waits for it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { realHost } from '../io/host.js';
import { lockFd } from '../io/platform.js';
import { isStopped } from '../io/unit-state.js';
import { adoptRecord, recordFile, refuse, type AdoptRecord } from './adopt-record.js';
import { checkRecipe, lockKitchen, requireExistingState, resolveCaller, runOp, unitState, type Caller, type Context, type Outcome } from './ops.js';
import { isObj, type Obj } from './recipe.js';
import { remove } from './retire.js';
import { pageErrors } from './okfy-init.js';
import { git, occupied, stateTargets, writePrivate } from './state.js';
import { parseJson } from './yaml.js';

export interface AdoptArgs { data: string; memory: string; }

const SESSION = /^[A-Za-z0-9_-]+$/u;
/** Where the copy is made and where the new agent's own conversation goes, both in its DATA_DIR: renames stay on one disk. */
const STAGE = '.adopt', ASIDE = '.before-adopt', PARTS = ['sessions', 'sessions.json'];
const json = (file: string, what: string): Obj => {
  try {
    const value = parseJson(fs.readFileSync(file, 'utf8'), { numbers: 'finite' });
    if (isObj(value)) return value;
  } catch { /* said below */ }
  return refuse(what);
};

/** The older agent's folder: its session, its name and what of it the new agent does not have. */
function oldAgent(data: string, ctx: Context, agent: Obj, modules: Obj) {
  const own = [ctx.decl.paths.data_dir, ctx.decl.paths.root, ctx.decl.paths.state];
  if (own.some(each => (each + '/').startsWith(data + '/') || (data + '/').startsWith(each + '/'))) refuse(data + ' is the new agent\'s own folder; --data names the old agent\'s');
  const index = json(path.join(data, 'sessions.json'), data + ' is not the data folder of a Connectome agent: it has no readable sessions.json');
  const session = index.activeSessionId, sessions = index.sessions;
  if (typeof session !== 'string' || !SESSION.test(session) || !isObj(sessions) || !isObj(sessions[session]) || (sessions[session] as Obj).pendingCreation !== undefined)
    return refuse(data + '/sessions.json names no session that has run');
  const store = path.join(data, 'sessions', session);
  if (!fs.lstatSync(store, { throwIfNoEntry: false })?.isDirectory() || !occupied(path.join(store, 'MANIFEST'))) refuse('the old agent\'s conversation is not there: ' + store);
  // What the Host saved of the recipe it runs.
  const recipe = json(path.join(data, '.recipe.json'), data + ' has no readable .recipe.json, which says what the old agent is called');
  const before = isObj(recipe.agent) ? recipe.agent : {};
  const kind = (each: Obj) => String(isObj(each.strategy) ? each.strategy.type : undefined);
  // A strategy that is another one with something beside it (`<it>-<more>`) keeps the same memory.
  const same = (one: string, other: string) => one === other || one.startsWith(other + '-') || other.startsWith(one + '-');
  if (same(kind(before), kind(agent))) refuse('the old agent has the same kind of memory already: its conversation belongs with its own memory. Update it, or restore both from its backup');
  const name = typeof before.name === 'string' && before.name ? before.name : 'agent';
  if (name !== agent.name) {
    const setting = ctx.decl.agent.bindings?.find(each => each.at === '/agent/name')?.value.replace(/^parameters\./u, '');
    refuse('the old agent is called ' + JSON.stringify(name) + ' in its conversation and the new one ' + JSON.stringify(agent.name) + ': it would not know its own messages. ' +
      (setting ? 'Write ' + setting + ': ' + JSON.stringify(name) + ' under settings in the agent.yaml of the new one, and run this again' : 'The template of the new agent has no setting for that name'));
  }
  const left = Object.entries(isObj(recipe.modules) ? recipe.modules : {})
    .filter(([key, value]) => value !== false && value !== null && (modules[key] === false || modules[key] === undefined)).map(([key]) => key);
  return { session, store, meta: sessions[session] as Obj, modules: left,
    files: fs.readdirSync(data).filter(leaf => leaf !== 'sessions' && leaf !== 'sessions.json' && leaf !== '.recipe.json').sort() };
}

/** The new agent's memory, and the commits the filled copy has on top of it. */
function filledMemory(ctx: Context, memory: string) {
  const targets = stateTargets(ctx.decl).filter(target => target.kind === 'git');
  if (targets.length !== 1) return refuse('the new agent has no memory of its own to go on with');
  const target = targets[0]!, run = (at: string, ...args: string[]) => git(ctx.decl.tools.git, ['-C', at, ...args]);
  const value = (at: string, what: string, ...args: string[]): string => {
    const done = run(at, ...args);
    return done.status === 0 ? done.stdout.trim() : refuse(what);
  };
  const settled = (at: string, whose: string) => {
    if (value(at, at + ' is not a Git repository', '--no-optional-locks', 'status', '--porcelain=v1', '--untracked-files=all') !== '')
      refuse(whose + ' has changes that are not committed: ' + at + '. Commit them there and run this again');
    return value(at, at + ' has no commit', 'rev-parse', '--verify', 'HEAD^{commit}');
  };
  if (!fs.lstatSync(path.join(memory, '.git'), { throwIfNoEntry: false })?.isDirectory()) refuse('--memory names no Git repository of its own: ' + memory);
  if (run(target.path, 'rev-parse', '--verify', '--quiet', 'refs/okfy/epoch').status === 0)
    refuse('the new agent has reviewed a conversation of its own into its memory. Install another agent for the old one\'s conversation');
  const from = settled(target.path, 'the new agent\'s memory'), to = settled(memory, 'the filled memory');
  if (from !== to && run(memory, 'merge-base', '--is-ancestor', from, to).status !== 0)
    refuse('the filled memory does not go on from the new agent\'s own, ' + target.path + '. It has to be a git clone of it; if the new agent wrote since, git pull there');
  if (from === to) refuse('the filled memory holds nothing that the new agent does not have. The old agent fills it first, and commits');
  // With a page that stays as installed, the folder it is in: a new page beside it would be one of them.
  const folders = target.frozen.map(each => path.dirname(each) === '.' ? each : path.dirname(each));
  const fixed = !folders.length ? '' : value(memory, 'the filled memory cannot be read', 'diff', '--no-renames', '--name-only', from, to, '--', ...folders);
  if (fixed) refuse('the filled memory changes what stays as installed: ' + fixed.split('\n').join(', '));
  const rows = value(memory, 'the filled memory cannot be read', 'diff', '--no-renames', '--raw', from, to).split('\n').map(row => row.split(/[ \t]/u));
  const odd = rows.filter(row => ['120000', '160000'].includes(row[1]!)).map(row => row.at(-1));
  if (odd.length) refuse('the filled memory holds links: ' + odd.join(', '));
  const wrong = pageErrors(target.key, target.init?.okfy, memory, ctx.host ?? realHost) ?? [];
  if (wrong.length) refuse('OKFy finds ' + wrong.length + ' page(s) of the filled memory wrong: ' + wrong.slice(0, 20).join('; '));
  return { pack: target.path, from, to, pages: rows.length, run };
}

interface Copied { files: number; bytes: number; }
/** The store, file by file, each compared by its SHA-256 as it now stands on the new agent's disk. */
function copyStore(from: string, to: string, count: Copied): void {
  const info = fs.lstatSync(from);
  if (info.isDirectory()) {
    fs.mkdirSync(to, { mode: 0o700 });
    for (const leaf of fs.readdirSync(from).sort()) copyStore(path.join(from, leaf), path.join(to, leaf), count);
  } else if (info.isFile()) {
    const buffer = Buffer.alloc(1 << 20);
    const digest = (file: string, also?: number) => {
      const hash = createHash('sha256'), fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try {
        for (let n; (n = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0;) {
          hash.update(buffer.subarray(0, n));
          if (also !== undefined) for (let at = 0; at < n;) at += fs.writeSync(also, buffer, at, n - at);
        }
      } finally { fs.closeSync(fd); }
      return hash.digest('hex');
    };
    const out = fs.openSync(to, 'wx', 0o600);
    let read: string;
    try { read = digest(from, out); fs.fsyncSync(out); } finally { fs.closeSync(out); }
    const now = fs.lstatSync(from);
    if (digest(to) !== read || now.size !== info.size || now.mtimeMs !== info.mtimeMs || now.ino !== info.ino) refuse('the copy of ' + from + ' is not the same as the original');
    count.files++;
    count.bytes += info.size;
  } else refuse('the old agent\'s conversation holds a link or a special file: ' + from);
  if (info.isDirectory()) syncDirectory(to);
}
function syncDirectory(dir: string): void { const fd = fs.openSync(dir, fs.constants.O_RDONLY); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } }
const sizeOf = (at: string): number => { const info = fs.lstatSync(at); return info.isDirectory() ? fs.readdirSync(at).reduce((sum, leaf) => sum + sizeOf(path.join(at, leaf)), 0) : info.size; };

export async function adopt(caller: Caller, given: AdoptArgs): Promise<Outcome> {
  const ctx = resolveCaller(caller), { decl, keep } = ctx, dataDir = decl.paths.data_dir;
  requireExistingState(ctx);
  const real = (file: string, flag: string) => { try { return fs.realpathSync(file); } catch { return refuse(flag + ' names a folder that is not there: ' + file); } };
  const data = real(given.data, '--data'), memory = real(given.memory, '--memory');
  const recipe = parseJson(checkRecipe(decl).bytes.toString('utf8'), { numbers: 'finite' }) as Obj;
  const agent = isObj(recipe.agent) ? recipe.agent : {}, modules = isObj(recipe.modules) ? recipe.modules : {};
  const known = adoptRecord(keep);
  if (known && (known.data !== data || known.memory !== memory))
    refuse('this agent ' + (known.state === 'copied' ? 'is being given' : 'goes on with') + ' the conversation of ' + known.data + ' and the memory of ' + known.memory + ' already');
  // Taken over, but the run was cut before the start, or the start failed: only that is left.
  const begin = async (done: Record<string, unknown>): Promise<Outcome> => {
    const started = await runOp('start', ctx);
    return started.status === 0 ? { status: 0, core: { changed: true, ...done, start: started.core } }
      : { status: started.status, core: { ...started.core, ...done, changed: true, msg: 'the memory and the conversation are taken over, and the agent did not start: ' + String(started.core['msg']) } };
  };
  if (known?.state === 'adopted') return occupied(path.join(decl.paths.unit_dir, ctx.unit)) && !isStopped(unitState(ctx)) ? { status: 0, core: { changed: false, ...view(known) } } : begin(view(known));

  let record = known, carried: Record<string, unknown> = {};
  if (!record) {
    const old = oldAgent(data, ctx, agent, modules), filled = filledMemory(ctx, memory);
    // The agent is built as its settings say now (its name above all) before anything is taken over.
    const built = await runOp('prepare', ctx);
    if (built.status !== 0) return built;
    const fd = lockKitchen(ctx), lock = fs.openSync(path.join(old.store, 'LOCK'), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      // The store's own lock, held while a Host has it open; held here, no Host opens it during the copy.
      if (lockFd(lock, false) === 'held') refuse('the old agent is still running. Stop it, and keep it from starting by itself (systemctl --user disable --now <its service>), then run this again. Two agents must not answer in the same places');
      const bytes = sizeOf(old.store), room = fs.statfsSync(dataDir), free = room.bavail * room.bsize;
      if (free < bytes * 1.05) refuse('the old agent\'s conversation takes ' + bytes + ' bytes and the disk of ' + dataDir + ' has ' + free + ' free');
      const stage = path.join(dataDir, STAGE), count: Copied = { files: 0, bytes: 0 };
      fs.rmSync(stage, { recursive: true, force: true });
      fs.mkdirSync(path.join(stage, 'sessions'), { recursive: true, mode: 0o700 });
      copyStore(old.store, path.join(stage, 'sessions', old.session), count);
      writePrivate(path.join(stage, 'sessions.json'), JSON.stringify({ version: 1, activeSessionId: old.session, sessions: { [old.session]: old.meta } }, null, 2) + '\n');
      syncDirectory(path.join(stage, 'sessions'));
      syncDirectory(stage);
      record = { schema: 'connectome.kitchen-adopt/v1', state: 'copied', data, memory, session: old.session, from: filled.from, to: filled.to };
      carried = { copied: count, pages: filled.pages, not_carried: { modules: old.modules, files: old.files } };
    } finally { fs.closeSync(lock); fs.closeSync(fd); }
  }

  // The new agent had nothing to say yet: its service ends, and what it has of a conversation is set aside.
  if (occupied(path.join(decl.paths.unit_dir, ctx.unit))) {
    const stopped = remove(caller);
    if (stopped.status !== 0) return { ...stopped, core: { ...stopped.core, msg: 'the new agent could not be stopped, and nothing of it was changed: ' + String(stopped.core['msg']) } };
    ctx.changes.push('stopped ' + ctx.unit);
  }
  const fd = lockKitchen(ctx);
  try {
    const { pack, from, to, run } = known ? { ...resume(ctx, known) } : filledMemory(ctx, memory);
    if (from !== record.from || to !== record.to) refuse('a memory changed meanwhile. Run this again');
    if (!known) { writePrivate(recordFile(keep), JSON.stringify(record) + '\n', 'wx'); syncDirectory(keep); }
    // Memory first: a conversation is never there without the memory that was made for it.
    if (run(pack, 'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', memory, 'HEAD').status !== 0 || run(pack, 'reset', '--hard', '--quiet', to).status !== 0)
      refuse('the filled memory could not be taken over. Run this again');
    ctx.changes.push('memory ' + pack + ' at ' + to);
    const stage = path.join(dataDir, STAGE), aside = path.join(dataDir, ASIDE);
    fs.mkdirSync(aside, { recursive: true, mode: 0o700 });
    for (const part of PARTS) {
      const live = path.join(dataDir, part);
      if (!occupied(path.join(stage, part))) continue; // renamed by the run that was cut
      if (occupied(live)) fs.renameSync(live, path.join(aside, part));
      fs.renameSync(path.join(stage, part), live);
    }
    fs.rmSync(stage, { recursive: true, force: true });
    if (!fs.readdirSync(aside).length) fs.rmdirSync(aside);
    syncDirectory(dataDir);
    ctx.changes.push('conversation ' + path.join(dataDir, 'sessions', record.session));
    record = { ...record, state: 'adopted' };
    const next = recordFile(keep) + '.new';
    fs.rmSync(next, { force: true });
    writePrivate(next, JSON.stringify(record) + '\n', 'wx');
    fs.renameSync(next, recordFile(keep));
    syncDirectory(keep);
  } finally { fs.closeSync(fd); }
  const done = { ...view(record), ...carried, ...(occupied(path.join(dataDir, ASIDE)) ? { set_aside: path.join(dataDir, ASIDE) } : {}) };
  return begin(done);
}

const view = ({ data, memory, session, to }: AdoptRecord) => ({ adopted: { data, memory, session, memory_commit: to } });

/** The rest of a run that was cut after its record: the new memory is at the commit it had, or already at the filled one. */
function resume(ctx: Context, { from, to }: AdoptRecord) {
  const pack = stateTargets(ctx.decl).find(target => target.kind === 'git')!.path;
  const run = (at: string, ...args: string[]) => git(ctx.decl.tools.git, ['-C', at, ...args]);
  // Nothing else writes here: the service is stopped and Kitchen's lock held.
  fs.rmSync(path.join(pack, '.git', 'index.lock'), { force: true });
  const head = run(pack, 'rev-parse', '--verify', 'HEAD^{commit}').stdout.trim();
  if (head !== from && head !== to) refuse('the new agent\'s memory is at ' + head + ', which is neither what it had nor what it takes over');
  return { pack, from, to, run };
}
