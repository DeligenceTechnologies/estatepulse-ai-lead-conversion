import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CALLBACK_UNSCHEDULED_REVIEW, NO_SEQUENCE_REVIEW, situationTriggers } from '@/followup/followup.service';
import { CONSENT_POLICY_REVIEW } from '@/lead/consent';
import { LeadStateService } from '@/lead/lead-state.service';
import { EngineService, endedWhy, NO_SENDER_HOLD, SENDER_RECHECK_MS, ZONE_HELD_REVIEW, remainingSteps } from './engine.service';
import { OptedOutError } from './sms.service';
import { NO_ASSISTANT_HOLD } from './sender-readiness';
import type { Strategy, StrategyStep } from './strategy-store.service';

const ORG = 'org-1';
const LEAD = 'lead-1';
const MIN = 60_000;

const sms = (id: string, minutes: number, message = `text ${id}`): StrategyStep => ({ id, channel: 'sms', after: { value: minutes, unit: 'minutes' }, message });
const voice = (id: string, minutes: number): StrategyStep => ({ id, channel: 'voice', after: { value: minutes, unit: 'minutes' } });

/** The strategy from the screenshot: SMS at once, a call 5 min later, an SMS 5 min after that. */
const SCREENSHOT: StrategyStep[] = [sms('s1', 0), voice('s2', 5), sms('s3', 5, 'just tried you with a call')];

interface CallRow {
  status: string;
  durationSeconds: number | null;
  extractedIntel: unknown;
  createdAt: Date;
  disposition?: string | null;
  endedAt?: Date | null;
}

function setup(steps: StrategyStep[] = SCREENSHOT, guardrails: Record<string, unknown> = {}) {
  // timezone UTC: the lead's clock is the test clock, so the contact window never gets in the way of the step timing under test.
  const lead = { id: LEAD, orgId: ORG, firstName: 'Ana', phone: '+12895550100', normalizedPhone: null as string | null, timezone: 'UTC' as string | null, status: 'new', dncStatus: false, consentStatus: 'granted', automationPaused: false, reviewReasons: [] as string[] };
  const calls: CallRow[] = [];
  const texts: { direction: 'inbound' | 'outbound'; createdAt: Date }[] = [];
  const since = (where: { createdAt?: { gte: Date } }) => calls.filter((c) => !where.createdAt || c.createdAt >= where.createdAt.gte);
  const prisma = {
    lead: {
      findFirst: vi.fn(async () => ({ ...lead })),
      findUnique: vi.fn(async () => ({ ...lead })),
      update: vi.fn(async () => ({})),
      // Applies a status move to the lead, as the database would.
      updateMany: vi.fn(async ({ data }: any) => {
        if (data?.status) lead.status = data.status;
        return { count: 1 };
      }),
    },
    leadEvent: { create: vi.fn(async () => ({})) },
    call: {
      count: vi.fn(async ({ where }: any) => since(where).length),
      findFirst: vi.fn(async ({ where }: any) => since(where).at(-1) ?? null),
    },
    message: {
      count: vi.fn(async () => 0),
      // Texts of the lead's chat, newest last; inbound ones are the lead's.
      findFirst: vi.fn(async ({ where }: any) => {
        const rows = texts.filter((t) => (!where.direction || t.direction === where.direction) && t.createdAt >= (where.createdAt?.gte ?? new Date(0)));
        const last = rows.at(-1);
        return last ? { id: 'msg', createdAt: last.createdAt } : null;
      }),
    },
    organization: { findUnique: vi.fn(async () => ({ name: 'Acme Realty', settings: { timezone: 'UTC' } })) },
    organizationSetting: { findUnique: vi.fn(async () => null as { contactCountries: string[] } | null) },
    calendarMeeting: { count: vi.fn(async () => 0) },
    $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(prisma)),
  };
  const strategy: Strategy = { name: 'Test', guardrails: { respectQuietHours: false, ...guardrails }, steps };
  const strategies = { getStrategy: vi.fn(async () => strategy) };
  const smsService = { sendSms: vi.fn(async (_org: string, _to: string, text: string) => ({ id: 'msg-1', text })) };
  const queue = { enqueue: vi.fn(async () => 'job-1') };
  const activity = { recordSms: vi.fn(), recordCallFailed: vi.fn(), exitStrategy: vi.fn(), markInvalid: vi.fn(async () => undefined), leadVariables: vi.fn(async () => ({ firstName: 'Ana' })) };
  const followup = {
    sequenceForTrigger: vi.fn(async () => undefined),
    enroll: vi.fn(),
    stopForLead: vi.fn(),
    stopForConversation: vi.fn(async (..._args: unknown[]): Promise<{ sequenceId: string; currentStep: number }[]> => []),
    liveEnrollment: vi.fn(async (..._args: unknown[]): Promise<{ id: string; sequenceId: string; currentStep: number; sequence: { code: string } } | null> => null),
    stopLive: vi.fn(async (..._args: unknown[]) => [] as { sequenceId: string; currentStep: number }[]),
    contactSlot: vi.fn(async (..._args: unknown[]) => ({ at: new Date(Date.now()), reason: null as string | null })),
    flagForPerson: vi.fn(async (..._args: unknown[]) => undefined),
    flagIfNothingRuns: vi.fn(async (..._args: unknown[]) => false),
    // As the service does: the lead's situations in order, each looked up with sequenceForTrigger.
    sequenceCodeFor: vi.fn(async (org: string, lead: { followUpReason: any; temperature: string | null }) => {
      for (const t of situationTriggers(lead)) {
        const code = await (followup.sequenceForTrigger as any)(org, t);
        if (code) return code;
      }
      return undefined;
    }),
  };
  const state = new LeadStateService(prisma as any);
  const conversations = { appendOurMessage: vi.fn(async () => undefined) };
  const optOuts = { optOut: vi.fn(async () => [LEAD]) };
  // An organization that can send: a Telnyx key and a from-number. Tests of the wait override it.
  const creds = { getCreds: vi.fn(async (): Promise<{ apiKey: string; fromNumber: string; assistantId?: string } | null> => ({ apiKey: 'KEY', fromNumber: '+14155550123', assistantId: 'assistant-1' })) };
  const slack = { leadHot: vi.fn(), meetingBooked: vi.fn(), meetingCanceled: vi.fn() };
  const engine = new EngineService(prisma as any, strategies as any, smsService as any, queue as any, activity as any, followup as any, state, conversations as any, optOuts as any, creds as any, slack as any);
  const text = (direction: 'inbound' | 'outbound') => texts.push({ direction, createdAt: new Date() });
  const dial = (status: string, durationSeconds: number | null = null, disposition?: string) => {
    const ended = !['ringing', 'in_progress', 'queued'].includes(status);
    const row: CallRow = { status, durationSeconds, extractedIntel: null, createdAt: new Date(), disposition: disposition ?? null, endedAt: ended ? new Date() : null };
    calls.push(row);
    return row;
  };
  return { engine, lead, prisma, creds, conversations, text, smsService, queue, activity, followup, optOuts, dial, texts: () => smsService.sendSms.mock.calls.map((c: unknown[]) => c[2]) };
}

describe('remainingSteps', () => {
  const none = new Set<string>();

  it('matches the steps the strategy logged as run, by id, and is due at the sum of the waits up to the next one', () => {
    const start = 1_000_000;
    expect(remainingSteps(SCREENSHOT, { stepIds: none, calls: 0, texts: 0 }, start)).toEqual({ remaining: SCREENSHOT, dueAt: start });
    expect(remainingSteps(SCREENSHOT, { stepIds: new Set(['s1']), calls: 0, texts: 0 }, start)).toEqual({ remaining: SCREENSHOT.slice(1), dueAt: start + 5 * MIN });
    // A chat with the AI leaves many outbound texts on record; the log still knows s3 has not run.
    expect(remainingSteps(SCREENSHOT, { stepIds: new Set(['s1', 's2']), calls: 1, texts: 6 }, start)).toEqual({
      remaining: SCREENSHOT.slice(2),
      dueAt: start + 10 * MIN,
    });
  });

  it('falls back to counting calls and texts for a lead from before the log', () => {
    const start = 1_000_000;
    expect(remainingSteps(SCREENSHOT, { stepIds: none, calls: 0, texts: 1 }, start)).toEqual({ remaining: SCREENSHOT.slice(1), dueAt: start + 5 * MIN });
    expect(remainingSteps(SCREENSHOT, { stepIds: none, calls: 1, texts: 2 }, start).remaining).toEqual([]);
  });
});

