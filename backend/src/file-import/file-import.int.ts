import { randomUUID } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditService } from '@/audit/audit.service';
import { PrismaService } from '@/common/prisma/prisma.service';
import { DuplicateScannerService } from '@/lead/duplicates/duplicate-scanner.service';
import { LeadIntakeService } from '@/lead/duplicates/lead-intake.service';
import { LeadStateService } from '@/lead/lead-state.service';
import { FileImportService } from './file-import.service';
import { ImportEngineService } from './import-engine.service';
import { ImportReviewService } from './import-review.service';

/**
 * A CSV upload against the real database (backend/.env), with the rows a tester reported on
 * 2026-12-21: budgets over a million, a negative and a pound budget, phones with no country code,
 * the same person twice in one file, and the same inbox written with dots or a +tag.
 * Nothing is approved, so no lead is released to outreach; fictional numbers only (555-01xx).
 * Everything is removed with its office at the end.
 * Run: npx vitest run -c vitest.integration.config.ts src/file-import/file-import.int.ts
 */

const config = { get: (k: string) => (k === 'FILE_IMPORT_MAX_BYTES' ? 5_000_000 : false) } as unknown as ConfigService;
const prisma = new PrismaService({ get: () => undefined } as unknown as ConfigService);
const audit = new AuditService(prisma);
const intake = new LeadIntakeService(prisma, new LeadStateService(prisma));
const scanner = new DuplicateScannerService(prisma);
// The real scan runs below, awaited; the background one would race the clean-up.
const scanSoon = vi.spyOn(scanner, 'scanOrgSoon').mockImplementation(() => undefined);
const events = { publish: vi.fn() } as any;
const service = new FileImportService(
  prisma,
  new ImportEngineService(prisma, audit, intake),
  new ImportReviewService(prisma, audit, config as any, null as never),
  events,
  audit,
  config as any,
  scanner,
);

const CSV = `Full Name,Phone,Email,Budget
Olivia Bennett,+15125550141,olivia.bennett@example.com,"$300,000 - $450,000"
Liam Carter,+17375550109,liam.carter@example.com,"$1,000,000 - $1,500,000"
Ava Thompson,+12145550146,ava.thompson@example.com,"$750,000 - $1,000,000"
Grace Kelly,+14165550143,grace.kelly@example.com,"$5,000,000+"
Isabella Reed,+15025550115,isabella.reed@example.com,
Olivia Bennett,(512) 555-0141,,
Liam Carter,7375550109,,
Ava T,1-214-555-0146,ava.t.new@example.com,
Bella Reed,+18595550153,isabella.reed+zillow@example.com,
Rachel Green,+12125550187,rachel.green.dup.test@gmail.com,
R. Green,+19175550148,r.a.c.h.e.l.green.dup.test@gmail.com,
Rachel Green,+16465550129,rachel.green.dup.test+open.house@gmail.com,
Priya Shah,+18325550129,,
Priya Shah,+18325550129,priya.shah@example.net,"$450,000 - $600,000"
UK Lead,+442079460123,uk.lead@example.co.uk,"£500,000"
Budget Negative,+18015550107,budget.neg@example.com,-50000
Nobody Known,5125550999,,
Ethan Price,(305) 555-0107,,
`;
const file = () => ({ originalname: 'tester rows.csv', size: Buffer.byteLength(CSV), buffer: Buffer.from(CSV) });

let orgId: string;
let userId: string;
let existingId: string;

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `file-import-int ${randomUUID().slice(0, 8)}` } })).id;
  userId = (await prisma.user.create({ data: { orgId, firstName: 'Admin', lastName: 'Test', email: `file-import-${randomUUID()}@example.test`, password: 'not-a-real-hash' } })).id;
  // Already in the office before the upload: row 19 has their number without the +1.
  existingId = (await prisma.lead.create({ data: { orgId, firstName: 'Ethan', lastName: 'Price', phone: '+13055550107', normalizedPhone: '+13055550107', phoneValid: true } })).id;
});

afterAll(async () => {
  await prisma.organization.delete({ where: { id: orgId } }).catch(() => undefined);
  await prisma.$disconnect();
});

