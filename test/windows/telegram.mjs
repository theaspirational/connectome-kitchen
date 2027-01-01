/**
 * A stand-in for api.telegram.org with a certificate of the rehearsal's own CA. usage: bun telegram.mjs <directory> <the bot's token> <directory with its k.key and k.pem>
 * Each line that is put into <directory>/tg-in reaches the bot as a private message of user 123456789. Each call goes to tg.log.
 */
import fs from 'node:fs';
const [dir, token, here] = process.argv.slice(2), person = { id: 123456789, is_bot: false, first_name: 'Vera', language_code: 'en' }, chat = { id: 123456789, type: 'private', first_name: 'Vera' };
const me = { id: +token.split(':')[0], is_bot: true, first_name: 'Test', username: 'test_bot', can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false };
let update = 1, message = 100; const waiting = []; fs.writeFileSync(dir + '/tg-in', '');
setInterval(() => { const lines = fs.readFileSync(dir + '/tg-in', 'utf8').split('\n').filter(Boolean); if (!lines.length) return; fs.writeFileSync(dir + '/tg-in', '');
  for (const text of lines) waiting.push({ update_id: update++, message: { message_id: ++message, from: person, chat, date: Math.floor(Date.now() / 1000), text } }); }, 200);
Bun.serve({ port: 443, hostname: '127.0.0.1', idleTimeout: 200, tls: { key: Bun.file(here + '/k.key'), cert: Bun.file(here + '/k.pem') }, async fetch(r) {
  const [, bot, method] = /^\/bot([^/]+)\/(\w+)/.exec(new URL(r.url).pathname) ?? [], raw = await r.text();
  const body = /json/.test(r.headers.get('content-type') ?? '') ? JSON.parse(raw || '{}') : { form: raw.slice(0, 1500) };
  if (bot !== token) { fs.appendFileSync(dir + '/tg.log', 'UNAUTHORIZED ' + method + '\n'); return Response.json({ ok: false, error_code: 401, description: 'Unauthorized' }, { status: 401 }); }
  if (method !== 'getUpdates') fs.appendFileSync(dir + '/tg.log', method + ' ' + JSON.stringify(body) + '\n');
  if (method === 'getMe') return Response.json({ ok: true, result: me });
  if (method === 'getUpdates') {
    for (let i = 0; i < 50 && !waiting.some(u => u.update_id >= (body.offset ?? 0)); i++) await Bun.sleep(100);
    return Response.json({ ok: true, result: waiting.filter(u => u.update_id >= (body.offset ?? 0)) });
  }
  if (/^(send(Message|RichMessage|Document|Photo)|editMessage)/.test(method)) return Response.json({ ok: true, result: { message_id: ++message, from: me, chat, date: Math.floor(Date.now() / 1000), text: body.text ?? '', ...(method === 'sendDocument' ? { document: { file_id: 'f', file_unique_id: 'u' } } : {}) } });
  return Response.json({ ok: true, result: true });
} });
