import { describe, expect, it } from 'vitest';
import { startingNumberCountry } from './numberSearch';

describe('startingNumberCountry', () => {
  it("follows the office's current number", () => {
    expect(startingNumberCountry('+14165550123', 'US')).toBe('CA');
    expect(startingNumberCountry('+16475550123', 'US')).toBe('CA');
    expect(startingNumberCountry('+15125550147', 'CA')).toBe('US');
  });

  it("falls back to the device's country when it is one we offer", () => {
    expect(startingNumberCountry('', 'CA')).toBe('CA');
    expect(startingNumberCountry(null, 'US')).toBe('US');
  });

  it('starts in the US otherwise', () => {
    expect(startingNumberCountry('', 'IN')).toBe('US');
    expect(startingNumberCountry('+919876543210', 'GB')).toBe('US');
  });
});
