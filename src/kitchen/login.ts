/** Codex-owned OAuth; Kitchen only presents a device challenge or publishes an explicitly imported file. */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';
import { atomic_write } from '../deploy.js';
import { realHost } from '../io/host.js';
import { openSecretFile } from '../io/secret-files.js';
import { isStopped, pidGone, showUnitProperties } from '../io/unit-state.js';
import { authFile, checkCodexHome, cliChecks, codexEnv, type CliFact } from './agent-cli.js';
import { offersCodexLogin, unitName } from './decl.js';
import { KitchenError } from './errors.js';
import { guardArgv } from './guard.js';
import { requireForeground, lockKitchen, matchingCliRelease, resolveCaller, type Caller, type Context, type Outcome } from './ops.js';
import { locatorPath, readCurrentRelease } from './release.js';
import { terminalInputUnavailable, type KitchenUI } from './prompt.js';
import { isObj } from './recipe.js';
import { occupied, requireAncestors } from './state.js';
import { parseJson } from './yaml.js';

const AUTH_LIMIT = 1 << 20;
const DEVICE_URL = 'https://auth.openai.com/codex/device';
const FILE_CONFIG = ['-c', 'cli_auth_credentials_store="file"'];
const authError = (msg: string) => new KitchenError('E_SECRETS', msg);
const loginEnv = (ctx: Context) => ({ ...codexEnv(ctx.decl), NO_COLOR: '1', RUST_LOG: 'off' });

export type LoginChoice = { method: 'device-code' } | { method: 'import'; file: string };
export async function chooseCodexAuth(ui: KitchenUI, apiKey = false): Promise<LoginChoice | { method: 'api-key' }> {
  if (ui.inputUnavailable) throw terminalInputUnavailable();
  const { interview } = ui;
  if (!interview) throw new KitchenError('E_CONTRACT', 'Codex login requires an interactive terminal');
  const choices = ['device-code', 'import auth.json', ...(apiKey ? ['API key (OpenAI Responses)'] : [])];
  for (;;) {
    const answer = await interview.select('Codex login', choices, choices[0]);
    if (answer === 'device-code') return { method: 'device-code' };
    if (answer === 'API key (OpenAI Responses)') return { method: 'api-key' };
    if (answer === 'import auth.json') {
      ui.note('Warning: Codex refresh tokens rotate and are single-use. Two clients sharing this login can revoke the entire token family.');
      ui.note('Import only to transfer a dedicated login. Stop using the source login, including other copies.');
      if (!await interview.confirm('Import despite the refresh-token sharing risk?'))
        throw new KitchenError('E_ABORTED', 'auth.json import was not accepted');
      const source = await interview.password('Absolute path to the source auth.json');
      if (path.basename(source) !== 'auth.json' || !path.isAbsolute(source) || path.resolve(source) !== source)
        throw authError('import requires one canonical absolute path to auth.json');
      return { method: 'import', file: source };
    }
    ui.note('Choose a listed login method.');
  }
}

function chatGptAuth(file: string, uid: number, importSource = false): Buffer | null {
  try {
    if (importSource) requireAncestors(file, uid, realHost);
    const opened = openSecretFile(file, uid, 0o600, AUTH_LIMIT);
    if (!opened) return null;
    const data = parseJson(new TextDecoder('utf-8', { fatal: true }).decode(opened.bytes));
    if (!isObj(data) || !isObj(data.tokens) || typeof data.tokens.access_token !== 'string' || !data.tokens.access_token ||
        typeof data.tokens.refresh_token !== 'string' || !data.tokens.refresh_token ||
        (data.auth_mode !== undefined && data.auth_mode !== 'chatgpt'))
      throw new Error();
    return opened.bytes;
  } catch { throw authError('auth.json must be a private Codex ChatGPT login file'); }
}

function confirmStopped(ctx: Context): void {
  if (ctx.decl.launch === 'tui') return requireForeground(ctx);
  const { decl, unit } = ctx;
  const state = showUnitProperties(guardArgv(unit, decl.tools.systemctl, 'readonly', '/dev/null'),
    unit, ['ActiveState', 'SubState', 'MainPID']);
  if (!state || !isStopped(state) || !pidGone(state.MainPID))
    throw new KitchenError('E_UNIT', 'stop the agent unit and confirm it is stopped before changing Codex login');
}

/** Accept only the fixed verification URL and a short code in the device prompt. Never forward CLI output. */
async function deviceCode(ctx: Context, cli: CliFact, ui: KitchenUI): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const mask = process.umask(0o077);
    let child;
    try {
      child = spawn(cli.path, ['login', '--device-auth', ...FILE_CONFIG], {
        env: loginEnv(ctx), cwd: ctx.decl.home, stdio: ['ignore', 'pipe', 'pipe'],
      });
    } finally { process.umask(mask); }
    let size = 0, url = false, code: string | undefined, shown = false, cancelled = false;
    const cancel = () => { cancelled = true; child.kill('SIGKILL'); };
    const timer = setTimeout(cancel, 16 * 60_000);
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGTSTP'] as const;
    for (const signal of signals) process.on(signal, cancel);
    const clean = () => {
      clearTimeout(timer);
      for (const signal of signals) process.removeListener(signal, cancel);
    };
    const consume = (stream: NodeJS.ReadableStream) => {
      let text = '';
      stream.setEncoding('utf8').on('data', (chunk: string) => {
        size += Buffer.byteLength(chunk);
        if (size > (32 << 10)) { cancel(); return; }
        text += chunk;
        const clean = stripVTControlCharacters(text);
        url ||= clean.split(/\r?\n/u).some(line => line.trim() === DEVICE_URL);
        code ??= /(?:Enter (?:this|the) one-time code(?:[^\r\n]*\r?\n[ \t]*|[ \t]*:[ \t]*)|(?:^|\n)[ \t]*Device code:[ \t]*)([A-Z0-9]{3,6}-[A-Z0-9]{3,6})(?=[ \t]*\r?\n)/u.exec(clean)?.[1];
        if (url && code && !shown) {
          shown = true;
          // This short-lived one-time code is displayed only on the interactive UI.
          ui.note('Open ' + DEVICE_URL + ' and enter this one-time code: ' + code);
          ui.note('Continue only if you started this login yourself. Do not share the code.');
        }
      });
    };
    consume(child.stdout);
    consume(child.stderr);
    child.once('error', () => { clean(); reject(authError('the Codex device login could not be launched')); });
    child.once('close', exit => {
      clean();
      if (cancelled || exit !== 0 || !shown) reject(authError('Codex device login did not finish; check device login is enabled for the account and retry'));
      else resolve();
    });
  });
}

