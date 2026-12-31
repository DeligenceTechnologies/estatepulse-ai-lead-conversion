import { describe, expect, it } from 'vitest';
import { memberSearchWhere, phoneDigits } from './member-search';

describe('phoneDigits', () => {
  it('reads a phone number however it is typed', () => {
    for (const typed of ['+1 512-555-0100', '(512) 555-0100', '512.555.0100', '5125550100', '  512 555 0100 ']) {
      expect('+15125550100').toContain(phoneDigits(typed.trim()));
    }
    expect(phoneDigits('098765 43210')).toBe('9876543210');
    expect(phoneDigits('0100')).toBe('100');
  });

  it('is not a phone for a name, an email, or too few digits', () => {
    for (const text of ['ram', 'ram 512', 'agent007@office.test', '12', '+', '00', '']) expect(phoneDigits(text)).toBeNull();
  });
});

describe('memberSearchWhere', () => {
  it('is nothing for an empty search', () => {
    expect(memberSearchWhere(undefined)).toBeNull();
    expect(memberSearchWhere('   ')).toBeNull();
  });

  it('wants every word, each in the name or the email', () => {
    const where = memberSearchWhere('  Ram   singh ') as any;
    expect(where.AND).toHaveLength(2);
    expect(where.AND[0].OR).toEqual([
      { firstName: { contains: 'Ram', mode: 'insensitive' } },
      { lastName: { contains: 'Ram', mode: 'insensitive' } },
      { email: { contains: 'Ram', mode: 'insensitive' } },
    ]);
    expect(where.AND[1].OR[1]).toEqual({ lastName: { contains: 'singh', mode: 'insensitive' } });
    expect(JSON.stringify(where)).not.toContain('phone');
  });

  it('also looks in the phone, by digits, when the search reads as a number', () => {
    const where = memberSearchWhere('(512) 555-0100') as any;
    expect(where.OR[0]).toEqual({ phone: { contains: '5125550100' } });
    expect(where.OR[1]).toEqual({ phone: { contains: '(512) 555-0100' } });
    // Digits can be part of an email too.
    expect(where.OR[2].AND).toHaveLength(2);
  });

  it('treats the database wildcards as the characters they are', () => {
    expect(JSON.stringify(memberSearchWhere('50%_a\\b'))).toContain(JSON.stringify('50\\%\\_a\\\\b'));
  });

  it('cuts a very long search instead of failing', () => {
    expect(JSON.stringify(memberSearchWhere('x'.repeat(500)))).toContain('x'.repeat(100));
    expect(JSON.stringify(memberSearchWhere('x'.repeat(500)))).not.toContain('x'.repeat(101));
  });
});
