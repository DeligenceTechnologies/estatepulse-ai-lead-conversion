import { Injectable, Logger } from '@nestjs/common';
import type { AuthContext } from '@/auth/auth.types';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import { PERMISSIONS } from '@/role/permissions';
import { NangoError, NangoService } from '../../nango/nango.service';
import { ProviderClient } from '../provider-client';
import { decodeEncodedWords, decodeMessage, isEmail, parseAddress, type GmailMessage, type GmailPart } from './gmail.mapping';

export const GMAIL_PROVIDER = 'google-mail';

const API = '/gmail/v1/users/me';
const MESSAGE_ID = /^[A-Za-z0-9]{6,64}$/;
const MAX_QUERY = 300;
const MAX_LIST = 20;
const GET_CONCURRENCY = 5;
/** What one read hands the assistant: enough to answer, never a whole newsletter. */
const MAX_READ_CHARS = 8_000;
const MAX_SUBJECT = 250;
const MAX_BODY = 20_000;
const MAX_RECIPIENTS = 20;

/** A mailbox the user may use: one Gmail connection of their office. */
export interface Mailbox {
  connectionId: string;
  address: string;
  client: ProviderClient;
}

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

/** The headers a reply needs from the message it answers. */
interface ReplyContext {
  threadId: string | null;
  messageIdHeader: string | null;
  references: string | null;
  subject: string;
  replyTo: string | null;
}

const header = (part: GmailPart | null | undefined, name: string): string | null => {
  const h = (part?.headers ?? []).find((x) => (x?.name ?? '').toLowerCase() === name.toLowerCase());
  return typeof h?.value === 'string' ? decodeEncodedWords(h.value) : null;
};

/** Runs `fn` over `items`, at most `limit` at a time, keeping order. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** A header value with no line breaks, so nothing typed can add a header. */
const oneLine = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();

/** RFC 2047 for a non-ASCII header value (a subject with "₹" or Hindi). */
const encodeHeader = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);

/** Base64 in 76-character lines, as MIME asks. */
const wrap76 = (b64: string) => b64.replace(/.{1,76}/g, '$&\r\n').trimEnd();

/**
 * The office's Gmail mailboxes for the assistant: search, read, send and reply.
 * Calls go through Nango's proxy; this process never sees a token.
 *
 * Who may use a mailbox: the person who connected it, and people who manage
 * the office's integrations (integration.update). Anyone else gets NOT_FOUND,
 * the same answer as for a mailbox that does not exist.
 *
 * Needs the gmail.modify scope (read, send; never a permanent delete). A
 * mailbox connected with read-only access is asked to reconnect before sending.
 */
@Injectable()
export class GmailMailboxService {
  private readonly logger = new Logger(GmailMailboxService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly nango: NangoService,
  ) {}

  /** The mailboxes this user may use, theirs first. */
  async mailboxes(auth: AuthContext): Promise<{ connectionId: string; address: string; mine: boolean; status: string }[]> {
    const manager = auth.permissions.includes(PERMISSIONS.INTEGRATION_UPDATE);
    const rows = await this.prisma.integrationConnection.findMany({
      where: {
        orgId: auth.organizationId,
        provider: GMAIL_PROVIDER,
        status: { not: 'disconnected' },
        ...(manager ? {} : { connectedById: auth.userId }),
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true, accountEmail: true, accountName: true, connectedById: true, status: true },
    });
    return rows
      .map((r) => ({ connectionId: r.id, address: (r.accountEmail ?? r.accountName ?? 'Gmail').toLowerCase(), mine: r.connectedById === auth.userId, status: r.status }))
      .sort((a, b) => Number(b.mine) - Number(a.mine));
  }

  /** Whether this user may still use this connection (a ref is checked again on every use). */
  async canUse(auth: AuthContext, connectionId: string): Promise<boolean> {
    return (await this.mailboxes(auth)).some((m) => m.connectionId === connectionId);
  }

