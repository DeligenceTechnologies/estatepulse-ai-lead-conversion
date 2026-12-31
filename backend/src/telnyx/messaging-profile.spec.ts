import { afterEach, describe, expect, it, vi } from 'vitest';
import { TelnyxCredentialsService } from './telnyx-credentials.service';

/**
 * M-2 / M-3: which messaging profile a connection texts through. Replies and STOPs go to the
 * profile's webhook, so a number is never moved without the user naming the profile, and a move
 * is only kept when Telnyx confirms it.
 */
const NUMBER = '+15125550100';

function setup(opts: { profiles: { id: string; name?: string }[]; onNumber?: string; patchStatus?: number; afterPatch?: string }) {
  let current = opts.onNumber ?? '';
  const writes: { path: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const path = url.replace(/^https:\/\/[^/]+\/v2/, '');
      if ((init.method ?? 'GET') === 'PATCH') {
        writes.push({ path, body: JSON.parse(init.body as string) });
        if ((opts.patchStatus ?? 200) !== 200) return new Response('{}', { status: opts.patchStatus });
        current = opts.afterPatch ?? (JSON.parse(init.body as string).messaging_profile_id as string);
        return new Response('{"data":{}}');
      }
      if (path.startsWith('/messaging_profiles')) return new Response(JSON.stringify({ data: opts.profiles }));
      if (path.startsWith('/phone_numbers?')) return new Response(JSON.stringify({ data: [{ id: 'num-9', messaging_profile_id: current || null }] }));
      return new Response('{"data":{}}');
    }),
  );
  const svc = new TelnyxCredentialsService({} as never, {} as never, {} as never);
  return { svc, writes };
}

afterEach(() => vi.unstubAllGlobals());

describe('resolveMessagingProfile', () => {
  it('keeps the profile the number already sits on, even when the account has others', async () => {
    const { svc } = setup({ profiles: [{ id: 'mp-a' }, { id: 'mp-b' }], onNumber: 'mp-b' });
    expect(await svc.resolveMessagingProfile('KEY', NUMBER)).toEqual({ id: 'mp-b', numberId: 'num-9', move: false });
  });

  it('uses the only profile when the number has none', async () => {
    const { svc } = setup({ profiles: [{ id: 'mp-a' }] });
    expect(await svc.resolveMessagingProfile('KEY', NUMBER)).toEqual({ id: 'mp-a', numberId: 'num-9', move: true });
  });

  it('asks the user to choose when the number has none and the account has several', async () => {
    const { svc } = setup({ profiles: [{ id: 'mp-a', name: 'Main' }, { id: 'mp-b', name: 'Test' }] });
    await expect(svc.resolveMessagingProfile('KEY', NUMBER)).rejects.toThrow(/has 2\. Open Advanced settings.*Main \(mp-a\), Test \(mp-b\)/);
  });

  it('refuses a profile ID that is not on the account', async () => {
    const { svc } = setup({ profiles: [{ id: 'mp-a' }], onNumber: 'mp-a' });
    await expect(svc.resolveMessagingProfile('KEY', NUMBER, 'mp-typo')).rejects.toThrow(/not on this Telnyx account/);
  });

  it('moves the number only when the user named another profile', async () => {
    const { svc } = setup({ profiles: [{ id: 'mp-a' }, { id: 'mp-b' }], onNumber: 'mp-a' });
    expect(await svc.resolveMessagingProfile('KEY', NUMBER, 'mp-b')).toEqual({ id: 'mp-b', numberId: 'num-9', move: true });
    expect(await svc.resolveMessagingProfile('KEY', NUMBER, 'mp-a')).toEqual({ id: 'mp-a', numberId: 'num-9', move: false });
  });

  it('a calls-only account (no profiles) connects without texting', async () => {
    const { svc } = setup({ profiles: [] });
    expect(await svc.resolveMessagingProfile('KEY', NUMBER)).toEqual({ id: '', numberId: 'num-9', move: false });
  });
});

describe('applyMessagingProfile', () => {
  it('moves the number and confirms with Telnyx', async () => {
    const { svc, writes } = setup({ profiles: [], onNumber: 'mp-a' });
    await svc.applyMessagingProfile('KEY', NUMBER, 'num-9', 'mp-b');
    expect(writes).toEqual([{ path: '/phone_numbers/num-9/messaging', body: { messaging_profile_id: 'mp-b' } }]);
  });

  it('fails when Telnyx refuses', async () => {
    const { svc } = setup({ profiles: [], onNumber: 'mp-a', patchStatus: 422 });
    await expect(svc.applyMessagingProfile('KEY', NUMBER, 'num-9', 'mp-b')).rejects.toThrow(/Telnyx refused the change \(422\).*Nothing was saved/);
  });

  it('fails when Telnyx accepted the request but the number is still elsewhere', async () => {
    const { svc } = setup({ profiles: [], onNumber: 'mp-a', afterPatch: 'mp-a' });
    await expect(svc.applyMessagingProfile('KEY', NUMBER, 'num-9', 'mp-b')).rejects.toThrow(/still shows the number on a different profile/);
  });
});
