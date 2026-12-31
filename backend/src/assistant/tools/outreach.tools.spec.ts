import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/auth/auth.types';
import { fakeRefs } from './fake-refs.test';
import { enrollRefusal, outreachTools } from './outreach.tools';

const ORG = 'org-1';
const LEAD = 'lead-1';
const SEQ = 'seq-1';
const NOON_AUSTIN = new Date('2026-11-25T18:00:00Z');

const owner: AuthContext = { userId: 'owner-1', organizationId: ORG, sessionId: 's', roleIds: [], permissions: ['dashboard.view', 'lead.view', 'call.view', 'conversation.view', 'appointment.view', 'duplicate.view', 'lead.edit', 'lead.outreach', 'duplicate.merge', 'call_assistant.view', 'followup.view', 'call_assistant.edit', 'followup.create', 'followup.edit', 'followup.delete'] };

const baseLead = {
  id: LEAD,
  firstName: 'Maria',
  lastName: 'Lopez',
  phone: '(512) 555-0101',
  normalizedPhone: '+15125550101',
  timezone: 'America/Chicago',
  dncStatus: false,
  consentStatus: 'granted',
  assignedToId: null as string | null,
  leadSource: null,
  takenOverById: null as string | null,
  takenOverBy: null,
  status: 'contacting',
  automationPaused: false,
  firstContactAt: null as Date | null,
  callbackAt: null as Date | null,
  textBackAt: null as Date | null,
  updatedAt: NOON_AUSTIN,
};

const sequence = {
  id: SEQ,
  name: 'Nurture 30',
  description: 'Gentle check-ins',
  status: 'active',
  enrollTriggers: ['needs_time'],
  activeCount: 4,
  steps: [
    { stepOrder: 1, actionType: 'sms', delayMinutes: 0 },
    { stepOrder: 2, actionType: 'voice', delayMinutes: 2 * 24 * 60 },
  ],
};

function setup(opts: { lead?: Partial<typeof baseLead>; enrollments?: object[]; running?: boolean; canReach?: boolean; abroad?: string; skipped?: object[]; firstContactAfterEnroll?: boolean } = {}) {
  const lead = { ...baseLead, ...opts.lead };
  const tx = {
    lead: { update: vi.fn(async () => ({})) },
  };
  const prisma = {
    lead: {
      findFirst: vi.fn(async (args: any) =>
        args?.select?.firstContactAt && Object.keys(args.select).length === 1
          ? { firstContactAt: opts.firstContactAfterEnroll === false ? null : NOON_AUSTIN }
          : lead,
      ),
      update: vi.fn(async () => ({})),
    },
    sequenceEnrollment: {
      findMany: vi.fn(async () => opts.enrollments ?? []),
      findFirst: vi.fn(async () => (opts.enrollments?.[0] ?? null)),
    },
    contactSuppression: { findMany: vi.fn(async () => []) },
    message: { create: vi.fn(async () => ({ id: 'msg-1' })), update: vi.fn(async () => ({})) },
    user: { findFirst: vi.fn(async () => ({ firstName: 'Sunny', lastName: 'Patel', email: 's@x.test' })) },
    $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const followup = {
    guardrailsFor: vi.fn(async () => ({ timeZone: 'America/Chicago', quiet: { start: '21:00', end: '08:00' }, skipDays: [], limits: {} })),
    stopForLead: vi.fn(async () => 1),
    listSequences: vi.fn(async () => [sequence]),
    getSequence: vi.fn(async () => sequence),
    enrollLeads: vi.fn(async (_o: string, _s: string, input: { dryRun?: boolean }) =>
      input.dryRun ? { matched: 1, enrolled: 0, skipped: opts.skipped ?? [], dryRun: true } : { matched: 1, enrolled: 1, skipped: [], dryRun: false },
    ),
  };
  const state = { quietly: vi.fn(), record: vi.fn(async () => undefined) };
  const events = { publish: vi.fn() };
  const control = {
    pausePlan: vi.fn(async () => ({ lead, lines: ['The outreach strategy, from its next step', 'Sequence "Nurture 30", at step 2'], notes: ['If the lead texts, the AI still answers.'] })),
    pause: vi.fn(async () => ({ paused: true, sequences: 1 })),
    resumePlan: vi.fn(async () => ({ lead, lines: ['The outreach strategy goes on from its next step'], notes: ['The text the AI promised passed during the pause and is not sent.'], snapshot: null })),
    resume: vi.fn(async () => ({ strategy: 'continued', sequences: 0, textBackRestored: false })),
  };
  const deps = {
    prisma,
    control,
    engine: {
      setStatus: vi.fn(async () => true),
      enroll: vi.fn(async () => undefined),
      canReachLeads: vi.fn(async () => opts.canReach ?? true),
      countryRefusal: vi.fn(async () => (opts.abroad ? { kind: 'country' as const, reason: opts.abroad } : null)),
      isRunning: vi.fn(() => opts.running ?? false),
      stopStrategy: vi.fn(),
    },
    strategies: { getStrategy: vi.fn(async () => ({ name: 'Speed to lead', steps: [{}, {}, {}, {}, {}] })) },
    followup,
    text: {
      prisma,
      sms: { sendSms: vi.fn(async (_o: string, _t: string, text: string) => ({ id: 'tx-1', text })) },
      conversations: { appendToChat: vi.fn(async () => undefined) },
      optOuts: { optOut: vi.fn() },
      followup,
      state,
      events,
    },
  };
  const tools = Object.fromEntries(outreachTools(deps as never).map((t) => [t.name, t as any]));
  const refs = fakeRefs();
  return { deps, prisma, tx, tools, refs, ctx: { auth: owner, refs } };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOON_AUSTIN);
});
afterEach(() => vi.useRealTimers());

