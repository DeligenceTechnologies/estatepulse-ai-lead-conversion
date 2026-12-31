import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/auth/auth.types';
import { OptedOutError, SmsService } from '@/telnyx/sms.service';
import { sendFailure, sendLeadText, takeoverBlocker, textBlocker, textNotes, type LeadTextDeps, type TextLead } from './lead-text';

const ORG = 'org-1';
const auth: AuthContext = { userId: 'user-1', organizationId: ORG, sessionId: 's', roleIds: [], permissions: ['lead.edit', 'lead.outreach', 'duplicate.merge'] };
/** Noon in Austin: inside every texting window. */
const NOON_AUSTIN = new Date('2026-11-25T18:00:00Z');
/** 22:00 in Austin: after the office's quiet hours start at 21:00. */
const NIGHT_AUSTIN = new Date('2026-11-26T04:00:00Z');

const lead = (over: Partial<TextLead> = {}): TextLead => ({
  id: 'lead-1',
  firstName: 'Maria',
  lastName: 'Lopez',
  phone: '(512) 555-0101',
  normalizedPhone: '+15125550101',
  timezone: 'America/Chicago',
  dncStatus: false,
  consentStatus: 'granted',
  assignedToId: null,
  leadSource: null,
  takenOverById: null,
  takenOverBy: null,
  updatedAt: new Date(),
  ...over,
});

type ConsentRule = { sms: 'any' | 'recorded'; voice: 'any' | 'recorded'; imports: 'any' | 'recorded'; casl: { enabled: boolean; inquiryMonths: number; relationshipMonths: number } };
const ANY: ConsentRule = { sms: 'any', voice: 'any', imports: 'any', casl: { enabled: true, inquiryMonths: 6, relationshipMonths: 24 } };

function deps(opts: { suppressed?: boolean; sendError?: Error; consent?: ConsentRule; consentLead?: object | null } = {}) {
  const d = {
    prisma: {
      contactSuppression: { findMany: vi.fn(async () => (opts.suppressed ? [{ normalizedPhone: '+15125550101' }] : [])) },
      message: { create: vi.fn(async () => ({ id: 'msg-1' })), update: vi.fn(async () => ({})) },
      // What the Canada check reads about the lead (lead/consent-records.ts); null: not found, so it does not apply.
      lead: { update: vi.fn(async () => ({})), findFirst: vi.fn(async () => opts.consentLead ?? null) },
      consentRecord: { findMany: vi.fn(async () => []) },
      user: { findFirst: vi.fn(async () => ({ firstName: 'Sunny', lastName: 'Patel', email: 's@x.test' })) },
    },
    sms: {
      sendSms: vi.fn(async (_org: string, _to: string, text: string) => {
        if (opts.sendError) throw opts.sendError;
        return { id: 'tx-1', text: `${text}\nReply STOP to opt out` };
      }),
    },
    conversations: { appendToChat: vi.fn(async () => undefined) },
    optOuts: { optOut: vi.fn(async () => []) },
    followup: { guardrailsFor: vi.fn(async () => ({ timeZone: 'America/Chicago', quiet: { start: '21:00', end: '08:00' }, skipDays: [0], limits: {}, consent: opts.consent ?? ANY })) },
    state: { quietly: vi.fn() },
    events: { publish: vi.fn() },
  };
  return d as typeof d & LeadTextDeps;
}

afterEach(() => vi.useRealTimers());

