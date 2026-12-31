import { randomUUID } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditService } from '@/audit/audit.service';
import { PrismaService } from '@/common/prisma/prisma.service';
import { DuplicateScannerService } from '@/lead/duplicates/duplicate-scanner.service';
import { LeadIntakeService } from '@/lead/duplicates/lead-intake.service';
import { LeadStateService } from '@/lead/lead-state.service';
import { FileImportService } from '@/file-import/file-import.service';
import { ImportEngineService } from '@/file-import/import-engine.service';
import { ImportReviewService } from '@/file-import/import-review.service';
import { LeadOutreachStartService } from './lead-outreach-start.service';
import { LeadsController } from './leads.controller';
import { DashboardController } from './dashboard.controller';

/**
 * Save without calling, end to end against the real database (backend/.env):
 * - a file import that saves its ticked rows puts them in Leads → Saved only, never queued or released;
 * - Import Review's approve with a save does the same;
 * - the list filter, the tab count and the row's chip agree, and New Inbound leaves them out;
 * - starting them: the preview counts who is called and who is skipped and why, a schedule queues the
 *   callable ones (far ahead, so no runner releases them), a number abroad goes to Needs review;
 * - a cancelled schedule puts them back in Saved only; a fresh form submission starts a saved lead,
 *   but not one a person paused by hand.
 * The office has no Telnyx account, so no lead is ever contacted. Fictional 555-01xx numbers.
 * The office is removed at the end.
 * Run: npx vitest run -c vitest.integration.config.ts src/lead/save-without-calling.int.ts
 */

const fake = () => ({}) as never;
const prisma = new PrismaService({ get: () => undefined } as unknown as ConfigService);
const audit = new AuditService(prisma);
const state = new LeadStateService(prisma);
const intake = new LeadIntakeService(prisma, state);
const scanner = new DuplicateScannerService(prisma);
vi.spyOn(scanner, 'scanOrgSoon').mockImplementation(() => undefined);
let schedulingOn = true;
const config = {
  get: (k: string) => (k === 'FILE_IMPORT_MAX_BYTES' ? 5_000_000 : k === 'OUTREACH_SCHEDULING_ENABLED' ? schedulingOn : false),
} as unknown as ConfigService;
const reviews = new ImportReviewService(prisma, audit, config as never, null as never);
const files = new FileImportService(prisma, new ImportEngineService(prisma, audit, intake), reviews, { publish: vi.fn() } as never, audit, config as never, scanner);
// The office has no Telnyx account, so it has no number to call from (the real check, unstubbed).
const starts = new LeadOutreachStartService(prisma, audit, { canReachLeads: async () => true } as never, config as never);
const leads = new LeadsController(prisma, fake(), fake(), fake(), fake(), fake(), starts);

let orgId: string;
let userId: string;
let agentId: string;
const ALL = ['lead.view', 'lead.view_all', 'lead.outreach', 'import.approve', 'import.upload'];
const owner = () => ({ organizationId: orgId, userId, sessionId: randomUUID(), roleIds: [], permissions: ALL }) as any;
const agent = () => ({ organizationId: orgId, userId: agentId, sessionId: randomUUID(), roleIds: [], permissions: ['lead.view', 'lead.outreach'] }) as any;
const FAR = { mode: 'scheduled' as const, date: '2030-06-03', time: '10:00', timeZone: 'America/Chicago' };

const csv = (rows: string) => {
  const text = `Full Name,Phone,Email\n${rows}`;
  return () => ({ originalname: `saved-${randomUUID().slice(0, 6)}.csv`, size: Buffer.byteLength(text), buffer: Buffer.from(text) });
};

/** Every lead in Saved only, by first name. */
async function notCalled(auth = owner(), extra: Record<string, string> = {}) {
  const page = await leads.list(auth, { notCalled: 'true', limit: '100', ...extra });
  return page.data.map((l) => l.firstName).sort();
}

const byName = (name: string) => prisma.lead.findFirstOrThrow({ where: { orgId, firstName: name } });

/** A lead put straight in the database, saved without calling unless `over` says otherwise. */
async function lead(name: string, phone: string | null, over: Record<string, unknown> = {}) {
  return (
    await prisma.lead.create({
      data: { orgId, firstName: name, lastName: 'Test', phone, normalizedPhone: phone, phoneValid: !!phone, status: 'new', automationPaused: true, ...over },
    })
  ).id;
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `save-without-calling-int ${randomUUID().slice(0, 8)}` } })).id;
  userId = (await prisma.user.create({ data: { orgId, firstName: 'Owner', lastName: 'Test', email: `saved-owner-${randomUUID()}@example.test`, password: 'not-a-real-hash' } })).id;
  agentId = (await prisma.user.create({ data: { orgId, firstName: 'Agent', lastName: 'Test', email: `saved-agent-${randomUUID()}@example.test`, password: 'not-a-real-hash' } })).id;
  // The office picked its countries: a lead abroad is held (every country is contacted until an office picks).
  await prisma.organizationSetting.upsert({ where: { orgId }, create: { orgId, contactCountries: ['US', 'CA'] }, update: { contactCountries: ['US', 'CA'] } });
});

