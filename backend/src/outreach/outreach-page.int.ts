import { randomUUID } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditService } from '@/audit/audit.service';
import { PrismaService } from '@/common/prisma/prisma.service';
import { FileImportService } from '@/file-import/file-import.service';
import { ImportEngineService } from '@/file-import/import-engine.service';
import { ImportReviewService } from '@/file-import/import-review.service';
import { DuplicateScannerService } from '@/lead/duplicates/duplicate-scanner.service';
import { LeadIntakeService } from '@/lead/duplicates/lead-intake.service';
import { LeadStateService } from '@/lead/lead-state.service';
import { enqueueOutreach, fromSource } from './batches';
import { OutreachService } from './outreach.service';
import type { OutreachRequest } from './schedule';

/**
 * The Outreach page against the real database (backend/.env): one launch, named by where it came
 * from, and what came of each of its leads, from the calls on record since release:
 * talked, voicemail, no answer, failed, texted only, waiting (incl. on a call now), skipped,
 * cancelled, and how many booked; then the same leads listed and filtered.
 * Nothing is dialled: the calls are rows written here. The batch is set far in the future, and the
 * office has no Telnyx account. Fictional 555-01xx numbers. The office is removed at the end.
 * Run: npx vitest run -c vitest.integration.config.ts src/outreach/outreach-page.int.ts
 */

const prisma = new PrismaService({ get: () => undefined } as unknown as ConfigService);
const audit = new AuditService(prisma);
const service = new OutreachService(prisma, { getStrategy: async () => ({ guardrails: {} }) } as never, audit);

let orgId: string;
let userId: string;
let batchId: string;
const FAR = new Date('2030-06-03T15:00:00Z');

async function lead(name: string, n: number, over: Record<string, unknown> = {}) {
  const phone = `+1512555${String(100 + n).padStart(4, '0')}`;
  return (
    await prisma.lead.create({
      data: { orgId, firstName: name, lastName: 'Test', phone, normalizedPhone: phone, phoneValid: true, status: 'new', automationPaused: true, ...over },
    })
  ).id;
}

/** Marks a lead of the batch released an hour ago, with these calls since. */
async function released(leadId: string, calls: { status: 'completed' | 'no_answer' | 'failed' | 'in_progress'; disposition?: string | null }[]) {
  const at = new Date(Date.now() - 3600_000);
  await prisma.outreachBatchLead.updateMany({ where: { batchId, leadId }, data: { state: 'released', releasedAt: at } });
  for (const c of calls) {
    await prisma.call.create({ data: { orgId, leadId, status: c.status, disposition: (c.disposition ?? null) as never, createdAt: new Date(at.getTime() + 60_000) } });
  }
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `outreach-page-int ${randomUUID().slice(0, 8)}` } })).id;
  userId = (await prisma.user.create({ data: { orgId, firstName: 'Owner', lastName: 'Test', email: `outreach-owner-${randomUUID()}@example.test`, password: 'not-a-real-hash' } })).id;

  const ids = {
    talked: await lead('Talked', 1),
    voicemail: await lead('Voicemail', 2),
    noAnswer: await lead('Noanswer', 3),
    failed: await lead('Failed', 4),
    calling: await lead('Calling', 5),
    // Texted, its outreach still running: the call is yet to come.
    texted: await lead('Texted', 6, { firstContactAt: new Date(), status: 'contacting', automationPaused: false }),
    queued: await lead('Queued', 7),
    skipped: await lead('Skipped', 8),
    booked: await lead('Booked', 9, { status: 'appointment_booked', firstContactAt: new Date() }),
    // An older call before release does not count for this launch.
    retried: await lead('Retried', 10),
  };
  const req: OutreachRequest = fromSource({ mode: 'scheduled', startAt: FAR, timeZone: 'America/Chicago', by: { userId } } as OutreachRequest, { kind: 'file', name: 'open-house-dec.csv' });
  await prisma.$transaction((tx) => enqueueOutreach(tx, audit, orgId, req, Object.values(ids), 2));
  batchId = req.batchId!;

  await released(ids.talked, [{ status: 'no_answer', disposition: 'no_answer' }, { status: 'completed', disposition: 'connected' }]);
  await released(ids.voicemail, [{ status: 'completed', disposition: 'voicemail' }]);
  await released(ids.noAnswer, [{ status: 'no_answer', disposition: 'busy' }]);
  await released(ids.failed, [{ status: 'failed', disposition: 'invalid_number' }]);
  await released(ids.calling, [{ status: 'in_progress' }]);
  await released(ids.texted, []);
  await released(ids.booked, [{ status: 'completed', disposition: 'connected' }]);
  await prisma.call.create({ data: { orgId, leadId: ids.retried, status: 'completed', disposition: 'connected', createdAt: new Date(Date.now() - 86_400_000) } });
  await released(ids.retried, [{ status: 'failed', disposition: 'failed' }]);
  await prisma.outreachBatchLead.updateMany({ where: { batchId, leadId: ids.skipped }, data: { state: 'skipped', skipReason: 'NO_DIALABLE_PHONE' } });
});

