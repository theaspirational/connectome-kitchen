// Run either engine at the same literal paths; no Kitchen or adapter logic differs between runs.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const [source, config, policy, action] = process.argv.slice(2);
const dist = pathToFileURL(source + '/');
const { dispatch, ContractError } = await import(new URL('engine.js', dist));
const { canonical } = await import(new URL('pylike/pydump.js', dist));
const { loads } = await import(new URL('pylike/pyjson.js', dist));
const { realHost } = await import(new URL('io/host.js', dist));
const data = loads(fs.readFileSync(config, 'utf8'));
const request = data.get('request');
request.delete('phase'); // The apply comparison exercises the default 'both'.
if (action !== 'apply') data.set('command', 'retire');
if (action === 'retire-with-phase') request.set('phase', 'both');
const options = {
  host: realHost, release_policy: policy,
  adapter: [process.execPath, '/dev/null'],
  run(argv, opts) {
    if (opts?.adapter) throw new Error('unexpected cook on a retained build');
    return run(argv, opts);
  },
};
const { run } = await import(new URL('deploy.js', dist));
try {
  const [receipt, status] = dispatch(data, null, options);
  console.log(canonical(receipt));
  process.exitCode = status;
} catch (error) {
  if (!(error instanceof ContractError)) throw error;
  console.log(JSON.stringify({ error_code: 'E_CONTRACT' }));
  process.exitCode = 2;
}
