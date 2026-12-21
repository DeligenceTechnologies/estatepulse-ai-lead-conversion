import { describe, expect, it, vi } from 'vitest';
import { CHAT_ANSWERED_REVIEW } from '@/followup/followup.service';
import { ChatOutcomeService, engaged } from './chat-outcome.service';
import { STRANGER_REVIEW } from './inbound-sms.service';
import { DEFAULT_POINTS, DEFAULT_THRESHOLDS, type Extraction } from './lead-scoring';

const ORG = 'org-1';
const LEAD = 'lead-1';
const CHAT_FROM = new Date('2026-12-18T09:00:00Z');

const chat = (over: Partial<Extraction> = {}): Extraction => ({
  timeline: 'unknown',
  budget_identified: false,
  location_identified: false,
  pre_approved: false,
  appointment_requested: false,
  high_engagement: false,
  not_interested: false,
  invalid_lead: false,
  human_requested: false,
  callback_requested: false,
  summary: 'Asked about prices in the area.',
  ...over,
});

function setup(lead: Record<string, unknown> = {}, opts: { live?: boolean | string; inStrategy?: boolean; callbackSet?: boolean } = {}) {
  const row = {
    status: 'engaged',
    dncStatus: false,
    takenOverById: null,
    automationPaused: false,
    callbackAt: null,
    score: 40,
    temperature: 'cold',
    reviewReasons: [] as string[],
    ...lead,
  };
  const prisma = {
    lead: { findFirst: vi.fn(async () => row), update: vi.fn(async () => ({})) },
    leadEvent: { findFirst: vi.fn(async () => (opts.callbackSet ? { id: 'ev-1' } : null)) },
  };
  const memory = { onChatRead: vi.fn() };
  const scoring = { getSettings: vi.fn(async () => ({ thresholds: DEFAULT_THRESHOLDS, points: DEFAULT_POINTS })) };
  const engine = { setStatus: vi.fn(async () => true), qualified: vi.fn(async () => undefined), inStrategy: vi.fn(async () => opts.inStrategy ?? false) };
  // live: true is some sequence; a string is the code of the sequence the lead is in.
  const followup = {
    liveEnrollment: vi.fn(async () => (opts.live ? { id: 'en-1', sequence: { code: typeof opts.live === 'string' ? opts.live : 'warm-nurture' } } : null)),
    sequenceForTrigger: vi.fn(async (_org: string, trigger: string) => (trigger === 'follow_up_no_answer' ? 'no-answer' : undefined)),
    flagForPerson: vi.fn(async () => undefined),
  };
  const outcomes = { record: vi.fn(async () => ({ ok: true })) };
  const service = new ChatOutcomeService(prisma as any, memory as any, scoring as any, engine as any, followup as any, outcomes as any);
  const apply = (x: Extraction) => service.apply({ orgId: ORG, leadId: LEAD, extraction: x, chatFrom: CHAT_FROM });
  const nothingMoved = () => {
    expect(engine.setStatus).not.toHaveBeenCalled();
    expect(engine.qualified).not.toHaveBeenCalled();
    expect(outcomes.record).not.toHaveBeenCalled();
  };
  return { service, apply, prisma, memory, engine, followup, outcomes, nothingMoved };
}

