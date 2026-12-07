import { createHash } from 'node:crypto';
import { ImapFlow, type ListResponse } from 'imapflow';
import { createTransport } from 'nodemailer';
import { NangoError } from '../../nango/nango.service';
import type { MailCredentials, MailServer } from './custom-email.types';
import { resolveMailHost } from './net-guard';

/**
 * IMAP (imapflow) and SMTP (nodemailer) sessions for one mailbox. Every failure
 * leaves here as a NangoError, so the sync worker, the connection status and the
 * assistant treat a custom mailbox exactly like a Nango provider:
 *  - REAUTH       the server refused the login: the owner must update the password.
 *  - UNAVAILABLE  the server did not answer: transient, retried with backoff.
 *  - REJECTED     a setup problem (unknown host, TLS mismatch, private address).
 */

const CONNECT_TIMEOUT_MS = 15_000;
const GREETING_TIMEOUT_MS = 10_000;
const SOCKET_TIMEOUT_MS = 60_000;
/** One message larger than this is never held in memory whole. */
export const MAX_SOURCE_BYTES = 2 * 1024 * 1024;

const UNREACHABLE = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'CONNECT_TIMEOUT',
  'GREETING_TIMEOUT',
  'ETIMEOUT',
  'ECONNECTION',
  'ESOCKET',
  'NoConnection',
]);

/** A mail server failure as a NangoError with a sentence the owner can act on. Never the password, never a raw server dump. */
export function mailError(error: unknown, kind: 'IMAP' | 'SMTP', server: MailServer): NangoError {
  if (error instanceof NangoError) return error;
  const e = (error ?? {}) as { code?: string; responseCode?: number; authenticationFailed?: boolean; message?: string; response?: string };
  const code = typeof e.code === 'string' ? e.code : '';
  const message = typeof e.message === 'string' ? e.message : '';
  if (e.authenticationFailed || code === 'EAUTH' || e.responseCode === 535 || e.responseCode === 534) {
    return new NangoError('REAUTH', `The ${kind} server did not accept the username or password.`, 401, null, 'AUTH_FAILED');
  }
  if (code === 'EENVELOPE' || (typeof e.responseCode === 'number' && e.responseCode >= 550 && e.responseCode < 560)) {
    return new NangoError('REJECTED', `The mail server refused a recipient: ${(e.response ?? message).slice(0, 200)}`, 422, null, 'RECIPIENT_REFUSED');
  }
  if (/certificate|self[- ]signed|unable to verify|altnames|ERR_TLS|CERT_|ssl|wrong version number|tls/i.test(`${code} ${message}`)) {
    return new NangoError(
      'REJECTED',
      `A secure connection to ${server.host}:${server.port} failed. Check the TLS setting for this port, and use the server name your host's certificate is issued for (cPanel shows it under "Secure SSL/TLS Settings").`,
      495,
      null,
      'TLS_FAILED',
    );
  }
  if (UNREACHABLE.has(code) || /timed? ?out|connection (closed|refused|reset)/i.test(message)) {
    return new NangoError('UNAVAILABLE', `The ${kind} server ${server.host}:${server.port} is not answering. Check the server name and port, or try again shortly.`, 503, null, 'UNREACHABLE');
  }
  if (typeof e.responseCode === 'number' && e.responseCode >= 400 && e.responseCode < 500) {
    return new NangoError('UNAVAILABLE', `The ${kind} server asked to try again later.`, 503, null, 'TEMPORARY');
  }
  return new NangoError('UNAVAILABLE', `The ${kind} server returned an error: ${message.replace(/[\r\n]+/g, ' ').slice(0, 200) || 'unknown'}`, 502, null, 'SERVER_ERROR');
}

/**
 * Runs `work` in one logged-in IMAP session and always logs out. Sessions are
 * short-lived on purpose: no idle connection is kept per mailbox, which keeps
 * every instance stateless and stays inside hosts' per-account connection caps.
 */
export async function withImap<T>(creds: MailCredentials, allowInternal: boolean, work: (client: ImapFlow) => Promise<T>): Promise<T> {
  const server = creds.imap;
  const address = await resolveMailHost(server.host, allowInternal);
  const client = new ImapFlow({
    host: address,
    servername: server.host,
    port: server.port,
    secure: server.secure,
    auth: { user: creds.username, pass: creds.password },
    tls: { servername: server.host, minVersion: 'TLSv1.2' },
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: CONNECT_TIMEOUT_MS,
    greetingTimeout: GREETING_TIMEOUT_MS,
    socketTimeout: SOCKET_TIMEOUT_MS,
    maxLiteralSize: MAX_SOURCE_BYTES + 64 * 1024,
  });
  // A dropped socket emits 'error'; unhandled, it would crash the process.
  client.on('error', () => undefined);
  try {
    await client.connect();
  } catch (error) {
    throw mailError(error, 'IMAP', server);
  }
  try {
    return await work(client);
  } catch (error) {
    throw mailError(error, 'IMAP', server);
  } finally {
    await client.logout().catch(() => client.close());
  }
}

