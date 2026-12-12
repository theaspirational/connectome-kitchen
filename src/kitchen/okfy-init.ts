/**
 * `state.<key>.init.okfy`: at the first prepare of a fresh Git state resource, the pinned OKFy CLI gives the new pack its
 * own random `bundle_uid`. OKFy owns the format and mints the UID; Kitchen only runs the command, once, in the private
 * scratch, after it has proved the whole runtime tree is the pinned one and that its interpreter is the one supported
 * build (SUPPORTED_PYTHON.builds, by the sha256 of its bytes; CPython 3.12 per its own ELF), bound to the prefix it will
 * start from, and then checks what the command did.
 *
 * Everything that depends on the OKFy command line is in OKFY_CONTRACT below (the argv, the success line, the refusal
 * codes), so the agreed contract can change in one place.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { check_external_command } from '../deploy.js';
import type { Host } from '../io/host.js';
import { digestFd } from './inputs.js';
import { KitchenError } from './errors.js';

export interface OkfyInitPin { runtime: string; python: string; command: string; sha256: string; commit: string; }
export interface OkfyInitRecord { bundle_uid: string; commit: string; runtime_sha256: string; okfy_commit: string; }

/**
 * The agreed OKFy CLI contract for the seed-UID migration:
 *   `<okfy> migrate seed-uid <bundle>`
 *   - exit 0: stdout is exactly one JSON line `{"bundle_uid":"<uuid4>","commit":"<40-hex>"}`; OKFy made exactly one new
 *     commit on top of the seed commit that changes only meta/purpose.md (it adds bundle_uid).
 *   - exit 2 with one of the refusal codes first on stderr: refused before any write.
 *   - exit 3 `E_SEED_UID_UNCONFIRMED`, and any other outcome: an unconfirmed effect.
 */
export const OKFY_CONTRACT = Object.freeze({
  argv: (bundle: string): string[] => ['migrate', 'seed-uid', bundle],
  refusalStatus: 2,
  refusals: Object.freeze(['E_SEED_UID_PRESENT', 'E_SEED_UID_NOT_FRESH', 'E_SEED_UID_STATE', 'E_MIGRATE_TARGET'] as const),
  unconfirmedStatus: 3,
  unconfirmedCode: 'E_SEED_UID_UNCONFIRMED',
  changedPath: 'meta/purpose.md',
  /** The top-level module the console script imports; before exec the bootstrap proves it resolves inside the tree. */
  module: 'okfy',
  successKeys: Object.freeze(['bundle_uid', 'commit'] as const),
  timeoutMs: 120_000,
});
export type OkfyRefusal = typeof OKFY_CONTRACT.refusals[number];

const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const COMMIT = /^[0-9a-f]{40}$/u, SHA = /^[0-9a-f]{64}$/u;

/** What a marker records under `init` when the first prepare ran OKFy. */
export type MarkerInit = { okfy: OkfyInitRecord };

const okfyRecordValid = (value: unknown): value is OkfyInitRecord => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return Object.keys(record).sort().join(',') === 'bundle_uid,commit,okfy_commit,runtime_sha256'
    && typeof record['bundle_uid'] === 'string' && UUID4.test(record['bundle_uid'])
    && typeof record['commit'] === 'string' && COMMIT.test(record['commit'])
    && typeof record['runtime_sha256'] === 'string' && SHA.test(record['runtime_sha256'])
    && typeof record['okfy_commit'] === 'string' && COMMIT.test(record['okfy_commit']);
};

/** A marker's `init`, whatever the declaration says now: exactly `{okfy: <record>}`. */
export const markerInitValid = (value: unknown): value is MarkerInit => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).join(',') === 'okfy' && okfyRecordValid((value as Record<string, unknown>)['okfy']);
/** The bundle_uid a marker records, if its first prepare minted one. */
export const recordedUid = (marker: { init?: MarkerInit } | null): string | null => marker?.init?.okfy.bundle_uid ?? null;

// ---------------------------------------------------------------------------------------------------------------------
// The runtime pin: one digest over a canonical manifest of the whole runtime tree

const RUNTIME_DOMAIN = 'connectome.kitchen-runtime/v1';
const MAX_ENTRIES = 250_000;
const MAX_BYTES = 4 * 1024 ** 3;
const MAX_LINKS = 40;

class PinRefused extends Error {}
const refuse = (detail: string): never => { throw new PinRefused(detail); };
const within = (child: string, parent: string): boolean => child === parent || child.startsWith(parent + '/');

export interface RuntimeProof {
  sha256: string; entries: number; python: string; minor: string; command: string; packages: string;
  /** The allowlisted build and the identity of the file that had its bytes; checked again right before the start. */
  interpreter: InterpreterBinding;
}

/**
 * Resolves `file` inside `root` component by component, following links only through entries of the tree. Every step
 * stays inside `root`; a link that leaves it, a dangling link or a loop refuses.
 */
function resolveConfined(root: string, file: string): string {
  if (!within(file, root)) refuse('a path is outside the runtime');
  let current = root, links = 0;
  let pending = path.relative(root, file).split('/').filter(part => part !== '' && part !== '.');
  while (pending.length) {
    const part = pending.shift()!;
    if (part === '..') {
      if (current === root) refuse('a link leaves the runtime');
      current = path.dirname(current);
      continue;
    }
    const candidate = path.join(current, part);
    let info: fs.Stats;
    try { info = fs.lstatSync(candidate); } catch { return refuse('a link or path inside the runtime is dangling'); }
    if (info.isSymbolicLink()) {
      if (++links > MAX_LINKS) refuse('too many links in the runtime');
      const target = fs.readlinkSync(candidate);
      if (path.isAbsolute(target)) {
        if (!within(path.normalize(target), root)) refuse('a link leaves the runtime');
        current = root;
        pending = [...path.relative(root, path.normalize(target)).split('/').filter(Boolean), ...pending];
      } else pending = [...target.split('/').filter(Boolean), ...pending];
      continue;
    }
    if (pending.length && !info.isDirectory()) refuse('a path component inside the runtime is not a directory');
    current = candidate;
  }
  return current;
}

