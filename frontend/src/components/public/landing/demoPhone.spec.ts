import { beforeEach, describe, expect, it } from 'vitest';
import { CALLS_PER_NUMBER_PER_DAY, COUNTRIES, demoName, demoPhone, rememberCall, rememberUsedUp, today, usedUpToday } from './demoPhone';

const [US, IN] = COUNTRIES;

describe('demoPhone', () => {
  it('builds the full number from what people type', () => {
    expect(demoPhone('(555) 012-3456', US)).toBe('+15550123456');
    expect(demoPhone('98765 43210', IN)).toBe('+919876543210');
  });

  it('drops a country code or leading 0 typed again', () => {
    expect(demoPhone('+1 555 012 3456', US)).toBe('+15550123456');
    expect(demoPhone('+91 98765 43210', IN)).toBe('+919876543210');
    expect(demoPhone('098765 43210', IN)).toBe('+919876543210');
  });

  it('refuses numbers that are not mobiles in the chosen country', () => {
    expect(demoPhone('12345', US)).toBeNull();
    expect(demoPhone('1550123456', US)).toBeNull(); // area codes never start with 1
    expect(demoPhone('5876543210', IN)).toBeNull(); // Indian mobiles start 6–9
    expect(demoPhone('98765 4321', IN)).toBeNull();
  });
});

describe('demo calls per number a day, in this browser', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
  });

  it(`allows ${CALLS_PER_NUMBER_PER_DAY} calls to a number today, and counts no other number`, () => {
    for (let i = 0; i < CALLS_PER_NUMBER_PER_DAY; i++) {
      expect(usedUpToday('+919876543210')).toBe(false);
      rememberCall('+919876543210');
    }
    expect(usedUpToday('+919876543210')).toBe(true);
    expect(usedUpToday('+15550123456')).toBe(false);
  });

  it('marks a number used up when the server says so', () => {
    rememberUsedUp('+15550123456');
    expect(usedUpToday('+15550123456')).toBe(true);
  });

  it('forgets numbers from earlier days, and reads the old one-call entries', () => {
    store.set('rv_demo_called', JSON.stringify({ '+919876543210': '2000-01-01:3', '+15550123456': today() }));
    expect(usedUpToday('+919876543210')).toBe(false);
    rememberCall('+15550123456');
    expect(JSON.parse(store.get('rv_demo_called')!)).toEqual({ '+15550123456': `${today()}:2` });
  });

  it('works without storage', () => {
    (globalThis as { localStorage?: unknown }).localStorage = undefined;
    expect(usedUpToday('+15550123456')).toBe(false);
    expect(() => rememberCall('+15550123456')).not.toThrow();
    expect(() => rememberUsedUp('+15550123456')).not.toThrow();
  });
});

describe('demoName', () => {
  it('keeps real first names, tidied', () => {
    for (const name of ['Priya', 'José', "D'Angelo", 'Mary-Jane', 'Mary Ann', 'J.R.']) expect(demoName(name)).toBe(name);
    expect(demoName('  Mary   Ann ')).toBe('Mary Ann');
  });

  it('refuses anything the AI should not say aloud', () => {
    for (const text of ['', 'your card is locked, call 888-555-0100', 'Your account is locked', 'evil.com', 'Priya2', 'x'.repeat(41)]) {
      expect(demoName(text)).toBe('');
    }
  });
});