async function withLead(s: ReturnType<typeof setup>) {
  await s.refs.issue('lead', [LEAD]);
  return s;
}

/** The user's own lead, in a chat they took over: the only place their own text may go. */
const MINE = { assignedToId: 'owner-1', takenOverById: 'owner-1' };

describe('text_send', () => {
  it('shows the number and the exact words, then sends exactly those', async () => {
    const s = await withLead(setup({ lead: MINE }));
    const input = { lead: 'L1', text: 'Hi Maria, are you free for a call tomorrow?' };
    const card = await s.tools.text_send.preview(s.ctx, input);
    expect(card.title).toBe('Text Maria Lopez');
    expect(card.changes).toEqual([
      { field: 'To', from: null, to: '(512) 555-0101' },
      { field: 'Message', from: null, to: input.text },
    ]);
    expect(await s.tools.text_send.run(s.ctx, input)).toEqual({ sent: true, lead: 'L1' });
    expect(s.deps.text.sms.sendSms).toHaveBeenCalledWith(ORG, '(512) 555-0101', input.text, { outreach: true });
  });

  it('checks again at send time: a card approved after quiet hours began sends nothing', async () => {
    const s = await withLead(setup({ lead: MINE }));
    const input = { lead: 'L1', text: 'Hi Maria' };
    await s.tools.text_send.preview(s.ctx, input);
    vi.setSystemTime(new Date('2026-11-26T04:00:00Z'));
    await expect(s.tools.text_send.run(s.ctx, input)).rejects.toThrow(/^Not sent\. It is outside texting hours/);
    expect(s.deps.text.sms.sendSms).not.toHaveBeenCalled();
  });

  it('refuses a do-not-contact lead before any card, and says that, not "take over first"', async () => {
    const dnc = await withLead(setup({ lead: { dncStatus: true } }));
    await expect(dnc.tools.text_send.preview(dnc.ctx, { lead: 'L1', text: 'Hi' })).rejects.toThrow(/not to be contacted/);
  });

  it('texts a lead whose consent is only pending: it came in by itself (form, app or file)', async () => {
    const pending = await withLead(setup({ lead: { ...MINE, consentStatus: 'pending' } }));
    await expect(pending.tools.text_send.preview(pending.ctx, { lead: 'L1', text: 'Hi' })).resolves.toMatchObject({ title: 'Text Maria Lopez' });
  });

  it('is not a way around Take over: an owner cannot text a lead that is not theirs', async () => {
    const s = await withLead(setup());
    await expect(s.tools.text_send.preview(s.ctx, { lead: 'L1', text: 'Hi' })).rejects.toThrow(/Only the agent a lead is assigned to can text the lead personally/);
    const someoneElse = await withLead(setup({ lead: { assignedToId: 'agent-2' } }));
    await expect(someoneElse.tools.text_send.preview(someoneElse.ctx, { lead: 'L1', text: 'Hi' })).rejects.toThrow(/not assigned to this user/);
    expect(s.deps.text.sms.sendSms).not.toHaveBeenCalled();
  });

  it('asks the assigned agent to take the chat over first', async () => {
    const s = await withLead(setup({ lead: { assignedToId: 'owner-1' } }));
    await expect(s.tools.text_send.preview(s.ctx, { lead: 'L1', text: 'Hi' })).rejects.toThrow(/click Take over chat/);
  });

  it('sends nothing when the chat was handed back while the card waited', async () => {
    const s = await withLead(setup({ lead: MINE }));
    const input = { lead: 'L1', text: 'Hi Maria' };
    await s.tools.text_send.preview(s.ctx, input);
    s.prisma.lead.findFirst.mockImplementation(async () => ({ ...baseLead, assignedToId: 'owner-1', takenOverById: null }) as never);
    await expect(s.tools.text_send.run(s.ctx, input)).rejects.toThrow(/^Not sent\. A person can text a lead only after taking over/);
    expect(s.deps.text.sms.sendSms).not.toHaveBeenCalled();
  });

  it('needs no permission of its own: holding the chat is the permission', () => {
    expect(setup().tools.text_send.permissions).toEqual([]);
  });
});

