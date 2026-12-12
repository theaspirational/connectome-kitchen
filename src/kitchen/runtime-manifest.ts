/** Root-maintained runtime trees, shared by external packages and state initialization. */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { Host } from '../io/host.js';
import { digestFd } from './inputs.js';

const RUNTIME_DOMAIN = 'connectome.kitchen-runtime/v1';
const MAX_ENTRIES = 250_000;
const MAX_BYTES = 4 * 1024 ** 3;
const MAX_LINKS = 40;

export class PinRefused extends Error {}
export const refuse = (detail: string): never => { throw new PinRefused(detail); };
export const within = (child: string, parent: string): boolean => child === parent || child.startsWith(parent + '/');

/** Which file was read: compared again against the manifest's read and right before the interpreter is started. */
export interface FileIdentity { dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint; }
export const identityOf = (info: fs.BigIntStats): FileIdentity => ({ dev: info.dev, ino: info.ino, size: info.size, mtimeNs: info.mtimeNs, ctimeNs: info.ctimeNs });

/**
 * Resolves `file` inside `root` component by component, following links only through entries of the tree. Every step
 * stays inside `root`; a link that leaves it, a dangling link or a loop refuses.
 */
export function resolveConfined(root: string, file: string): string {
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
          '(.pth, __editable__*, .egg-link, ._pth), which is not supported: install packages into the prefix itself');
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