/** Sends one already-built message. Never retried here: a lost answer must not send it twice. */
export async function sendRaw(creds: MailCredentials, allowInternal: boolean, envelope: { from: string; to: string[] }, raw: Buffer): Promise<{ accepted: string[]; response: string }> {
  const server = creds.smtp;
  const address = await resolveMailHost(server.host, allowInternal);
  const transport = createTransport({
    host: address,
    port: server.port,
    secure: server.secure,
    requireTLS: !server.secure,
    auth: { user: creds.username, pass: creds.password },
    tls: { servername: server.host, minVersion: 'TLSv1.2' },
    connectionTimeout: CONNECT_TIMEOUT_MS,
    greetingTimeout: GREETING_TIMEOUT_MS,
    socketTimeout: SOCKET_TIMEOUT_MS,
    name: creds.email.split('@')[1],
  });
  try {
    const info = await transport.sendMail({ envelope, raw });
    return { accepted: (info.accepted ?? []).map(String), response: String(info.response ?? '') };
  } catch (error) {
    throw mailError(error, 'SMTP', server);
  } finally {
    transport.close();
  }
}

/** Logs in to SMTP without sending anything. */
export async function verifySmtp(creds: MailCredentials, allowInternal: boolean): Promise<void> {
  const server = creds.smtp;
  const address = await resolveMailHost(server.host, allowInternal);
  const transport = createTransport({
    host: address,
    port: server.port,
    secure: server.secure,
    requireTLS: !server.secure,
    auth: { user: creds.username, pass: creds.password },
    tls: { servername: server.host, minVersion: 'TLSv1.2' },
    connectionTimeout: CONNECT_TIMEOUT_MS,
    greetingTimeout: GREETING_TIMEOUT_MS,
    socketTimeout: SOCKET_TIMEOUT_MS,
  });
  try {
    await transport.verify();
  } catch (error) {
    throw mailError(error, 'SMTP', server);
  } finally {
    transport.close();
  }
}

// ─── Folders ──────────────────────────────────────────────────────────────────

export interface Folder {
  path: string;
  name: string;
  specialUse: string | null;
}

/** Folders that never hold incoming leads. */
const SKIP_USE = new Set(['\\Trash', '\\Junk', '\\Drafts', '\\All', '\\Flagged']);

/** The folders worth showing: Inbox first, then the rest A–Z; never Trash, Spam, Drafts or unselectable parents. */
export function usableFolders(list: ListResponse[]): Folder[] {
  const out: Folder[] = [];
  for (const f of list) {
    if (f.flags?.has('\\Noselect') || f.flags?.has('\\NonExistent')) continue;
    if (f.specialUse && SKIP_USE.has(f.specialUse)) continue;
    out.push({ path: f.path, name: f.path.toUpperCase() === 'INBOX' ? 'Inbox' : f.path.replace(new RegExp(`^INBOX\\${f.delimiter || '.'}`, 'i'), ''), specialUse: f.specialUse ?? null });
  }
  return out.sort((a, b) => Number(b.path.toUpperCase() === 'INBOX') - Number(a.path.toUpperCase() === 'INBOX') || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

/** The Sent folder: the server's \Sent marker, else the usual names. Null when there is none. */
export function sentFolder(list: ListResponse[]): string | null {
  const marked = list.find((f) => f.specialUse === '\\Sent');
  if (marked) return marked.path;
  const named = list.find((f) => /^(inbox[./])?(sent|sent items|sent messages|sent mail)$/i.test(f.path));
  return named?.path ?? null;
}

// ─── Message ids ──────────────────────────────────────────────────────────────

/**
 * A message's id in this mailbox: `<uidValidity>.<uid>.<folder key>`. Short, so
 * an assistant ref (`<connection uuid>:<id>`, 100 characters) always fits; the
 * folder key is "i" (Inbox), "s" (Sent) or a hash of the folder path.
 */
export const folderKey = (path: string, sent: string | null): string =>
  path.toUpperCase() === 'INBOX' ? 'i' : path === sent ? 's' : `h${createHash('sha256').update(path).digest('hex').slice(0, 12)}`;

export const messageIdOf = (uidValidity: bigint | number | string, uid: number, key: string): string => `${String(uidValidity)}.${uid}.${key}`;

export function parseMessageId(id: string): { uidValidity: string; uid: number; key: string } | null {
  const m = /^(\d{1,20})\.(\d{1,10})\.(i|s|h[0-9a-f]{12})$/.exec(id);
  if (!m) return null;
  const uid = Number(m[2]);
  return uid > 0 ? { uidValidity: m[1], uid, key: m[3] } : null;
}

/** The folder path behind a folder key, from the mailbox's folder list. */
export function folderOfKey(key: string, list: ListResponse[]): string | null {
  if (key === 'i') return 'INBOX';
  const sent = sentFolder(list);
  if (key === 's') return sent;
  return list.find((f) => folderKey(f.path, sent) === key)?.path ?? null;
}
