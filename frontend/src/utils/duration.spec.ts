import { describe, expect, it } from 'vitest';
import { describeMinutes, landsAt, runningTotals, splitMinutes, toMinutes } from './duration';

describe('waits as a number and a unit', () => {
  it('shows stored minutes in the largest unit that holds them exactly', () => {
    expect(splitMinutes(1440)).toEqual({ value: 1, unit: 'days' });
    expect(splitMinutes(4320)).toEqual({ value: 3, unit: 'days' });
    expect(splitMinutes(120)).toEqual({ value: 2, unit: 'hours' });
    expect(splitMinutes(90)).toEqual({ value: 90, unit: 'minutes' });
    expect(splitMinutes(0)).toEqual({ value: 0, unit: 'minutes' });
    // A unit list without minutes (the close-out wait is hours or days).
    expect(splitMinutes(48 * 60, ['hours', 'days'])).toEqual({ value: 2, unit: 'days' });
    expect(splitMinutes(30 * 60, ['hours', 'days'])).toEqual({ value: 30, unit: 'hours' });
  });

  it('turns a number and a unit back into minutes, both ways the same', () => {
    expect(toMinutes({ value: 2, unit: 'days' })).toBe(2880);
    expect(toMinutes({ value: 3, unit: 'hours' })).toBe(180);
    for (const m of [0, 5, 60, 90, 1440, 2880, 10_080]) expect(toMinutes(splitMinutes(m))).toBe(m);
  });

  it('reads a wait in words', () => {
    expect(describeMinutes(0)).toBe('right away');
    expect(describeMinutes(1)).toBe('1 minute');
    expect(describeMinutes(1440)).toBe('1 day');
    expect(describeMinutes(90)).toBe('1.5 hours');
    expect(describeMinutes(2 * 1440)).toBe('2 days');
  });

  it('says where a step lands, counting the joining day as day 1', () => {
    expect(landsAt(0)).toBe('Right away');
    expect(landsAt(5)).toBe('After 5 minutes');
    expect(landsAt(180)).toBe('After 3 hours');
    expect(landsAt(1440)).toBe('Day 2');
    expect(landsAt(1440 + 5)).toBe('Day 2');
    expect(landsAt(7 * 1440)).toBe('Day 8');
    expect(runningTotals([1440, 5, 2880])).toEqual([1440, 1445, 4325]);
  });
});
