import { describe, expect, it } from 'vitest';
import type { PrismaService } from '@/common/prisma/prisma.service';
import { DNC_REASON, SAME_INBOX_AS_ROW, SAME_NUMBER_AS_ROW, SPLIT_CONTACT, contactFlags } from './import-engine.service';
import type { BuiltRow } from './import-rows';

/** Leads already in the org. */
function db(leads: { id: string; phone?: string; email?: string; dnc?: boolean }[]) {
  const rows = leads.map((l, i) => ({
    id: l.id,
    normalizedPhone: l.phone ?? null,
    normalizedEmail: l.email ?? null,
    dncStatus: Boolean(l.dnc),
    createdAt: new Date(2026, 0, 1 + i),
  }));
  return {
    lead: {
      findMany: async ({ where }: { where: { normalizedPhone?: { in: string[] }; normalizedEmail?: { in: string[] } } }) =>
        rows.filter((r) =>
          where.normalizedPhone ? where.normalizedPhone.in.includes(r.normalizedPhone ?? '') : where.normalizedEmail!.in.includes(r.normalizedEmail ?? ''),
        ),
    },
    contactSuppression: { findMany: async () => [] },
  } as unknown as PrismaService;
}

const row = (rowNumber: number, phone: string | null, email: string | null) =>
  ({ rowNumber, blank: false, reviewReasons: [], lead: { normalized_phone: phone, normalized_email: email } }) as unknown as BuiltRow;

describe('contactFlags: what importing will do with each row (file preview)', () => {
  it('a row that is already a lead is marked as such, not given a warning', async () => {
    const flags = await contactFlags(db([{ id: 'L1', phone: '+15125550100' }]), 'org', [row(2, '+15125550100', null), row(3, '+15125550101', null)]);
    expect([...flags.existingRows]).toEqual([2]);
    expect(flags.existing).toBe(1);
    expect(flags.reasons.size).toBe(0);
  });

  it('the same file again: every row is an existing lead and nothing needs a look', async () => {
    const flags = await contactFlags(db([{ id: 'L1', phone: '+15125550100' }, { id: 'L2', email: 'b@example.com' }]), 'org', [
      row(2, '+15125550100', 'a@example.com'),
      row(3, null, 'b@example.com'),
    ]);
    expect([...flags.existingRows].sort()).toEqual([2, 3]);
    expect(flags.reasons.size).toBe(0);
    expect(flags.possible).toBe(0);
  });

  it('a row with the same phone or email as an earlier row joins that row (Priya Shah, rows 58 and 59)', async () => {
    const flags = await contactFlags(db([]), 'org', [row(58, '+18325550129', null), row(59, '+18325550129', 'priya.shah@example.net')]);
    expect(flags.sameAsRow.get(59)).toBe(58);
    expect(flags.repeats).toBe(1);
    expect(flags.reasons.size).toBe(0);
    // A third row with only the email row 59 brought still finds the same person.
    const again = await contactFlags(db([]), 'org', [row(58, '+18325550129', null), row(59, '+18325550129', 'priya.shah@example.net'), row(60, null, 'priya.shah@example.net')]);
    expect(again.sameAsRow.get(60)).toBe(58);
  });

  it('a repeat of a row that is already a lead is already a lead too', async () => {
    const flags = await contactFlags(db([{ id: 'L1', phone: '+15125550100' }]), 'org', [row(2, '+15125550100', 'x@example.com'), row(3, null, 'x@example.com')]);
    expect([...flags.existingRows].sort()).toEqual([2, 3]);
    expect(flags.sameAsRow.size).toBe(0);
  });

  it('the same inbox written with a +tag or Gmail dots is flagged, not joined (rows 8/50, 53/54/55)', async () => {
    const flags = await contactFlags(db([]), 'org', [
      row(8, '+15025550115', 'isabella.reed@example.com'),
      row(50, '+18595550153', 'isabella.reed+zillow@example.com'),
      row(53, '+12125550187', 'rachel.green.dup.test@gmail.com'),
      row(54, '+19175550148', 'r.a.c.h.e.l.green.dup.test@gmail.com'),
      row(55, '+16465550129', 'rachel.green.dup.test+open.house@gmail.com'),
    ]);
    expect(flags.reasons.get(50)).toEqual([SAME_INBOX_AS_ROW(8)]);
    expect(flags.reasons.get(54)).toEqual([SAME_INBOX_AS_ROW(53)]);
    expect(flags.reasons.get(55)).toEqual([SAME_INBOX_AS_ROW(53)]);
    expect(flags.possible).toBe(3);
    expect(flags.sameAsRow.size).toBe(0);
  });

  it('the same number under another country code is flagged', async () => {
    const flags = await contactFlags(db([]), 'org', [row(2, '+15125550188', null), row(3, '+445125550188', null)]);
    expect(flags.reasons.get(3)).toEqual([SAME_NUMBER_AS_ROW(2)]);
  });

  it('a phone that is one lead and an email that is another: a new lead, flagged', async () => {
    const flags = await contactFlags(db([{ id: 'L1', phone: '+15125550100' }, { id: 'L2', phone: '+15125550199', email: 'b@example.com' }]), 'org', [
      row(2, '+15125550100', 'b@example.com'),
    ]);
    expect(flags.reasons.get(2)).toEqual([SPLIT_CONTACT]);
    expect(flags.existingRows.size).toBe(0);
  });

  it('an existing lead that opted out still carries the opt-out warning', async () => {
    const flags = await contactFlags(db([{ id: 'L1', phone: '+15125550100', dnc: true }]), 'org', [row(2, '+15125550100', null)]);
    expect(flags.existingRows.has(2)).toBe(true);
    expect(flags.reasons.get(2)).toEqual([DNC_REASON]);
  });
});
