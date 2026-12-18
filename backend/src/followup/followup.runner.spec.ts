import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LeadStateService } from '@/lead/lead-state.service';
import { OptedOutError } from '@/telnyx/sms.service';
import { ZONE_HELD_REVIEW } from '@/common/utils/quiet-hours';
import { ANSWERED_REVIEW, CALL_UNSCORED_REVIEW, NOT_REACHED_REVIEW } from './followup.service';
import { FollowupRunner } from './followup.runner';
import { DEFAULT_LIMITS } from './journey';

const CLOSE_OUT_AFTER_MS = 48 * 3_600_000;
const CHAT_QUIET_MS = 30 * 60_000;

const NOW = new Date('2026-10-26T10:00:00Z');
const smsStep = (text: string) => ({ actionType: 'sms', delayMinutes: 60, messageTemplate: text, voicePrompt: null, maxAttempts: 1 });
const voiceStep = () => ({ actionType: 'voice', delayMinutes: 60, messageTemplate: null, voicePrompt: 'call back', maxAttempts: 1 });

function setup(steps: unknown[], currentStep: number) {
  const tx = {
    sequenceEnrollment: { update: vi.fn(async () => ({})) },
    lead: { findUnique: vi.fn(async () => ({ orgId: 'org-1', status: 'follow_up' })), updateMany: vi.fn(async () => ({ count: 1 })) },
    leadEvent: { create: vi.fn(async () => ({})) },
  };
  const prisma = {
    // timezone UTC: the lead's clock is the test clock, so the contact window never gets in the way here.
    lead: {
      findUnique: vi.fn(async () => ({ firstName: 'Ana', phone: '+12895550100', timezone: 'UTC', status: 'follow_up', dncStatus: false, consentStatus: 'granted', automationPaused: false })),
      update: vi.fn(async () => ({})),
    },
    leadEvent: { create: vi.fn(async () => ({})), findFirst: vi.fn(async (_args?: any) => null as { createdAt: Date } | null), count: vi.fn(async () => 0) },
    // One text of the sequence got to the lead (not reported failed): the lead was reached.
    message: { findFirst: vi.fn(async (_args?: any): Promise<any> => null), count: vi.fn(async () => 1) },
    call: { findFirst: vi.fn(async () => null as Record<string, unknown> | null), count: vi.fn(async () => 0) },
    sequence: { findUnique: vi.fn(async () => ({ steps, status: 'active', closeOutHours: 48, closeOutUnresponsive: true })) },
    organization: { findUnique: vi.fn(async () => ({ name: 'Acme Realty' })) },
    organizationSetting: { findUnique: vi.fn(async () => null as { contactCountries: string[] } | null) },
    calendarMeeting: { count: vi.fn(async () => 0) },
    // updateMany: the claim check (stillMine); count 1 = still ours.
    sequenceEnrollment: { update: vi.fn(async () => ({})), updateMany: vi.fn(async () => ({ count: 1 })) },
    $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const followup = {
    guardrailsFor: vi.fn(async () => ({ timeZone: 'UTC', quiet: undefined, skipDays: [] as number[], limits: { ...DEFAULT_LIMITS } })),
    holdOnce: vi.fn(async () => undefined),
    flagForPerson: vi.fn(async () => undefined),
    dueAt: vi.fn(async () => NOW),
    // As the real one: free to go is "now", read from its own clock unless it is handed one. Its own clock
    // is a little later than the run's (the time its queries took), here 1 ms with the test clock frozen.
    contactSlot: vi.fn(async (_org: string, _lead: string, _channel: string, now?: Date) => ({ at: now ?? new Date(Date.now() + 1), reason: null as string | null })),
  };
  const sms = { sendSms: vi.fn(async (_org: string, _to: string, text: string) => ({ id: 'msg-1', text })) };
  const calls = { enqueue: vi.fn(async () => 'job-1') };
  const activity = { recordSms: vi.fn(), recordCallFailed: vi.fn(), markInvalid: vi.fn(async () => undefined), leadVariables: vi.fn(async () => ({ firstName: 'Ana', location: 'Austin' })) };
  const conversations = { appendOurMessage: vi.fn(async () => undefined) };
  const optOuts = { optOut: vi.fn(async () => ['lead-1']) };
  const config = { get: vi.fn((key: string) => (key === 'FOLLOWUP_BATCH_SIZE' ? 20 : key === 'FOLLOWUP_POLL_MS' ? 60_000 : undefined)) };
  const runner = new FollowupRunner(
    prisma as any,
    config as any,
    followup as any,
    sms as any,
    calls as any,
    activity as any,
    new LeadStateService(prisma as any),
    conversations as any,
    optOuts as any,
  );
  const row = { id: 'enr-1', organization_id: 'org-1', lead_id: 'lead-1', sequence_id: 'seq-1', current_step: currentStep, attempts: 1, enrolled_at: new Date('2026-10-25T10:00:00Z') };
  const execute = () => (runner as any).execute(row) as Promise<void>;
  const events = () => prisma.leadEvent.create.mock.calls.map((c: any[]) => c[0].data);
  return { execute, runner, prisma, tx, sms, calls, followup, conversations, optOuts, activity, events };
}

describe('FollowupRunner last step', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it('sends the last step, then gives the lead time to answer instead of closing them out at once', async () => {
    const s = setup([smsStep('one'), smsStep('two')], 2);
    await s.execute();
    expect(s.sms.sendSms).toHaveBeenCalledWith('org-1', '+12895550100', 'two', { outreach: true });
    expect(s.prisma.sequenceEnrollment.update).toHaveBeenCalledWith({
      where: { id: 'enr-1' },
      data: expect.objectContaining({ currentStep: 3, nextActionAt: new Date(NOW.getTime() + CLOSE_OUT_AFTER_MS) }),
    });
    expect(s.tx.lead.updateMany).not.toHaveBeenCalled();
  });

  it("holds the step for an hour, and says why once, while the lead's time zone cannot be told", async () => {
    const s = setup([smsStep('one'), smsStep('two')], 2);
    // No provided zone and a toll-free number: ambiguous, so nothing may go out until someone sets the zone.
    s.prisma.lead.findUnique.mockResolvedValue({ firstName: 'Ana', phone: '+18005550100', normalizedPhone: '+18005550100', timezone: null, status: 'follow_up', dncStatus: false, consentStatus: 'granted', automationPaused: false } as any);
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    expect(s.followup.holdOnce).toHaveBeenCalledWith('org-1', 'lead-1', expect.stringContaining('toll-free or non-geographic number'), 'followup');
    expect(s.prisma.sequenceEnrollment.update).toHaveBeenCalledWith({
      where: { id: 'enr-1' },
      data: { nextActionAt: new Date(NOW.getTime() + 60 * 60_000), attempts: 0, lockedBy: null, lockedAt: null },
    });
  });

  it("waits for the lead's own window: a Toronto lead at 06:00 their time is texted at 09:00 their time", async () => {
    const s = setup([smsStep('one'), smsStep('two')], 2);
    // NOW is 10:00Z = 06:00 in Toronto on a Monday; the CRTC weekday window opens at 09:00 = 13:00Z.
    s.prisma.lead.findUnique.mockResolvedValue({ firstName: 'Ana', phone: '+12895550100', normalizedPhone: '+12895550100', timezone: null, status: 'follow_up', dncStatus: false, consentStatus: 'granted', automationPaused: false } as any);
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    expect(s.prisma.sequenceEnrollment.update).toHaveBeenCalledWith({
      where: { id: 'enr-1' },
      data: { nextActionAt: new Date('2026-10-26T13:00:00.000Z'), attempts: 0, lockedBy: null, lockedAt: null },
    });
  });

  it('leaves the lead callable on a last-step call, so the worker does not drop it', async () => {
    const s = setup([smsStep('one'), voiceStep()], 2);
    await s.execute();
    expect(s.calls.enqueue).toHaveBeenCalledOnce();
    expect(s.tx.lead.updateMany).not.toHaveBeenCalled();
  });

  it('closes the lead out as unresponsive once the wait after the last step has passed in silence', async () => {
    const s = setup([smsStep('one'), smsStep('two')], 3);
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    expect(s.tx.sequenceEnrollment.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'completed' }) }),
    );
    expect(s.tx.lead.updateMany).toHaveBeenCalledWith({
      where: { id: 'lead-1', status: 'follow_up' },
      data: { status: 'unresponsive', lostReason: 'Follow-up sequence exhausted with no response' },
    });
    expect(s.tx.leadEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ fromStatus: 'follow_up', toStatus: 'unresponsive', source: 'followup' }),
    });
  });

  it("keeps to the sequence's own close-out: how long to wait, and whether to mark the lead unresponsive", async () => {
    const wait = setup([smsStep('one'), smsStep('two')], 2);
    wait.prisma.sequence.findUnique.mockResolvedValue({ steps: [smsStep('one'), smsStep('two')], closeOutHours: 120, closeOutUnresponsive: true } as any);
    await wait.execute();
    expect(wait.prisma.sequenceEnrollment.update).toHaveBeenCalledWith({
      where: { id: 'enr-1' },
      data: expect.objectContaining({ currentStep: 3, nextActionAt: new Date(NOW.getTime() + 120 * 3_600_000) }),
    });

    const keep = setup([smsStep('one'), smsStep('two')], 3);
    keep.prisma.sequence.findUnique.mockResolvedValue({ steps: [smsStep('one'), smsStep('two')], closeOutHours: 48, closeOutUnresponsive: false } as any);
    await keep.execute();
    expect(keep.tx.lead.updateMany).not.toHaveBeenCalled();
    expect(keep.prisma.sequenceEnrollment.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'completed' }) }));
  });

  it("waits after the lead's last text as long as the organization set, and not at all at 0", async () => {
    const lastText = new Date(NOW.getTime() - 5 * 60_000);
    const longer = setup([smsStep('one'), smsStep('two')], 2);
    longer.followup.guardrailsFor.mockResolvedValue({ timeZone: 'UTC', quiet: undefined, skipDays: [], limits: { ...DEFAULT_LIMITS, chatQuietMinutes: 60 } } as any);
    longer.prisma.message.findFirst.mockResolvedValue({ createdAt: lastText });
    await longer.execute();
    expect(longer.prisma.sequenceEnrollment.update).toHaveBeenCalledWith({
      where: { id: 'enr-1' },
      data: { nextActionAt: new Date(lastText.getTime() + 60 * 60_000), attempts: 0, lockedBy: null, lockedAt: null },
    });

    const off = setup([smsStep('one'), smsStep('two')], 2);
    off.followup.guardrailsFor.mockResolvedValue({ timeZone: 'UTC', quiet: undefined, skipDays: [], limits: { ...DEFAULT_LIMITS, chatQuietMinutes: 0 } } as any);
    off.prisma.message.findFirst.mockResolvedValue({ createdAt: lastText });
    await off.execute();
    expect(off.sms.sendSms).toHaveBeenCalledWith('org-1', '+12895550100', 'two', { outreach: true });
  });

  it('does not close out a lead who replied during the wait', async () => {
    const s = setup([smsStep('one')], 2);
    s.prisma.lead.findUnique.mockResolvedValue({ firstName: 'Ana', phone: '+1', timezone: 'UTC', status: 'contacting', dncStatus: false, consentStatus: 'granted', automationPaused: true });
    await s.execute();
    expect(s.tx.lead.updateMany).not.toHaveBeenCalled();
    expect(s.prisma.sequenceEnrollment.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'paused' }) }));
  });

  it('holds the next step while the lead is texting, until the chat has been quiet a while', async () => {
    const s = setup([smsStep('one'), smsStep('two')], 1);
    const lastText = new Date(NOW.getTime() - 5 * 60_000);
    s.prisma.message.findFirst.mockResolvedValue({ createdAt: lastText });
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    expect(s.prisma.sequenceEnrollment.update).toHaveBeenCalledWith({
      where: { id: 'enr-1' },
      data: { nextActionAt: new Date(lastText.getTime() + CHAT_QUIET_MS), attempts: 0, lockedBy: null, lockedAt: null },
    });
  });
});

