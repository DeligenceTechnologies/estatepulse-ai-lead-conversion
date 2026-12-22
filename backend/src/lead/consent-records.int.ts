import { randomUUID } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/auth/auth.types';
import { PrismaService } from '@/common/prisma/prisma.service';
import { CASL_CONSENT_REVIEW, CONSENT_POLICY_REVIEW, CONSENT_REVIEW_REASON } from '@/lead/consent';
import { recordConsent, smsConsentFor, withdrawConsent } from '@/lead/consent-records';
import { LeadsController } from '@/lead/leads.controller';

/**
 * The consent ledger against the real database (backend/.env): what a person records, what the
 * CASL check reads back for a Canadian number, and what an opt-out does to it. Fictional numbers
 * only (555-01xx); nothing is sent. Every row is removed with its office at the end.
 * Run: npx vitest run -c vitest.integration.config.ts src/lead/consent-records.int.ts
 */

const prisma = new PrismaService({ get: () => undefined } as unknown as ConfigService);
const fake = () => new Proxy({}, { get: () => vi.fn(async () => ({})) }) as any;
const leads = new LeadsController(prisma, fake(), fake(), fake(), fake(), fake(), fake());

const DAY = 86_400_000;
const TORONTO = '+14165550188';
const orgs: string[] = [];
let orgId: string;
let otherOrgId: string;
let admin: AuthContext;
let formSourceId: string;
let crmSourceId: string;

const lead = (data: Record<string, unknown>) =>
  prisma.lead.create({ data: { orgId, firstName: 'Test', lastName: 'Consent', ...data } as any });

beforeAll(async () => {
  const office = async () => {
    const org = await prisma.organization.create({ data: { name: `consent-int ${randomUUID().slice(0, 8)}` } });
    orgs.push(org.id);
    return org.id;
  };
  orgId = await office();
  otherOrgId = await office();
  const user = await prisma.user.create({ data: { orgId, firstName: 'Admin', lastName: 'Test', email: `consent-${randomUUID()}@example.test`, password: 'not-a-real-hash' } });
  admin = { userId: user.id, organizationId: orgId, sessionId: randomUUID(), roleIds: [], permissions: ['lead.view', 'lead.view_all', 'lead.edit'] };
  formSourceId = (await prisma.leadSource.create({ data: { orgId, name: 'Website form', code: `form-${randomUUID().slice(0, 8)}`, provider: 'TYPEFORM', connectionMethod: 'SYNC' } })).id;
  crmSourceId = (await prisma.leadSource.create({ data: { orgId, name: 'CRM', code: `crm-${randomUUID().slice(0, 8)}`, provider: 'HUBSPOT', connectionMethod: 'SYNC' } })).id;
});

afterAll(async () => {
  for (const id of orgs) await prisma.organization.delete({ where: { id } }).catch(() => undefined);
  await prisma.$disconnect();
});

