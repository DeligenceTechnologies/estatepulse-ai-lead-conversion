import type { SearchObject } from 'imapflow';

/**
 * A Gmail-style search (what the assistant already writes for Gmail) as an IMAP
 * SEARCH. Supported: from: to: cc: subject: newer_than: older_than: after:
 * before: is:unread|read|starred|answered in:inbox|sent|<folder>; other words
 * are searched in the whole message. Anything IMAP cannot express
 * (has:attachment, OR, label:) is reported back as ignored, never guessed.
 */

export interface ImapQuery {
  /** "inbox", "sent", or a folder name the user typed. */
  folder: string;
  criteria: SearchObject;
  ignored: string[];
}

const MAX_TERMS = 20;
const UNIT_MS: Record<string, number> = { h: 3_600_000, d: 86_400_000, w: 7 * 86_400_000, m: 30 * 86_400_000, y: 365 * 86_400_000 };

/** Words and `key:value` pairs; double quotes keep spaces in a value. */
export function tokenize(query: string): string[] {
  const out: string[] = [];
  const re = /(\S+?:)?"([^"]*)"|\S+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(query)) && out.length < MAX_TERMS * 2) {
    out.push(m[2] !== undefined ? `${m[1] ?? ''}${m[2]}` : m[0]);
  }
  return out;
}

function relative(value: string, now: Date): Date | null {
  const m = /^(\d{1,4})([hdwmy])$/i.exec(value);
  if (!m) return null;
  return new Date(now.getTime() - Number(m[1]) * UNIT_MS[m[2].toLowerCase()]);
}

function absolute(value: string): Date | null {
  const m = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(value);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return Number.isNaN(d.getTime()) ? null : d;
}

const clean = (s: string) => s.replace(/[\r\n"\\]/g, ' ').trim().slice(0, 200);

export function toImapQuery(query: string, now = new Date()): ImapQuery {
  const criteria: SearchObject = {};
  const words: string[] = [];
  const ignored: string[] = [];
  let folder = 'inbox';

  for (const token of tokenize(query.replace(/[\r\n]+/g, ' '))) {
    const colon = token.indexOf(':');
    const key = colon > 0 ? token.slice(0, colon).toLowerCase() : '';
    const value = colon > 0 ? clean(token.slice(colon + 1)) : '';
    if (token === 'OR' || token === 'AND' || token === '-' || token === '') {
      if (token === 'OR') ignored.push('OR');
      continue;
    }
    switch (key) {
      case 'from':
      case 'to':
      case 'cc':
      case 'subject':
        if (value) criteria[key] = value;
        continue;
      case 'newer_than':
      case 'older_than': {
        const d = relative(value, now);
        if (!d) break;
        if (key === 'newer_than') criteria.since = d;
        else criteria.before = d;
        continue;
      }
      case 'after':
      case 'before': {
        const d = absolute(value);
        if (!d) break;
        if (key === 'after') criteria.since = d;
        else criteria.before = d;
        continue;
      }
      case 'is': {
        const v = value.toLowerCase();
        if (v === 'unread') criteria.seen = false;
        else if (v === 'read') criteria.seen = true;
        else if (v === 'starred' || v === 'flagged') criteria.flagged = true;
        else if (v === 'answered' || v === 'replied') criteria.answered = true;
        else break;
        continue;
      }
      case 'in':
        if (value) folder = value.toLowerCase() === 'inbox' ? 'inbox' : value.toLowerCase() === 'sent' ? 'sent' : value;
        continue;
      case '':
        if (!token.startsWith('-')) words.push(clean(token));
        else ignored.push(token);
        continue;
      default:
        break;
    }
    ignored.push(token.slice(0, 60));
  }
  const text = words.filter(Boolean).join(' ').slice(0, 200);
  if (text) criteria.text = text;
  if (!Object.keys(criteria).length) criteria.all = true;
  return { folder, criteria, ignored };
}
