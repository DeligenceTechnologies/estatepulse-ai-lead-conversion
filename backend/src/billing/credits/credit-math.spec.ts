import { describe, expect, it } from 'vitest';
import { alertLevels, creditsTenthsFor, formatCredits, isPaused, percentLeft, prorateTenths, reachedLevels } from './credit-math';

const RATES = { creditValueMicros: 25_000, roundingStepTenths: 1 };

describe('credits for a cost', () => {
  it('turns the cost of a message into credits, rounded up to 0.1', () => {
    // The plan's worked example: $0.044 / $0.025 = 1.76 credits -> 1.8.
    expect(creditsTenthsFor(44_000, RATES)).toBe(18);
    expect(creditsTenthsFor(25_000, RATES)).toBe(10);
    expect(creditsTenthsFor(2_500, RATES)).toBe(1);
    expect(creditsTenthsFor(2_501, RATES)).toBe(2);
    expect(creditsTenthsFor(1, RATES)).toBe(1);
  });

  it('costs nothing when nothing was billed', () => {
    for (const cost of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) expect(creditsTenthsFor(cost, RATES)).toBe(0);
  });

  it('rounds once for the whole message, not once per step', () => {
    const steps = [1_000, 1_000, 1_000];
    const together = creditsTenthsFor(steps.reduce((a, b) => a + b, 0), RATES);
    const apart = steps.reduce((sum, cost) => sum + creditsTenthsFor(cost, RATES), 0);
    expect(together).toBe(2);
    expect(apart).toBe(3);
  });

  it('follows the settings: another credit value, another rounding step', () => {
    expect(creditsTenthsFor(44_000, { creditValueMicros: 50_000, roundingStepTenths: 1 })).toBe(9);
    expect(creditsTenthsFor(44_000, { creditValueMicros: 25_000, roundingStepTenths: 5 })).toBe(20);
    expect(creditsTenthsFor(44_000, { creditValueMicros: 25_000, roundingStepTenths: 10 })).toBe(20);
  });

  it('never loses precision on a very large cost', () => {
    expect(creditsTenthsFor(2_000_000_000, RATES)).toBe(800_000);
  });
});

describe('credits for part of a month', () => {
  const start = new Date('2027-01-01T00:00:00Z');
  const end = new Date('2027-01-31T00:00:00Z');

  it('gives the share for the days that are left, rounded down', () => {
    expect(prorateTenths(3000, new Date('2027-01-16T00:00:00Z'), start, end)).toBe(1500);
    expect(prorateTenths(500, new Date('2027-01-21T00:00:00Z'), start, end)).toBe(166);
    expect(prorateTenths(500, new Date('2027-01-30T23:59:59Z'), start, end)).toBe(0);
  });

  it('gives everything at the start, nothing after the end, and everything when the period is unknown', () => {
    expect(prorateTenths(500, start, start, end)).toBe(500);
    expect(prorateTenths(500, new Date('2026-12-25T00:00:00Z'), start, end)).toBe(500);
    expect(prorateTenths(500, end, start, end)).toBe(0);
    expect(prorateTenths(500, new Date('2027-02-05T00:00:00Z'), start, end)).toBe(0);
    expect(prorateTenths(500, new Date(), null, null)).toBe(500);
    expect(prorateTenths(0, new Date(), start, end)).toBe(0);
  });
});

describe('reminders and the pause', () => {
  it('always ends the levels with 0 and ignores nonsense', () => {
    expect(alertLevels([40, 20, 10])).toEqual([40, 20, 10, 0]);
    expect(alertLevels([10, 40, 40, 0, 100, -3, 20.9])).toEqual([40, 20, 10, 0]);
    expect(alertLevels([])).toEqual([0]);
  });

  it('measures the whole balance against the month\'s plan credits', () => {
    // Starter: 500 credits a month.
    expect(reachedLevels(5000, 5000, [40, 20, 10])).toEqual([]);
    expect(reachedLevels(2001, 5000, [40, 20, 10])).toEqual([]);
    expect(reachedLevels(2000, 5000, [40, 20, 10])).toEqual([40]);
    expect(reachedLevels(900, 5000, [40, 20, 10])).toEqual([40, 20]);
    expect(reachedLevels(1, 5000, [40, 20, 10])).toEqual([40, 20, 10]);
    expect(reachedLevels(0, 5000, [40, 20, 10])).toEqual([40, 20, 10, 0]);
  });

  it('counts purchased credits in the balance, so a pack keeps the reminders away', () => {
    // 20 monthly credits left of 500, and a 500-credit pack: 104% of the month's credits.
    expect(reachedLevels(200 + 5000, 5000, [40, 20, 10])).toEqual([]);
    expect(percentLeft(5200, 5000)).toBe(104);
  });

  it('with no plan credits to measure against, only "nothing left" is reached', () => {
    expect(reachedLevels(300, 0, [40, 20, 10])).toEqual([]);
    expect(reachedLevels(0, 0, [40, 20, 10])).toEqual([0]);
    expect(percentLeft(300, 0)).toBeNull();
  });

  it('pauses at 0 by default, and at the pause level when one is set', () => {
    expect(isPaused(1, 5000, 0)).toBe(false);
    expect(isPaused(0, 5000, 0)).toBe(true);
    expect(isPaused(1000, 5000, 20)).toBe(true);
    expect(isPaused(1001, 5000, 20)).toBe(false);
    expect(isPaused(300, 0, 20)).toBe(false);
  });

  it('writes credits the way people read them', () => {
    expect(formatCredits(5000)).toBe('500');
    expect(formatCredits(18)).toBe('1.8');
    expect(formatCredits(0)).toBe('0');
  });
});
