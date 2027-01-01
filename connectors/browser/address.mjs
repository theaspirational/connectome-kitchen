/** Which addresses are on the public internet, and not in a network that this computer itself is in. The same ranges as the Host's own reader of web pages has (its src/modules/fetch-http.ts). */
import { BlockList, isIP } from 'node:net';
import { networkInterfaces } from 'node:os';

const NOT_PUBLIC = new BlockList(), EMBEDS_IPV4 = new BlockList();
for (const [address, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['168.63.129.16', 32], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]])
  NOT_PUBLIC.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [['::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]])
  NOT_PUBLIC.addSubnet(address, prefix, 'ipv6');
// NAT64 and IPv4-translated addresses stand for the IPv4 address in their last 32 bits.
for (const address of ['64:ff9b::', '::ffff:0:0:0']) EMBEDS_IPV4.addSubnet(address, 96, 'ipv6');

/** The eight groups of an IPv6 address. */
function groups(address) {
  const words = address.replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/u, (_, a, b, c, d) => ((a << 8) | b).toString(16) + ':' + ((c << 8) | d).toString(16));
  const [head, tail] = words.split('::'), list = part => part ? part.split(':').map(word => parseInt(word, 16)) : [];
  const before = list(head), after = list(tail);
  return tail === undefined ? before : [...before, ...Array(8 - before.length - after.length).fill(0), ...after];
}
export function isPublicAddress(address, interfaces = networkInterfaces()) {
  const bare = address.split('%')[0], family = isIP(bare);
  if (!family) return false;
  if (family === 6) {
    const all = groups(bare), v4 = `${all[6] >> 8}.${all[6] & 255}.${all[7] >> 8}.${all[7] & 255}`;
    if (EMBEDS_IPV4.check(bare, 'ipv6') || (all.slice(0, 5).every(group => group === 0) && all[5] === 0xffff)) return isPublicAddress(v4, interfaces);
  }
  // With IPv6 the devices of a home have public addresses, beside this computer's own.
  const kind = family === 4 ? 'ipv4' : 'ipv6', near = new BlockList();
  for (const entry of Object.values(interfaces).flat()) {
    const own = entry.address.split('%')[0], size = Number(entry.cidr?.split('/')[1]);
    if (isIP(own) !== family) continue;
    near.addAddress(own, kind);
    // A tunnel may say that the whole internet is its network.
    if (size >= (family === 4 ? 8 : 32)) near.addSubnet(own, size, kind);
  }
  return !near.check(bare, kind) && !NOT_PUBLIC.check(bare, kind);
}
