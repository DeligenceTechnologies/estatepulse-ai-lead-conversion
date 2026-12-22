import { randomUUID } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditService } from '@/audit/audit.service';
import { PrismaService } from '@/common/prisma/prisma.service';
import { DuplicateScannerService } from './duplicates/duplicate-scanner.service';
import { DuplicatesController } from './duplicates/duplicates.controller';
import { LeadMergeService } from './duplicates/lead-merge.service';
import { LeadEditService } from './lead-edit.service';
import { LeadReviewService } from './lead-review.service';
import { LeadStateService } from './lead-state.service';
import { LeadTimezoneService } from './lead-timezone.service';
import { LeadsController } from './leads.controller';

/**
 * All Leads against the real database (backend/.env), for the launch review fixes:
 * - the Needs review tab lists exactly the held leads, counts them as the stats say, and its bulk
 *   approve clears them (GS-1, OS-2);
 * - a lead's duplicate warning follows its open pairs on the Duplicates screen, so "Not the same
 *   person" ends it (DU-1).
 * No lead is released: every lead here has a status that outreach never picks up, or no phone.
 * Fictional numbers only. The office is removed at the end.
 * Run: npx vitest run -c vitest.integration.config.ts src/lead/needs-review-list.int.ts
 */

const prisma = new PrismaService({ get: () => undefined } as unknown as ConfigService);
const fake = () => new Proxy({}, { get: () => vi.fn(async () => ({})) }) as any;
const timezones = new LeadTimezoneService(prisma, fake(), fake(), fake());
const reviews = new LeadReviewService(prisma, new AuditService(prisma), new LeadStateService(prisma), { get: () => false } as never);
const leads = new LeadsController(prisma, fake(), fake(), timezones, reviews, new LeadEditService(prisma, fake(), fake(), fake(), timezones, fake()), fake());
const merges = new LeadMergeService(prisma, new AuditService(prisma), new LeadStateService(prisma), { publish: () => undefined } as any);
const duplicates = new DuplicatesController(prisma, merges, new DuplicateScannerService(prisma));

let orgId: string;
let userId: string;
const auth = () => ({ organizationId: orgId, userId, sessionId: randomUUID(), roleIds: [], permissions: ['lead.view', 'lead.view_all', 'import.approve'] }) as any;

async function lead(name: string, n: number, opts: { reasons?: string[] } = {}) {
  const phone = `+1512555${String(n).padStart(4, '0')}`;
  const reasons = opts.reasons ?? [];
  return (
    await prisma.lead.create({
      data: {
        orgId,
        firstName: name,
        lastName: 'Test',
        phone,
        normalizedPhone: phone,
        phoneValid: true,
        // Not "new": the guarded release never unpauses it, so approving here contacts nobody.
        status: 'contacting',
        reviewReasons: reasons,
        needsReview: reasons.length > 0,
        automationPaused: true,
      },
    })
  ).id;
}
const list = (query: Record<string, string>) => leads.list(auth(), { page: '1', limit: '50', ...query } as any);

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `needs-review-int ${randomUUID().slice(0, 8)}` } })).id;
  userId = (await prisma.user.create({ data: { orgId, firstName: 'Admin', lastName: 'Test', email: `needs-review-${randomUUID()}@example.test`, password: 'not-a-real-hash' } })).id;
});

afterAll(async () => {
  await prisma.organization.delete({ where: { id: orgId } }).catch(() => undefined);
  await prisma.$disconnect();
});

describe('All Leads → Needs review', () => {
  it('lists only held leads, counts them like the stats, and bulk approve clears them', async () => {
    const sheet = await lead('Sheet', 201, { reasons: ['Imported from Google Sheets — awaiting owner approval'] });
    const flagged = await lead('Flagged', 202, { reasons: ['Budget: range was reversed (9 – 5); swapped'] });
    await lead('Clean', 203);

    const page = await list({ needsReview: 'true' });
    expect(page.data.map((l) => l.id).sort()).toEqual([sheet, flagged].sort());
    expect((await leads.stats(auth())).needsReview).toBe(2);

    const result = await leads.approveReviews(auth(), { leadIds: [sheet, flagged] });
    expect(result).toMatchObject({ approved: 2, skipped: 0 });
    expect((await list({ needsReview: 'true' })).data).toEqual([]);
    expect((await leads.stats(auth())).needsReview).toBe(0);

    // Approving again: nothing waits any more, so both are skipped, not errors.
    expect(await leads.approveReviews(auth(), { leadIds: [sheet, flagged] })).toMatchObject({ approved: 0, skipped: 2 });
  });
});

describe('the duplicate warning in All Leads', () => {
  it('follows the open pairs: "Not the same person" ends it', async () => {
    const a = await lead('Dana', 301);
    const b = await lead('Dan', 302);
    const [x, y] = a < b ? [a, b] : [b, a];
    const pairId = (await prisma.duplicateCandidate.create({ data: { orgId, leadAId: x, leadBId: y, score: 100, reasons: ['Same phone number'] } })).id;
    const openDuplicates = async (id: string) => (await list({})).data.find((l) => l.id === id)?.openDuplicates;

    expect(await openDuplicates(a)).toBe(1);
    expect(await openDuplicates(b)).toBe(1);
    expect((await leads.one(auth(), a)).openDuplicates).toBe(1);

    await duplicates.dismiss(auth(), pairId);

    expect(await openDuplicates(a)).toBe(0);
    expect(await openDuplicates(b)).toBe(0);
  });
});
