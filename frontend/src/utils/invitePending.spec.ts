import { describe, expect, it } from 'vitest';
import { invitePending } from './usersApi';

const m = (over: object) => ({ status: 'active' as const, lastLoginAt: null, passwordChangedAt: null, ...over });

describe('invitePending', () => {
  it('is someone active who never signed in and never chose a password', () => {
    expect(invitePending(m({}))).toBe(true);
    // An older server that does not send passwordChangedAt.
    expect(invitePending({ status: 'active', lastLoginAt: null })).toBe(true);
  });

  it('is not someone who is in, has a password, or is switched off', () => {
    expect(invitePending(m({ lastLoginAt: '2026-12-01T00:00:00Z' }))).toBe(false);
    expect(invitePending(m({ passwordChangedAt: '2026-12-01T00:00:00Z' }))).toBe(false);
    expect(invitePending(m({ status: 'inactive' }))).toBe(false);
  });
});