describe('FollowupRunner journey rules', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  const deferredTo = (s: ReturnType<typeof setup>) =>
    (s.prisma.sequenceEnrollment.update.mock.calls as any[]).map((c) => c[0].data.nextActionAt).filter(Boolean);
  const loggedEvent = (s: ReturnType<typeof setup>, type: string) =>
    (s.prisma.leadEvent.create.mock.calls as any[]).some((c) => c[0].data.type === type);

  const withTextBack = (s: ReturnType<typeof setup>, textBackAt: Date) =>
    s.prisma.lead.findUnique.mockResolvedValue({ firstName: 'Ana', phone: '+12895550100', timezone: 'UTC', status: 'follow_up', dncStatus: false, consentStatus: 'granted', automationPaused: false, textBackAt } as any);

  it('a text the lead asked for comes first: the step looks again every 5 minutes until then', async () => {
    const s = setup([smsStep('one'), smsStep('two')], 1);
    withTextBack(s, new Date(NOW.getTime() + 60 * 60_000));
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    expect(deferredTo(s)).toEqual([new Date(NOW.getTime() + 5 * 60_000)]);
  });

  it('after that text the lead gets the chat quiet time to answer it, then the step goes', async () => {
    const s = setup([smsStep('one'), smsStep('two')], 1);
    const sentAt = new Date(NOW.getTime() - 28 * 60_000);
    withTextBack(s, sentAt);
    await s.execute();
    expect(deferredTo(s)).toEqual([new Date(sentAt.getTime() + CHAT_QUIET_MS)]);

    const later = setup([smsStep('one'), smsStep('two')], 1);
    withTextBack(later, new Date(NOW.getTime() - 31 * 60_000));
    await later.execute();
    expect(later.sms.sendSms).toHaveBeenCalledOnce();
  });

  it('fills the lead variables into a text and adds it to the AI chat', async () => {
    const s = setup([{ ...smsStep('Hi {{firstName}}, still looking in {{location}}?') }], 1);
    await s.execute();
    expect(s.sms.sendSms).toHaveBeenCalledWith('org-1', '+12895550100', 'Hi Ana, still looking in Austin?', { outreach: true });
    expect(s.conversations.appendOurMessage).toHaveBeenCalledWith('org-1', '+12895550100', 'Hi Ana, still looking in Austin?');
  });

  it("texts the lead's name as leadVariables cleaned it, never the raw field", async () => {
    const s = setup([{ ...smsStep('Hi {{firstName}}!') }], 1);
    s.prisma.lead.findUnique.mockResolvedValue({ firstName: 'Visit bit.ly/x', phone: '+12895550100', timezone: 'UTC', status: 'follow_up', dncStatus: false, consentStatus: 'granted', automationPaused: false });
    s.activity.leadVariables.mockResolvedValue({ firstName: 'there', location: '' });
    await s.execute();
    expect(s.sms.sendSms).toHaveBeenCalledWith('org-1', '+12895550100', 'Hi there!', { outreach: true });
  });

  it('waits while a call of this sequence is still ringing or live', async () => {
    const s = setup([voiceStep(), smsStep('two')], 2);
    s.prisma.call.findFirst.mockResolvedValue({ status: 'in_progress', disposition: null, endedAt: null, createdAt: new Date(NOW.getTime() - 60_000) });
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    expect(deferredTo(s)).toEqual([new Date(NOW.getTime() + 30_000)]);
  });

  it('waits while the call it queued has not been placed yet', async () => {
    const s = setup([voiceStep(), smsStep('two')], 2);
    s.prisma.leadEvent.findFirst.mockResolvedValue({ createdAt: new Date(NOW.getTime() - 2 * 60_000) });
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
  });

  it('after a pick-up the next step waits for the call analysis instead of stopping on a guess', async () => {
    const s = setup([voiceStep(), smsStep('two')], 2);
    s.prisma.call.findFirst.mockResolvedValue({ status: 'completed', disposition: 'connected', endedAt: new Date(NOW.getTime() - 60_000), createdAt: NOW });
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    expect(deferredTo(s)).toEqual([new Date(NOW.getTime() + 30_000)]);
    expect(loggedEvent(s, 'sequence_stopped')).toBe(false);
  });

  it('a meeting on the calendar stops the sequence and marks the lead booked', async () => {
    const s = setup([smsStep('one'), smsStep('two')], 2);
    s.prisma.calendarMeeting.count.mockResolvedValue(1);
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    expect(s.tx.lead.updateMany).toHaveBeenCalledWith({ where: { id: 'lead-1', status: 'follow_up' }, data: { status: 'appointment_booked' } });
    expect(s.prisma.sequenceEnrollment.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'stopped', stoppedReason: 'appointment_booked' }) }),
    );
  });

  it('looks at the lead once more right before sending: a pause that came in meanwhile holds the step', async () => {
    const s = setup([smsStep('one'), smsStep('two')], 2);
    const lead = { firstName: 'Ana', phone: '+12895550100', timezone: 'UTC', status: 'follow_up', dncStatus: false, consentStatus: 'granted', automationPaused: false };
    s.prisma.lead.findUnique.mockResolvedValueOnce(lead).mockResolvedValueOnce({ ...lead, automationPaused: true });
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    expect(s.prisma.sequenceEnrollment.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'paused' }) }));
  });

  it('after a conversation the sequence stops: the call scoring decides what comes next', async () => {
    const s = setup([voiceStep(), smsStep('two')], 2);
    s.prisma.call.findFirst.mockResolvedValue({ status: 'completed', disposition: 'connected', endedAt: NOW, createdAt: NOW, extractedIntel: { qualification: {} } });
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    expect(s.prisma.sequenceEnrollment.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'stopped', stoppedReason: 'lead_talked' }) }),
    );
    expect(loggedEvent(s, 'sequence_stopped')).toBe(true);
  });

  it('"only if the last call was not answered": sent after a voicemail, skipped when no call has ended', async () => {
    const step = { ...smsStep('Tried calling'), onlyIf: { lastCallMissed: true } };
    const missed = setup([voiceStep(), step], 2);
    missed.prisma.call.findFirst.mockResolvedValue({ status: 'completed', disposition: 'voicemail', endedAt: NOW, createdAt: NOW });
    await missed.execute();
    expect(missed.sms.sendSms).toHaveBeenCalled();

    const none = setup([smsStep('one'), step, smsStep('three')], 2);
    await none.execute();
    expect(none.sms.sendSms).not.toHaveBeenCalled();
    expect(loggedEvent(none, 'step_skipped')).toBe(true);
    expect(none.prisma.sequenceEnrollment.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ currentStep: 3 }) }));
  });

  it('"text if the call was missed" is skipped once the lead has texted us since that call: the chat goes on instead', async () => {
    const step = { ...smsStep('Sorry I missed you'), onlyIf: { lastCallMissed: true } };
    const callAt = new Date(NOW.getTime() - 60 * 60_000);
    const s = setup([voiceStep(), step, voiceStep()], 2);
    s.prisma.call.findFirst.mockResolvedValue({ status: 'completed', disposition: 'no_answer', endedAt: callAt, createdAt: callAt });
    // A text from the lead 50 minutes ago: after the call, and long enough ago that the chat is quiet.
    s.prisma.message.findFirst.mockImplementation(async (args: any) => {
      const after = args.where.createdAt?.gte as Date | undefined;
      const textedAt = new Date(NOW.getTime() - 50 * 60_000);
      if (after && textedAt < after) return null;
      return args.select?.createdAt ? { createdAt: textedAt } : { id: 'm1' };
    });
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    expect(s.events().find((e: any) => e.type === 'step_skipped')?.reason).toMatch(/texted us since it/);
    // The sequence goes on to its next step.
    expect(s.prisma.sequenceEnrollment.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ currentStep: 3 }) }));
  });

  it('a condition is about the step before: after a skipped call, an older missed call does not make "tried calling" true', async () => {
    const step = (onlyIf: object) => ({ ...smsStep('Tried you again'), onlyIf });
    const steps = [voiceStep(), step({ lastCallMissed: true }), { ...voiceStep(), onlyIf: { noReply: true } }, step({ lastCallMissed: true })];
    const s = setup(steps, 4);
    s.prisma.call.findFirst.mockResolvedValue({ status: 'completed', disposition: 'no_answer', endedAt: NOW, createdAt: NOW });
    // The latest step event of this enrolment: step 3 (the call) was skipped.
    s.prisma.leadEvent.findFirst.mockImplementation((async (args: any) =>
      args.where.type?.in ? { type: 'step_skipped', payload: { sequenceId: 'seq-1', step: 3 } } : null) as any);
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    expect(loggedEvent(s, 'step_skipped')).toBe(true);
  });

  it('"only if they have not replied": skipped once the lead has texted back', async () => {
    const s = setup([{ ...smsStep('Still there?'), onlyIf: { noReply: true } }], 1);
    // The chat check sees no recent text (quiet for long), the reply check sees one since enrolment.
    s.prisma.message.findFirst.mockImplementation(async (args: any) => (args.where.createdAt ? ({ id: 'm1' } as any) : null));
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
  });

  it('the daily limit or the gap defers the step to when it may go, without dropping it', async () => {
    const s = setup([smsStep('one'), smsStep('two')], 2);
    const tomorrow = new Date('2026-10-27T08:00:00Z');
    s.followup.contactSlot.mockResolvedValue({ at: tomorrow, reason: 'Daily limit of 3 texts reached' });
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    expect(deferredTo(s)).toEqual([tomorrow]);
    expect(loggedEvent(s, 'step_held')).toBe(true);
  });

  it('a step free to go is sent, not held: the contact limits are read on the same clock as the run', async () => {
    // Live test 2026-12-15: with no limit in the way, every run logged an empty "step held" and sent nothing.
    const s = setup([smsStep('one'), smsStep('two')], 2);
    await s.execute();
    expect(s.followup.contactSlot).toHaveBeenCalledWith('org-1', 'lead-1', 'sms', expect.any(Date));
    expect(s.sms.sendSms).toHaveBeenCalledTimes(1);
    expect(loggedEvent(s, 'step_held')).toBe(false);
  });

  it('a call step carries its voicemail choice and its prompt as the call context', async () => {
    const s = setup([{ ...voiceStep(), voicemail: 'skip' }], 1);
    await s.execute();
    expect(s.calls.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'followup', voicemail: 'skip', context: 'call back' }),
      expect.anything(),
    );
  });

  it('does not close out as unresponsive a lead who talked on the last call, and asks a person to pick it up', async () => {
    const s = setup([voiceStep()], 2);
    s.prisma.call.findFirst.mockResolvedValue({ status: 'completed', disposition: 'connected', endedAt: NOW, createdAt: NOW });
    await s.execute();
    expect(s.tx.lead.updateMany).not.toHaveBeenCalled();
    expect(s.prisma.sequenceEnrollment.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'completed' }) }),
    );
    expect(s.followup.flagForPerson).toHaveBeenCalledWith('lead-1', ANSWERED_REVIEW);
  });

  it('a lead who replied and then went quiet is flagged for a person, unless a callback they asked for is ahead', async () => {
    const replied = setup([smsStep('one')], 2);
    // An inbound text since the enrolment began.
    replied.prisma.message.findFirst.mockImplementation(async (args: any) => (args?.where?.direction === 'inbound' && args.where.createdAt ? { id: 'm-1' } : null));
    await replied.execute();
    expect(replied.tx.lead.updateMany).not.toHaveBeenCalled();
    expect(replied.followup.flagForPerson).toHaveBeenCalledWith('lead-1', ANSWERED_REVIEW);

    const callback = setup([smsStep('one')], 2);
    callback.prisma.message.findFirst.mockImplementation(async (args: any) => (args?.where?.direction === 'inbound' && args.where.createdAt ? { id: 'm-1' } : null));
    callback.prisma.lead.findUnique.mockResolvedValue({ firstName: 'Ana', phone: '+1', timezone: 'UTC', status: 'follow_up', dncStatus: false, consentStatus: 'granted', automationPaused: false, callbackAt: new Date(NOW.getTime() + 86_400_000) } as any);
    await callback.execute();
    expect(callback.followup.flagForPerson).not.toHaveBeenCalled();
  });

  it('never marks unresponsive a lead no text or call reached; stops and flags it instead', async () => {
    const s = setup([smsStep('one'), voiceStep()], 3);
    s.prisma.message.count.mockResolvedValue(0); // every text reported failed (no 10DLC, blocked by the carrier...)
    s.prisma.call.count.mockResolvedValue(0); // the dial failed
    await s.execute();
    expect(s.tx.lead.updateMany).not.toHaveBeenCalled();
    expect(s.prisma.sequenceEnrollment.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'stopped', stoppedReason: 'not_reached' }) }),
    );
    expect(s.followup.flagForPerson).toHaveBeenCalledWith('lead-1', NOT_REACHED_REVIEW);
    // Delivered or not yet reported counts; failed does not.
    expect(s.prisma.message.count).toHaveBeenCalledWith({ where: expect.objectContaining({ direction: 'outbound', deliveryStatus: { not: 'failed' } }) });
  });

  it('a pick-up the analysis never scored stops the sequence and goes to a person, not into silence', async () => {
    const s = setup([voiceStep(), smsStep('two')], 2);
    // Ended 11 minutes ago, past the wait for the analysis, and still no score.
    s.prisma.call.findFirst.mockResolvedValue({ status: 'completed', disposition: 'connected', endedAt: new Date(NOW.getTime() - 11 * 60_000), createdAt: NOW, extractedIntel: null });
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    expect(s.prisma.sequenceEnrollment.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'stopped', stoppedReason: 'lead_talked' }) }),
    );
    expect(s.followup.flagForPerson).toHaveBeenCalledWith('lead-1', CALL_UNSCORED_REVIEW);
  });
});

