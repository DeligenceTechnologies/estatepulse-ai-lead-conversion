import { randomUUID } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditService } from '@/audit/audit.service';
import { PrismaService } from '@/common/prisma/prisma.service';
import { CustomWebhookLeadsService } from '@/custom-webhook/custom-webhook-leads.service';
import type { MappingField } from '@/custom-webhook/mapping';
import { FileImportService } from '@/file-import/file-import.service';
import { FILE_IMPORT_REVIEW_REASON } from '@/file-import/import-rows';
import { ImportEngineService } from '@/file-import/import-engine.service';
import { ImportReviewService } from '@/file-import/import-review.service';
import { LeadImporterService, type ImportTarget } from '@/integrations/sync/lead-importer.service';
import { LeadStateService } from '@/lead/lead-state.service';
import { PHONE_UNPARSED_REASON } from '@/lead/review-reasons';
import { DuplicateScannerService } from './duplicate-scanner.service';
import { LeadIntakeService } from './lead-intake.service';

/**
 * A phone with no country code is never guessed: the lead waits for review and nobody calls it.
 * Sending the number again with its code fixes that same lead, end to end against the real
 * database (backend/.env):
 * - a file uploaded again with "+1" added: the lead in Import Review gets the number, still waits
 *   there for approval, and no second lead is made;
 * - a webhook delivery sent again with the code: the lead's number is fixed and outreach starts;
 * - a sheet row (phone only, no email to match on) fixed in the sheet: the same lead, not a second;
 * - a phone that already works is never overwritten.
 * The office has no Telnyx account, so nobody is ever contacted. Fictional 555-01xx numbers.
 * The office is removed at the end.
 * Run: npx vitest run -c vitest.integration.config.ts src/lead/duplicates/phone-fix.int.ts
 */

const prisma = new PrismaService({ get: () => undefined } as unknown as ConfigService);
const audit = new AuditService(prisma);
const state = new LeadStateService(prisma);
const intake = new LeadIntakeService(prisma, state);
const scanner = new DuplicateScannerService(prisma);
vi.spyOn(scanner, 'scanOrgSoon').mockImplementation(() => undefined);
const config = { get: (k: string) => (k === 'FILE_IMPORT_MAX_BYTES' ? 5_000_000 : false) } as unknown as ConfigService;
const reviews = new ImportReviewService(prisma, audit, config as never, null as never);
const files = new FileImportService(prisma, new ImportEngineService(prisma, audit, intake), reviews, { publish: vi.fn() } as never, audit, config as never, scanner);
const webhookLeads = new CustomWebhookLeadsService(prisma, intake);
const importer = new LeadImporterService(prisma, intake);

let orgId: string;
let userId: string;
let webhookSourceId: string;
let sheetTarget: ImportTarget;

const csv = (rows: string) => {
  const text = `Full Name,Phone,Email\n${rows}`;
  const name = `open-house-${randomUUID().slice(0, 6)}.csv`;
  return () => ({ originalname: name, size: Buffer.byteLength(text), buffer: Buffer.from(text) });
};

async function upload(rows: string, approveRows: number[] | null = null) {
  const f = csv(rows);
  const p = await files.preview(orgId, f(), null, null);
  await files.commit({ organizationId: orgId, userId }, f(), p.mapping.columns, randomUUID(), null, approveRows, false, approveRows?.length ? { mode: 'save' } : undefined);
  return p;
}

const FIELDS: MappingField[] = [
  { path: 'name', target: 'full_name' },
  { path: 'phone', target: 'phone' },
  { path: 'email', target: 'email' },
] as MappingField[];

const deliver = (payload: Record<string, string>) =>
  webhookLeads.fromPayload(
    { orgId, leadSourceId: webhookSourceId, sourceName: 'Website form', fields: FIELDS, externalId: null, capturedDuringSetup: false, receivedAt: new Date() },
    payload,
  );

const leadsNamed = (firstName: string) => prisma.lead.findMany({ where: { orgId, firstName, mergedIntoId: null } });

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `phone-fix-int ${randomUUID().slice(0, 8)}` } })).id;
  userId = (await prisma.user.create({ data: { orgId, firstName: 'Owner', lastName: 'Test', email: `phone-fix-${randomUUID()}@example.test`, password: 'not-a-real-hash' } })).id;
  webhookSourceId = (await prisma.leadSource.create({ data: { orgId, name: 'Website form', code: `web-${randomUUID().slice(0, 8)}` } })).id;
  const sheetSource = await prisma.leadSource.create({ data: { orgId, name: 'Google Sheets · Open house', code: `sheet-${randomUUID().slice(0, 8)}` } });
  const connection = await prisma.integrationConnection.create({
    data: { orgId, provider: 'google-sheet', providerConfigKey: 'google-sheet', nangoConnectionId: `phone-fix-${randomUUID()}`, leadSourceId: sheetSource.id },
  });
  sheetTarget = {
    orgId,
    connectionId: connection.id,
    leadSourceId: sheetSource.id,
    sourceName: 'Google Sheets · Open house',
    providerName: 'Google Sheets',
    channel: 'import',
    policy: 'save',
  };
});

