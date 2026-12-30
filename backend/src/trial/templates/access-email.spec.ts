import { describe, expect, it } from 'vitest';
import { accessEmail, type AccessEmailInput } from './access-email';

const base: AccessEmailInput = {
  kind: 'ending',
  firstName: 'Asha',
  organizationName: 'Sunrise Realty',
  trial: true,
  endsAt: new Date('2027-01-29T18:00:00Z'),
  timezone: 'America/Chicago',
  daysLeft: 7,
  demoUrl: 'https://example.test/demo',
  appUrl: 'https://app.example.test',
};

describe('the emails about the free trial', () => {
  it('point to a demo while plans cannot be bought in the app', () => {
    const ending = accessEmail(base);
    expect(ending.subject).toBe('Your RealtyVA free trial ends in 7 days');
    expect(ending.text).toContain('book a quick call with our team');
    expect(ending.text).toContain('Book a Demo: https://example.test/demo');
    const ended = accessEmail({ ...base, kind: 'ended' });
    expect(ended.text).toContain('Book a quick call with our team to switch everything back on.');
    expect(ended.html).toContain('https://example.test/demo');
  });

  it('point to the plans once they can be bought', () => {
    const plansUrl = 'https://app.example.test/pricing';
    const ending = accessEmail({ ...base, plansUrl });
    expect(ending.text).toContain('choose a plan');
    expect(ending.text).toContain(`Choose a Plan: ${plansUrl}`);
    expect(ending.text).not.toContain('example.test/demo');
    const ended = accessEmail({ ...base, kind: 'ended', plansUrl });
    expect(ended.subject).toBe('Your RealtyVA free trial has ended');
    expect(ended.text).toContain('Choose a plan to switch everything back on.');
    expect(ended.html).toContain(plansUrl);
    expect(ended.text).toContain('Nothing is deleted.');
  });

  it('still opens the app when RealtyVA staff give more time', () => {
    const granted = accessEmail({ ...base, kind: 'granted', trial: false, plansUrl: 'https://app.example.test/pricing' });
    expect(granted.text).toContain('Open RealtyVA: https://app.example.test');
    expect(granted.text).not.toContain('Choose a Plan');
  });
});
