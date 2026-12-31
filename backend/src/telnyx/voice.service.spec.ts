import { afterEach, describe, expect, it, vi } from 'vitest';
import { telnyx } from './telnyx-api';
import { VoiceService } from './voice.service';

vi.mock('./telnyx-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./telnyx-api')>()),
  telnyx: vi.fn(async () => ({ data: { call_control_id: 'cc-1' } })),
}));

const prisma = { organizationSetting: { findUnique: vi.fn(async () => null) } };

/** The assistant starts from our call.answered webhook, so a call is never dialed while Telnyx cannot reach us. */
describe('VoiceService webhook reachability', () => {
  afterEach(() => vi.unstubAllGlobals());

  const make = (publicUrl: string) => {
    vi.mocked(telnyx).mockClear();
    const creds = {
      getCreds: vi.fn(async () => ({ apiKey: 'KEY', fromNumber: '+17427245092' })),
      ensureConnectionId: vi.fn(async () => 'conn-1'),
      keyAccepted: vi.fn(async () => undefined),
      keyRejected: vi.fn(async () => undefined),
    };
    const voicemail = { settings: vi.fn(async () => ({ detect: false, enabled: true, message: 'hi' })) };
    return new VoiceService(creds as any, { get: vi.fn(() => publicUrl) } as any, voicemail as any, prisma as any);
  };
  const dial = (voice: VoiceService) => voice.placeCall('org-1', '+12895550100', { leadId: 'lead-1', orgId: 'org-1' });

  it('dials once the public health route answers, and reuses that answer', async () => {
    const fetch = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const voice = make('https://api.example.com/');
    await dial(voice);
    await dial(voice);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith('https://api.example.com/health', expect.anything());
    expect(telnyx).toHaveBeenCalledTimes(2);
  });

  it('never dials a premium-rate number or a country the office does not call, before anything else', async () => {
    const fetch = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const voice = make('https://api.example.com');
    // The office picked its countries (every country is called until it does).
    prisma.organizationSetting.findUnique.mockResolvedValue({ contactCountries: ['US', 'CA'] } as never);
    await expect(voice.placeCall('org-1', '+19005550188', {})).rejects.toThrow(/premium-rate/);
    await expect(voice.placeCall('org-1', '+919876543210', {})).rejects.toThrow(/India/);
    prisma.organizationSetting.findUnique.mockResolvedValue(null as never);
    expect(fetch).not.toHaveBeenCalled();
    expect(telnyx).not.toHaveBeenCalled();
  });

  it("rings an agent abroad, but never an agent's premium-rate number", async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    const voice = make('https://api.example.com');
    await voice.dialAgent('org-1', '+919876543210', { xfer: 'a-1' }, 20);
    expect(telnyx).toHaveBeenCalledTimes(1);
    await expect(voice.dialAgent('org-1', '+19005550188', { xfer: 'a-2' }, 20)).rejects.toThrow(/^The agent's phone: This is a premium-rate number/);
    expect(telnyx).toHaveBeenCalledTimes(1);
  });

  it('does not dial when the tunnel is down or the URL is not set', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 530 })));
    await expect(dial(make('https://dead.trycloudflare.com'))).rejects.toThrow(/^Webhook unreachable: .*530/);
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('fetch failed'))));
    await expect(dial(make('https://dead.trycloudflare.com'))).rejects.toThrow(/^Webhook unreachable: .*fetch failed/);
    await expect(dial(make(''))).rejects.toThrow(/^Webhook unreachable: PUBLIC_API_URL is not set/);
    expect(telnyx).not.toHaveBeenCalled();
  });
});