afterAll(async () => {
  await prisma.organization.delete({ where: { id: orgId } }).catch(() => undefined);
  await prisma.$disconnect();
});

describe('a phone with no country code waits for review; sending it again with the code fixes the same lead', () => {
  it('file: no code is not guessed, the row waits in Import Review', async () => {
    const p = await upload('Michael Turner,512-555-0105,mturner@example.com\n');
    expect(p.rows[0].reviewReasons.join(' ')).toMatch(/country code/);
    const [michael] = await leadsNamed('Michael');
    expect(michael).toMatchObject({ phone: '512-555-0105', normalizedPhone: null, needsReview: true, automationPaused: true });
    expect(michael.reviewReasons).toEqual(expect.arrayContaining([PHONE_UNPARSED_REASON, FILE_IMPORT_REVIEW_REASON]));
  });

  it('file: uploaded again with +1 added, the same lead gets the number and still waits for approval', async () => {
    const p = await upload('Michael Turner,+1 512-555-0105,mturner@example.com\n');
    expect(p.rows[0].alreadyLead).toBe(true);
    const all = await leadsNamed('Michael');
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ phone: '+15125550105', normalizedPhone: '+15125550105', phoneValid: true, needsReview: true, automationPaused: true });
    expect(all[0].reviewReasons).toEqual([FILE_IMPORT_REVIEW_REASON]);
    // Still one row waiting in Import Review, for the owner to approve.
    expect(await prisma.importRow.count({ where: { orgId, leadId: all[0].id, reviewState: 'pending' } })).toBe(1);
    const event = await prisma.leadEvent.findFirstOrThrow({ where: { leadId: all[0].id, type: 'resubmitted' }, orderBy: { createdAt: 'desc' } });
    expect(event.reason).toContain('phone fixed to +15125550105');
  });

  it('webhook: no code waits in Needs review; the form sent again with the code fixes it and outreach starts', async () => {
    await deliver({ name: 'Priya Shah', phone: '(512) 555-0101', email: 'priya@example.com' });
    const [held] = await leadsNamed('Priya');
    expect(held).toMatchObject({ normalizedPhone: null, needsReview: true, automationPaused: true, reviewReasons: [PHONE_UNPARSED_REASON] });

    const again = await deliver({ name: 'Priya Shah', phone: '+1 512 555 0101', email: 'priya@example.com' });
    expect(again).toMatchObject({ kind: 'attached', matchedBy: 'email' });
    const all = await leadsNamed('Priya');
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ phone: '+1 512 555 0101', normalizedPhone: '+15125550101', needsReview: false, automationPaused: false, reviewReasons: [] });
  });

  it('sheet: a phone-only row fixed in the sheet is the same lead, not a second one', async () => {
    const row = { objectType: 'google-sheet:open-house', externalId: 'row-7', firstName: 'Robert', lastName: 'Patel' };
    const first = await importer.importRecord(sheetTarget, { ...row, phone: '512-555-0108' }, await importer.knownHashes(sheetTarget.connectionId, [row as never]));
    expect(first.outcome).toBe('created');
    const [held] = await leadsNamed('Robert');
    expect(held).toMatchObject({ normalizedPhone: null, needsReview: true, reviewReasons: [PHONE_UNPARSED_REASON] });

    const fixed = { ...row, phone: '+1 512-555-0108' };
    const second = await importer.importRecord(sheetTarget, fixed, await importer.knownHashes(sheetTarget.connectionId, [fixed as never]));
    expect(second).toEqual({ outcome: 'attached', leadId: held.id });
    const all = await leadsNamed('Robert');
    expect(all).toHaveLength(1);
    // The connection saves new contacts without calling: fixed, it moves to Leads → Saved only.
    expect(all[0]).toMatchObject({ normalizedPhone: '+15125550108', needsReview: false, automationPaused: true, reviewReasons: [] });
  });

  it('a phone that already works is never overwritten by a later one', async () => {
    await deliver({ name: 'Sarah Kim', phone: '+1 512 555 0106', email: 'sarah@example.com' });
    await deliver({ name: 'Sarah Kim', phone: '+1 512 555 0199', email: 'sarah@example.com' });
    const all = await leadsNamed('Sarah');
    const original = all.find((l) => l.normalizedPhone === '+15125550106');
    expect(original).toBeDefined();
    expect(original!.phone).toBe('+1 512 555 0106');
    // The other number is its own lead, flagged as a possible duplicate for a person to decide.
    expect(all).toHaveLength(2);
    expect(all.find((l) => l.id !== original!.id)!.needsReview).toBe(true);
  });
});
