import { randomUUID } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditService } from '@/audit/audit.service';
import { PrismaService } from '@/common/prisma/prisma.service';
import { LeadStateService } from '@/lead/lead-state.service';
import { DuplicateScannerService } from './duplicate-scanner.service';
import { DuplicatesController } from './duplicates.controller';
import { MERGED_DUPLICATE_REASON, NOT_DUPLICATE_REASON } from './duplicate-note';
import { LeadMergeService } from './lead-merge.service';

/**
 * "Not the same person", merge and undo against the real database (backend/.env): the
 * "Possible duplicate" warning on a lead goes when its last open pair is answered, stays while
 * another open pair is left, and a held lead stays in review instead of being released.
 * Leads are paused or never contacted; fictional numbers only. The office is removed at the end.
 * Run: npx vitest run -c vitest.integration.config.ts src/lead/duplicates/duplicate-note.int.ts
 */

const prisma = new PrismaService({ get: () => undefined } as unknown as ConfigService);
const merges = new LeadMergeService(prisma, new AuditService(prisma), new LeadStateService(prisma), { publish: () => undefined } as any);
const controller = new DuplicatesController(prisma, merges, new DuplicateScannerService(prisma));

const WARNING = 'Possible duplicate: another lead has the same phone or email';
const IMPORTED = 'Imported from a file — awaiting owner approval';

let orgId: string;
let userId: string;
const auth = () => ({ organizationId: orgId, userId, permissions: ['lead.view', 'lead.view_all', 'duplicate.view', 'duplicate.merge'] }) as any;

async function lead(name: string, n: number, opts: { reasons: string[]; held: boolean }) {
  const phone = `+1512555${String(n).padStart(4, '0')}`;
  return (
    await prisma.lead.create({
      data: {
        orgId,
        firstName: name,
        lastName: 'Test',
        phone,
        normalizedPhone: phone,
        phoneValid: true,
        reviewReasons: opts.reasons,
        needsReview: opts.reasons.length > 0,
        automationPaused: opts.held,
      },
    })
  ).id;
}
async function pair(a: string, b: string) {
  const [x, y] = a < b ? [a, b] : [b, a];
  return (await prisma.duplicateCandidate.create({ data: { orgId, leadAId: x, leadBId: y, score: 100, reasons: ['Same phone number'] } })).id;
}
const facts = (id: string) => prisma.lead.findUniqueOrThrow({ where: { id }, select: { reviewReasons: true, needsReview: true, automationPaused: true } });

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `duplicate-note-int ${randomUUID().slice(0, 8)}` } })).id;
  userId = (await prisma.user.create({ data: { orgId, firstName: 'Admin', lastName: 'Test', email: `dup-note-${randomUUID()}@example.test`, password: 'not-a-real-hash' } })).id;
});

afterAll(async () => {
  await prisma.organization.delete({ where: { id: orgId } }).catch(() => undefined);
  await prisma.$disconnect();
});

describe('answering a possible duplicate', () => {
  it('"Not the same person" takes the warning off, but only from a lead with no open pair left', async () => {
    const a = await lead('Ana', 101, { reasons: [WARNING], held: false });
    const b = await lead('Ben', 102, { reasons: [WARNING, 'Phone: looks unusual'], held: false });
    const c = await lead('Cal', 103, { reasons: [WARNING], held: false });
    const ab = await pair(a, b);
    await pair(a, c);

    await controller.dismiss(auth(), ab);

    // Ben: no pair left, warning gone, his other reason stays.
    expect(await facts(b)).toMatchObject({ reviewReasons: ['Phone: looks unusual'], needsReview: true });
    // Ana: still paired with Cal, so the warning is still true.
    expect(await facts(a)).toMatchObject({ reviewReasons: [WARNING], needsReview: true });
    expect((await prisma.duplicateCandidate.findUniqueOrThrow({ where: { id: ab } })).status).toBe('dismissed');
  });

  it('a lead held only for the warning stays held, with a note to approve it', async () => {
    const d = await lead('Dee', 104, { reasons: [WARNING], held: true });
    const e = await lead('Eve', 105, { reasons: [WARNING], held: false });
    const f = await lead('Fay', 106, { reasons: [IMPORTED, WARNING], held: true });
    const de = await pair(d, e);
    const ef = await pair(e, f);

    await controller.dismiss(auth(), de);
    expect(await facts(d)).toEqual({ reviewReasons: [NOT_DUPLICATE_REASON], needsReview: true, automationPaused: true });
    // Eve is still paired with Fay.
    expect((await facts(e)).reviewReasons).toEqual([WARNING]);

    await controller.dismiss(auth(), ef);
    expect(await facts(e)).toEqual({ reviewReasons: [], needsReview: false, automationPaused: false });
    // Fay keeps the import's own note, so she waits in Import Review as before, now without the warning.
    expect(await facts(f)).toEqual({ reviewReasons: [IMPORTED], needsReview: true, automationPaused: true });
  });

  it('dismissing a pair twice says it is gone', async () => {
    const g = await lead('Gus', 107, { reasons: [WARNING], held: false });
    const h = await lead('Hal', 108, { reasons: [WARNING], held: false });
    const gh = await pair(g, h);
    await controller.dismiss(auth(), gh);
    await expect(controller.dismiss(auth(), gh)).rejects.toThrow(/No such open duplicate/);
  });

  it('merge answers the kept lead only when no other open pair is left; undo answers both', async () => {
    const k = await lead('Kim', 109, { reasons: [WARNING], held: true });
    const m = await lead('Kim', 110, { reasons: [WARNING], held: false });
    const o = await lead('Kimberly', 111, { reasons: [WARNING], held: false });
    const km = await pair(k, m);
    const ko = await pair(k, o);

    const merged = await controller.mergePair(auth(), km, { survivorId: k } as any);
    // Kim is still paired with Kimberly: the warning stays.
    expect((await facts(k)).reviewReasons).toEqual([WARNING]);

    await controller.dismiss(auth(), ko);
    expect(await facts(k)).toEqual({ reviewReasons: [NOT_DUPLICATE_REASON], needsReview: true, automationPaused: true });

    // Undo: the snapshot brings the old warning back, but the pair is now dismissed, so it is answered.
    await merges.unmerge(orgId, merged.mergeId, { type: 'user', id: userId });
    expect((await facts(m)).reviewReasons).toEqual([]);
    expect((await facts(k)).reviewReasons).toEqual([NOT_DUPLICATE_REASON]);
  });

  it('a merge that settles the last pair leaves the held lead in review', async () => {
    const p = await lead('Pat', 112, { reasons: [WARNING], held: true });
    const q = await lead('Pat', 113, { reasons: [WARNING], held: false });
    const pq = await pair(p, q);
    await controller.mergePair(auth(), pq, { survivorId: p } as any);
    expect(await facts(p)).toEqual({ reviewReasons: [MERGED_DUPLICATE_REASON], needsReview: true, automationPaused: true });
  });
});
