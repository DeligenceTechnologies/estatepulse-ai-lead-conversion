import { Prisma } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CASL_CONSENT_REVIEW, CONSENT_POLICY_REVIEW } from '@/lead/consent';
import { DEFAULT_CONSENT_POLICY } from '@/compliance/outbound-gate';
import { LeadStateService } from '@/lead/lead-state.service';
import { OptedOutError } from '@/telnyx/sms.service';
import { ZONE_HELD_REVIEW } from '@/common/utils/quiet-hours';
import { ANSWERED_REVIEW, CALL_UNSCORED_REVIEW, COUNTRY_STOPPED_REVIEW, NOT_REACHED_REVIEW, STEP_FAILED_FOLLOWUP_REVIEW, STEP_UNCERTAIN_REVIEW } from './followup.service';
import { FollowupRunner } from './followup.runner';
import { KEY_REJECTED_HOLD, NO_ASSISTANT_HOLD, NO_NUMBER_HOLD, SETUP_RECHECK_MS } from '@/telnyx/sender-readiness';
import { DEFAULT_LIMITS } from './journey';

const CLOSE_OUT_AFTER_MS = 48 * 3_600_000;
const CHAT_QUIET_MS = 30 * 60_000;

const NOW = new Date('2026-10-26T10:00:00Z');
const smsStep = (text: string) => ({ actionType: 'sms', delayMinutes: 60, messageTemplate: text, voicePrompt: null, maxAttempts: 1 });
const voiceStep = () => ({ actionType: 'voice', delayMinutes: 60, messageTemplate: null, voicePrompt: 'call back', maxAttempts: 1 });