describe('FollowupRunner switched off, edited, or run by two servers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it('only claims steps of sequences that are on', async () => {
    const s = setup([smsStep('one')], 1);
    const queryRaw = vi.fn(async () => []);
    (s.prisma as any).$queryRaw = queryRaw;
    await (s.runner as any).claim();
    const sql = (queryRaw.mock.calls[0] as unknown as [TemplateStringsArray])[0].join('?');
    expect(sql).toContain("sequence_id IN (SELECT id FROM sequences WHERE status = 'active')");
  });

  it('a sequence switched off after the claim sends nothing, and the step stays due for when it is on again', async () => {
    const s = setup([smsStep('one')], 1);
    s.prisma.sequence.findUnique.mockResolvedValue({ steps: [smsStep('one')], status: 'inactive', closeOutHours: 48, closeOutUnresponsive: true } as any);
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    expect(s.prisma.sequenceEnrollment.update).toHaveBeenCalledWith({ where: { id: 'enr-1' }, data: { nextActionAt: NOW, attempts: 0, lockedBy: null, lockedAt: null } });
  });

  it('leaves a row alone when another server took its claim back while it waited in the batch', async () => {
    const s = setup([smsStep('one')], 1);
    s.prisma.sequenceEnrollment.updateMany.mockResolvedValue({ count: 0 });
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    expect(s.prisma.sequenceEnrollment.update).not.toHaveBeenCalled();
  });

  it('checks the claim again right before sending', async () => {
    const s = setup([smsStep('one')], 1);
    s.prisma.sequenceEnrollment.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
  });

  it('does not send a step the lead already got, after the steps were reordered', async () => {
    const s = setup([{ ...smsStep('one'), id: 'step-a' }, { ...smsStep('two'), id: 'step-b' }], 2);
    s.prisma.leadEvent.findFirst.mockImplementation(async (args: any) =>
      args?.where?.type === 'step_sent' && JSON.stringify(args.where.AND ?? []).includes('step-b') ? ({ id: 'ev-1' } as any) : null,
    );
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    expect(s.events().some((e: any) => e.type === 'step_skipped' && /already got/.test(e.reason))).toBe(true);
  });

  it("logs the step's id with what it sent, so an edit can tell it was sent", async () => {
    const s = setup([{ ...smsStep('one'), id: 'step-a' }, smsStep('two')], 1);
    await s.execute();
    await vi.waitFor(() => expect(s.events().find((e: any) => e.type === 'step_sent')?.payload).toEqual({ sequenceId: 'seq-1', step: 1, stepId: 'step-a' }));
  });

  it('a text that comes out empty is logged as skipped, not passed over in silence', async () => {
    const s = setup([smsStep('{{lastName}}'), smsStep('two')], 1);
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(s.events().some((e: any) => e.type === 'step_skipped' && /came out empty/.test(e.reason))).toBe(true));
  });

  it('after three days with no usable time zone the sequence pauses and the lead goes to a person', async () => {
    const s = setup([smsStep('one')], 1);
    s.prisma.lead.findUnique.mockResolvedValue({ firstName: 'Ana', phone: '+18005550100', normalizedPhone: '+18005550100', timezone: null, status: 'follow_up', dncStatus: false, consentStatus: 'granted', automationPaused: false } as any);
    s.prisma.leadEvent.findFirst.mockImplementation(async (args: any) =>
      args?.where?.type === 'contact_held' ? ({ createdAt: new Date(NOW.getTime() - 3 * 86_400_000 - 60_000) } as any) : null,
    );
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    expect(s.prisma.lead.update).toHaveBeenCalledWith({ where: { id: 'lead-1' }, data: { automationPaused: true } });
    expect(s.followup.flagForPerson).toHaveBeenCalledWith('lead-1', ZONE_HELD_REVIEW);
    expect(s.prisma.sequenceEnrollment.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'paused' }) }));
  });

  it('claims batch after batch while a full one comes back, up to a bound, so a bulk add goes out in minutes', async () => {
    const s = setup([smsStep('one')], 1);
    const row = (i: number) => ({ id: `enr-${i}`, organization_id: 'org-1', lead_id: 'lead-1', sequence_id: 'seq-1', current_step: 1, attempts: 1, enrolled_at: NOW });
    const full = Array.from({ length: 20 }, (_, i) => row(i));
    const claim = vi.spyOn(s.runner as any, 'claim').mockResolvedValueOnce(full).mockResolvedValueOnce(full).mockResolvedValueOnce([row(99)]);
    const execute = vi.spyOn(s.runner as any, 'execute').mockResolvedValue(undefined);
    vi.spyOn(s.runner as any, 'requeueStuck').mockResolvedValue(undefined);
    await (s.runner as any).tick();
    expect(claim).toHaveBeenCalledTimes(3);
    expect(execute).toHaveBeenCalledTimes(41);

    const busy = setup([smsStep('one')], 1);
    const always = vi.spyOn(busy.runner as any, 'claim').mockResolvedValue(full);
    vi.spyOn(busy.runner as any, 'execute').mockResolvedValue(undefined);
    vi.spyOn(busy.runner as any, 'requeueStuck').mockResolvedValue(undefined);
    await (busy.runner as any).tick();
    expect(always).toHaveBeenCalledTimes(5);
  });
});