afterAll(async () => {
  await prisma.organization.delete({ where: { id: orgId } }).catch(() => undefined);
  await prisma.$disconnect();
});

describe('the Outreach page', () => {
  it('names each launch and counts what came of its leads from the calls since release', async () => {
    const { items } = await service.list(orgId);
    expect(items).toHaveLength(1);
    expect(items[0].source).toEqual({ kind: 'file', name: 'open-house-dec.csv' });
    expect(items[0].total).toBe(10);
    expect(items[0].progress).toEqual({
      talked: 2, // a conversation beats an earlier no answer; the booked lead talked too
      voicemail: 1,
      noAnswer: 1,
      failed: 2, // a connected call from before this launch does not count for it
      texted: 1,
      waiting: 2, // still queued, and one on a call now
      inProgress: 1, // texted, and its outreach still has a call to make (M-5)
      skipped: 1, // at release
      held: 2, // approved with it but never added (do not contact, no phone)
      cancelled: 0,
      booked: 1,
      removed: 0,
    });
  });

  it('lists the leads of a launch, filtered by result', async () => {
    const names = async (result: Parameters<OutreachService['leads']>[2]) =>
      (await service.leads(orgId, batchId, result, 1)).items.map((l) => l.name.split(' ')[0]).sort();
    expect(await names('failed')).toEqual(['Failed', 'Retried']);
    expect(await names('waiting')).toEqual(['Calling', 'Queued']);
    expect(await names('booked')).toEqual(['Booked']);
    expect(await names('texted')).toEqual(['Texted']);
    const all = await service.leads(orgId, batchId, 'all', 1);
    expect(all.total).toBe(10);
    const skipped = all.items.find((l) => l.name.startsWith('Skipped'));
    expect(skipped).toMatchObject({ result: 'skipped', skipReason: 'NO_DIALABLE_PHONE', calls: 0 });
    const talked = all.items.find((l) => l.name.startsWith('Talked'));
    expect(talked).toMatchObject({ result: 'talked', calls: 2 });
  });

  it('names a file upload after its file, and rows approved later in Import Review after the same file', async () => {
    const office = (await prisma.organization.create({ data: { name: `outreach-page-int files ${randomUUID().slice(0, 8)}` } })).id;
    try {
      const owner = (await prisma.user.create({ data: { orgId: office, firstName: 'Owner', lastName: 'Test', email: `outreach-files-${randomUUID()}@example.test`, password: 'not-a-real-hash' } })).id;
      const config = { get: (k: string) => (k === 'FILE_IMPORT_MAX_BYTES' ? 5_000_000 : k === 'OUTREACH_SCHEDULING_ENABLED') } as unknown as ConfigService;
      const scanner = new DuplicateScannerService(prisma);
      vi.spyOn(scanner, 'scanOrgSoon').mockImplementation(() => undefined);
      const reviews = new ImportReviewService(prisma, audit, config as never, null as never);
      const intake = new LeadIntakeService(prisma, new LeadStateService(prisma));
      const files = new FileImportService(prisma, new ImportEngineService(prisma, audit, intake), reviews, { publish: vi.fn() } as never, audit, config as never, scanner);
      const text = 'Full Name,Phone\nFile One,+15125550181\nFile Two,+15125550182\n';
      const file = () => ({ originalname: 'open-house-dec.csv', size: Buffer.byteLength(text), buffer: Buffer.from(text) });
      const later = { mode: 'scheduled' as const, date: '2030-06-03', time: '10:00', timeZone: 'America/Chicago' };

      const p = await files.preview(office, file(), null, null);
      await files.commit({ organizationId: office, userId: owner }, file(), p.mapping.columns, randomUUID(), null, [2], false, later);
      const row = await prisma.importRow.findFirstOrThrow({ where: { orgId: office, reviewState: 'pending' } });
      await reviews.approve({ organizationId: office, userId: owner }, [row.id], later);

      const { items } = await service.list(office);
      expect(items.map((b) => b.source).reverse()).toEqual([
        { kind: 'file', name: 'open-house-dec.csv' },
        { kind: 'import_review', name: 'open-house-dec.csv' },
      ]);
      expect(items.every((b) => b.status === 'pending' && b.progress.waiting === 1)).toBe(true);
    } finally {
      await prisma.organization.delete({ where: { id: office } });
    }
  });

  it('pages 25 at a time and refuses another office’s launch', async () => {
    expect((await service.leads(orgId, batchId, 'all', 2)).items).toEqual([]);
    const other = (await prisma.organization.create({ data: { name: `outreach-page-int other ${randomUUID().slice(0, 8)}` } })).id;
    try {
      await expect(service.leads(other, batchId, 'all', 1)).rejects.toMatchObject({ status: 404 });
      expect((await service.list(other)).items).toEqual([]);
    } finally {
      await prisma.organization.delete({ where: { id: other } });
    }
  });
});
