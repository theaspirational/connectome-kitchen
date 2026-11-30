// The fixture manager models systemd EnvironmentFile= delivery without evaluating it as shell.
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
const [file, command, ...argv] = process.argv.slice(2);
const env = { HOME: process.env.HOME, USER: process.env.USER, LOGNAME: process.env.LOGNAME,
  PATH: '/usr/local/bin:/usr/bin:/bin', XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR ?? '' };
for (const name of ['CODEX_HOME', 'CODEX_BINARY']) {
  if (process.env[name]) env[name] = process.env[name];
}
if (file) {
  let content;
  try { content = fs.readFileSync(file, 'utf8'); } catch { process.exit(1); }
  for (const line of content.split('\n').slice(0, -1)) {
    const match = /^([A-Z_][A-Z0-9_]*)="((?:[^"\\]|\\["\\])*)"$/u.exec(line);
    // An invalid fixture assignment can't put values in the child's env; let the local check report it.
    if (match) env[match[1]] = match[2].replace(/\\(["\\])/gu, '$1');
  }
}
const observe = process.env.KITCHEN_FIXTURE_PRESTART;
if (observe && pathIsEnv(command) && argv[0] === '-i') {
  const firstCommand = argv.findIndex((word, index) => index > 0 && !/^[A-Z_]+=/.test(word));
  // Run the *same* env -i prelude with env itself as its child. Record names, not values.
  const probe = spawnSync(command, [...argv.slice(0, firstCommand), command], { env, encoding: 'utf8' });
  const names = (probe.stdout ?? '').trim().split('\n').map(line => line.split('=', 1)[0]).sort();
  fs.appendFileSync(observe, JSON.stringify({ parent_has_provider_value: !!env.ANTHROPIC_API_KEY, child_names: names, status: probe.status }) + '\n');
}
function pathIsEnv(word) { return word === '/usr/bin/env' || word === '/bin/env'; }

if (process.env.KITCHEN_FIXTURE_HOST_PID) env.KITCHEN_FIXTURE_HOST_PID = process.env.KITCHEN_FIXTURE_HOST_PID;
const child = spawnSync(command, argv, { env, stdio: ['ignore', 'inherit', 'inherit'] });
process.exitCode = child.status ?? 1;
