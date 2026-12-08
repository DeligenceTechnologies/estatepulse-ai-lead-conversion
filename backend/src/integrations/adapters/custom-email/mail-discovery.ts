import { promises as dns } from 'node:dns';
import { request } from 'node:https';
import { connect as tlsConnect } from 'node:tls';
import { NangoError } from '../../nango/nango.service';
import { IMAP_PORTS, SMTP_PORTS, isHostName, type MailServer } from './custom-email.types';
import { resolveMailHost } from './net-guard';

/**
 * Finds a mailbox's IMAP and SMTP servers from the address alone, so the owner
 * only types an email and a password. Tried in order, first answer wins:
 *  1. well-known providers by domain (Zoho, Yahoo, iCloud, Outlook.com…);
 *  2. well-known providers by MX (Google Workspace, Microsoft 365, Zoho);
 *  3. the domain's own autoconfig file (cPanel publishes one on many hosts);
 *  4. SRV records (RFC 6186);
 *  5. probing host names: mail./imap./smtp.<domain>, the domain, the MX hosts,
 *     and the reverse-DNS name of each MX address. The last one finds shared and
 *     VPS hosting whose mail.<domain> is behind a web proxy (Cloudflare), e.g.
 *     vps123.inmotionhosting.com.
 * A probe is a TLS handshake with the certificate checked against the name, so
 * a host is only picked when it really serves mail under that name. The login
 * itself is checked afterwards by the caller.
 *
 * Every connection goes through resolveMailHost (no private addresses) and uses
 * only mail ports. Nothing here sees the password. The domain is only sent to
 * the domain's own DNS and hosts, never to a third-party lookup service.
 */

const PROBE_TIMEOUT_MS = 4_000;
const FETCH_TIMEOUT_MS = 4_000;
const MAX_AUTOCONFIG_BYTES = 64 * 1024;
const MAX_PROBED_HOSTS = 12;

export interface DiscoveredServers {
  imap: MailServer;
  smtp: MailServer;
  /** How they were found, for the connection's metadata and logs. */
  source: 'known' | 'mx' | 'autoconfig' | 'srv' | 'probe';
}

const tls993 = (host: string): MailServer => ({ host, port: 993, secure: true });
const tls465 = (host: string): MailServer => ({ host, port: 465, secure: true });
const starttls587 = (host: string): MailServer => ({ host, port: 587, secure: false });

const MICROSOFT = { imap: tls993('outlook.office365.com'), smtp: starttls587('smtp.office365.com') };
const GOOGLE = { imap: tls993('imap.gmail.com'), smtp: tls465('smtp.gmail.com') };
const ZOHO = { imap: tls993('imap.zoho.com'), smtp: tls465('smtp.zoho.com') };

/** Providers whose servers are fixed, by the address's domain. */
const KNOWN_DOMAINS: Record<string, { imap: MailServer; smtp: MailServer }> = {
  'gmail.com': GOOGLE,
  'googlemail.com': GOOGLE,
  'outlook.com': MICROSOFT,
  'hotmail.com': MICROSOFT,
  'live.com': MICROSOFT,
  'msn.com': MICROSOFT,
  'yahoo.com': { imap: tls993('imap.mail.yahoo.com'), smtp: tls465('smtp.mail.yahoo.com') },
  'ymail.com': { imap: tls993('imap.mail.yahoo.com'), smtp: tls465('smtp.mail.yahoo.com') },
  'icloud.com': { imap: tls993('imap.mail.me.com'), smtp: starttls587('smtp.mail.me.com') },
  'me.com': { imap: tls993('imap.mail.me.com'), smtp: starttls587('smtp.mail.me.com') },
  'mac.com': { imap: tls993('imap.mail.me.com'), smtp: starttls587('smtp.mail.me.com') },
  'aol.com': { imap: tls993('imap.aol.com'), smtp: tls465('smtp.aol.com') },
  'zoho.com': ZOHO,
  'zohomail.com': ZOHO,
  'gmx.com': { imap: tls993('imap.gmx.com'), smtp: tls465('mail.gmx.com') },
  'fastmail.com': { imap: tls993('imap.fastmail.com'), smtp: tls465('smtp.fastmail.com') },
  'yandex.com': { imap: tls993('imap.yandex.com'), smtp: tls465('smtp.yandex.com') },
};

