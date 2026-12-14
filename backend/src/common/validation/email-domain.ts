import { promises as dns } from 'node:dns';
import { AppError } from '@/common/errors/app-error';

/** A slow resolver is no reason to keep a person waiting: past this, the domain is given the benefit of the doubt. */
const LOOKUP_TIMEOUT_MS = 4000;

const NO_SUCH_DOMAIN = new Set(['ENOTFOUND', 'NXDOMAIN']);
const NO_RECORDS = new Set(['ENODATA', 'ENOTFOUND', 'NXDOMAIN']);

function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('DNS lookup timed out'), { code: 'ETIMEOUT' })), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const codeOf = (error: unknown): string => String((error as NodeJS.ErrnoException)?.code ?? '');

/** Mail with no MX record goes to the domain's own address (RFC 5321 §5.1): does it have one? */
async function hasAddress(domain: string, ms: number): Promise<boolean> {
  for (const lookup of [dns.resolve4, dns.resolve6]) {
    try {
      if ((await within(lookup(domain), ms)).length) return true;
    } catch (error) {
      if (!NO_RECORDS.has(codeOf(error))) return true;
    }
  }
  return false;
}

/**
 * Whether the email's domain can receive mail at all: it exists, and has a mail server (an MX
 * record, or an address to fall back on) other than the "null MX" that says it takes none
 * (RFC 7505, as example.com publishes). Catches typos like gmial.con and made-up domains.
 *
 * Only a definite "no" counts: when DNS is slow or down this answers true, so a resolver's bad
 * day never stops a real person from signing up. The confirmation email is the final check.
 */
export async function emailDomainAcceptsMail(email: string, ms = LOOKUP_TIMEOUT_MS): Promise<boolean> {
  const domain = email.trim().toLowerCase().split('@').pop() ?? '';
  if (!domain) return false;
  try {
    const records = await within(dns.resolveMx(domain), ms);
    if (!records.length) return hasAddress(domain, ms);
    return records.some((r) => r.exchange !== '' && r.exchange !== '.');
  } catch (error) {
    const code = codeOf(error);
    if (NO_SUCH_DOMAIN.has(code)) return false;
    if (code === 'ENODATA') return hasAddress(domain, ms);
    return true;
  }
}

/**
 * Throws a VALIDATION_ERROR when the address's domain cannot receive mail. Skipped under tests
 * (NODE_ENV=test), which must not reach the network.
 */
export async function assertEmailDomainAcceptsMail(email: string): Promise<void> {
  if (process.env.NODE_ENV === 'test') return;
  if (await emailDomainAcceptsMail(email)) return;
  const domain = email.trim().split('@').pop();
  throw new AppError(
    'VALIDATION_ERROR',
    `${domain} does not receive email. Check the address for a typo, or use another email.`,
    [{ path: 'email', message: `${domain} does not receive email. Check the address for a typo, or use another email.` }],
  );
}