function confirmStatus(ctx: Context, cli: CliFact): void {
  checkCodexHome(ctx.decl, ctx.uid);
  const bytes = chatGptAuth(authFile(ctx.decl), ctx.uid);
  if (!bytes) throw authError('no private Codex login; run kitchen login --decl before starting');
  bytes.fill(0);
  const status = spawnSync(cli.path, ['login', 'status', ...FILE_CONFIG], {
    env: loginEnv(ctx), cwd: ctx.decl.home, stdio: 'ignore', timeout: 10_000, killSignal: 'SIGKILL',
  });
  if (status.status !== 0) throw authError('codex login status did not confirm the private login');
}

/** Called with a prepared CLI; holds the kitchen lock across interactive mutation. */
export async function bindCodex(ctx: Context, cli: CliFact, ui: KitchenUI, choice?: LoginChoice, ensureRelease?: () => void): Promise<Outcome> {
  const fd = lockKitchen(ctx, true);
  try {
    ensureRelease?.();
    return await bindCodexLocked(ctx, cli, ui, choice);
  } finally { fs.closeSync(fd); }
}

/** Update already owns the lock, including the stopped-unit and release checks. */
export async function bindCodexLocked(ctx: Context, cli: CliFact, ui: KitchenUI, choice?: LoginChoice): Promise<Outcome> {
  const { decl } = ctx;
  if (occupied(path.join(ctx.keep, 'retire.json')) || occupied(path.join(ctx.keep, 'retire-step')))
    throw new KitchenError('E_UNIT_CONFLICT', 'retirement is pending; finish kitchen remove before login');
  if (cliChecks(decl, { codex: cli }, ctx.uid).some(check => !check.ok))
    throw authError('the prepared Codex executable or private home is no longer usable; run verify');
  if (choice) {
    confirmStopped(ctx);
    const file = authFile(decl);
    if (choice.method === 'import') {
      if (choice.file === file) throw authError('the import source is already this agent’s auth.json');
      const bytes = chatGptAuth(choice.file, ctx.uid, true);
      if (!bytes) throw authError('the import source is not a readable auth.json');
      try { atomic_write(file, bytes, 0o600, true); }
      catch { throw authError('the private import could not be confirmed'); }
      finally { bytes.fill(0); }
      ctx.changes.push('Codex login imported');
    } else {
      const before = fs.statSync(file, { throwIfNoEntry: false });
      try { await deviceCode(ctx, cli, ui); }
      finally {
        const after = fs.statSync(file, { throwIfNoEntry: false });
        if (after && (!before || after.ino !== before.ino || after.ctimeMs !== before.ctimeMs)) ctx.changes.push('Codex login file changed');
      }
    }
    confirmStopped(ctx);
  }
  confirmStatus(ctx, cli);
  ui.success('Codex login status confirmed');
  return { status: 0, core: { changed: ctx.changes.length > 0, authenticated: true, changes: ctx.changes } };
}

/** Prefer the deployed policy, not a mutable declaration's tools or auth location. */
export async function login(caller: Caller, ui: KitchenUI): Promise<Outcome> {
  const { keep, uid } = caller, host = caller.host ?? realHost;
  const deployed = occupied(path.join(caller.layer.paths.root, 'current'));
  const noLogin = () => new KitchenError('E_CONTRACT',
    'nothing to log into: this deployment does not use a local Codex subscription; use the declared credentials source');
  const ctxBeforePrepare = deployed ? undefined : resolveCaller(caller);
  if (ctxBeforePrepare && !offersCodexLogin(ctxBeforePrepare.decl)) throw noLogin();
  const release = (() => {
    try {
      return ctxBeforePrepare ? matchingCliRelease(ctxBeforePrepare, null) : readCurrentRelease(locatorPath(keep), uid, host);
    } catch { return undefined; }
  })();
  if (!release) throw new KitchenError('E_NOT_PREPARED', 'login requires a valid prepared release');
  const { decl, policy } = release, codex = policy.agent_clis?.codex;
  if (!offersCodexLogin(decl)) throw noLogin();
  if (!codex) throw new KitchenError('E_NOT_PREPARED', 'the prepared Codex CLI is missing');
  ui.section('Bind credentials');
  const choice = await chooseCodexAuth(ui);
  if (choice.method === 'api-key') throw new Error('unavailable login choice');
  ui.interview?.close();
  const ctx = { ...caller, decl, unit: unitName(decl) };
  return bindCodex(ctx, codex, ui, choice, () => {
    if (occupied(path.join(decl.paths.root, 'current')) !== deployed ||
        (deployed && readCurrentRelease(locatorPath(keep), uid, host).id !== release.id))
      throw new KitchenError('E_NOT_PREPARED', 'the deployed release changed during the login interview; retry');
  });
}
