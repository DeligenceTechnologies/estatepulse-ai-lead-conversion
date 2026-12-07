import { describe, expect, it } from 'vitest';
import { serversTyped } from './custom-email.types';
import { discoverServers, firstAnswering, parseAutoconfig, probeCandidates, type DiscoveryDeps } from './mail-discovery';

/** A fake network: MX, SRV, addresses, reverse names, autoconfig bodies and the hosts that answer TLS on each port. */
function net(opts: {
  mx?: string[];
  srv?: Record<string, { name: string; port: number; priority?: number; weight?: number }[]>;
  ips?: Record<string, string[]>;
  ptr?: Record<string, string[]>;
  files?: Record<string, string>;
  tls?: Record<number, string[]>;
  slow?: string[];
}): DiscoveryDeps & { probed: string[] } {
  const probed: string[] = [];
  return {
    probed,
    resolveMx: async () => opts.mx ?? [],
    resolveSrv: async (name) => (opts.srv?.[name] ?? []).map((r) => ({ priority: 0, weight: 0, ...r })),
    addresses: async (host) => opts.ips?.[host] ?? [],
    reverse: async (ip) => opts.ptr?.[ip] ?? [],
    fetchText: async (url) => opts.files?.[url] ?? null,
    probeTls: async (host, port) => {
      probed.push(`${host}:${port}`);
      if (opts.slow?.includes(host)) await new Promise((r) => setTimeout(r, 30));
      return (opts.tls?.[port] ?? []).includes(host);
    },
  };
}

const AUTOCONFIG = `<?xml version="1.0"?>
<clientConfig version="1.1"><emailProvider id="example.com">
  <incomingServer type="pop3"><hostname>pop.example.com</hostname><port>995</port><socketType>SSL</socketType></incomingServer>
  <incomingServer type="imap"><hostname>%EMAILDOMAIN%.mailhost.net</hostname><port>993</port><socketType>SSL</socketType></incomingServer>
  <outgoingServer type="smtp"><hostname>smtp.mailhost.net</hostname><port>587</port><socketType>STARTTLS</socketType></outgoingServer>
</emailProvider></clientConfig>`;