describe('uploading the tester rows', () => {
  it('the preview says what will happen to each row', async () => {
    const p = await service.preview(orgId, file(), null, null);
    const row = (n: number) => p.rows.find((r) => r.rowNumber === n)!;

    // Budgets over a million.
    expect(row(3).lead).toMatchObject({ min_budget: 1_000_000, max_budget: 1_500_000 });
    expect(row(4).lead).toMatchObject({ min_budget: 750_000, max_budget: 1_000_000 });
    expect(row(5).lead).toMatchObject({ min_budget: 5_000_000, max_budget: 7_500_000 });

    // No country code, but the same digits as an earlier row: that row's person.
    expect(row(7)).toMatchObject({ issue: null, sameAsRow: 2 });
    expect(row(8)).toMatchObject({ issue: null, sameAsRow: 3 });
    // "1-214-…" is +1, and that phone is row 4's.
    expect(row(9).lead?.normalized_phone).toBe('+12145550146');
    expect(row(9).sameAsRow).toBe(4);
    // Same phone as the row above: joins it.
    expect(row(15).sameAsRow).toBe(14);
    // A lead already in the office, written without +1.
    expect(row(19)).toMatchObject({ issue: null, alreadyLead: true });
    // No match anywhere: still skipped, nothing guessed.
    expect(row(18).issue).toBe('PHONE_NO_COUNTRY_CODE');

    // Same inbox, written with a +tag or Gmail dots: flagged, not joined.
    expect(row(10).reviewReasons[0]).toMatch(/same email inbox as row 6/);
    expect(row(12).reviewReasons[0]).toMatch(/same email inbox as row 11/);
    expect(row(13).reviewReasons[0]).toMatch(/same email inbox as row 11/);

    // Budgets that changed are said.
    expect(row(16).reviewReasons.join()).toMatch(/not in dollars/);
    expect(row(17).reviewReasons.join()).toMatch(/negative amount/);
    expect(row(17).lead?.min_budget).toBeNull();
  });

  it('importing makes one lead per person, and the Duplicates page agrees with the warnings', async () => {
    const before = await prisma.lead.count({ where: { orgId } });
    const p = await service.preview(orgId, file(), null, null);
    const batch = await service.commit({ organizationId: orgId, userId }, file(), p.mapping.columns, randomUUID(), null, [], false);

    // 17 importable rows: 5 join a lead (rows 7, 8, 9, 15 an earlier row; 19 the office's lead).
    expect(batch.rows).toMatchObject({ imported: 12, attached: 5, repeated: 4 });
    expect(await prisma.lead.count({ where: { orgId } })).toBe(before + 12);
    expect(scanSoon).toHaveBeenCalledWith(orgId);

    const priya = await prisma.lead.findMany({ where: { orgId, lastName: 'Shah' } });
    expect(priya).toHaveLength(1);
    // The second row filled in what the first did not have.
    expect(priya[0]).toMatchObject({ normalizedEmail: 'priya.shah@example.net' });
    expect(Number(priya[0].minBudget)).toBe(450_000);

    expect(await prisma.lead.count({ where: { orgId, normalizedPhone: '+15125550141' } })).toBe(1);
    expect(await prisma.lead.count({ where: { orgId, normalizedPhone: '+12145550146' } })).toBe(1);
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: existingId } })).submissionCount).toBeGreaterThan(1);

    const liam = await prisma.lead.findFirstOrThrow({ where: { orgId, normalizedPhone: '+17375550109' } });
    expect([Number(liam.minBudget), Number(liam.maxBudget)]).toEqual([1_000_000, 1_500_000]);

    const neg = await prisma.lead.findFirstOrThrow({ where: { orgId, lastName: 'Negative' } });
    expect(neg.minBudget).toBeNull();
    expect(neg.reviewReasons.join()).toMatch(/negative amount/);

    // Every lead flagged as a possible duplicate has a pair to review.
    await scanner.scanOrg(orgId);
    const pairs = await prisma.duplicateCandidate.findMany({ where: { orgId, status: 'open' }, include: { leadA: true, leadB: true } });
    const names = pairs.map((c) => [c.leadA.lastName, c.leadB.lastName].sort().join('/')).sort();
    expect(names).toEqual(['Green/Green', 'Green/Green', 'Green/Green', 'Reed/Reed']);
    const flagged = await prisma.lead.findMany({ where: { orgId, reviewReasons: { hasSome: ['Possible duplicate: another lead has the same phone or email'] } }, select: { id: true } });
    expect(flagged).toHaveLength(3); // Bella Reed, R. Green, the second Rachel Green
    for (const f of flagged) expect(pairs.some((c) => c.leadAId === f.id || c.leadBId === f.id)).toBe(true);
  });

  it('the same file again makes nothing new', async () => {
    const p = await service.preview(orgId, file(), null, null);
    const importable = p.rows.filter((r) => r.issue === null);
    expect(importable.every((r) => r.alreadyLead)).toBe(true);
    expect(p.counts.alreadyLeads).toBe(importable.length);
  });

  it('"Import only the ready" with every row unticked approves nobody', async () => {
    const csv = `Full Name,Phone,Email\nClean One,+15125550161,clean.one@example.com\nClean Two,+15125550162,clean.two@example.com\n`;
    const f = () => ({ originalname: 'clean.csv', size: Buffer.byteLength(csv), buffer: Buffer.from(csv) });
    const p = await service.preview(orgId, f(), null, null);
    const batch = await service.commit({ organizationId: orgId, userId }, f(), p.mapping.columns, randomUUID(), null, [], true);

    expect(batch.rows).toMatchObject({ imported: 2 });
    expect(batch.approval?.approved ?? 0).toBe(0);
    const rows = await prisma.importRow.findMany({ where: { orgId, leadSourceId: batch.id } });
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.reviewState === 'pending')).toBe(true);
  });
});
