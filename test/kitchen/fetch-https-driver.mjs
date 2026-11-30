// Both CA injections live here, not in the public CLI. The production environment never sees them.
import fs from 'node:fs';
import { main, httpsTransport } from '../../dist/kitchen-0.1.0.mjs';

const [certificate, host, port, ...argv] = process.argv.slice(2);
if (!host.startsWith('127.')) throw new Error('test mirror is not on loopback');
const endpoint = 'https://' + host + ':' + port;
const ca = fs.readFileSync(certificate);
const transport = httpsTransport(undefined, ca);
const git = args => ['-c', 'http.sslCAInfo=' + certificate, ...args.map(arg => {
  if (!arg.startsWith('https://')) return arg;
  if (arg !== 'https://fixture.invalid/mirror.git') throw new Error('e2e Git refuses non-fixture address');
  return endpoint + '/mirror.git';
})];
process.umask(0o022);
process.exitCode = await main(argv, {
  newSeams: { git },
  fetchSeams: {
    git,
    async transport(url) {
      if (url.origin !== 'https://fixture.invalid') throw new Error('e2e download refuses non-fixture address');
      return transport(new URL(url.pathname + url.search, endpoint));
    },
  },
});
