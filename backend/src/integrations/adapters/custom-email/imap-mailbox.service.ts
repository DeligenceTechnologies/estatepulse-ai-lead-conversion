import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ImapFlow, ListResponse } from 'imapflow';
import MailComposer from 'nodemailer/lib/mail-composer';
import { AppError } from '@/common/errors/app-error';
import type { NangoEnv } from '@/common/utils/interface';
import {
  MAX_LIST,
  MAX_QUERY,
  MAX_READ_CHARS,
  MAX_SUBJECT,
  finishDraft,
  oneLine,
  type ImapBox,
  type MailDetail,
  type MailSummary,
  type OutgoingMail,
} from '../../mailbox/mailbox.types';
import { NangoError } from '../../nango/nango.service';
import { CustomEmailAdapter } from './custom-email.adapter';
import type { MailCredentials } from './custom-email.types';
import { toImapQuery } from './imap-search';
import { parseEmail, type ParsedEmail } from './mail-parse';
import { MAX_SOURCE_BYTES, folderKey, folderOfKey, messageIdOf, parseMessageId, sendRaw, sentFolder } from './mail-transport';

/** Enough of a message for a search result's snippet; the rest is never downloaded. */
const SNIPPET_BYTES = 48 * 1024;

/**
 * A custom IMAP/SMTP mailbox for the assistant: search, read, send and reply.
 * Reading uses short IMAP sessions (read-only: nothing is marked read or moved).
 * Sending builds the message once, sends it over SMTP and files the same bytes
 * in the Sent folder, because most hosts (cPanel included) do not do that for
 * mail sent over SMTP.
 */
@Injectable()
export class ImapMailboxService {
  private readonly logger = new Logger(ImapMailboxService.name);

  constructor(
    private readonly adapter: CustomEmailAdapter,
    private readonly config: ConfigService<NangoEnv, true>,
  ) {}

  private get allowInternal(): boolean {
    return this.config.get('CUSTOM_EMAIL_ALLOW_PRIVATE_HOSTS', { infer: true }) === true;
  }

  // ─── Reading ───────────────────────────────────────────────────────────────

  /** Newest first. `query` is Gmail-style (from:, subject:, newer_than:7d, is:unread, in:sent), translated to IMAP SEARCH. */
  async search(box: ImapBox, query: string, limit: number): Promise<{ emails: MailSummary[]; ignored: string[] }> {
    const q = toImapQuery(oneLine(query).slice(0, MAX_QUERY));
    const max = Math.min(Math.max(1, Math.floor(limit)), MAX_LIST);
    const creds = await this.adapter.login(box);
    const found = await this.call(creds, async (client) => {
      const list = await client.list();
      const folder = this.folderFor(q.folder, list);
      const opened = await client.mailboxOpen(folder, { readOnly: true });
      const uids = ((await client.search(q.criteria, { uid: true })) || []).sort((a, b) => b - a).slice(0, max);
      if (!uids.length) return [];
      const key = folderKey(folder, sentFolder(list));
      const out: { uid: number; seen: boolean; msg: ParsedEmail }[] = [];
      for await (const m of client.fetch(uids, { uid: true, flags: true, internalDate: true, source: { maxLength: SNIPPET_BYTES } }, { uid: true })) {
        if (!m.source) continue;
        const msg = await parseEmail(m.source, messageIdOf(opened.uidValidity, m.uid, key), m.internalDate ? new Date(m.internalDate) : null);
        out.push({ uid: m.uid, seen: m.flags?.has('\\Seen') ?? true, msg });
      }
      return out.sort((a, b) => b.uid - a.uid);
    });
    return { emails: found.map(({ msg, seen }) => this.summary(msg, seen)), ignored: q.ignored };
  }

  async read(box: ImapBox, id: string): Promise<MailDetail> {
    const creds = await this.adapter.login(box);
    const hit = await this.fetchOne(creds, id, MAX_SOURCE_BYTES);
    if (!hit) throw new AppError('NOT_FOUND', 'That email no longer exists in the mailbox.');
    const { msg, seen } = hit;
    return {
      ...this.summary(msg, seen),
      cc: msg.ccText,
      replyTo: msg.replyToText,
      body: msg.text.slice(0, MAX_READ_CHARS),
      truncated: msg.text.length > MAX_READ_CHARS,
      attachments: msg.attachments,
    };
  }

  // ─── Sending ───────────────────────────────────────────────────────────────

  async prepare(box: ImapBox, mail: OutgoingMail): Promise<OutgoingMail & { threadId: string | null }> {
    const reply = mail.inReplyTo ? await this.replyContext(box, mail.inReplyTo) : null;
    return finishDraft(box.address, mail, reply);
  }

