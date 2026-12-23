import { describe, expect, it, vi } from 'vitest';
import { KEY_REJECTED_HOLD, NO_ACCOUNT_HOLD, readinessOf, senderReadiness } from './sender-readiness';

const creds = (extra: Record<string, unknown> = {}) => ({ apiKey: 'KEY', fromNumber: '+15125550100', assistantId: 'a-1', ...extra }) as any;
const prisma = { organization: { findUnique: vi.fn(async () => ({ status: 'active', trialEndsAt: null })) } } as any;

describe('readinessOf', () => {
  it('holds texts and calls while Telnyx refuses the key, like no account (F4)', () => {
    expect(readinessOf(null, creds({ keyRejected: true }))).toEqual({
      sms: { code: 'key_rejected', reason: KEY_REJECTED_HOLD },
      voice: { code: 'key_rejected', reason: KEY_REJECTED_HOLD },
    });
    expect(readinessOf(null, creds())).toEqual({ sms: null, voice: null });
    expect(readinessOf(null, creds({ apiKey: '', keyRejected: true })).sms?.reason).toBe(NO_ACCOUNT_HOLD);
  });
});

describe('senderReadiness', () => {
  it('asks Telnyx again about a refused key, and goes on when it works now', async () => {
    const ok = { getCreds: vi.fn(async () => creds({ keyRejected: true })), recheckRejectedKey: vi.fn(async () => true) };
    expect(await senderReadiness(prisma, ok, 'org-1')).toEqual({ sms: null, voice: null });
    expect(ok.recheckRejectedKey).toHaveBeenCalledWith('org-1');

    const still = { getCreds: vi.fn(async () => creds({ keyRejected: true })), recheckRejectedKey: vi.fn(async () => false) };
    expect((await senderReadiness(prisma, still, 'org-1')).sms?.code).toBe('key_rejected');

    const fine = { getCreds: vi.fn(async () => creds()), recheckRejectedKey: vi.fn(async () => true) };
    await senderReadiness(prisma, fine, 'org-1');
    expect(fine.recheckRejectedKey).not.toHaveBeenCalled();
  });
});
