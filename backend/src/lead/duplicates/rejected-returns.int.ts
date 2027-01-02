import { randomUUID } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditService } from '@/audit/audit.service';
import { PrismaService } from '@/common/prisma/prisma.service';
import { FileImportService } from '@/file-import/file-import.service';
import { ImportEngineService } from '@/file-import/import-engine.service';
import { ImportReviewService } from '@/file-import/import-review.service';
import { OUTSIDE_CONSENT_REVIEW } from '@/lead/lead-scope';
import { LeadReviewService } from '@/lead/lead-review.service';
import { LeadStateService } from '@/lead/lead-state.service';
import { DuplicateScannerService } from './duplicate-scanner.service';
import { LeadIntakeService } from './lead-intake.service';

/**
 * A lead rejected at Import Review who comes back (a form, the file uploaded again) shows in Needs
 * review, paused, until a person approves it. Fictional 555-01xx numbers; the office is removed at the end.
 * Run: npx vitest run -c vitest.integration.config.ts src/lead/duplicates/rejected-returns.int.ts
 */

const config = { get: (k: string) => (k === 'FILE_IMPORT_MAX_BYTES' ? 5_000_000 : false) } as unknown as ConfigService;
const prisma = new PrismaService({ get: () => undefined } as unknown as ConfigService);
const audit = new AuditService(prisma);
const state = new LeadStateService(prisma);
const intake = new LeadIntakeService(prisma, state);
const scanner = new DuplicateScannerService(prisma);
vi.spyOn(scanner, 'scanOrgSoon').mockImplementation(() => undefined);
const reviews = new ImportReviewService(prisma, audit, config as never, null as never);
const files = new FileImportService(prisma, new ImportEngineService(prisma, audit, intake), reviews, { publish: vi.fn() } as never, audit, config as never, scanner);

let orgId: string;
let userId: string;

async function upload(rows: string) {
  const text = `Full Name,Phone,Email\n${rows}`;
  const f = () => ({ originalname: `r-${randomUUID().slice(0, 6)}.csv`, size: Buffer.byteLength(text), buffer: Buffer.from(text) });
  const p = await files.preview(orgId, f(), null, null);
  return files.commit({ organizationId: orgId, userId }, f(), p.mapping.columns, randomUUID(), null, [], false);
}

async function rejected(name: string, phone: string) {
  const batch = await upload(`${name},${phone},\n`);
  const row = await prisma.importRow.findFirstOrThrow({ where: { orgId, leadSourceId: batch.id } });
  await reviews.reject({ organizationId: orgId, userId }, [row.id]);
  return row.leadId!;
}

const listed = (id: string) => prisma.lead.findFirst({ where: { id, orgId, needsReview: true, ...OUTSIDE_CONSENT_REVIEW } });

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `rejected-returns-int ${randomUUID().slice(0, 8)}` } })).id;
  userId = (await prisma.user.create({ data: { orgId, firstName: 'Owner', lastName: 'Test', email: `rejected-${randomUUID()}@example.test`, password: 'not-a-real-hash' } })).id;
});

afterAll(async () => {
  await prisma.organization.delete({ where: { id: orgId } }).catch(() => undefined);
  await prisma.$disconnect();
});

describe('a rejected lead who comes back', () => {
  it('by a form: shows in Needs review, paused; approving it there releases it', async () => {
    const id = await rejected('Amit Rao', '+15125550101');
    expect(await listed(id)).toBeNull();
    const result = await intake.intake(
      { orgId, leadSourceId: null, sourceName: 'Website form', channel: 'webhook', normalizedPhone: '+15125550101', normalizedEmail: null, values: { firstName: 'Amit', phone: '+15125550101' } as never, submittedAt: new Date(), releaseHeld: true },
      () => Promise.reject(new Error('must not make a second lead')),
    );
    expect(result.leadId).toBe(id);
    expect(await listed(id)).toMatchObject({ status: 'new', lostReason: null, automationPaused: true });

    const approval = await new LeadReviewService(prisma, audit, state, config as never).approve(orgId, userId, id);
    expect(approval).toMatchObject({ released: true, held: null });
  });

  it('by the file uploaded again: the same lead shows in Needs review, paused', async () => {
    const id = await rejected('Nina Shah', '+15125550102');
    await upload('Nina Shah,+15125550102,\n');
    expect(await listed(id)).toMatchObject({ status: 'new', automationPaused: true });
    expect(await prisma.lead.count({ where: { orgId, normalizedPhone: '+15125550102' } })).toBe(1);
  });

  it('one that opted out stays do-not-contact, and approving does not release it', async () => {
    const id = await rejected('Omar Ali', '+15125550103');
    await prisma.lead.update({ where: { id }, data: { dncStatus: true } });
    await upload('Omar Ali,+15125550103,\n');
    expect(await listed(id)).toMatchObject({ dncStatus: true, automationPaused: true });
    const approval = await new LeadReviewService(prisma, audit, state, config as never).approve(orgId, userId, id);
    expect(approval).toMatchObject({ released: false, held: 'DO_NOT_CONTACT' });
  });
});
