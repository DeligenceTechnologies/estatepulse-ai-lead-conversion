import { Injectable, Logger } from '@nestjs/common';
import { AppError } from '@/common/errors/app-error';
import {
  MAX_LIST,
  MAX_QUERY,
  MAX_READ_CHARS,
  MAX_SUBJECT,
  finishDraft,
  oneLine,
  type GmailBox,
  type MailDetail,
  type MailSummary,
  type OutgoingMail,
} from '../../mailbox/mailbox.types';
import { NangoError } from '../../nango/nango.service';
import { decodeEncodedWords, decodeMessage, parseAddress, type GmailMessage, type GmailPart } from './gmail.mapping';

export const GMAIL_PROVIDER = 'google-mail';

const API = '/gmail/v1/users/me';
const MESSAGE_ID = /^[A-Za-z0-9]{6,64}$/;
const GET_CONCURRENCY = 5;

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

/** RFC 2047 for a non-ASCII header value (a subject with "€" or "José"). */
const encodeHeader = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);

/** Base64 in 76-character lines, as MIME asks. */
const wrap76 = (b64: string) => b64.replace(/.{1,76}/g, '$&\r\n').trimEnd();

/**
 * Gmail for the assistant: search, read, send and reply in one mailbox. Calls
 * go through Nango's proxy; this process never sees a token. Which mailboxes a
 * user may use is decided by MailboxService, which hands a GmailBox here.
 *
 * Needs gmail.readonly (search, read) and gmail.send (send, reply). Nothing
 * here changes a message, a label or a draft. A mailbox connected without
 * send access is asked to reconnect before sending.
 */
@Injectable()
export class GmailMailboxService {
  private readonly logger = new Logger(GmailMailboxService.name);

  // ─── Reading ───────────────────────────────────────────────────────────────

  /** Newest first. `query` is Gmail search syntax (from:, subject:, newer_than:7d, is:unread…). */
  async search(box: GmailBox, query: string, limit: number): Promise<MailSummary[]> {
    const q = oneLine(query).slice(0, MAX_QUERY);
    const max = Math.min(Math.max(1, Math.floor(limit)), MAX_LIST);
    const res = await this.call(() =>
      box.client.get<{ messages?: { id?: string }[] | null }>(`${API}/messages`, { ...(q ? { q } : {}), maxResults: max }),
    );
    const ids = (res.messages ?? []).map((m) => m?.id).filter((id): id is string => typeof id === 'string' && MESSAGE_ID.test(id));
    const found = await mapLimit(ids, GET_CONCURRENCY, (id) => this.get(box, id, 'metadata'));
    return found.filter((m): m is GmailMessage => m !== null).map((m) => this.summary(m));
  }

  async read(box: GmailBox, id: string): Promise<MailDetail> {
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
  async prepare(box: GmailBox, mail: OutgoingMail): Promise<OutgoingMail & { threadId: string | null }> {
    const reply = mail.inReplyTo ? await this.replyContext(box, mail.inReplyTo) : null;
    return finishDraft(box.address, mail, reply);
  }

  /**
   * Sends once: never retried, so a lost response cannot send it twice. The
   * draft is checked again here, never trusted from the card.
   */
  async send(box: GmailBox, mail: OutgoingMail): Promise<{ id: string; threadId: string | null }> {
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

  private async get(box: GmailBox, id: string, format: 'metadata' | 'full'): Promise<GmailMessage | null> {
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

  private async replyContext(box: GmailBox, id: string): Promise<ReplyContext> {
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