/** Providers recognised by where the domain's mail goes (custom domains on Google Workspace, Microsoft 365, Zoho). */
function knownByMx(mxHosts: string[]): { imap: MailServer; smtp: MailServer } | null {
  for (const mx of mxHosts) {
    if (/(^|\.)(google\.com|googlemail\.com)$/.test(mx)) return GOOGLE;
    if (/\.mail\.protection\.outlook\.com$/.test(mx)) return MICROSOFT;
    if (/(^|\.)zoho(mail)?\.(com|eu|in|com\.au|jp)$/.test(mx)) return ZOHO;
  }
  return null;
}

/** Names worth probing, in preference order, deduplicated and limited. */
export function probeCandidates(domain: string, mxHosts: string[], mxNames: string[], kind: 'imap' | 'smtp'): string[] {
  const first = kind === 'imap' ? [`mail.${domain}`, `imap.${domain}`] : [`mail.${domain}`, `smtp.${domain}`];
  const all = [...first, domain, ...mxHosts, ...mxNames].map((h) => h.toLowerCase().replace(/\.$/, ''));
  return [...new Set(all)].filter(isHostName).slice(0, MAX_PROBED_HOSTS);
}

/** Parses a Thunderbird-style autoconfig file (config-v1.1.xml): the first IMAP and SMTP server it lists. */
export function parseAutoconfig(xml: string, email: string): { imap: MailServer; smtp: MailServer } | null {
  const [local, domain] = email.split('@');
  const fill = (v: string) => v.replace(/%EMAILDOMAIN%/g, domain).replace(/%EMAILLOCALPART%/g, local).replace(/%EMAILADDRESS%/g, email).trim().toLowerCase();
  const pick = (tag: 'incomingServer' | 'outgoingServer', type: 'imap' | 'smtp', ports: readonly number[]): MailServer | null => {
    const re = new RegExp(`<${tag}[^>]*type=["']${type}["'][^>]*>([\\s\\S]*?)</${tag}>`, 'gi');
    for (const m of xml.matchAll(re)) {
      const body = m[1];
      const host = fill(/<hostname>([^<]+)<\/hostname>/i.exec(body)?.[1] ?? '');
      const port = Number(/<port>(\d+)<\/port>/i.exec(body)?.[1]);
      const socket = (/<socketType>([^<]+)<\/socketType>/i.exec(body)?.[1] ?? '').trim().toUpperCase();
      if (!isHostName(host) || !ports.includes(port) || (socket !== 'SSL' && socket !== 'STARTTLS')) continue;
      return { host, port, secure: socket === 'SSL' };
    }
    return null;
  };
  const imap = pick('incomingServer', 'imap', IMAP_PORTS);
  const smtp = pick('outgoingServer', 'smtp', SMTP_PORTS);
  return imap && smtp ? { imap, smtp } : null;
}

export interface DiscoveryDeps {
  resolveMx(domain: string): Promise<string[]>;
  resolveSrv(name: string): Promise<{ name: string; port: number; priority: number; weight: number }[]>;
  /** Addresses of a host (public only when !allowInternal). */
  addresses(host: string): Promise<string[]>;
  reverse(ip: string): Promise<string[]>;
  /** GET over HTTPS, no redirects, size capped; null on any failure. */
  fetchText(url: string): Promise<string | null>;
  /** True when `host:port` completes a TLS handshake with a certificate valid for `host`. */
  probeTls(host: string, port: number): Promise<boolean>;
}

