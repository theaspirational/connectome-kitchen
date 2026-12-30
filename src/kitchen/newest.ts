/**
 * `connectome update` for an agent that the install command of a release set up (its template came as a Git bundle, beside the
 * programs it runs on): it looks for the newest release, and where that is newer it runs that release's own installer for this
 * agent, as the person would by its command. The installer shows what would change and asks before it changes anything.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { accountInfo } from '../io/account.js';
import { accountPath } from './account-path.js';
import { KitchenError } from './errors.js';
import { homely } from './typed.js';
import type { Outcome } from './ops.js';

/** Where the releases of a template are that does not say so itself (`install.releases`). */
const REPO = 'theaspirational/connectome-bundle-memory-agent-template';
const releasesOf = (repo: string) => 'https://github.com/' + repo + '/releases';
export const RELEASES = releasesOf(REPO);

/** Where an installer without administrator rights keeps the releases, as the others are in /opt/connectome/releases. */
export const OWN_RELEASES = '.local/share/connectome/.releases';

/** `get` a text over https, `run` the installer, the `releases` that are installed, and the command lines above this process. */
export interface NewestSeams { get?: (url: string) => string | null; run?: (script: string, argv: readonly string[]) => number; releases?: string; above?: () => readonly string[] }

const TAG = /^v(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:-rc\.(\d{1,6}))?$/u;
/** v1.2.3-rc.4 as numbers to compare; the release itself comes after its candidates. */
const parts = (tag: string): number[] => { const [, a, b, c, rc] = TAG.exec(tag)!; return [Number(a), Number(b), Number(c), rc === undefined ? Infinity : Number(rc)]; };
export function newer(a: string, b: string): boolean {
  const x = parts(a), y = parts(b), at = x.findIndex((each, i) => each !== y[i]);
  return at >= 0 && x[at]! > y[at]!;
}

const curl = (url: string): string | null => {
  const find = (name: string) => ['/usr/bin', '/bin', ...accountPath().split(':')].filter(dir => path.isAbsolute(dir)).map(dir => path.join(dir, name)).find(file => fs.existsSync(file)), wget = find('curl') ? undefined : find('wget');
  const out = spawnSync(wget ?? find('curl') ?? '/usr/bin/curl', wget ? ['-q', '-T', '60', '-O', '-', url] : ['-fsSL', '--proto', '=https', '--proto-redir', '=https', '--max-time', '60', url],
    { cwd: '/', encoding: 'utf8', maxBuffer: 16 << 20, stdio: ['ignore', 'pipe', 'ignore'], env: { PATH: '/usr/bin:/bin', HOME: accountInfo().homedir, LC_ALL: 'C' } });
  return out.status === 0 ? out.stdout : null;
};
/** The programs above this one: an agent's Shell runs a command below the agent's own Host. */
function above(): string[] {
  const out = spawnSync('/bin/ps', ['-axo', 'pid=,ppid=,args='], { encoding: 'utf8', maxBuffer: 16 << 20, env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } });
  const rows = new Map((out.stdout ?? '').split('\n').flatMap(line => { const row = /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line); return row ? [[Number(row[1]), { up: Number(row[2]), args: row[3]! }] as const] : []; }));
  const found: string[] = [];
  for (let pid = process.ppid, n = 0; pid > 1 && n < 64; n++) { const row = rows.get(pid); if (!row) break; found.push(row.args); pid = row.up; }
  return found;
}
/** Of the installed releases, the newest one with this template, and the SHA-256 of its archive. */
function installed(dirs: readonly string[], commit: string): { tag: string; archive: string } | null {
  for (const dir of dirs) { const found = installedIn(dir, commit); if (found) return found; }
  return null;
}
export function installedIn(dir: string, commit: string): { tag: string; archive: string } | null {
  const read = (file: string) => { try { return fs.readFileSync(file, 'utf8').trim(); } catch { return ''; } };
  let names: string[] = [];
  try { names = fs.readdirSync(dir).filter(name => TAG.test(name) && read(path.join(dir, name, 'connectome-agent/COMMIT')) === commit); } catch { /* none */ }
  const tag = names.sort((a, b) => newer(a, b) ? -1 : 1)[0];
  return tag === undefined ? null : { tag, archive: read(path.join(dir, tag, 'archive')) };
}