/**
 * A name in the tree that installs a startup or import hook outside the hashed bytes: `*.pth` (site's path and `import`
 * lines; PEP 660 editable installs use one), `__editable__*` (PEP 660 editable finders and their .pth), `*.egg-link`
 * (legacy develop installs) and `*._pth` (which replaces the interpreter's path outright). With `-S` none of them is
 * processed; they are refused anyway, so the pinned tree never carries a hook that points out of it.
 */
const hookName = (name: string): boolean => name.endsWith('.pth') || name.endsWith('._pth') || name.startsWith('__editable__') || name.endsWith('.egg-link');

/**
 * The canonical manifest (docs/kitchen-cli.md, State init): the domain line, then one compact JSON line per entry of
 * the tree, each ending in `\n`. The entries are in ONE global order: by the UTF-8 bytes of the whole relative path
 * (`/`-separated, the root is `""`), compared as unsigned bytes, not directory by directory. So `a`, `a-file`,
 * `a/child` (`-` is 0x2d, `/` is 0x2f), the order of `LC_ALL=C sort`. A directory is `{p,t:"d",m}`, a regular file
 * `{p,t:"f",m,s,h}` (permission bits, size, sha256 of the bytes read through the opened descriptor), a link
 * `{p,t:"l",l}` (its target text). Every entry must be root's, not group/other-writable and without set-id bits (as the
 * Host reports it); every link must resolve inside the tree; a special file, a name or link target that is not plain
 * UTF-8, a startup/editable hook (hookName) or a tree over the size limits refuses.
 */
export function runtimeManifest(runtime: string, host: Host, capture: string | null = null): { sha256: string; entries: number; captured: { sha256: string; identity: FileIdentity } | null } {
  const lines: { key: Buffer; line: string }[] = [];
  let captured: { sha256: string; identity: FileIdentity } | null = null;
  let bytes = 0;
  const plain = (raw: Buffer): string | null => {
    const text = raw.toString('utf8');
    return Buffer.from(text, 'utf8').compare(raw) === 0 && !/[\0-\x1f\x7f]/u.test(text) ? text : null;
  };
  const add = (relative: string, entry: Record<string, unknown>): void => { lines.push({ key: Buffer.from(relative, 'utf8'), line: JSON.stringify({ p: relative, ...entry }) + '\n' }); };
  const walk = (relative: string): void => {
    const full = relative ? path.join(runtime, relative) : runtime;
    if (lines.length + 1 > MAX_ENTRIES) refuse('the runtime has too many entries');
    const owner = host.lstat(full), info = fs.lstatSync(full, { bigint: true }), mode = Number(info.mode & 0o7777n);
    if (owner.uid !== 0) refuse('an entry of the runtime is not root-owned');
    if (info.isSymbolicLink()) {
      const target = plain(fs.readlinkSync(full, { encoding: 'buffer' }));
      if (target === null) refuse('a link target in the runtime is not plain UTF-8');
      resolveConfined(runtime, full);
      add(relative, { t: 'l', l: target });
      return;
    }
    if ((owner.mode & 0o022) !== 0 || (mode & 0o022) !== 0) refuse('an entry of the runtime is group/other-writable');
    if ((mode & 0o6000) !== 0) refuse('an entry of the runtime has a set-id bit');
    if (info.isDirectory()) {
      add(relative, { t: 'd', m: mode });
      const leaves = fs.readdirSync(full, { encoding: 'buffer' }).map(leaf => {
        const text = plain(leaf);
        if (text === null) return refuse('a name in the runtime is not plain UTF-8');
        if (hookName(text)) refuse('the runtime holds ' + (relative ? relative + '/' : '') + text + ', a startup or editable-install hook ' +
          '(.pth, __editable__*, .egg-link, ._pth), which is not supported: install OKFy into the prefix itself');
        return text;
      }).sort();
      for (const leaf of leaves) walk(relative ? relative + '/' + leaf : leaf);
      const again = fs.lstatSync(full, { bigint: true });
      if (again.ino !== info.ino || again.mtimeNs !== info.mtimeNs || again.ctimeNs !== info.ctimeNs) refuse('a runtime directory changed while it was read');
      return;
    }
    if (!info.isFile()) refuse('the runtime holds a special file');
    bytes += Number(info.size);
    if (bytes > MAX_BYTES) refuse('the runtime is over the size limit');
    let fd: number;
    try { fd = fs.openSync(full, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); }
    catch { return refuse('a runtime file is not readable by this account'); }
    try {
      const open = fs.fstatSync(fd, { bigint: true });
      if (!open.isFile() || open.ino !== info.ino || open.dev !== info.dev || open.size !== info.size || open.mtimeNs !== info.mtimeNs)
        refuse('a runtime file changed while it was read');
      const digest = digestFd(fd);
      const after = fs.fstatSync(fd, { bigint: true });
      if (after.size !== open.size || after.mtimeNs !== open.mtimeNs || after.ctimeNs !== open.ctimeNs) refuse('a runtime file changed while it was read');
      add(relative, { t: 'f', m: mode, s: String(info.size), h: digest });
      if (relative === capture) captured = { sha256: digest, identity: identityOf(open) };
    } finally { fs.closeSync(fd); }
  };
  walk('');
  lines.sort((a, b) => Buffer.compare(a.key, b.key));
  const hash = createHash('sha256').update(RUNTIME_DOMAIN + '\n');
  for (const { line } of lines) hash.update(line);
  return { sha256: hash.digest('hex'), entries: lines.length, captured };
}

