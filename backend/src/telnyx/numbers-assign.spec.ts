import { afterEach, describe, expect, it, vi } from 'vitest';
import { NumbersService, saidByTelnyx } from './numbers.service';

/**
 * Connecting a number: Telnyx takes the call routing on the number and the texting profile on its
 * messaging settings, as two requests. Sent as one, it refuses both (422, 10027).
 */
const creds = { apiKey: 'KEY', assistantId: null, connectionId: 'conn-1', messagingProfileId: 'mp-1', fromNumber: '' };
const REFUSED = JSON.stringify({ errors: [{ code: '40305', title: 'Invalid messaging profile', detail: 'This number cannot be used for messaging, please check the documentation at: https://developers.telnyx.com/x' }] });

function setup(messagingStatus = 200, onNumber = '') {
  const calls: { method: string; path: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const path = url.replace(/^https:\/\/[^/]+\/v2/, '');
      calls.push({ method: init.method ?? 'GET', path, body: init.body ? JSON.parse(init.body as string) : null });
      if (path.startsWith('/phone_numbers?')) return new Response(JSON.stringify({ data: [{ id: 'num-9', phone_number: '+15125550100' }] }));
      if (path.endsWith('/messaging') && messagingStatus !== 200) return new Response(REFUSED, { status: messagingStatus });
      return new Response('{"data":{}}');
    }),
  );
  const saveCreds = vi.fn(async () => undefined);
  const numberMessaging = async () => ({ numberId: 'num-9', profileId: onNumber });
  const svc = new NumbersService({ getCreds: async () => creds, saveCreds, numberMessaging, assertNumberFree: async () => undefined } as never);
  return { svc, calls, saveCreds };
}

afterEach(() => vi.unstubAllGlobals());

describe('assignNumber', () => {
  it('sets the call routing on the number and the texting profile on its messaging settings', async () => {
    const s = setup();
    const out = await s.svc.assignNumber('org-1', '+15125550100');
    const writes = s.calls.filter((c) => c.method === 'PATCH');
    expect(writes).toEqual([
      { method: 'PATCH', path: '/phone_numbers/num-9', body: { connection_id: 'conn-1' } },
      { method: 'PATCH', path: '/phone_numbers/num-9/messaging', body: { messaging_profile_id: 'mp-1' } },
    ]);
    expect(out).toMatchObject({ phone_number: '+15125550100', routedTo: 'connection', textingWarning: null });
    expect(s.saveCreds).toHaveBeenCalledWith('org-1', { fromNumber: '+15125550100' });
  });

  it('a number that cannot text is still connected for calls, and says so', async () => {
    const s = setup(422);
    const out = await s.svc.assignNumber('org-1', '+15125550100');
    expect(s.saveCreds).toHaveBeenCalledOnce();
    expect(out.textingWarning).toBe(
      '+15125550100 is connected for calls, but texting could not be set up on it. Telnyx said: Invalid messaging profile — This number cannot be used for messaging (40305). Check that this number can send SMS in your Telnyx account, then connect it again.',
    );
  });
});

describe('assignNumber never moves a number off its own messaging profile (M-2)', () => {
  it('leaves the number where it is and makes the connection follow it', async () => {
    const s = setup(200, 'mp-other');
    const out = await s.svc.assignNumber('org-1', '+15125550100');
    expect(s.calls.filter((c) => c.path.endsWith('/messaging'))).toEqual([]);
    expect(s.saveCreds).toHaveBeenCalledWith('org-1', { fromNumber: '+15125550100', messagingProfileId: 'mp-other' });
    expect(out.textingWarning).toBeNull();
  });
});

describe('saidByTelnyx', () => {
  it('keeps what Telnyx said and drops the request line and the documentation link', () => {
    const e = new Error('Telnyx PATCH /phone_numbers/3075 failed 422: Unprocessable Entity — The field messaging_profile_id is not reachable here, please check the documentation at: https://developers.telnyx.com/docs/x. (10027)');
    expect(saidByTelnyx(e)).toBe('Telnyx said: Unprocessable Entity — The field messaging_profile_id is not reachable here (10027).');
    expect(saidByTelnyx(new Error('Telnyx unreachable: timeout'))).toBe('Telnyx could not be reached.');
  });
});
