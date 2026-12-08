import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { NangoError } from '../../nango/nango.service';

/**
 * A mail server host typed by a user is resolved here once, refused when it is
 * an internal address, and the checked IP is what the connection then uses (the
 * host name only goes to TLS as SNI). Resolving again at connect time would let
 * a DNS answer change in between (rebinding) and reach the internal network.
 */

const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
  ['2001:db8::', 32],
  ['64:ff9b::', 96],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6');
}

/** True for loopback, private, link-local, CGNAT, documentation, multicast and reserved addresses (IPv4-mapped IPv6 included). */
export function isInternalAddress(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (mapped) return blocked.check(mapped, 'ipv4');
  const family = isIP(ip);
  if (family === 4) return blocked.check(ip, 'ipv4');
  if (family === 6) return blocked.check(ip, 'ipv6');
  return true;
}

/**
 * The address to connect to for `host`. Every address the name resolves to must
 * be public (one internal answer is enough to refuse), unless `allowInternal`
 * (development, CUSTOM_EMAIL_ALLOW_PRIVATE_HOSTS).
 */
export async function resolveMailHost(host: string, allowInternal: boolean): Promise<string> {
  let addresses: { address: string }[];
  if (isIP(host)) {
    addresses = [{ address: host }];
  } else {
    try {
      addresses = await lookup(host, { all: true, verbatim: true });
    } catch {
      throw new NangoError('REJECTED', `The mail server ${host} could not be found. Check the server name.`, 404, null, 'HOST_NOT_FOUND');
    }
  }
  if (!addresses.length) throw new NangoError('REJECTED', `The mail server ${host} could not be found. Check the server name.`, 404, null, 'HOST_NOT_FOUND');
  if (!allowInternal && addresses.some((a) => isInternalAddress(a.address))) {
    throw new NangoError('REJECTED', `${host} points to a private network address. Use your mail provider's public server name.`, 400, null, 'HOST_PRIVATE');
  }
  return addresses[0].address;
}