describe('EngineService strategy', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-26T10:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it("holds every step while the lead's time zone cannot be told, logs it once, and goes on the hour after an agent sets it", async () => {
    const s = setup();
    // A toll-free number and no provided zone: nothing may go out until someone says where the lead is.
    s.prisma.lead.findUnique.mockResolvedValue({ ...s.lead, timezone: null, normalizedPhone: '+18005550100' });
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.texts()).toEqual([]);
    const held = (s.prisma.leadEvent.create.mock.calls as any[]).filter((c) => c[0].data.type === 'step_held');
    expect(held).toHaveLength(1);
    expect(held[0][0].data.reason).toContain("Waiting for the lead's time zone to be set");

    // An hour later, still unknown: looked at again, nothing sent, nothing logged twice.
    await vi.advanceTimersByTimeAsync(60 * MIN);
    expect(s.texts()).toEqual([]);
    expect((s.prisma.leadEvent.create.mock.calls as any[]).filter((c) => c[0].data.type === 'step_held')).toHaveLength(1);

    // An agent sets the zone: the next look sends the step.
    s.prisma.lead.findUnique.mockResolvedValue({ ...s.lead, timezone: 'UTC', normalizedPhone: '+18005550100' });
    await vi.advanceTimersByTimeAsync(60 * MIN);
    expect(s.texts()).toEqual(['text s1']);
  });

  it('stops re-checking after three days without a zone: outreach is paused and the lead flagged for a person', async () => {
    const s = setup();
    s.prisma.lead.findUnique.mockResolvedValue({ ...s.lead, timezone: null, normalizedPhone: '+18005550100' });
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(3 * 24 * 60 * MIN);
    expect(s.texts()).toEqual([]);
    expect(s.prisma.lead.update).toHaveBeenCalledWith({
      where: { id: LEAD },
      data: expect.objectContaining({ automationPaused: true, needsReview: true, reviewReasons: { push: ZONE_HELD_REVIEW } }),
    });
    const stopped = (s.prisma.leadEvent.create.mock.calls as any[]).filter((c) => c[0].data.type === 'strategy_stopped');
    expect(stopped).toHaveLength(1);
    expect(stopped[0][0].data.reason).toContain('No usable time zone after 3 days');
    // And it is let go: no further looks.
    s.prisma.lead.update.mockClear();
    await vi.advanceTimersByTimeAsync(24 * 60 * MIN);
    expect(s.prisma.lead.update).not.toHaveBeenCalled();
  });

  it.each(['Hi {Foo}', 'Hi {{nope}}, this is {{brokerage}}'])('a first text saved with a placeholder that cannot be filled in is never sent: "%s" (QA M-8)', async (message) => {
    const s = setup([sms('s1', 0, message), sms('s2', 5, 'Hi {{firstName}}, a second text')]);
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.texts()).toEqual([]);
    const skipped = (s.prisma.leadEvent.create.mock.calls as any[]).filter((c) => c[0].data.type === 'step_skipped');
    expect(skipped.map((c) => c[0].data.reason)).toEqual([expect.stringContaining('cannot be filled in')]);
    // The run goes on: the next text, which is fine, is still sent.
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(s.texts()).toHaveLength(1);
    expect(s.texts()[0]).not.toMatch(/[{}]/);
  });

  it('an office that texts only with consent on record: a lead without it gets no text, says why, and a person is asked once', async () => {
    const s = setup(SCREENSHOT, { consent: { sms: 'recorded', voice: 'any' } });
    s.prisma.lead.findUnique.mockResolvedValue({ ...s.lead, consentStatus: 'pending' });
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.texts()).toEqual([]);
    const skipped = (s.prisma.leadEvent.create.mock.calls as any[]).filter((c) => c[0].data.type === 'step_skipped');
    expect(skipped.map((c) => c[0].data.reason)).toEqual([CONSENT_POLICY_REVIEW]);
    expect(s.followup.flagForPerson).toHaveBeenCalledWith(LEAD, CONSENT_POLICY_REVIEW);
    // The call step is still placed: whether it may ring is the call worker's check (its own policy).
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(s.queue.enqueue).toHaveBeenCalledOnce();
  });

  it('…and texts as usual a lead whose consent is on record, or when the policy is the default', async () => {
    const recorded = setup(SCREENSHOT, { consent: { sms: 'recorded', voice: 'any' } });
    await recorded.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    expect(recorded.texts()).toEqual(['text s1']);

    const byDefault = setup();
    byDefault.prisma.lead.findUnique.mockResolvedValue({ ...byDefault.lead, consentStatus: 'pending' });
    await byDefault.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    expect(byDefault.texts()).toEqual(['text s1']);
  });

  it('counts each wait from the step before, so the SMS after a call never goes out with it', async () => {
    const s = setup();
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.texts()).toEqual(['text s1']);

    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(s.queue.enqueue).toHaveBeenCalledOnce();
    expect(s.texts()).toEqual(['text s1']);

    s.dial('no_answer', 30);
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(s.texts()).toEqual(['text s1', 'just tried you with a call']);
  });

  it('holds the SMS while the call is still queued, ringing or live, and sends it once the call ends unanswered', async () => {
    const s = setup();
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(s.queue.enqueue).toHaveBeenCalledOnce();

    // Still waiting for a slot: no call on record yet.
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(s.texts()).toEqual(['text s1']);

    const call = s.dial('ringing');
    await vi.advanceTimersByTimeAsync(2 * MIN);
    call.status = 'in_progress';
    await vi.advanceTimersByTimeAsync(2 * MIN);
    expect(s.texts()).toEqual(['text s1']);

    call.status = 'no_answer';
    await vi.advanceTimersByTimeAsync(30_000);
    expect(s.texts()).toEqual(['text s1', 'just tried you with a call']);
  });

  it('treats a pick-up shorter than a conversation as unanswered', async () => {
    const s = setup();
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(5 * MIN);
    s.dial('completed', 2);
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(s.texts()).toEqual(['text s1', 'just tried you with a call']);
  });

  it('skips what is left after the lead talked, and closes only once that call is scored', async () => {
    const s = setup();
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(5 * MIN);
    const call = s.dial('completed', 240);
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(s.texts()).toEqual(['text s1']);

    await vi.advanceTimersByTimeAsync(4 * MIN);
    expect(s.activity.exitStrategy).not.toHaveBeenCalled();

    // The analysis says a person was there: the rest is skipped, and the strategy closes.
    call.extractedIntel = { qualification: { temperature: 'warm' } };
    await vi.advanceTimersByTimeAsync(2 * MIN);
    expect(s.texts()).toEqual(['text s1']);
    expect(s.activity.exitStrategy).toHaveBeenCalledOnce();
  });

  it('waits for the call analysis after a pick-up: one that reached no one gets the tried-calling text', async () => {
    const s = setup();
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(5 * MIN);
    const call = s.dial('completed', 40, 'connected');
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(s.texts()).toEqual(['text s1']);
    expect((s.prisma.leadEvent.create.mock.calls as any[]).some((c) => c[0].data.type === 'step_held' && /call analysis/.test(c[0].data.reason))).toBe(true);

    // A voicemail the detection missed: the analysis turns the pick-up into a not-answered call.
    call.disposition = 'voicemail';
    call.extractedIntel = { qualification: { temperature: 'cold' } };
    await vi.advanceTimersByTimeAsync(30_000);
    expect(s.texts()).toEqual(['text s1', 'just tried you with a call']);
  });

  // Call Assistant review, bug 17: confirmed, NOT fixed (it needs a decision). `it.fails` passes while
  // the bug is there and turns red once it is fixed: then change it to `it`.
  // With "Detect answering machines" off, any pick-up of 20 seconds or more is stored as "connected",
  // a voicemail greeting included. The step after it waits 10 minutes for the call analysis; when
  // none comes (recording off, or the analysis failed), the pick-up still counts as a conversation
  // and every later step is skipped as "The lead already talked on the last call".
  it.fails('bug 17: a pick-up that is never analysed is not taken for a conversation, so the next step still runs', async () => {
    const s = setup();
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(5 * MIN);
    s.dial('completed', 40, 'connected');
    // Past the 10 minutes the step waits for the analysis, which never arrives.
    await vi.advanceTimersByTimeAsync(20 * MIN);
    expect(s.texts()).toEqual(['text s1', 'just tried you with a call']);
  });

  it('does not close the strategy while its last call is live', async () => {
    const s = setup([sms('s1', 0), voice('s2', 1)]);
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(1 * MIN);
    const call = s.dial('in_progress');
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(s.activity.exitStrategy).not.toHaveBeenCalled();

    call.status = 'no_answer';
    await vi.advanceTimersByTimeAsync(30_000);
    expect(s.activity.exitStrategy).toHaveBeenCalledOnce();
  });

  it('skips canned texts while the lead texts with the AI, and calls only once the chat has been quiet for the wait', async () => {
    const s = setup();
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.conversations.appendOurMessage).toHaveBeenCalledWith(ORG, '+12895550100', 'text s1');

    // The lead replies a minute in and chats with the AI until minute 4.
    await vi.advanceTimersByTimeAsync(1 * MIN);
    s.text('inbound');
    s.text('outbound');
    await vi.advanceTimersByTimeAsync(3 * MIN);
    s.text('inbound');
    s.text('outbound');

    // The call step was due at minute 5: the chat moved at minute 4, so it waits until minute 9.
    await vi.advanceTimersByTimeAsync(4 * MIN);
    expect(s.queue.enqueue).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1 * MIN + 1_000);
    expect(s.queue.enqueue).toHaveBeenCalledOnce();

    // The "tried calling" text after it is skipped: the lead is in a chat.
    s.dial('no_answer', 30);
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(s.texts()).toEqual(['text s1']);
    expect(s.prisma.leadEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'step_skipped', reason: 'The lead is texting with the AI' }),
    });
  });

  it('a text the lead asked for comes first: the call waits for it, then for the chat to go quiet after it', async () => {
    const s = setup();
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);

    // A minute in, "message me in 10 mins": the AI promised a text at minute 11.
    await vi.advanceTimersByTimeAsync(1 * MIN);
    s.text('inbound');
    s.text('outbound');
    Object.assign(s.lead, { textBackAt: new Date(Date.now() + 10 * MIN) });

    // The call was due at minute 5; it is held for the text.
    await vi.advanceTimersByTimeAsync(9 * MIN);
    expect(s.queue.enqueue).not.toHaveBeenCalled();
    expect(s.prisma.leadEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'step_held', reason: 'Waiting for the text the lead asked for' }),
    });

    // Minute 11: the text goes out and the hold is cleared.
    await vi.advanceTimersByTimeAsync(1 * MIN);
    s.text('outbound');
    Object.assign(s.lead, { textBackAt: null });

    // The step looks again at minute 13, and the chat rule then wants 5 quiet minutes after the text: minute 16.
    await vi.advanceTimersByTimeAsync(4 * MIN);
    expect(s.queue.enqueue).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1 * MIN + 1_000);
    expect(s.queue.enqueue).toHaveBeenCalledOnce();
  });

  it('never starts a lead who withdrew consent; a pending consent (a lead who filled in a form) starts as usual', async () => {
    const withdrawn = setup();
    withdrawn.prisma.lead.findFirst.mockResolvedValue({ ...withdrawn.lead, consentStatus: 'revoked' });
    await withdrawn.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(15 * MIN);
    expect(withdrawn.prisma.lead.updateMany).not.toHaveBeenCalled();
    expect(withdrawn.texts()).toEqual([]);
    const pending = setup();
    pending.prisma.lead.findFirst.mockResolvedValue({ ...pending.lead, consentStatus: 'pending' });
    pending.prisma.lead.findUnique.mockResolvedValue({ ...pending.lead, consentStatus: 'pending' });
    await pending.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    expect(pending.texts()).toEqual(['text s1']);
  });

  it('stops at once for a premium-rate number, says why and marks the lead invalid: nothing goes out', async () => {
    const s = setup();
    s.prisma.lead.findUnique.mockResolvedValue({ ...s.lead, phone: '+19005550188' });
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(60 * MIN);
    expect(s.texts()).toEqual([]);
    expect(s.queue.enqueue).not.toHaveBeenCalled();
    expect(s.engine.isRunning(LEAD)).toBe(false);
    const stopped = (s.prisma.leadEvent.create.mock.calls as any[]).filter((c) => c[0].data.type === 'strategy_stopped');
    expect(stopped).toHaveLength(1);
    expect(stopped[0][0].data.reason).toContain('premium-rate');
    expect(s.activity.markInvalid).toHaveBeenCalledWith(LEAD, expect.stringContaining('premium-rate'));
  });

  it('never starts a lead whose number is in a country the office does not contact: it stays new, held for review with the reason', async () => {
    const s = setup();
    s.prisma.lead.findFirst.mockResolvedValue({ ...s.lead, phone: '+919876543210' });
    // The office picked its countries (every country is contacted until it does).
    s.prisma.organizationSetting.findUnique.mockResolvedValue({ contactCountries: ['US', 'CA'] });
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(15 * MIN);
    expect(s.texts()).toEqual([]);
    expect(s.queue.enqueue).not.toHaveBeenCalled();
    expect(s.engine.isRunning(LEAD)).toBe(false);
    // Not claimed and never moved to "contacting".
    const updates = (s.prisma.lead.updateMany.mock.calls as any[]).map((c) => c[0]);
    expect(updates.some((u) => u.data.firstContactAt)).toBe(false);
    expect(s.lead.status).toBe('new');
    // Paused and flagged for review, only while still new and unclaimed, with a reason that says what to do.
    const hold = updates.find((u) => u.data.needsReview);
    expect(hold.where).toMatchObject({ id: LEAD, orgId: ORG, firstContactAt: null, status: 'new' });
    expect(hold.data).toMatchObject({ automationPaused: true, needsReview: true });
    expect(hold.data.reviewReasons.push).toMatch(/^Not contacted yet\. This number is in India, .*Then approve this lead to start outreach\.$/);
    const events = (s.prisma.leadEvent.create.mock.calls as any[]).map((c) => c[0].data);
    expect(events.map((e) => e.type)).toEqual(['contact_held']);
    expect(events[0].reason).toContain('India');

    // Already held with that reason (approved before the country was added): the reason is not added twice.
    const again = setup();
    again.prisma.lead.findFirst.mockResolvedValue({ ...again.lead, phone: '+919876543210', reviewReasons: [hold.data.reviewReasons.push] });
    again.prisma.organizationSetting.findUnique.mockResolvedValue({ contactCountries: ['US', 'CA'] });
    await again.engine.enroll(ORG, LEAD);
    const repeat = (again.prisma.lead.updateMany.mock.calls as any[]).map((c) => c[0]).find((u) => u.data.needsReview);
    expect(repeat.data.reviewReasons).toBeUndefined();

    // Once the office adds India, the same lead starts as usual.
    const added = setup();
    added.prisma.lead.findFirst.mockResolvedValue({ ...added.lead, phone: '+919876543210' });
    added.prisma.lead.findUnique.mockResolvedValue({ ...added.lead, phone: '+919876543210' });
    added.prisma.organizationSetting.findUnique.mockResolvedValue({ contactCountries: ['US', 'CA', 'IN'] });
    await added.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    expect(added.texts()).toEqual(['text s1']);
    expect(added.lead.status).toBe('contacting');
  });

  it("stops at a step whose number moved to a country the office does not contact, without marking the lead, and goes as usual once it is added", async () => {
    const abroad = setup();
    abroad.prisma.lead.findUnique.mockResolvedValue({ ...abroad.lead, phone: '+919876543210' });
    abroad.prisma.organizationSetting.findUnique.mockResolvedValue({ contactCountries: ['US', 'CA'] });
    await abroad.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    expect(abroad.texts()).toEqual([]);
    expect(abroad.activity.markInvalid).not.toHaveBeenCalled();
    const stopped = (abroad.prisma.leadEvent.create.mock.calls as any[]).filter((c) => c[0].data.type === 'strategy_stopped');
    expect(stopped[0][0].data.reason).toContain('India');

    const added = setup();
    added.prisma.lead.findUnique.mockResolvedValue({ ...added.lead, phone: '+919876543210' });
    added.prisma.organizationSetting.findUnique.mockResolvedValue({ contactCountries: ['US', 'CA', 'IN'] });
    await added.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    expect(added.texts()).toEqual(['text s1']);
  });

  it('stops once the lead withdraws consent mid-strategy, and says why', async () => {
    const s = setup();
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    s.prisma.lead.findUnique.mockResolvedValue({ ...s.lead, consentStatus: 'revoked' });
    await vi.advanceTimersByTimeAsync(15 * MIN);
    expect(s.texts()).toEqual(['text s1']);
    expect(s.queue.enqueue).not.toHaveBeenCalled();
    expect(s.engine.isRunning(LEAD)).toBe(false);
    const stopped = (s.prisma.leadEvent.create.mock.calls as any[]).filter((c) => c[0].data.type === 'strategy_stopped');
    expect(stopped.at(-1)?.[0].data.reason).toBe('The lead withdrew consent to be contacted');
  });

  it('stops before the next step once the lead booked', async () => {
    const s = setup();
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    s.prisma.lead.findUnique.mockResolvedValue({ ...s.lead, status: 'appointment_booked' });
    await vi.advanceTimersByTimeAsync(15 * MIN);
    expect(s.queue.enqueue).not.toHaveBeenCalled();
    expect(s.texts()).toEqual(['text s1']);
    expect(s.engine.isRunning(LEAD)).toBe(false);
  });
});

