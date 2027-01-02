/**
 * A Gate for the rehearsals: one address and one token for both makers' models. usage: bun front.mjs <port> <port of the GPT side> <port of the
 * Claude side> <directory>. Without its token it answers 401, and 404 where it has nothing. Every request goes to <directory>/front.log: its path
 * and the token's first letters. /on/… sends on to another address, `beyond`, which keeps what reaches it in beyond.log.
 */
import fs from 'node:fs';
const [port, gpt, claude, dir] = process.argv.slice(2), TOKEN = 'placeholder-not-a-real-token';
fs.mkdirSync(dir, { recursive: true });
const keep = (file, line) => fs.appendFileSync(dir + '/' + file, line + '\n');
const given = headers => headers.get('x-api-key') ?? headers.get('authorization')?.replace(/^Bearer /u, '') ?? '';
Bun.serve({ port: +port + 5, hostname: '127.0.0.1', fetch: asked => { keep('beyond.log', new URL(asked.url).pathname + ' ' + given(asked.headers).slice(0, 12)); return Response.json({}); } });
Bun.serve({ port: +port, hostname: 'localhost', idleTimeout: 120, async fetch(asked) {
  const { pathname, search } = new URL(asked.url), token = given(asked.headers), [, side] = /^\/(codex|anthropic|on)\//u.exec(pathname) ?? [];
  keep('front.log', asked.method + ' ' + pathname + ' ' + (token.slice(0, 12) || 'none'));
  if (side === 'on') return new Response(null, { status: 307, headers: { location: 'http://127.0.0.1:' + (+port + 5) + pathname } });
  const rest = side && pathname.slice(side.length + 1);
  if (!side || !(side === 'codex' ? ['/responses', '/models'] : ['/v1/messages', '/v1/messages/count_tokens', '/v1/models']).includes(rest)) return Response.json({ error: { type: 'not_found', message: 'unknown inference route' } }, { status: 404 });
  if (token !== TOKEN) return Response.json({ type: 'error', error: { type: 'authentication_error', message: 'unknown gate token' } }, { status: 401 });
  const headers = new Headers(asked.headers); headers.delete('host'); headers.delete('accept-encoding');
  const answer = await fetch('http://localhost:' + (side === 'codex' ? gpt : claude) + (side === 'codex' ? pathname : rest) + search, { method: asked.method, headers, body: asked.method === 'POST' ? await asked.arrayBuffer() : undefined });
  return new Response(answer.body, { status: answer.status, headers: { 'content-type': answer.headers.get('content-type') ?? 'application/json' } });
} });
