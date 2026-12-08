import { describe, expect, it } from 'vitest';
import type { ListResponse } from 'imapflow';
import { finishDraft } from '../../mailbox/mailbox.types';
import { NangoError } from '../../nango/nango.service';
import { externalIdOf, planRun, toRecord } from './custom-email.adapter';
import { readCredentials } from './custom-email.types';
import { toImapQuery, tokenize } from './imap-search';
import { parseEmail } from './mail-parse';
import { folderKey, folderOfKey, mailError, messageIdOf, parseMessageId, sentFolder, usableFolders } from './mail-transport';
import { isInternalAddress, resolveMailHost } from './net-guard';

const NOW = new Date('2026-12-06T12:00:00Z');

const folder = (path: string, extra: Partial<ListResponse> = {}): ListResponse =>
  ({ path, pathAsListed: path, name: path.split('.').pop()!, delimiter: '.', flags: new Set<string>(), listed: true, subscribed: true, ...extra }) as ListResponse;

describe('toImapQuery', () => {
  it('maps Gmail-style operators to IMAP SEARCH', () => {
    const q = toImapQuery('from:zillow.com subject:"new lead" is:unread newer_than:7d', NOW);
    expect(q.folder).toBe('inbox');
    expect(q.criteria).toEqual({ from: 'zillow.com', subject: 'new lead', seen: false, since: new Date('2026-11-29T12:00:00Z') });
    expect(q.ignored).toEqual([]);
  });

  it('searches the whole message for free words and picks the folder from in:', () => {
    const q = toImapQuery('in:sent offer accepted', NOW);
    expect(q.folder).toBe('sent');
    expect(q.criteria).toEqual({ text: 'offer accepted' });
  });

  it('matches everything when empty, and reports what IMAP cannot express', () => {
    expect(toImapQuery('', NOW).criteria).toEqual({ all: true });
    const q = toImapQuery('has:attachment OR label:x -from:me', NOW);
    expect(q.ignored).toEqual(['has:attachment', 'OR', 'label:x', '-from:me']);
  });

  it('reads absolute dates and keeps quoted values together', () => {
    expect(toImapQuery('after:2026/11/01 before:2026-11-30', NOW).criteria).toEqual({
      since: new Date(Date.UTC(2026, 10, 1)),
      before: new Date(Date.UTC(2026, 10, 30)),
    });
    expect(tokenize('subject:"price drop" hello')).toEqual(['subject:price drop', 'hello']);
  });

  it('never lets a value carry quotes or line breaks into the command', () => {
    expect(toImapQuery('from:"a\\"b"', NOW).criteria.from).not.toMatch(/["\\]/);
  });
});

describe('net guard', () => {
  it.each(['127.0.0.1', '10.1.2.3', '172.16.0.9', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1'])(
    'refuses internal address %s',
    (ip) => expect(isInternalAddress(ip)).toBe(true),
  );

  it.each(['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8'])('allows public address %s', (ip) => expect(isInternalAddress(ip)).toBe(false));

  it('refuses a literal internal host unless explicitly allowed (development)', async () => {
    await expect(resolveMailHost('127.0.0.1', false)).rejects.toMatchObject({ kind: 'REJECTED', detail: 'HOST_PRIVATE' });
    await expect(resolveMailHost('127.0.0.1', true)).resolves.toBe('127.0.0.1');
  });
});

describe('readCredentials', () => {
  it('fills in the cPanel defaults from the address', () => {
    const c = readCredentials({ email: ' Agent@Acme-Realty.com ', password: 'pw' }, { anyPort: false });
    expect(c).toEqual({
      email: 'agent@acme-realty.com',
      username: 'agent@acme-realty.com',
      password: 'pw',
      imap: { host: 'mail.acme-realty.com', port: 993, secure: true },
      smtp: { host: 'mail.acme-realty.com', port: 465, secure: true },
    });
  });

  it('uses STARTTLS on 587 and keeps the stored password on an update', () => {
    const previous = readCredentials({ email: 'a@x.com', password: 'old' }, { anyPort: false });
    const c = readCredentials({ email: 'a@x.com', password: '', smtp: { host: 'smtp.x.com', port: 587 } }, { anyPort: false, previous });
    expect(c.password).toBe('old');
    expect(c.smtp).toEqual({ host: 'smtp.x.com', port: 587, secure: false });
  });

  it('refuses ports a mail server does not use, a bad host and a missing password', () => {
    expect(() => readCredentials({ email: 'a@x.com', password: 'p', imap: { port: 22 } }, { anyPort: false })).toThrow(/IMAP port/);
    expect(() => readCredentials({ email: 'a@x.com', password: 'p', imap: { host: 'evil.com/../x' } }, { anyPort: false })).toThrow(/IMAP server/);
    expect(() => readCredentials({ email: 'a@x.com' }, { anyPort: false })).toThrow(/password/);
    expect(() => readCredentials({ email: 'not-an-email', password: 'p' }, { anyPort: false })).toThrow(/email address/);
  });
});

describe('message ids', () => {
  const list = [folder('INBOX'), folder('INBOX.Sent', { specialUse: '\\Sent' }), folder('INBOX.Leads'), folder('INBOX.Trash', { specialUse: '\\Trash' })];

  it('round-trips and fits an assistant ref (uuid + ":" + id ≤ 100)', () => {
    const id = messageIdOf(1700000000n, 4294967295, folderKey('INBOX.Leads', 'INBOX.Sent'));
    expect(parseMessageId(id)).toMatchObject({ uidValidity: '1700000000', uid: 4294967295 });
    expect(36 + 1 + id.length).toBeLessThanOrEqual(100);
    expect(folderOfKey(parseMessageId(id)!.key, list)).toBe('INBOX.Leads');
  });

  it('resolves Inbox and Sent keys, and rejects anything else', () => {
    expect(folderOfKey('i', list)).toBe('INBOX');
    expect(folderOfKey('s', list)).toBe('INBOX.Sent');
    expect(parseMessageId('1.0.i')).toBeNull();
    expect(parseMessageId('../etc')).toBeNull();
  });

  it('lists usable folders with Inbox first and finds Sent by name without SPECIAL-USE', () => {
    expect(usableFolders(list).map((f) => f.name)).toEqual(['Inbox', 'Leads', 'Sent']);
    expect(sentFolder([folder('INBOX'), folder('Sent Items')])).toBe('Sent Items');
    expect(sentFolder([folder('INBOX')])).toBeNull();
  });
});

describe('planRun', () => {
  const prior = { fingerprint: 'f', uidValidity: '5', lastUid: 120 };

  it('reads only new UIDs while the mailbox keeps its numbering', () => {
    expect(planRun(prior, { uidValidity: '5', uidNext: 130 })).toEqual({ mode: 'incremental', fromUid: 121 });
  });

  it('falls back to the lookback window on first run or a UIDVALIDITY change', () => {
    expect(planRun(null, { uidValidity: '5', uidNext: 130 })).toEqual({ mode: 'window' });
    expect(planRun(prior, { uidValidity: '6', uidNext: 3 })).toEqual({ mode: 'window' });
  });
});

const PORTAL_EMAIL = Buffer.from(
  [
    'From: Zillow <no-reply@zillow.com>',
    'To: agent@acme-realty.com',
    'Subject: New lead for 12 Oak St',
    'Message-ID: <abc123@zillow.com>',
    'Date: Fri, 04 Dec 2026 10:00:00 +0000',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'Name: Jane Buyer',
    'Email: jane@example.com',
    'Phone: (555) 123-4567',
    'Budget: $400k - $500k',
    'Message: Is this still available?',
  ].join('\r\n'),
);

describe('parseEmail → lead', () => {
  it('reads a portal notification into the same lead Gmail would make', async () => {
    const msg = await parseEmail(PORTAL_EMAIL, '9.42.i', null);
    expect(msg.messageIdHeader).toBe('<abc123@zillow.com>');
    const record = toRecord(msg, 'agent@acme-realty.com', externalIdOf('INBOX', msg, '9', 42));
    expect(record).toMatchObject({
      objectType: 'custom-email:message',
      firstName: 'Jane',
      lastName: 'Buyer',
      email: 'jane@example.com',
      phone: '(555) 123-4567',
      minBudget: 400000,
      maxBudget: 500000,
      motivation: 'Is this still available?',
    });
  });

  it('keys records by Message-ID, so renumbered UIDs do not duplicate a lead', async () => {
    const msg = await parseEmail(PORTAL_EMAIL, '9.42.i', null);
    expect(externalIdOf('INBOX', msg, '9', 42)).toBe(externalIdOf('INBOX', msg, '10', 7));
    expect(externalIdOf('INBOX', { messageIdHeader: null }, '9', 42)).toBe('u:9.42');
  });
});

describe('mailError', () => {
  const server = { host: 'mail.x.com', port: 993, secure: true };
  it('turns a refused login into REAUTH and an unreachable host into UNAVAILABLE', () => {
    expect(mailError(Object.assign(new Error('bad'), { authenticationFailed: true }), 'IMAP', server)).toMatchObject({ kind: 'REAUTH' });
    expect(mailError(Object.assign(new Error('x'), { code: 'EAUTH' }), 'SMTP', server)).toMatchObject({ kind: 'REAUTH' });
    expect(mailError(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }), 'IMAP', server)).toMatchObject({ kind: 'UNAVAILABLE' });
    expect(mailError(new Error('Hostname/IP does not match certificate altnames'), 'IMAP', server)).toMatchObject({ kind: 'REJECTED', detail: 'TLS_FAILED' });
    const passthrough = new NangoError('REJECTED', 'x', 400);
    expect(mailError(passthrough, 'IMAP', server)).toBe(passthrough);
  });
});

describe('finishDraft', () => {
  it('addresses a reply to the sender and threads the subject', () => {
    const d = finishDraft('agent@acme-realty.com', { to: [], subject: '', body: 'Yes!\r\n', inReplyTo: '9.42.i' }, { threadId: null, subject: 'New lead', replyTo: 'jane@example.com' });
    expect(d).toMatchObject({ to: ['jane@example.com'], subject: 'Re: New lead', body: 'Yes!' });
  });

  it('refuses header injection and sending to the mailbox itself', () => {
    expect(() => finishDraft('a@x.com', { to: ['b@y.com\r\nBcc: c@z.com'], subject: 's', body: 'b' }, null)).toThrow(/not an email address/);
    expect(() => finishDraft('a@x.com', { to: ['a@x.com'], subject: 's', body: 'b' }, null)).toThrow(/mailbox itself/);
  });
});