function setup(steps: unknown[], currentStep: number) {
  /**
   * Every write to the enrolment, wherever it is made (directly, guarded by the lease, or in a
   * transaction with its history line), as { where: { id }, data }. The lease refresh (stillMine,
   * which only touches lockedAt) is left out: it is not a decision.
   */
  const write = vi.fn();
  const recordWrite = (args: any) => {
    const d = args?.data ?? {};
    if (Object.keys(d).length === 1 && 'lockedAt' in d) return;
    write({ where: { id: args.where.id }, data: d });
  };
  const moved = (args: any) => [{ id: args.where.id, orgId: 'org-1', leadId: 'lead-1', sequenceId: 'seq-1', currentStep }];
  const enrolmentWrites = () => ({
    update: vi.fn(async (a: any) => (recordWrite(a), {})),
    updateMany: vi.fn(async (a: any) => (recordWrite(a), { count: 1 })),
    updateManyAndReturn: vi.fn(async (a: any) => (recordWrite(a), moved(a))),
    // An earlier enrolment of the same sequence that stopped because the lead talked (close-out, F1): none by default.
    findFirst: vi.fn(async (): Promise<any> => null),
  });
  const tx = {
    sequenceEnrollment: enrolmentWrites(),
    lead: { findUnique: vi.fn(async () => ({ orgId: 'org-1', status: 'follow_up' })), updateMany: vi.fn(async () => ({ count: 1 })) },
    leadEvent: { create: vi.fn(async () => ({})) },
  };
  const prisma = {
    // timezone UTC: the lead's clock is the test clock, so the contact window never gets in the way here.
    lead: {
      findUnique: vi.fn(async () => ({ firstName: 'Ana', phone: '+12895550100', timezone: 'UTC', status: 'follow_up', dncStatus: false, consentStatus: 'granted', automationPaused: false })),
      // The consent check for texts (lead/consent-records.ts): consent on record, so CASL lets them go.
      findFirst: vi.fn(async (_args?: any): Promise<any> => ({ consentStatus: 'granted', consentAt: null, consentSource: 'manual_entry', createdAt: new Date(), lastSubmissionAt: null, normalizedPhone: '+12895550100', phone: '+12895550100', leadSource: null })),
      update: vi.fn(async () => ({})),
    },
    leadEvent: { create: vi.fn(async () => ({})), findFirst: vi.fn(async (_args?: any) => null as { createdAt: Date } | null), count: vi.fn(async () => 0) },
    // One text of the sequence got to the lead (not reported failed): the lead was reached.
    message: { findFirst: vi.fn(async (_args?: any): Promise<any> => null), count: vi.fn(async () => 1) },
    call: { findFirst: vi.fn(async () => null as Record<string, unknown> | null), count: vi.fn(async () => 0) },
    sequence: { findUnique: vi.fn(async () => ({ steps, status: 'active', closeOutHours: 48, closeOutUnresponsive: true, version: 1 })) },
    organization: { findUnique: vi.fn(async () => ({ name: 'Acme Realty' })) },
    organizationSetting: { findUnique: vi.fn(async () => null as { contactCountries: string[] } | null) },
    calendarMeeting: { count: vi.fn(async () => 0) },
    // updateMany: the claim check (stillMine) and every guarded write; count 1 = still ours.
    sequenceEnrollment: enrolmentWrites(),
    contactSuppression: { findMany: vi.fn(async () => [] as { normalizedPhone: string }[]) },
    consentRecord: { findMany: vi.fn(async (_args?: any): Promise<any[]> => []) },
    $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const followup = {
    guardrailsFor: vi.fn(async () => ({ timeZone: 'UTC', quiet: undefined, skipDays: [] as number[], limits: { ...DEFAULT_LIMITS } })),
    holdOnce: vi.fn(async () => undefined),
    senderReadiness: vi.fn(async () => ({ sms: null, voice: null }) as { sms: unknown; voice: unknown }),
    flagForPerson: vi.fn(async () => undefined),
    flagIfNothingRuns: vi.fn(async () => true),
    logMoves: vi.fn(async () => undefined),
    dueAt: vi.fn(async () => NOW),
    // As the real one: free to go is "now", read from its own clock unless it is handed one. Its own clock
    // is a little later than the run's (the time its queries took), here 1 ms with the test clock frozen.
    contactSlot: vi.fn(async (_org: string, _lead: string, _channel: string, now?: Date) => ({ at: now ?? new Date(Date.now() + 1), reason: null as string | null })),
  };
  const sms = { sendSms: vi.fn(async (_org: string, _to: string, text: string) => ({ id: 'msg-1', text })) };
  const calls = { enqueue: vi.fn(async () => 'job-1'), schedule: vi.fn(async () => 'job-2'), isPending: vi.fn(async (_id: string) => false) };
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
  return { execute, runner, prisma, tx, sms, calls, followup, conversations, optOuts, activity, events, write };
}

/** The sequence moves the run logged (followup.logMoves), as the history line each would write. */
const LIFECYCLE: Record<string, string> = { stopped: 'sequence_stopped', completed: 'sequence_completed', paused: 'sequence_paused', active: 'sequence_resumed' };
function moves(s: { followup: { logMoves: { mock: { calls: any[][] } } } }) {
  return s.followup.logMoves.mock.calls.map(([, rows, kind, reasonCode, opts]) => ({ type: LIFECYCLE[kind] ?? kind, reasonCode, reason: opts?.reason, rows }));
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
    expect(s.sms.sendSms).toHaveBeenCalledWith('org-1', '+12895550100', 'two', expect.objectContaining({ outreach: true }));
    expect(s.write).toHaveBeenCalledWith({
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
    expect(s.write).toHaveBeenCalledWith({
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
    expect(s.write).toHaveBeenCalledWith({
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

  it('holds a call step, unspent, while no AI assistant is attached, and says why once; a text step still goes', async () => {
    const s = setup([smsStep('one'), voiceStep()], 2);
    s.followup.senderReadiness.mockResolvedValue({ sms: null, voice: { code: 'no_assistant', reason: NO_ASSISTANT_HOLD } });
    await s.execute();
    expect(s.calls.enqueue).not.toHaveBeenCalled();
    expect(s.followup.holdOnce).toHaveBeenCalledWith('org-1', 'lead-1', `Step waits — ${NO_ASSISTANT_HOLD}`, 'followup', 'voice');
    expect(s.write).toHaveBeenCalledWith({
      where: { id: 'enr-1' },
      data: { nextActionAt: new Date(NOW.getTime() + SETUP_RECHECK_MS), attempts: 0, lockedBy: null, lockedAt: null },
    });

    const text = setup([smsStep('one'), smsStep('two')], 2);
    text.followup.senderReadiness.mockResolvedValue({ sms: null, voice: { code: 'no_assistant', reason: NO_ASSISTANT_HOLD } });
    await text.execute();
    expect(text.sms.sendSms).toHaveBeenCalledOnce();
  });

  it('holds a text step, unspent, while no phone number is connected, instead of failing it and moving on', async () => {
    const s = setup([smsStep('one'), smsStep('two')], 2);
    const block = { code: 'no_number', reason: NO_NUMBER_HOLD };
    s.followup.senderReadiness.mockResolvedValue({ sms: block, voice: block });
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    expect(s.write).not.toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ currentStep: 3 }) }));
    expect(s.followup.holdOnce).toHaveBeenCalledWith('org-1', 'lead-1', `Step waits — ${NO_NUMBER_HOLD}`, 'followup', 'sms');
  });

  it('closes the lead out as unresponsive once the wait after the last step has passed in silence', async () => {
    const s = setup([smsStep('one'), smsStep('two')], 3);
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    expect(s.write).toHaveBeenCalledWith(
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
    expect(wait.write).toHaveBeenCalledWith({
      where: { id: 'enr-1' },
      data: expect.objectContaining({ currentStep: 3, nextActionAt: new Date(NOW.getTime() + 120 * 3_600_000) }),
    });

    const keep = setup([smsStep('one'), smsStep('two')], 3);
    keep.prisma.sequence.findUnique.mockResolvedValue({ steps: [smsStep('one'), smsStep('two')], closeOutHours: 48, closeOutUnresponsive: false } as any);
    await keep.execute();
    expect(keep.tx.lead.updateMany).not.toHaveBeenCalled();
    expect(keep.write).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'completed' }) }));
  });

  it("waits after the lead's last text as long as the organization set, and not at all at 0", async () => {
    const lastText = new Date(NOW.getTime() - 5 * 60_000);
    const longer = setup([smsStep('one'), smsStep('two')], 2);
    longer.followup.guardrailsFor.mockResolvedValue({ timeZone: 'UTC', quiet: undefined, skipDays: [], limits: { ...DEFAULT_LIMITS, chatQuietMinutes: 60 } } as any);
    longer.prisma.message.findFirst.mockResolvedValue({ createdAt: lastText });
    await longer.execute();
    expect(longer.write).toHaveBeenCalledWith({
      where: { id: 'enr-1' },
      data: { nextActionAt: new Date(lastText.getTime() + 60 * 60_000), attempts: 0, lockedBy: null, lockedAt: null },
    });

    const off = setup([smsStep('one'), smsStep('two')], 2);
    off.followup.guardrailsFor.mockResolvedValue({ timeZone: 'UTC', quiet: undefined, skipDays: [], limits: { ...DEFAULT_LIMITS, chatQuietMinutes: 0 } } as any);
    off.prisma.message.findFirst.mockResolvedValue({ createdAt: lastText });
    await off.execute();
    expect(off.sms.sendSms).toHaveBeenCalledWith('org-1', '+12895550100', 'two', expect.objectContaining({ outreach: true }));
  });

  it('does not close out a lead who replied during the wait', async () => {
    const s = setup([smsStep('one')], 2);
    s.prisma.lead.findUnique.mockResolvedValue({ firstName: 'Ana', phone: '+1', timezone: 'UTC', status: 'contacting', dncStatus: false, consentStatus: 'granted', automationPaused: true });
    await s.execute();
    expect(s.tx.lead.updateMany).not.toHaveBeenCalled();
    expect(s.write).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'paused' }) }));
  });

  it('holds the next step while the lead is texting, until the chat has been quiet a while', async () => {
    const s = setup([smsStep('one'), smsStep('two')], 1);
    const lastText = new Date(NOW.getTime() - 5 * 60_000);
    s.prisma.message.findFirst.mockResolvedValue({ createdAt: lastText });
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    expect(s.write).toHaveBeenCalledWith({
      where: { id: 'enr-1' },
      data: { nextActionAt: new Date(lastText.getTime() + CHAT_QUIET_MS), attempts: 0, lockedBy: null, lockedAt: null },
    });
    // Said in the lead's history, so a step that did not go out on its day is explained.
    expect(s.followup.holdOnce).toHaveBeenCalledWith('org-1', 'lead-1', expect.stringMatching(/the lead is texting.*quiet for \d+ min \(set in Contact rules\)/), 'followup');
  });

  it('a step due on a day the office does not contact leads waits, and the history says why', async () => {
    const s = setup([smsStep('one'), smsStep('two')], 1);
    s.followup.guardrailsFor.mockResolvedValue({ timeZone: 'UTC', quiet: undefined, skipDays: [NOW.getUTCDay()], limits: { ...DEFAULT_LIMITS } } as any);
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    expect(s.followup.holdOnce).toHaveBeenCalledWith('org-1', 'lead-1', "Waiting for the lead's contact window: A day you do not contact leads (Contact rules)", 'followup', 'sms');
  });
});