describe('FollowupRunner failed texts (SMS08)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  const telnyx503 = new Error('Telnyx POST /messages failed 503: {"errors":[{"code":"10007","title":"Unexpected error"}]}');
  const enrolment = (s: ReturnType<typeof setup>) => s.prisma.sequenceEnrollment.update.mock.calls.map((c: any[]) => c[0].data);

  it('tries a text again a minute later when Telnyx is down, without moving on or recording a failed text', async () => {
    const s = setup([smsStep('one'), smsStep('two')], 1);
    s.sms.sendSms.mockRejectedValueOnce(telnyx503);
    await s.execute();
    expect(enrolment(s)).toEqual([{ nextActionAt: new Date(NOW.getTime() + 60_000), attempts: 0, lockedBy: null, lockedAt: null }]);
    expect(s.events()).toContainEqual(expect.objectContaining({ type: 'step_retry', payload: { sequenceId: 'seq-1', step: 1 } }));
    expect(s.activity.recordSms).not.toHaveBeenCalled();
  });

  it('waits five minutes before the second try', async () => {
    const s = setup([smsStep('one'), smsStep('two')], 1);
    s.prisma.leadEvent.count.mockResolvedValueOnce(1);
    s.sms.sendSms.mockRejectedValueOnce(telnyx503);
    await s.execute();
    expect(enrolment(s)[0].nextActionAt).toEqual(new Date(NOW.getTime() + 5 * 60_000));
  });

  it('after two tries records the failure and moves on to the next step', async () => {
    const s = setup([smsStep('one'), smsStep('two')], 1);
    s.prisma.leadEvent.count.mockResolvedValueOnce(2);
    s.sms.sendSms.mockRejectedValueOnce(telnyx503);
    await s.execute();
    expect(s.activity.recordSms).toHaveBeenCalledWith('org-1', 'lead-1', 'one', false, telnyx503.message);
    expect(s.events()).toContainEqual(expect.objectContaining({ type: 'step_failed' }));
    expect(enrolment(s)[0]).toMatchObject({ currentStep: 2, attempts: 0 });
  });

  it.each([
    ['an invalid number', 'Telnyx POST /messages failed 400: {"errors":[{"code":"40310","title":"Invalid to number"}]}'],
    ['a timeout, after which the text may have gone out', 'Telnyx unreachable: The operation was aborted due to timeout'],
  ])('never tries again after %s', async (_what, message) => {
    const s = setup([smsStep('one'), smsStep('two')], 1);
    s.sms.sendSms.mockRejectedValueOnce(new Error(message));
    await s.execute();
    expect(s.events()).not.toContainEqual(expect.objectContaining({ type: 'step_retry' }));
    expect(enrolment(s)[0]).toMatchObject({ currentStep: 2 });
  });

  it('opts out a number Telnyx says replied STOP, and goes no further', async () => {
    const s = setup([smsStep('one'), smsStep('two')], 1);
    s.sms.sendSms.mockRejectedValueOnce(new OptedOutError('Telnyx refused the text: this number replied STOP to us (40300)'));
    await s.execute();
    expect(s.optOuts.optOut).toHaveBeenCalledWith('org-1', { leadId: 'lead-1' }, { source: 'sms_send', reason: expect.stringContaining('40300'), channel: 'sms' });
    expect(s.prisma.sequenceEnrollment.update).not.toHaveBeenCalled();
    expect(s.activity.recordSms).not.toHaveBeenCalled();
  });
});

