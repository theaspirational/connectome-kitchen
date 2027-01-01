/**
 * The browser's only way onto the network: a proxy on this computer that looks a name up itself and connects to the very
 * address that it has checked. So no page, redirect, frame, script or second DNS answer reaches this computer's own services
 * (the agent's Web UI among them), the router or anything else of the home or office network.
 */
import dns from 'node:dns/promises';
import net from 'node:net';
import { isPublicAddress } from './address.mjs';

const HEAD_LIMIT = 64 * 1024;
const refuse = (socket, status, why) => { if (!socket.destroyed) socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(why)}\r\n\r\n${why}`); };

/** `lookup` and `allowed` are for the tests. */
export async function startProxy({ lookup = host => dns.lookup(host, { all: true }), allowed = address => isPublicAddress(address), onRefused = () => {} } = {}) {
  const sockets = new Set();
  const server = net.createServer(client => {
    sockets.add(client);
    client.on('close', () => sockets.delete(client)).on('error', () => client.destroy());
    client.setTimeout(30_000, () => client.destroy());
    let head = Buffer.alloc(0);
    const read = chunk => {
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf('\r\n\r\n');
      if (end < 0) { if (head.length > HEAD_LIMIT) client.destroy(); return; }
      client.off('data', read); client.pause(); client.setTimeout(0);
      void forward(client, head.subarray(0, end).toString('latin1'), head.subarray(end + 4)).catch(() => client.destroy());
    };
    client.on('data', read);
  });
  async function forward(client, head, rest) {
    const [line, ...fields] = head.split('\r\n'), [method, target] = line.split(' ');
    let url;
    try { url = new URL(method === 'CONNECT' ? 'https://' + target : target); } catch { return refuse(client, '400 Bad Request', 'Not an address.'); }
    if (method !== 'CONNECT' && url.protocol !== 'http:') return refuse(client, '400 Bad Request', 'Not an address of the web.');
    const host = url.hostname.replace(/^\[(.*)\]$/u, '$1'), port = Number(url.port || (method === 'CONNECT' ? 443 : 80));
    let found;
    try { found = net.isIP(host) ? [{ address: host }] : await lookup(host); } catch { return refuse(client, '502 Bad Gateway', 'There is no ' + host + '.'); }
    // One private answer refuses the name, as it does in the Host.
    if (!found.length || found.some(({ address }) => !allowed(address, port))) {
      onRefused(host);
      return refuse(client, '403 Forbidden', host + ' is on this computer or in its own network, where the agent\'s browser does not go.');
    }
    const upstream = net.connect({ host: found[0].address, port });
    sockets.add(upstream);
    upstream.on('close', () => { sockets.delete(upstream); client.destroy(); });
    client.on('close', () => upstream.destroy());
    upstream.on('error', () => refuse(client, '502 Bad Gateway', host + ' does not answer.'));
    upstream.once('connect', () => {
      if (method === 'CONNECT') client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      // One request for each connection: the next one may be for another host, and is to be looked at too.
      else upstream.write([`${method} ${url.pathname}${url.search} HTTP/1.1`, ...fields.filter(field => !/^(?:proxy-[\w-]+|connection|keep-alive):/iu.test(field)), 'Connection: close'].join('\r\n') + '\r\n\r\n', 'latin1');
      if (rest.length) upstream.write(rest);
      client.pipe(upstream); upstream.pipe(client);
    });
  }
  await new Promise((done, no) => server.once('error', no).listen(0, '127.0.0.1', done));
  return { url: 'http://127.0.0.1:' + server.address().port, close: () => { for (const socket of sockets) socket.destroy(); server.close(); } };
}
