import { describe, expect, test, vi } from 'vitest';
import { LeadReviewService } from './lead-review.service';

/** Outreach scheduling off: approving releases each lead at once, as before batches. */
const OFF = { get: () => false };

const LEAD = {
  needsReview: true,
  reviewReasons: ['Budget: range was reversed (9 – 5); swapped'],
  automationPaused: true,
  dncStatus: false,
  normalizedPhone: '+14155550100' as string | null,
  phone: '+14155550100' as string | null,
};

/** The service with just enough Prisma to see what it writes; `releases` is what the guarded unpause answers. */
const setup = (lead: Partial<typeof LEAD> | null = {}, releases = true, contactCountries: string[] | null = null) => {
  const update = vi.fn().mockResolvedValue({});
  const queryRaw = vi.fn().mockResolvedValue(releases ? [{ id: 'lead-1' }] : []);
  const findFirst = vi.fn().mockResolvedValue(lead && { ...LEAD, ...lead });
  const organizationSetting = { findUnique: vi.fn().mockResolvedValue(contactCountries && { contactCountries }) };
  const tx = { lead: { findFirst, update }, organizationSetting, $queryRaw: queryRaw };
  const prisma = { $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)) };
  const audit = { record: vi.fn() };
  const state = { quietly: vi.fn() };
  const service = new LeadReviewService(prisma as never, audit as never, state as never, OFF as never);
  return { service, findFirst, update, audit, queryRaw, state, approve: () => service.approve('org-1', 'user-1', 'lead-1') };
};

describe('approving a lead held for review', () => {
  test('clears its reasons and lets outreach start', async () => {
    const s = setup();
    await expect(s.approve()).resolves.toEqual({ released: true, held: null });
    expect(s.update).toHaveBeenCalledWith({ where: { id: 'lead-1' }, data: { needsReview: false, reviewReasons: [] } });
    expect(s.audit.record.mock.calls[0][0]).toMatchObject({ action: 'lead.review_approved', entityId: 'lead-1' });
  });

  test('looks the lead up in the caller’s organization only', async () => {
    const s = setup(null);
    await expect(s.approve()).rejects.toThrow(/no longer exists/);
    expect(s.findFirst.mock.calls[0][0].where).toEqual({ id: 'lead-1', orgId: 'org-1' });
    expect(s.update).not.toHaveBeenCalled();
  });

  test('a lead not waiting for review is refused', async () => {
    const s = setup({ needsReview: false });
    await expect(s.approve()).rejects.toThrow(/not waiting for review/);
  });

  test('a do-not-contact lead is approved but held', async () => {
    await expect(setup({ dncStatus: true }, false).approve()).resolves.toEqual({ released: false, held: 'DO_NOT_CONTACT' });
  });

  test('a lead with no dialable phone is approved but held', async () => {
    await expect(setup({ normalizedPhone: null }, false).approve()).resolves.toEqual({ released: false, held: 'NO_DIALABLE_PHONE' });
  });

  test('a lead whose number is in a country the office does not contact is approved but stays paused, and says why', async () => {
    const s = setup({ phone: '+919876543210', normalizedPhone: '+919876543210' }, true, ['US', 'CA']);
    await expect(s.approve()).resolves.toEqual({ released: false, held: 'COUNTRY_NOT_CONTACTED' });
    expect(s.update).toHaveBeenCalledWith({ where: { id: 'lead-1' }, data: { needsReview: false, reviewReasons: [] } });
    expect(s.queryRaw).not.toHaveBeenCalled();
  });

  test('once the office contacts that country, approving it lets outreach start', async () => {
    const s = setup({ phone: '+919876543210', normalizedPhone: '+919876543210' }, true, ['US', 'CA', 'IN']);
    await expect(s.approve()).resolves.toEqual({ released: true, held: null });
  });

  test('a lead flagged mid-outreach was never held, so nothing is reported held', async () => {
    await expect(setup({ automationPaused: false }, false).approve()).resolves.toEqual({ released: false, held: null });
  });
});

