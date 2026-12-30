/** The only writer of the shared store. Never execute a downloaded input. */
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { realHost } from '../io/host.js';
import { ASSEMBLY_LIMIT, assemblePackage } from './assemble.js';
import { isGitHost, isPrebuilt, readTemplateDeclaration, resolveDeclarations } from './decl.js';
import { ensureHostRepository } from './host-git.js';
import type { Declaration } from './decl.js';
import { CLI_ARCHIVE_LIMIT } from './cli-pins.js';
import { download, INPUT_LIMIT, systemTransport } from './download.js';
import type { Transport } from './download.js';
import { KitchenError } from './errors.js';
import { digestFd, inputPath, openObject, pinnedInputs, readBoundedFd, TEMPLATE_LIMIT, templateView } from './inputs.js';
import type { Pin } from './inputs.js';
import { existingObservation, observationBody, publishObservation } from './observation.js';
import { declarationFailure, ensureKeep, gitUsage, validatePinnedRecipe } from './ops.js';
import type { Caller, Outcome } from './ops.js';
import { sha256 } from './recipe.js';
import { profileOf, RECIPE_LIMIT } from './release.js';
import { renameNoReplace, requireAncestors } from './state.js';
import { installed, sharedPackages, sharedReceipt } from './shared-store.js';
import { openTemplateGit } from './template-git.js';
import type { Blob, TemplateGitSeams } from './template-git.js';

export interface FetchFacts {
  scratch_not_owned: string[];
  template: ReturnType<typeof templateView> | null;
  receiptPath?: string;
}
export interface FetchSeams extends TemplateGitSeams {
  transport?: Transport;
  step?(step: 'F4' | 'F5' | 'F6' | 'F7' | 'before-object' | 'after-object' | 'before-store' | 'F8', paths: {
    store: string; working: string; temporary?: string;
  }): void | Promise<void>;
}
type Source = { bytes: Buffer } | { blob: Blob } | { url: string } | { staged: true } | { cache: string } | { assembly: Blob; sha256: string };

interface FetchOptions {
  bundle?: string | undefined;
  checkout?: { git: Awaited<ReturnType<typeof openTemplateGit>>; entry: Blob; manifest: Buffer };
  /** Update preflight only. Writes no live store, provenance, or deployment metadata. */
  preview?: { store: string; transitionOnly: boolean };
}
interface Item { pin: Pin; inputs: Set<string>; limit: number; recipe: boolean; source?: Source; decl?: Declaration; }
interface Identity { dev: bigint; ino: bigint; }
type Stats = fs.BigIntStats;
const hex = /^[0-9a-f]{64}$/u, name = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const noFollow = fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;
const nonce = () => randomBytes(16).toString('hex');
const code = (error: unknown) => (error as NodeJS.ErrnoException)?.code;
const storeError = (why: string) => new KitchenError('E_INPUT_STORE', why);
const digestError = (item: Item, reason = 'has the wrong bytes or object form') =>
  new KitchenError('E_INPUT_DIGEST', item.pin.key + ' (' + item.pin.input + ') ' + reason);
const stat = (file: string) => fs.lstatSync(file, { bigint: true });
const maybeStat = (file: string) => { try { return stat(file); } catch (error) { if (code(error) === 'ENOENT') return null; throw error; } };
const same = (a: Identity | null, b: Identity) => a?.dev === b.dev && a.ino === b.ino;
const mode = (info: Stats) => Number(info.mode & 0o7777n);
const dirOk = (info: Stats, uid: number) => info.isDirectory() && Number(info.uid) === uid && (mode(info) & 0o022) === 0;
const fileOk = (info: Stats, uid: number) => info.isFile() && Number(info.uid) === uid && info.nlink === 1n;
const objectsAt = (dir: string) => path.join(dir, 'objects');
const indexAt = (dir: string) => path.join(dir, 'SHA256SUMS');
const asStore = (dir: string) => ({ inputs: { dir } });
const syncDirectory = (dir: string) => {
  const fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | noFollow);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
};

