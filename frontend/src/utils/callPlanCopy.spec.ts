import { describe, expect, test } from 'vitest';
import { calledLine, clock12, hoursLine, paceLine, paceOf, startLine, wallLabel } from './callPlanCopy';

describe('how many calls a bulk launch uses', () => {
  test('5 at once with 1 kept free: 4 for the list', () => {
    expect(paceOf({ maxConcurrentCalls: 5, reservedCallSlots: 1 })).toEqual({ limit: 5, free: 1, perBatch: 4 });
  });

  test('the free lines are capped one below the limit, as the server does', () => {
    expect(paceOf({ maxConcurrentCalls: 2, reservedCallSlots: 5 })).toEqual({ limit: 2, free: 1, perBatch: 1 });
    expect(paceOf({ maxConcurrentCalls: 1, reservedCallSlots: 1 })).toEqual({ limit: 1, free: 0, perBatch: 1 });
  });
});

describe('the words', () => {
  const pace = paceOf({ maxConcurrentCalls: 5, reservedCallSlots: 1 });

  test('start now and scheduled say how many at a time', () => {
    expect(startLine('now', pace)).toBe('Calls start right away, up to 4 at a time.');
    expect(startLine('scheduled', pace, 'Tue, Dec 23 at 10:00 AM CST')).toBe('Nobody is called before Tue, Dec 23 at 10:00 AM CST. Then calls start, up to 4 at a time.');
    expect(startLine('now', paceOf({ maxConcurrentCalls: 1, reservedCallSlots: 0 }))).toBe('Calls start right away, one at a time.');
  });

  test('the limit and the free line, with the office’s numbers', () => {
    expect(paceLine(pace)).toBe('Your office runs up to 5 calls at once. 1 line stays free for new leads and follow-ups, so they never wait behind this list.');
    expect(paceLine(paceOf({ maxConcurrentCalls: 6, reservedCallSlots: 2 }))).toContain('2 lines stay free');
    expect(paceLine(paceOf({ maxConcurrentCalls: 3, reservedCallSlots: 0 }))).toContain('No line is kept free');
  });

  test('calling hours on each lead’s clock, with days off', () => {
    expect(hoursLine({ quietHours: { start: '21:00', end: '08:00' }, skipDays: [] })).toBe(
      'Each lead is called only between 8:00 AM and 9:00 PM in their own time zone. Anyone outside those hours is called when their hours begin.',
    );
    expect(hoursLine({ quietHours: { start: '21:00', end: '08:00' }, skipDays: [0, 6] })).toContain('never on Saturday or Sunday.');
    expect(hoursLine({ quietHours: null, skipDays: [] })).toBe('Each lead is called only within the legal calling hours where they live.');
  });

  test('clock and date', () => {
    expect(clock12('00:05')).toBe('12:05 AM');
    expect(clock12('12:00')).toBe('12:00 PM');
    expect(wallLabel('2026-12-23', '10:00', 'America/Chicago')).toBe('Wed, Dec 23 at 10:00 AM CST');
  });

  test('the summary line', () => {
    expect(calledLine('69 new leads are', 'now', pace)).toBe("69 new leads are approved and called starting now, up to 4 at a time, only inside each lead's calling hours.");
  });
});
