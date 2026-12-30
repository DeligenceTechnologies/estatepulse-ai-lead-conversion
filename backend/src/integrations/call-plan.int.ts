import { randomUUID } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditService } from '@/audit/audit.service';
import { PrismaService } from '@/common/prisma/prisma.service';
import { LeadStateService } from '@/lead/lead-state.service';
import { PHONE_UNPARSED_REASON } from '@/lead/review-reasons';
import { LeadIntakeService } from '@/lead/duplicates/lead-intake.service';
import { importFingerprint, markFirstImport, markImportCapped, replaceAppSettings } from './call-plan';
import { CallPlanService } from './call-plan.service';
import { importReviewReason } from './sync/lead-importer.service';

/**
 * Calling a connected app's waiting leads, against the real database (backend/.env):
 * - only leads of that connection that wait for nothing but the go-ahead are approved, and they are
 *   queued on one outreach batch (scheduled far ahead, so no runner releases them);
 * - a number in a country the office does not call stays in Needs review, saying why;
 * - a lead with something to fix, and another connection's lead, are left alone;
 * - a list app's "later contacts" choice is merged into its settings without touching the app's own;
 *   a form app has nothing to choose.
 * The office has no Telnyx account, so even a released lead is never contacted. Fictional numbers.
 * The office is removed at the end.
 * Run: npx vitest run -c vitest.integration.config.ts src/integrations/call-plan.int.ts
 */

const prisma = new PrismaService({ get: () => undefined } as unknown as ConfigService);
const audit = new AuditService(prisma);
const scheduling = { get: (key: string) => key === 'OUTREACH_SCHEDULING_ENABLED' } as never;
// The launch is named after the app and the list it reads (the Outreach page).
const connections = { get: async (_org: string, id: string) => ({ id, providerName: 'HubSpot', leadSource: { name: 'Spring buyers list' } }) } as never;
const plans = new CallPlanService(prisma, { get: () => ({ import: {} }) } as never, audit, new LeadStateService(prisma), scheduling, connections);

let orgId: string;
let userId: string;
let hubspot: string;
let other: string;
let tally: string;
const auth = () => ({ organizationId: orgId, userId, sessionId: randomUUID(), roleIds: [], permissions: ['import.approve'] }) as any;
const HUBSPOT_WAITING = importReviewReason('HubSpot');

async function connection(provider: string, settings: Record<string, unknown> = {}) {
  return (
    await prisma.integrationConnection.create({
      data: { orgId, provider, providerConfigKey: provider, nangoConnectionId: `call-plan-int-${randomUUID()}`, settings: settings as Prisma.InputJsonValue },
    })
  ).id;
}

/** A new, paused lead held for review, linked to `connectionId` as an imported record. */
async function lead(connectionId: string, name: string, phone: string, reasons: string[], dialable = true) {
  const id = (
    await prisma.lead.create({
      data: {
        orgId,
        firstName: name,
        lastName: 'Test',
        phone,
        normalizedPhone: dialable ? phone : null,
        phoneValid: dialable,
        status: 'new',
        automationPaused: true,
        needsReview: true,
        reviewReasons: reasons,
      },
    })
  ).id;
  await prisma.integrationRecord.create({ data: { orgId, connectionId, objectType: 'hubspot:contact', externalId: id, leadId: id, contentHash: 'x' } });
  return id;
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `call-plan-int ${randomUUID().slice(0, 8)}` } })).id;
  userId = (await prisma.user.create({ data: { orgId, firstName: 'Owner', lastName: 'Test', email: `call-plan-${randomUUID()}@example.test`, password: 'not-a-real-hash' } })).id;
  // The office picked its countries: a lead abroad is held (every country is contacted until an office picks).
  await prisma.organizationSetting.upsert({ where: { orgId }, create: { orgId, contactCountries: ['US', 'CA'] }, update: { contactCountries: ['US', 'CA'] } });
  hubspot = await connection('hubspot', { propertyMap: { minBudget: 'budget_min' } });
  other = await connection('hubspot');
  tally = await connection('tally', { formId: 'abc123' });
});

afterAll(async () => {
  await prisma.organization.delete({ where: { id: orgId } }).catch(() => undefined);
  await prisma.$disconnect();
});

