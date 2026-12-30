/** The agent's own ChatGPT sign-in: made here with a device code or from a file that is given; the Host renews it. */
import fs from 'node:fs';
import path from 'node:path';
import { atomic_write } from '../deploy.js';
import { realHost } from '../io/host.js';
import { openSecretFile } from '../io/secret-files.js';
import { isStopped, pidGone, showUnitProperties } from '../io/unit-state.js';
import { authFile, checkCodexHome, cliChecks, type CliFacts } from './agent-cli.js';
import { ChatGptLoginError, finishDeviceLogin, requestDeviceCode, signInDocument } from './chatgpt-login.js';
import { offersCodexLogin, unitName } from './decl.js';
import { KitchenError } from './errors.js';
import { restartHostAgent } from './host-agent.js';
import { guardArgv } from './guard.js';
import { requireForeground, lockKitchen, matchingRelease, resolveCaller, type Caller, type Context, type Outcome } from './ops.js';
import { locatorPath, readCurrentRelease } from './release.js';
import { terminalInputUnavailable, type KitchenUI } from './prompt.js';
import { isObj } from './recipe.js';
import { occupied, requireAncestors } from './state.js';
import { parseJson } from './yaml.js';

const AUTH_LIMIT = 1 << 20;
const authError = (msg: string) => new KitchenError('E_SECRETS', msg);

export type LoginChoice = { method: 'device-code' } | { method: 'import'; file: string };
export async function chooseCodexAuth(ui: KitchenUI, apiKey = false): Promise<LoginChoice | { method: 'api-key' }> {
  if (ui.inputUnavailable) throw terminalInputUnavailable();
  const { interview } = ui;
  if (!interview) throw new KitchenError('E_CONTRACT', 'signing in to ChatGPT needs an interactive terminal');
  const [code, file, key] = ['In a browser, with a code that you type there', 'From a Codex login file (auth.json) that only this agent will use', 'With an OpenAI API key instead'];
  const choices = [code!, file!, ...(apiKey ? [key!] : [])];
  for (;;) {
    const answer = await interview.select('How do you want to sign in to ChatGPT?', choices, choices[0]);
    if (answer === code) return { method: 'device-code' };
    if (answer === key) return { method: 'api-key' };
    if (answer === file) {
      ui.note('A login file works in one place only. If you go on using it elsewhere, both places can be signed out. So use one that nothing else needs any more.');
      if (!await interview.confirm('Use this login for the agent alone?'))
        throw new KitchenError('E_ABORTED', 'auth.json import was not accepted');
      const source = await interview.password('Full path of that auth.json');
      if (path.basename(source) !== 'auth.json' || !path.isAbsolute(source) || path.resolve(source) !== source)
        throw authError('import requires one canonical absolute path to auth.json');
      return { method: 'import', file: source };
    }
    ui.note('Choose one of the list.');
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
  } catch { throw authError('auth.json must be a private ChatGPT sign-in file as the Codex CLI writes it'); }
}

function confirmStopped(ctx: Context): void {
  if (ctx.decl.launch === 'tui') return requireForeground(ctx);
  const { decl, unit } = ctx;
  const state = showUnitProperties(guardArgv(unit, decl.tools.systemctl, 'readonly', '/dev/null'),
    unit, ['ActiveState', 'SubState', 'MainPID']);
  if (!state || !isStopped(state) || !pidGone(state.MainPID))
    throw new KitchenError('E_UNIT', 'stop the agent unit and confirm it is stopped before changing its ChatGPT sign-in');
}

/** Shows the page and the code, waits for the person, and keeps the tokens where the Host reads them. */
export async function deviceCode(ctx: Context, ui: KitchenUI): Promise<void> {
  const file = authFile(ctx.decl), stop = new AbortController(), cancel = () => stop.abort();
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGTSTP'] as const;
  for (const signal of signals) process.on(signal, cancel);
  try {
    const device = await requestDeviceCode(stop.signal);
    ui.note('Open this page, sign in to ChatGPT there, and type this code:');
    ui.plain('  ' + device.page);
    ui.plain('  ' + device.userCode);
    ui.note('Do it only if you started this yourself, and give the code to nobody. Waiting for you there, for up to 15 minutes.');
    // An earlier sign-in of the agent stays good until the new one is written.
    const tokens = await finishDeviceLogin(device, { signal: stop.signal });
    // What OpenAI gave out is written whatever is pressed now.
    try { atomic_write(file, JSON.stringify(signInDocument(tokens), null, 2) + '\n', 0o600, true); }
    catch { throw authError('the sign-in could not be written to ' + file); }
  } catch (error) {
    if (!(error instanceof ChatGptLoginError)) throw error;
    throw authError(error.problem === 'cancelled' ? 'the sign-in was cancelled'
      : 'the sign-in did not finish: ' + error.message + '. If ChatGPT refused the code, allow device codes for Codex in its security settings, and try again');
  } finally { for (const signal of signals) process.removeListener(signal, cancel); }
}

