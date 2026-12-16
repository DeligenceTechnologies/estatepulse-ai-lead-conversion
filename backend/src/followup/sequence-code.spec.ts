import { describe, expect, it } from 'vitest';
import { codeFromName, freeCode } from './followup.service';

describe('a sequence code made from its name', () => {
  const rule = /^[A-Z][A-Z0-9_]{1,49}$/;

  it('turns the name into UPPER_SNAKE_CASE that the code rule accepts', () => {
    expect(codeFromName('Open house follow-up')).toBe('OPEN_HOUSE_FOLLOW_UP');
    expect(codeFromName('  No answer — yet!  ')).toBe('NO_ANSWER_YET');
    expect(codeFromName('2nd try')).toBe('SEQ_2ND_TRY');
    expect(codeFromName('!!!')).toBe('SEQ');
    expect(codeFromName('A')).toBe('SEQUENCE');
    for (const name of ['Open house', '2nd try', '!!!', 'A', 'x'.repeat(80), 'Café crème', 'शहर']) {
      expect(codeFromName(name)).toMatch(rule);
    }
  });

  it('adds a number when the organization already uses the code, and stays within 50 characters', () => {
    expect(freeCode('NURTURE', new Set())).toBe('NURTURE');
    expect(freeCode('NURTURE', new Set(['NURTURE', 'NURTURE_2']))).toBe('NURTURE_3');
    const long = 'A'.repeat(50);
    const code = freeCode(long, new Set([long]));
    expect(code).toHaveLength(50);
    expect(code.endsWith('_2')).toBe(true);
    expect(code).toMatch(rule);
  });
});