describe('EngineService journey rules', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-26T10:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  const missedOnly = (id: string, minutes: number, message: string): StrategyStep => ({ ...sms(id, minutes, message), onlyIf: { lastCallMissed: true } });

  it('"only if the last call was not answered": the tried-calling text goes after a voicemail', async () => {
    const s = setup([sms('s1', 0), voice('s2', 5), missedOnly('s3', 5, 'just tried you')]);
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(5 * MIN);
    s.dial('completed', 34, 'voicemail');
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(s.texts()).toEqual(['text s1', 'just tried you']);
  });

  it('…and is skipped, never sent untrue, when no call was made', async () => {
    const s = setup([sms('s1', 0), missedOnly('s2', 5, 'just tried you'), sms('s3', 5, 'last')]);
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(10 * MIN);
    expect(s.texts()).toEqual(['text s1', 'last']);
    expect((s.prisma.leadEvent.create.mock.calls as any[]).some((c) => c[0].data.type === 'step_skipped' && /no call has ended/.test(c[0].data.reason))).toBe(true);
  });

  it('a condition is about the step before: a skipped call does not let an older missed one say "tried you again"', async () => {
    const retry: StrategyStep = { ...voice('s4', 5), onlyIf: { lastCallMissed: true } };
    const steps = [voice('s1', 0), missedOnly('s2', 5, 'tried you'), voice('s3', 60), retry, missedOnly('s5', 5, 'tried you again')];
    const s = setup(steps);
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    s.dial('no_answer', 30, 'no_answer');
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(s.texts()).toEqual(['tried you']);
    // The second call never reached the lead, so the call that redials "only if they did not pick up"
    // is skipped, and the text about that redial is skipped with it.
    await vi.advanceTimersByTimeAsync(60 * MIN);
    expect(s.queue.enqueue).toHaveBeenCalledTimes(2);
    s.dial('failed', null, 'failed');
    await vi.advanceTimersByTimeAsync(15 * MIN);
    expect(s.queue.enqueue).toHaveBeenCalledTimes(2);
    expect(s.texts()).toEqual(['tried you']);
    expect((s.prisma.leadEvent.create.mock.calls as any[]).some((c) => c[0].data.type === 'step_skipped' && /step before/.test(c[0].data.reason))).toBe(true);
  });

  it('there is no cap on the calls of one run: every call step is placed, whatever an old "safety limit" stored says', async () => {
    const s = setup([voice('s1', 0), voice('s2', 5), voice('s3', 5)], { maxVoiceAttempts: 1 } as any);
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    for (let n = 1; n <= 3; n++) {
      expect(s.queue.enqueue).toHaveBeenCalledTimes(n);
      s.dial('no_answer', 30, 'no_answer');
      await vi.advanceTimersByTimeAsync(5 * MIN);
    }
    expect((s.prisma.leadEvent.create.mock.calls as any[]).some((c) => c[0].data.type === 'step_skipped')).toBe(false);
  });

  it('"only if they have not replied": a call is skipped once the lead texted back', async () => {
    const s = setup([sms('s1', 0), { ...voice('s2', 5), onlyIf: { noReply: true } }]);
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(MIN);
    s.text('inbound');
    await vi.advanceTimersByTimeAsync(10 * MIN);
    expect(s.queue.enqueue).not.toHaveBeenCalled();
  });

  it('a daily limit holds the step until the slot it is given, then sends it', async () => {
    const s = setup([sms('s1', 0), sms('s2', 1, 'second')]);
    const later = new Date(Date.now() + 2 * 60 * MIN);
    s.followup.contactSlot.mockImplementation(async () =>
      Date.now() >= later.getTime() || s.texts().length === 0 ? { at: new Date(Date.now()), reason: null } : { at: later, reason: 'Daily limit of 1 texts reached' },
    );
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(MIN);
    expect(s.texts()).toEqual(['text s1']);
    await vi.advanceTimersByTimeAsync(60 * MIN);
    expect(s.texts()).toEqual(['text s1']);
    await vi.advanceTimersByTimeAsync(61 * MIN);
    expect(s.texts()).toEqual(['text s1', 'second']);
  });

  it("a call step's voicemail choice and context go with the call", async () => {
    const s = setup([{ ...voice('s1', 0), voicemail: 'leave', context: 'They asked about 3-bed homes in Austin' }]);
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.queue.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'strategy', voicemail: 'leave', context: 'They asked about 3-bed homes in Austin' }),
      expect.anything(),
    );
  });
});

