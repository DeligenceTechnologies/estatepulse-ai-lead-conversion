import { describe, expect, it } from 'vitest';
import { dailyLimitField, dailyLimitOk, dailyLimitStored } from './dailyLimit';

describe('a daily limit in Contact rules', () => {
  it('an office with 0 saved shows "No daily limit" ticked, and saving it again still saves 0', () => {
    const field = dailyLimitField(0, 2);
    expect(field.noLimit).toBe(true);
    expect(dailyLimitStored(field)).toBe(0);
    expect(dailyLimitOk(field)).toBe(true);
  });

  it('a saved number shows in the box with "No daily limit" not ticked', () => {
    const field = dailyLimitField(3, 2);
    expect(field).toEqual({ noLimit: false, value: 3 });
    expect(dailyLimitStored(field)).toBe(3);
  });

  it('0 in the number box is refused: it used to mean no limit, which is the opposite of what 0 reads as', () => {
    expect(dailyLimitOk({ noLimit: false, value: 0 })).toBe(false);
    expect(dailyLimitOk({ noLimit: false, value: 1 })).toBe(true);
    expect(dailyLimitOk({ noLimit: false, value: 20 })).toBe(true);
    expect(dailyLimitOk({ noLimit: false, value: 21 })).toBe(false);
    expect(dailyLimitOk({ noLimit: false, value: 1.5 })).toBe(false);
    expect(dailyLimitOk({ noLimit: false, value: NaN })).toBe(false);
  });

  it('unticking the box brings back a usable number, never 0', () => {
    const field = { ...dailyLimitField(0, 2), noLimit: false };
    expect(dailyLimitOk(field)).toBe(true);
    expect(dailyLimitStored(field)).toBe(2);
  });

  it('with the box ticked, whatever is left in the number box is not saved', () => {
    expect(dailyLimitStored({ noLimit: true, value: NaN })).toBe(0);
    expect(dailyLimitOk({ noLimit: true, value: NaN })).toBe(true);
  });
});
