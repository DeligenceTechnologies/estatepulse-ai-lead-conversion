import { describe, expect, it } from 'vitest';
import { applyTransform, parseBudget } from './transforms';

const min = (raw: string) => applyTransform({ kind: 'currency_range', part: 'min' }, [raw], raw);
const max = (raw: string) => applyTransform({ kind: 'currency_range', part: 'max' }, [raw], raw);

describe('budgets as people type them', () => {
  it('millions keep every comma group ("$1,000,000" is not a thousand dollars)', () => {
    expect(parseBudget('$1,000,000 - $1,500,000')).toMatchObject({ min: 1_000_000, max: 1_500_000, warnings: [] });
    expect(parseBudget('$750,000 - $1,000,000')).toMatchObject({ min: 750_000, max: 1_000_000, warnings: [] });
    expect(parseBudget('$900,000 - $1,200,000')).toMatchObject({ min: 900_000, max: 1_200_000 });
    expect(parseBudget('1000000.50')).toMatchObject({ min: 1_000_001, max: 1_000_001 });
    expect(parseBudget('45,00,000')).toMatchObject({ min: 4_500_000 });
  });

  it('an open top end: the max is 1.5 times, and it says so', () => {
    const b = parseBudget('$5,000,000+');
    expect(b).toMatchObject({ min: 5_000_000, max: 7_500_000 });
    expect(b.warnings[0]).toMatch(/no upper limit/);
  });

  it('k and M, written on both ends or once', () => {
    expect(parseBudget('300k-450k')).toMatchObject({ min: 300_000, max: 450_000 });
    expect(parseBudget('300-450k')).toMatchObject({ min: 300_000, max: 450_000 });
    expect(parseBudget('$1.2M - $1.5M')).toMatchObject({ min: 1_200_000, max: 1_500_000 });
    expect(parseBudget('1-1.5M')).toMatchObject({ min: 1_000_000, max: 1_500_000 });
    expect(parseBudget('2 million')).toMatchObject({ min: 2_000_000, max: 2_000_000 });
    // "MXN" starts with an m but is not "million".
    expect(parseBudget('500,000 MXN').min).toBe(500_000);
  });

  it('a negative amount is not a budget: left empty, with a warning (row 94)', () => {
    expect(min('-50000')).toEqual({ value: null, warning: '"-50000" is a negative amount, so the budget was left empty' });
    expect(max('(50,000)').value).toBeNull();
    // A range's dash is not a minus.
    expect(parseBudget('50000-75000')).toMatchObject({ min: 50_000, max: 75_000, warnings: [] });
  });

  it('another currency is kept as typed, never converted, and flagged (row 84)', () => {
    const b = parseBudget('£500,000');
    expect(b).toMatchObject({ min: 500_000, max: 500_000 });
    expect(b.warnings).toEqual(['"£500,000" is not in dollars (£); saved as the same number without converting']);
    expect(parseBudget('€1,000,000').warnings).toHaveLength(1);
    expect(parseBudget('USD 500,000').warnings).toEqual([]);
    expect(parseBudget('$500,000').warnings).toEqual([]);
  });

  it('no amount at all says so; "not sure" is simply empty', () => {
    expect(min('call me').warning).toMatch(/Could not read an amount/);
    expect(min('not sure')).toEqual({ value: null });
  });
});