  /**
   * The mailbox to use: the one named, else the user's own, else the only one.
   * Errors say what to do: connect Gmail, reconnect, or name the mailbox.
   */
  async pick(auth: AuthContext, address?: string | null): Promise<Mailbox> {
    const all = await this.mailboxes(auth);
    if (!all.length) throw new AppError('NOT_FOUND', 'No Gmail account is connected for this user. Connect Gmail on the Lead Integrations page first.');
    let chosen = all;
    if (address) {
      chosen = all.filter((m) => m.address === address.trim().toLowerCase());
      if (!chosen.length) throw new AppError('NOT_FOUND', `${address} is not a connected Gmail account this user can use. Connected: ${all.map((m) => m.address).join(', ')}.`);
    } else if (all.length > 1) {
      const mine = all.filter((m) => m.mine);
      if (mine.length === 1) chosen = mine;
      else throw new AppError('VALIDATION_ERROR', `Several Gmail accounts are connected (${all.map((m) => m.address).join(', ')}). Say which mailbox to use.`);
    }
    return this.open(chosen[0]);
  }

  /** The mailbox behind a connection id from a ref. */
  async byConnection(auth: AuthContext, connectionId: string): Promise<Mailbox> {
    const m = (await this.mailboxes(auth)).find((x) => x.connectionId === connectionId);
    if (!m) throw new AppError('NOT_FOUND', 'That email is in a mailbox this user can no longer use.');
    return this.open(m);
  }

  private async open(m: { connectionId: string; address: string; status: string }): Promise<Mailbox> {
    if (m.status === 'reauth_required') throw new AppError('CONFLICT', `Gmail access for ${m.address} has expired. Reconnect it on the Lead Integrations page.`);
    if (!this.nango.configured) throw new AppError('UPSTREAM_ERROR', 'Integrations are not configured on this server.');
    const row = await this.prisma.integrationConnection.findUniqueOrThrow({ where: { id: m.connectionId }, select: { providerConfigKey: true, nangoConnectionId: true } });
    return { connectionId: m.connectionId, address: m.address, client: new ProviderClient(this.nango, row.providerConfigKey, row.nangoConnectionId) };
  }

  // ─── Reading ───────────────────────────────────────────────────────────────

  /** Newest first. `query` is Gmail search syntax (from:, subject:, newer_than:7d, is:unread…). */
  async search(box: Mailbox, query: string, limit: number): Promise<MailSummary[]> {
    const q = oneLine(query).slice(0, MAX_QUERY);
    const max = Math.min(Math.max(1, Math.floor(limit)), MAX_LIST);
    const res = await this.call(() =>
      box.client.get<{ messages?: { id?: string }[] | null }>(`${API}/messages`, { ...(q ? { q } : {}), maxResults: max }),
    );
    const ids = (res.messages ?? []).map((m) => m?.id).filter((id): id is string => typeof id === 'string' && MESSAGE_ID.test(id));
    const found = await mapLimit(ids, GET_CONCURRENCY, (id) => this.get(box, id, 'metadata'));
    return found.filter((m): m is GmailMessage => m !== null).map((m) => this.summary(m));
  }

  async read(box: Mailbox, id: string): Promise<MailDetail> {
    const m = MESSAGE_ID.test(id) ? await this.get(box, id, 'full') : null;
    if (!m) throw new AppError('NOT_FOUND', 'That email no longer exists in the mailbox.');
    const decoded = decodeMessage(m);
    const text = decoded?.text ?? '';
    return {
      ...this.summary(m),
      cc: header(m.payload, 'Cc'),
      replyTo: header(m.payload, 'Reply-To'),
      body: text.slice(0, MAX_READ_CHARS),
      truncated: text.length > MAX_READ_CHARS,
      attachments: this.attachments(m.payload),
    };
  }

  // ─── Sending ───────────────────────────────────────────────────────────────

