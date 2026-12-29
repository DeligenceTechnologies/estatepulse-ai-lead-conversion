import { describe, expect, it } from 'vitest';
import { SIGNUP_CLAIM_PER_MINUTE, isSignupClaim } from './auth-rate-limit';

/** QA OS-1: the sign-up page's polling used up the sign-in limit and locked the new user out. */
describe('the sign-up poll has its own limit', () => {
  it('only POST /auth/signup-claim is taken out of the sign-in limit', () => {
    expect(isSignupClaim({ method: 'POST', path: '/signup-claim' })).toBe(true);
    expect(isSignupClaim({ method: 'POST', path: '/signup-claim/' })).toBe(true);
  });

  it('login, sign-up, password and refresh attempts stay under the sign-in limit', () => {
    for (const path of ['/login', '/signup', '/forgot-password', '/reset-password', '/refresh', '/verify-email', '/resend-verification', '/signup-claim/x', '/signup-claims']) {
      expect(isSignupClaim({ method: 'POST', path })).toBe(false);
    }
    expect(isSignupClaim({ method: 'GET', path: '/signup-claim' })).toBe(false);
  });

  it('allows the page to poll for as long as a person waits: 12 a minute needed, more allowed', () => {
    expect(SIGNUP_CLAIM_PER_MINUTE).toBeGreaterThanOrEqual(24);
    expect(SIGNUP_CLAIM_PER_MINUTE).toBeLessThanOrEqual(60);
  });
});