/** `back`: the agent went back from its release, so that one is offered again though it is not new. The agent of the settings file `file`, in `root`, whose template is at `commit`. `terminal`: the person's, for the installer's questions. */
export function updateToNewest(file: string, root: string, commit: string, tui: boolean, terminal: number | undefined, term: string, seams: NewestSeams = {}, repo = REPO, back = false): Outcome {
  const RELEASES = releasesOf(repo);
  const by = 'This agent is updated with the install command of a newer release, which shows what would change and asks first: ' + RELEASES;
  if ((seams.above ?? above)().some(args => args.includes(root + '/builds/') || args.includes(root + '/current') || args.includes(path.dirname(file) + '/connectome-host/')))
    throw new KitchenError('E_CONTRACT', 'this runs inside the agent, and an update stops the agent. Nothing was changed. The person runs connectome update in a terminal of their own');
  if (terminal === undefined) throw new KitchenError('E_CONTRACT', 'it asks questions, so it needs a terminal. Nothing was changed. ' + by);
  const folder = path.dirname(file), get = seams.get ?? curl;
  if (path.basename(file) !== 'agent.yaml') throw new KitchenError('E_CONTRACT', 'its settings file is not called agent.yaml, so the installer would not find it. ' + by);
  process.stderr.write('Looking for a newer release\n');
  let release: string | undefined;
  try {
    const all = JSON.parse(get('https://api.github.com/repos/' + repo + '/releases?per_page=50') ?? '') as { tag_name?: unknown; draft?: unknown; assets?: { name?: unknown }[] }[];
    release = all.filter(each => !each.draft && typeof each.tag_name === 'string' && TAG.test(each.tag_name) && each.assets?.some(({ name }) => name === 'install.sh'))
      .map(each => each.tag_name as string).sort((a, b) => newer(a, b) ? -1 : 1)[0];
  } catch { /* said below */ }
  if (release === undefined) throw new KitchenError('E_FETCH', 'the list of the releases could not be read. Nothing was changed. ' + by);
  const now = installed(seams.releases ? [seams.releases] : [path.join(accountInfo().homedir, OWN_RELEASES), '/opt/connectome/releases'], commit), done = { changed: false, release, runs: now?.tag ?? null };
  if (!back && now && newer(now.tag, release)) return { status: 0, core: { ...done, newest: true } };
  const script = get(RELEASES + '/download/' + release + '/install.sh');
  if (script === null || !script.startsWith('#!/bin/sh\n')) throw new KitchenError('E_FETCH', 'the installer of ' + release + ' could not be downloaded. Nothing was changed. ' + by);
  // A trial of the same name is another archive.
  if (!back && now?.tag === release && now.archive && script.includes(now.archive)) return { status: 0, core: { ...done, newest: true } };
  process.stderr.write(release + ' is out' + (now && now.tag !== release ? '; the agent runs ' + now.tag : '') + '. Its installer goes on from here, for the agent in ' + homely(folder) + '.\n');
  const argv = ['--dir', folder, ...(tui ? ['--tui'] : [])];
  const run = seams.run ?? ((text: string, words: readonly string[]) => {
    const { homedir, username } = accountInfo(), runtime = '/run/user/' + process.getuid!();
    return spawnSync('/bin/sh', ['-c', text, 'install', ...words], { cwd: homedir, stdio: [terminal, 1, 2], env: { PATH: accountPath() || '/usr/bin:/bin:/usr/sbin:/sbin', HOME: homedir, USER: username, LOGNAME: username, TERM: term,
      ...(fs.existsSync(runtime) && { XDG_RUNTIME_DIR: runtime, DBUS_SESSION_BUS_ADDRESS: 'unix:path=' + runtime + '/bus' }) } }).status ?? 1;
  });
  const status = run(script, argv);
  if (status !== 0) throw new KitchenError('E_FAILED', 'the installer of ' + release + ' stopped; what it said is above', { release });
  return { status: 0, core: { ...done, installer: 'finished' } };
}