describe('lead_set_status', () => {
  it('shows the move and what it stops, and records the confirming person', async () => {
    const s = await withLead(setup());
    const card = await s.tools.lead_set_status.preview(s.ctx, { lead: 'L1', status: 'not_interested', reason: 'Bought elsewhere' });
    expect(card.changes).toEqual([
      { field: 'Status', from: 'Contacting', to: 'Not interested' },
      { field: 'Reason', from: null, to: 'Bought elsewhere' },
    ]);
    expect(card.summary).toMatch(/outreach and follow-up sequences for this lead stop/);
    await s.tools.lead_set_status.run(s.ctx, { lead: 'L1', status: 'not_interested', reason: 'Bought elsewhere' });
    expect(s.deps.engine.setStatus).toHaveBeenCalledWith(ORG, LEAD, 'not_interested', 'Bought elsewhere', {
      followUpReason: undefined,
      actor: { type: 'user', id: 'owner-1' },
      source: 'assistant',
    });
  });

  it('passes the follow-up reason only with follow-up', async () => {
    const s = await withLead(setup());
    await s.tools.lead_set_status.run(s.ctx, { lead: 'L1', status: 'follow_up', followUpReason: 'needs_time' });
    expect((s.deps.engine.setStatus.mock.calls[0] as any[])[4].followUpReason).toBe('needs_time');
  });

  it('refuses a move to the status the lead already has', async () => {
    const s = await withLead(setup());
    await expect(s.tools.lead_set_status.preview(s.ctx, { lead: 'L1', status: 'contacting' })).rejects.toThrow(/already Contacting/);
  });
});

describe('outreach_start', () => {
  it('names the strategy on the card and starts it', async () => {
    const s = await withLead(setup());
    const card = await s.tools.outreach_start.preview(s.ctx, { lead: 'L1' });
    expect(card.changes).toEqual([{ field: 'Strategy', from: null, to: 'Speed to lead (5 steps)' }]);
    expect(await s.tools.outreach_start.run(s.ctx, { lead: 'L1' })).toEqual({ started: true });
    expect(s.deps.engine.enroll).toHaveBeenCalledWith(ORG, LEAD);
  });

  it('refuses a lead already contacted, a paused one, and an office with no number', async () => {
    const started = await withLead(setup({ lead: { firstContactAt: new Date('2026-11-20T10:00:00Z') } }));
    await expect(started.tools.outreach_start.preview(started.ctx, { lead: 'L1' })).rejects.toThrow(/already started for this lead on 2026-11-20/);
    const paused = await withLead(setup({ lead: { automationPaused: true } }));
    await expect(paused.tools.outreach_start.preview(paused.ctx, { lead: 'L1' })).rejects.toThrow(/on hold for this lead.*saved without calling.*outreach_resume/);
    const noNumber = await withLead(setup({ canReach: false }));
    await expect(noNumber.tools.outreach_start.preview(noNumber.ctx, { lead: 'L1' })).rejects.toThrow(/Connect a phone number/);
  });

  it('refuses a number in a country the office does not contact, and says how to add it', async () => {
    const s = await withLead(setup({ abroad: 'This number is in India, which is not one of the countries your office contacts.' }));
    await expect(s.tools.outreach_start.preview(s.ctx, { lead: 'L1' })).rejects.toThrow(/India, which is not one of the countries/);
    expect(s.deps.engine.countryRefusal).toHaveBeenCalledWith(ORG, '(512) 555-0101');
  });

  it('says so when the engine did not start it', async () => {
    const s = await withLead(setup({ firstContactAfterEnroll: false }));
    await expect(s.tools.outreach_start.run(s.ctx, { lead: 'L1' })).rejects.toThrow(/did not start/);
  });
});

