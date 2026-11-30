// Run the public bundle with an in-process fake npm transport. No fallback and no network.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { main } from '../../dist/kitchen-0.1.0.mjs';

const [fixture, ...argv] = process.argv.slice(2);
const registry = JSON.parse(fs.readFileSync(path.join(fixture, 'registry.json'), 'utf8'));
const base = '/@openai/codex';
const body = value => Buffer.from(JSON.stringify(value));
const cycle = process.env.KITCHEN_TEST_UPDATE_CYCLE;
process.exitCode = await main(argv, {
  ...(cycle && { secretSeams: { engineRequest(body) {
    // The old route has passed preflight and start's preliminary checks. Cycle
    // the manager immediately before the engine reaches its activation gate.
    if (body.get('request')?.get('phase') !== 'activate') return;
    const ctl = path.join(fixture, 'tools', 'systemctl');
    for (const verb of ['start', 'stop']) execFileSync(ctl, ['--user', verb, cycle], { stdio: 'ignore' });
  } } }),
  fetchSeams: { async transport(url) {
  fs.appendFileSync(path.join(fixture, 'registry-requests'), url.pathname + '\n');
  if (url.origin !== 'https://registry.npmjs.org' || registry.offline) throw new Error('fake registry offline');
  const version = /^\/@openai\/codex\/(?:-\/codex-)?([0-9.]+)-linux-x64(?:\.tgz)?$/u.exec(url.pathname)?.[1];
  let bytes;
  if (url.pathname === base + '/latest') bytes = body({ name: '@openai/codex', version: registry.latest });
  else if (version) {
    const archive = path.join(fixture, 'codex-' + version + '.tgz');
    if (url.pathname.endsWith('.tgz')) {
      const stream = fs.createReadStream(archive);
      return { status: 200, headers: new Headers(), async cancel() { stream.destroy(); }, body: stream };
    }
    const sri = createHash('sha512');
    if (registry.badIntegrity) sri.update('not the archive');
    else for await (const chunk of fs.createReadStream(archive)) sri.update(chunk);
    bytes = body({
      name: '@openai/codex', version: version + '-linux-x64',
      dist: { integrity: 'sha512-' + sri.digest('base64') },
    });
  } else throw new Error('unknown fake registry path');
  return { status: 200, headers: new Headers(), async cancel() {} , body: (async function* () { yield bytes; })() };
} } });
