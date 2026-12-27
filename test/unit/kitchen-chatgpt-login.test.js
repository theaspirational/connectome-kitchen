// The agent's own ChatGPT sign-in against a stand-in for OpenAI: invented tokens, no network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { codexHome, resolveAgentClis } from '../../dist/kitchen/agent-cli.js';
import { accountOf } from '../../dist/kitchen/chatgpt-login.js';
import { deviceCode } from '../../dist/kitchen/login.js';

const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = (name, account) => [part({}), part({ name, ...(account && { 'https://api.openai.com/auth': { chatgpt_account_id: account } }) }), 'x'].join('.');

function world(t, answers = {}) {
  // The object reader checks real ancestors, so /tmp is not suitable.
  const home = fs.mkdtempSync(path.join(os.homedir(), '.kitchen-login-test-')), through = globalThis.fetch, asked = [], shown = [];
  t.after(() => { globalThis.fetch = through; fs.rmSync(home, { recursive: true, force: true }); });
  globalThis.fetch = async (url, init) => {
    const { host, pathname } = new URL(url), name = pathname.split('/').at(-1);
    assert.equal(host, 'auth.openai.com');
    const nth = asked.filter(each => each.name === name).length;
    asked.push({ name, body: init.body });
    const answer = answers[name]?.(nth) ?? { usercode: { device_auth_id: 'device', user_code: 'TEST-CODE1', interval: 1 },
      token: pathname.startsWith('/oauth') ? { access_token: token('access'), refresh_token: 'refresh-new', id_token: token('id', 'account-one') } : { authorization_code: 'grant', code_verifier: 'verifier' } }[name];
    return answer instanceof Response ? answer : Response.json(answer);
  };
  const decl = { home, paths: { state: path.join(home, 'state'), root: home }, user: os.userInfo().username, launch: 'service', tools: {}, agent: { provider: 'openai-codex', model: 'gpt-5.4', binding: 'codex' } };
  const dir = codexHome(decl), file = path.join(dir, 'auth.json');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const say = text => { shown.push(text); };
  return { ctx: { decl, uid: process.getuid(), changes: [], keep: path.join(home, 'keep') }, ui: { note: say, plain: say, success: say }, dir, file, asked, shown };
}
const signedIn = (w, refresh_token = 'refresh-old') => fs.writeFileSync(w.file, JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 'old', refresh_token } }), { mode: 0o600 });

test('a ChatGPT subscription needs no Codex CLI', async t => {
  const { ctx } = world(t);
  assert.deepEqual(await resolveAgentClis(ctx.decl, ctx.uid, ctx.keep, {}), {});
});

test('the page and the code are shown, and the tokens are kept as the Codex CLI keeps them', async t => {
  const w = world(t);
  await deviceCode(w.ctx, w.ui);
  assert.ok(w.shown.includes('  https://auth.openai.com/codex/device') && w.shown.includes('  TEST-CODE1'));
  const kept = JSON.parse(fs.readFileSync(w.file, 'utf8'));
  assert.deepEqual([kept.auth_mode, kept.OPENAI_API_KEY, kept.tokens.refresh_token, kept.tokens.account_id], ['chatgpt', null, 'refresh-new', 'account-one']);
  assert.equal(accountOf(kept.tokens), 'account-one');
  assert.equal(fs.statSync(w.file).mode & 0o777, 0o600);
  assert.deepEqual(w.asked.map(each => each.name), ['usercode', 'token', 'token']);
  assert.deepEqual(fs.readdirSync(w.dir), ['auth.json']);
  assert.doesNotMatch(w.shown.join('\n'), /refresh-new|access/u);
});

test('an earlier sign-in stays good when the new one fails after the code was typed', async t => {
  const w = world(t, { token: nth => nth ? new Response('no', { status: 503 }) : undefined });
  signedIn(w);
  await assert.rejects(deviceCode(w.ctx, w.ui), error => error.code === 'E_SECRETS' && /HTTP 503/u.test(error.detail));
  assert.deepEqual(w.asked.map(each => each.name), ['usercode', 'token', 'token', 'token', 'token']);
  assert.equal(JSON.parse(fs.readFileSync(w.file, 'utf8')).tokens.refresh_token, 'refresh-old');
});

test('Ctrl-C and a refusal leave the earlier sign-in, and nothing of the answer is told', async t => {
  const w = world(t, { token: () => new Response('', { status: 403 }) });
  signedIn(w);
  setTimeout(() => process.emit('SIGINT'), 300);
  await assert.rejects(deviceCode(w.ctx, w.ui), { code: 'E_SECRETS', detail: 'the sign-in was cancelled' });
  assert.equal(process.listenerCount('SIGINT'), 0);
  const refused = world(t, { usercode: () => Response.json({ error: { code: 'device_code_disabled', message: 'PRIVATE' } }, { status: 400 }) });
  await assert.rejects(deviceCode(refused.ctx, refused.ui), error => /HTTP 400 \(device_code_disabled\).*allow device codes/u.test(error.detail) && !/PRIVATE/u.test(error.detail));
  assert.equal(JSON.parse(fs.readFileSync(w.file, 'utf8')).tokens.refresh_token, 'refresh-old');
  assert.deepEqual(refused.asked.length, 1);
});