describe('outreach pause and resume', () => {
  it('shows what the pause holds and pauses as the confirming person, from the assistant', async () => {
    const s = await withLead(setup());
    const card = await s.tools.outreach_pause.preview(s.ctx, { lead: 'L1', reason: 'On holiday' });
    expect(s.deps.control.pausePlan).toHaveBeenCalledWith(owner, LEAD);
    expect(card.changes).toEqual([
      { field: 'Pauses', from: null, to: 'The outreach strategy, from its next step; Sequence "Nurture 30", at step 2' },
      { field: 'Reason', from: null, to: 'On holiday' },
    ]);
    expect(card.summary).toBe('If the lead texts, the AI still answers. Resume it any time.');
    expect(card.entity).toEqual({ type: 'lead', id: LEAD, version: NOON_AUSTIN });
    await s.tools.outreach_pause.run(s.ctx, { lead: 'L1', reason: 'On holiday' });
    expect(s.deps.control.pause).toHaveBeenCalledWith(owner, LEAD, { source: 'assistant', reason: 'On holiday' });
  });

  it('shows what a resume restarts and what it cannot bring back', async () => {
    const s = await withLead(setup());
    const card = await s.tools.outreach_resume.preview(s.ctx, { lead: 'L1' });
    expect(card.changes).toEqual([{ field: 'Restarts', from: null, to: 'The outreach strategy goes on from its next step' }]);
    expect(card.summary).toBe('The text the AI promised passed during the pause and is not sent.');
    expect(await s.tools.outreach_resume.run(s.ctx, { lead: 'L1' })).toEqual({ resumed: true, strategy: 'continued', sequences: 0, textBackRestored: false });
    expect(s.deps.control.resume).toHaveBeenCalledWith(owner, LEAD, { source: 'assistant' });
  });

  it('passes on why there is nothing to pause', async () => {
    const s = await withLead(setup());
    s.deps.control.pausePlan.mockRejectedValueOnce(new Error('Outreach is already paused for this lead.'));
    await expect(s.tools.outreach_pause.preview(s.ctx, { lead: 'L1' })).rejects.toThrow(/already paused/);
  });
});

describe('sequences', () => {
  it('lists sequences as refs with their steps in words', async () => {
    const s = setup();
    expect(await s.tools.sequence_list.run(s.ctx, {})).toEqual([
      { ref: 'S1', name: 'Nurture 30', description: 'Gentle check-ins', status: 'active', startsWhen: ['needs_time'], steps: ['text right away', 'AI call after 2 days'], leadsActive: 4 },
    ]);
  });

  it('adds one lead after the checks, and says when the first step goes', async () => {
    const s = await withLead(setup());
    await s.refs.issue('sequence', [SEQ]);
    const card = await s.tools.sequence_enroll.preview(s.ctx, { lead: 'L1', sequence: 'S1' });
    expect(card.summary).toMatch(/first text goes right away/);
    expect(await s.tools.sequence_enroll.run(s.ctx, { lead: 'L1', sequence: 'S1' })).toEqual({ enrolled: true });
    // Not lead.view_all: only a lead of their own can be added.
    expect(s.deps.followup.enrollLeads).toHaveBeenLastCalledWith(ORG, SEQ, { leadIds: [LEAD] }, 'owner-1', { assignedToId: 'owner-1' });
  });

  it('refuses a lead already in a sequence, or still in the strategy', async () => {
    const inOne = await withLead(setup({ enrollments: [{ sequence: { name: 'Nurture 30' } }] }));
    await inOne.refs.issue('sequence', [SEQ]);
    await expect(inOne.tools.sequence_enroll.preview(inOne.ctx, { lead: 'L1', sequence: 'S1' })).rejects.toThrow(/already in "Nurture 30"/);

    const inStrategy = await withLead(setup({ skipped: [{ leadId: LEAD, leadName: 'Maria Lopez', reason: 'in_strategy' }] }));
    await inStrategy.refs.issue('sequence', [SEQ]);
    await expect(inStrategy.tools.sequence_enroll.preview(inStrategy.ctx, { lead: 'L1', sequence: 'S1' })).rejects.toThrow(/still in the AI outreach strategy/);
  });

  it('refuses a lead that already reached a result, and says how to go on', async () => {
    const done = await withLead(setup({ skipped: [{ leadId: LEAD, leadName: 'Maria Lopez', reason: 'outcome_status' }] }));
    await done.refs.issue('sequence', [SEQ]);
    await expect(done.tools.sequence_enroll.preview(done.ctx, { lead: 'L1', sequence: 'S1' })).rejects.toThrow(/already reached a result.*Change the status first/);
  });
});

describe('why a lead cannot join a sequence', () => {
  it('is said in plain words, never as a code', () => {
    for (const reason of ['needs_review', 'no_phone', 'already_enrolled', 'dnc', 'consent_revoked', 'in_strategy', 'outcome_status', 'number_not_allowed', 'not_found', undefined, 'something_new']) {
      const text = enrollRefusal(reason);
      expect(text).not.toMatch(/_/);
      expect(text.length).toBeGreaterThan(20);
    }
    expect(enrollRefusal('needs_review')).toMatch(/Import Review/);
    expect(enrollRefusal('no_phone')).toMatch(/no phone number/);
  });
});