function confirmStatus(ctx: Context): void {
  checkCodexHome(ctx.decl, ctx.uid);
  const bytes = chatGptAuth(authFile(ctx.decl), ctx.uid);
  if (!bytes) throw authError('the agent is not signed in to ChatGPT; run connectome login before starting it');
  bytes.fill(0);
}

/** Holds the kitchen lock across interactive mutation. `clis` is what the release records, where its Host runs the Codex CLI. */
export async function bindCodex(ctx: Context, clis: CliFacts, ui: KitchenUI, choice?: LoginChoice, ensureRelease?: () => void): Promise<Outcome> {
  const fd = lockKitchen(ctx, true);
  try {
    ensureRelease?.();
    return await bindCodexLocked(ctx, clis, ui, choice);
  } finally { fs.closeSync(fd); }
}

/** Update already owns the lock, including the stopped-unit and release checks. */
export async function bindCodexLocked(ctx: Context, clis: CliFacts, ui: KitchenUI, choice?: LoginChoice): Promise<Outcome> {
  const { decl } = ctx;
  if (occupied(path.join(ctx.keep, 'retire.json')) || occupied(path.join(ctx.keep, 'retire-step')))
    throw new KitchenError('E_UNIT_CONFLICT', 'retirement is pending; finish connectome remove before login');
  if (cliChecks(decl, clis, ctx.uid).some(check => !check.ok))
    throw authError('the place of the sign-in, or the Codex CLI that this release runs, is no longer usable; run verify');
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
      ctx.changes.push('ChatGPT sign-in imported');
    } else {
      const before = fs.statSync(file, { throwIfNoEntry: false });
      try { await deviceCode(ctx, ui); }
      finally {
        const after = fs.statSync(file, { throwIfNoEntry: false });
        if (after && (!before || after.ino !== before.ino || after.ctimeMs !== before.ctimeMs)) ctx.changes.push('ChatGPT sign-in changed');
      }
    }
    confirmStopped(ctx);
  }
  confirmStatus(ctx);
  ui.success('Signed in to ChatGPT');
  return { status: 0, core: { changed: ctx.changes.length > 0, authenticated: true, changes: ctx.changes } };
}

/** Prefer the deployed policy, not a mutable declaration's tools or auth location. */
export async function login(caller: Caller, ui: KitchenUI): Promise<Outcome> {
  const { keep, uid } = caller, host = caller.host ?? realHost;
  const deployed = occupied(path.join(caller.layer.paths.root, 'current'));
  const noLogin = () => new KitchenError('E_CONTRACT',
    'nothing to sign in to: this agent does not use a ChatGPT subscription of its own; use the declared credentials source');
  const ctxBeforePrepare = deployed ? undefined : resolveCaller(caller);
  if (ctxBeforePrepare && !offersCodexLogin(ctxBeforePrepare.decl)) throw noLogin();
  const release = (() => {
    try {
      return ctxBeforePrepare ? matchingRelease(ctxBeforePrepare, null) : readCurrentRelease(locatorPath(keep), uid, host);
    } catch { return undefined; }
  })();
  if (!release) throw new KitchenError('E_NOT_PREPARED', 'login requires a valid prepared release');
  const { decl, policy } = release, clis = policy.agent_clis ?? {};
  if (!offersCodexLogin(decl)) throw noLogin();
  ui.section('Sign in');
  const choice = await chooseCodexAuth(ui);
  if (choice.method === 'api-key') throw new Error('unavailable login choice');
  ui.interview?.close();
  const ctx = { ...caller, decl, unit: unitName(decl) };
  return bindCodex(ctx, clis, ui, choice, () => {
    if (occupied(path.join(decl.paths.root, 'current')) !== deployed ||
        (deployed && readCurrentRelease(locatorPath(keep), uid, host).id !== release.id))
      throw new KitchenError('E_NOT_PREPARED', 'the deployed release changed during the login interview; retry');
  });
}

/** The same for an agent whose Host looks after itself: the Host reads the new sign-in at its next start. */
export async function loginHostAgent(caller: Caller, ui: KitchenUI): Promise<Outcome> {
  const ctx = resolveCaller(caller);
  if (!offersCodexLogin(ctx.decl)) throw new KitchenError('E_CONTRACT', 'nothing to sign in to: this agent does not use a ChatGPT subscription. To give it another key or another way to its model, run the install command again');
  ui.section('Sign in');
  ui.interview?.close();
  checkCodexHome(ctx.decl, ctx.uid, true);
  await deviceCode(ctx, ui);
  restartHostAgent(caller);
  return { status: 0, core: { changed: true } };
}