  /**
   * Sends once: never retried, so a lost answer cannot send it twice. The draft
   * is checked again here. Filing in Sent is best effort: the email is already
   * sent, so a failure there is logged, never reported as a failed send.
   */
  async send(box: ImapBox, mail: OutgoingMail): Promise<{ id: string | null; threadId: string | null }> {
    const reply = mail.inReplyTo ? await this.replyContext(box, mail.inReplyTo) : null;
    const ready = finishDraft(box.address, mail, reply);
    const creds = await this.adapter.login(box);
    const raw = await new MailComposer({
      from: creds.email,
      to: ready.to,
      ...(ready.cc?.length ? { cc: ready.cc } : {}),
      subject: ready.subject,
      text: ready.body,
      date: new Date(),
      ...(reply?.messageIdHeader
        ? { inReplyTo: reply.messageIdHeader, references: [reply.references, reply.messageIdHeader].filter(Boolean).join(' ') }
        : {}),
    })
      .compile()
      .build();

    try {
      await sendRaw(creds, this.allowInternal, { from: creds.email, to: [...ready.to, ...(ready.cc ?? [])] }, raw);
    } catch (error) {
      throw this.explain(error, creds.email);
    }

    let id: string | null = null;
    try {
      id = await this.adapter.imap(creds, async (client) => {
        const list = await client.list();
        const sent = sentFolder(list);
        if (!sent) return null;
        const res = await client.append(sent, raw, ['\\Seen']);
        return res && res.uid && res.uidValidity !== undefined ? messageIdOf(res.uidValidity, res.uid, 's') : null;
      });
    } catch (error) {
      this.logger.warn(`Sent from ${box.address}, but filing it in Sent failed: ${(error as Error).message}`);
    }
    return { id, threadId: null };
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  private summary(m: ParsedEmail, seen: boolean): MailSummary {
    return {
      id: m.id,
      threadId: null,
      from: m.fromText,
      to: m.toText,
      subject: m.subject.slice(0, MAX_SUBJECT) || '(no subject)',
      date: m.receivedAt?.toISOString() ?? null,
      snippet: m.text.replace(/\s+/g, ' ').trim().slice(0, 300),
      unread: !seen,
    };
  }

  /** "inbox", "sent" or a folder the user named (by path or display name, any case). */
  private folderFor(name: string, list: ListResponse[]): string {
    if (name === 'inbox') return 'INBOX';
    if (name === 'sent') {
      const sent = sentFolder(list);
      if (!sent) throw new AppError('NOT_FOUND', 'This mailbox has no Sent folder.');
      return sent;
    }
    const lower = name.toLowerCase();
    const hit = list.find((f) => f.path.toLowerCase() === lower || f.name.toLowerCase() === lower);
    if (!hit || hit.flags?.has('\\Noselect')) throw new AppError('NOT_FOUND', `This mailbox has no folder named "${name.slice(0, 60)}".`);
    return hit.path;
  }

  /** One message by its id, or null when it was deleted or the folder renumbered. */
  private async fetchOne(creds: MailCredentials, id: string, maxBytes: number): Promise<{ msg: ParsedEmail; seen: boolean } | null> {
    const ref = parseMessageId(id);
    if (!ref) return null;
    return this.call(creds, async (client) => {
      const folder = folderOfKey(ref.key, await client.list());
      if (!folder) return null;
      const opened = await client.mailboxOpen(folder, { readOnly: true });
      if (String(opened.uidValidity) !== ref.uidValidity) return null;
      const m = await client.fetchOne(String(ref.uid), { uid: true, flags: true, internalDate: true, source: { maxLength: maxBytes } }, { uid: true });
      if (!m || !m.source) return null;
      const msg = await parseEmail(m.source, id, m.internalDate ? new Date(m.internalDate) : null);
      return { msg, seen: m.flags?.has('\\Seen') ?? true };
    });
  }

  private async replyContext(box: ImapBox, id: string) {
    const creds = await this.adapter.login(box);
    const hit = await this.fetchOne(creds, id, SNIPPET_BYTES);
    if (!hit) throw new AppError('NOT_FOUND', 'The email to reply to no longer exists in the mailbox.');
    const { msg } = hit;
    const from = msg.replyTo ?? msg.from;
    return {
      threadId: null,
      messageIdHeader: msg.messageIdHeader,
      references: msg.references,
      subject: msg.subject.slice(0, MAX_SUBJECT) || '(no subject)',
      // Replying to your own sent email goes to the people it was sent to, not back to you.
      replyTo: from && from.email !== box.address ? from.email : (msg.to?.email ?? null),
    };
  }

  private async call<T>(creds: MailCredentials, work: (client: ImapFlow) => Promise<T>): Promise<T> {
    try {
      return await this.adapter.imap(creds, work);
    } catch (error) {
      throw this.explain(error, creds.email);
    }
  }

  /** Mail server refusals in words the user can act on. */
  private explain(error: unknown, address: string): unknown {
    if (!(error instanceof NangoError)) return error;
    if (error.kind === 'REAUTH') return new AppError('CONFLICT', `The mail server no longer accepts the login for ${address}. Update the password on the Lead Integrations page.`);
    if (error.kind === 'UNAVAILABLE') return new AppError('UPSTREAM_ERROR', error.message);
    if (error.kind === 'REJECTED') return new AppError('UPSTREAM_ERROR', error.message);
    return error;
  }
}