  /** Checks an outgoing email and fills in the reply's recipient and subject. Read-only: for the confirmation card. */
  async prepare(box: Mailbox, mail: OutgoingMail): Promise<OutgoingMail & { threadId: string | null }> {
    const reply = mail.inReplyTo ? await this.replyContext(box, mail.inReplyTo) : null;
    const to = this.addresses([...mail.to, ...(!mail.to.length && reply?.replyTo ? [reply.replyTo] : [])], 'To');
    const cc = this.addresses(mail.cc ?? [], 'Cc');
    if (!to.length) throw new AppError('VALIDATION_ERROR', 'Say who the email is to.');
    if (to.length + cc.length > MAX_RECIPIENTS) throw new AppError('VALIDATION_ERROR', `An email can go to at most ${MAX_RECIPIENTS} people from here.`);
    if (to.includes(box.address)) throw new AppError('VALIDATION_ERROR', 'That is the mailbox itself. Say who the email is for.');

    let subject = oneLine(mail.subject ?? '').slice(0, MAX_SUBJECT);
    if (reply && !subject) subject = /^re:/i.test(reply.subject) ? reply.subject : `Re: ${reply.subject}`.slice(0, MAX_SUBJECT);
    if (!subject) throw new AppError('VALIDATION_ERROR', 'The email needs a subject.');
    const body = (mail.body ?? '').replace(/\r\n?/g, '\n').trim();
    if (!body) throw new AppError('VALIDATION_ERROR', 'The email is empty.');
    if (body.length > MAX_BODY) throw new AppError('VALIDATION_ERROR', 'The email is too long to send from here.');
    return { to, cc, subject, body, inReplyTo: mail.inReplyTo ?? null, threadId: reply?.threadId ?? null };
  }

