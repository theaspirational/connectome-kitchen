/** Only the fetch/new/update side of template provenance may call this module. There is no checkout. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { validateTemplateCommit } from './decl.js';
import { readBundle } from './git-bundle.js';
import { KitchenError } from './errors.js';

export interface Blob { path: string; oid: string; size: number; }
export type GitInvocation = (argv: readonly string[]) => readonly string[];
/** In-process tests only; never set by CLI, environment or declaration. */
export interface TemplateGitSeams { git?: GitInvocation; gitIdleMs?: number; }
const IDLE_MS = 120_000;
const SMALL_OUTPUT = 1 << 20;
const gitError = (msg: string) => new KitchenError('E_TEMPLATE', msg);
class GitInterrupted extends KitchenError {
  constructor(readonly signal: 'SIGINT' | 'SIGTERM') { super('E_TEMPLATE', 'template Git interrupted by ' + signal); }
  override get status(): number { return this.signal === 'SIGINT' ? 130 : 143; }
}

/** A template that came as a file: read by Kitchen itself, so nothing needs Git. */
function openBundle(source: string, pinned: string, file: string) {
  let bundle: ReturnType<typeof readBundle>;
  try { bundle = readBundle(file); } catch { throw gitError('cannot import a complete Git bundle'); }
  if (bundle.refs.get('refs/heads/' + source.slice('bundle:'.length)) !== pinned)
    throw gitError('the bundle does not advertise this channel at the requested commit');
  if (!bundle.has(pinned)) throw gitError('extends.commit is not a commit object');
  const read = (input: string) => { try { return bundle.file(pinned, input); } catch { return undefined; } };
  const bytes = (blob: Blob): Buffer => {
    const found = read(blob.path);
    if (found?.oid !== blob.oid) throw gitError(blob.path + ': could not read the Git blob');
    return found.data;
  };
  return {
    commit: pinned,
    entry(input: string, limit: number): Blob {
      const found = read(input);
      if (!found) throw gitError(input + ': not a regular blob at the pinned template commit');
      if (found.data.length > limit) throw gitError(input + ': template blob exceeds the size limit');
      return { path: input, oid: found.oid, size: found.data.length };
    },
    manifest: async (blob: Blob) => bytes(blob),
    async *stream(blob: Blob): AsyncGenerator<Buffer> { yield bytes(blob); },
    close: () => {},
  };
}