describe('texting a lead: when it may go', () => {
  it('goes inside the hours on the lead clock', async () => {
    expect(await textBlocker(deps(), auth, lead(), NOON_AUSTIN)).toBeNull();
  });

  it('is held at night on the lead clock, until the later of the law and the office allows', async () => {
    const why = await textBlocker(deps(), auth, lead(), NIGHT_AUSTIN);
    expect(why).toMatch(/outside texting hours/);
    // The office allows 08:00, but Texas law starts at 09:00.
    expect(why).toMatch(/Legal calling hours \(US-TX\)/);
    expect(why).toMatch(/9:00 AM CST/);
  });

  it("ignores the office's days off: a person chose to text", async () => {
    // A Sunday noon in Austin; skipDays has Sunday.
    expect(await textBlocker(deps(), auth, lead(), new Date('2026-11-29T18:00:00Z'))).toBeNull();
  });

  it('refuses a lead with no number, do-not-contact, withdrawn consent or a suppressed number', async () => {
    expect(await textBlocker(deps(), auth, lead({ phone: null, normalizedPhone: null }), NOON_AUSTIN)).toMatch(/no phone/);
    expect(await textBlocker(deps(), auth, lead({ dncStatus: true }), NOON_AUSTIN)).toMatch(/not to be contacted/);
    expect(await textBlocker(deps(), auth, lead({ consentStatus: 'revoked' }), NOON_AUSTIN)).toMatch(/withdrew consent/);
    expect(await textBlocker(deps({ suppressed: true }), auth, lead(), NOON_AUSTIN)).toMatch(/number asked/);
  });

  it('does not hold back a lead whose consent is only pending (it came in by itself), unless the office asks for consent on record', async () => {
    // The owner's rule: only a lead typed in by hand waits for consent, and that one is held in consent review, not here.
    expect(await textBlocker(deps(), auth, lead({ consentStatus: 'pending' }), NOON_AUSTIN)).toBeNull();
    const recorded = deps({ consent: { ...ANY, sms: 'recorded' } });
    expect(await textBlocker(recorded, auth, lead({ consentStatus: 'pending' }), NOON_AUSTIN)).toMatch(/only leads whose consent is on record/);
    expect(await textBlocker(recorded, auth, lead(), NOON_AUSTIN)).toBeNull();
    // "Imported leads only" holds a file or CRM lead, not a form lead.
    const imports = deps({ consent: { ...ANY, imports: 'recorded' } });
    const fromFile = lead({ consentStatus: 'pending', leadSource: { provider: 'CSV', connectionMethod: 'UPLOAD' } as never });
    const fromForm = lead({ consentStatus: 'pending', leadSource: { provider: 'TALLY', connectionMethod: 'WEBHOOK' } as never });
    expect(await textBlocker(imports, auth, fromFile, NOON_AUSTIN)).toMatch(/consent is on record/);
    expect(await textBlocker(imports, auth, fromForm, NOON_AUSTIN)).toBeNull();
  });

  it('holds a text to a Canadian number with no consent in force, as the AI\'s own texts are held (CASL)', async () => {
    // An imported lead, never asked this office anything, consent pending: nothing implies consent.
    const toronto = { phone: '(416) 555-0101', normalizedPhone: '+14165550101', timezone: 'America/Toronto', consentStatus: 'pending' as const };
    const stored = { ...toronto, consentAt: null, consentSource: null, createdAt: new Date('2026-01-05T00:00:00Z'), lastSubmissionAt: null, leadSource: { provider: 'CSV', connectionMethod: 'UPLOAD' } };
    const noonToronto = new Date('2026-11-25T17:00:00Z');
    expect(await textBlocker(deps({ consentLead: stored }), auth, lead(toronto), noonToronto)).toMatch(/Canadian number with no consent to text in force/);
    // Consent on the lead's record is express consent: it goes.
    expect(await textBlocker(deps({ consentLead: { ...stored, consentStatus: 'granted' } }), auth, lead({ ...toronto, consentStatus: 'granted' }), noonToronto)).toBeNull();
  });

  it("lets a person's own words go only in a chat they took over", async () => {
    const mine = lead({ assignedToId: auth.userId, takenOverById: auth.userId });
    expect(takeoverBlocker(auth, mine)).toBeNull();
    expect(await textBlocker(deps(), auth, mine, NOON_AUSTIN, { personal: true })).toBeNull();
    // Assigned to them, not taken over yet: told how.
    expect(takeoverBlocker(auth, lead({ assignedToId: auth.userId }))).toMatch(/click Take over chat/);
    // Someone else's lead, or nobody's: not theirs to text, an owner included.
    expect(takeoverBlocker(auth, lead({ assignedToId: 'agent-2' }))).toMatch(/Only the agent a lead is assigned to/);
    expect(await textBlocker(deps(), auth, lead(), NOON_AUSTIN, { personal: true })).toMatch(/Only the agent a lead is assigned to/);
    // A reason no takeover would change comes first; one that passes with time comes after.
    expect(await textBlocker(deps(), auth, lead({ dncStatus: true }), NOON_AUSTIN, { personal: true })).toMatch(/not to be contacted/);
    expect(await textBlocker(deps(), auth, lead({ assignedToId: auth.userId }), NIGHT_AUSTIN, { personal: true })).toMatch(/click Take over chat/);
  });

  it('leaves a chat another agent took over to that agent, but not one the user holds', async () => {
    const theirs = lead({ takenOverById: 'agent-2', takenOverBy: { firstName: 'Priya', lastName: 'Shah', email: 'p@x.test' } });
    expect(await textBlocker(deps(), auth, theirs, NOON_AUSTIN)).toMatch(/Priya Shah has taken over/);
    expect(await textBlocker(deps(), auth, lead({ takenOverById: auth.userId }), NOON_AUSTIN)).toBeNull();
  });

  it('tells the card the text goes from the office number, and who answers a reply', () => {
    expect(textNotes(auth, lead())).toMatch(/office number/);
    expect(textNotes(auth, lead())).toMatch(/AI answers/);
    expect(textNotes(auth, lead({ takenOverById: auth.userId }))).not.toMatch(/AI answers/);
    expect(textNotes(auth, lead({ takenOverById: auth.userId }))).toMatch(/a reply comes to you/);
  });
});

