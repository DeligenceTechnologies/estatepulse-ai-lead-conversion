import { simpleParser, type AddressObject, type ParsedMail } from 'mailparser';
import { htmlToText, parseAddress, stripQuoted, type Address, type DecodedMessage } from '../gmail/gmail.mapping';

/**
 * A raw RFC 822 message (from IMAP) as text, in the same shape Gmail's
 * messages are decoded to, so lead parsing (gmail.mapping parseLead) is shared.
 */

const MAX_BODY_CHARS = 60_000;
const MAX_SUBJECT = 500;

export interface ParsedEmail extends DecodedMessage {
  /** Display values ("Jane <jane@x.com>, bob@y.com"), for the assistant. */
  fromText: string | null;
  toText: string | null;
  ccText: string | null;
  replyToText: string | null;
  to: Address | null;
  /** The RFC 5322 Message-ID, with angle brackets, for In-Reply-To. */
  messageIdHeader: string | null;
  references: string | null;
  attachments: string[];
}

const oneLine = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();

function addressText(a: AddressObject | AddressObject[] | undefined): string | null {
  if (!a) return null;
  const list = Array.isArray(a) ? a : [a];
  const text = list
    .map((x) => x.text)
    .filter(Boolean)
    .join(', ');
  return text ? oneLine(text).slice(0, 2_000) : null;
}

function firstAddress(a: AddressObject | AddressObject[] | undefined): Address | null {
  const list = Array.isArray(a) ? a : a ? [a] : [];
  for (const obj of list) {
    for (const v of obj.value ?? []) {
      if (v.address) {
        const parsed = parseAddress(v.name ? `"${v.name.replace(/"/g, '')}" <${v.address}>` : v.address);
        if (parsed) return parsed;
      }
    }
  }
  return null;
}

/** `id` is this mailbox's id for the message; `internalDate` is when the server received it. */
export async function parseEmail(source: Buffer, id: string, internalDate: Date | null): Promise<ParsedEmail> {
  // Our own HTML-to-text (the same as Gmail's); attachments are listed, never decoded into text.
  const m: ParsedMail = await simpleParser(source, { skipHtmlToText: true, skipTextToHtml: true, skipImageLinks: true, skipTextLinks: true });
  const raw = m.text?.trim() ? m.text : m.html ? htmlToText(m.html) : '';
  const references = Array.isArray(m.references) ? m.references.join(' ') : (m.references ?? '');
  return {
    id,
    threadId: null,
    subject: oneLine(m.subject ?? '').slice(0, MAX_SUBJECT),
    from: firstAddress(m.from),
    replyTo: firstAddress(m.replyTo),
    to: firstAddress(m.to),
    receivedAt: internalDate ?? m.date ?? null,
    text: stripQuoted(raw.slice(0, MAX_BODY_CHARS)),
    fromText: addressText(m.from),
    toText: addressText(m.to),
    ccText: addressText(m.cc),
    replyToText: addressText(m.replyTo),
    messageIdHeader: m.messageId ? oneLine(m.messageId).slice(0, 998) : null,
    references: references ? oneLine(references).slice(0, 2_000) : null,
    attachments: (m.attachments ?? [])
      .filter((a) => a.contentDisposition === 'attachment' || a.filename)
      .map((a) => (a.filename ?? 'attachment').slice(0, 120))
      .slice(0, 20),
  };
}