export async function openTemplateGit(git: string, source: string, commit: string | null, uid: number, seams: TemplateGitSeams = {}, bundle?: string) {
  const offline = source.startsWith('bundle:');
  if (offline !== (bundle !== undefined)) throw gitError('bundle:<channel> and --bundle <absolute file> must be used together');
  if (bundle !== undefined) {
    if (!commit) throw gitError('a bundle requires an exact template commit (--commit or update --to)');
    try {
      const info = fs.lstatSync(bundle);
      if (!info.isFile() || fs.realpathSync(bundle) !== bundle) throw new Error();
    } catch { throw gitError('--bundle must be a regular file at a canonical absolute path'); }
    return openBundle(source, commit, bundle);
  }
  const local = source.startsWith('/');
  const protocol = local ? 'file' : 'https';
  if (local) {
    try {
      const repo = fs.lstatSync(source);
      if (fs.realpathSync(source) !== source || !repo.isDirectory() || repo.uid !== uid || (repo.mode & 0o022))
        throw new Error('unsafe repository');
      // A worktree's .git file could forward upload-pack to an unchecked directory.
      const dotGit = path.join(source, '.git');
      try {
        const info = fs.lstatSync(dotGit);
        if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o022)) throw new Error('unsafe metadata');
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    } catch { throw gitError('extends.source: local repository must be real, owned by this account and not group/other-writable'); }
  }
  const url = local ? pathToFileURL(source).href : 'https://' + source;
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'kitchen-template-'));
  let forward: ((signal: 'SIGINT' | 'SIGTERM') => void) | undefined;
  const onInt = () => interrupt('SIGINT');
  const onTerm = () => interrupt('SIGTERM');
  const close = () => {
    process.off('SIGINT', onInt);
    process.off('SIGTERM', onTerm);
    fs.rmSync(scratch, { recursive: true, force: true });
  };
  const interrupt = (signal: 'SIGINT' | 'SIGTERM') => {
    if (forward) forward(signal);
    else {
      close();
      process.kill(process.pid, signal);
    }
  };
  process.on('SIGINT', onInt);
  process.on('SIGTERM', onTerm);
  const home = path.join(scratch, 'home'), cwd = path.join(scratch, 'repo'), empty = path.join(scratch, 'empty');
  const env = {
    PATH: '/usr/bin:/bin', HOME: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: protocol, LC_ALL: 'C',
  };
  const prefix = [
    '-c', 'credential.helper=', '-c', 'core.askPass=', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
    '-c', 'protocol.allow=never', '-c', 'protocol.' + protocol + '.allow=always', '-c', 'http.followRedirects=false',
    '-c', 'transfer.fsckObjects=true', '-c', 'fetch.recurseSubmodules=false', '-c', 'submodule.recurse=false',
    '--no-optional-locks', '--literal-pathspecs',
  ];
  const argv = (args: string[]) => seams.git?.([...prefix, ...args]) ?? [...prefix, ...args];
  const output = (args: string[], detail: string) => {
    // Bounded local metadata commands only; no network transfer or blob body.
    const result = spawnSync(git, argv(args), {
      cwd, env, timeout: IDLE_MS, killSignal: 'SIGKILL', maxBuffer: SMALL_OUTPUT, stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (result.status !== 0) throw gitError(detail);
    return result.stdout.toString('utf8');
  };
  async function* streaming(args: string[], detail: string, limit: number): AsyncGenerator<Buffer> {
    const child = spawn(git, argv(args), { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let closed = false, timedOut = false;
    const done = new Promise<boolean>(resolve => {
      child.once('error', () => resolve(false));
      child.once('close', status => { closed = true; resolve(status === 0); });
    });
    const signalGroup = (signal: NodeJS.Signals) => {
      // Include helpers (remote-https, upload-pack, index-pack), which can hold the pipes open.
      if (child.pid !== undefined) {
        try { process.kill(-child.pid, signal); } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
        }
      }
    };
    const stop = () => { if (!closed) signalGroup('SIGKILL'); };
    let interrupted: GitInterrupted | undefined, grace: NodeJS.Timeout | undefined;
    forward = signal => {
      if (interrupted) return;
      interrupted = new GitInterrupted(signal);
      signalGroup(signal);
      grace = setTimeout(() => signalGroup('SIGKILL'), 1000);
    };
    let timer: NodeJS.Timeout | undefined;
    const pause = () => { clearTimeout(timer); timer = undefined; };
    const watch = () => {
      pause();
      timer = setTimeout(() => { timedOut = true; stop(); }, seams.gitIdleMs ?? IDLE_MS);
    };
    // Git progress usually travels on stderr. Drain but never retain or print it.
    child.stderr.on('data', () => { if (timer !== undefined) watch(); });
    const iterator = child.stdout[Symbol.asyncIterator]();
    let size = 0;
    try {
      for (;;) {
        watch();
        const next = await iterator.next();
        if (next.done) break;
        pause(); // do not time the caller's consumption of a yielded chunk
        const chunk = next.value as Buffer;
        size += chunk.length;
        if (size > limit) throw gitError(detail);
        yield chunk;
      }
      if (!await done || timedOut) throw gitError(detail);
    } catch {
      if (!interrupted) throw gitError(detail);
    } finally {
      pause();
      if (!interrupted) stop();
      await done;
      clearTimeout(grace);
      // Also dispose of any helper that closed its copy of the stdio pipes but stayed in the group.
      if (interrupted) signalGroup('SIGKILL');
      forward = undefined;
      if (interrupted) throw interrupted;
    }
  }
  async function collect(args: string[], detail: string, limit: number): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of streaming(args, detail, limit)) chunks.push(chunk);
    return Buffer.concat(chunks);
  }
  try {
    for (const dir of [home, cwd, empty]) fs.mkdirSync(dir, { mode: 0o700 });
    if (commit === null) {
      const detail = 'could not resolve a single HEAD commit from extends.source';
      const ref = await collect(['ls-remote', '--', url, 'HEAD'], detail, SMALL_OUTPUT);
      // ls-remote matches ref tails, so a local clone can also advertise refs/remotes/origin/HEAD.
      const rows = ref.toString('utf8').split('\n').filter(row => row.endsWith('\tHEAD'));
      const head = rows.length === 1 ? /^([0-9a-f]{40}|[0-9a-f]{64})\tHEAD$/u.exec(rows[0]!)?.[1] : undefined;
      if (head === undefined) throw gitError(detail);
      try { commit = validateTemplateCommit(head); } catch { throw gitError(detail); }
    }
    const pinned = commit;
    output(['init', '--bare', '--template=' + empty, '--object-format=' + (pinned.length === 64 ? 'sha256' : 'sha1')],
      'could not initialize the private template repository');
    const detail = 'could not fetch the pinned template commit from extends.source';
    try {
      await collect(['fetch', '--progress', '--no-tags', '--depth=1', '--', url, pinned], detail, SMALL_OUTPUT);
    } catch (error) {
      if (!(error instanceof KitchenError) || error instanceof GitInterrupted) throw error;
      await collect(['fetch', '--progress', '--no-tags', '--', url, '+refs/heads/*:refs/heads/*', '+refs/tags/*:refs/tags/*'], detail, SMALL_OUTPUT);
    }
    if (output(['rev-parse', '--verify', pinned + '^{commit}'], 'the source has no pinned template commit').trim() !== pinned)
      throw gitError('extends.commit is not a commit object');
    async function* stream(blob: Blob): AsyncGenerator<Buffer> {
      const message = blob.path + ': could not read the Git blob';
      let size = 0;
      for await (const chunk of streaming(['cat-file', 'blob', blob.oid], message, blob.size)) {
        size += chunk.length;
        yield chunk;
      }
      if (size !== blob.size) throw gitError(message);
    }
    return {
      commit: pinned,
      entry(input: string, limit: number): Blob {
        const message = input + ': not a regular blob at the pinned template commit';
        const entry = output(['ls-tree', '-z', pinned, '--', input], message);
        const match = /^100(?:644|755) blob ([0-9a-f]{40}|[0-9a-f]{64})\t([^\0]+)\0$/u.exec(entry);
        if (!match || match[2] !== input) throw gitError(message);
        const oid = match[1]!;
        const size = output(['cat-file', '-s', oid], input + ': could not get the Git blob size');
        if (!/^\d+\n$/u.test(size) || Number(size) > limit) throw gitError(input + ': template blob exceeds the size limit');
        return { path: input, oid, size: Number(size) };
      },
      async manifest(blob: Blob): Promise<Buffer> {
        const chunks: Buffer[] = [];
        for await (const chunk of stream(blob)) chunks.push(chunk);
        return Buffer.concat(chunks);
      },
      stream,
      close,
    };
  } catch (error) { close(); throw error; }
}
