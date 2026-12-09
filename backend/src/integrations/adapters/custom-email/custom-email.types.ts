import { AppError } from '@/common/errors/app-error';
import { isEmail } from '../gmail/gmail.mapping';

/** The provider name of a custom (IMAP/SMTP) mailbox. Not a Nango provider: connected directly. */
export const CUSTOM_EMAIL_PROVIDER = 'custom-email';

/** Prefix of the synthetic `nangoConnectionId` of a direct connection. Nango never issues or sends it. */
export const DIRECT_CONNECTION_PREFIX = 'direct_';

export const isDirectConnection = (row: { provider: string }): boolean => row.provider === CUSTOM_EMAIL_PROVIDER;

export interface MailServer {
  host: string;
  port: number;
  /** true: TLS from the first byte (993, 465). false: plain, upgraded with STARTTLS (143, 587). */
  secure: boolean;
}

/** A mailbox's login, as sealed in `integration_connections.credentials`. Never logged, never sent to a browser. */
export interface MailCredentials {
  /** The address mail is sent from and the account is shown as. */
  email: string;
  /** The login name; most hosts use the full address. */
  username: string;
  password: string;
  imap: MailServer;
  smtp: MailServer;
}

/** What the browser shows of a stored login: everything but the password. */
export type MailCredentialsView = Omit<MailCredentials, 'password'>;

const HOST = /^(?=.{1,253}$)(?!-)[A-Za-z0-9-]{1,63}(?<!-)(?:\.(?!-)[A-Za-z0-9-]{1,63}(?<!-))*$/;
export const isHostName = (host: string): boolean => HOST.test(host);
const MAX_PASSWORD = 512;
const MAX_USERNAME = 320;

/** Ports a mail server is reached on; anything else is refused so the server cannot be used to probe other services. */
export const IMAP_PORTS = [993, 143] as const;
export const SMTP_PORTS = [465, 587, 25, 2525] as const;

/** The usual cPanel/Roundcube layout: mail.<domain>, IMAP over TLS on 993, SMTP over TLS on 465. */
export function defaultServers(email: string): { imap: MailServer; smtp: MailServer } {
  const domain = email.split('@')[1] ?? '';
  const host = domain ? `mail.${domain}` : '';
  return { imap: { host, port: 993, secure: true }, smtp: { host, port: 465, secure: true } };
}

function server(raw: unknown, kind: 'IMAP' | 'SMTP', fallback: MailServer, anyPort: boolean): MailServer {
  const v = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const host = (typeof v.host === 'string' && v.host.trim() ? v.host.trim() : fallback.host).toLowerCase().replace(/\.$/, '');
  if (!HOST.test(host)) throw new AppError('VALIDATION_ERROR', `Enter the ${kind} server name, e.g. mail.yourdomain.com.`);
  const port = v.port === undefined || v.port === null || v.port === '' ? fallback.port : Number(v.port);
  const allowed: readonly number[] = kind === 'IMAP' ? IMAP_PORTS : SMTP_PORTS;
  if (!Number.isInteger(port) || port < 1 || port > 65_535 || (!anyPort && !allowed.includes(port))) {
    throw new AppError('VALIDATION_ERROR', `The ${kind} port must be one of ${allowed.join(', ')}.`);
  }
  // Unset: TLS on the TLS ports, STARTTLS on the others.
  const secure = typeof v.secure === 'boolean' ? v.secure : port === 993 || port === 465;
  return { host, port, secure };
}

/** True when the form named a server; otherwise the servers are found from the address (mail-discovery.ts). */
export function serversTyped(input: Record<string, unknown>): boolean {
  const typed = (v: unknown) => Boolean(v && typeof v === 'object' && typeof (v as { host?: unknown }).host === 'string' && (v as { host: string }).host.trim());
  return typed(input.imap) || typed(input.smtp);
}

/**
 * The login typed into the connect form, checked and filled with defaults.
 * `previous` is the stored login on a reconnect: an empty password keeps it.
 */
export function readCredentials(input: Record<string, unknown>, opts: { anyPort: boolean; previous?: MailCredentials | null }): MailCredentials {
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
  if (!isEmail(email)) throw new AppError('VALIDATION_ERROR', 'Enter the full email address, e.g. you@yourdomain.com.');
  const username = typeof input.username === 'string' && input.username.trim() ? input.username.trim() : email;
  if (username.length > MAX_USERNAME || /[\r\n]/.test(username)) throw new AppError('VALIDATION_ERROR', 'That username is not valid.');
  const typed = typeof input.password === 'string' ? input.password : '';
  const password = typed || opts.previous?.password || '';
  if (!password) throw new AppError('VALIDATION_ERROR', 'Enter the mailbox password.');
  if (password.length > MAX_PASSWORD || /[\r\n]/.test(password)) throw new AppError('VALIDATION_ERROR', 'That password is not valid.');
  const defaults = defaultServers(email);
  return {
    email,
    username,
    password,
    imap: server(input.imap, 'IMAP', opts.previous?.imap ?? defaults.imap, opts.anyPort),
    smtp: server(input.smtp, 'SMTP', opts.previous?.smtp ?? defaults.smtp, opts.anyPort),
  };
}

export const viewOf = (c: MailCredentials): MailCredentialsView => ({ email: c.email, username: c.username, imap: c.imap, smtp: c.smtp });