describe('calling the leads a connected app brought in', () => {
  it('approves only the ready ones and queues them on one scheduled batch', async () => {
    const ready = [await lead(hubspot, 'Olivia', '+15125550141', [HUBSPOT_WAITING]), await lead(hubspot, 'Liam', '+17375550109', [HUBSPOT_WAITING])];
    const abroad = await lead(hubspot, 'Arjun', '+919812345678', [HUBSPOT_WAITING]);
    const needsFix = await lead(hubspot, 'Ava', '512 555 0146', [HUBSPOT_WAITING, PHONE_UNPARSED_REASON], false);
    const elsewhere = await lead(other, 'Noah', '+17135550127', [HUBSPOT_WAITING]);

    const { launched } = await plans.update(auth(), hubspot, { launch: { mode: 'scheduled', date: '2030-06-03', time: '10:00', timeZone: 'America/Chicago' } });
    expect(launched).toMatchObject({ approved: 3, queued: 2, heldForCountry: 1, outreach: { mode: 'scheduled', queued: 2, timeZone: 'America/Chicago' } });

    const after = new Map((await prisma.lead.findMany({ where: { orgId } })).map((l) => [l.id, l]));
    for (const id of ready) expect(after.get(id)).toMatchObject({ needsReview: false, reviewReasons: [], automationPaused: true, status: 'new' });
    expect(after.get(abroad)).toMatchObject({ needsReview: true, automationPaused: true });
    expect(after.get(abroad)!.reviewReasons[0]).toMatch(/^Not contacted yet\. .*India/);
    expect(after.get(needsFix)).toMatchObject({ needsReview: true, reviewReasons: [HUBSPOT_WAITING, PHONE_UNPARSED_REASON] });
    expect(after.get(elsewhere)).toMatchObject({ needsReview: true, reviewReasons: [HUBSPOT_WAITING] });

    const batch = await prisma.outreachBatch.findUniqueOrThrow({ where: { id: launched!.outreach!.batchId }, include: { leads: true } });
    expect(batch).toMatchObject({ orgId, mode: 'scheduled', status: 'pending', total: 2, heldAtApproval: 1, startAt: new Date('2030-06-03T15:00:00.000Z') });
    expect(batch).toMatchObject({ sourceKind: 'app', sourceName: 'HubSpot · Spring buyers list' });
    expect(batch.leads.map((l) => l.leadId).sort()).toEqual([...ready].sort());
    expect(batch.leads.every((l) => l.state === 'queued')).toBe(true);
  });

  it('says so when nothing is left to call', async () => {
    await expect(plans.update(auth(), hubspot, { launch: { mode: 'now' } })).rejects.toMatchObject({ status: 409, response: { error: { code: 'NOTHING_TO_CALL' } } });
  });

  it('saves the ready ones into Leads without calling: approved, still paused, no batch, the country left for later', async () => {
    const saved = [await lead(other, 'Mia', '+15125550164', [HUBSPOT_WAITING]), await lead(other, 'Arun', '+919812345670', [HUBSPOT_WAITING])];
    const needsFix = await lead(other, 'Zoe', '512 555 0165', [HUBSPOT_WAITING, PHONE_UNPARSED_REASON], false);
    const batches = await prisma.outreachBatch.count({ where: { orgId } });

    const { launched } = await plans.update(auth(), other, { launch: { mode: 'save' }, later: 'save' });
    // Noah, left waiting by the first test, is one of this connection's ready leads too.
    expect(launched).toMatchObject({ approved: 3, queued: 0, heldForCountry: 0, saved: 3 });
    expect(launched!.outreach).toBeUndefined();
    expect(await prisma.outreachBatch.count({ where: { orgId } })).toBe(batches);
    const after = new Map((await prisma.lead.findMany({ where: { orgId } })).map((l) => [l.id, l]));
    for (const id of saved) expect(after.get(id)).toMatchObject({ needsReview: false, reviewReasons: [], automationPaused: true, status: 'new' });
    expect(after.get(needsFix)).toMatchObject({ needsReview: true });
    const { settings } = await prisma.integrationConnection.findUniqueOrThrow({ where: { id: other } });
    expect(settings).toMatchObject({ callPlan: { later: 'save' } });
  });

  it("keeps a list app's later-contacts choice next to the app's own settings", async () => {
    await plans.update(auth(), hubspot, { later: 'call' });
    const { settings } = await prisma.integrationConnection.findUniqueOrThrow({ where: { id: hubspot } });
    expect(settings).toMatchObject({ propertyMap: { minBudget: 'budget_min' }, callPlan: { later: 'call', chosenBy: userId } });
  });

  it('a form app has nothing to choose: new responses are always called', async () => {
    await expect(plans.update(auth(), tally, { later: 'review' })).rejects.toThrow(/always called right away/);
  });

  it('never reaches into another office', async () => {
    const stranger = { ...auth(), organizationId: randomUUID() };
    await expect(plans.update(stranger, hubspot, { later: 'review' })).rejects.toMatchObject({ status: 404, response: { error: { code: 'INTEGRATION_CONNECTION_NOT_FOUND' } } });
  });
});

