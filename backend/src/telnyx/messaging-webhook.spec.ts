import { afterEach, describe, expect, it, vi } from 'vitest';
import { MessagingWebhookService, webhookState } from './messaging-webhook.service';

const OURS = 'https://api.example.test/webhooks/telnyx/messaging';

/**
 * QA M-2: a number stays on the messaging profile it is already on, so that profile's webhook decides
 * whether replies and STOP reach this app. It is checked, said plainly, and never replaced unasked.
 */
describe('webhookState', () => {
  it('knows our address, with a trailing slash, a query string or other letter case', () => {
    for (const url of [OURS, `${OURS}/`, `${OURS}?v=2`, OURS.toUpperCase()]) expect(webhookState(url, OURS)).toBe('ours');
  });
  it('an empty address means replies go nowhere', () => {
    expect(webhookState('', OURS)).toBe('none');
    expect(webhookState(null, OURS)).toBe('none');
  });
  it('any other address is another system: another host, or another path on ours', () => {
    expect(webhookState('https://crm.other.test/hooks/sms', OURS)).toBe('elsewhere');
    expect(webhookState('https://api.example.test/webhooks/telnyx/voice', OURS)).toBe('elsewhere');
  });
  it('says nothing when this server has no public address to compare with', () => {
    expect(webhookState('https://crm.other.test/hooks/sms', '')).toBe('unknown');
  });
});

describe('MessagingWebhookService', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** Telnyx as a stub: one profile whose webhook the test sets, and a record of every change asked for. */
  const setup = (webhookUrl: string | null, publicUrl = 'https://api.example.test') => {
    const profile = { id: 'mp-1', name: 'Main line', webhook_url: webhookUrl };
    const patches: Record<string, unknown>[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'PATCH') {
          const body = JSON.parse(String(init.body));
          patches.push(body);
          profile.webhook_url = body.webhook_url;
        }
        return { ok: true, status: 200, json: async () => ({ data: profile }) } as unknown as Response;
      }),
    );
    const creds = {
      getCreds: async () => ({ apiKey: 'KEY-x', fromNumber: '+12895550100', messagingProfileId: 'mp-saved' }),
      numberMessaging: async () => ({ numberId: 'num-1', profileId: 'mp-1' }),
      listMessagingProfiles: async () => [
        { id: 'mp-1', name: 'Main line', webhookUrl: webhookUrl ?? '' },
        { id: 'mp-2', name: 'RealtyVA', webhookUrl: OURS },
      ],
    };
    const svc = new MessagingWebhookService(creds as never, { get: () => publicUrl } as never);
    return { svc, patches };
  };

  it('reports a profile that sends replies to another system, by host only', async () => {
    const { svc } = setup('https://crm.other.test/hooks/sms?token=secret');
    expect(await svc.check('org-1')).toEqual({ state: 'elsewhere', profileId: 'mp-1', profileName: 'Main line', expectedUrl: OURS, currentHost: 'crm.other.test' });
  });

  it('reports ours and none', async () => {
    expect((await setup(OURS).svc.check('org-1')).state).toBe('ours');
    expect((await setup(null).svc.check('org-1')).state).toBe('none');
  });

  it('cannot tell without a public address, and then changes nothing', async () => {
    const { svc, patches } = setup('https://crm.other.test/hooks/sms', '');
    expect((await svc.check('org-1')).state).toBe('unknown');
    await expect(svc.pointHere('org-1', true)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(patches).toEqual([]);
  });

  it("never replaces another system's address without the user's word", async () => {
    const { svc, patches } = setup('https://crm.other.test/hooks/sms');
    await expect(svc.pointHere('org-1', false)).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('crm.other.test') });
    expect(patches).toEqual([]);
  });

  it('replaces it once the user confirmed, and reads it back', async () => {
    const { svc, patches } = setup('https://crm.other.test/hooks/sms');
    expect((await svc.pointHere('org-1', true)).state).toBe('ours');
    expect(patches).toEqual([{ webhook_url: OURS, webhook_api_version: '2' }]);
  });

  it('fills in an empty address without asking: nothing is replaced', async () => {
    const { svc, patches } = setup(null);
    expect((await svc.pointHere('org-1', false)).state).toBe('ours');
    expect(patches).toHaveLength(1);
  });

  it('does nothing when replies already come here', async () => {
    const { svc, patches } = setup(OURS);
    await svc.pointHere('org-1', false);
    expect(patches).toEqual([]);
  });

  it('lists the profiles for the dropdown with where each sends replies, and the one the number is on', async () => {
    const { svc } = setup('https://crm.other.test/hooks/sms');
    expect(await svc.profiles('KEY-x', '+12895550100')).toEqual({
      profiles: [
        { id: 'mp-1', name: 'Main line', webhook: 'elsewhere' },
        { id: 'mp-2', name: 'RealtyVA', webhook: 'ours' },
      ],
      numberProfileId: 'mp-1',
    });
  });
});