afterAll(async () => {
  await prisma.organization.delete({ where: { id: orgId } }).catch(() => undefined);
  await prisma.$disconnect();
});

describe('saving without calling', () => {
  it('a file import saves its ticked rows into Leads → Saved only, and nobody is queued or released', async () => {
    const f = csv('Saved One,+15125550171,saved.one@example.com\nSaved Two,+15125550172,saved.two@example.com\nLeft Unticked,+15125550173,\n');
    const p = await files.preview(orgId, f(), null, null);
    const batch = await files.commit({ organizationId: orgId, userId }, f(), p.mapping.columns, randomUUID(), null, [2, 3], false, { mode: 'save' });

    expect(batch.approval).toMatchObject({ approved: 2, released: 0, saved: 2 });
    expect(batch.approval?.outreach).toBeUndefined();
    expect(await notCalled()).toEqual(['Saved', 'Saved']);
    const one = await byName('Saved');
    expect(one).toMatchObject({ automationPaused: true, needsReview: false, status: 'new' });
    expect(await prisma.outreachBatchLead.count({ where: { orgId } })).toBe(0);
    // The unticked row waits in Import Review, outside every lead list.
    const unticked = await prisma.importRow.findFirstOrThrow({ where: { orgId, lead: { firstName: 'Left' } } });
    expect(unticked.reviewState).toBe('pending');
  });

  it('Import Review approves with a save the same way', async () => {
    const unticked = await prisma.importRow.findFirstOrThrow({ where: { orgId, lead: { firstName: 'Left' } } });
    const result = await reviews.approve({ organizationId: orgId, userId }, [unticked.id], { mode: 'save' });
    expect(result).toMatchObject({ approved: 1, released: 0, saved: 1 });
    expect(await notCalled()).toEqual(['Left', 'Saved', 'Saved']);
  });

  it('Saved only and Up next: the list filters, the tab counts and the chips agree, and nothing is in both', async () => {
    await lead('Reviewing', '+15125550174', { needsReview: true, reviewReasons: ['Something to check'] });
    await lead('Opted', '+15125550175', { dncStatus: true });
    await lead('Calling', '+15125550176', { status: 'contacting', firstContactAt: new Date() });
    await lead('Starting', '+15125550177', { automationPaused: false });
    expect(await notCalled()).toEqual(['Left', 'Saved', 'Saved']);

    const stats = await leads.stats(owner());
    expect(stats.notCalled).toBe(3);
    // The badge counts only what outreach reaches by itself: not Needs review, not an opted-out lead, not a saved one.
    expect(stats.upNext).toBe(1);
    const starting = await leads.list(owner(), { search: 'Starting', limit: '100' });
    expect(starting.data[0].outreach).toEqual({ state: 'up_next' });
    // The dashboard's "Not contacted yet" opens Up next: the same leads, the same number.
    const dashboard = await new DashboardController(prisma).summary(owner());
    expect(dashboard.attention.neverContacted).toBe(1);
    const page = await leads.list(owner(), { notCalled: 'true', limit: '100' });
    expect(page.data.every((l) => l.outreach?.state === 'not_called')).toBe(true);
  });
});

