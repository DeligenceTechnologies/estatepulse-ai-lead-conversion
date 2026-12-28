import { randomUUID } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditService } from '@/audit/audit.service';
import type { AuthContext } from '@/auth/auth.types';
import { PrismaService } from '@/common/prisma/prisma.service';
import { DuplicateScannerService } from '@/lead/duplicates/duplicate-scanner.service';
import { LeadIntakeService } from '@/lead/duplicates/lead-intake.service';
import { LeadEditService } from '@/lead/lead-edit.service';
import { LeadStateService } from '@/lead/lead-state.service';
import { FileImportService } from './file-import.service';
import { ImportEngineService } from './import-engine.service';
import { ImportReviewService } from './import-review.service';

/**
 * Editing a lead that waits in Import Review, end to end against the real database (backend/.env):
 * - a phone with no country code is corrected: its warning goes, the lead still waits (not approved);
 * - other details are saved and told in the lead's history;
 * - a lead must keep a phone or an email;
 * - once approved it is no longer edited from here, and a waiting lead is still not editable from Leads.
 * The office has no Telnyx account, so nobody is contacted. Fictional 555-01xx numbers. Removed at the end.
 * Run: npx vitest run -c vitest.integration.config.ts src/file-import/import-review-edit.int.ts
 */

const prisma = new PrismaService({ get: () => undefined } as unknown as ConfigService);
const audit = new AuditService(prisma);
const state = new LeadStateService(prisma);
const intake = new LeadIntakeService(prisma, state);
const scanner = new DuplicateScannerService(prisma);
vi.spyOn(scanner, 'scanOrgSoon').mockImplementation(() => undefined);
vi.spyOn(scanner, 'scanLeadQuietly').mockImplementation(() => undefined);
const config = { get: (k: string) => (k === 'FILE_IMPORT_MAX_BYTES' ? 5_000_000 : false) } as unknown as ConfigService;
const edits = new LeadEditService(prisma, audit, { publish: vi.fn() } as never, state, { wake: vi.fn() } as never, scanner);
const reviews = new ImportReviewService(prisma, audit, config as never, edits);
const files = new FileImportService(prisma, new ImportEngineService(prisma, audit, intake), reviews, { publish: vi.fn() } as never, audit, config as never, scanner);

let orgId: string;
let userId: string;
let auth: AuthContext;

const pending = async () => (await reviews.list(orgId, {} as never)).items;
const rowOf = async (firstName: string) => (await pending()).find((i) => i.lead?.firstName === firstName)!;

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `review-edit-int ${randomUUID().slice(0, 8)}` } })).id;
  userId = (await prisma.user.create({ data: { orgId, firstName: 'Owner', lastName: 'Test', email: `review-edit-${randomUUID()}@example.test`, password: 'not-a-real-hash' } })).id;
  auth = { organizationId: orgId, userId, permissions: ['lead.view_all', 'lead.edit', 'import.approve'] } as unknown as AuthContext;
  const text = 'Full Name,Phone,Email,Location\nAna Cole,512 555 0160,ana.cole@example.com,Austin\nBen Ortiz,+1 512 555 0161,ben.ortiz@example.com,\n';
  const f = () => ({ originalname: 'edit.csv', size: Buffer.byteLength(text), buffer: Buffer.from(text) });
  const p = await files.preview(orgId, f(), null, null);
  await files.commit({ organizationId: orgId, userId }, f(), p.mapping.columns, randomUUID(), null, [], false);
});

afterAll(async () => {
  await prisma.organization.delete({ where: { id: orgId } }).catch(() => undefined);
  await prisma.$disconnect();
});

describe('Import Review: edit a waiting lead', () => {
  it('a corrected phone drops its warning, and the lead still waits', async () => {
    const before = await rowOf('Ana');
    expect(before.lead!.phoneValid).toBe(false);
    expect(before.lead!.reviewReasons.some((r) => /phone/i.test(r))).toBe(true);
    const out = await reviews.edit(auth, before.rowId, { phone: '+1 512 555 0160', location: 'Dallas' });
    expect(out.changed.sort()).toEqual(['location', 'phone']);
    expect(out.item.lead).toMatchObject({ phone: '+1 512 555 0160', phoneValid: true, location: 'Dallas' });
    expect(out.item.lead!.reviewReasons.some((r) => /phone/i.test(r))).toBe(false);
    const lead = await prisma.lead.findUniqueOrThrow({ where: { id: before.lead!.id } });
    expect(lead).toMatchObject({ normalizedPhone: '+15125550160', needsReview: true, automationPaused: true });
    expect((await pending()).some((i) => i.rowId === before.rowId)).toBe(true);
    await vi.waitFor(async () => {
      const ev = await prisma.leadEvent.findFirst({ where: { leadId: lead.id, type: 'lead_edited' } });
      expect(ev?.reason).toMatch(/^Edited in Import Review: /);
    });
  });

  it('a lead must keep a phone or an email', async () => {
    const ben = await rowOf('Ben');
    await expect(reviews.edit(auth, ben.rowId, { phone: null, email: null })).rejects.toThrow();
    expect((await rowOf('Ben')).lead!.email).toBe('ben.ortiz@example.com');
  });

  it('a waiting lead is still not edited from Leads, and an approved one not from Import Review', async () => {
    const ben = await rowOf('Ben');
    await expect(edits.update(auth, ben.lead!.id, { location: 'Buda' })).rejects.toThrow(/Import Review/);
    await reviews.approve({ organizationId: orgId, userId }, [ben.rowId], { mode: 'save' } as never);
    await expect(reviews.edit(auth, ben.rowId, { location: 'Buda' })).rejects.toThrow(/no longer waiting/);
    expect((await edits.update(auth, ben.lead!.id, { location: 'Buda' })).changed).toHaveProperty('location');
  });
});
