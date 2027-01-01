/**
 * `connectome update` for an agent that the install command of a release set up (its template came as a Git bundle, beside the
 * programs it runs on): it looks for the newest release, and where that is newer it runs that release's own installer for this
 * agent, as the person would by its command. The installer shows what would change and asks before it changes anything.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { accountInfo } from '../io/account.js';
import { accountPath, accountShell } from './account-path.js';
import { KitchenError } from './errors.js';
import { homely } from './typed.js';
import type { Outcome } from './ops.js';

/** Where an installer without administrator rights keeps the releases, as the others are in /opt/connectome/releases. */
export const OWN_RELEASES = '.local/share/connectome/.releases';
export const SHARED_RELEASES = '/opt/connectome/releases';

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
    { cwd: '/', encoding: 'utf8', maxBuffer: 16 << 20, stdio: ['ignore', 'pipe', 'ignore'], env: { ...accountShell(), PATH: '/usr/bin:/bin', HOME: accountInfo().homedir, LC_ALL: 'C' } });
  return out.status === 0 ? out.stdout : null;
};
/** The programs above this one: an agent's Shell runs a command below the agent's own Host. */
export function above(): string[] {
  const out = spawnSync('/bin/ps', ['-axwwo', 'pid=,ppid=,args='], { encoding: 'utf8', maxBuffer: 16 << 20, env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } });
  const rows = new Map((out.stdout ?? '').split('\n').flatMap(line => { const row = /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line); return row ? [[Number(row[1]), { up: Number(row[2]), args: row[3]! }] as const] : []; }));
  const found: string[] = [];
  for (let pid = process.ppid, n = 0; pid > 1 && n < 64; n++) { const row = rows.get(pid); if (!row) break; found.push(row.args); pid = row.up; }
  return found;
}
interface Installed { tag: string; commit: string; archive: string; repository?: string }
/** The release in `dir` with this template. */
export const installedIn = (dir: string, commit: string): Installed | undefined => installed(dir).find(each => each.commit === commit);
/** The releases in `dir`, the newest first: the commit of its template, the SHA-256 of its archive, and the GitHub repository that has the next ones (`repository` in its RELEASE.json). */
function installed(dir: string): Installed[] {
  const read = (file: string) => { try { return fs.readFileSync(file, 'utf8').trim(); } catch { return ''; } };
  let names: string[] = [];
  try { names = fs.readdirSync(dir).filter(name => TAG.test(name)); } catch { /* none */ }
  return names.sort((a, b) => newer(a, b) ? -1 : 1).map(tag => {
    let repository: unknown;
    try { ({ repository } = JSON.parse(read(path.join(dir, tag, 'connectome-agent/RELEASE.json'))) as { repository?: unknown }); } catch { /* one from before that */ }
    return { tag, commit: read(path.join(dir, tag, 'connectome-agent/COMMIT')), archive: read(path.join(dir, tag, 'archive')),
      ...(typeof repository === 'string' && /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/u.test(repository) && { repository }) };
  });
}

/**
 * The settings file of an agent, its root, the commit of the template in it, and that of the release that runs (another, or none, where an installation or an update was cut off).
 * `host`: of an agent whose Host looks after itself (src/kitchen/host-agent.ts). Its releases are the account's own, its template names their repository, and `again`
 * says that it went back or was cut off, so that the release it had is offered again though it is not new.
 */
export interface NewestAgent { file: string; root: string; commit: string; runs: string | null; tui: boolean; host?: { repository: string | undefined; again: boolean; /** One whose programs an administrator installs: its releases are with those. */ shared?: boolean } }

