import { describe, expect, it } from 'vitest';
import { compareFields, parseMatchPlan } from './import-matches';
import type { LeadFields } from './import-rows';

const row = (over: Partial<LeadFields>): LeadFields => ({
  first_name: 'Sarah',
  last_name: 'Kim',
  email: null,
  normalized_email: null,
  email_valid: false,
  phone: null,
  normalized_phone: null,
  phone_valid: false,
  timezone: null,
  location: null,
  min_budget: null,
  max_budget: null,
  bedrooms: null,
  motivation: null,
  custom_fields: {},
  ...over,
});
const lead = (over: Record<string, unknown>) =>
  ({ id: 'l1', firstName: 'Sarah', lastName: 'Kim', phone: null, normalizedPhone: null, email: null, normalizedEmail: null, location: null, minBudget: null, maxBudget: null, bedrooms: null, motivation: null, timezone: null, ...over }) as never;

describe('compareFields', () => {
  it('says fill, fixes or differs, and skips what is the same written another way', () => {
    const out = compareFields(
      lead({ phone: '512-555-0106', email: 'S.Kim@Example.com', normalizedEmail: 's.kim@example.com', location: 'Austin' }),
      row({ phone: '+1 512 555 0106', normalized_phone: '+15125550106', email: 's.kim@example.com', normalized_email: 's.kim@example.com', location: 'Dallas', bedrooms: 3 }),
    );
    expect(out).toEqual([
      { field: 'phone', lead: '512-555-0106', file: '+1 512 555 0106', change: 'fixes' },
      { field: 'location', lead: 'Austin', file: 'Dallas', change: 'differs' },
      { field: 'bedrooms', lead: null, file: '3', change: 'fill' },
    ]);
  });
  it('never offers a phone the file has with no country code', () => {
    expect(compareFields(lead({ phone: '+15125550106', normalizedPhone: '+15125550106' }), row({ phone: '512-555-0199', normalized_phone: null }))).toEqual([]);
  });
});

describe('parseMatchPlan', () => {
  it('reads the rule and the rows', () => {
    expect(parseMatchPlan({ rule: 'file', rows: [{ row: 3, use: { phone: 'lead' } }] })).toEqual({ rule: 'file', rows: [{ row: 3, leadId: null, use: { phone: 'lead' } }] });
  });
  it('refuses a field a file may not set and a bad lead id', () => {
    expect(() => parseMatchPlan({ rule: 'fill', rows: [{ row: 2, use: { status: 'file' } }] })).toThrow();
    expect(() => parseMatchPlan({ rule: 'fill', rows: [{ row: 2, leadId: 'x' }] })).toThrow();
    expect(() => parseMatchPlan({ rule: 'always' })).toThrow();
  });
});