describe('EngineService with nothing to send from', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-26T10:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  const events = (s: ReturnType<typeof setup>, type: string) =>
    (s.prisma.leadEvent.create.mock.calls as any[]).map((c) => c[0].data).filter((d) => d.type === type);
  const NO_NUMBER = { apiKey: 'KEY', fromNumber: '' };

  it('does not start a lead while the organization has no number: not claimed, not "contacting", nothing sent or failed', async () => {
    // What happened live: SMS, call and SMS each "failed: No from number configured" and the lead sat in Contacting.
    const s = setup();
    s.creds.getCreds.mockResolvedValue(NO_NUMBER);
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(30 * MIN);

    expect(s.engine.isRunning(LEAD)).toBe(false);
    expect(s.prisma.lead.updateMany).not.toHaveBeenCalled();
    expect(s.lead.status).toBe('new');
    expect(s.texts()).toEqual([]);
    expect(s.queue.enqueue).not.toHaveBeenCalled();
    expect(s.activity.recordSms).not.toHaveBeenCalled();
    expect(s.activity.recordCallFailed).not.toHaveBeenCalled();
    expect(events(s, 'step_failed')).toEqual([]);
  });

  it('starts the same lead, from its first step, once a number is connected', async () => {
    const s = setup();
    s.creds.getCreds.mockResolvedValue(NO_NUMBER);
    await s.engine.enroll(ORG, LEAD);
    expect(s.texts()).toEqual([]);

    s.creds.getCreds.mockResolvedValue({ apiKey: 'KEY', fromNumber: '+14155550123' });
    // The watcher offers an unstarted lead again on every poll.
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.texts()).toEqual(['text s1']);
    expect(s.lead.status).toBe('contacting');
  });

  it('waits the same way with no Telnyx account at all', async () => {
    for (const none of [null, { apiKey: '', fromNumber: '+14155550123' }]) {
      const s = setup();
      s.creds.getCreds.mockResolvedValue(none);
      await s.engine.enroll(ORG, LEAD);
      expect(s.engine.isRunning(LEAD)).toBe(false);
      expect(s.texts()).toEqual([]);
    }
  });

  it('holds a step, unspent, when the number goes away mid-strategy, and sends it once there is one again', async () => {
    const s = setup();
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.texts()).toEqual(['text s1']);

    // The number is disconnected before the call is due.
    s.creds.getCreds.mockResolvedValue(NO_NUMBER);
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(s.queue.enqueue).not.toHaveBeenCalled();
    expect(s.activity.recordCallFailed).not.toHaveBeenCalled();
    expect(events(s, 'step_failed')).toEqual([]);
    expect(events(s, 'step_held').map((d) => d.reason)).toEqual([NO_SENDER_HOLD]);

    // Still none an hour later: looked at again, said once.
    await vi.advanceTimersByTimeAsync(60 * MIN);
    expect(s.queue.enqueue).not.toHaveBeenCalled();
    expect(events(s, 'step_held')).toHaveLength(1);

    // Connected: the very step that waited goes out on the next look.
    s.creds.getCreds.mockResolvedValue({ apiKey: 'KEY', fromNumber: '+14155550123', assistantId: 'assistant-1' });
    await vi.advanceTimersByTimeAsync(SENDER_RECHECK_MS);
    expect(s.queue.enqueue).toHaveBeenCalledOnce();
  });

  it('holds a call step, unspent, while no AI assistant is attached (the lead would pick up to silence); texts still go', async () => {
    const s = setup();
    s.creds.getCreds.mockResolvedValue({ apiKey: 'KEY', fromNumber: '+14155550123' });
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.texts()).toEqual(['text s1']);

    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(s.queue.enqueue).not.toHaveBeenCalled();
    expect(events(s, 'step_failed')).toEqual([]);
    expect(events(s, 'step_held').map((d) => d.reason)).toEqual([NO_ASSISTANT_HOLD]);

    s.creds.getCreds.mockResolvedValue({ apiKey: 'KEY', fromNumber: '+14155550123', assistantId: 'assistant-1' });
    await vi.advanceTimersByTimeAsync(SENDER_RECHECK_MS);
    expect(s.queue.enqueue).toHaveBeenCalledOnce();
  });

  it('does not hold every lead over an account row it could not read', async () => {
    const s = setup();
    s.creds.getCreds.mockRejectedValue(new Error('database unreachable'));
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.texts()).toEqual(['text s1']);
  });
});

