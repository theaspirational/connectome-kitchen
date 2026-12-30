/** The agent's Web UI (the Host's `webui` module): which port it gets, where it is, and the way in, shown only at a terminal. */
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { realHost } from '../io/host.js';
import { logCommand } from '../io/launchd.js';
import { MAC } from '../io/platform.js';
import { showUnit } from '../io/unit-state.js';
import { modelBindings, webUi, type TemplateDeclaration } from './decl.js';
import { atTheScreen, openBrowser, sshTarget } from './desktop.js';
import { KitchenError } from './errors.js';
import { guardArgv } from './guard.js';
import { field, readDocument, setField, type Document } from './install-answers.js';
import { keptSecrets, logOf, mainPid, running, workOf } from './host-agent.js';
import type { Context, Outcome } from './ops.js';
import type { KitchenUI } from './prompt.js';
import { locatorPath, readCurrentRelease } from './release.js';
import { deployedSecrets, storedSecrets } from './secrets.js';
import { agentCommand, agents, homely, typed } from './typed.js';

/** 20 letters and digits that are not taken for one another, in four groups: about 99 bits. */
export function makePassword(): string {
  const letters = 'abcdefghjkmnpqrstuvwxyz23456789', group = () => Array.from({ length: 5 }, () => letters[randomInt(letters.length)]).join('');
  return Array.from({ length: 4 }, group).join('-');
}

/** Where a program on this computer finds a page that listens on `host`. */
const near = (host: string): string => host === '0.0.0.0' ? '127.0.0.1' : host;
const written = (host: string): string => host.includes(':') ? '[' + host + ']' : host;
const loopback = (host: string): boolean => /^(?:localhost|127\.[0-9.]+|[0:]+:0*1)$/iu.test(host);

