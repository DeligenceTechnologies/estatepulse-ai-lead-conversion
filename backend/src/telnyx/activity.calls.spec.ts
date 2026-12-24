import { describe, expect, it, vi } from 'vitest';
import { ActivityService } from './activity.service';

/**
 * A call row moves one way only: dialing → live → over. Telnyx can deliver the
 * answered and hang-up webhooks out of order, or the same one twice; neither
 * may leave a call stuck live or overwrite how it ended.
 */
describe('ActivityService call row', () => {
  const CALL = { id: 'call-1', orgId: 'org-1', leadId: 'lead-1', status: 'ringing', disposition: null, endedAt: null };

  const make = (row: { status: string; started_at: Date | null; disposition: string | null } | null) => {
    const tx = {
      $queryRaw: vi.fn(async () => (row ? [row] : [])),
      $executeRaw: vi.fn(async () => 0),
      call: { update: vi.fn(async () => ({})), findFirst: vi.fn(async (_a?: any) => null as unknown), create: vi.fn(async (_a?: any) => ({})) },
      message: { findFirst: vi.fn(async (_a?: any) => null as unknown), create: vi.fn(async (_a?: any) => ({})) },
    };
    const prisma = {
      call: {
        findFirst: vi.fn(async () => CALL),
        updateMany: vi.fn(async () => ({ count: 1 })),
        create: vi.fn(async (_a?: any) => ({})),
        findUnique: vi.fn(async () => ({ disposition: row?.disposition ?? null, endedAt: row && row.status !== 'ringing' && row.status !== 'in_progress' ? new Date() : null })),
      },
      message: { create: vi.fn(async (_a?: any) => ({})) },
      lead: { updateMany: vi.fn(async () => ({ count: 1 })), findUnique: vi.fn(async () => ({ callbackAt: null })), update: vi.fn(async () => ({})) },
      $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const slots = { extend: vi.fn(async () => undefined), release: vi.fn(async () => undefined) };
    const state = { quietly: vi.fn(), move: vi.fn(async (..._a: unknown[]) => ({ moved: true, from: 'contacting' })) };
    const followup = { retryFailedCallSoon: vi.fn(async () => true) };
    const service = new ActivityService(prisma as any, {} as any, {} as any, {} as any, slots as any, { get: vi.fn() } as any, state as any, {} as any, {} as any, { get: vi.fn(async () => []) } as any, followup as any);
    const attach = vi.fn(async () => undefined);
    (service as any).attach = attach;
    (service as any).prepareAttach = vi.fn(async () => ({ apiKey: 'KEY', assistantId: 'a-1' }));
    return { service, prisma, tx, state, attach, followup };
  };

  it('an answered event goes live only from dialing, and attaches the assistant then', async () => {
    const s = make(null);
    await s.service.onCallAnswered('cc-1');
    expect(s.prisma.call.updateMany).toHaveBeenCalledWith({
      where: { id: 'call-1', status: { in: ['queued', 'ringing'] } },
      data: expect.objectContaining({ status: 'in_progress' }),
    });
    expect(s.attach).toHaveBeenCalledOnce();
  });

  it('an answered event that arrives after the hang-up, or twice, does nothing more', async () => {
    const s = make(null);
    s.prisma.call.updateMany.mockResolvedValue({ count: 0 });
    await s.service.onCallAnswered('cc-1');
    expect(s.attach).not.toHaveBeenCalled();
  });

  it('a hang-up closes a live call as completed, with its disposition and length in the same write', async () => {
    const s = make({ status: 'in_progress', started_at: new Date(Date.now() - 60_000), disposition: null });
    await s.service.onCallHangup('cc-1', { hangup_cause: 'normal_clearing' });
    expect(s.tx.call.update).toHaveBeenCalledWith({
      where: { id: 'call-1' },
      data: expect.objectContaining({ status: 'completed', disposition: 'connected', durationSeconds: 60, endedAt: expect.any(Date) }),
    });
    expect(s.state.move).toHaveBeenCalledWith('lead-1', 'engaged', expect.objectContaining({ callId: 'call-1' }));
  });

  it('a hang-up before any answer closes the call as not answered', async () => {
    const s = make({ status: 'ringing', started_at: null, disposition: null });
    await s.service.onCallHangup('cc-1', { hangup_cause: 'timeout' });
    expect(s.tx.call.update).toHaveBeenCalledWith({ where: { id: 'call-1' }, data: expect.objectContaining({ status: 'no_answer', disposition: 'no_answer' }) });
  });

  it('a sequence call the carrier dropped is retried in minutes, not when the next step comes due (S3)', async () => {
    const failed = make({ status: 'ringing', started_at: null, disposition: null });
    await failed.service.onCallHangup('cc-1', { hangup_cause: 'unspecified', sip_hangup_cause: '503' });
    expect(failed.tx.call.update).toHaveBeenCalledWith({ where: { id: 'call-1' }, data: expect.objectContaining({ disposition: 'failed' }) });
    expect(failed.followup.retryFailedCallSoon).toHaveBeenCalledWith('org-1', 'lead-1');

    const missed = make({ status: 'ringing', started_at: null, disposition: null });
    await missed.service.onCallHangup('cc-1', { hangup_cause: 'timeout' });
    expect(missed.followup.retryFailedCallSoon).not.toHaveBeenCalled();
  });

  it('says whether this hang-up was the one that ended the call, so what follows a call runs once', async () => {
    const first = make({ status: 'ringing', started_at: null, disposition: null });
    expect(await first.service.onCallHangup('cc-1', { hangup_cause: 'timeout' })).toBe(true);
    const again = make({ status: 'no_answer', started_at: null, disposition: 'no_answer' });
    expect(await again.service.onCallHangup('cc-1', { hangup_cause: 'timeout' })).toBe(false);
  });

  it("the inbox's retry of a hang-up whose first run saved the end and stopped part-way: what follows the end runs, the end is not written again", async () => {
    const s = make({ status: 'completed', started_at: new Date(Date.now() - 60_000), disposition: 'connected' });
    expect(await s.service.onCallHangup('cc-1', { hangup_cause: 'normal_clearing' }, { retry: true })).toBe(true);
    expect(s.tx.call.update).not.toHaveBeenCalled();
    // The talk's follow-through (the lead is engaged) runs; the call_ended line is not written twice.
    expect(s.state.move).toHaveBeenCalledWith('lead-1', 'engaged', expect.objectContaining({ callId: 'call-1' }));
    expect(s.state.quietly).not.toHaveBeenCalled();
  });

  it('a call is recorded once, even when its own webhook recorded it first (the controller adopts a call the worker had not written yet)', async () => {
    const s = make(null);
    await s.service.startCall('org-1', 'lead-1', 'cc-1');
    expect(s.tx.call.create).toHaveBeenCalledTimes(1);
    expect(s.tx.$executeRaw).toHaveBeenCalled();
    s.tx.call.findFirst.mockResolvedValue({ id: 'adopted' });
    await s.service.startCall('org-1', 'lead-1', 'cc-1');
    expect(s.tx.call.create).toHaveBeenCalledTimes(1);
  });

  it("a text we sent is recorded once per provider id: a receipt that came first, or a send Telnyx replayed for its key, leaves one row", async () => {
    const s = make(null);
    await s.service.recordSms('org-1', 'lead-1', 'Hi', true, 'msg-1');
    expect(s.tx.message.create).toHaveBeenCalledTimes(1);
    s.tx.message.findFirst.mockResolvedValue({ id: 'row-1' });
    await s.service.recordSms('org-1', 'lead-1', 'Hi', true, 'msg-1');
    expect(s.tx.message.create).toHaveBeenCalledTimes(1);
    // A failed send has no provider id: always its own row.
    await s.service.recordSms('org-1', 'lead-1', 'Hi', false, 'Telnyx down');
    expect(s.prisma.message.create).toHaveBeenCalledWith({ data: expect.objectContaining({ deliveryStatus: 'failed', providerMessageId: null }) });
  });

  it('the same hang-up again leaves the call as it ended: no second write, no second event', async () => {
    const s = make({ status: 'completed', started_at: new Date(Date.now() - 60_000), disposition: 'connected' });
    await s.service.onCallHangup('cc-1', { hangup_cause: 'normal_clearing' });
    expect(s.tx.call.update).not.toHaveBeenCalled();
    expect(s.state.quietly).not.toHaveBeenCalled();
    expect(s.state.move).not.toHaveBeenCalled();
  });
});
