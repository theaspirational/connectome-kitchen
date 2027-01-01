/** Stands in for auth.openai.com's sign-in with a code: the code is taken at the second asking. usage: bun auth.mjs <port> <log> */
import fs from 'node:fs';
const [port, log] = process.argv.slice(2); let asked = 0;
Bun.serve({ port: +port, hostname: '127.0.0.1', fetch(request) {
  const { pathname } = new URL(request.url); fs.appendFileSync(log, pathname + '\n');
  if (pathname.endsWith('/usercode')) return Response.json({ device_auth_id: 'device-1', user_code: 'ABCD-EFGH', interval: '1' });
  if (pathname.endsWith('/deviceauth/token')) return ++asked % 2 ? Response.json({}, { status: 403 }) : Response.json({ authorization_code: 'grant', code_verifier: 'verifier' });
  return Response.json({ access_token: 'access-token-of-the-rehearsal', refresh_token: 'refresh-token-of-the-rehearsal' });
} });
