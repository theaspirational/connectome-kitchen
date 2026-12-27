/**
 * Signing in to a ChatGPT subscription with a device code, without the Codex CLI: ask OpenAI for a code, show it to the
 * person, wait until they typed it in their browser, and exchange it for the tokens. pi and Hermes sign in the same way.
 *
 * connectome-host and connectome-kitchen hold the same copy of this file, comments included: connectome-kitchen signs in
 * at the installation, the Host from the chat. Change both together.
 *
 * The client ID is the Codex CLI's own, the only one these addresses take. Nothing here puts a token, a code or the text of
 * an answer into an error: what goes wrong is told by its HTTP status and OpenAI's short error code.
 */

export const CHATGPT_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
const ISSUER = 'https://auth.openai.com';
export const DEVICE_PAGE = ISSUER + '/codex/device';
const TOKEN_URL = ISSUER + '/oauth/token';
const CODE_LIFETIME_MS = 15 * 60_000;
const REQUEST_TIMEOUT_MS = 30_000;

/** `refused`: OpenAI said no, and the same request will not do better. `unavailable`: no answer, or one that may change. */
export type LoginProblem = 'refused' | 'unavailable' | 'expired' | 'cancelled';
export class ChatGptLoginError extends Error {
  constructor(readonly problem: LoginProblem, message: string, readonly code?: string) {
    super(message);
    this.name = 'ChatGptLoginError';
  }
}

export interface ChatGptTokens { access_token: string; refresh_token: string; id_token?: string }
export interface DeviceCode { page: string; userCode: string; deviceId: string; intervalMs: number }

type Json = Record<string, unknown>;
const isJson = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | undefined => typeof value === 'string' && value !== '' ? value : undefined;

/** OpenAI's own word for an error, when it is one short word: `{error: 'x'}`, `{error: {code: 'x'}}` or `{code: 'x'}`. */
function errorCode(body: unknown): string | undefined {
  const error = isJson(body) ? body.error ?? body.code : undefined;
  const code = isJson(error) ? error.code ?? error.type : error;
  return typeof code === 'string' && /^[a-z][a-z0-9_.-]{0,63}$/iu.test(code) ? code : undefined;
}

async function post(url: string, body: Json | URLSearchParams, signal?: AbortSignal, timeoutMs = REQUEST_TIMEOUT_MS): Promise<{ status: number; body: unknown }> {
  const limit = AbortSignal.timeout(timeoutMs);
  try {
    const form = body instanceof URLSearchParams;
    const response = await fetch(url, {
      method: 'POST', redirect: 'error', signal: signal ? AbortSignal.any([signal, limit]) : limit,
      headers: { accept: 'application/json', 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json' },
      body: form ? body.toString() : JSON.stringify(body),
    });
    const answer = await response.text();
    let parsed: unknown;
    try { parsed = JSON.parse(answer); } catch { /* a page of a proxy, say; its status is told */ }
    return { status: response.status, body: parsed };
  } catch {
    // What fetch says can hold the request; it adds nothing that helps the person.
    if (signal?.aborted) throw new ChatGptLoginError('cancelled', 'the sign-in was cancelled');
    throw new ChatGptLoginError('unavailable', limit.aborted ? 'auth.openai.com did not answer in time' : 'auth.openai.com could not be reached');
  }
}

const answered = (status: number, body: unknown) => {
  const code = errorCode(body);
  return 'auth.openai.com answered HTTP ' + status + (code ? ' (' + code + ')' : '');
};

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => { clearTimeout(timer); reject(new ChatGptLoginError('cancelled', 'the sign-in was cancelled')); };
    if (signal?.aborted) return reject(new ChatGptLoginError('cancelled', 'the sign-in was cancelled'));
    const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
    signal?.addEventListener('abort', stop, { once: true });
  });
}

export async function requestDeviceCode(signal?: AbortSignal): Promise<DeviceCode> {
  const { status, body } = await post(ISSUER + '/api/accounts/deviceauth/usercode', { client_id: CHATGPT_CLIENT_ID }, signal);
  if (status !== 200) throw new ChatGptLoginError(status === 429 || status >= 500 ? 'unavailable' : 'refused',
    status === 429 ? 'OpenAI takes no more sign-ins from here for a while; try again in a few minutes' : answered(status, body), errorCode(body));
  const answer = isJson(body) ? body : {};
  const deviceId = text(answer.device_auth_id), userCode = text(answer.user_code) ?? text(answer.usercode);
  // The code goes to a terminal and into an alert.
  if (!deviceId || !userCode || !/^[A-Za-z0-9-]{4,40}$/u.test(userCode)) throw new ChatGptLoginError('unavailable', 'auth.openai.com answered without a code');
  const seconds = Number(answer.interval);
  return { page: DEVICE_PAGE, userCode, deviceId, intervalMs: Math.min(60, Math.max(1, Number.isFinite(seconds) && seconds > 0 ? seconds : 5)) * 1000 };
}

