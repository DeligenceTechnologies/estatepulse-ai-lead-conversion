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
import type { MatchPlanInput } from './import-matches';
import { ImportReviewService } from './import-review.service';

/**
 * "Already in your leads" on an upload, end to end against the real database (backend/.env):
 * - by default a row that is already a lead only fills blanks;
 * - "update from the file" replaces the lead's values, a blank cell erases nothing;
 * - a phone that is another lead's is never moved onto this one;
 * - a row that only may be a lead (phone one lead's, email another's) always becomes a new lead;
 * - "add as new leads" makes a second lead, held for review and paired in Duplicates.
 * The office has no Telnyx account, so nobody is contacted. Fictional 555-01xx numbers. Removed at the end.
 * Run: npx vitest run -c vitest.integration.config.ts src/file-import/import-matches.int.ts
 */

const prisma = new PrismaService({ get: () => undefined } as unknown as ConfigService);
const audit = new AuditService(prisma);
const intake = new LeadIntakeService(prisma, new LeadStateService(prisma));
const scanner = new DuplicateScannerService(prisma);
vi.spyOn(scanner, 'scanOrgSoon').mockImplementation(() => undefined);
const config = { get: (k: string) => (k === 'FILE_IMPORT_MAX_BYTES' ? 5_000_000 : false) } as unknown as ConfigService;
const files = new FileImportService(
  prisma,
  new ImportEngineService(prisma, audit, intake),
  new ImportReviewService(prisma, audit, config as never, null as never),
  { publish: vi.fn() } as never,
  audit,
  config as never,
  scanner,
);

let orgId: string;
let userId: string;

const csv = (rows: string) => {
  const text = `Full Name,Phone,Email,Location,Max Budget\n${rows}`;
  const name = `matches-${randomUUID().slice(0, 6)}.csv`;
  return () => ({ originalname: name, size: Buffer.byteLength(text), buffer: Buffer.from(text) });
};

async function preview(rows: string) {
  const f = csv(rows);
  return { f, p: await files.preview(orgId, f(), null, null) };
}

async function upload(rows: string, matches: MatchPlanInput | null = null) {
  const { f, p } = await preview(rows);
  const batch = await files.commit({ organizationId: orgId, userId }, f(), p.mapping.columns, randomUUID(), null, null, false, undefined, matches);
  return { p, batch };
}

// The oldest with that email: a later test may add a second lead with it.
const lead = (email: string) => prisma.lead.findFirstOrThrow({ where: { orgId, email, mergedIntoId: null }, orderBy: { createdAt: 'asc' } });

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `import-matches-int ${randomUUID().slice(0, 8)}` } })).id;
  userId = (await prisma.user.create({ data: { orgId, firstName: 'Owner', lastName: 'Test', email: `matches-${randomUUID()}@example.test`, password: 'not-a-real-hash' } })).id;
  await upload(
    [
      'Sarah Kim,+1 512 555 0106,sarah.kim@example.com,Austin,600000',
      'Raj Mehta,+1 512 555 0107,raj.mehta@example.com,,',
      'Lena Park,+91 81234 56789,lena.park@example.com,Round Rock,',
    ].join('\n') + '\n',
  );
});

afterAll(async () => {
  await prisma.organization.delete({ where: { id: orgId } }).catch(() => undefined);
  await prisma.$disconnect();
});