/** `terminal`: the person's, for the installer's questions. */
export function updateToNewest(agent: NewestAgent, terminal: number | undefined, term: string, seams: NewestSeams = {}): Outcome {
  const { file, root, commit, tui, host } = agent, folder = path.dirname(file), whole = agent.runs === commit;
  const all = installed(seams.releases ?? (host && !host.shared ? path.join(accountInfo().homedir, OWN_RELEASES) : SHARED_RELEASES)), own = all.find(each => each.commit === commit);
  const repository = host?.repository ?? (host && !host.shared ? undefined : all.find(each => each.repository !== undefined)?.repository);
  // One that is not there any more was replaced by another build of its name: nothing earlier than what is there is newer than it.
  const least = own ?? all[0] ?? (host && { tag: 'v0.0.0' }), releases = repository && 'https://github.com/' + repository + '/releases';
  const by = 'This agent is updated with the install command of a newer release, which shows what would change and asks first' + (releases ? ': ' + releases : '');
  if ((seams.above ?? above)().some(args => [root + '/builds/', root + '/current/', ...(host ? [folder + '/connectome-host/'] : [])].some(part => args.includes(part))))
    throw new KitchenError('E_CONTRACT', 'this runs inside the agent, and an update stops the agent. Nothing was changed. The person runs connectome update in a terminal of their own');
  if (terminal === undefined) throw new KitchenError('E_CONTRACT', 'it asks questions, so it needs a terminal. Nothing was changed. ' + by);
  if (!releases || !least) throw new KitchenError('E_CONTRACT', (host && !host.shared ? 'the agent\'s template does not say' : 'the releases in /opt/connectome do not say') + ' where the next one is. Nothing was changed. ' + by);
  if (path.basename(file) !== 'agent.yaml') throw new KitchenError('E_CONTRACT', 'its settings file is not called agent.yaml, so the installer would not find it. ' + by);
  const get = seams.get ?? curl;
  process.stderr.write('Looking for a newer release\n');
  let release: string | undefined;
  try {
    const listed = JSON.parse(get('https://api.github.com/repos/' + repository + '/releases?per_page=50') ?? '') as { tag_name?: unknown; draft?: unknown; assets?: { name?: unknown }[] }[];
    // Who runs a finished release is offered no candidate of the next one.
    release = listed.filter(each => !each.draft && typeof each.tag_name === 'string' && TAG.test(each.tag_name) && each.assets?.some(({ name }) => name === 'install.sh'))
      .map(each => each.tag_name as string).filter(tag => least.tag.includes('-rc.') || !tag.includes('-rc.')).sort((a, b) => newer(a, b) ? -1 : 1)[0];
    if (release === undefined && !Array.isArray(listed)) throw new Error('not a list');
  } catch { throw new KitchenError('E_FETCH', 'the list of the releases could not be read. Nothing was changed. ' + by); }
  const done = { changed: false, release: release ?? least.tag, runs: own?.tag ?? null };
  const newest = (): Outcome => {
    if (whole) return { status: 0, core: { ...done, newest: true } };
    throw new KitchenError('E_NOT_PREPARED', 'an installation or update to ' + (own?.tag ?? 'its release') + ' was cut off. Nothing was changed now. Run the install command of that release again: it goes on from there');
  };
  if (release === undefined || (newer(least.tag, release) && !host?.again)) return newest();
  const script = get(releases + '/download/' + release + '/install.sh');
  if (script === null || !script.startsWith('#!/bin/sh\n')) throw new KitchenError('E_FETCH', 'the installer of ' + release + ' could not be downloaded. Nothing was changed. ' + by);
  // A trial of the same name is another archive. An update to this release that was cut off goes on with its installer.
  if (whole && !host?.again && own?.tag === release && own.archive && script.includes(own.archive)) return newest();
  process.stderr.write((own?.tag === release ? release : release + ' is out' + (own ? '; the agent has ' + own.tag : '')) + '. Its installer goes on from here, for the agent in ' + homely(folder) + '.\n');
  const state = () => { const at = (read: () => string) => { try { return read(); } catch { return ''; } }; return at(() => fs.readFileSync(file, 'utf8')) + '\n' + at(() => fs.readlinkSync(path.join(root, 'current'))); };
  const before = state(), run = seams.run ?? ((text: string, words: readonly string[]) => {
    const { homedir, username } = accountInfo(), runtime = '/run/user/' + process.getuid!();
    // Ctrl-C is the installer's to answer: this waits for it.
    const wait = () => { /* below */ };
    process.on('SIGINT', wait);
    try {
      return spawnSync('/bin/sh', ['-c', text, 'install', ...words], { cwd: homedir, stdio: [terminal, 1, 2], env: { ...accountShell(), PATH: accountPath() || '/usr/bin:/bin:/usr/sbin:/sbin', HOME: homedir, USER: username, LOGNAME: username, TERM: term,
        ...(fs.existsSync(runtime) && { XDG_RUNTIME_DIR: runtime, DBUS_SESSION_BUS_ADDRESS: 'unix:path=' + runtime + '/bus' }) } }).status ?? 1;
    } finally { process.off('SIGINT', wait); }
  });
  const status = run(script, ['--dir', folder, ...(tui ? ['--tui'] : [])]), core = { ...done, changed: state() !== before };
  // It has said itself what stopped it, or the person answered no.
  if (status !== 0) return { status: 1, core: { ...core, installer: 'stopped', error_code: 'E_FAILED', msg: 'the installer of ' + release + ' stopped before it was done; what it said is above' } };
  return { status: 0, core: { ...core, installer: 'finished' } };
}