const answered = (host: string, port: number): Promise<boolean> => new Promise(resolve => {
  const socket = net.connect({ host, port, timeout: 2000 });
  const end = (yes: boolean) => () => { socket.destroy(); resolve(yes); };
  socket.once('connect', end(true)).once('error', end(false)).once('timeout', end(false));
});
/** Whether nothing has `port`. Asked both ways: macOS lets a program listen beside one that listens on every address. */
async function isFree(host: string, port: number): Promise<boolean> {
  if (await answered('127.0.0.1', port)) return false;
  return new Promise(resolve => {
    const server = net.createServer();
    // Another address than this computer has is told by the Host, not here.
    server.once('error', error => resolve(!['EADDRINUSE', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')));
    server.listen({ host, port, exclusive: true }, () => server.close(() => resolve(true)));
  });
}

/** The setting that a template binds to `slot` of the module, as `web_port`. */
function settingAt(template: TemplateDeclaration, slot: string): string | undefined {
  const bindings = [...(template.agent.bindings ?? []), ...Object.values(modelBindings(template) ?? {}).flatMap(route => route.bindings ?? [])];
  return bindings.find(each => each.at === slot && each.value.startsWith('parameters.'))?.value.slice('parameters.'.length);
}
/**
 * An agent whose Web UI is on gets a port of its own into its settings, once: the template's, or the next one that no other
 * agent of this account has in its settings and nothing listens on. What a person wrote there stays.
 */
export async function choosePort(doc: Document, template: TemplateDeclaration, own: string | undefined): Promise<void> {
  const parameters = template.parameters ?? {}, toggle = Object.entries(parameters).find(([, each]) => each.module === 'webui')?.[0];
  const key = settingAt(template, '/modules/webui/port'), at = settingAt(template, '/modules/webui/host');
  if (!toggle || !key || parameters[key]?.kind !== 'port' || (field(doc, 'settings.' + toggle) ?? parameters[toggle]!.default) !== 'on' || field(doc, 'settings.' + key) !== undefined) return;
  const first = Number(parameters[key]!.default ?? '7340'), taken = new Set<number>();
  for (const file of agents().values()) if (file !== own)
    try { taken.add(Number(field(readDocument(fs.readFileSync(file)), 'settings.' + key))); } catch { /* not an agent's settings */ }
  const host = String((at && (field(doc, 'settings.' + at) ?? parameters[at]?.default)) ?? '127.0.0.1');
  for (let port = first; port < first + 100 && port <= 65535; port++)
    if (!taken.has(port) && await isFree(host, port)) return setField(doc, 'settings.' + key, String(port));
  setField(doc, 'settings.' + key, String(first));
}

/** Whether process `pid` itself listens on `port`: the agent's password is sent to no other program. */
export function listener(pid: string, port: number): boolean {
  if (MAC) return (spawnSync('/usr/sbin/lsof', ['-nP', '-a', '-p', pid, '-iTCP:' + port, '-sTCP:LISTEN', '-t'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).stdout ?? '').split('\n').includes(pid);
  const inodes = new Set<string>(), hex = port.toString(16).toUpperCase().padStart(4, '0');
  for (const file of ['/proc/net/tcp', '/proc/net/tcp6']) try {
    for (const line of fs.readFileSync(file, 'utf8').split('\n').slice(1)) {
      const row = line.trim().split(/\s+/u);
      if (row[3] === '0A' && row[1]?.endsWith(':' + hex)) inodes.add('socket:[' + row[9] + ']');
    }
  } catch { /* no IPv6 */ }
  try {
    return fs.readdirSync('/proc/' + pid + '/fd').some(fd => { try { return inodes.has(fs.readlinkSync('/proc/' + pid + '/fd/' + fd)); } catch { return false; } });
  } catch { return false; }
}

/** The status the page gives to its own user name and password, or null for no answer. */
const statusOf = (host: string, port: number, auth: string): Promise<number | null> => new Promise(resolve => {
  const request = http.get({ host, port, path: '/', auth, agent: false, timeout: 10_000 }, response => { response.resume(); resolve(response.statusCode ?? null); });
  request.once('timeout', () => request.destroy()).once('error', () => resolve(null));
});

/** What the tests stand in for. */
export interface WebSeams { atTheScreen?: () => boolean; openBrowser?: (url: string) => boolean | Promise<boolean>; pid?: () => string | null; patience?: number }

type Page = NonNullable<ReturnType<typeof webUi>>;
/** Waits until the running agent answers at its page, and says why where it does not. `log`: the command that shows its log. */
async function ready(file: string, show: (property: 'MainPID' | 'ActiveState') => string | null, log: string, page: Page, password: string, ui: KitchenUI, seams: WebSeams): Promise<void> {
  const host = near(page.host), end = Date.now() + (seams.patience ?? 60_000);
  let others = 0, stop: ((ok: boolean) => void) | undefined;
  try {
    for (;;) {
      const pid = seams.pid ? seams.pid() : show('MainPID');
      if (!pid || !/^[1-9][0-9]*$/u.test(pid)) {
        // Between two runs, and while its checks before the start run, it has none.
        if (seams.pid || show('ActiveState') !== 'activating') throw new KitchenError('E_UNIT', 'the agent does not run, and its Web UI is part of it. Start it with ' + typed(agentCommand('start', file)));
      } else if (listener(pid, page.port)) break;
      // Whoever has the port now and is not the agent keeps it. The Host tries again every 15 seconds.
      else if (await answered(host, page.port) && ++others > 6) throw new KitchenError('E_CHECK', 'another program has port ' + page.port + ', so the agent runs without its Web UI. ' +
        'End that program, and the page comes up within half a minute, or write another number at settings.' + page.setting + ' in ' + homely(file) + ' and run the install command again');
      if (Date.now() > end) throw new KitchenError('E_CHECK', 'the agent runs, but its Web UI is not at ' + page.host + ' port ' + page.port + '. The agent\'s log says why: ' + log);
      stop ??= ui.spinner('Wait for its Web UI');
      await wait(500);
    }
    const status = await statusOf(host, page.port, page.username + ':' + password);
    if (status !== 200) throw new KitchenError('E_CHECK', 'its Web UI answered ' + (status === null ? 'nothing' : 'with ' + status) + ' to its own user name and password. The agent\'s log says why: ' + log);
    stop?.(true);
    stop = undefined;
  } finally { stop?.(false); }
}

/**
 * `connectome web` for the agent of the settings file `file`, and the end of an installation: the address, the user name and the password, once the page has answered to
 * them. The password goes to the terminal alone: no receipt, log or other output has it.
 */
export async function showWeb(ctx: Context, file: string, ui: KitchenUI, seams: WebSeams = {}): Promise<Outcome> {
  let { decl } = ctx;
  const off = () => new KitchenError('E_CONTRACT', 'its Web UI is off. To turn it on, run the install command again, go through the questions and tick Web UI');
  const service = decl.launch !== 'tui';
  if (service) try { decl = readCurrentRelease(locatorPath(ctx.keep), ctx.uid, ctx.host ?? realHost).decl; }
  catch {
    let builds: string[] = [];
    try { builds = fs.readdirSync(path.join(decl.paths.root, 'builds')); } catch { /* none */ }
    if (builds.length && !webUi(decl)) throw off();
    throw builds.length ? new KitchenError('E_UNIT', 'the agent is stopped, and its Web UI is part of it. Start it with ' + typed(agentCommand('start', file)))
      : new KitchenError('E_NOT_PREPARED', 'the agent is not installed yet');
  }
  const page = webUi(decl);
  if (!page) throw off();
  const known = service ? deployedSecrets(decl.paths.root, ctx.uid, [page.secret], []) : storedSecrets(decl.paths.secrets_file, ctx.uid, ctx.scrubber), password = known.get(page.secret);
  if (typeof password !== 'string') throw new KitchenError('E_SECRETS', service ? 'the running agent has no password for its Web UI; restart it' : 'the password of its Web UI is not in ' + homely(decl.paths.secrets_file) + ': it was given with --secrets-fd');
  ctx.scrubber.register(password);
  if (service) {
    const shown = decl, show = (property: string) => showUnit(guardArgv(ctx.unit, shown.tools.systemctl, 'readonly', '/dev/null'), ctx.unit, property);
    await ready(file, show, logCommand(ctx.unit), page, password, ui, seams);
  }
  return present(page, password, service, ui, seams);
}
/** The same for an agent whose Host looks after itself (src/kitchen/host-agent.ts). */
export async function showHostWeb(ctx: Context, file: string, ui: KitchenUI, seams: WebSeams = {}): Promise<Outcome> {
  const page = webUi(ctx.decl), work = workOf(ctx.decl);
  if (!page) throw new KitchenError('E_CONTRACT', 'its Web UI is off. To turn it on, run the install command again, go through the questions and tick Web UI');
  const password = keptSecrets(ctx.decl).get(page.secret);
  if (password === undefined) throw new KitchenError('E_NOT_PREPARED', 'the agent is not installed yet');
  ctx.scrubber.register(password);
  await ready(file, property => property === 'MainPID' ? mainPid(work) : running(work) ? 'activating' : 'inactive', logOf(work), page, password, ui, seams);
  return present(page, password, true, ui, seams);
}
/** The way in, on the person's terminal, and the page itself where there is a browser. */
async function present(page: Page, password: string, service: boolean, ui: KitchenUI, seams: WebSeams): Promise<Outcome> {
  const url = 'http://' + written(near(page.host)) + ':' + page.port, core = { web: { url, username: page.username }, changed: false };
  if (!ui.credentials) return { status: 0, core: { ...core, note: 'at a terminal this command shows the way in too' } };
  ui.section('Its Web UI');
  ui.credentials([['Web UI:', url], ['Login:', page.username], ['Password:', password]]);
  if (!service) ui.note('The page is there while the chat with the agent is open.');
  if (!loopback(page.host)) ui.note('It listens on ' + page.host + ', so others in your network can reach it too. The password and the conversation go through the network unencrypted.');
  if (!(seams.atTheScreen ?? atTheScreen)()) {
    ui.note('You are at this computer from another one, or it has no browser. To open the page on your own computer, run this there, leave it open, and open ' + (loopback(near(page.host)) ? 'the address above' : 'http://127.0.0.1:' + page.port) + ':');
    ui.plain('  ssh -L ' + page.port + ':' + written(near(page.host)) + ':' + page.port + ' ' + sshTarget());
  } else if (service && ui.interview && await ui.interview.confirm('Open it in your browser now?', true).catch(() => false) && !await (seams.openBrowser ?? openBrowser)(url))
    ui.note('No browser opened. Open the address yourself.');
  return { status: 0, core };
}