describe('discoverServers', () => {
  it('uses fixed servers for well-known providers without touching the network', async () => {
    const n = net({});
    const found = await discoverServers('someone@yahoo.com', n);
    expect(found).toMatchObject({ source: 'known', imap: { host: 'imap.mail.yahoo.com', port: 993 }, smtp: { host: 'smtp.mail.yahoo.com' } });
    expect(n.probed).toEqual([]);
  });

  it('recognises Google Workspace and Microsoft 365 custom domains by MX', async () => {
    expect((await discoverServers('a@acme.com', net({ mx: ['aspmx.l.google.com'] }))).imap.host).toBe('imap.gmail.com');
    const ms = await discoverServers('a@acme.com', net({ mx: ['acme-com.mail.protection.outlook.com'] }));
    expect(ms).toMatchObject({ source: 'mx', imap: { host: 'outlook.office365.com' }, smtp: { host: 'smtp.office365.com', port: 587, secure: false } });
  });

  it('reads the domain autoconfig file (placeholders filled, POP skipped)', async () => {
    const found = await discoverServers('a@example.com', net({ files: { 'https://autoconfig.example.com/mail/config-v1.1.xml': AUTOCONFIG } }));
    expect(found).toEqual({
      source: 'autoconfig',
      imap: { host: 'example.com.mailhost.net', port: 993, secure: true },
      smtp: { host: 'smtp.mailhost.net', port: 587, secure: false },
    });
  });

  it('uses SRV records when there is no autoconfig', async () => {
    const found = await discoverServers(
      'a@example.com',
      net({ srv: { '_imaps._tcp.example.com': [{ name: 'imap.host.net.', port: 993 }], '_submission._tcp.example.com': [{ name: 'smtp.host.net', port: 587 }] } }),
    );
    expect(found).toEqual({ source: 'srv', imap: { host: 'imap.host.net', port: 993, secure: true }, smtp: { host: 'smtp.host.net', port: 587, secure: false } });
  });

  it('finds the real server behind a proxied mail.<domain> through the reverse DNS of the MX address', async () => {
    // The deligence.com case: mail.<domain> is behind Cloudflare, the MX points at the hosting VPS.
    const n = net({
      mx: ['_dc-mx.6f334efc4129.example.com'],
      ips: { '_dc-mx.6f334efc4129.example.com': ['173.247.244.96'] },
      ptr: { '173.247.244.96': ['vps112341.inmotionhosting.com'] },
      tls: { 993: ['vps112341.inmotionhosting.com'], 465: ['vps112341.inmotionhosting.com'] },
    });
    const found = await discoverServers('ana@example.com', n);
    expect(found).toEqual({
      source: 'probe',
      imap: { host: 'vps112341.inmotionhosting.com', port: 993, secure: true },
      smtp: { host: 'vps112341.inmotionhosting.com', port: 465, secure: true },
    });
    // The underscore MX name is never a candidate (not a host name a certificate can be issued for).
    expect(n.probed.some((p) => p.startsWith('_dc-mx'))).toBe(false);
  });

  it('prefers mail.<domain> when it answers, and falls back to STARTTLS 587 when no host has TLS on 465', async () => {
    const found = await discoverServers('a@example.com', net({ tls: { 993: ['mail.example.com', 'example.com'] } }));
    expect(found.imap.host).toBe('mail.example.com');
    expect(found.smtp).toEqual({ host: 'mail.example.com', port: 587, secure: false });
  });

  it('says the server was not found when nothing answers', async () => {
    await expect(discoverServers('a@example.com', net({}))).rejects.toMatchObject({ kind: 'REJECTED', detail: 'NOT_FOUND' });
    await expect(discoverServers('not-an-email', net({}))).rejects.toMatchObject({ detail: 'NOT_FOUND' });
  });
});

describe('firstAnswering', () => {
  it('returns the first host in order that answers, not the fastest', async () => {
    const n = net({ tls: { 993: ['a.com', 'b.com'] }, slow: ['a.com'] });
    expect(await firstAnswering(['a.com', 'b.com'], 993, n)).toBe('a.com');
  });

  it('does not wait for later hosts once an earlier one answered', async () => {
    let slowDone = false;
    const deps = {
      probeTls: async (host: string) => {
        if (host === 'late.com') {
          await new Promise((r) => setTimeout(r, 200));
          slowDone = true;
          return false;
        }
        return host === 'first.com';
      },
    };
    expect(await firstAnswering(['first.com', 'late.com'], 993, deps)).toBe('first.com');
    expect(slowDone).toBe(false);
  });

  it('is null when none answers, also for an empty list', async () => {
    expect(await firstAnswering(['a.com'], 993, net({}))).toBeNull();
    expect(await firstAnswering([], 993, net({}))).toBeNull();
  });
});

describe('probeCandidates and parseAutoconfig', () => {
  it('orders, dedupes and drops names that are not host names', () => {
    expect(probeCandidates('example.com', ['MX.example.com.', '_dc-mx.x.example.com'], ['vps1.host.net', 'mx.example.com'], 'imap')).toEqual([
      'mail.example.com',
      'imap.example.com',
      'example.com',
      'mx.example.com',
      'vps1.host.net',
    ]);
  });

  it('ignores servers on ports that are not mail ports', () => {
    const xml = AUTOCONFIG.replace('<port>993</port>', '<port>22</port>');
    expect(parseAutoconfig(xml, 'a@example.com')).toBeNull();
  });
});

describe('serversTyped', () => {
  it('is true only when a server name was typed', () => {
    expect(serversTyped({ email: 'a@b.com', password: 'x' })).toBe(false);
    expect(serversTyped({ imap: { host: '  ' }, smtp: {} })).toBe(false);
    expect(serversTyped({ imap: { host: 'mail.b.com' } })).toBe(true);
  });
});