function ancestors(store: string, uid: number): [string, Stats][] {
  try {
    requireAncestors(store, uid, realHost);
    fs.mkdirSync(path.dirname(store), { recursive: true, mode: 0o700 });
    const rows: [string, Stats][] = [];
    for (let parent = path.dirname(store);; parent = path.dirname(parent)) {
      rows.unshift([parent, stat(parent)]);
      if (parent === path.dirname(parent)) return rows;
    }
  } catch { throw new KitchenError('E_DECL', 'inputs.dir needs canonical ancestors of this account that nobody else can write to'); }
}
function checkAncestors(rows: [string, Stats][], uid: number): void {
  for (const [dir, before] of rows) {
    const now = maybeStat(dir);
    if (!now || !same(now, before) || !dirOk(now, Number(now.uid) === 0 ? 0 : uid))
      throw storeError('an ancestor of inputs.dir was replaced');
  }
}
function treeFiles(dir: string, uid: number, visit: (file: string, info: Stats) => void): void {
  for (const leaf of fs.readdirSync(dir)) {
    const file = path.join(dir, leaf), info = stat(file);
    visit(file, info);
    if (info.isDirectory()) {
      if (!dirOk(info, uid)) throw storeError('unsafe directory in the input store');
      treeFiles(file, uid, visit);
    }
  }
}
/** F1 and the locked recheck. Unknown top-level entries are not part of the store's layout. */
function layout(store: string, uid: number): string[] {
  const root = stat(store);
  if (!dirOk(root, uid)) throw storeError('inputs.dir is not a real directory of this account');
  const lines: string[] = [];
  for (const leaf of ['objects', 'staged', '.tmp', '.lock', 'SHA256SUMS']) {
    const full = path.join(store, leaf), info = maybeStat(full);
    if (!info) continue;
    if (leaf === '.lock' || leaf === 'SHA256SUMS') {
      if (!fileOk(info, uid) || (leaf === '.lock' ? mode(info) !== 0o600 : (mode(info) & 0o022) !== 0))
        throw storeError(leaf + ' is not a safe regular file of this account');
    } else if (!dirOk(info, uid)) throw storeError(leaf + ' is not a real directory of this account');
    if (leaf === 'objects') for (const digest of fs.readdirSync(full)) {
      const dir = path.join(full, digest);
      if (!hex.test(digest) || !dirOk(stat(dir), uid)) throw storeError('objects/ contains an unsafe digest directory');
      for (const base of fs.readdirSync(dir)) {
        const object = stat(path.join(dir, base));
        if (!name.test(base) || !fileOk(object, uid)) throw storeError('objects/ contains an unsafe object');
        lines.push(digest + '  objects/' + digest + '/' + base);
      }
    }
    if (leaf === 'staged') treeFiles(full, uid, (_file, child) => {
      if (!child.isDirectory() && !fileOk(child, uid)) throw storeError('staged/ contains an unsafe entry');
    });
  }
  return lines;
}

class Scratch {
  private readonly made = new Map<string, { info: Stats; directory: boolean }>();
  constructor(private readonly left: Set<string>) {}
  mkdir(file: string): Stats {
    fs.mkdirSync(file, { mode: 0o700 });
    const info = stat(file);
    this.made.set(file, { info, directory: true });
    return info;
  }
  open(file: string): { fd: number; info: Stats } {
    const fd = fs.openSync(file, fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_EXCL | noFollow, 0o600);
    try {
      const info = fs.fstatSync(fd, { bigint: true });
      this.made.set(file, { info, directory: false });
      return { fd, info };
    } catch (error) { fs.closeSync(fd); throw error; }
  }
  moved(from: string, to?: string): void {
    const entry = this.made.get(from);
    this.made.delete(from);
    if (to && entry) this.made.set(to, entry);
  }
  get empty(): boolean { return this.made.size === 0; }
  forget(): void { this.made.clear(); }
  abandon(): void {
    for (const file of this.made.keys()) this.left.add(file);
    this.forget();
  }
  checkTree(root: string, uid: number): void {
    let count = 1; // check() already checked the root inode
    treeFiles(root, uid, (file, info) => {
      const entry = this.made.get(file);
      if (!entry || !same(info, entry.info) || (entry.directory ? !dirOk(info, uid) : !fileOk(info, uid)))
        throw storeError('the private store contains an unowned or replaced entry');
      count++;
    });
    if (this.made.size !== count) throw storeError('an entry of the private store disappeared');
  }
  clean(): void {
    // Parents are recorded first, except for leaf renames (which never move a parent).
    // Don't walk through any parent that is not the one this run created.
    const check = (file: string): boolean => {
      const own = this.made.get(file);
      return (file === path.dirname(file) || check(path.dirname(file))) &&
        (!own || same(maybeStat(file), own.info));
    };
    for (const [file, entry] of [...this.made].reverse()) {
      try {
        if (!check(path.dirname(file))) { this.left.add(file); continue; }
        const current = maybeStat(file);
        if (!current) continue;
        if (!same(current, entry.info)) { this.left.add(file); continue; }
        if (entry.directory) fs.rmdirSync(file); else fs.unlinkSync(file);
      } catch { this.left.add(file); }
    }
    this.forget();
  }
}
/** Called only under the published store's flock, using lstat before any descent. */
function recover(file: string, uid: number): void {
  const info = stat(file);
  if (Number(info.uid) !== uid) throw storeError('foreign entry in .tmp');
  if (info.isDirectory()) {
    for (const leaf of fs.readdirSync(file)) recover(path.join(file, leaf), uid);
    fs.rmdirSync(file);
  } else fs.unlinkSync(file);
}