describe('starting leads that were saved', () => {
  it('the preview says who is called, who is skipped and why, before anyone confirms', async () => {
    await lead('Nophone', null);
    await lead('Abroad', '+919876500171');
    await lead('Texting', '+15125550178', { takenOverById: agentId });
    const preview = await starts.preview(owner(), { filter: {} });
    expect(preview).toMatchObject({
      selected: 6,
      ready: 3,
      skipped: { noPhone: 1, agentTexting: 1, gone: 0 },
      heldForCountry: 1,
      phoneLine: false,
      scheduling: true,
    });
    // Picked by id: one that is not waiting any more is counted, not started.
    const calling = await byName('Calling');
    const picked = await starts.preview(owner(), { leadIds: [(await byName('Left')).id, calling.id] });
    expect(picked).toMatchObject({ selected: 1, ready: 1, skipped: { gone: 1 } });
    // The search box narrows it the same way the list does.
    expect((await starts.preview(owner(), { filter: { search: 'saved' } })).selected).toBe(2);
  });

  it('Start now is refused while no number is connected to call from; a schedule is allowed', async () => {
    await expect(starts.start(owner(), { filter: {} }, { mode: 'now' })).rejects.toMatchObject({ response: { error: { code: 'NO_PHONE_LINE' } } });
  });

  it('a schedule queues the callable leads on one batch, sends the one abroad to Needs review, and leaves the rest waiting', async () => {
    const result = await starts.start(owner(), { filter: {} }, FAR);
    expect(result).toMatchObject({ started: 3, skipped: { noPhone: 1, agentTexting: 1, gone: 0 }, heldForCountry: 1 });
    expect(result.outreach).toMatchObject({ mode: 'scheduled', queued: 3 });

    expect(await notCalled()).toEqual(['Nophone', 'Texting']);
    const abroad = await byName('Abroad');
    expect(abroad.needsReview).toBe(true);
    expect(abroad.reviewReasons[0]).toContain('Not contacted yet');
    const page = await leads.list(owner(), { search: 'Saved', limit: '100' });
    expect(page.data.every((l) => l.outreach?.state === 'scheduled')).toBe(true);
    // Scheduled leads leave Saved only and count as about to be contacted, with their start time on the chip.
    expect((await leads.stats(owner())).upNext).toBe(4);
    const events = await prisma.leadEvent.count({ where: { orgId, type: 'outreach_scheduled' } });
    expect(events).toBe(3);
  });

  it('starting the same leads again does nothing twice', async () => {
    const saved = await byName('Saved');
    await expect(starts.start(owner(), { leadIds: [saved.id] }, FAR)).rejects.toMatchObject({ response: { error: { code: 'NOTHING_TO_START' } } });
    expect(await prisma.outreachBatchLead.count({ where: { orgId } })).toBe(3);
  });

  it('a cancelled schedule puts its leads back in Saved only', async () => {
    const batch = await prisma.outreachBatch.findFirstOrThrow({ where: { orgId } });
    // Named for the Outreach page: started from Leads → Saved only.
    expect(batch).toMatchObject({ sourceKind: 'saved', sourceName: null });
    await prisma.outreachBatchLead.updateMany({ where: { batchId: batch.id, state: 'queued' }, data: { state: 'cancelled' } });
    await prisma.outreachBatch.update({ where: { id: batch.id }, data: { status: 'cancelled', cancelledAt: new Date() } });
    expect(await notCalled()).toEqual(['Left', 'Nophone', 'Saved', 'Saved', 'Texting']);
  });

  it('with scheduling off, Start now releases them at once (once a number is connected)', async () => {
    schedulingOn = false;
    // A connected number, without creating a Telnyx account row a running watcher could act on.
    const realCheck = (starts as any).phoneLine;
    (starts as any).phoneLine = async () => true;
    try {
      const left = await byName('Left');
      const result = await starts.start(owner(), { leadIds: [left.id] }, { mode: 'now' });
      expect(result).toMatchObject({ started: 1 });
      expect((await byName('Left')).automationPaused).toBe(false);
      expect(await prisma.leadEvent.count({ where: { orgId, leadId: left.id, type: 'outreach_started' } })).toBe(1);
    } finally {
      schedulingOn = true;
      (starts as any).phoneLine = realCheck;
    }
  });

  it('an agent without the whole office sees and starts only their own leads', async () => {
    expect(await notCalled(agent())).toEqual([]);
    const mine = await lead('Mine', '+15125550179', { assignedToId: agentId });
    expect(await notCalled(agent())).toEqual(['Mine']);
    expect((await starts.preview(agent(), { filter: {} })).selected).toBe(1);
    // Someone else's lead, picked by id, is not theirs to start.
    const saved = await byName('Saved');
    expect(await starts.preview(agent(), { leadIds: [saved.id, mine] })).toMatchObject({ selected: 1, skipped: { gone: 1 } });
  });
});

describe('a saved lead fills in a form again', () => {
  const submit = (phone: string) =>
    intake.intake(
      {
        orgId,
        leadSourceId: null,
        sourceName: 'Website form',
        channel: 'webhook',
        normalizedPhone: phone,
        normalizedEmail: null,
        values: { phone } as never,
        submittedAt: new Date(),
        releaseHeld: true,
      },
      async () => {
        throw new Error('expected a match, not a new lead');
      },
    );

  it('outreach starts: they asked again', async () => {
    const id = await lead('Returning', '+15125550180');
    await submit('+15125550180');
    expect((await prisma.lead.findUniqueOrThrow({ where: { id } })).automationPaused).toBe(false);
  });

  it('not when a person paused them by hand before their first call', async () => {
    const id = await lead('Handpaused', '+15125550181');
    await state.record({ orgId, leadId: id, type: 'outreach_paused', source: 'agent', actor: { type: 'user', id: userId }, reason: 'Paused by hand' });
    await submit('+15125550181');
    expect((await prisma.lead.findUniqueOrThrow({ where: { id } })).automationPaused).toBe(true);
  });
});