// ---------------------------------------------------------------------------------------------------------------------
// The interpreter: exactly one supported CPython, bound from the binary's own bytes before it runs

/** One allowlisted interpreter build: the exact bytes of its `bin/python3.12` and what was verified about it. */
export interface SupportedBuild {
  /** sha256 of the exact bytes of `bin/python3.12`. */
  readonly sha256: string;
  /** Its Py_Version, `major.minor.micro`. */
  readonly version: string;
  /** The distributor's build id. */
  readonly build: string;
  readonly platform: string;
  /** The compiled `sys.platlibdir`, verified on that build. Only `lib` is supported: the layout below assumes it. */
  readonly platlibdir: 'lib';
  readonly source: string;
}

/**
 * v1 supports exactly ONE interpreter binary: the build in `builds`, identified by the sha256 of its
 * `bin/python3.12` bytes. Its compiled `platlibdir` (`lib`) was verified on that build, so getpath's directories are the
 * fixed layout here: `<runtime>/bin/python3.12` and the standard library in `<runtime>/lib/python3.12`. Kitchen never
 * reads the build configuration from an arbitrary binary; it refuses every binary whose bytes are not listed. A new entry
 * is a reviewed code change: there is no declaration, CLI or environment input that extends the list.
 */
const ASTRAL_CPYTHON_3_12_16: SupportedBuild = Object.freeze({
  sha256: '9611777cf56ebf9c1bea796f5bbdce6aa00e9cfd19364171443449b55750b261',
  version: '3.12.16',
  build: '20261211',
  platform: 'linux-x86_64',
  platlibdir: 'lib',
  source: 'Astral python-build-standalone CPython 3.12.16, build 20261211, Linux x86_64 (sys.platlibdir verified as lib)',
});
export const SUPPORTED_PYTHON = Object.freeze({
  major: 3, minor: 12, executable: 'bin/python3.12', stdlib: 'lib/python3.12', zip: 'lib/python312.zip',
  builds: Object.freeze([ASTRAL_CPYTHON_3_12_16]) as readonly SupportedBuild[],
});
const MAX_INTERPRETER = 512 * 1024 ** 2;

/** What Kitchen reads from the interpreter's ELF file: its dynamic needs and search paths and its Py_Version. */
export interface InterpreterImage { needed: string[]; searchPaths: string[]; version: number | null; }

/** Which file was read: compared again against the manifest's read and right before the interpreter is started. */
export interface FileIdentity { dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint; }
const identityOf = (info: fs.BigIntStats): FileIdentity => ({ dev: info.dev, ino: info.ino, size: info.size, mtimeNs: info.mtimeNs, ctimeNs: info.ctimeNs });
const sameIdentity = (a: FileIdentity, b: FileIdentity): boolean =>
  a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;

/**
 * Reads the interpreter's bytes ONCE, through one descriptor (no link followed), into memory: the allowlist hash and the
 * ELF checks are both computed from this one buffer, so they can never be about two different contents. The file must not
 * change while it is read (identity before and after).
 */
function readInterpreterFile(file: string): { data: Buffer; sha256: string; identity: FileIdentity } {
  let fd: number;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch { return refuse('the interpreter is not readable by this account'); }
  try {
    const before = fs.fstatSync(fd, { bigint: true });
    if (!before.isFile() || before.size > BigInt(MAX_INTERPRETER)) refuse('the interpreter is not an ELF executable Kitchen can read (not a regular file under the size limit)');
    const data = Buffer.alloc(Number(before.size));
    let read = 0;
    while (read < data.length) { const n = fs.readSync(fd, data, read, data.length - read, read); if (n === 0) break; read += n; }
    const after = fs.fstatSync(fd, { bigint: true });
    if (read !== data.length || !sameIdentity(identityOf(before), identityOf(after))) refuse('the interpreter changed while it was read');
    return { data, sha256: createHash('sha256').update(data).digest('hex'), identity: identityOf(before) };
  } finally { fs.closeSync(fd); }
}

/**
 * Reads an ELF executable without running it: DT_NEEDED, DT_RPATH and DT_RUNPATH from the PT_DYNAMIC segment (what the
 * dynamic loader reads), and the value of a `Py_Version` object defined in `.dynsym`. `Py_Version` is CPython's exported
 * `const unsigned long Py_Version = PY_VERSION_HEX` (stable ABI since 3.11), compiled from the same patchlevel.h as the
 * VERSION_MINOR that getpath uses to name the standard-library directory, so it is the binary's own minor. Any
 * malformed or out-of-range structure refuses.
 */
export function readInterpreterImage(file: string): InterpreterImage { return parseInterpreterImage(readInterpreterFile(file).data); }