describe('FollowupRunner consent', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it('stops the sequence for a lead who withdrew consent, sending nothing', async () => {
    const s = setup([smsStep('one'), smsStep('two')], 1);
    s.prisma.lead.findUnique.mockResolvedValue({ firstName: 'Ana', phone: '+12895550100', timezone: 'UTC', status: 'follow_up', dncStatus: false, consentStatus: 'revoked', automationPaused: false } as any);
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    expect(s.prisma.sequenceEnrollment.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'stopped', stoppedReason: 'consent_revoked' }) }),
    );
  });

  it('sends as usual to a lead whose consent is pending (a lead who filled in a form)', async () => {
    const s = setup([smsStep('one'), smsStep('two')], 1);
    s.prisma.lead.findUnique.mockResolvedValue({ firstName: 'Ana', phone: '+12895550100', timezone: 'UTC', status: 'follow_up', dncStatus: false, consentStatus: 'pending', automationPaused: false } as any);
    await s.execute();
    expect(s.sms.sendSms).toHaveBeenCalledTimes(1);
  });
});

describe('FollowupRunner numbers the AI may not contact', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  const leadWith = (phone: string) => ({ firstName: 'Ana', phone, timezone: 'UTC', status: 'follow_up', dncStatus: false, consentStatus: 'granted', automationPaused: false }) as any;

  it('ends the sequence for a premium-rate number, says why and marks the lead invalid, sending nothing', async () => {
    const s = setup([smsStep('one'), smsStep('two')], 1);
    s.prisma.lead.findUnique.mockResolvedValue(leadWith('+19005550188'));
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    expect(s.prisma.sequenceEnrollment.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'stopped', stoppedReason: 'number_not_allowed' }) }),
    );
    expect(s.events().find((e: any) => e.type === 'sequence_stopped')?.reason).toContain('premium-rate');
    expect(s.activity.markInvalid).toHaveBeenCalledWith('lead-1', expect.stringContaining('premium-rate'));
  });

  it('ends it for a country the office does not contact without marking the lead; sends once the country is added', async () => {
    const abroad = setup([smsStep('one')], 1);
    abroad.prisma.lead.findUnique.mockResolvedValue(leadWith('+919876543210'));
    await abroad.execute();
    expect(abroad.sms.sendSms).not.toHaveBeenCalled();
    expect(abroad.activity.markInvalid).not.toHaveBeenCalled();
    expect(abroad.events().find((e: any) => e.type === 'sequence_stopped')?.reason).toContain('India');

    const added = setup([smsStep('one')], 1);
    added.prisma.lead.findUnique.mockResolvedValue(leadWith('+919876543210'));
    added.prisma.organizationSetting.findUnique.mockResolvedValue({ contactCountries: ['US', 'IN'] });
    await added.execute();
    expect(added.sms.sendSms).toHaveBeenCalledTimes(1);
  });
});
