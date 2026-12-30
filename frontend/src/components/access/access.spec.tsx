import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACCESS_ENDED_EVENT, ACCESS_REFUSED_EVENT, decodeError, endSessionIfUnauthenticated, messageFor } from '../../lib/api';
import { accessBanner, type OrgAccess } from '../../utils/accessApi';

const access = (over: Partial<OrgAccess>): OrgAccess => ({ state: 'trial', endsAt: '2030-01-01T00:00:00.000Z', daysLeft: 20, locked: false, ...over });

describe('the free trial banner', () => {
  it('counts the owner’s days down and warns in the last week', () => {
    expect(accessBanner(access({}), true)).toEqual({ tone: 'info', action: 'demo', text: 'Free trial: 20 days left' });
    expect(accessBanner(access({ daysLeft: 7 }), true)?.tone).toBe('warn');
    expect(accessBanner(access({ daysLeft: 1 }), true)?.text).toBe('Free trial: last day');
  });

  it('tells members only once things stop', () => {
    expect(accessBanner(access({ daysLeft: 2 }), false)).toBeNull();
    expect(accessBanner(access({ state: 'ended', daysLeft: 0 }), false)).toBeNull();
    expect(accessBanner(access({ state: 'ended', daysLeft: 0, locked: true }), false)?.text).toContain('Ask your office owner');
  });

  it('does not say things are paused while the server is not locking', () => {
    expect(accessBanner(access({ state: 'ended', daysLeft: 0 }), true)).toEqual({ tone: 'warn', action: 'demo', text: 'Your free trial has ended. Book a demo to keep using RealtyVA.' });
    expect(accessBanner(access({ state: 'ended', daysLeft: 0, locked: true }), true)?.tone).toBe('danger');
  });

  it('points to the plans, not to a demo, once plans can be bought', () => {
    expect(accessBanner(access({ plansOpen: true }), true)).toEqual({ tone: 'info', action: 'plan', text: 'Free trial: 20 days left' });
    expect(accessBanner(access({ state: 'ended', daysLeft: 0, plansOpen: true }), true)).toEqual({ tone: 'warn', action: 'plan', text: 'Your free trial has ended. Choose a plan to keep using RealtyVA.' });
    expect(accessBanner(access({ state: 'ended', daysLeft: 0, locked: true, plansOpen: true }), true)).toMatchObject({ tone: 'danger', action: 'plan' });
    expect(accessBanner(access({ state: 'ended', daysLeft: 0, locked: true, plansOpen: true }), false)?.text).toContain('Ask your office owner to choose a plan');
    // Paying: nothing to say.
    expect(accessBanner(access({ state: 'subscribed', endsAt: null, daysLeft: null, plansOpen: true }), true)).toBeNull();
  });

  it('is quiet for subscribers, for offices with no trial, and for given time until its last week', () => {
    expect(accessBanner(null, true)).toBeNull();
    expect(accessBanner(access({ state: 'none', endsAt: null, daysLeft: null }), true)).toBeNull();
    expect(accessBanner(access({ state: 'subscribed', endsAt: null, daysLeft: null }), true)).toBeNull();
    expect(accessBanner(access({ state: 'granted', daysLeft: 60 }), true)).toBeNull();
    expect(accessBanner(access({ state: 'granted', daysLeft: 3 }), true)?.text).toBe('RealtyVA access: 3 days left');
  });
});

describe('a change refused because the trial ended', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('opens the lock screen, keeps the session, and shows the server’s words', () => {
    const dispatchEvent = vi.fn();
    vi.stubGlobal('window', { dispatchEvent });
    const error = decodeError(403, { error: { code: 'ACCESS_ENDED', message: 'Your free trial has ended. Book a demo.' } });
    expect(endSessionIfUnauthenticated(403, error.code)).toBe(false);
    expect(dispatchEvent).toHaveBeenCalledTimes(1);
    expect(dispatchEvent.mock.calls[0][0].type).toBe(ACCESS_ENDED_EVENT);
    expect(messageFor(error)).toBe('Your free trial has ended. Book a demo.');
  });

  it('is not confused with an ordinary permission error', () => {
    const dispatchEvent = vi.fn();
    vi.stubGlobal('window', { dispatchEvent });
    endSessionIfUnauthenticated(403, 'FORBIDDEN');
    // It asks for the person's permissions to be read again, and never says the trial ended.
    const fired = dispatchEvent.mock.calls.map(([event]) => (event as Event).type);
    expect(fired).toEqual([ACCESS_REFUSED_EVENT]);
    expect(fired).not.toContain(ACCESS_ENDED_EVENT);
  });
});