describe('EngineService safety and recovery', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-26T10:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  const eventOf = (s: ReturnType<typeof setup>, type: string) =>
    (s.prisma.leadEvent.create.mock.calls as any[]).map((c) => c[0].data).find((d) => d.type === type);

  it('a meeting on the calendar ends the strategy before the next step, and the lead is marked booked', async () => {
    const s = setup();
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.texts()).toEqual(['text s1']);
    s.prisma.calendarMeeting.count.mockResolvedValue(1);
    await vi.advanceTimersByTimeAsync(15 * MIN);
    expect(s.queue.enqueue).not.toHaveBeenCalled();
    expect(s.lead.status).toBe('appointment_booked');
    expect(s.followup.stopForLead).toHaveBeenCalledWith(ORG, LEAD, 'appointment_booked');
    expect(s.engine.isRunning(LEAD)).toBe(false);
  });

  it('looks at the lead once more right before sending: a pause that came in meanwhile stops the text', async () => {
    const s = setup([sms('s1', 0)]);
    s.prisma.lead.findUnique.mockResolvedValueOnce({ ...s.lead }).mockResolvedValueOnce({ ...s.lead, automationPaused: true });
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.texts()).toEqual([]);
    expect(s.engine.isRunning(LEAD)).toBe(false);
  });

  it('a lead put in Needs review while its outreach runs gets nothing more until it is approved (M-9)', async () => {
    const s = setup([sms('s1', 0)]);
    s.prisma.lead.findUnique.mockResolvedValueOnce({ ...s.lead }).mockResolvedValueOnce({ ...s.lead, needsReview: true } as never);
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.texts()).toEqual([]);
    expect(s.queue.enqueue).not.toHaveBeenCalled();
    expect(s.engine.isRunning(LEAD)).toBe(false);
    // Never silent: the lead's history says why the steps left were not sent.
    const stopped = (s.prisma.leadEvent.create.mock.calls as any[]).map((c) => c[0].data).filter((e) => e.type === 'strategy_stopped');
    expect(stopped).toHaveLength(1);
    expect(stopped[0].reason).toMatch(/waiting in Needs review, so the steps left were not sent/);
  });

  it('endedWhy: every way the outreach ends for a lead has its own words, and a running lead has none', () => {
    const lead = { dncStatus: false, automationPaused: false, needsReview: false, reviewReasons: [], status: 'contacting' as const };
    expect(endedWhy(lead)).toBeNull();
    expect(endedWhy({ ...lead, dncStatus: true })).toMatch(/do-not-contact/);
    expect(endedWhy({ ...lead, automationPaused: true })).toMatch(/paused/);
    expect(endedWhy({ ...lead, needsReview: true })).toMatch(/Needs review/);
    expect(endedWhy({ ...lead, status: 'not_interested' })).toBe("The lead's status is now not interested, so the steps left were not sent");
  });

  it('outreach never starts on a lead waiting in Needs review (M-9)', async () => {
    const s = setup([sms('s1', 0)]);
    Object.assign(s.lead, { needsReview: true });
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.texts()).toEqual([]);
    expect(s.engine.isRunning(LEAD)).toBe(false);
  });

  it('a lead moved out of the strategy by something that could not stop this timer (another server, a direct write) gets nothing more', async () => {
    const s = setup();
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.texts()).toEqual(['text s1']);
    // Moved to a follow-up without this engine hearing of it: no outcome, not paused, not opted out.
    Object.assign(s.lead, { status: 'follow_up' });
    await vi.advanceTimersByTimeAsync(30 * MIN);
    expect(s.queue.enqueue).not.toHaveBeenCalled();
    expect(s.texts()).toEqual(['text s1']);
    expect(s.engine.isRunning(LEAD)).toBe(false);
  });

  it("sends each strategy text under a key of the lead, this run's start and the step, so a resend after a restart is deduplicated by Telnyx", async () => {
    const s = setup([sms('s1', 0)]);
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    const opts = (s.smsService.sendSms.mock.calls[0] as unknown[])[3] as { idempotencyKey: string; outreach: boolean };
    expect(opts.outreach).toBe(true);
    expect(opts.idempotencyKey).toMatch(new RegExp(`^strategy:${LEAD}:\\d+:s1$`));
  });

  it('a STOP after the first text ends the strategy: no call and no later text', async () => {
    const s = setup();
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.texts()).toEqual(['text s1']);

    // The lead replies STOP: OptOutService makes it do-not-contact and not interested.
    Object.assign(s.lead, { dncStatus: true, automationPaused: true, status: 'not_interested' });
    await vi.advanceTimersByTimeAsync(30 * MIN);
    expect(s.queue.enqueue).not.toHaveBeenCalled();
    expect(s.texts()).toEqual(['text s1']);
    expect(s.engine.isRunning(LEAD)).toBe(false);
  });

  it('a step that throws is tried again with backoff, and sends once it gets through', async () => {
    const s = setup([sms('s1', 0)]);
    s.followup.contactSlot.mockRejectedValueOnce(new Error('connection reset')).mockRejectedValueOnce(new Error('connection reset'));
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.texts()).toEqual([]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(s.texts()).toEqual([]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(s.texts()).toEqual(['text s1']);
  });

  it('never sends a text twice when the error came after it went out', async () => {
    const s = setup([sms('s1', 0), sms('s2', 1)]);
    s.activity.recordSms.mockRejectedValueOnce(new Error('db down')).mockRejectedValueOnce(new Error('db down'));
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(10_000 + MIN);
    expect(s.texts()).toEqual(['text s1', 'text s2']);
  });

  it('after the last try the lead is parked for follow-up and flagged for review, not left hanging', async () => {
    const s = setup([sms('s1', 0)]);
    s.followup.contactSlot.mockRejectedValue(new Error('connection refused'));
    s.prisma.lead.findUnique.mockImplementation((async (args: any) => (args?.select?.reviewReasons ? { reviewReasons: [] } : { ...s.lead })) as any);
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(30 * MIN);
    expect(s.texts()).toEqual([]);
    expect(s.activity.exitStrategy).toHaveBeenCalledWith(LEAD, expect.stringContaining('kept failing'));
    expect(s.prisma.lead.update).toHaveBeenCalledWith({
      where: { id: LEAD },
      data: { needsReview: true, reviewReasons: { push: 'Outreach stopped: a strategy step kept failing' } },
    });
    expect(eventOf(s, 'strategy_stopped')?.reason).toMatch(/kept failing/);
    expect(s.engine.isRunning(LEAD)).toBe(false);
  });

  it('a wait longer than one timer can hold fires when it is due, not at once', async () => {
    const s = setup([sms('s1', 0), { ...sms('s2', 0, 'a month on'), after: { value: 30, unit: 'days' } }]);
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(MIN);
    expect(s.texts()).toEqual(['text s1']);
    await vi.advanceTimersByTimeAsync(29 * 24 * 60 * MIN);
    expect(s.texts()).toEqual(['text s1']);
    await vi.advanceTimersByTimeAsync(24 * 60 * MIN);
    expect(s.texts()).toEqual(['text s1', 'a month on']);
  });

  it('does not resume a lead that left the strategy and came back to an in-strategy status', async () => {
    const s = setup();
    s.prisma.lead.findFirst.mockResolvedValue({ ...s.lead, status: 'engaged', firstContactAt: new Date(Date.now() - 60 * MIN), callbackAt: null } as any);
    (s.prisma.leadEvent as any).findFirst = vi.fn(async () => ({ id: 'ev-1' }));
    expect(await s.engine.resume(ORG, LEAD)).toBe(false);
    expect(s.engine.isRunning(LEAD)).toBe(false);
  });
});

