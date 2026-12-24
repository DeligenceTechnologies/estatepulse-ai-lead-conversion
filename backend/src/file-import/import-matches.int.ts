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
 * "Matches with your leads" on an upload, end to end against the real database (backend/.env):
 * - by default a row that is already a lead only fills blanks;
 * - "file wins" replaces the lead's values, a field kept as "lead" stays, a blank cell erases nothing;
 * - a phone that is another lead's is never moved onto this one;
 * - a possible duplicate (same number, other country code) merged into the lead chosen, no new lead;
 * - a merge into a lead the row is not a possible match of is ignored (a new lead is made).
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
  new ImportReviewService(prisma, audit, config as never),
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

const lead = (email: string) => prisma.lead.findFirstOrThrow({ where: { orgId, email, mergedIntoId: null } });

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

  it('file wins replaces values; a field kept as the lead’s stays; a blank cell erases nothing', async () => {
    const { p } = await preview('Sarah Kim,+1 512 555 0106,sarah.kim@example.com,Dallas,650000\n');
    const row = p.rows[0].rowNumber;
    const { batch } = await upload('Sarah Kim,+1 512 555 0106,sarah.kim@example.com,Dallas,650000\nRaj Mehta,+1 512 555 0107,raj.mehta@example.com,,\n', {
      rule: 'file',
      rows: [{ row, use: { location: 'lead' } }],
    });
    const sarah = await lead('sarah.kim@example.com');
    expect(sarah.location).toBe('Austin');
    expect(Number(sarah.maxBudget)).toBe(650000);
    expect((await lead('raj.mehta@example.com')).location).toBe('Pflugerville');
    expect(batch.rows).toMatchObject({ leadsUpdated: 1 });
    const ev = await prisma.leadEvent.findFirst({ where: { leadId: sarah.id, type: 'resubmitted' }, orderBy: { createdAt: 'desc' } });
    expect(ev?.reason).toMatch(/updated from it: .*max budget/);
  });

  it('a row whose phone is one lead’s and email another’s offers both, and is never folded in by "file wins"', async () => {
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
    await upload('Raj Mehta,+1 512 555 0106,raj.mehta@example.com,,\n', { rule: 'file', rows: [] });
    expect((await lead('raj.mehta@example.com')).normalizedPhone).toBe('+15125550107');
    expect((await lead('sarah.kim@example.com')).normalizedPhone).toBe('+15125550106');
  });

  it('a possible duplicate (other country code) is merged into the lead chosen', async () => {
    const lena = await lead('lena.park@example.com');
    const { p } = await preview('Lena Park,+1 812 345 6789,lena.p@example.org,Austin,700000\n');
    expect(p.rows[0].possibleMatches).toEqual([expect.objectContaining({ leadId: lena.id, why: 'other_code' })]);
    const { batch } = await upload('Lena Park,+1 812 345 6789,lena.p@example.org,Austin,700000\n', {
      rule: 'fill',
      rows: [{ row: p.rows[0].rowNumber, leadId: lena.id }],
    });
    expect(await prisma.lead.count({ where: { orgId, firstName: 'Lena', mergedIntoId: null } })).toBe(1);
    const after = await lead('lena.park@example.com');
    expect(after.location).toBe('Round Rock');
    expect(Number(after.maxBudget)).toBe(700000);
    expect(batch.rows).toMatchObject({ mergedByChoice: 1 });
  });

  it('a merge into a lead the row is not a possible match of is ignored', async () => {
    const sarah = await lead('sarah.kim@example.com');
    await upload('Omar Reyes,+1 512 555 0142,omar.reyes@example.com,,\n', { rule: 'fill', rows: [{ row: 2, leadId: sarah.id }] });
    expect(await prisma.lead.count({ where: { orgId, firstName: 'Omar', mergedIntoId: null } })).toBe(1);
    expect((await lead('sarah.kim@example.com')).normalizedPhone).toBe('+15125550106');
  });
});