describe('ChatOutcomeService', () => {
  it('listens to every chat read', () => {
    const s = setup();
    s.service.onModuleInit();
    expect(s.memory.onChatRead).toHaveBeenCalledWith(expect.any(Function));
  });

  it('a question or small talk moves nothing: the sequence the lead is in goes on with its next step', async () => {
    const s = setup({}, { live: true });
    await s.apply(chat());
    s.nothingMoved();
    expect(s.followup.flagForPerson).not.toHaveBeenCalled();
  });

  it('…and a lead with no sequence and no new-lead run is flagged for an agent, not left alone', async () => {
    const s = setup({}, { live: false, inStrategy: false });
    await s.apply(chat());
    s.nothingMoved();
    expect(s.followup.flagForPerson).toHaveBeenCalledWith(LEAD, CHAT_ANSWERED_REVIEW);
  });

  it('…but not one still in its new-lead run, nor a stranger already flagged for who they are', async () => {
    const running = setup({}, { inStrategy: true });
    await running.apply(chat());
    expect(running.followup.flagForPerson).not.toHaveBeenCalled();
    const stranger = setup({ reviewReasons: [STRANGER_REVIEW] });
    await stranger.apply(chat());
    expect(stranger.followup.flagForPerson).not.toHaveBeenCalled();
  });

  it('asked for a person or a meeting, or scored hot: hot, so an agent takes over and every sequence ends', async () => {
    for (const x of [
      chat({ human_requested: true }),
      chat({ appointment_requested: true }),
      chat({ lead_score: 90, lead_temperature: 'hot', score_reasons: 'Pre-approved; buying this month' }),
    ]) {
      const s = setup({}, { live: true });
      await s.apply(x);
      expect(s.engine.qualified).toHaveBeenCalledWith(ORG, LEAD, 'hot', expect.stringMatching(/^HOT by text/), { source: 'sms_chat' });
    }
  });

  it('a clear no or a wrong number ends the outreach, as on a call', async () => {
    const no = setup();
    await no.apply(chat({ not_interested: true, summary: 'Already bought.' }));
    expect(no.engine.setStatus).toHaveBeenCalledWith(ORG, LEAD, 'not_interested', expect.stringContaining('Already bought.'), { source: 'sms_chat' });
    const wrong = setup();
    await wrong.apply(chat({ invalid_lead: true }));
    expect(wrong.engine.setStatus).toHaveBeenCalledWith(ORG, LEAD, 'invalid', expect.any(String), { source: 'sms_chat' });
  });

  it('"stop texting me" found in the chat is honoured like a STOP', async () => {
    const s = setup();
    await s.apply(chat({ do_not_contact: true }));
    expect(s.outcomes.record).toHaveBeenCalledWith({ orgId: ORG, leadId: LEAD, callId: null }, expect.objectContaining({ outcome: 'do_not_contact' }));
    expect(s.engine.qualified).not.toHaveBeenCalled();
  });

  it('asked for a call and no callback was set in the chat: the callback route', async () => {
    const s = setup({ score: 55, temperature: 'warm' }, { live: true });
    await s.apply(chat({ callback_requested: true }));
    expect(s.engine.qualified).toHaveBeenCalledWith(ORG, LEAD, 'warm', expect.stringContaining('called back'), { callbackRequested: true, source: 'sms_chat' });
  });

  it('…but not when the AI already set one in this chat, or one is still ahead', async () => {
    const set = setup({}, { live: true, callbackSet: true });
    await set.apply(chat({ callback_requested: true }));
    expect(set.engine.qualified).not.toHaveBeenCalled();
    expect(set.prisma.leadEvent.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { leadId: LEAD, type: 'callback_scheduled', createdAt: { gte: CHAT_FROM } } }));
    const ahead = setup({ callbackAt: new Date(Date.now() + 3_600_000) }, { live: true });
    await ahead.apply(chat({ callback_requested: true }));
    expect(ahead.engine.qualified).not.toHaveBeenCalled();
  });

  it('a person holds the chat (taken over, or outreach paused for them): nothing moves', async () => {
    for (const lead of [{ takenOverById: 'user-1' }, { automationPaused: true }, { dncStatus: true }]) {
      const s = setup(lead);
      await s.apply(chat({ human_requested: true, do_not_contact: true }));
      s.nothingMoved();
    }
  });

  it('a booked or closed lead is not moved by a chat; a hot one can still say no', async () => {
    const booked = setup({ status: 'appointment_booked' });
    await booked.apply(chat({ not_interested: true }));
    booked.nothingMoved();
    const hot = setup({ status: 'interested' });
    await hot.apply(chat({ callback_requested: true }));
    hot.nothingMoved();
    await hot.apply(chat({ not_interested: true }));
    expect(hot.engine.setStatus).toHaveBeenCalledWith(ORG, LEAD, 'not_interested', expect.any(String), { source: 'sms_chat' });
  });

  it('a lead never scored on a call takes the chat score; one that was keeps its own', async () => {
    const fresh = setup({ score: null }, { live: true });
    await fresh.apply(chat({ lead_score: 50, lead_temperature: 'warm' }));
    expect(fresh.prisma.lead.update).toHaveBeenCalledWith({ where: { id: LEAD }, data: { score: 50, temperature: 'warm' } });
    const scored = setup({ score: 30 }, { live: true });
    await scored.apply(chat({ lead_score: 50, lead_temperature: 'warm' }));
    expect(scored.prisma.lead.update).not.toHaveBeenCalled();
  });

  describe('a lead in the no-answer follow-up who answers by text, then goes quiet', () => {
    // Their reply made them engaged; the sequence they are in is the office's no-answer one.
    const replied = { status: 'engaged', score: null, temperature: null };

    it('told the AI about their move: no longer a lead who does not answer, so the route for their score', async () => {
      const s = setup(replied, { live: 'no-answer' });
      await s.apply(chat({ timeline: '3_6_months', location_identified: true, location: 'Austin', summary: 'Looking in Austin in a few months.' }));
      expect(s.engine.qualified).toHaveBeenCalledWith(ORG, LEAD, expect.stringMatching(/^(warm|cold)$/), expect.stringContaining('Looking in Austin'), { source: 'sms_chat' });
      expect(s.followup.flagForPerson).not.toHaveBeenCalled();
    });

    it('only "ok, thanks": the no-answer sequence goes on (the reply alone is no reason to move them)', async () => {
      const s = setup(replied, { live: 'no-answer' });
      await s.apply(chat({ summary: 'Said ok, thanks.' }));
      s.nothingMoved();
      expect(s.followup.flagForPerson).not.toHaveBeenCalled();
    });

    it('a lead in another sequence (not ready yet, warm) stays in it however much they said', async () => {
      const s = setup(replied, { live: 'warm-nurture' });
      await s.apply(chat({ timeline: '3_6_months', budget_identified: true }));
      s.nothingMoved();
    });

    it('never makes a lead hot on its own: hot still needs a hot score, a person or a meeting asked for', async () => {
      const s = setup(replied, { live: 'no-answer' });
      await s.apply(chat({ high_engagement: true, summary: 'Chatty, no plans yet.' }));
      expect(s.engine.qualified).toHaveBeenCalledWith(ORG, LEAD, expect.not.stringMatching(/^hot$/), expect.any(String), { source: 'sms_chat' });
    });
  });

  it('what counts as having talked about their move', () => {
    expect(engaged(chat())).toBe(false);
    expect(engaged(chat({ motivation: '   ' }))).toBe(false);
    for (const over of [{ high_engagement: true }, { timeline: '1_3_months' as const }, { budget_identified: true }, { location_identified: true }, { pre_approved: true }, { motivation: 'New job' }]) {
      expect(engaged(chat(over))).toBe(true);
    }
  });
});