describe('upload: matches with your leads', () => {
  it('preview shows what would change on a lead the row already is', async () => {
    const { p } = await preview('Sarah Kim,+1 512 555 0106,sarah.kim@example.com,Dallas,650000\n');
    expect(p.rows[0].match?.compare).toEqual([
      { field: 'location', lead: 'Austin', file: 'Dallas', change: 'differs' },
      // One budget column is both ends of the range.
      { field: 'minBudget', lead: '600000', file: '650000', change: 'differs' },
      { field: 'maxBudget', lead: '600000', file: '650000', change: 'differs' },
    ]);
  });

  it('by default only blanks are filled', async () => {
    await upload('Sarah Kim,+1 512 555 0106,sarah.kim@example.com,Dallas,650000\nRaj Mehta,+1 512 555 0107,raj.mehta@example.com,Pflugerville,\n');
    expect(await lead('sarah.kim@example.com')).toMatchObject({ location: 'Austin' });
    expect(Number((await lead('sarah.kim@example.com')).maxBudget)).toBe(600000);
    expect(await lead('raj.mehta@example.com')).toMatchObject({ location: 'Pflugerville' });
  });

  it('"update from the file" replaces values; a blank cell erases nothing', async () => {
    const { batch } = await upload('Sarah Kim,+1 512 555 0106,sarah.kim@example.com,Dallas,650000\nRaj Mehta,+1 512 555 0107,raj.mehta@example.com,,\n', { rule: 'file' });
    const sarah = await lead('sarah.kim@example.com');
    expect(sarah.location).toBe('Dallas');
    expect(Number(sarah.maxBudget)).toBe(650000);
    expect((await lead('raj.mehta@example.com')).location).toBe('Pflugerville');
    expect(batch.rows).toMatchObject({ leadsUpdated: 1 });
    const ev = await prisma.leadEvent.findFirst({ where: { leadId: sarah.id, type: 'resubmitted' }, orderBy: { createdAt: 'desc' } });
    expect(ev?.reason).toMatch(/updated from it: .*max budget/);
  });

  it('a row whose phone is one lead’s and email another’s becomes a new lead, also with "update from the file"', async () => {
    const sarah = await lead('sarah.kim@example.com');
    const raj = await lead('raj.mehta@example.com');
    const { p } = await preview('Raj Mehta,+1 512 555 0106,raj.mehta@example.com,,\n');
    expect(p.rows[0].match).toBeNull();
    expect(p.rows[0].possibleMatches.map((m) => [m.leadId, m.why])).toEqual(
      expect.arrayContaining([
        [sarah.id, 'phone'],
        [raj.id, 'email'],
      ]),
    );
    await upload('Raj Mehta,+1 512 555 0106,raj.mehta@example.com,,\n', { rule: 'file' });
    expect(await prisma.lead.count({ where: { orgId, email: 'raj.mehta@example.com', mergedIntoId: null } })).toBe(2);
    expect((await lead('raj.mehta@example.com')).normalizedPhone).toBe('+15125550107');
    expect((await lead('sarah.kim@example.com')).normalizedPhone).toBe('+15125550106');
  });

  it('the same number under another country code is offered as a possible match, and imported as a new lead', async () => {
    const lena = await lead('lena.park@example.com');
    const { p } = await upload('Lena Park,+1 812 345 6789,lena.p@example.org,Austin,700000\nOmar Reyes,+1 512 555 0142,omar.reyes@example.com,,\n', { rule: 'file' });
    expect(p.rows[0].possibleMatches).toEqual([expect.objectContaining({ leadId: lena.id, why: 'other_code' })]);
    expect(await prisma.lead.count({ where: { orgId, firstName: 'Lena', mergedIntoId: null } })).toBe(2);
    expect((await lead('lena.park@example.com')).location).toBe('Round Rock');
  });

  it('"add as new leads" makes a second lead, held for review and paired with the first in Duplicates', async () => {
    const first = await lead('omar.reyes@example.com');
    // The second row repeats the first: it joins the new lead, it does not make a third.
    const rows = 'Omar Reyes,+1 512 555 0142,omar.reyes@example.com,Buda,\nOmar Reyes,+1 512 555 0142,,,\n';
    const { batch } = await upload(rows, { rule: 'new' });
    const omars = await prisma.lead.findMany({ where: { orgId, firstName: 'Omar', mergedIntoId: null } });
    expect(omars).toHaveLength(2);
    const second = omars.find((l) => l.id !== first.id)!;
    expect(second.needsReview).toBe(true);
    expect(second.reviewReasons.some((r) => r.startsWith('Possible duplicate'))).toBe(true);
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: first.id } })).location).toBe(first.location);
    expect(await prisma.duplicateCandidate.count({ where: { orgId, OR: [{ leadAId: second.id }, { leadBId: second.id }] } })).toBe(1);
    expect(batch.rows).toMatchObject({ imported: 1, possibleDuplicates: 1 });
  });
});