describe('EngineService: the stranded sweep', () => {
  it('never parks a lead that already left the strategy: a follow-up lead who replied keeps its sequence', async () => {
    const s = setup();
    s.prisma.lead.findFirst.mockResolvedValue({ ...s.lead, status: 'engaged', firstContactAt: new Date(Date.now() - 3 * 86_400_000), aiSummary: null } as any);
    (s.prisma.leadEvent as any).findFirst = vi.fn(async () => ({ id: 'ev-1' }));
    expect(await s.engine.finalizeAbandoned(ORG, LEAD)).toBe(false);
    expect(s.activity.exitStrategy).not.toHaveBeenCalled();
  });

  it('parks a lead whose strategy really was cut off', async () => {
    const s = setup();
    s.prisma.lead.findFirst.mockResolvedValue({ ...s.lead, status: 'contacting', firstContactAt: new Date(Date.now() - 3 * 86_400_000), aiSummary: null } as any);
    (s.prisma.leadEvent as any).findFirst = vi.fn(async () => null);
    expect(await s.engine.finalizeAbandoned(ORG, LEAD)).toBe(true);
    expect(s.activity.exitStrategy).toHaveBeenCalledWith(LEAD, expect.stringContaining('Strategy interrupted'));
  });
});

describe('EngineService outcomes', () => {
  it('marks a booking even after the lead was closed out, and stops their follow-ups', async () => {
    const s = setup();
    Object.assign(s.lead, { status: 'not_interested', dncStatus: true });
    await s.engine.appointmentBooked(ORG, LEAD);
    expect(s.lead.status).toBe('appointment_booked');
    expect(s.prisma.leadEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'status_changed', fromStatus: 'not_interested', toStatus: 'appointment_booked', source: 'calendar' }),
    });
    expect(s.followup.stopForLead).toHaveBeenCalledWith(ORG, LEAD, 'appointment_booked');
  });

  it('leaves a wrong number alone when a booking comes in', async () => {
    const s = setup();
    s.lead.status = 'invalid';
    await s.engine.appointmentBooked(ORG, LEAD);
    expect(s.lead.status).toBe('invalid');
    expect(s.followup.stopForLead).not.toHaveBeenCalled();
  });

  it('stops follow-ups when a lead is set to an out-of-pipeline status', async () => {
    const s = setup();
    s.lead.status = 'contacting';
    expect(await s.engine.setStatus(ORG, LEAD, 'not_interested' as any, 'Said no on the call', { source: 'scoring' })).toBe(true);
    expect(s.followup.stopForLead).toHaveBeenCalledWith(ORG, LEAD, 'lead_not_interested', s.prisma);
  });

  it("puts an agent's do-not-contact on the number, through the same opt-out as a STOP", async () => {
    const s = setup();
    s.lead.status = 'contacting';
    const actor = { type: 'user' as const, id: 'user-1' };
    expect(await s.engine.setStatus(ORG, LEAD, 'not_interested' as any, 'Asked us to stop', { optOut: true, actor })).toBe(true);
    expect(s.optOuts.optOut).toHaveBeenCalledWith(ORG, { leadId: LEAD }, { source: 'agent', reason: 'Asked us to stop', actor }, s.prisma);
  });

  it('opts out a lead whose status cannot move: a booked lead keeps its meeting, and is still not contacted', async () => {
    const s = setup();
    s.lead.status = 'appointment_booked';
    expect(await s.engine.setStatus(ORG, LEAD, 'not_interested' as any, 'Said stop on the call', { optOut: true, source: 'call' })).toBe(true);
    expect(s.lead.status).toBe('appointment_booked');
    expect(s.optOuts.optOut).toHaveBeenCalledWith(ORG, { leadId: LEAD }, expect.objectContaining({ source: 'call' }), s.prisma);
  });

  it('refuses automation a move the rules do not allow, but lets a person make it', async () => {
    const s = setup();
    s.lead.status = 'appointment_booked';
    expect(await s.engine.setStatus(ORG, LEAD, 'follow_up' as any, 'scored again', { source: 'scoring' })).toBe(false);
    expect(s.lead.status).toBe('appointment_booked');

    expect(await s.engine.setStatus(ORG, LEAD, 'follow_up' as any, 'Meeting fell through', { actor: { type: 'user', id: 'user-1' } })).toBe(true);
    expect(s.lead.status).toBe('follow_up');
    expect(s.prisma.leadEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ fromStatus: 'appointment_booked', toStatus: 'follow_up', source: 'agent', actorType: 'user', actorId: 'user-1' }),
    });
  });
});

describe('EngineService failed texts (SMS08)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-26T10:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  const telnyx503 = new Error('Telnyx POST /messages failed 503: {"errors":[{"code":"10007"}]}');
  const sentOk = (s: ReturnType<typeof setup>) => s.activity.recordSms.mock.calls.filter((c: unknown[]) => c[3] === true).map((c: unknown[]) => c[2]);
  const events = (s: ReturnType<typeof setup>) => s.prisma.leadEvent.create.mock.calls.map((c: any[]) => c[0].data.type);

  it('tries the same text again a minute later when Telnyx is down, before any later step', async () => {
    const s = setup([sms('s1', 0), sms('s2', 5)]);
    s.smsService.sendSms.mockRejectedValueOnce(telnyx503);
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    expect(sentOk(s)).toEqual([]);
    expect(events(s)).toContain('step_retry');

    await vi.advanceTimersByTimeAsync(MIN);
    expect(sentOk(s)).toEqual(['text s1']);
    expect(s.activity.recordSms).not.toHaveBeenCalledWith(ORG, LEAD, 'text s1', false, expect.anything());

    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(sentOk(s)).toEqual(['text s1', 'text s2']);
  });

  it('gives up after two tries, records the failure and goes on', async () => {
    const s = setup([sms('s1', 0), sms('s2', 5)]);
    s.smsService.sendSms.mockRejectedValueOnce(telnyx503).mockRejectedValueOnce(telnyx503).mockRejectedValueOnce(telnyx503);
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(MIN);
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(s.activity.recordSms).toHaveBeenCalledWith(ORG, LEAD, 'text s1', false, telnyx503.message);
    expect(events(s).filter((t: string) => t === 'step_retry')).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(sentOk(s)).toEqual(['text s2']);
  });

  it('does not try again after a failure that will not pass, such as an invalid number', async () => {
    const s = setup([sms('s1', 0), sms('s2', 5)]);
    s.smsService.sendSms.mockRejectedValueOnce(new Error('Telnyx POST /messages failed 400: {"errors":[{"code":"40310"}]}'));
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    expect(events(s)).not.toContain('step_retry');
    expect(s.activity.recordSms).toHaveBeenCalledWith(ORG, LEAD, 'text s1', false, expect.stringContaining('40310'));
  });

  it('opts out a number Telnyx says replied STOP, and ends the strategy', async () => {
    const s = setup([sms('s1', 0), voice('s2', 5)]);
    s.smsService.sendSms.mockRejectedValueOnce(new OptedOutError('Telnyx refused the text: this number replied STOP to us (40300)'));
    await s.engine.enroll(ORG, LEAD);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.optOuts.optOut).toHaveBeenCalledWith(ORG, { leadId: LEAD }, { source: 'sms_send', reason: expect.stringContaining('40300'), channel: 'sms' });
    expect(s.engine.isRunning(LEAD)).toBe(false);
    await vi.advanceTimersByTimeAsync(10 * MIN);
    expect(s.queue.enqueue).not.toHaveBeenCalled();
  });
});