function openStaged(store: string, item: Item, uid: number): number | null {
  const file = path.join(store, 'staged', item.pin.input);
  let fd: number | undefined;
  try {
    const parents: string[] = [];
    for (let dir = path.dirname(file); dir !== store; dir = path.dirname(dir)) parents.unshift(dir);
    for (const dir of parents) if (!dirOk(stat(dir), uid)) throw storeError('a staged input parent is not a real directory of this account');
    fd = fs.openSync(file, fs.constants.O_RDONLY | noFollow);
    if (!fileOk(fs.fstatSync(fd, { bigint: true }), uid)) throw storeError('a staged input is not a regular file of this account');
    return fd;
  } catch (error) {
    if (fd !== undefined) fs.closeSync(fd);
    if (code(error) === 'ENOENT') return null;
    throw error;
  }
}

function verifyFd(fd: number, item: Item, role: boolean): void {
  if (fs.fstatSync(fd).size > item.limit) throw digestError(item, 'exceeds the size limit');
  // Opaque input (including a cache hit): just a streaming digest. Only a recipe is retained,
  // and its parser sees exactly the bytes just hashed, without opening the path again.
  const recipe = role && item.recipe ? readBoundedFd(fd, RECIPE_LIMIT) : null;
  if ((recipe ? sha256(recipe) : digestFd(fd, item.limit)) !== item.pin.sha256) throw digestError(item);
  if (recipe) validatePinnedRecipe(recipe, item.decl);
}
function checkObject(store: string, item: Item, uid: number, role: boolean): boolean {
  let fd: number;
  try { fd = openObject(asStore(store), item.pin, uid); }
  catch (error) { if (code(error) === 'ENOENT') return false; throw digestError(item); }
  try { verifyFd(fd, item, role); }
  catch (error) { if (error instanceof KitchenError) throw error; throw digestError(item); }
  finally { fs.closeSync(fd); }
  return true;
}

function writeChunk(fd: number, chunk: Uint8Array): void {
  for (let written = 0; written < chunk.length;) written += fs.writeSync(fd, chunk, written, chunk.length - written);
}
async function stage(fd: number, scratch: string, item: Item, source: Source, store: string, uid: number,
  git: Awaited<ReturnType<typeof openTemplateGit>> | undefined, transport: Transport): Promise<void> {
  if ('bytes' in source) writeChunk(fd, source.bytes);
  else if ('assembly' in source) {
    const bytes = await git!.manifest(source.assembly);
    if (sha256(bytes) !== source.sha256) throw new KitchenError('E_INPUT_DIGEST', source.assembly.path + ' has the wrong bytes');
    await assemblePackage(bytes, scratch, transport, chunk => writeChunk(fd, chunk));
  } else if ('staged' in source || 'cache' in source) {
    const from = 'cache' in source ? openObject(asStore(source.cache), item.pin, uid) : openStaged(store, item, uid);
    if (from === null) throw new KitchenError('E_FETCH', item.pin.input + ': staged input disappeared');
    try {
      if (fs.fstatSync(from).size > item.limit) throw digestError(item, 'exceeds the size limit');
      const chunk = Buffer.alloc(1 << 16);
      for (let total = 0, count; (count = fs.readSync(from, chunk, 0, chunk.length, null)) !== 0;) {
        total += count;
        if (total > item.limit) throw digestError(item, 'exceeds the size limit');
        writeChunk(fd, chunk.subarray(0, count));
      }
    } finally { fs.closeSync(from); }
  } else {
    const chunks = 'url' in source ? download(source.url, item.pin.input, transport) : git!.stream(source.blob);
    let total = 0;
    for await (const chunk of chunks) {
      total += chunk.byteLength;
      if (total > item.limit) throw digestError(item, 'exceeds the size limit');
      writeChunk(fd, chunk);
    }
  }
  fs.fchmodSync(fd, item.pin.executable ? 0o500 : 0o400);
  fs.fsyncSync(fd);
  verifyFd(fd, item, true);
}