function parseInterpreterImage(data: Buffer): InterpreterImage {
  const bad = (why: string): never => refuse('the interpreter is not an ELF executable Kitchen can read (' + why + ')');
  if (data.length < 64 || data.readUInt32BE(0) !== 0x7f454c46) bad('no ELF header');
  const wide = data[4] === 2, le = data[5] === 1;
  if ((data[4] !== 1 && !wide) || (data[5] !== 1 && data[5] !== 2) || data[6] !== 1) bad('unknown ELF class, byte order or version');
  const span = (offset: number, size: number): number => { if (!Number.isSafeInteger(offset) || offset < 0 || size < 0 || offset + size > data.length) bad('a structure lies outside the file'); return offset; };
  const u16 = (o: number): number => { span(o, 2); return le ? data.readUInt16LE(o) : data.readUInt16BE(o); };
  const u32 = (o: number): number => { span(o, 4); return le ? data.readUInt32LE(o) : data.readUInt32BE(o); };
  const u64 = (o: number): number => {
    span(o, 8);
    const value = le ? data.readBigUInt64LE(o) : data.readBigUInt64BE(o);
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) bad('a value is out of range');
    return Number(value);
  };
  const word = (o: number): number => wide ? u64(o) : u32(o);
  const type = u16(16);
  if (type !== 2 && type !== 3) bad('not an executable');
  const [phoff, shoff] = wide ? [u64(32), u64(40)] : [u32(28), u32(32)];
  const [phentsize, phnum, shentsize, shnum] = wide ? [u16(54), u16(56), u16(58), u16(60)] : [u16(42), u16(44), u16(46), u16(48)];
  if (phentsize !== (wide ? 56 : 32) || shentsize !== (wide ? 64 : 40) || phnum === 0 || shnum === 0) bad('unexpected header sizes');
  const loads: { vaddr: number; offset: number; filesz: number }[] = [];
  let dynamic: { offset: number; filesz: number } | null = null;
  for (let i = 0; i < phnum; i++) {
    const h = span(phoff + i * phentsize, phentsize);
    const [ptype, offset, vaddr, filesz] = wide ? [u32(h), u64(h + 8), u64(h + 16), u64(h + 32)] : [u32(h), u32(h + 4), u32(h + 8), u32(h + 16)];
    span(offset, filesz);
    if (ptype === 1) loads.push({ vaddr, offset, filesz });
    else if (ptype === 2) { if (dynamic !== null) bad('two dynamic segments'); dynamic = { offset, filesz }; }
  }
  const at = (vaddr: number, size: number): number => {
    for (const load of loads) if (vaddr >= load.vaddr && vaddr + size <= load.vaddr + load.filesz) return span(load.offset + (vaddr - load.vaddr), size);
    return bad('an address is not backed by the file');
  };
  if (dynamic === null) bad('no dynamic segment');
  const entry = wide ? 16 : 8, tags: [number, number][] = [];
  for (let o = dynamic!.offset; o + entry <= dynamic!.offset + dynamic!.filesz; o += entry) {
    const tag = wide ? u64(o) : u32(o);
    if (tag === 0) break;
    tags.push([tag, word(o + (wide ? 8 : 4))]);
  }
  const one = (tag: number): number => { const found = tags.filter(([t]) => t === tag); if (found.length !== 1) bad('no single string table'); return found[0]![1]; };
  const strsz = one(10), strtab = at(one(5), strsz);
  const text = (base: number, size: number, offset: number): string => {
    if (offset >= size) bad('a name lies outside its string table');
    const end = data.indexOf(0, base + offset);
    if (end < 0 || end >= base + size) bad('an unterminated name');
    return data.toString('latin1', base + offset, end);
  };
  const needed = tags.filter(([t]) => t === 1).map(([, v]) => text(strtab, strsz, v));
  const searchPaths = tags.filter(([t]) => t === 15 || t === 29).flatMap(([, v]) => text(strtab, strsz, v).split(':'));
  const sections = Array.from({ length: shnum }, (_, i) => {
    const h = span(shoff + i * shentsize, shentsize);
    return wide ? { type: u32(h + 4), offset: u64(h + 24), size: u64(h + 32), link: u32(h + 40) } : { type: u32(h + 4), offset: u32(h + 16), size: u32(h + 20), link: u32(h + 24) };
  });
  const dynsyms = sections.filter(section => section.type === 11);
  if (dynsyms.length !== 1) bad('no single dynamic symbol table');
  const symtab = dynsyms[0]!, names = sections[symtab.link];
  if (names === undefined || names.type !== 3) bad('the dynamic symbol table has no string table');
  span(symtab.offset, symtab.size); span(names!.offset, names!.size);
  const symsize = wide ? 24 : 16;
  let version: number | null = null;
  for (let o = symtab.offset; o + symsize <= symtab.offset + symtab.size; o += symsize) {
    const [name, info, shndx, value, size] = wide ? [u32(o), data[o + 4]!, u16(o + 6), u64(o + 8), u64(o + 16)] : [u32(o), data[o + 12]!, u16(o + 14), u32(o + 4), u32(o + 8)];
    if (name === 0 || shndx === 0 || shndx >= 0xff00 || text(names!.offset, names!.size, name) !== 'Py_Version') continue;
    if (version !== null || (info & 0xf) !== 1 || (size !== 4 && size !== 8)) bad('an unexpected Py_Version symbol');
    const offset = at(value, size);
    const read = size === 8 ? u64(offset) : u32(offset);
    if (read > 0xffffffff) bad('an unexpected Py_Version value');
    version = read;
  }
  return { needed, searchPaths, version };
}

/** What bindInterpreter proved: the allowlisted build, and which file (by identity) had those bytes. */
export interface InterpreterBinding { version: string; build: SupportedBuild; sha256: string; identity: FileIdentity; }

/**
 * Binds the interpreter to the one supported build before it runs. From ONE read of its bytes (readInterpreterFile):
 * - their sha256 is an entry of `builds` (SUPPORTED_PYTHON.builds; only in-process tests pass another list, through
 *   StateSeams). Every other binary is refused here, whatever its layout, name or ELF content;
 * - and, kept as a second layer: libpython is linked in (no DT_NEEDED libpython*, which the dynamic loader would take from
 *   the host), every DT_RPATH/DT_RUNPATH entry is `$ORIGIN`-relative inside the tree, and the binary's own Py_Version is
 *   3.12 and exactly the entry's version.
 */