describe('consent to text a Canadian number (CASL), read from the real tables', () => {
  it('a form inquiry from seven months ago has run out; a fresh inquiry recorded by a person brings it back', async () => {
    const l = await lead({ phone: '(416) 555-0188', normalizedPhone: TORONTO, leadSourceId: formSourceId, createdAt: new Date(Date.now() - 210 * DAY), consentStatus: 'pending' });
    const before = await leads.consent(admin, l.id);
    expect(before).toMatchObject({ origin: 'form', records: [], texts: { ok: false, code: 'casl_expired' } });

    const after = await leads.recordConsent(admin, l.id, { basis: 'inquiry', channel: 'sms', obtainedAt: new Date(Date.now() - DAY), evidence: 'Called the office about 12 Elm St' });
    expect(after.texts).toMatchObject({ ok: true, basis: 'inquiry' });
    expect(after.records).toEqual([expect.objectContaining({ basis: 'inquiry', channel: 'sms', purpose: 'marketing', source: 'agent', revokedAt: null })]);
    // An inquiry is not express consent: the lead's own consent is left as it was.
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: l.id } })).consentStatus).toBe('pending');
  });

  it('an inquiry recorded for a lead the consent policy holds does not release it (only consent marks it as consenting)', async () => {
    const l = await lead({ phone: '(416) 555-0177', normalizedPhone: '+14165550177', leadSourceId: crmSourceId, consentStatus: 'pending', needsReview: true, reviewReasons: [CONSENT_POLICY_REVIEW] });
    await leads.recordConsent(admin, l.id, { basis: 'inquiry', channel: 'sms', obtainedAt: new Date(Date.now() - DAY), evidence: 'Asked about 4 Oak Ave by email' });
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: l.id } })).reviewReasons).toEqual([CONSENT_POLICY_REVIEW]);
  });

  it('an imported CRM lead has no implied consent at all until something is recorded', async () => {
    const l = await lead({ phone: '(416) 555-0187', normalizedPhone: '+14165550187', leadSourceId: crmSourceId, consentStatus: 'pending' });
    expect(await leads.consent(admin, l.id)).toMatchObject({ origin: 'import', texts: { ok: false, code: 'casl_none' } });
  });

  it('recording express consent clears the CASL flag and the consent-policy hold, and marks the lead as consenting', async () => {
    const l = await lead({ phone: '(416) 555-0186', normalizedPhone: '+14165550186', leadSourceId: crmSourceId, consentStatus: 'pending', needsReview: true, reviewReasons: [CASL_CONSENT_REVIEW, CONSENT_POLICY_REVIEW] });
    const r = await leads.recordConsent(admin, l.id, { basis: 'express', channel: 'all', obtainedAt: new Date(), evidence: 'Signed the buyer agreement' });
    expect(r).toMatchObject({ status: 'granted', texts: { ok: true, basis: 'express' } });
    const row = await prisma.lead.findUniqueOrThrow({ where: { id: l.id } });
    expect(row).toMatchObject({ consentStatus: 'granted', consentSource: 'agent_recorded', needsReview: false, reviewReasons: [] });
  });

  it('an opt-out withdraws every record for the lead and its number; the history stays', async () => {
    const l = await lead({ phone: '(416) 555-0185', normalizedPhone: '+14165550185', leadSourceId: crmSourceId, consentStatus: 'pending' });
    await leads.recordConsent(admin, l.id, { basis: 'relationship', channel: 'all', obtainedAt: new Date(Date.now() - 30 * DAY), evidence: 'Leased 4B through us' });
    expect((await leads.consent(admin, l.id)).texts).toMatchObject({ ok: true, basis: 'relationship' });

    expect(await withdrawConsent(prisma, orgId, { leadIds: [l.id], phone: '+14165550185' }, 'sms: STOP')).toBe(1);
    const after = await leads.consent(admin, l.id);
    expect(after.records).toEqual([expect.objectContaining({ basis: 'relationship', revokedReason: 'sms: STOP', revokedAt: expect.any(Date) })]);
    expect(after.texts).toMatchObject({ ok: false, code: 'casl_none' });
  });

  it('evidence given for a number counts for another lead with that number in the office, never in another office', async () => {
    const a = await lead({ phone: '(416) 555-0184', normalizedPhone: '+14165550184', leadSourceId: crmSourceId });
    const b = await lead({ phone: '(416) 555-0184', normalizedPhone: '+14165550184', leadSourceId: crmSourceId });
    const elsewhere = await prisma.lead.create({ data: { orgId: otherOrgId, firstName: 'Other', lastName: 'Office', phone: '(416) 555-0184', normalizedPhone: '+14165550184' } });
    await recordConsent(prisma, { orgId, leadId: a.id, phone: '+14165550184', channel: 'sms', purpose: 'marketing', basis: 'express', source: 'test', obtainedAt: new Date() });
    expect(await smsConsentFor(prisma, orgId, b.id, undefined)).toMatchObject({ applies: true, standing: { ok: true, basis: 'express' } });
    expect(await smsConsentFor(prisma, otherOrgId, elsewhere.id, undefined)).toMatchObject({ applies: true, standing: { ok: false } });
  });

  it('a request for one callback is not consent to text', async () => {
    const l = await lead({ phone: '(416) 555-0183', normalizedPhone: '+14165550183', leadSourceId: crmSourceId });
    await recordConsent(prisma, { orgId, leadId: l.id, phone: '+14165550183', channel: 'voice', purpose: 'callback', basis: 'request', source: 'callback_request', obtainedAt: new Date(), expiresAt: new Date(Date.now() + DAY) });
    expect((await leads.consent(admin, l.id)).texts).toMatchObject({ ok: false, code: 'casl_none' });
  });

  it('a US number is outside the CASL check', async () => {
    const l = await lead({ phone: '(512) 555-0182', normalizedPhone: '+15125550182', leadSourceId: crmSourceId });
    expect((await leads.consent(admin, l.id)).texts).toBeNull();
  });
});

describe('what a person may not record', () => {
  it('nothing for a lead who opted out: only the lead can take that back', async () => {
    const l = await lead({ phone: '(416) 555-0181', normalizedPhone: '+14165550181', consentStatus: 'revoked' });
    await expect(leads.recordConsent(admin, l.id, { basis: 'express', channel: 'all', obtainedAt: new Date(), evidence: 'Said yes on the phone' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await prisma.consentRecord.count({ where: { leadId: l.id } })).toBe(0);
  });

  it('nothing for a hand-entered lead waiting in Consent Review: that screen releases it', async () => {
    const l = await lead({ phone: '(416) 555-0180', normalizedPhone: '+14165550180', needsReview: true, reviewReasons: [CONSENT_REVIEW_REASON], automationPaused: true });
    await expect(leads.recordConsent(admin, l.id, { basis: 'express', channel: 'all', obtainedAt: new Date(), evidence: 'x'.repeat(5) })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('no date in the future', async () => {
    const l = await lead({ phone: '(416) 555-0179', normalizedPhone: '+14165550179' });
    await expect(leads.recordConsent(admin, l.id, { basis: 'inquiry', channel: 'sms', obtainedAt: new Date(Date.now() + 3 * DAY), evidence: 'Asked about a listing' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it("another office's lead is not found", async () => {
    const elsewhere = await prisma.lead.create({ data: { orgId: otherOrgId, firstName: 'Other', lastName: 'Office', phone: '(416) 555-0178', normalizedPhone: '+14165550178' } });
    await expect(leads.consent(admin, elsewhere.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