describe('FollowupRunner journey rules', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  const deferredTo = (s: ReturnType<typeof setup>) =>
    (s.write.mock.calls as any[]).map((c) => c[0].data.nextActionAt).filter(Boolean);
  /** A lead event the run wrote: directly, or a sequence move logged with it (followup.logMoves). */
  const loggedEvent = (s: ReturnType<typeof setup>, type: string) =>
    (s.prisma.leadEvent.create.mock.calls as any[]).some((c) => c[0].data.type === type) || moves(s).some((m) => m.type === type);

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
    expect(s.sms.sendSms).toHaveBeenCalledWith('org-1', '+12895550100', 'Hi Ana, still looking in Austin?', expect.objectContaining({ outreach: true }));
    expect(s.conversations.appendOurMessage).toHaveBeenCalledWith('org-1', '+12895550100', 'Hi Ana, still looking in Austin?');
  });

  describe('consent to text a Canadian number (CASL)', () => {
    const imported = { consentStatus: 'pending', consentAt: null, consentSource: null, createdAt: new Date('2026-01-01T00:00:00Z'), lastSubmissionAt: null, normalizedPhone: '+12895550100', phone: '+12895550100', leadSource: { provider: 'HUBSPOT', connectionMethod: 'SYNC' } };

    it('an imported Canadian lead with nothing on record: the text is skipped and said so, a person is asked, the sequence goes on', async () => {
      const s = setup([smsStep('Hi'), voiceStep()], 1);
      s.prisma.lead.findFirst.mockResolvedValue(imported);
      await s.execute();
      expect(s.sms.sendSms).not.toHaveBeenCalled();
      expect(s.events().find((e: any) => e.type === 'step_skipped')?.reason).toMatch(/CASL/);
      expect(s.followup.flagForPerson).toHaveBeenCalledWith('lead-1', CASL_CONSENT_REVIEW);
      expect(s.write).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ currentStep: 2 }) }));
    });

    it('a form inquiry past the office\'s months: skipped as run out; within them, or with express consent on record, the text goes', async () => {
      const lapsed = setup([smsStep('Hi')], 1);
      lapsed.prisma.lead.findFirst.mockResolvedValue({ ...imported, leadSource: { provider: 'TYPEFORM', connectionMethod: 'SYNC' }, lastSubmissionAt: new Date(Date.now() - 200 * 86_400_000) });
      await lapsed.execute();
      expect(lapsed.sms.sendSms).not.toHaveBeenCalled();
      expect(lapsed.events().find((e: any) => e.type === 'step_skipped')?.reason).toMatch(/ran out/);

      const fresh = setup([smsStep('Hi')], 1);
      fresh.prisma.lead.findFirst.mockResolvedValue({ ...imported, leadSource: { provider: 'TYPEFORM', connectionMethod: 'SYNC' }, lastSubmissionAt: new Date(Date.now() - 20 * 86_400_000) });
      await fresh.execute();
      expect(fresh.sms.sendSms).toHaveBeenCalledOnce();

      const recorded = setup([smsStep('Hi')], 1);
      recorded.prisma.lead.findFirst.mockResolvedValue(imported);
      recorded.prisma.consentRecord.findMany.mockResolvedValue([{ channel: 'all', purpose: 'marketing', basis: 'express', source: 'consent_review', obtainedAt: new Date('2025-01-01'), expiresAt: null, revokedAt: null }]);
      await recorded.execute();
      expect(recorded.sms.sendSms).toHaveBeenCalledOnce();
    });

    it('the office can switch the rule off; a US number is never checked', async () => {
      const off = setup([smsStep('Hi')], 1);
      off.followup.guardrailsFor.mockResolvedValue({ timeZone: 'UTC', quiet: undefined, skipDays: [], limits: { ...DEFAULT_LIMITS }, consent: { ...DEFAULT_CONSENT_POLICY, casl: { ...DEFAULT_CONSENT_POLICY.casl, enabled: false } } } as any);
      off.prisma.lead.findFirst.mockResolvedValue(imported);
      await off.execute();
      expect(off.sms.sendSms).toHaveBeenCalledOnce();

      const us = setup([smsStep('Hi')], 1);
      us.prisma.lead.findFirst.mockResolvedValue({ ...imported, normalizedPhone: '+12125550100' });
      await us.execute();
      expect(us.sms.sendSms).toHaveBeenCalledOnce();
    });
  });

  it("texts the lead's name as leadVariables cleaned it, never the raw field", async () => {
    const s = setup([{ ...smsStep('Hi {{firstName}}!') }], 1);
    s.prisma.lead.findUnique.mockResolvedValue({ firstName: 'Visit bit.ly/x', phone: '+12895550100', timezone: 'UTC', status: 'follow_up', dncStatus: false, consentStatus: 'granted', automationPaused: false });
    s.activity.leadVariables.mockResolvedValue({ firstName: 'there', location: '' });
    await s.execute();
    expect(s.sms.sendSms).toHaveBeenCalledWith('org-1', '+12895550100', 'Hi there!', expect.objectContaining({ outreach: true }));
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
    expect(s.write).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'stopped', stoppedReason: 'appointment_booked' }) }),
    );
  });

  it('looks at the lead once more right before sending: a pause that came in meanwhile holds the step', async () => {
    const s = setup([smsStep('one'), smsStep('two')], 2);
    const lead = { firstName: 'Ana', phone: '+12895550100', timezone: 'UTC', status: 'follow_up', dncStatus: false, consentStatus: 'granted', automationPaused: false };
    s.prisma.lead.findUnique.mockResolvedValueOnce(lead).mockResolvedValueOnce({ ...lead, automationPaused: true });
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    expect(s.write).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'paused' }) }));
  });

  it('after a conversation the sequence stops: the call scoring decides what comes next', async () => {
    const s = setup([voiceStep(), smsStep('two')], 2);
    s.prisma.call.findFirst.mockResolvedValue({ status: 'completed', disposition: 'connected', endedAt: NOW, createdAt: NOW, extractedIntel: { qualification: {} } });
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    expect(s.write).toHaveBeenCalledWith(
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
    expect(none.write).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ currentStep: 3 }) }));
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
    expect(s.write).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ currentStep: 3 }) }));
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
    const s = setup([smsStep('Hi'), { ...smsStep('Still there?'), onlyIf: { noReply: true } }], 2);
    // The chat check sees no recent text (quiet for long), the reply check sees one since enrolment.
    s.prisma.message.findFirst.mockImplementation(async (args: any) => (args.where.createdAt ? ({ id: 'm1' } as any) : null));
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
  });

  it('the first step always runs: a condition an old row still stores on it is not applied', async () => {
    const s = setup([{ ...smsStep('Hi there'), onlyIf: { noReply: true, lastCallMissed: true } }], 1);
    s.prisma.message.findFirst.mockImplementation(async (args: any) => (args.where.createdAt ? ({ id: 'm1' } as any) : null));
    await s.execute();
    expect(loggedEvent(s, 'step_skipped')).toBe(false);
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
    expect(s.write).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'completed' }) }),
    );
    expect(s.followup.flagForPerson).toHaveBeenCalledWith('lead-1', ANSWERED_REVIEW);
  });

  it('does not close out as unresponsive a lead who talked earlier in this sequence and rejoined it (F1)', async () => {
    const s = setup([smsStep('one'), voiceStep()], 3);
    // Nothing since the rejoin, but the run before it stopped because the lead talked.
    s.prisma.sequenceEnrollment.findFirst.mockResolvedValue({ id: 'enr-0' });
    await s.execute();
    expect(s.tx.lead.updateMany).not.toHaveBeenCalled();
    expect(s.write).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'completed' }) }));
    expect(s.followup.flagForPerson).toHaveBeenCalledWith('lead-1', ANSWERED_REVIEW);
    expect(s.followup.flagForPerson).not.toHaveBeenCalledWith('lead-1', NOT_REACHED_REVIEW);
    const asked = (s.prisma.sequenceEnrollment.findFirst.mock.calls[0] as unknown as [any])[0];
    expect(asked.where).toMatchObject({ leadId: 'lead-1', sequenceId: 'seq-1', status: 'stopped', stoppedReason: { in: ['lead_talked', 'callback_requested'] } });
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
    expect(s.write).toHaveBeenCalledWith(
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
    expect(s.write).toHaveBeenCalledWith(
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
    expect(s.write).toHaveBeenCalledWith({ where: { id: 'enr-1' }, data: { nextActionAt: NOW, attempts: 0, lockedBy: null, lockedAt: null } });
  });

  it('leaves a row alone when another server took its claim back while it waited in the batch', async () => {
    const s = setup([smsStep('one')], 1);
    s.prisma.sequenceEnrollment.updateMany.mockResolvedValue({ count: 0 });
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    expect(s.write).not.toHaveBeenCalled();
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
    await vi.waitFor(() =>
      expect(s.events().find((e: any) => e.type === 'step_sent')?.payload).toEqual({
        enrollmentId: 'enr-1',
        sequenceId: 'seq-1',
        sequenceVersion: 1,
        step: 1,
        stepId: 'step-a',
        attempt: 0,
        idempotencyKey: 'followup:enr-1:step-a:0',
        providerRef: 'msg-1',
      }),
    );
  });

  it("sends a step's text with the step's own key, so Telnyx never sends that step twice", async () => {
    const s = setup([{ ...smsStep('one'), id: 'step-a' }, smsStep('two')], 1);
    await s.execute();
    expect(s.sms.sendSms).toHaveBeenCalledWith('org-1', '+12895550100', 'one', { outreach: true, idempotencyKey: 'followup:enr-1:step-a:send' });
  });

  it('every try of a step goes to Telnyx under the same key (a retry after a lost answer is deduplicated), while each try is claimed under its own', async () => {
    const s = setup([{ ...smsStep('one'), id: 'step-a' }, smsStep('two')], 1);
    s.prisma.leadEvent.count.mockResolvedValue(1 as never); // one step_retry already: this is try 1
    await s.execute();
    expect(s.sms.sendSms).toHaveBeenCalledWith('org-1', '+12895550100', 'one', expect.objectContaining({ idempotencyKey: 'followup:enr-1:step-a:send' }));
    const claim = s.prisma.leadEvent.create.mock.calls.map((c: any[]) => c[0].data).find((d: any) => d.type === 'step_started');
    expect(claim.idempotencyKey).toBe('followup:enr-1:step-a:1');
  });

  it.each(['Hi {Foo}, still looking?', 'Hi {{nope}}, still looking?', 'Hi {{first_name}}!'])('a text saved with a placeholder that cannot be filled in is never sent: "%s" (QA M-8)', async (template) => {
    const s = setup([smsStep(template), smsStep('two')], 1);
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(s.events().some((e: any) => e.type === 'step_skipped' && /cannot be filled in/.test(e.reason))).toBe(true));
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
    expect(s.write).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'paused' }) }));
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
  const enrolment = (s: ReturnType<typeof setup>) => s.write.mock.calls.map((c: any[]) => c[0].data);

  it('tries a text again a minute later when Telnyx is down, without moving on or recording a failed text', async () => {
    const s = setup([smsStep('one'), smsStep('two')], 1);
    s.sms.sendSms.mockRejectedValueOnce(telnyx503);
    await s.execute();
    expect(enrolment(s)).toEqual([{ nextActionAt: new Date(NOW.getTime() + 60_000), attempts: 0, lockedBy: null, lockedAt: null }]);
    expect(s.events()).toContainEqual(expect.objectContaining({ type: 'step_retry', payload: expect.objectContaining({ enrollmentId: 'enr-1', sequenceId: 'seq-1', step: 1, attempt: 0 }) }));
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

  it('holds the step, without using it up, when Telnyx refuses the office key (F4)', async () => {
    const s = setup([smsStep('one'), smsStep('two')], 1);
    s.sms.sendSms.mockRejectedValueOnce(new Error('Telnyx POST /messages failed 401: {"errors":[{"code":"10009","title":"Authentication failed"}]}'));
    await s.execute();
    expect(enrolment(s)).toEqual([{ nextActionAt: new Date(NOW.getTime() + 5 * 60_000), attempts: 0, lockedBy: null, lockedAt: null }]);
    expect(s.followup.holdOnce).toHaveBeenCalledWith('org-1', 'lead-1', `Step waits — ${KEY_REJECTED_HOLD}`, 'followup', 'sms');
    expect(s.events()).not.toContainEqual(expect.objectContaining({ type: 'step_failed' }));
    expect(s.activity.recordSms).not.toHaveBeenCalled();
  });

  it('counts a reply that landed on another record with the same number: no "no reply yet" text mid-chat (S10)', async () => {
    const s = setup([smsStep('one'), { ...smsStep('nudge'), onlyIf: { noReply: true } }], 2);
    s.prisma.message.findFirst.mockImplementation(async (args: any) =>
      args?.where?.direction === 'inbound' && args.where.lead?.normalizedPhone === '+12895550100' && args.where.lead?.orgId === 'org-1' ? { id: 'm-other-record', createdAt: new Date(NOW.getTime() - 3 * 3_600_000) } : null,
    );
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    expect(s.events()).toContainEqual(expect.objectContaining({ type: 'step_skipped' }));
  });

  it('a step only test mode keeps from the number waits; the sequence is not ended or flagged (test servers)', async () => {
    const s = setup([smsStep('one'), smsStep('two')], 1);
    vi.stubEnv('CONTACT_ONLY_NUMBERS', '+15125550101');
    try {
      await s.execute();
    } finally {
      vi.unstubAllEnvs();
    }
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    expect(enrolment(s)).toEqual([{ nextActionAt: new Date(NOW.getTime() + 60 * 60_000), attempts: 0, lockedBy: null, lockedAt: null }]);
    expect(s.followup.flagIfNothingRuns).not.toHaveBeenCalled();
    expect(s.write).not.toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'stopped' }) }));
  });

  it('opts out a number Telnyx says replied STOP, and goes no further', async () => {
    const s = setup([smsStep('one'), smsStep('two')], 1);
    s.sms.sendSms.mockRejectedValueOnce(new OptedOutError('Telnyx refused the text: this number replied STOP to us (40300)'));
    await s.execute();
    expect(s.optOuts.optOut).toHaveBeenCalledWith('org-1', { leadId: 'lead-1' }, { source: 'sms_send', reason: expect.stringContaining('40300'), channel: 'sms' });
    expect(s.write).not.toHaveBeenCalled();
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
    expect(s.write).toHaveBeenCalledWith(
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
    expect(s.write).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'stopped', stoppedReason: 'number_not_allowed' }) }),
    );
    expect(moves(s).find((m) => m.type === 'sequence_stopped')?.reason).toContain('premium-rate');
    expect(s.activity.markInvalid).toHaveBeenCalledWith('lead-1', expect.stringContaining('premium-rate'));
    // Now invalid: nobody needs to decide anything, so no flag.
    expect(s.followup.flagIfNothingRuns).not.toHaveBeenCalled();
  });

  it('ends it for a country the office does not contact without marking the lead; sends once the country is added', async () => {
    const abroad = setup([smsStep('one')], 1);
    abroad.prisma.lead.findUnique.mockResolvedValue(leadWith('+919876543210'));
    // The office picked its countries (every country is contacted until it does).
    abroad.prisma.organizationSetting.findUnique.mockResolvedValue({ contactCountries: ['US', 'CA'] });
    await abroad.execute();
    expect(abroad.sms.sendSms).not.toHaveBeenCalled();
    expect(abroad.activity.markInvalid).not.toHaveBeenCalled();
    expect(moves(abroad).find((m) => m.type === 'sequence_stopped')?.reason).toContain('India');
    // Nothing else will reach the lead: a person is told (approving after the country is added carries on).
    expect(abroad.followup.flagIfNothingRuns).toHaveBeenCalledWith('org-1', 'lead-1', COUNTRY_STOPPED_REVIEW);

    const added = setup([smsStep('one')], 1);
    added.prisma.lead.findUnique.mockResolvedValue(leadWith('+919876543210'));
    added.prisma.organizationSetting.findUnique.mockResolvedValue({ contactCountries: ['US', 'IN'] });
    await added.execute();
    expect(added.sms.sendSms).toHaveBeenCalledTimes(1);
  });
});