export function bindInterpreter(root: string, python: string, builds: readonly SupportedBuild[] = SUPPORTED_PYTHON.builds): InterpreterBinding {
  const file = readInterpreterFile(python);
  const build = builds.find(entry => entry.sha256 === file.sha256);
  if (build === undefined)
    return refuse('the interpreter is not the supported build: ' + SUPPORTED_PYTHON.executable + ' has sha256 ' + file.sha256 + '; Kitchen v1 runs only ' +
      builds.map(entry => 'CPython ' + entry.version + ' build ' + entry.build + ' (' + entry.platform + ', sha256 ' + entry.sha256 + ')').join(', '));
  const image = parseInterpreterImage(file.data);
  const shared = image.needed.find(name => name.startsWith('libpython'));
  if (shared !== undefined)
    refuse('the interpreter loads ' + shared + ' as a shared library, which the dynamic loader can take from outside the tree; ' +
      'only a CPython 3.12 with libpython linked into bin/python3.12 is supported');
  for (const entry of image.searchPaths) {
    const relative = /^\$(?:ORIGIN|\{ORIGIN\})(\/.*)?$/u.exec(entry);
    if (relative === null || !within(path.normalize(path.join(root, 'bin', relative[1] ?? '')), root))
      refuse('the interpreter\'s library search path ' + JSON.stringify(entry) + ' is not $ORIGIN-relative inside the runtime');
  }
  if (image.version === null) refuse('the interpreter exports no Py_Version: it is not a CPython 3.11+ executable with libpython linked in');
  const v = image.version!, found = (v >>> 24) + '.' + ((v >>> 16) & 0xff) + '.' + ((v >>> 8) & 0xff);
  if (v >>> 24 !== SUPPORTED_PYTHON.major || ((v >>> 16) & 0xff) !== SUPPORTED_PYTHON.minor)
    refuse('the interpreter is CPython ' + found + ' (its Py_Version); Kitchen supports exactly CPython 3.12');
  if (found !== build.version) refuse('the interpreter is CPython ' + found + ' (its Py_Version), not ' + build.version + ' as its allowlisted build says');
  return { version: found, build, sha256: file.sha256, identity: file.identity };
}

/**
 * Proves the runtime before anything of it runs:
 * - the runtime directory itself, its ancestors, the interpreter and the console script pass the engine's
 *   external-server rule (root-maintained, not group/other-writable, accessible to this account), with no link in the
 *   runtime's own path;
 * - the interpreter resolves inside the tree to exactly `<runtime>/bin/python3.12`, and its bytes are the one supported
 *   build (SUPPORTED_PYTHON.builds), CPython 3.12 with libpython linked in (bindInterpreter); the file name is a layout
 *   rule, never the source of the version;
 * - the tree is the prefix that CPython 3.12's path calculation (getpath) must pick: `lib/python3.12/os.py`,
 *   `lib/python3.12/encodings/__init__.py` and `lib/python3.12/lib-dynload/` are there; `bin/lib` is absent (the search
 *   starts in bin/); nothing redirects the search (no pyvenv.cfg, pybuilddir.txt, `bin/Modules/Setup.local` or ._pth file);
 *   and no ancestor of the runtime holds, or could gain, `lib/python312.zip`, the landmark getpath looks for upward
 *   before the standard library;
 * - `lib/python3.12/site-packages`, the one package directory the bootstrap adds, is a real directory or absent;
 * - the tree holds no startup or editable-install hook (hookName), and its manifest digest is the pinned one;
 * - the manifest's own read of `bin/python3.12` (same path, same descriptor rules) has the same sha256 and the same file
 *   identity as bindInterpreter's: the pinned digest covers exactly the bytes that were allowlisted.
 * `builds` is SUPPORTED_PYTHON.builds; only in-process tests pass another list (StateSeams.pythonBuilds).
 */
export function verifyRuntime(key: string, pin: OkfyInitPin, host: Host, builds: readonly SupportedBuild[] = SUPPORTED_PYTHON.builds): RuntimeProof {
  const name = 'state.' + key + '.init.okfy';
  try {
    let root: string;
    try { root = check_external_command(name, pin.runtime, true, null, host); } catch { return refuse('the runtime directory or an ancestor is not root-maintained or not accessible'); }
    if (root !== pin.runtime || !fs.lstatSync(root).isDirectory()) refuse('the runtime path must be a real directory with no link in it');
    const python = resolveConfined(root, pin.python), command = resolveConfined(root, pin.command);
    try { check_external_command(name, python, false, null, host); } catch { return refuse('the interpreter is not a root-maintained executable'); }
    try { check_external_command(name, command, true, null, host); } catch { return refuse('the console script is not a root-maintained readable file'); }
    if (python !== path.join(root, SUPPORTED_PYTHON.executable))
      refuse('the interpreter must resolve to <runtime>/' + SUPPORTED_PYTHON.executable + ' (Kitchen supports exactly CPython 3.12)');
    const interpreter = bindInterpreter(root, python, builds);
    if (!fs.lstatSync(command).isFile()) refuse('the console script is not a regular file');
    const stdlib = path.join(root, SUPPORTED_PYTHON.stdlib);
    const kind = (file: string): string => { try { const info = fs.lstatSync(file); return info.isFile() ? 'file' : info.isDirectory() ? 'dir' : 'other'; } catch { return 'none'; } };
    for (const [leaf, want] of [['os.py', 'file'], ['encodings/__init__.py', 'file'], ['lib-dynload', 'dir']] as const)
      if (kind(path.join(stdlib, leaf)) !== want)
        refuse('the runtime is not a self-contained CPython 3.12 prefix (' + SUPPORTED_PYTHON.stdlib + '/os.py, ' + SUPPORTED_PYTHON.stdlib +
          '/encodings/__init__.py and ' + SUPPORTED_PYTHON.stdlib + '/lib-dynload/ are required; ' + SUPPORTED_PYTHON.stdlib + '/' + leaf + ' is not a real ' +
          (want === 'dir' ? 'directory' : 'file') + ')');
    for (const redirect of [path.join(root, 'bin', 'lib'), path.join(root, 'pyvenv.cfg'), path.join(root, 'bin', 'pyvenv.cfg'), path.join(root, 'bin', 'pybuilddir.txt'), path.join(root, 'bin/Modules/Setup.local')])
      if (kind(redirect) !== 'none') refuse('the runtime holds ' + path.relative(root, redirect) + ', which would move the interpreter\'s prefix or standard library away from ' + SUPPORTED_PYTHON.stdlib);
    const packages = path.join(stdlib, 'site-packages');
    if (!['dir', 'none'].includes(kind(packages))) refuse(SUPPORTED_PYTHON.stdlib + '/site-packages must be a real directory');
    ancestorsHoldNoZip(name, root, host);
    const manifest = runtimeManifest(root, host, SUPPORTED_PYTHON.executable);
    if (manifest.sha256 !== pin.sha256)
      refuse('runtime digest mismatch: found ' + manifest.sha256 + ', pinned ' + pin.sha256 + ' (' + manifest.entries + ' entries)');
    if (manifest.captured === null || manifest.captured.sha256 !== interpreter.sha256 || !sameIdentity(manifest.captured.identity, interpreter.identity))
      refuse('the interpreter changed between its identity check and the runtime manifest');
    return { sha256: manifest.sha256, entries: manifest.entries, python, minor: String(SUPPORTED_PYTHON.minor), command, packages, interpreter };
  } catch (error) {
    const detail = error instanceof PinRefused ? error.message : 'the runtime could not be read safely';
    throw new KitchenError('E_STATE_INIT_PIN', 'state.' + key + ': OKFy was not run: ' + detail, { checks: [{ name, ok: false, detail }] });
  }
}