describe("the connection's settings, written by more than one hand", () => {
  const read = async (id: string) => (await prisma.integrationConnection.findUniqueOrThrow({ where: { id } })).settings as Record<string, unknown>;

  it('a finished first import clears the record-limit note; the limit note merges in', async () => {
    const id = await connection('tally', { formId: 'f1', importCheckpoint: { page: 3 } });
    await markImportCapped(prisma, id, 20000, new Date('2026-12-22T10:00:00Z'));
    expect(await read(id)).toMatchObject({ formId: 'f1', importCheckpoint: { page: 3 }, importCapped: { max: 20000 } });
    await markFirstImport(prisma, id, { doneAt: '2026-12-22T11:00:00.000Z', source: 'Tally · f1', key: importFingerprint({ formId: 'f1' }), held: ['tally:form\tsub-1'] });
    const after = await read(id);
    expect(after.importCapped).toBeUndefined();
    expect(after).toMatchObject({ formId: 'f1', firstImport: { key: importFingerprint({ formId: 'f1' }), held: ['tally:form\tsub-1'] } });
  });

  it("saving the app's setup replaces its own keys and keeps the plan and the mark as the row holds them now", async () => {
    const id = await connection('hubspot', { propertyMap: { minBudget: 'old' }, importCheckpoint: { at: 1 }, importCapped: { max: 5 } });
    // Written after the save read the row (the race): a plan chosen, a first import finished.
    await plans.update(auth(), id, { later: 'call' });
    await markFirstImport(prisma, id, { doneAt: '2026-12-22T11:00:00.000Z', source: 'HubSpot contacts', key: 'k1', held: [] });
    await replaceAppSettings(prisma, id, { propertyMap: { minBudget: 'new' } });
    const after = await read(id);
    expect(after).toEqual({
      propertyMap: { minBudget: 'new' },
      callPlan: expect.objectContaining({ later: 'call', chosenBy: userId }),
      firstImport: expect.objectContaining({ key: 'k1' }),
    });
  });
});

describe('a held lead fills in the form again', () => {
  it('held only for the go-ahead on an app import: the fresh submission starts their outreach', async () => {
    const held = await lead(other, 'Emma', '+12145550163', [HUBSPOT_WAITING]);
    const intake = new LeadIntakeService(prisma, new LeadStateService(prisma));
    const result = await intake.intake(
      {
        orgId,
        leadSourceId: null,
        sourceName: 'Website form',
        channel: 'webhook',
        normalizedPhone: '+12145550163',
        normalizedEmail: null,
        values: { phone: '+12145550163' } as never,
        submittedAt: new Date(),
        actor: { type: 'system' },
        releaseHeld: true,
      },
      async () => {
        throw new Error('expected the submission to join the existing lead');
      },
    );
    expect(result).toMatchObject({ leadId: held, matchedBy: 'phone' });
    const after = await prisma.lead.findUniqueOrThrow({ where: { id: held } });
    // Paused again at once: this office has no Telnyx account, but nothing here should stay live.
    await prisma.lead.update({ where: { id: held }, data: { automationPaused: true } });
    expect(after).toMatchObject({ needsReview: false, reviewReasons: [], automationPaused: false, submissionCount: 2 });
  });
});
