import { beforeEach, describe, expect, it } from 'vitest';
import { COUNTRIES, calledToday, demoName, demoPhone, rememberCalled } from './demoPhone';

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

describe('one demo call per number a day, in this browser', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
  });

  it('remembers a number called today and no other', () => {
    expect(calledToday('+919876543210')).toBe(false);
    rememberCalled('+919876543210');
    expect(calledToday('+919876543210')).toBe(true);
    expect(calledToday('+15550123456')).toBe(false);
  });

  it('forgets numbers from earlier days', () => {
    store.set('rv_demo_called', JSON.stringify({ '+919876543210': '2000-01-01' }));
    expect(calledToday('+919876543210')).toBe(false);
    rememberCalled('+15550123456');
    expect(JSON.parse(store.get('rv_demo_called')!)).toEqual({ '+15550123456': expect.any(String) });
  });

  it('works without storage', () => {
    (globalThis as { localStorage?: unknown }).localStorage = undefined;
    expect(calledToday('+15550123456')).toBe(false);
    expect(() => rememberCalled('+15550123456')).not.toThrow();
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
