import { describe, expect, it } from 'vitest';
import { normalizePhone, phoneHint } from './phone';

describe('phone helpers', () => {
  it('normalizePhone keeps a + and the digits', () => {
    expect(normalizePhone('+1 (202) 555-0123')).toBe('+12025550123');
    expect(normalizePhone('')).toBe('');
  });

  it('phoneHint shows only the last four digits', () => {
    expect(phoneHint('+12025550123')).toBe('…0123');
    expect(phoneHint(undefined)).toBe('(none)');
  });
});