/** Waits until the person has typed the code. `approved` is called then, before the new tokens are asked for. */
export async function finishDeviceLogin(device: DeviceCode, options: { signal?: AbortSignal; timeoutMs?: number; approved?: () => void } = {}): Promise<ChatGptTokens> {
  const { signal } = options, until = Date.now() + Math.min(options.timeoutMs ?? CODE_LIFETIME_MS, CODE_LIFETIME_MS);
  let every = device.intervalMs, grant: { code: string; verifier: string } | undefined;
  while (!grant) {
    const left = until - Date.now();
    if (left <= 0) throw new ChatGptLoginError('expired', 'the code was not typed in time');
    await pause(Math.min(every, left), signal);
    let answer: { status: number; body: unknown };
    try {
      answer = await post(ISSUER + '/api/accounts/deviceauth/token', { device_auth_id: device.deviceId, user_code: device.userCode }, signal);
    } catch (error) {
      // The person may be typing: a network that is away for a moment doesn't end it.
      if (error instanceof ChatGptLoginError && error.problem === 'unavailable') continue;
      throw error;
    }
    const { status, body } = answer, code = errorCode(body);
    if (status === 200 && isJson(body)) {
      const authorization = text(body.authorization_code), verifier = text(body.code_verifier);
      if (!authorization || !verifier) throw new ChatGptLoginError('unavailable', 'auth.openai.com answered without a grant');
      grant = { code: authorization, verifier };
    } else if (status === 429 || code === 'slow_down') every += 5000;
    // 403 and 404 are "not yet".
    else if (status !== 403 && status !== 404 && status < 500 && code !== 'deviceauth_authorization_pending')
      throw new ChatGptLoginError('refused', answered(status, body), code);
  }
  options.approved?.();
  const form = new URLSearchParams({ grant_type: 'authorization_code', client_id: CHATGPT_CLIENT_ID, code: grant.code,
    code_verifier: grant.verifier, redirect_uri: ISSUER + '/deviceauth/callback' });
  for (let tries = 1; ; tries++) {
    try { return await tokensFrom(form, signal); }
    catch (error) {
      if (tries === 3 || !(error instanceof ChatGptLoginError) || error.problem !== 'unavailable') throw error;
      await pause(1000 * tries, signal);
    }
  }
}

const FINAL = new Set(['refresh_token_expired', 'refresh_token_reused', 'refresh_token_invalidated']);

async function tokensFrom(form: URLSearchParams, signal?: AbortSignal, before?: string): Promise<ChatGptTokens> {
  const { status, body } = await post(TOKEN_URL, form, signal);
  const code = errorCode(body), renewal = before !== undefined;
  // A renewal that is refused costs the sign-in, so only what the Codex CLI takes for final counts: a country that is
  // blocked while the person travels, or the page of a proxy, is no word about the token.
  const final = status === 401 || (renewal ? FINAL.has(code ?? '') || (status === 400 && code === 'invalid_grant')
    : code !== undefined && (status === 400 || status === 403));
  if (status !== 200) throw new ChatGptLoginError(final ? 'refused' : 'unavailable', answered(status, body), code);
  const answer = isJson(body) ? body : {};
  const access_token = text(answer.access_token), refresh_token = text(answer.refresh_token) ?? before, id_token = text(answer.id_token);
  if (!access_token || !refresh_token) throw new ChatGptLoginError('unavailable', 'auth.openai.com answered without the tokens');
  return { access_token, refresh_token, ...(id_token ? { id_token } : {}) };
}

/** A refresh token is good for one renewal: keep what comes back before anything else is done. */
export function renewTokens(refreshToken: string): Promise<ChatGptTokens> {
  return tokensFrom(new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: CHATGPT_CLIENT_ID }), undefined, refreshToken);
}

/** Tells OpenAI to end a sign-in. Whoever calls it goes on without it when that fails. */
export async function revokeSignIn(refreshToken: string): Promise<void> {
  const { status, body } = await post(ISSUER + '/oauth/revoke',
    { token: refreshToken, token_type_hint: 'refresh_token', client_id: CHATGPT_CLIENT_ID }, undefined, 10_000);
  if (status < 200 || status > 299) throw new ChatGptLoginError('unavailable', answered(status, body), errorCode(body));
}

/** The claims of a token, unverified: it came from OpenAI over TLS, and OpenAI checks it again on every request. */
function claims(token: string | undefined): Json {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(token!.split('.')[1]!, 'base64url').toString('utf8'));
    return isJson(parsed) ? parsed : {};
  } catch { return {}; }
}
export function accountOf(tokens: { access_token: string; id_token?: string }): string | undefined {
  for (const token of [tokens.id_token, tokens.access_token]) {
    const auth = claims(token)['https://api.openai.com/auth'], id = isJson(auth) ? text(auth.chatgpt_account_id) : undefined;
    if (id) return id;
  }
  return undefined;
}
/** When an access token ends, in milliseconds, where it says so. */
export function expiryOf(accessToken: string): number | undefined {
  const { exp } = claims(accessToken);
  return typeof exp === 'number' && Number.isFinite(exp) ? exp * 1000 : undefined;
}

/** auth.json as the Codex CLI writes it, so that an agent goes on with the sign-in that it had, in either direction. */
export function signInDocument(tokens: ChatGptTokens, before: Json = {}): Json {
  const old = isJson(before.tokens) ? before.tokens : {}, account = accountOf(tokens) ?? text(old.account_id);
  return { OPENAI_API_KEY: null, ...before, auth_mode: 'chatgpt', tokens: { ...old, ...tokens, ...(account ? { account_id: account } : {}) },
    last_refresh: new Date().toISOString() };
}