describe('EngineService: a canceled meeting', () => {
  it('moves a booked lead with no other meeting ahead back to follow-up, and enrols the sequence for that reason', async () => {
    const s = setup();
    s.lead.status = 'appointment_booked';
    // The move writes the reason with the status, as the database would.
    s.prisma.lead.updateMany.mockImplementation(async ({ data }: any) => (Object.assign(s.lead, data), { count: 1 }));
    s.followup.sequenceForTrigger.mockResolvedValue('after-cancel' as never);
    expect(await s.engine.appointmentCanceled(ORG, LEAD)).toBe(true);
    expect(s.lead.status).toBe('follow_up');
    expect(s.prisma.lead.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ followUpReason: 'appointment_canceled', status: 'follow_up' }) }));
    expect(s.followup.sequenceForTrigger).toHaveBeenCalledWith(ORG, 'follow_up_appointment_canceled');
    expect(s.followup.enroll).toHaveBeenCalledWith(ORG, LEAD, 'after-cancel');
  });

  it('leaves the lead alone while another meeting is ahead, or once a person moved it on', async () => {
    const booked = setup();
    booked.lead.status = 'appointment_booked';
    booked.prisma.calendarMeeting.count.mockResolvedValue(1);
    expect(await booked.engine.appointmentCanceled(ORG, LEAD)).toBe(false);
    expect(booked.lead.status).toBe('appointment_booked');
    const moved = setup();
    moved.lead.status = 'closed';
    expect(await moved.engine.appointmentCanceled(ORG, LEAD)).toBe(false);
    expect(moved.prisma.lead.updateMany).not.toHaveBeenCalled();
  });
});


describe('EngineService: a lead who talked while in a sequence', () => {
  const callStartedAt = new Date('2026-12-15T10:00:00Z');

  it('ends the sequence they were in before joining the one for their score', async () => {
    const s = setup();
    s.lead.status = 'follow_up';
    const left = [{ sequenceId: 'seq-no-answer', currentStep: 3 }];
    s.followup.stopForConversation.mockResolvedValue(left);
    s.followup.sequenceForTrigger.mockImplementation((async (_org: string, trigger: string) => (trigger === 'qualified_warm' ? 'warm-nurture' : undefined)) as never);
    await s.engine.qualified(ORG, LEAD, 'warm', 'Wants to buy next year', { callId: 'call-1', callStartedAt });
    // The stop writes its own history line, linked to the call.
    expect(s.followup.stopForConversation).toHaveBeenCalledWith(ORG, LEAD, callStartedAt, 'call-1');
    // Where the old one stood goes along: when the score picks that same sequence, the lead goes on from there.
    expect(s.followup.enroll).toHaveBeenCalledWith(ORG, LEAD, 'warm-nurture', { resume: left });
    // Stopped first, so the one-sequence-per-lead rule does not refuse the new one.
    expect(s.followup.stopForConversation.mock.invocationCallOrder[0]).toBeLessThan(s.followup.enroll.mock.invocationCallOrder[0]);
  });

  it('ends it for a hot lead too, who goes to an agent', async () => {
    const s = setup();
    s.lead.status = 'follow_up';
    await s.engine.qualified(ORG, LEAD, 'hot', 'Ready now', { callStartedAt });
    expect(s.followup.stopForConversation).toHaveBeenCalledWith(ORG, LEAD, callStartedAt, null);
    expect(s.lead.status).toBe('interested');
  });

  it('a person who sets the temperature by hand moves the lead to that sequence, with no call to end', async () => {
    const s = setup();
    s.lead.status = 'follow_up';
    s.followup.sequenceForTrigger.mockImplementation((async (_org: string, trigger: string) => (trigger === 'qualified_cold' ? 'cold-nurture' : undefined)) as never);
    s.followup.liveEnrollment.mockResolvedValue({ id: 'en-1', sequenceId: 'seq-no-answer', currentStep: 2, sequence: { code: 'no-answer' } });
    await s.engine.qualified(ORG, LEAD, 'cold', undefined, { actor: { type: 'user', id: 'user-1' } });
    expect(s.followup.stopForConversation).not.toHaveBeenCalled();
    expect(s.followup.stopLive).toHaveBeenCalledWith(ORG, LEAD, 'moved_to_other_sequence', expect.objectContaining({ source: expect.any(String) }));
    expect(s.followup.enroll).toHaveBeenCalledWith(ORG, LEAD, 'cold-nurture');
  });
});

/** sequenceForTrigger answering from a map of trigger to sequence code. */
const byTrigger = (map: Record<string, string>) => (async (_org: string, trigger: string) => map[trigger]) as never;

