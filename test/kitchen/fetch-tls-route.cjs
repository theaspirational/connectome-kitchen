// Test-only address routing for the real CLI download's negative control. The declaration grammar
// forbids ports and IP literals; an unprivileged harness cannot bind 443. Map only the fixture
// hostname to the listener's ephemeral port, leaving TLS options (especially CA) untouched.
const tls = require('node:tls');
const fs = require('node:fs');
const { syncBuiltinESMExports } = require('node:module');
const host = process.env.KITCHEN_TEST_MIRROR_HOST;
if (!host?.startsWith('127.')) throw new Error('test mirror is not on loopback');
const port = Number(process.env.KITCHEN_TEST_MIRROR_PORT);
const routeLog = process.env.KITCHEN_TEST_ROUTE_LOG;
const connect = tls.connect;
tls.connect = function (options, ...rest) {
  if (options.host !== 'fixture.invalid' || Number(options.port) !== 443 || options.ca !== undefined)
    throw new Error('unexpected production TLS connect arguments');
  fs.appendFileSync(routeLog, 'production TLS connection routed to loopback; CA option absent\n');
  return connect.call(this, { ...options, host, port }, ...rest);
};
syncBuiltinESMExports();
