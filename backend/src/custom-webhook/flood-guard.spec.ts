import { CustomWebhookStatus } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { LIVE_DELIVERIES_PER_HOUR } from './constants';
import { CustomWebhookIngestService } from './custom-webhook-ingest.service';
import { createSchema } from './schemas';

const TOKEN = `cwh_${'A'.repeat(43)}`;

function setup(recentDeliveries: number, status: CustomWebhookStatus = CustomWebhookStatus.active) {
  const webhook = {
    id: 'wh-1',
    orgId: 'org-1',
    leadSourceId: 'src-1',
    status,
    auth: { mode: 'none' },
    deliveryIdHeader: null,
    leadSource: { id: 'src-1', name: 'Website form', archivedAt: null },
  };
  const prisma = {
    customWebhook: {
      findUnique: vi.fn(async () => webhook),
      update: vi.fn(async () => webhook),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    customWebhookDelivery: {
      count: vi.fn(async ({ where }: any) => (where.status === 'held' ? 0 : recentDeliveries)),
      createManyAndReturn: vi.fn(async () => [{ id: 'd-1' }]),
    },
  };
  const alerts = { webhookAutoPaused: vi.fn() };
  const events = { publish: vi.fn() };
  const service = new CustomWebhookIngestService(prisma as any, {} as any, events as any, {} as any, alerts as any);
  const processLive = vi.spyOn(service as any, 'processLive').mockResolvedValue({ kind: 'processed', deliveryId: 'd-1', outcome: 'created' });
  const receive = () => service.receive({ token: TOKEN, rawBody: Buffer.from('{"email":"a@b.co"}'), body: { email: 'a@b.co' }, headers: {} });
  return { prisma, alerts, processLive, receive };
}

describe('a custom webhook that floods', () => {
  it('makes leads as usual under the hourly cap', async () => {
    const s = setup(LIVE_DELIVERIES_PER_HOUR - 1);
    expect(await s.receive()).toMatchObject({ kind: 'processed' });
    expect(s.prisma.customWebhook.updateMany).not.toHaveBeenCalled();
    expect(s.alerts.webhookAutoPaused).not.toHaveBeenCalled();
  });

  it('pauses itself at the cap, holds the delivery and alerts the owners once', async () => {
    const s = setup(LIVE_DELIVERIES_PER_HOUR);
    expect(await s.receive()).toEqual({ kind: 'held', deliveryId: 'd-1', reason: 'paused' });
    expect(s.processLive).not.toHaveBeenCalled();
    expect(s.prisma.customWebhook.updateMany).toHaveBeenCalledWith({
      where: { id: 'wh-1', status: CustomWebhookStatus.active },
      data: { status: CustomWebhookStatus.paused },
    });
    expect(s.alerts.webhookAutoPaused).toHaveBeenCalledWith(expect.objectContaining({ webhookId: 'wh-1', webhookName: 'Website form' }));

    // A request that lost the race to pause it still holds, but sends no second alert.
    s.prisma.customWebhook.updateMany.mockResolvedValueOnce({ count: 0 });
    s.alerts.webhookAutoPaused.mockClear();
    expect(await s.receive()).toMatchObject({ kind: 'held', reason: 'paused' });
    expect(s.alerts.webhookAutoPaused).not.toHaveBeenCalled();
  });

  it('does not count while the webhook is being set up', async () => {
    const s = setup(10_000, CustomWebhookStatus.listening);
    expect(await s.receive()).toMatchObject({ kind: 'held', reason: 'awaiting_mapping' });
    expect(s.prisma.customWebhook.updateMany).not.toHaveBeenCalled();
  });
});

describe('a new custom webhook', () => {
  it('asks for a secret in a header unless told otherwise', () => {
    expect(createSchema.parse({ name: 'Website form' }).auth).toEqual({ mode: 'header_secret', headerName: 'x-webhook-secret' });
    expect(createSchema.parse({ name: 'Quick test', auth: { mode: 'none' } }).auth).toEqual({ mode: 'none' });
  });
});
