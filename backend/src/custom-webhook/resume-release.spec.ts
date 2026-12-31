import { CustomWebhookStatus } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { CustomWebhookService } from './custom-webhook.service';

/**
 * QA Q9: Resume releases the deliveries held while the webhook was paused. It always started the release,
 * but answered with the count from before it, so the page still said "1 delivery is waiting".
 */
describe('resuming a paused custom webhook', () => {
  function setup(releaseMs: number) {
    const order: string[] = [];
    const row = { id: 'wh-1', orgId: 'org-1', leadSourceId: 'src-1', status: CustomWebhookStatus.paused, activatedAt: new Date() };
    const prisma = {
      customWebhook: { updateMany: vi.fn(async () => ({ count: 1 })) },
      customWebhookDelivery: { count: vi.fn(async () => 1) },
    };
    const ingest = {
      releaseHeld: vi.fn(
        () =>
          new Promise<number>((resolve) =>
            setTimeout(() => {
              order.push('released');
              resolve(1);
            }, releaseMs),
          ),
      ),
    };
    const service = new CustomWebhookService(prisma as any, {} as any, { record: vi.fn(async () => undefined) } as any, { publish: vi.fn() } as any, ingest as any, { get: () => '' } as any);
    (service as any).owned = vi.fn(async () => row);
    (service as any).row = vi.fn(async () => row);
    vi.spyOn(service, 'get').mockImplementation(async () => {
      order.push('read back');
      return { id: 'wh-1' } as any;
    });
    return { service, ingest, order };
  }
  const who = { organizationId: 'org-1', userId: 'user-1' } as any;

  it('processes the held deliveries, and reads the webhook back only after they are done', async () => {
    const s = setup(20);
    const result = await s.service.resume(who, 'wh-1');
    expect(s.ingest.releaseHeld).toHaveBeenCalledWith('wh-1');
    expect(result.released).toBe(1);
    expect(s.order).toEqual(['released', 'read back']);
  });

  it('does not hang on a long backlog: it answers after a few seconds and the release goes on', async () => {
    vi.useFakeTimers();
    try {
      const s = setup(60_000);
      const answered = s.service.resume(who, 'wh-1');
      await vi.advanceTimersByTimeAsync(5_100);
      await expect(answered).resolves.toMatchObject({ released: 1 });
      expect(s.order).toEqual(['read back']);
    } finally {
      vi.useRealTimers();
    }
  });
});