describe('approving and saving without calling', () => {
  test('clears the review, releases nothing, and says it was saved (Leads → Saved only)', async () => {
    const s = setup();
    await expect(s.service.approve('org-1', 'user-1', 'lead-1', undefined, true)).resolves.toEqual({ released: false, saved: true, held: null });
    expect(s.update).toHaveBeenCalledWith({ where: { id: 'lead-1' }, data: { needsReview: false, reviewReasons: [] } });
    expect(s.queryRaw).not.toHaveBeenCalled();
    expect(s.audit.record.mock.calls[0][0].payload).toMatchObject({ released: false, savedWithoutCalling: true });
    expect(s.state.quietly.mock.calls[0][0].reason).toContain('saved only');
  });

  test('a lead in a country the office does not contact is saved too: the country is checked when someone starts it', async () => {
    const s = setup({ phone: '+919876543210', normalizedPhone: '+919876543210' });
    await expect(s.service.approve('org-1', 'user-1', 'lead-1', undefined, true)).resolves.toEqual({ released: false, saved: true, held: null });
  });

  test('a lead flagged mid-outreach keeps going: approving only clears the flag, nothing is saved', async () => {
    const s = setup({ automationPaused: false });
    await expect(s.service.approve('org-1', 'user-1', 'lead-1', undefined, true)).resolves.toEqual({ released: false, saved: false, held: null });
  });

  test('many at once, with scheduling off: a save is allowed and counted', async () => {
    const s = setup();
    await expect(s.service.approveMany('org-1', 'user-1', ['lead-1'], { mode: 'save' })).resolves.toEqual({ approved: 1, released: 0, saved: 1, held: {}, skipped: 0 });
    expect(s.queryRaw).not.toHaveBeenCalled();
  });
});

describe('approving many leads at once (All Leads → Needs review)', () => {
  test('approves each, counts releases and holds, and skips one no longer waiting', async () => {
    const leads: Record<string, Partial<typeof LEAD> | null> = {
      a: {},
      b: { normalizedPhone: null },
      c: { needsReview: false },
      d: null,
    };
    const update = vi.fn().mockResolvedValue({});
    let current = '';
    const findFirst = vi.fn(async ({ where }: { where: { id: string } }) => {
      current = where.id;
      const l = leads[where.id];
      return l && { ...LEAD, ...l };
    });
    // Only a lead with a phone is released by the guarded unpause.
    const queryRaw = vi.fn(async () => (leads[current]?.normalizedPhone === null ? [] : [{ id: current }]));
    const tx = { lead: { findFirst, update }, organizationSetting: { findUnique: vi.fn(async () => null) }, $queryRaw: queryRaw };
    const prisma = { $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)) };
    const service = new LeadReviewService(prisma as never, { record: vi.fn() } as never, { quietly: vi.fn() } as never, OFF as never);

    await expect(service.approveMany('org-1', 'user-1', ['a', 'b', 'c', 'd'])).resolves.toEqual({
      approved: 2,
      released: 1,
      held: { NO_DIALABLE_PHONE: 1 },
      skipped: 2,
    });
  });

  test('a real failure is not swallowed', async () => {
    const prisma = { $transaction: vi.fn(async () => Promise.reject(new Error('database down'))) };
    const service = new LeadReviewService(prisma as never, { record: vi.fn() } as never, { quietly: vi.fn() } as never, OFF as never);
    await expect(service.approveMany('org-1', 'user-1', ['a'])).rejects.toThrow(/database down/);
  });
});

describe('approving many with outreach scheduling on', () => {
  test('releasable leads are queued on one batch to be called, not released at once', async () => {
    const leads: Record<string, Partial<typeof LEAD>> = { a: {}, b: { normalizedPhone: null } };
    let current = '';
    const findFirst = vi.fn(async ({ where }: { where: { id: string } }) => {
      current = where.id;
      return { ...LEAD, ...leads[where.id] };
    });
    // The releasable check: only a lead with a phone. Nothing is unpaused here: the batch does that.
    const queryRaw = vi.fn(async () => (leads[current]?.normalizedPhone === null ? [] : [{ id: current }]));
    const batchCreate = vi.fn().mockResolvedValue({ id: 'batch-1' });
    const batchLeads = vi.fn().mockResolvedValue({ count: 1 });
    const tx = {
      lead: { findFirst, update: vi.fn() },
      organizationSetting: { findUnique: vi.fn(async () => null) },
      outreachBatch: { create: batchCreate },
      outreachBatchLead: { createMany: batchLeads },
      $queryRaw: queryRaw,
      $executeRaw: vi.fn(),
    };
    const prisma = { $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)), organizationSetting: { findUnique: vi.fn(async () => ({ timezone: 'America/Chicago' })) } };
    const ON = { get: () => true };
    const service = new LeadReviewService(prisma as never, { record: vi.fn() } as never, { quietly: vi.fn() } as never, ON as never);

    const result = await service.approveMany('org-1', 'user-1', ['a', 'b'], { mode: 'now' });
    expect(result).toMatchObject({ approved: 2, released: 1, held: { NO_DIALABLE_PHONE: 1 }, outreach: { batchId: 'batch-1', mode: 'now', queued: 1 } });
    expect(batchCreate.mock.calls[0][0].data).toMatchObject({ orgId: 'org-1', mode: 'now', total: 1, timezone: 'America/Chicago' });
    // Never the guarded unpause: every SQL call was the read-only releasable check.
    for (const call of queryRaw.mock.calls as unknown as [TemplateStringsArray][]) expect(call[0].join('')).not.toMatch(/UPDATE leads/);
  });

  test('a scheduled start is refused when the server has scheduling off', async () => {
    const service = new LeadReviewService({} as never, {} as never, {} as never, OFF as never);
    await expect(service.approveMany('org-1', 'user-1', ['a'], { mode: 'scheduled', date: '2030-01-01', time: '10:00', timeZone: 'UTC' })).rejects.toThrow(/Scheduling/);
  });
});