/**
 * getpath searches for `lib/python312.zip` upward from bin/ before it searches for the standard library, so a zip in
 * any ancestor of the runtime would win over the tree's own lib/python3.12. For every ancestor `A`: `A/lib/python312.zip`
 * does not exist, and `A/lib`, if present, is root-maintained (so no one else can create the zip later).
 */
function ancestorsHoldNoZip(name: string, root: string, host: Host): void {
  const exists = (file: string): boolean => {
    try { fs.statSync(file); return true; } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return false;
      return refuse('cannot tell whether ' + file + ' exists');
    }
  };
  for (let dir = path.dirname(root); ; dir = path.dirname(dir)) {
    const lib = path.join(dir, 'lib'), zip = path.join(dir, SUPPORTED_PYTHON.zip);
    if (exists(zip)) refuse(zip + ' exists outside the runtime: CPython 3.12 would take ' + dir + ' as its prefix before the tree\'s standard library');
    if (exists(lib)) {
      try { check_external_command(name, lib, true, null, host); }
      catch { refuse(lib + ' is not root-maintained (or not accessible): a ' + path.basename(SUPPORTED_PYTHON.zip) + ' created there would become the interpreter\'s prefix'); }
    }
    if (dir === '/') break;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The call

/**
 * Started with `-I -S -B -c`: isolated (no environment, no user site, no script directory on the path), with no automatic
 * site startup (no site-packages on the path, no .pth file processed, no sitecustomize) and no bytecode writes. The
 * interpreter's startup before this code is confined by verifyRuntime's static checks (the bound binary and the prefix
 * getpath must pick); the bootstrap is a second layer. Before any code of the console script runs, it proves:
 * - the flags, and that `site` was never imported; the version is 3.12 (SUPPORTED_PYTHON);
 * - prefixes, executable, every sys.path entry, every importer-cache key and every module loaded so far lie inside the
 *   pinned tree (normalised paths only);
 * - `sys.meta_path` is exactly the stock BuiltinImporter, FrozenImporter, PathFinder, and `sys.path_hooks` exactly the
 *   stock zipimporter and FileFinder hook with the stock loaders, so no finder can map a name elsewhere.
 * It then appends the one package directory (`lib/python3.12/site-packages`, as a plain path entry: no .pth is
 * read), and proves that the console script's module (OKFY_CONTRACT.module) resolves through those stock finders to a
 * file inside the tree, without importing it. Only then does it run the console script with the pinned interpreter
 * (its own shebang is never used). A failure prints `E_KITCHEN_RUNTIME_NOT_CONFINED <check>` and exits 125.
 */
const BOOTSTRAP = [
  'import sys',
  'root, minor, packages, module, script = sys.argv[1:6]',
  'def inside(p):',
  '    if not isinstance(p, str): return False',
  '    q = p + "/"',
  '    return (p == root or p.startswith(root + "/")) and "//" not in p and "/./" not in q and "/../" not in q',
  'def stop(check):',
  '    sys.stderr.write("E_KITCHEN_RUNTIME_NOT_CONFINED " + check + "\\n")',
  '    sys.exit(125)',
  'def checks():',
  '    import _frozen_importlib as fi, _frozen_importlib_external as fe, zipimport',
  '    f = sys.flags',
  '    yield "flags", (f.isolated == 1 and f.ignore_environment == 1 and f.no_user_site == 1 and f.no_site == 1',
  '        and f.dont_write_bytecode == 1 and "site" not in sys.modules)',
  '    yield "version", sys.version_info[0] == 3 and str(sys.version_info[1]) == minor',
  '    yield "prefix", all(inside(p) for p in (sys.prefix, sys.exec_prefix, sys.base_prefix, sys.base_exec_prefix, sys.executable))',
  '    yield "path", all(inside(p) for p in sys.path)',
  '    yield "modules", all(inside(getattr(m, "__file__", None) or root) for m in list(sys.modules.values()))',
  '    stock = (fi.BuiltinImporter, fi.FrozenImporter, fe.PathFinder)',
  '    yield "meta_path", len(sys.meta_path) == 3 and all(a is b for a, b in zip(sys.meta_path, stock))',
  '    hooks, ref = sys.path_hooks, fe.FileFinder.path_hook(*fe._get_supported_file_loaders())',
  '    cells = [c.cell_contents for c in (getattr(hooks[1], "__closure__", None) or ())] if len(hooks) == 2 else []',
  '    yield "path_hooks", (len(hooks) == 2 and hooks[0] is zipimport.zipimporter and type(hooks[1]) is type(ref)',
  '        and hooks[1].__code__ is ref.__code__ and len(cells) == 2 and cells[0] is fe.FileFinder',
  '        and list(cells[1]) == list(ref.__closure__[1].cell_contents))',
  '    yield "importer_cache", all(inside(k) and (v is None or type(v) in (fe.FileFinder, zipimport.zipimporter))',
  '        for k, v in list(sys.path_importer_cache.items()))',
  '    sys.path.append(packages)',
  '    spec = None',
  '    for finder in sys.meta_path:',
  '        spec = finder.find_spec(module, None)',
  '        if spec is not None: break',
  '    yield "module_origin", (spec is not None and spec.has_location and inside(spec.origin)',
  '        and type(spec.loader) in (fe.SourceFileLoader, fe.SourcelessFileLoader, fe.ExtensionFileLoader)',
  '        and all(inside(p) for p in (spec.submodule_search_locations or ())))',
  '    yield "importer_cache", all(inside(k) for k in list(sys.path_importer_cache))',
  'name = "bootstrap"',
  'try:',
  '    for name, ok in checks():',
  '        if not ok: stop(name)',
  'except Exception:',
  '    stop(name)',
  'sys.argv = [script] + sys.argv[6:]',
  'with open(script, "rb") as h:',
  '    code = compile(h.read(), script, "exec")',
  'exec(code, {"__name__": "__main__", "__file__": script, "__builtins__": __builtins__})',
].join('\n');

/** OKFy's environment: Kitchen's own Git environment, and no Git hook or fsmonitor for the Git that OKFy runs. */
function okfyEnv(): Record<string, string> {
  return { PATH: '/usr/bin:/bin', HOME: '/nonexistent', LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: '/dev/null', GIT_CONFIG_KEY_1: 'core.fsmonitor', GIT_CONFIG_VALUE_1: 'false' };
}

export type GitRun = (args: string[]) => { status: number | null; stdout: string };

/** The scratch is exactly the seed checkout: HEAD on main is the seed commit, the tree is clean, no other ref. */
function untouched(run: GitRun, seedCommit: string): boolean {
  const head = run(['rev-parse', '--verify', 'HEAD^{commit}']), status = run(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=matching']);
  const refs = run(['for-each-ref', '--format=%(refname)']);
  return head.status === 0 && head.stdout.trim() === seedCommit && status.status === 0 && status.stdout === ''
    && refs.status === 0 && refs.stdout === 'refs/heads/main\n';
}

/** What OKFy reported matches the scratch: one commit on the seed changing only meta/purpose.md, which names the UID. */
function confirmed(run: GitRun, seedCommit: string, uid: string, commit: string): boolean {
  const ok = (args: string[], expect: (out: string) => boolean): boolean => { const done = run(args); return done.status === 0 && expect(done.stdout); };
  return ok(['rev-parse', '--verify', 'HEAD^{commit}'], out => out.trim() === commit)
    && ok(['symbolic-ref', 'HEAD'], out => out === 'refs/heads/main\n')
    && ok(['rev-list', '--parents', '--max-count=1', 'HEAD'], out => out === commit + ' ' + seedCommit + '\n')
    && ok(['diff-tree', '-r', '--no-commit-id', '--no-renames', '--name-only', '-z', seedCommit, commit], out => out === OKFY_CONTRACT.changedPath + '\0')
    && ok(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=matching'], out => out === '')
    && ok(['for-each-ref', '--format=%(refname)'], out => out === 'refs/heads/main\n')
    && ok(['cat-file', 'blob', commit + ':' + OKFY_CONTRACT.changedPath], out => out.includes(uid))
    && ok(['cat-file', 'blob', seedCommit + ':' + OKFY_CONTRACT.changedPath], out => !out.includes(uid));
}

function parseSuccess(stdout: string): { bundle_uid: string; commit: string } | null {
  const lines = stdout.endsWith('\n') ? stdout.slice(0, -1).split('\n') : stdout.split('\n');
  if (lines.length !== 1) return null;
  let value: unknown;
  try { value = JSON.parse(lines[0]!); } catch { return null; }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).sort().join(',') !== [...OKFY_CONTRACT.successKeys].sort().join(',')) return null;
  const { bundle_uid, commit } = record;
  return typeof bundle_uid === 'string' && UUID4.test(bundle_uid) && typeof commit === 'string' && COMMIT.test(commit) ? { bundle_uid, commit } : null;
}

const unconfirmed = (key: string, why: string, okfyCode?: string): KitchenError => new KitchenError('E_STATE_INIT_UNCONFIRMED',
  'state.' + key + ': OKFy\'s effect on the scratch is unconfirmed (' + why + '); the scratch is discarded and nothing is published; ' +
  'rerun prepare, which mints a new private bundle_uid in a new scratch',
  { ...(okfyCode === undefined ? {} : { okfy_code: okfyCode }), checks: [{ name: 'state.' + key + '.init.okfy', ok: false, detail: why }] });
const leading = (line: string, code: string): boolean => line === code || line.startsWith(code + ':') || line.startsWith(code + ' ');

/**
 * Runs the contract's command once on `bundle` (the scratch's work tree) and returns the UID only when everything it
 * reported is confirmed on disk. A refusal (exit 2 with a known code and the scratch untouched) is E_STATE_INIT_REFUSED;
 * anything else after the start is E_STATE_INIT_UNCONFIRMED. The caller never publishes the scratch after either, and
 * never calls again on it.
 */
/** The exact process Kitchen starts for `bundle`: the pinned interpreter, its flags, the bootstrap and its arguments. */
export function okfyInvocation(pin: OkfyInitPin, proof: RuntimeProof, bundle: string): { file: string; args: string[]; env: Record<string, string>; cwd: string } {
  return { file: proof.python, env: okfyEnv(), cwd: '/',
    args: ['-I', '-S', '-B', '-c', BOOTSTRAP, pin.runtime, proof.minor, proof.packages, OKFY_CONTRACT.module, proof.command, ...OKFY_CONTRACT.argv(bundle)] };
}
const NOT_CONFINED = /^E_KITCHEN_RUNTIME_NOT_CONFINED ([a-z_]{1,32})$/u;

export function runOkfy(key: string, pin: OkfyInitPin, proof: RuntimeProof, bundle: string, seedCommit: string, run: GitRun): OkfyInitRecord {
  // The interpreter file is still the one whose bytes were allowlisted and pinned (verifyRuntime): same device, inode,
  // size, mtime and ctime. It and its directories are root-maintained and not group/other-writable, so only root could
  // change it in between; this re-check, right before the start, narrows even that window to the exec itself.
  let now: FileIdentity | null = null;
  try { now = identityOf(fs.lstatSync(proof.python, { bigint: true })); } catch { /* refused below */ }
  if (now === null || !sameIdentity(now, proof.interpreter.identity)) {
    const detail = 'OKFy was not run: the interpreter changed after it was verified';
    throw new KitchenError('E_STATE_INIT_PIN', 'state.' + key + ': ' + detail, { checks: [{ name: 'state.' + key + '.init.okfy', ok: false, detail }] });
  }
  const call = okfyInvocation(pin, proof, bundle);
  const done = spawnSync(call.file, call.args, {
    env: call.env, cwd: call.cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: OKFY_CONTRACT.timeoutMs, killSignal: 'SIGKILL', maxBuffer: 1 << 16 });
  const stderr = done.stderr ?? '', first = stderr.split('\n', 1)[0] ?? '';
  if (done.error !== undefined || done.status === null) throw unconfirmed(key, done.signal ? 'OKFy was killed (' + done.signal + ')' : 'OKFy did not finish');
  const notConfined = done.status === 125 ? NOT_CONFINED.exec(first)?.[1] : undefined;
  if (notConfined !== undefined) {
    const detail = 'the interpreter did not start isolated inside the pinned tree (bootstrap check ' + notConfined + '); OKFy\'s own code did not run';
    if (!untouched(run, seedCommit)) throw unconfirmed(key, detail + ', yet the scratch changed');
    throw new KitchenError('E_STATE_INIT_PIN', 'state.' + key + ': ' + detail, { checks: [{ name: 'state.' + key + '.init.okfy', ok: false, detail }] });
  }
  if (done.status === OKFY_CONTRACT.refusalStatus) {
    const code = OKFY_CONTRACT.refusals.find(known => leading(first, known));
    if (code === undefined) throw unconfirmed(key, 'OKFy exited 2 without a known refusal code');
    if (!untouched(run, seedCommit)) throw unconfirmed(key, 'OKFy refused with ' + code + ' but the scratch changed');
    const detail = 'OKFy refused the seed before writing: ' + code;
    throw new KitchenError('E_STATE_INIT_REFUSED', 'state.' + key + ': ' + detail + '; the scratch is discarded and nothing is published',
      { okfy_code: code, checks: [{ name: 'state.' + key + '.init.okfy', ok: false, detail, code }] });
  }
  if (done.status === OKFY_CONTRACT.unconfirmedStatus && leading(first, OKFY_CONTRACT.unconfirmedCode))
    throw unconfirmed(key, 'OKFy reported ' + OKFY_CONTRACT.unconfirmedCode, OKFY_CONTRACT.unconfirmedCode);
  if (done.status !== 0) throw unconfirmed(key, 'OKFy exited ' + done.status);
  const result = parseSuccess(done.stdout ?? '');
  if (result === null) throw unconfirmed(key, 'OKFy\'s output is not the one contract line');
  if (!confirmed(run, seedCommit, result.bundle_uid, result.commit))
    throw unconfirmed(key, 'the scratch is not one commit on the seed commit changing only ' + OKFY_CONTRACT.changedPath + ' with the reported bundle_uid');
  return { bundle_uid: result.bundle_uid, commit: result.commit, runtime_sha256: proof.sha256, okfy_commit: pin.commit };
}

/**
 * The one call of the state path (src/kitchen/state.ts, prepareState): for a fresh target with `init.okfy`, inside its
 * scratch work tree `bundle`. Proves the runtime, runs the contract's command once and returns what the marker records. `builds` is
 * SUPPORTED_PYTHON.builds unless an in-process test hands another list through StateSeams.pythonBuilds.
 * Throws on any failure; the caller then discards the scratch through its journal and never calls again on it.
 */
export function mintInScratch(key: string, init: { okfy: OkfyInitPin }, bundle: string, seedCommit: string, run: GitRun, host: Host,
  log: (entry: Record<string, unknown>) => void, builds: readonly SupportedBuild[] = SUPPORTED_PYTHON.builds): MarkerInit {
  const proof = verifyRuntime(key, init.okfy, host, builds);
  log({ state: key, init: 'okfy', runtime_sha256: proof.sha256, entries: proof.entries,
    python: { version: proof.interpreter.version, build: proof.interpreter.build.build, sha256: proof.interpreter.sha256 } });
  const record = runOkfy(key, init.okfy, proof, bundle, seedCommit, run);
  log({ state: key, init: 'okfy', bundle_uid: record.bundle_uid, commit: record.commit });
  return { okfy: record };
}
