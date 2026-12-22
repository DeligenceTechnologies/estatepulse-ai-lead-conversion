import { describe, expect, it } from 'vitest';
import type { PrismaService } from '@/common/prisma/prisma.service';
import { resolveBareNumbers } from './bare-numbers';

const db = (phones: string[]) =>
  ({
    lead: {
      findMany: async ({ where }: { where: { OR: { normalizedPhone: { endsWith: string } }[] } }) =>
        phones.filter((p) => where.OR.some((c) => p.endsWith(c.normalizedPhone.endsWith))).map((normalizedPhone) => ({ normalizedPhone })),
    },
  }) as unknown as PrismaService;

describe('numbers with no country code, matched to a number we know', () => {
  it('takes the one number in the same file it matches (rows 44 and 45)', async () => {
    const out = await resolveBareNumbers(db([]), 'org', ['(512) 555-0141', '7375550109'], ['+15125550141', '+17375550109']);
    expect(out.get('(512) 555-0141')).toBe('+15125550141');
    expect(out.get('7375550109')).toBe('+17375550109');
  });

  it("takes a lead's number from the database", async () => {
    const out = await resolveBareNumbers(db(['+15125550141']), 'org', ['512.555.0141']);
    expect(out.get('512.555.0141')).toBe('+15125550141');
  });

  it('a UK number written with its trunk 0 matches its +44 form', async () => {
    const out = await resolveBareNumbers(db(['+442079460123']), 'org', ['020 7946 0123']);
    expect(out.get('020 7946 0123')).toBe('+442079460123');
  });

  it('no match, or two different matches, stays unresolved: nothing is guessed', async () => {
    expect((await resolveBareNumbers(db([]), 'org', ['(512) 555-0199'])).size).toBe(0);
    const two = await resolveBareNumbers(db(['+15125550141', '+445125550141']), 'org', ['5125550141']);
    expect(two.size).toBe(0);
  });

  it('a number with a + or too few digits is not looked up', async () => {
    expect((await resolveBareNumbers(db(['+15125550123']), 'org', ['+1 512', '555-0123'])).size).toBe(0);
  });
});