describe('approving a lead whose follow-up sequence was taken away', () => {
  const DELETED = 'Its follow-up sequence was deleted while it ran: an agent should decide what is next';
  /** The review as setup() builds it, with a follow-up service answering `back`. */
  const withFollowup = (lead: Partial<typeof LEAD>, back: unknown) => {
    const s = setup(lead, false);
    const followup = { rejoinAfterReview: vi.fn().mockResolvedValue(back) };
    const prisma = (s.service as any).prisma;
    const service = new LeadReviewService(prisma, s.audit as never, s.state as never, OFF as never, followup as never);
    return { ...s, followup, approve: () => service.approve('org-1', 'user-1', 'lead-1'), many: (ids: string[]) => service.approveMany('org-1', 'user-1', ids) };
  };

  test('goes back into the live sequence for its situation, said by name', async () => {
    const s = withFollowup({ automationPaused: false, reviewReasons: [DELETED] }, { sequenceName: 'No response 2' });
    await expect(s.approve()).resolves.toEqual({ released: false, held: null, rejoined: 'No response 2' });
    // Asked with the reasons it had, by the person who approved.
    expect(s.followup.rejoinAfterReview).toHaveBeenCalledWith('org-1', 'lead-1', [DELETED], 'user-1');
  });

  test('a paused lead goes back paused, and says so instead of "held"', async () => {
    const s = withFollowup({ automationPaused: true, reviewReasons: [DELETED] }, { sequenceName: 'No response 2' });
    await expect(s.approve()).resolves.toEqual({ released: false, held: null, rejoined: 'No response 2', rejoinedPaused: true });
  });

  test('no live sequence for its situation: approved, and told so', async () => {
    const s = withFollowup({ automationPaused: false, reviewReasons: [DELETED] }, { noSequence: true });
    await expect(s.approve()).resolves.toEqual({ released: false, held: null, noSequence: true });
  });

  test('another flag (or not in Follow-up): approving works as before', async () => {
    const s = withFollowup({ automationPaused: false }, null);
    await expect(s.approve()).resolves.toEqual({ released: false, held: null });
  });

  test('saving only never puts it back in a sequence', async () => {
    const s = withFollowup({ automationPaused: false, reviewReasons: [DELETED] }, { sequenceName: 'No response 2' });
    const service = new LeadReviewService((s.service as any).prisma, s.audit as never, s.state as never, OFF as never, s.followup as never);
    await service.approve('org-1', 'user-1', 'lead-1', undefined, true);
    expect(s.followup.rejoinAfterReview).not.toHaveBeenCalled();
  });

  test('a failure putting it back does not undo the approval: it is logged, and the lead shows in Not in a sequence', async () => {
    const s = withFollowup({ automationPaused: false, reviewReasons: [DELETED] }, null);
    s.followup.rejoinAfterReview.mockRejectedValue(new Error('database blip'));
    await expect(s.approve()).resolves.toEqual({ released: false, held: null });
  });

  test('many at once: counts who went back, paused, and who has no sequence', async () => {
    const s = withFollowup({ automationPaused: false, reviewReasons: [DELETED] }, null);
    s.followup.rejoinAfterReview
      .mockResolvedValueOnce({ sequenceName: 'No response 2' })
      .mockResolvedValueOnce({ noSequence: true });
    await expect(s.many(['a', 'b'])).resolves.toMatchObject({ approved: 2, released: 0, rejoined: 1, noSequence: 1 });
  });
});