describe('EngineService: where a lead goes after a callback and a conversation', () => {
  const callStartedAt = new Date('2026-12-15T10:00:00Z');

  it('a callback already made does not send the lead back into the callback sequence: what they said on it decides', async () => {
    const s = setup();
    Object.assign(s.lead, { status: 'follow_up', followUpReason: 'callback_requested', callbackAt: new Date(Date.now() - 60_000) });
    s.prisma.lead.updateMany.mockImplementation(async ({ data }: any) => (Object.assign(s.lead, data), { count: 1 }));
    s.followup.sequenceForTrigger.mockImplementation(byTrigger({ follow_up_callback_requested: 'call-me-later', qualified_warm: 'warm-nurture' }));
    await s.engine.qualified(ORG, LEAD, 'warm', 'Talked on the callback', { callStartedAt });
    expect((s.lead as any).followUpReason).toBe('not_ready');
    expect(s.followup.enroll).toHaveBeenCalledWith(ORG, LEAD, 'warm-nurture', { resume: [] });
  });

  it('a callback still ahead keeps the reason', async () => {
    const s = setup();
    Object.assign(s.lead, { status: 'follow_up', followUpReason: 'callback_requested', callbackAt: new Date(Date.now() + 3_600_000) });
    s.prisma.lead.updateMany.mockImplementation(async ({ data }: any) => (Object.assign(s.lead, data), { count: 1 }));
    await s.engine.qualified(ORG, LEAD, 'warm', 'Talked before the callback', { callStartedAt });
    expect((s.lead as any).followUpReason).toBe('callback_requested');
  });

  it('a hot lead leaves every sequence at once, not at its next step', async () => {
    const s = setup();
    s.lead.status = 'engaged';
    await s.engine.qualified(ORG, LEAD, 'hot', 'Wants to see homes this week', { source: 'sms_chat' });
    expect(s.lead.status).toBe('interested');
    expect(s.followup.stopForLead).toHaveBeenCalledWith(ORG, LEAD, 'lead_interested');
  });

  it('scored from a text chat: the sequence it is in gives way to the one for what was said', async () => {
    const s = setup();
    s.lead.status = 'engaged';
    s.followup.sequenceForTrigger.mockImplementation(byTrigger({ follow_up_callback_requested: 'call-me-later' }));
    s.followup.liveEnrollment.mockResolvedValue({ id: 'en-1', sequenceId: 'seq-warm', currentStep: 3, sequence: { code: 'warm-nurture' } });
    await s.engine.qualified(ORG, LEAD, 'warm', 'Asked by text to be called', { callbackRequested: true, source: 'sms_chat' });
    expect(s.followup.stopLive).toHaveBeenCalledWith(ORG, LEAD, 'moved_to_other_sequence', expect.objectContaining({ source: expect.any(String) }));
    expect(s.followup.enroll).toHaveBeenCalledWith(ORG, LEAD, 'call-me-later');
    expect(s.followup.stopLive.mock.invocationCallOrder[0]).toBeLessThan(s.followup.enroll.mock.invocationCallOrder[0]);
  });

  it('…and is left alone when it is already in that sequence', async () => {
    const s = setup();
    s.lead.status = 'engaged';
    s.followup.sequenceForTrigger.mockImplementation(byTrigger({ follow_up_callback_requested: 'call-me-later' }));
    s.followup.liveEnrollment.mockResolvedValue({ id: 'en-1', sequenceId: 'seq-cb', currentStep: 2, sequence: { code: 'call-me-later' } });
    await s.engine.qualified(ORG, LEAD, 'warm', 'Asked again', { callbackRequested: true, source: 'sms_chat' });
    expect(s.followup.stopLive).not.toHaveBeenCalled();
    expect(s.followup.enroll).not.toHaveBeenCalled();
  });

  it('asked to be called back with no time set and no sequence that will call: a person is flagged, never silence', async () => {
    const s = setup();
    s.lead.status = 'engaged';
    // No sequence for callbacks or for the score, and none running.
    await s.engine.qualified(ORG, LEAD, 'warm', 'Call me later', { callbackRequested: true, source: 'sms_chat' });
    expect(s.followup.flagForPerson).toHaveBeenCalledWith(LEAD, CALLBACK_UNSCHEDULED_REVIEW);
  });

  it('talked and parked, with no live sequence for what they said: the one rule checks, so a person is told', async () => {
    const s = setup();
    s.lead.status = 'follow_up';
    // Only a no-answer sequence is live; the call ended it, and nothing is for "warm".
    s.followup.stopForConversation.mockResolvedValue([{ sequenceId: 'seq-no-answer', currentStep: 2 }]);
    await s.engine.qualified(ORG, LEAD, 'warm', 'Maybe in six months', { callId: 'call-1', callStartedAt });
    expect(s.followup.enroll).not.toHaveBeenCalled();
    expect(s.followup.flagIfNothingRuns).toHaveBeenCalledWith(ORG, LEAD, NO_SEQUENCE_REVIEW);
  });

  it('…not for a score a person set by hand (they know), a hot lead (an agent has it), or a callback request (its own flag)', async () => {
    const byHand = setup();
    byHand.lead.status = 'follow_up';
    await byHand.engine.qualified(ORG, LEAD, 'cold', undefined, { actor: { type: 'user', id: 'user-1' } });
    expect(byHand.followup.flagIfNothingRuns).not.toHaveBeenCalled();

    const hot = setup();
    hot.lead.status = 'follow_up';
    await hot.engine.qualified(ORG, LEAD, 'hot', 'Ready now', { callStartedAt });
    expect(hot.followup.flagIfNothingRuns).not.toHaveBeenCalled();

    const callback = setup();
    callback.lead.status = 'engaged';
    await callback.engine.qualified(ORG, LEAD, 'warm', 'Call me later', { callbackRequested: true, source: 'sms_chat' });
    expect(callback.followup.flagIfNothingRuns).not.toHaveBeenCalled();
    expect(callback.followup.flagForPerson).toHaveBeenCalledWith(LEAD, CALLBACK_UNSCHEDULED_REVIEW);
  });

  it('…but not when a sequence now runs for them, or a callback time is already set', async () => {
    const running = setup();
    running.lead.status = 'engaged';
    running.followup.liveEnrollment.mockResolvedValue({ id: 'en-1', sequenceId: 'seq-cb', currentStep: 1, sequence: { code: 'call-me-later' } });
    await running.engine.qualified(ORG, LEAD, 'warm', 'Call me later', { callbackRequested: true, source: 'sms_chat' });
    expect(running.followup.flagForPerson).not.toHaveBeenCalled();

    const timed = setup();
    timed.lead.status = 'engaged';
    (timed.lead as any).callbackAt = new Date(Date.now() + 3_600_000);
    await timed.engine.qualified(ORG, LEAD, 'warm', 'Call me at 5', { callbackRequested: true, source: 'sms_chat' });
    expect(timed.followup.flagForPerson).not.toHaveBeenCalled();
  });
});

describe('EngineService: a status set by hand or by the system', () => {
  it('an outcome ends every sequence at once: hot, or asked for a meeting', async () => {
    for (const status of ['interested', 'appointment_requested'] as const) {
      const s = setup();
      s.lead.status = 'follow_up';
      expect(await s.engine.setStatus(ORG, LEAD, status as any, 'Agent spoke to them', { actor: { type: 'user', id: 'user-1' } })).toBe(true);
      expect(s.followup.stopForLead).toHaveBeenCalledWith(ORG, LEAD, `lead_${status}`, s.prisma);
    }
  });

  it('"not ready" with no sequence of its own goes to the Warm or Cold one, by the lead\'s temperature', async () => {
    const s = setup();
    Object.assign(s.lead, { status: 'engaged', temperature: 'warm' });
    s.prisma.lead.updateMany.mockImplementation(async ({ data }: any) => (Object.assign(s.lead, data), { count: 1 }));
    s.followup.sequenceForTrigger.mockImplementation(byTrigger({ qualified_warm: 'warm-nurture' }));
    await s.engine.setStatus(ORG, LEAD, 'follow_up' as any, 'Strategy over', { followUpReason: 'not_ready' as any, source: 'strategy' });
    expect(s.followup.enroll).toHaveBeenCalledWith(ORG, LEAD, 'warm-nurture');
    expect(s.followup.stopLive).not.toHaveBeenCalled();
  });

  it('a person who parks the lead for a reason moves it to that reason\'s sequence', async () => {
    const s = setup();
    s.lead.status = 'engaged';
    s.prisma.lead.updateMany.mockImplementation(async ({ data }: any) => (Object.assign(s.lead, data), { count: 1 }));
    s.followup.sequenceForTrigger.mockImplementation(byTrigger({ follow_up_callback_requested: 'call-me-later' }));
    s.followup.liveEnrollment.mockResolvedValue({ id: 'en-1', sequenceId: 'seq-na', currentStep: 4, sequence: { code: 'no-answer' } });
    await s.engine.setStatus(ORG, LEAD, 'follow_up' as any, 'Asked me to call next week', { followUpReason: 'callback_requested' as any, actor: { type: 'user', id: 'user-1' } });
    expect(s.followup.stopLive).toHaveBeenCalledWith(ORG, LEAD, 'moved_to_other_sequence', expect.objectContaining({ source: expect.any(String) }));
    expect(s.followup.enroll).toHaveBeenCalledWith(ORG, LEAD, 'call-me-later');
  });

  it('…and a reason with no sequence leaves the one it is in running', async () => {
    const s = setup();
    s.lead.status = 'engaged';
    s.prisma.lead.updateMany.mockImplementation(async ({ data }: any) => (Object.assign(s.lead, data), { count: 1 }));
    s.followup.liveEnrollment.mockResolvedValue({ id: 'en-1', sequenceId: 'seq-na', currentStep: 4, sequence: { code: 'no-answer' } });
    await s.engine.setStatus(ORG, LEAD, 'follow_up' as any, 'Other', { followUpReason: 'other' as any, actor: { type: 'user', id: 'user-1' } });
    expect(s.followup.stopLive).not.toHaveBeenCalled();
    expect(s.followup.enroll).not.toHaveBeenCalled();
  });
});