describe('FollowupRunner execution safety', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  const duplicate = () => new Prisma.PrismaClientKnownRequestError('Unique constraint failed on idempotency_key', { code: 'P2002', clientVersion: 'test' });

  it('a step another run already started (a restart, a lost lease) is never sent twice, and the history says whether it went out', async () => {
    const s = setup([{ ...smsStep('one'), id: 'step-a' }, smsStep('two')], 1);
    s.prisma.leadEvent.create.mockImplementation((async (args: any) => {
      if (args.data.type === 'step_started') throw duplicate();
      return {};
    }) as any);
    s.prisma.leadEvent.findFirst.mockImplementation((async (args: any) => (args?.where?.idempotencyKey ? { createdAt: new Date(NOW.getTime() - 60_000) } : null)) as any);
    // A text to the lead is on record since that claim: it went out.
    s.prisma.message.findFirst.mockImplementation((async (args: any) => (args?.where?.direction === 'outbound' && args?.where?.createdAt ? { id: 'm-1' } : null)) as any);
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(s.events().find((e: any) => e.type === 'step_skipped')?.reason).toMatch(/already went out before a restart/));
    // The run moves on to the next step.
    expect(s.write).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ currentStep: 2 }) }));
  });

  it("queues a step's call under its step id, so a renumbered step is still a new call (S7)", async () => {
    const s = setup([{ ...voiceStep(), id: 'step-call' }, smsStep('two')], 1);
    await s.execute();
    expect(s.calls.enqueue).toHaveBeenCalledWith(expect.objectContaining({ enrollmentId: 'enr-1', step: 1, stepId: 'step-call' }), { dedupeKey: 'followup:enr-1:step-call' });
  });

  it('claims each try of a step under its own key before sending', async () => {
    const s = setup([{ ...smsStep('one'), id: 'step-a' }, smsStep('two')], 1);
    await s.execute();
    const claim = s.prisma.leadEvent.create.mock.calls.map((c: any[]) => c[0].data).find((d: any) => d.type === 'step_started');
    expect(claim).toMatchObject({ idempotencyKey: 'followup:enr-1:step-a:0', payload: expect.objectContaining({ enrollmentId: 'enr-1', sequenceVersion: 1, step: 1 }) });
    expect(s.prisma.leadEvent.create.mock.invocationCallOrder[0]).toBeLessThan(s.sms.sendSms.mock.invocationCallOrder[0]);
  });

  describe('a step a run claimed and never finished (the server stopped between the claim and the send)', () => {
    const claimedAgo = (s: ReturnType<typeof setup>, ms: number) => {
      s.prisma.leadEvent.create.mockImplementation((async (args: any) => {
        if (args.data.type === 'step_started') throw duplicate();
        return {};
      }) as any);
      s.prisma.leadEvent.findFirst.mockImplementation((async (args: any) => (args?.where?.idempotencyKey ? { createdAt: new Date(NOW.getTime() - ms) } : null)) as any);
    };

    it('nothing on record as sent, claimed minutes ago: sent again under the SAME key, so a first send that did get out is answered by Telnyx, not repeated', async () => {
      const s = setup([{ ...smsStep('one'), id: 'step-a' }, smsStep('two')], 1);
      claimedAgo(s, 5 * 60_000);
      await s.execute();
      expect(s.sms.sendSms).toHaveBeenCalledTimes(1);
      expect(s.sms.sendSms).toHaveBeenCalledWith('org-1', '+12895550100', 'one', { outreach: true, idempotencyKey: 'followup:enr-1:step-a:send' });
      await vi.waitFor(() => expect(s.events().find((e: any) => e.type === 'step_sent')?.payload).toMatchObject({ resumed: true }));
      expect(s.followup.flagForPerson).not.toHaveBeenCalled();
    });

    it('a call step is queued again under the same job key, which the call queue ignores when the first job exists', async () => {
      const s = setup([voiceStep(), smsStep('two')], 1);
      claimedAgo(s, 5 * 60_000);
      await s.execute();
      expect(s.calls.enqueue).toHaveBeenCalledWith(expect.objectContaining({ enrollmentId: 'enr-1', step: 1 }), { dedupeKey: 'followup:enr-1:1' });
    });

    it('claimed too long ago to be deduplicated, nothing on record: not sent, and a person is asked to check', async () => {
      const s = setup([{ ...smsStep('one'), id: 'step-a' }, smsStep('two')], 1);
      claimedAgo(s, 13 * 3_600_000);
      await s.execute();
      expect(s.sms.sendSms).not.toHaveBeenCalled();
      expect(s.followup.flagForPerson).toHaveBeenCalledWith('lead-1', STEP_UNCERTAIN_REVIEW);
      await vi.waitFor(() => expect(s.events().find((e: any) => e.type === 'step_skipped')?.reason).toMatch(/not on record as sent/));
    });
  });

  describe('a callback the lead asked for comes first, however they got into the sequence', () => {
    it('no step goes while the callback is ahead; the step looks again in a few minutes', async () => {
      const s = setup([smsStep('one'), smsStep('two')], 1);
      s.prisma.lead.findUnique.mockResolvedValue({ firstName: 'Ana', phone: '+12895550100', timezone: 'UTC', status: 'follow_up', dncStatus: false, consentStatus: 'granted', automationPaused: false, callbackAt: new Date(NOW.getTime() + 2 * 3_600_000) } as any);
      await s.execute();
      expect(s.sms.sendSms).not.toHaveBeenCalled();
      expect(s.followup.holdOnce).toHaveBeenCalledWith('org-1', 'lead-1', expect.stringContaining('callback the lead asked for'), 'followup');
      expect(s.write).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ nextActionAt: new Date(NOW.getTime() + 5 * 60_000) }) }));
    });

    it('half an hour after its time it holds nothing (made, moved or given up by then)', async () => {
      const s = setup([smsStep('one'), smsStep('two')], 1);
      s.prisma.lead.findUnique.mockResolvedValue({ firstName: 'Ana', phone: '+12895550100', timezone: 'UTC', status: 'follow_up', dncStatus: false, consentStatus: 'granted', automationPaused: false, callbackAt: new Date(NOW.getTime() - 31 * 60_000) } as any);
      await s.execute();
      expect(s.sms.sendSms).toHaveBeenCalledTimes(1);
    });
  });

  describe("a call step's job still waiting in the queue (a bulk add keeping every slot busy)", () => {
    const queuedAgo = (s: ReturnType<typeof setup>, ms: number) =>
      s.prisma.leadEvent.findFirst.mockImplementation((async (args: any) =>
        args?.where?.type?.in?.includes('step_retry') ? { createdAt: new Date(NOW.getTime() - ms), payload: { providerRef: 'call-job-9' } } : null) as any);

    it('holds the next step past the half hour while the job is still to run: no second call beside it, no text before it', async () => {
      const s = setup([voiceStep(), voiceStep()], 2);
      queuedAgo(s, 45 * 60_000);
      s.calls.isPending.mockResolvedValue(true);
      await s.execute();
      expect(s.calls.isPending).toHaveBeenCalledWith('call-job-9');
      expect(s.calls.enqueue).not.toHaveBeenCalled();
    });

    it('goes on once the job is done or gone', async () => {
      const s = setup([voiceStep(), voiceStep()], 2);
      queuedAgo(s, 45 * 60_000);
      s.calls.isPending.mockResolvedValue(false);
      await s.execute();
      expect(s.calls.enqueue).toHaveBeenCalledTimes(1);
    });

    it('the queue not answering is taken as done (the half-hour rule as before), never as a reason to hold for ever', async () => {
      const s = setup([voiceStep(), voiceStep()], 2);
      queuedAgo(s, 45 * 60_000);
      s.calls.isPending.mockRejectedValue(new Error('The call queue is unavailable'));
      await s.execute();
      expect(s.calls.enqueue).toHaveBeenCalledTimes(1);
    });
  });

  it("moves to the next step only from the step it worked on: steps saved meanwhile renumber the enrolment, and the run's write must not land on that", async () => {
    const s = setup([smsStep('one'), smsStep('two')], 1);
    await s.execute();
    const advance = s.prisma.sequenceEnrollment.updateMany.mock.calls.map((c: any[]) => c[0]).find((a: any) => a.data.currentStep === 2);
    expect(advance.where).toMatchObject({ id: 'enr-1', currentStep: 1, status: 'active' });
  });

  it('a stop that came in while the run worked wins: the lead is not marked unresponsive by a run that no longer owns it', async () => {
    const s = setup([smsStep('one'), smsStep('two')], 3);
    // The guarded write finds the enrolment no longer active and ours (someone stopped it).
    s.tx.sequenceEnrollment.updateManyAndReturn.mockResolvedValue([] as any);
    await s.execute();
    expect(s.tx.lead.updateMany).not.toHaveBeenCalled();
  });

  it('every write the run makes is guarded by its claim: active, and still held by this server', async () => {
    const s = setup([smsStep('one'), smsStep('two')], 1);
    await s.execute();
    // (The lease refresh, which only touches lockedAt, is the claim check itself.)
    const guarded = s.prisma.sequenceEnrollment.updateMany.mock.calls
      .map((c: any[]) => c[0])
      .filter((a: any) => !(Object.keys(a.data).length === 1 && 'lockedAt' in a.data))
      .map((a: any) => a.where);
    expect(guarded.length).toBeGreaterThan(0);
    for (const where of guarded) expect(where).toMatchObject({ id: 'enr-1', status: 'active', lockedBy: expect.any(String) });
  });

  describe('a call that failed on the provider side (not a missed call)', () => {
    const failedCall = { status: 'no_answer', disposition: 'failed', endedAt: NOW, createdAt: NOW };
    const textIfMissed = { ...smsStep('Sorry I missed you'), onlyIf: { lastCallMissed: true } };

    it('is placed once more, for the same enrolment and step, before the step after it is decided', async () => {
      const s = setup([{ ...voiceStep(), voicePrompt: 'call back' }, textIfMissed], 2);
      s.prisma.call.findFirst.mockResolvedValue(failedCall);
      await s.execute();
      expect(s.calls.schedule).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'followup', sequenceId: 'seq-1', enrollmentId: 'enr-1', step: 1, context: 'call back' }),
        new Date(NOW.getTime() + 10 * 60_000),
        'followup:enr-1:1:provider-retry',
      );
      expect(s.sms.sendSms).not.toHaveBeenCalled();
      expect(s.events()).toContainEqual(expect.objectContaining({ type: 'step_retry', channel: 'voice' }));
      expect(s.write).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ nextActionAt: new Date(NOW.getTime() + 10 * 60_000 + 30_000) }) }));
    });

    it('only once: after the retry failed too, "text if missed" is skipped as not a missed call', async () => {
      const s = setup([voiceStep(), textIfMissed, smsStep('three')], 2);
      s.prisma.call.findFirst.mockResolvedValue(failedCall);
      s.prisma.leadEvent.findFirst.mockImplementation((async (args: any) => (args?.where?.type === 'step_retry' ? { id: 'ev-retry' } : null)) as any);
      await s.execute();
      expect(s.calls.schedule).not.toHaveBeenCalled();
      expect(s.sms.sendSms).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(s.events().find((e: any) => e.type === 'step_skipped')?.reason).toMatch(/never reached the lead/));
    });
  });

  it('gives up after its last try: stopped as failed, logged, and a person is flagged', async () => {
    const s = setup([smsStep('one'), smsStep('two')], 1);
    s.followup.guardrailsFor.mockRejectedValue(new Error('database went away'));
    const runner = s.runner as any;
    await runner.execute({ id: 'enr-1', organization_id: 'org-1', lead_id: 'lead-1', sequence_id: 'seq-1', current_step: 1, attempts: 6, enrolled_at: new Date('2026-10-25T10:00:00Z') });
    expect(s.write).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'stopped', stoppedReason: 'failed' }) }));
    expect(moves(s)).toContainEqual(expect.objectContaining({ type: 'sequence_stopped', reasonCode: 'failed' }));
    expect(s.followup.flagForPerson).toHaveBeenCalledWith('lead-1', STEP_FAILED_FOLLOWUP_REVIEW);
  });

  it('before its last try it backs off, and only while the run still holds it', async () => {
    const s = setup([smsStep('one'), smsStep('two')], 1);
    s.followup.guardrailsFor.mockRejectedValue(new Error('database went away'));
    await s.execute();
    const backoff = s.prisma.sequenceEnrollment.updateMany.mock.calls.map((c: any[]) => c[0]).find((a: any) => a.data.lastError);
    expect(backoff.where).toMatchObject({ id: 'enr-1', lockedBy: expect.any(String) });
    expect(backoff.data.nextActionAt).toEqual(new Date(NOW.getTime() + 2 * 60_000));
    expect(s.followup.flagForPerson).not.toHaveBeenCalled();
  });

  describe('an office that sends only to leads with consent on record', () => {
    const recordedOnly = (s: ReturnType<typeof setup>) =>
      s.followup.guardrailsFor.mockResolvedValue({ timeZone: 'UTC', quiet: undefined, skipDays: [], limits: { ...DEFAULT_LIMITS }, consent: { sms: 'recorded', voice: 'any' } } as any);

    it('holds the step for a lead without it, asks a person once, and looks again in an hour', async () => {
      const s = setup([smsStep('one'), smsStep('two')], 1);
      recordedOnly(s);
      s.followup.holdOnce.mockResolvedValue(true as any);
      s.prisma.lead.findUnique.mockResolvedValue({ firstName: 'Ana', phone: '+12895550100', timezone: 'UTC', status: 'follow_up', dncStatus: false, consentStatus: 'pending', automationPaused: false } as any);
      await s.execute();
      expect(s.sms.sendSms).not.toHaveBeenCalled();
      expect(s.followup.flagForPerson).toHaveBeenCalledWith('lead-1', CONSENT_POLICY_REVIEW);
      expect(s.write).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ nextActionAt: new Date(NOW.getTime() + 60 * 60_000) }) }));
    });

    it('sends to a lead whose consent is recorded', async () => {
      const s = setup([smsStep('one'), smsStep('two')], 1);
      recordedOnly(s);
      await s.execute();
      expect(s.sms.sendSms).toHaveBeenCalled();
    });
  });

  it('a lead waiting in Needs review gets nothing: its step waits and is looked at again, the sequence is not stopped (M-9)', async () => {
    const s = setup([smsStep('one'), smsStep('two')], 1);
    s.prisma.lead.findUnique.mockResolvedValue({ firstName: 'Ana', phone: '+12895550100', normalizedPhone: '+12895550100', timezone: 'UTC', status: 'follow_up', dncStatus: false, consentStatus: 'granted', automationPaused: false, needsReview: true } as any);
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    expect(s.followup.holdOnce).toHaveBeenCalledWith('org-1', 'lead-1', expect.stringContaining('Needs review'), 'followup');
    expect(s.write).not.toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'stopped' }) }));
    expect(s.write).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ nextActionAt: expect.any(Date) }) }));
  });

  it('a lead who opted out on another record (the phone is suppressed) gets nothing, and the sequence ends', async () => {
    const s = setup([smsStep('one'), smsStep('two')], 1);
    s.prisma.contactSuppression.findMany.mockResolvedValue([{ normalizedPhone: '+12895550100' }]);
    s.prisma.lead.findUnique.mockResolvedValue({ firstName: 'Ana', phone: '+12895550100', normalizedPhone: '+12895550100', timezone: 'UTC', status: 'follow_up', dncStatus: false, consentStatus: 'granted', automationPaused: false } as any);
    await s.execute();
    expect(s.sms.sendSms).not.toHaveBeenCalled();
    expect(s.write).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'stopped', stoppedReason: 'opted_out' }) }));
  });
});
