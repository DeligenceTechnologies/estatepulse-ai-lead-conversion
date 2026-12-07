import { AppError } from '@/common/errors/app-error';
import { isEmail } from '../adapters/gmail/gmail.mapping';
import type { ProviderClient } from '../adapters/provider-client';

/**
 * The assistant's mailboxes, whatever is behind them: a Gmail connection
 * (through Nango) or a custom IMAP/SMTP mailbox (direct). The email tools only
 * see these shapes; MailboxService routes each call to the right provider.
 */

/** Connection providers the assistant can use as a mailbox: Gmail (Nango) and custom IMAP/SMTP (direct). */
export const MAILBOX_PROVIDERS = ['google-mail', 'custom-email'] as const;

export interface GmailBox {
  kind: 'gmail';
  connectionId: string;
  orgId: string;
  address: string;
  client: ProviderClient;
}

export interface ImapBox {
  kind: 'imap';
  connectionId: string;
  orgId: string;
  address: string;
}

export type Mailbox = GmailBox | ImapBox;

export interface MailSummary {
  id: string;
  threadId: string | null;
  from: string | null;
  to: string | null;
  subject: string;
  date: string | null;
  snippet: string;
  unread: boolean;
}

export interface MailDetail extends MailSummary {
  cc: string | null;
  replyTo: string | null;
  body: string;
  truncated: boolean;
  attachments: string[];
}

export interface OutgoingMail {
  to: string[];
  cc?: string[];
  subject: string;
  body: string;
  /** Message id (in this mailbox) this answers: threads the reply and sets In-Reply-To / References. */
  inReplyTo?: string | null;
}

/** What a reply needs from the message it answers. */
export interface ReplyBasics {
  threadId: string | null;
  subject: string;
  /** Who the reply goes to when no recipient was given. */
  replyTo: string | null;
}

export const MAX_QUERY = 300;
export const MAX_LIST = 20;
/** What one read hands the assistant: enough to answer, never a whole newsletter. */
export const MAX_READ_CHARS = 8_000;
export const MAX_SUBJECT = 250;
export const MAX_BODY = 20_000;
export const MAX_RECIPIENTS = 20;

/** A header value with no line breaks, so nothing typed can add a header. */
export const oneLine = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();

/** One address per entry, "jane@x.com" or "Jane <jane@x.com>"; anything more is refused, never trimmed. */
export function checkAddresses(list: string[], field: string): string[] {
  const out: string[] = [];
  for (const raw of list) {
    const trimmed = raw.trim();
    const angle = /^[^<>\r\n,;]*<([^<>\s]+)>$/.exec(trimmed)?.[1];
    const email = (angle ?? trimmed).toLowerCase();
    if (/[\r\n,;]/.test(raw) || !isEmail(email)) throw new AppError('VALIDATION_ERROR', `${field}: "${oneLine(raw).slice(0, 80)}" is not an email address.`);
    if (!out.includes(email)) out.push(email);
  }
  return out;
}

/** Checks an outgoing email and fills in a reply's recipient and subject. The same rules for every provider. */
export function finishDraft(address: string, mail: OutgoingMail, reply: ReplyBasics | null): OutgoingMail & { threadId: string | null } {
  const to = checkAddresses([...mail.to, ...(!mail.to.length && reply?.replyTo ? [reply.replyTo] : [])], 'To');
  const cc = checkAddresses(mail.cc ?? [], 'Cc');
  if (!to.length) throw new AppError('VALIDATION_ERROR', 'Say who the email is to.');
  if (to.length + cc.length > MAX_RECIPIENTS) throw new AppError('VALIDATION_ERROR', `An email can go to at most ${MAX_RECIPIENTS} people from here.`);
  if (to.includes(address)) throw new AppError('VALIDATION_ERROR', 'That is the mailbox itself. Say who the email is for.');

  let subject = oneLine(mail.subject ?? '').slice(0, MAX_SUBJECT);
  if (reply && !subject) subject = /^re:/i.test(reply.subject) ? reply.subject : `Re: ${reply.subject}`.slice(0, MAX_SUBJECT);
  if (!subject) throw new AppError('VALIDATION_ERROR', 'The email needs a subject.');
  const body = (mail.body ?? '').replace(/\r\n?/g, '\n').trim();
  if (!body) throw new AppError('VALIDATION_ERROR', 'The email is empty.');
  if (body.length > MAX_BODY) throw new AppError('VALIDATION_ERROR', 'The email is too long to send from here.');
  return { to, cc, subject, body, inReplyTo: mail.inReplyTo ?? null, threadId: reply?.threadId ?? null };
}
