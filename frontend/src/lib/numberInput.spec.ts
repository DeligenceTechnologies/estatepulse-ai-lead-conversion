import { describe, expect, it } from 'vitest';
import { parseAmount, parseDollars } from './numberInput';

describe('parseAmount', () => {
  it('reads numbers the way people type them', () => {
    const cases: [string, number][] = [
      ['500000', 500_000],
      ['500k', 500_000],
      ['500K', 500_000],
      ['1.2m', 1_200_000],
      ['1.15M', 1_150_000],
      ['$750,000', 750_000],
      ['1,000.50', 1000.5],
      [' 2 ', 2],
      ['1 000', 1000],
      ['$1.5m', 1_500_000],
      ['.5', 0.5],
      ['-3', -3],
      ['0', 0],
    ];
    for (const [text, value] of cases) expect(parseAmount(text), text).toBe(value);
  });

  it('says null for anything that is not a number, never 0', () => {
    for (const bad of ['', '  ', 'abc', 'k', '$', '1,0', '1,0000', '1.2.3', '500kk', '5b', 'twelve', '12abc']) {
      expect(parseAmount(bad), bad).toBeNull();
    }
  });
});

describe('parseDollars', () => {
  it('takes dollars and cents, with $ and commas', () => {
    expect(parseDollars('1,000')).toBe(1000);
    expect(parseDollars('$75')).toBe(75);
    expect(parseDollars('49.99')).toBe(49.99);
    expect(parseDollars('1.15')).toBe(1.15);
    expect(parseDollars('2k')).toBe(2000);
  });

  it('refuses fractions of a cent and non-numbers', () => {
    expect(parseDollars('1.234')).toBeNull();
    expect(parseDollars('ten')).toBeNull();
    expect(parseDollars('')).toBeNull();
  });
});
