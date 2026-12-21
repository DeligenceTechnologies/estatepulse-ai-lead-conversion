import { describe, expect, it, vi } from 'vitest';
import { INBOX_MAX_ATTEMPTS, WebhookInboxService, type InboxEvent } from './webhook-inbox.service';

const EVENT: InboxEvent = { provider: 'telnyx', eventId: 'evt-1', eventType: 'message.received', orgId: 'org-1', payload: { id: 'msg-1', text: 'STOP' } };

function setup(stored: 'new' | 'repeat' | 'down' = 'new', due: any[] = []) {
  const prisma = {
    webhookEvent: {
      createMany: vi.fn(async () => {
        if (stored === 'down') throw new Error('connection refused');
        return { count: stored === 'new' ? 1 : 0 };
      }),
      update: vi.fn(async () => ({})),
      updateMany: vi.fn(async () => ({ count: 0 })),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
    $queryRaw: vi.fn(async () => due),
  };
  const inbox = new WebhookInboxService(prisma as any);
  const marks = () => prisma.webhookEvent.update.mock.calls.map((c: any[]) => c[0].data);
  return { inbox, prisma, marks };
}

describe('webhook inbox', () => {
  it('stores a new event, acts on it, and marks it done', async () => {
    const s = setup();
    const handler = vi.fn(async () => undefined);
    expect(await s.inbox.run(EVENT, handler)).toBe('processed');
    expect(handler).toHaveBeenCalledWith(EVENT);
    expect(s.prisma.webhookEvent.createMany).toHaveBeenCalledWith(
      expect.objectContaining({ skipDuplicates: true, data: [expect.objectContaining({ provider: 'telnyx', eventId: 'evt-1', eventType: 'message.received' })] }),
    );
    expect(s.marks()).toEqual([expect.objectContaining({ status: 'processed', processedAt: expect.any(Date), lastError: null })]);
  });

  it('drops the same event delivered again, without acting on it', async () => {
    const s = setup('repeat');
    const handler = vi.fn(async () => undefined);
    expect(await s.inbox.run(EVENT, handler)).toBe('duplicate');
    expect(handler).not.toHaveBeenCalled();
    expect(s.prisma.webhookEvent.update).not.toHaveBeenCalled();
  });

  it('keeps a failed event, with why, for the sweep to try again later (never dropped in silence)', async () => {
    const s = setup();
    expect(await s.inbox.run(EVENT, async () => Promise.reject(new Error('db timeout')))).toBe('failed');
    expect(s.marks()).toEqual([expect.objectContaining({ status: 'failed', lastError: 'db timeout', attempts: { increment: 1 }, nextAttemptAt: expect.any(Date) })]);
  });

  it('still acts on the event when the inbox cannot store it', async () => {
    const s = setup('down');
    const handler = vi.fn(async () => undefined);
    expect(await s.inbox.run(EVENT, handler)).toBe('processed');
    expect(handler).toHaveBeenCalled();
  });

  it('the sweep runs what was not acted on with the handler registered for its provider', async () => {
    const s = setup('new', [{ provider: 'telnyx', event_id: 'evt-2', event_type: 'call.hangup', organization_id: 'org-1', payload: { call_control_id: 'c-1' }, attempts: 1 }]);
    const handler = vi.fn(async () => undefined);
    s.inbox.register('telnyx', handler);
    expect(await s.inbox.sweep()).toBe(1);
    // Marked as a retry: the handler finishes work an earlier run may have started (a stored text, a saved call end).
    expect(handler).toHaveBeenCalledWith({ provider: 'telnyx', eventId: 'evt-2', eventType: 'call.hangup', orgId: 'org-1', payload: { call_control_id: 'c-1' }, retry: true });
    expect(s.marks()).toEqual([expect.objectContaining({ status: 'processed' })]);
    // The claim takes only what is due, a few at a time, never a row another server holds.
    const sql = (s.prisma.$queryRaw.mock.calls[0] as any)[0].join('?');
    expect(sql).toContain('FOR UPDATE SKIP LOCKED');
    expect(sql).toContain('next_attempt_at <=');
    expect(sql).toContain('attempts = w.attempts + 1');
  });

  it('accept stores without acting (the controller answers Telnyx in between); process then acts and marks it done', async () => {
    const s = setup('new');
    const handler = vi.fn(async () => undefined);
    expect(await s.inbox.accept(EVENT)).toBe('stored');
    expect(handler).not.toHaveBeenCalled();
    expect(await s.inbox.process(EVENT, handler, 'stored')).toBe('processed');
    expect(handler).toHaveBeenCalledWith(EVENT);
    expect(s.marks()).toEqual([expect.objectContaining({ status: 'processed' })]);
    expect(await setup('repeat').inbox.accept(EVENT)).toBe('duplicate');
    expect(await setup('down').inbox.accept(EVENT)).toBe('unstored');
  });

  it('after the last try a failing event is kept as dead for a person, not tried forever', async () => {
    const s = setup('new', [{ provider: 'telnyx', event_id: 'evt-3', event_type: 'message.received', organization_id: 'org-1', payload: {}, attempts: INBOX_MAX_ATTEMPTS }]);
    s.inbox.register('telnyx', async () => Promise.reject(new Error('still broken')));
    await s.inbox.sweep();
    expect(s.marks()).toEqual([expect.objectContaining({ status: 'dead', lastError: 'still broken' })]);
    // A try the sweep made was counted when it claimed the row: not counted twice.
    expect(s.marks()[0]).not.toHaveProperty('attempts');
  });

  it('a server with no handlers claims nothing; one with handlers claims only their providers', async () => {
    const none = setup();
    expect(await none.inbox.sweep()).toBe(0);
    expect(none.prisma.$queryRaw).not.toHaveBeenCalled();

    const s = setup();
    s.inbox.register('telnyx', async () => undefined);
    await s.inbox.sweep();
    const [strings, ...values] = s.prisma.$queryRaw.mock.calls[0] as any[];
    expect(strings.join('?')).toContain('provider = ANY(');
    expect(values).toContainEqual(['telnyx']);
  });

  it('deletes events acted on a week ago and dead ones after a month', async () => {
    const s = setup();
    s.inbox.register('telnyx', async () => undefined);
    const now = new Date('2026-12-18T00:00:00Z');
    await s.inbox.sweep(now);
    const where = (s.prisma.webhookEvent.deleteMany.mock.calls[0] as any)[0].where;
    expect(where.OR).toEqual([
      { status: 'processed', receivedAt: { lt: new Date('2026-12-11T00:00:00Z') } },
      { status: 'dead', receivedAt: { lt: new Date('2026-11-18T00:00:00Z') } },
    ]);
  });
});