/** The servers for `email`, or a DISCOVERY_FAILED error the form answers by asking for them. */
export async function discoverServers(email: string, deps: DiscoveryDeps): Promise<DiscoveredServers> {
  const domain = (email.split('@')[1] ?? '').toLowerCase();
  if (!isHostName(domain)) throw notFound(domain || email);

  const known = KNOWN_DOMAINS[domain];
  if (known) return { ...known, source: 'known' };

  // Everything starts at once: the probes run while the autoconfig file and SRV records are looked up,
  // and are only used when neither of those answers.
  const autoconfigP = fetchAutoconfig(domain, email, deps);
  const srvP = fromSrv(domain, deps);
  const mxHosts = await deps.resolveMx(domain).catch(() => [] as string[]);
  const byMx = knownByMx(mxHosts);
  if (byMx) return { ...byMx, source: 'mx' };
  const probedP = probe(domain, mxHosts, deps);
  // Unobserved rejections must not escape when an earlier source wins.
  probedP.catch(() => undefined);

  const autoconfig = await autoconfigP;
  if (autoconfig) return { ...autoconfig, source: 'autoconfig' };
  const srv = await srvP;
  if (srv) return { ...srv, source: 'srv' };
  const probed = await probedP;
  if (!probed) throw notFound(domain);
  return { ...probed, source: 'probe' };
}

/** Host names probed with TLS handshakes, including the reverse-DNS names of the MX addresses. */
async function probe(domain: string, mxHosts: string[], deps: DiscoveryDeps): Promise<{ imap: MailServer; smtp: MailServer } | null> {
  const mxNames = (
    await Promise.all(
      mxHosts.slice(0, 3).map(async (mx) => {
        const ips = await deps.addresses(mx).catch(() => [] as string[]);
        const names = await Promise.all(ips.slice(0, 2).map((ip) => deps.reverse(ip).catch(() => [] as string[])));
        return names.flat();
      }),
    )
  ).flat();
  const imapHost = await firstAnswering(probeCandidates(domain, mxHosts, mxNames, 'imap'), 993, deps);
  if (!imapHost) return null;
  const smtpCandidates = [imapHost, ...probeCandidates(domain, mxHosts, mxNames, 'smtp').filter((h) => h !== imapHost)];
  const smtpHost = await firstAnswering(smtpCandidates, 465, deps);
  // No TLS on 465 anywhere: submission with STARTTLS on the IMAP host; the login check that follows confirms it.
  return { imap: tls993(imapHost), smtp: smtpHost ? tls465(smtpHost) : starttls587(imapHost) };
}

/**
 * Probes every host at once; the first in preference order that answers wins
 * (not the fastest). Settles as soon as that is known: a host answers and every
 * host before it has failed.
 */
export function firstAnswering(hosts: string[], port: number, deps: Pick<DiscoveryDeps, 'probeTls'>): Promise<string | null> {
  if (!hosts.length) return Promise.resolve(null);
  return new Promise((resolve) => {
    const results: (boolean | undefined)[] = hosts.map(() => undefined);
    const settle = () => {
      for (let i = 0; i < hosts.length; i++) {
        if (results[i] === undefined) return;
        if (results[i]) return resolve(hosts[i]);
      }
      resolve(null);
    };
    hosts.forEach((h, i) => {
      deps
        .probeTls(h, port)
        .catch(() => false)
        .then((ok) => {
          results[i] = ok;
          settle();
        });
    });
  });
}

async function fetchAutoconfig(domain: string, email: string, deps: DiscoveryDeps): Promise<{ imap: MailServer; smtp: MailServer } | null> {
  const urls = [`https://autoconfig.${domain}/mail/config-v1.1.xml`, `https://${domain}/.well-known/autoconfig/mail/config-v1.1.xml`];
  const bodies = await Promise.all(urls.map((u) => deps.fetchText(u).catch(() => null)));
  for (const body of bodies) {
    const parsed = body ? parseAutoconfig(body, email) : null;
    if (parsed) return parsed;
  }
  return null;
}

