import { afterEach, describe, expect, it } from 'vitest';
import { setDisplayTimeZone } from './datetime';
import { dayEndIso, dayStartIso } from './dayBounds';

afterEach(() => setDisplayTimeZone(null));

describe('day bounds in the display zone', () => {
  it('covers the whole day in a zone behind UTC', () => {
    setDisplayTimeZone('America/Toronto');
    expect(dayStartIso('2026-12-11')).toBe('2026-12-11T05:00:00.000Z');
    expect(dayEndIso('2026-12-11')).toBe('2026-12-12T04:59:59.999Z');
  });

  it('covers the whole day in a zone ahead of UTC', () => {
    setDisplayTimeZone('Asia/Kolkata');
    expect(dayStartIso('2026-12-11')).toBe('2026-12-10T18:30:00.000Z');
    expect(dayEndIso('2026-12-11')).toBe('2026-12-11T18:29:59.999Z');
  });

  it('ends a 23-hour DST day at its real end', () => {
    setDisplayTimeZone('America/Toronto');
    // Clocks go forward on 8 March 2026: the day starts at -05:00 and ends at -04:00.
    expect(dayStartIso('2026-03-08')).toBe('2026-03-08T05:00:00.000Z');
    expect(dayEndIso('2026-03-08')).toBe('2026-03-09T03:59:59.999Z');
  });

  it('says null for a value that is not a date', () => {
    expect(dayEndIso('')).toBeNull();
    expect(dayStartIso('12/11/2026')).toBeNull();
  });
});
