import { afterEach, describe, expect, it, vi } from 'vitest';
import { TelnyxCredentialsService } from './telnyx-credentials.service';

/** A refused key is asked about again now and then, so a Telnyx outage that answered 401 does not hold an office for good (F4). */
describe('TelnyxCredentialsService.recheckRejectedKey', () => {
  afterEach(() => vi.unstubAllGlobals());

  const make = (row: Record<string, unknown> | null, claimed = 1) => {
    const prisma = {
      integration: {
        findFirst: vi.fn(async () => row),
        updateMany: vi.fn(async (_a: any) => ({ count: claimed })),
      },
    };
    const service = new TelnyxCredentialsService(prisma as any, { open: () => 'KEY' } as any, {} as any);
    (service as any).fromRow = vi.fn(() => ({ apiKey: 'KEY', keyRejected: true }));
    return { service, prisma };
  };
  const refused = { id: 'int-1', orgId: 'org-1', lastErrorCode: 'TELNYX_KEY_REJECTED', lastErrorAt: new Date(Date.now() - 20 * 60_000) };

  it('clears the flag when Telnyx accepts the key again', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"data":{}}', { status: 200 })));
    const { service, prisma } = make(refused);
    expect(await service.recheckRejectedKey('org-1')).toBe(true);
    expect(prisma.integration.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({ data: { lastErrorCode: null, lastErrorAt: null } }));
  });

  it('keeps the flag while Telnyx still refuses it', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"errors":[{"code":"10009"}]}', { status: 401 })));
    const { service, prisma } = make(refused);
    expect(await service.recheckRejectedKey('org-1')).toBe(false);
    expect(prisma.integration.updateMany).toHaveBeenCalledOnce();
  });

  it('asks Telnyx at most once per 15 minutes: another runner already claimed the check', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { service } = make(refused, 0);
    expect(await service.recheckRejectedKey('org-1')).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does nothing for a key that was never refused', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { service, prisma } = make({ ...refused, lastErrorCode: null });
    expect(await service.recheckRejectedKey('org-1')).toBe(false);
    expect(prisma.integration.updateMany).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
});