function writeIndex(file: string, bytes: Buffer, scratch: Scratch): Stats {
  const { fd, info } = scratch.open(file);
  try { writeChunk(fd, bytes); fs.fsyncSync(fd); return info; } finally { fs.closeSync(fd); }
}
function readIndex(file: string, limit: number, uid: number): Buffer | null {
  let fd: number;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | noFollow); }
  catch (error) { if (code(error) === 'ENOENT') return null; throw storeError('SHA256SUMS is not usable'); }
  try {
    const info = fs.fstatSync(fd, { bigint: true });
    if (!fileOk(info, uid) || (mode(info) & 0o022)) throw storeError('SHA256SUMS is not usable');
    // It is a derived index; an oversized old copy cannot equal the desired bytes.
    return info.size > BigInt(limit) ? null : readBoundedFd(fd, limit);
  } finally { fs.closeSync(fd); }
}

function privateMkdir(dir: string, uid: number): Stats {
  try { fs.mkdirSync(dir, { mode: 0o700 }); }
  catch (error) { if (code(error) !== 'EEXIST') throw error; }
  const info = stat(dir);
  if (!dirOk(info, uid)) throw storeError('not a real directory of this account: ' + dir);
  return info;
}

export async function fetchInputs(caller: Caller, facts: FetchFacts, reserveReceipt: () => string, seams: FetchSeams = {},
  { checkout, preview, bundle }: FetchOptions = {}): Promise<Outcome> {
  const { layer, uid, keep, changes } = caller, store = preview?.store ?? layer.inputs.dir;
  const prefix = '.' + path.basename(store) + '.kitchen-new-', parent = path.dirname(store);
  const leftovers = new Set(facts.scratch_not_owned);
  const listSiblings = () => {
    for (const leaf of fs.readdirSync(parent)) if (leaf.startsWith(prefix)) leftovers.add(path.join(parent, leaf));
  };
  const reference = 'extends' in layer ? layer.extends : null;
  facts.template = reference && templateView(reference, false);
  if (bundle && !reference) throw new KitchenError('E_DECL', '--bundle requires an instance declaration');
  let git: Awaited<ReturnType<typeof openTemplateGit>> | undefined;
  try {
    // F1: only validate and inventory. F2 resolves the remote tree, not the local cache.
    const parents = ancestors(store, uid);
    const initial = maybeStat(store);
    listSiblings();
    if (initial) layout(store, uid);

    let decl: Declaration, manifest: Buffer | undefined;
    const blobs = new Map<string, Blob>();
    if ('extends' in layer) {
      if (checkout && (checkout.git.commit !== layer.extends.commit || checkout.entry.path !== 'template.yaml'))
        throw new KitchenError('E_TEMPLATE', 'the private checkout does not match the candidate reference');
      git = checkout?.git ?? await openTemplateGit(layer.tools.git, layer.extends.source, layer.extends.commit, uid, seams, bundle);
      const entry = checkout?.entry ?? git.entry('template.yaml', TEMPLATE_LIMIT);
      blobs.set(entry.path, entry);
      manifest = checkout?.manifest ?? await git.manifest(entry);
      if (sha256(manifest) !== layer.extends.sha256) throw new KitchenError('E_TEMPLATE', 'template.yaml does not match extends.sha256');
      facts.template = templateView(layer.extends);
      try {
        decl = resolveDeclarations(layer, readTemplateDeclaration(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(manifest)));
      } catch (error) { declarationFailure(error, 'template: template.yaml is not UTF-8'); }
    } else decl = layer;

    // F3: deduplicate storage targets, but retain the strictest role and every missing name.
    const items = new Map<string, Item>(), missing: string[] = [];
    const inputs = pinnedInputs(decl).filter(pin => !preview?.transitionOnly || pin.key === 'plugin' || pin.key === 'agent.recipe');
    const packages = preview ? [] : sharedPackages(decl);
    const missingPackages = packages.filter(pkg => !installed(pkg.tree_sha256));
    // Keep template observations stable across installation, even on a hit that needs no archive bytes.
    if (git) for (const pkg of packages) if (!pkg.url || reference?.source.startsWith('bundle:')) blobs.set(pkg.input, git.entry(pkg.input, INPUT_LIMIT));
    inputs.push(...missingPackages);
    const pins = [...(reference ? [{ key: 'extends', input: 'template.yaml', sha256: reference.sha256 }] : []), ...inputs] as Pin[];
    for (const pin of pins) {
      let source: Source | undefined;
      const limit = pin.key === 'extends' ? TEMPLATE_LIMIT : pin.key === 'agent.recipe' ? RECIPE_LIMIT : pin.key.startsWith('agent_clis.') ? CLI_ARCHIVE_LIMIT : INPUT_LIMIT;
      const item: Item = { pin, inputs: new Set([pin.input]), limit, recipe: pin.key === 'agent.recipe', ...(pin.key === 'agent.recipe' && { decl }) };
      const assembly = pin.key === 'pins.host' && isPrebuilt(decl.pins.host) ? decl.pins.host.assembly : undefined;
      if (pin.key === 'extends') source = { bytes: manifest! };
      // The one input of a bundle that is not in it: the bundle has the list of its parts, and each of those has its own digest.
      else if (assembly && git) {
        const blob = git.entry(assembly.input, ASSEMBLY_LIMIT);
        blobs.set(assembly.input, blob);
        source = { assembly: blob, sha256: assembly.sha256 };
      }
      // A bundle is self-contained: even a pin with a registry URL must be a blob.
      else if (pin.url && !reference?.source.startsWith('bundle:')) source = { url: pin.url };
      else if (git) {
        const blob = blobs.get(pin.input) ?? git.entry(pin.input, limit);
        if (blob.size > limit) throw new KitchenError('E_TEMPLATE', pin.input + ': template blob exceeds the size limit for its role');
        blobs.set(pin.input, blob);
        source = { blob };
      } else if (initial) {
        const fd = openStaged(store, item, uid);
        if (fd !== null) { fs.closeSync(fd); source = { staged: true }; }
      }
      const file = inputPath(decl, pin), prior = items.get(file);
      if (prior) {
        if (pin.executable) prior.pin = { ...prior.pin, executable: true };
        prior.inputs.add(pin.input);
        prior.limit = Math.min(prior.limit, limit);
        prior.recipe ||= item.recipe;
        if (item.decl) prior.decl = item.decl;
        if (source && !prior.source) prior.source = source;
      } else items.set(file, { ...item, ...(source ? { source } : {}) });
    }
    checkAncestors(parents, uid);
    for (const [file, item] of items) if (!item.source && !maybeStat(file)) missing.push(...item.inputs);
    if (missing.length) throw new KitchenError('E_INPUT_MISSING', 'inputs have no source: ' + missing.join(', '), { missing });

    const observation = !preview && reference && observationBody(reference, blobs.values());
    if (observation) existingObservation(keep, observation, uid); // conflicts fail before staging

    // At most one retry, and only after losing the private-store rename.
    let current = initial;
    for (let attempt = 0; attempt < 2; attempt++) {
      const fresh = current === null, working = fresh ? path.join(parent, prefix + nonce()) : store;
      const view = { store, working };
      const own = new Scratch(leftovers);
      let lock: number | undefined, root: Stats, objects: Stats | undefined, tmp: Stats | undefined, lockInfo: Stats;
      const check = (dir = working) => {
        checkAncestors(parents, uid);
        const here = maybeStat(dir);
        if (!here || !dirOk(here, uid) || !same(here, root) || !same(maybeStat(path.join(dir, '.lock')), lockInfo) ||
          (objects && !same(maybeStat(objectsAt(dir)), objects)) || (tmp && !same(maybeStat(path.join(dir, '.tmp')), tmp)))
          throw storeError('inputs.dir or its reserved entries were replaced');
      };
      try {
        checkAncestors(parents, uid);
        if (fresh) root = own.mkdir(working);
        else {
          root = stat(store);
          if (!dirOk(root, uid) || !same(root, current!)) throw storeError('inputs.dir was replaced before locking');
          objects = maybeStat(objectsAt(working)) ?? undefined;
        }
        const lockPath = path.join(working, '.lock');
        if (fresh) ({ fd: lock, info: lockInfo } = own.open(lockPath));
        else {
          lock = fs.openSync(lockPath, fs.constants.O_RDONLY | fs.constants.O_CREAT | noFollow, 0o600);
          lockInfo = fs.fstatSync(lock, { bigint: true });
        }
        if (!fileOk(lockInfo, uid) || mode(lockInfo) !== 0o600) throw storeError('the store lock is not a private regular file');
        realHost.lock(lock);
        check();
        if (!fresh) layout(working, uid);
        objects = fresh ? own.mkdir(objectsAt(working)) : privateMkdir(objectsAt(working), uid);
        const tmpPath = path.join(working, '.tmp');
        tmp = fresh ? own.mkdir(tmpPath) : privateMkdir(tmpPath, uid);
        await seams.step?.('F4', view);
        check();

        // F5 and F6a for present objects; F6/F6a below use the staged descriptor.
        if (!fresh) for (const leaf of fs.readdirSync(tmpPath)) recover(path.join(tmpPath, leaf), uid);
        const absent = [...items.values()].filter(item => !checkObject(working, item, uid, true));
        await seams.step?.('F5', view);
        check();
        const batch = path.join(tmpPath, nonce()), batchInfo = own.mkdir(batch);
        const checkBatch = () => {
          check();
          if (!same(maybeStat(batch), batchInfo)) throw storeError('the staging directory was replaced');
        };
        const pending: { item: Item; temporary: string; info: Stats }[] = [];
        for (const [index, item] of absent.entries()) {
          checkBatch();
          const source = preview && checkObject(layer.inputs.dir, item, uid, true) ? { cache: layer.inputs.dir } : item.source;
          if (!source) throw new KitchenError('E_INPUT_MISSING', item.pin.input + ': input has no source');
          const temporary = path.join(batch, String(index));
          const { fd, info } = own.open(temporary);
          try { await stage(fd, temporary, item, source, store, uid, git, seams.transport ?? systemTransport); }
          finally { fs.closeSync(fd); }
          pending.push({ item, temporary, info });
        }
        await seams.step?.('F6', view);
        checkBatch();
        const line = ({ pin }: Item) => pin.sha256 + '  objects/' + pin.sha256 + '/' + path.basename(pin.input);
        const lines = new Set([...layout(working, uid), ...absent.map(line)]);
        const indexBytes = Buffer.from([...lines].sort().join('\n') + '\n');
        const nextIndex = path.join(batch, 'SHA256SUMS');
        const indexInfo = readIndex(indexAt(working), indexBytes.length, uid)?.equals(indexBytes) ? null : writeIndex(nextIndex, indexBytes, own);
        await seams.step?.('F7', view);
        checkBatch();
        // F8: after every digest and role check. Existing stores may expose a verified prefix.
        const published: string[] = [];
        for (const { item, temporary, info } of pending) {
          await seams.step?.('before-object', { ...view, temporary });
          checkBatch();
          const staged = maybeStat(temporary);
          if (!staged || !same(staged, info) || !fileOk(staged, uid) || mode(staged) !== (item.pin.executable ? 0o500 : 0o400))
            throw storeError('a verified temporary input was replaced before publication');
          const target = inputPath(asStore(working), item.pin), label = 'object ' + inputPath(decl, item.pin);
          if (fresh && !maybeStat(path.dirname(target))) own.mkdir(path.dirname(target));
          else privateMkdir(path.dirname(target), uid);
          if (renameNoReplace(decl.tools.bun, temporary, target) === 'exists') {
            if (!checkObject(working, item, uid, true)) throw digestError(item, 'disappeared during publication');
          } else {
            own.moved(temporary, fresh ? target : undefined);
            if (!same(maybeStat(target), info)) throw digestError(item, 'was replaced at publication');
            (fresh ? published : changes).push(label);
            syncDirectory(path.dirname(target));
            syncDirectory(objectsAt(working));
          }
          await seams.step?.('after-object', view);
        }
        checkBatch();
        if (indexInfo) {
          if (!same(maybeStat(nextIndex), indexInfo)) throw storeError('the staged SHA256SUMS was replaced');
          readIndex(indexAt(working), 0, uid); // refuse an unsafe replacement, even though this index is derived
          fs.renameSync(nextIndex, indexAt(working));
          own.moved(nextIndex, fresh ? indexAt(working) : undefined);
          (fresh ? published : changes).push('index ' + indexAt(store));
          syncDirectory(working);
        }

        if (fresh) {
          // Only the private store is published; never carry a replaced/unowned batch into it.
          fs.rmdirSync(batch);
          own.moved(batch);
          await seams.step?.('before-store', view);
          check();
          own.checkTree(working, uid);
          syncDirectory(tmpPath);
          syncDirectory(working);
          if (renameNoReplace(decl.tools.bun, working, store) === 'exists') {
            current = stat(store);
            continue;
          }
          own.forget();
          changes.push(...published);
          syncDirectory(parent);
        }

        check(store);
        if (observation && reference) {
          const existing = existingObservation(keep, observation, uid);
          if (existing) facts.template = { ...templateView(reference), commit_observed: 'fetch receipt ' + existing.receipt, reobserved: true };
          else {
            ensureKeep({ ...caller, decl, changes: [] });
            const file = reserveReceipt();
            facts.receiptPath = file;
            const number = Number(path.basename(file).split('-')[0]);
            const saved = publishObservation(keep, observation, number, uid, decl.tools.bun, record => changes.push('observation ' + record));
            facts.template = { ...templateView(reference), commit_observed: 'fetch receipt ' + saved.receipt, ...(saved.reobserved ? { reobserved: true } : {}) };
          }
        }
        await seams.step?.('F8', view);
        check(store);
        const have = readIndex(indexAt(store), indexBytes.length, uid);
        if (!have?.equals(indexBytes)) throw storeError('SHA256SUMS changed before confirmation');
        for (const item of items.values()) if (!lines.has(line(item)) || !checkObject(store, item, uid, false)) throw digestError(item);
        if (!preview) ensureKeep({ ...caller, decl, changes: [] });
        // The Git-form Host is no object of this store. fetch is the explicit network step: it fetches the pinned
        // commit into the agent's private repository (whatever build.network says of cook), for prepare to use offline.
        const hostGit = !preview && isGitHost(decl.pins.host) ? ensureHostRepository(decl, uid, { network: true,
          ...(caller.hostGitSeams && { seams: caller.hostGitSeams }), note: change => changes.push(change) }) : null;
        return { core: { changed: changes.length > 0, changes: [...changes], ok: true, profile: profileOf(decl),
          ...(hostGit && { host_git: hostGit }), ...sharedReceipt(decl, packages, missingPackages), ...gitUsage(decl) }, status: 0 };
      } finally {
        try {
          if (!own.empty) {
            checkAncestors(parents, uid);
            // The fresh root is tracked by Scratch itself; for a published store, prove the
            // untracked parents before cleaning any own files beneath it.
            if (!fresh) check();
            own.clean();
          }
        }
        catch { own.abandon(); }
        if (lock !== undefined) fs.closeSync(lock);
      }
    }
    throw storeError('could not settle the store publication race');
  } catch (error) {
    if (error instanceof KitchenError) throw error;
    throw storeError('could not use or publish the input store (' + (code(error) ?? 'invalid form') + ')');
  } finally {
    facts.scratch_not_owned = [...leftovers].sort();
    if (!checkout) git?.close();
  }
}
