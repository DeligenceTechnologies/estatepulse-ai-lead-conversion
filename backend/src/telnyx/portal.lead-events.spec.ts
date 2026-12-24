import { describe, expect, it, vi } from 'vitest';
import { PortalLeadsController } from './portal.controller';
import { shownPayload } from '@/lead/lead-event-rows';

const AUTH = { organizationId: 'org-1', userId: 'user-1', role: 'owner', permissions: [] } as any;
const LEAD = '0193e000-0000-7000-8000-000000000001';

/** A lead's History tab: what it reads from GET /leads/:id/events, and nothing more. */
describe('GET /leads/:id/events', () => {
  const at = new Date('2026-12-18T10:00:00Z');
  const row = (type: string, payload: unknown) => ({
    id: `ev-${type}`,
    type,
    fromStatus: null,
    toStatus: null,
    reason: 'why',
    channel: 'sms',
    source: 'followup',
    actorType: 'system',
    actorId: null,
    callId: null,
    payload,
    createdAt: at,
  });

  const controller = (rows: unknown[]) => {
    const prisma = {
      lead: { findFirst: vi.fn(async () => ({ id: LEAD })) },
      leadEvent: { findMany: vi.fn(async () => rows) },
      sequence: { findMany: vi.fn(async () => [{ id: 'seq-1', name: 'No-answer follow-up' }]) },
    };
    return { c: new PortalLeadsController(prisma as any, {} as any, {} as any, {} as any), prisma };
  };

  it("names each event's sequence, looked up in the office's own sequences only", async () => {
    const { c, prisma } = controller([row('step_sent', { sequenceId: 'seq-1', step: 2 }), row('call_ended', { disposition: 'no_answer' })]);
    const { events } = await c.events(AUTH, LEAD);
    expect(events.map((e) => e.sequenceName)).toEqual(['No-answer follow-up', null]);
    expect(prisma.sequence.findMany).toHaveBeenCalledWith({ where: { orgId: 'org-1', id: { in: ['seq-1'] } }, select: { id: true, name: true } });
  });

  it('keeps provider ids, idempotency keys and SIP codes on the server', async () => {
    const { c } = controller([
      row('step_sent', {
        enrollmentId: 'enr-1',
        sequenceId: 'seq-1',
        sequenceVersion: 3,
        step: 2,
        attempt: 0,
        idempotencyKey: 'followup:enr-1:step-a:0',
        providerRef: 'telnyx-msg-123',
        condition: { kind: 'noReply', met: true, lastCall: null, replied: false },
      }),
      row('call_ended', { disposition: 'busy', durationSeconds: 0, sip: '486', answeredBy: 'human' }),
    ]);
    const { events } = await c.events(AUTH, LEAD);
    expect(events[0].payload).toEqual({ step: 2, attempt: 0, condition: { kind: 'noReply', met: true, lastCall: null, replied: false } });
    expect(events[1].payload).toEqual({ disposition: 'busy', durationSeconds: 0 });
  });

  it('a lead the user cannot see is not found', async () => {
    const { c, prisma } = controller([]);
    prisma.lead.findFirst.mockResolvedValue(null as any);
    await expect(c.events(AUTH, LEAD)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('a payload that is not an object shows as none', () => {
    expect(shownPayload(null)).toBeNull();
    expect(shownPayload(['x'])).toBeNull();
    expect(shownPayload('text')).toBeNull();
  });
});