describe('texting a lead: sending', () => {
  it("keeps the text under the user's name, as it went out, and tells the AI chat", async () => {
    const d = deps();
    const result = await sendLeadText(d, auth, lead(), 'Hi Maria, still looking in Austin?');
    expect(d.prisma.message.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ orgId: ORG, leadId: 'lead-1', senderType: 'user', senderUserId: 'user-1', deliveryStatus: 'pending' }),
    });
    expect(d.sms.sendSms).toHaveBeenCalledWith(ORG, '(512) 555-0101', 'Hi Maria, still looking in Austin?', { outreach: true });
    expect(d.prisma.message.update).toHaveBeenCalledWith({
      where: { id: 'msg-1' },
      data: expect.objectContaining({ body: 'Hi Maria, still looking in Austin?\nReply STOP to opt out', deliveryStatus: 'sent', providerMessageId: 'tx-1' }),
    });
    expect(d.conversations.appendToChat).toHaveBeenCalledWith(ORG, '(512) 555-0101', 'assistant', expect.stringContaining('Sunny Patel'), expect.any(Date));
    expect(d.state.quietly).toHaveBeenCalledWith(expect.objectContaining({ type: 'text_sent', source: 'assistant', actor: { type: 'user', id: 'user-1' } }));
    expect(result.footerAdded).toBe(true);
  });

  it('opts the number out when Telnyx says it replied STOP, and marks the text failed', async () => {
    const d = deps({ sendError: new OptedOutError('Telnyx refused the text: this number replied STOP to us (40300)') });
    await expect(sendLeadText(d, auth, lead(), 'Hi')).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(d.prisma.message.update).toHaveBeenCalledWith({ where: { id: 'msg-1' }, data: expect.objectContaining({ deliveryStatus: 'failed' }) });
    expect(d.optOuts.optOut).toHaveBeenCalledWith(ORG, { leadId: 'lead-1' }, expect.objectContaining({ source: 'sms_send' }));
  });

  it('reports any other failure without opting out', async () => {
    const d = deps({ sendError: new Error('Telnyx failed 500: down') });
    await expect(sendLeadText(d, auth, lead(), 'Hi')).rejects.toMatchObject({ code: 'UPSTREAM_ERROR' });
    expect(d.optOuts.optOut).not.toHaveBeenCalled();
  });
});

describe('texting a lead: who is texting and how to stop', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** The real SmsService over an in-memory list of texts, so the "is this the first text" count is the real one. */
  function wired(phone: string) {
    const rows: any[] = [];
    const prisma = {
      contactSuppression: { findMany: vi.fn(async () => []) },
      organizationSetting: { findUnique: vi.fn(async () => null) },
      organization: { findUnique: vi.fn(async () => ({ name: 'Skyline Realty', status: 'active' })) },
      message: {
        create: vi.fn(async ({ data }: any) => {
          const row = { id: `msg-${rows.length + 1}`, ...data };
          rows.push(row);
          return row;
        }),
        update: vi.fn(async ({ where, data }: any) => Object.assign(rows.find((r) => r.id === where.id), data)),
        count: vi.fn(async ({ where }: any) => rows.filter((r) => r.direction === 'outbound' && r.channel === 'sms' && where.deliveryStatus.in.includes(r.deliveryStatus)).length),
      },
      lead: { update: vi.fn(async () => ({})) },
      user: { findFirst: vi.fn(async () => ({ firstName: 'Sunny', lastName: 'Patel', email: 's@x.test' })) },
    };
    const creds = { getCreds: vi.fn(async () => ({ apiKey: 'key', fromNumber: '+17427245092' })), keyAccepted: vi.fn(async () => undefined), keyRejected: vi.fn(async () => undefined) };
    const fetch = vi.fn(async () => new Response(JSON.stringify({ data: { id: 'tx-1' } }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const d = { ...deps(), prisma, sms: new SmsService(creds as any, prisma as any) } as unknown as LeadTextDeps;
    const wire = () => fetch.mock.calls.map((c) => JSON.parse((c as any)[1].body).text as string);
    return { d, wire, rows, lead: lead({ phone, normalizedPhone: phone }) };
  }

  it('adds the brokerage and the STOP line to the first text to a US number, though its own row is saved before it is sent', async () => {
    const w = wired('+15125550101');
    const first = await sendLeadText(w.d, auth, w.lead, 'Hi Maria, still looking in Austin?');
    expect(w.wire()[0]).toBe('Hi Maria, still looking in Austin?\nSkyline Realty: Reply STOP to opt out.');
    expect(first.footerAdded).toBe(true);
    expect(w.rows[0]).toMatchObject({ body: w.wire()[0], deliveryStatus: 'sent' });

    const second = await sendLeadText(w.d, auth, w.lead, 'Does Saturday work?');
    expect(w.wire()[1]).toBe('Does Saturday work?');
    expect(second.footerAdded).toBe(false);
  });
});

describe('texting a lead: when the send fails', () => {
  it('says there is no phone line in plain words, not "No provider connected"', async () => {
    const d = deps({ sendError: new Error('No provider connected') });
    await expect(sendLeadText(d, auth, lead(), 'Hi')).rejects.toMatchObject({ code: 'UPSTREAM_ERROR', message: expect.stringContaining('no phone line connected yet') });
    expect(sendFailure('No from number configured')).toMatch(/Call Assistant page/);
    expect(sendFailure('Telnyx 40310: invalid number')).toBe('Telnyx 40310: invalid number');
  });
});