async function fromSrv(domain: string, deps: DiscoveryDeps): Promise<{ imap: MailServer; smtp: MailServer } | null> {
  const best = async (name: string) => {
    const records = await deps.resolveSrv(name).catch(() => []);
    const usable = records.filter((r) => r.name && r.name !== '.' && isHostName(r.name.replace(/\.$/, '')));
    usable.sort((a, b) => a.priority - b.priority || b.weight - a.weight);
    return usable[0] ? { host: usable[0].name.replace(/\.$/, '').toLowerCase(), port: usable[0].port } : null;
  };
  const [imaps, submissions, submission] = await Promise.all([best(`_imaps._tcp.${domain}`), best(`_submissions._tcp.${domain}`), best(`_submission._tcp.${domain}`)]);
  if (!imaps || !(IMAP_PORTS as readonly number[]).includes(imaps.port)) return null;
  const smtp = submissions && (SMTP_PORTS as readonly number[]).includes(submissions.port)
    ? { host: submissions.host, port: submissions.port, secure: true }
    : submission && (SMTP_PORTS as readonly number[]).includes(submission.port)
      ? { host: submission.host, port: submission.port, secure: false }
      : null;
  if (!smtp) return null;
  return { imap: { host: imaps.host, port: imaps.port, secure: imaps.port === 993 }, smtp };
}

function notFound(domain: string): NangoError {
  return new NangoError(
    'REJECTED',
    `We couldn't find the mail server for ${domain} automatically. Enter it under Server settings (cPanel: Email Accounts → Connect Devices shows it).`,
    404,
    null,
    'NOT_FOUND',
  );
}

/** The real network, guarded: public addresses only (unless allowInternal), mail ports only, short timeouts. */
export function liveDiscoveryDeps(allowInternal: boolean): DiscoveryDeps {
  return {
    resolveMx: async (domain) => (await dns.resolveMx(domain)).sort((a, b) => a.priority - b.priority).map((r) => r.exchange.toLowerCase()),
    resolveSrv: (name) => dns.resolveSrv(name),
    addresses: async (host) => [await resolveMailHost(host, allowInternal)],
    reverse: async (ip) => (await dns.reverse(ip)).map((n) => n.toLowerCase().replace(/\.$/, '')),
    fetchText: (url) => fetchGuarded(url, allowInternal),
    probeTls: async (host, port) => {
      const ip = await resolveMailHost(host, allowInternal);
      return new Promise<boolean>((resolve) => {
        const socket = tlsConnect({ host: ip, port, servername: host, minVersion: 'TLSv1.2', rejectUnauthorized: true });
        const done = (ok: boolean) => {
          socket.removeAllListeners();
          socket.on('error', () => undefined);
          socket.destroy();
          resolve(ok);
        };
        socket.setTimeout(PROBE_TIMEOUT_MS, () => done(false));
        socket.once('secureConnect', () => done(socket.authorized));
        socket.once('error', () => done(false));
      });
    },
  };
}

/** HTTPS GET to a checked public address (no rebinding), no redirects, small bodies only. */
async function fetchGuarded(url: string, allowInternal: boolean): Promise<string | null> {
  const target = new URL(url);
  if (target.protocol !== 'https:') return null;
  const ip = await resolveMailHost(target.hostname, allowInternal).catch(() => null);
  if (!ip) return null;
  return new Promise((resolve) => {
    const req = request(
      {
        host: ip,
        servername: target.hostname,
        port: 443,
        path: `${target.pathname}${target.search}`,
        method: 'GET',
        headers: { Host: target.hostname, Accept: 'application/xml, text/xml' },
        timeout: FETCH_TIMEOUT_MS,
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return resolve(null);
        }
        let size = 0;
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > MAX_AUTOCONFIG_BYTES) {
            req.destroy();
            return resolve(null);
          }
          chunks.push(c);
        });
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        res.on('error', () => resolve(null));
      },
    );
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
    req.end();
  });
}