  /**
   * Sends once: never retried, so a lost response cannot send it twice. The
   * draft is checked again here, never trusted from the card.
   */
  async send(box: Mailbox, mail: OutgoingMail): Promise<{ id: string; threadId: string | null }> {
    const ready = await this.prepare(box, mail);
    const reply = ready.inReplyTo ? await this.replyContext(box, ready.inReplyTo) : null;
    const headers = [
      `To: ${ready.to.join(', ')}`,
      ...(ready.cc?.length ? [`Cc: ${ready.cc.join(', ')}`] : []),
      `Subject: ${encodeHeader(ready.subject)}`,
      ...(reply?.messageIdHeader ? [`In-Reply-To: ${reply.messageIdHeader}`, `References: ${[reply.references, reply.messageIdHeader].filter(Boolean).join(' ')}`] : []),
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
    ];
    const mime = `${headers.join('\r\n')}\r\n\r\n${wrap76(Buffer.from(ready.body.replace(/\n/g, '\r\n'), 'utf8').toString('base64'))}`;
    const raw = Buffer.from(mime, 'utf8').toString('base64url');
    const sent = await this.call(
      () => box.client.post<{ id?: string; threadId?: string }>(`${API}/messages/send`, { raw, ...(ready.threadId ? { threadId: ready.threadId } : {}) }, { retries: 0 }),
      { sending: true },
    );
    if (!sent?.id) throw new AppError('UPSTREAM_ERROR', 'Gmail did not confirm the email was sent. Check the Sent folder before trying again.');
    return { id: sent.id, threadId: sent.threadId ?? null };
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  private async get(box: Mailbox, id: string, format: 'metadata' | 'full'): Promise<GmailMessage | null> {
    try {
      // metadata without metadataHeaders returns every header (the SDK cannot repeat a query key).
      return await box.client.get<GmailMessage>(`${API}/messages/${encodeURIComponent(id)}`, { format });
    } catch (error) {
      if (error instanceof NangoError && error.kind === 'REJECTED' && (error.status === 404 || error.status === 400)) return null;
      throw this.explain(error);
    }
  }

  private summary(m: GmailMessage): MailSummary {
    const ms = Number(m.internalDate);
    return {
      id: m.id ?? '',
      threadId: m.threadId ?? null,
      from: header(m.payload, 'From'),
      to: header(m.payload, 'To'),
      subject: (header(m.payload, 'Subject') ?? '').slice(0, MAX_SUBJECT) || '(no subject)',
      date: Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null,
      snippet: decodeEncodedWords(m.snippet ?? '').slice(0, 300),
      unread: (m.labelIds ?? []).includes('UNREAD'),
    };
  }

  private attachments(root: GmailPart | null | undefined): string[] {
    const out: string[] = [];
    const walk = (p: GmailPart | null | undefined, depth: number) => {
      if (!p || depth > 12 || out.length >= 20) return;
      if (p.filename) out.push(p.filename.slice(0, 120));
      for (const c of p.parts ?? []) walk(c, depth + 1);
    };
    walk(root, 0);
    return out;
  }

  private async replyContext(box: Mailbox, id: string): Promise<ReplyContext> {
    const m = MESSAGE_ID.test(id) ? await this.get(box, id, 'metadata') : null;
    if (!m) throw new AppError('NOT_FOUND', 'The email to reply to no longer exists in the mailbox.');
    const from = parseAddress(header(m.payload, 'Reply-To')) ?? parseAddress(header(m.payload, 'From'));
    return {
      threadId: m.threadId ?? null,
      messageIdHeader: oneLine(header(m.payload, 'Message-ID') ?? '') || null,
      references: oneLine(header(m.payload, 'References') ?? '').slice(0, 2_000) || null,
      subject: oneLine(header(m.payload, 'Subject') ?? '').slice(0, MAX_SUBJECT) || '(no subject)',
      // Replying to your own sent email goes to the people it was sent to, not back to you.
      replyTo: from && from.email !== box.address ? from.email : (parseAddress(header(m.payload, 'To'))?.email ?? null),
    };
  }

  private addresses(list: string[], field: string): string[] {
    const out: string[] = [];
    for (const raw of list) {
      // One address per entry, "jane@x.com" or "Jane <jane@x.com>"; anything more is refused, never trimmed.
      const trimmed = raw.trim();
      const angle = /^[^<>\r\n,;]*<([^<>\s]+)>$/.exec(trimmed)?.[1];
      const email = (angle ?? trimmed).toLowerCase();
      if (/[\r\n,;]/.test(raw) || !isEmail(email)) throw new AppError('VALIDATION_ERROR', `${field}: "${oneLine(raw).slice(0, 80)}" is not an email address.`);
      if (!out.includes(email)) out.push(email);
    }
    return out;
  }

  private async call<T>(fn: () => Promise<T>, opts: { sending?: boolean } = {}): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      throw this.explain(error, opts);
    }
  }

  /** Gmail's refusals in words the user can act on. Never a raw response body. */
  private explain(error: unknown, opts: { sending?: boolean } = {}): unknown {
    if (!(error instanceof NangoError)) return error;
    if (error.kind === 'REAUTH') return new AppError('CONFLICT', 'Gmail access has expired. Reconnect Gmail on the Lead Integrations page.');
    if (error.kind === 'RATE_LIMITED') return new AppError('RATE_LIMITED', 'Gmail asked to slow down. Try again in a minute.');
    if (error.kind === 'UNAVAILABLE') return new AppError('UPSTREAM_ERROR', 'Gmail is not answering right now. Try again shortly.');
    if (error.kind === 'REJECTED' && error.status === 403) {
      const detail = error.detail ?? '';
      if (/has not been used|is disabled|accessNotConfigured|SERVICE_DISABLED/i.test(detail)) {
        return new AppError('UPSTREAM_ERROR', 'The Gmail API is not enabled for this app. An admin must enable it in Google Cloud.');
      }
      this.logger.warn(`Gmail refused a request (403): ${detail.slice(0, 200) || 'no detail'}`);
      return new AppError(
        'FORBIDDEN',
        opts.sending ? 'Gmail did not allow sending. Reconnect Gmail on the Lead Integrations page and allow RealtyVA to send email.' : 'Gmail refused access. Reconnect Gmail on the Lead Integrations page.',
      );
    }
    if (error.kind === 'REJECTED' && error.status === 400) return new AppError('VALIDATION_ERROR', 'Gmail did not accept that request. Check the search or the addresses.');
    return error;
  }
}
