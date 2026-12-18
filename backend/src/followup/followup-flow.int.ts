import { randomUUID } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import type { CallDisposition, LeadStatus } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '@/common/prisma/prisma.service';
import { LeadStateService } from '@/lead/lead-state.service';
import { ActivityService } from '@/telnyx/activity.service';
import { ChatOutcomeService } from '@/telnyx/chat-outcome.service';
import { EngineService } from '@/telnyx/engine.service';
import { LeadWatcherService } from '@/telnyx/lead-watcher.service';
import { DEFAULT_POINTS, DEFAULT_THRESHOLDS, type Extraction } from '@/telnyx/lead-scoring';
import { OptOutService } from '@/telnyx/opt-out.service';
import { CallbackService } from '@/telnyx/tools/callback.service';
import { OutcomeService } from '@/telnyx/tools/outcome.service';
import { FollowupRunner } from './followup.runner';
import { CHAT_ANSWERED_REVIEW, FollowupService } from './followup.service';

/**
 * Follow-up sequences end to end on the real database (backend/.env): a lead's replies, callbacks,
 * calls and status changes while it is in a sequence, with the real runner, engine, callback,
 * chat-outcome, watcher and status code. Only Telnyx and the AI are stand-ins: texts and calls are
 * recorded, never sent, a call is stored as the scenario says it went, and what a chat "said" is
 * handed in. The runner is driven one enrolment at a time and only for this test's office (never
 * its poll, which would see every office); waits are skipped by moving times back.
 * Run: npx vitest run -c vitest.integration.config.ts src/followup/followup-flow.int.ts
 */

const prisma = new PrismaService({ get: () => undefined } as unknown as ConfigService);
const state = new LeadStateService(prisma);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const GUARDRAILS = {
  respectQuietHours: false,
  limits: { callsPerDay: 0, smsPerDay: 0, redialGapMinutes: 0, chatQuietMinutes: 30 },
  skipDays: [],
};
const strategies = { getStrategy: async () => ({ name: 'Flow test', guardrails: GUARDRAILS, steps: [] }) };
const followup = new FollowupService(prisma, strategies as never, state);

/** Everything sent, in order: texts with their words, calls with what queued them. */
const outbox: { leadId: string; kind: 'text' | 'call' | 'callback'; text?: string; at?: Date }[] = [];
const phoneToLead = new Map<string, string>();
const sms = {
  sendSms: vi.fn(async (_org: string, phone: string, text: string) => {
    outbox.push({ leadId: phoneToLead.get(phone) ?? 'unknown', kind: 'text', text });
    return { id: `fake-sms-${randomUUID()}`, text };
  }),
};
const calls = {
  enqueue: vi.fn(async (job: { leadId: string }) => void outbox.push({ leadId: job.leadId, kind: 'call' })),
  schedule: vi.fn(async (job: { leadId: string }, at: Date) => void outbox.push({ leadId: job.leadId, kind: 'callback', at })),
};
const creds = { getCreds: async () => ({ apiKey: 'fake', fromNumber: '+447700900000' }) };
const conversations = { appendOurMessage: async () => undefined };
const activity = new ActivityService(prisma, creds as never, null as never, null as never, null as never, null as never, state, null as never, null as never, { get: async () => [] } as never);
const optOuts = new OptOutService(prisma, state, followup);
const slack = { leadHot: vi.fn(), meetingBooked: vi.fn(), meetingCanceled: vi.fn() };
const engine = new EngineService(prisma, strategies as never, sms as never, calls as never, activity, followup, state, conversations as never, optOuts, creds as never, slack as never);
const config = { get: (k: string) => ({ FOLLOWUP_BATCH_SIZE: 20, FOLLOWUP_POLL_MS: 3_600_000, FOLLOWUP_STUCK_AFTER_MS: 600_000 })[k] };
const runner = new FollowupRunner(prisma, config as never, followup, sms as never, calls as never, activity, state, conversations as never, optOuts);
const callTools = { settings: async () => ({ confirmSms: false, confirmMessage: '', retryMinutes: 15, retryAttempts: 0, textBack: false, textBackMessage: '' }) };
const callbacks = new CallbackService(prisma, state, followup, engine, calls as never, sms as never, activity, conversations as never, callTools as never);
const outcomes = new OutcomeService(prisma, state, optOuts, engine);
const scoring = { getSettings: async () => ({ thresholds: DEFAULT_THRESHOLDS, points: DEFAULT_POINTS }) };
const chats = new ChatOutcomeService(prisma, { onChatRead: () => undefined } as never, scoring as never, engine, followup, outcomes);

let orgId: string;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The real watcher, limited to this office: every other office in the database is invisible to it. */
function sweep(): Promise<void> {
  const scoped = new Proxy(prisma, {
    get(target, key, receiver) {
      if (key === 'integration') return { findMany: async () => [{ orgId }] };
      return Reflect.get(target, key, receiver);
    },
  });
  const cfg = { get: (k: string) => ({ STRATEGY_ENGINE: true, ENGINE_POLL_MS: 3_600_000, STRATEGY_STALE_MS: DAY })[k] };
  return (new LeadWatcherService(scoped as never, engine, cfg as never) as unknown as { poll(): Promise<void> }).poll();
}

const SEQUENCES = {
  noResponse: {
    code: 'flow-no-response',
    name: 'No response',
    triggers: ['follow_up_no_answer'],
    steps: [
      { id: 'n1', actionType: 'voice', delayMinutes: 0, messageTemplate: null, voicePrompt: 'First try', maxAttempts: 1 },
      { id: 'n2', actionType: 'sms', delayMinutes: 5, messageTemplate: 'Sorry I missed you', voicePrompt: null, maxAttempts: 1, onlyIf: { lastCallMissed: true } },
      { id: 'n3', actionType: 'voice', delayMinutes: 2 * 1440, messageTemplate: null, voicePrompt: 'Second try', maxAttempts: 1 },
      { id: 'n4', actionType: 'sms', delayMinutes: 1440, messageTemplate: 'Still looking?', voicePrompt: null, maxAttempts: 1 },
    ],
  },
  callMeBack: {
    code: 'flow-call-me-back',
    name: 'Call me back later',
    triggers: ['follow_up_callback_requested'],
    steps: [
      { id: 'c1', actionType: 'voice', delayMinutes: 1440, messageTemplate: null, voicePrompt: 'You asked us to call', maxAttempts: 1 },
      { id: 'c2', actionType: 'sms', delayMinutes: 2 * 1440, messageTemplate: 'Good time to talk?', voicePrompt: null, maxAttempts: 1 },
    ],
  },
  warm: {
    code: 'flow-warm',
    name: 'Warm lead',
    triggers: ['qualified_warm'],
    steps: [
      { id: 'w1', actionType: 'sms', delayMinutes: 0, messageTemplate: 'Great talking to you', voicePrompt: null, maxAttempts: 1 },
      { id: 'w2', actionType: 'voice', delayMinutes: 3 * 1440, messageTemplate: null, voicePrompt: 'Check in', maxAttempts: 1 },
      { id: 'w3', actionType: 'sms', delayMinutes: 4 * 1440, messageTemplate: 'New listings', voicePrompt: null, maxAttempts: 1 },
    ],
  },
};
const ids: Record<keyof typeof SEQUENCES, string> = { noResponse: '', callMeBack: '', warm: '' };

let phoneSeq = 300;
/** A lead parked in follow-up after its new-lead run, as the strategy leaves one. */
async function parkedLead(name: string, data: Record<string, unknown> = {}): Promise<string> {
  const phone = `+447700900${String(phoneSeq++).padStart(3, '0')}`;
  const firstContactAt = new Date(Date.now() - 3 * DAY);
  const lead = await prisma.lead.create({
    data: {
      orgId,
      firstName: name,
      lastName: 'Flow',
      phone,
      normalizedPhone: phone,
      phoneValid: true,
      timezone: 'Europe/London',
      status: 'follow_up',
      followUpReason: 'no_answer',
      consentStatus: 'granted',
      firstContactAt,
      ...data,
    },
  });
  await prisma.leadEvent.create({
    data: { orgId, leadId: lead.id, type: 'status_changed', fromStatus: 'contacting', toStatus: 'follow_up', source: 'strategy', actorType: 'system', createdAt: new Date(firstContactAt.getTime() + HOUR) },
  });
  phoneToLead.set(phone, lead.id);
  return lead.id;
}

/** The lead's live enrolment, run now as the runner would once it is due. */
async function runStep(leadId: string): Promise<void> {
  const e = await prisma.sequenceEnrollment.findFirst({ where: { leadId, status: { in: ['active', 'paused'] } } });
  if (!e) throw new Error('no live enrolment to run');
  await prisma.sequenceEnrollment.update({ where: { id: e.id }, data: { lockedBy: (runner as any).instanceId, lockedAt: new Date(), nextActionAt: new Date() } });
  await (runner as any).execute({ id: e.id, organization_id: e.orgId, lead_id: e.leadId, sequence_id: e.sequenceId, current_step: e.currentStep, attempts: 1, enrolled_at: e.enrolledAt });
  await sleep(300); // events are written without waiting
}

/** The call the last step queued, placed and ended as the scenario says. */
async function placeCall(leadId: string, disposition: CallDisposition, at = new Date()): Promise<{ id: string; ccid: string; createdAt: Date }> {
  const ccid = `fake-call-${randomUUID()}`;
  const call = await prisma.call.create({
    data: { orgId, leadId, provider: 'telnyx', status: 'completed', disposition, providerCallId: ccid, startedAt: at, endedAt: at, createdAt: at },
  });
  return { id: call.id, ccid, createdAt: call.createdAt };
}

/** A text from the lead, as InboundSmsService stores it and moves the lead (the AI answers it). */
async function leadTexts(leadId: string, body: string, at = new Date()): Promise<void> {
  await prisma.message.create({
    data: { orgId, leadId, senderType: 'lead', direction: 'inbound', channel: 'sms', body, deliveryStatus: 'delivered', sentAt: at, deliveredAt: at, createdAt: at },
  });
  await state.move(leadId, 'engaged' as LeadStatus, { source: 'sms_reply', reason: 'Replied by SMS; the AI is answering', channel: 'sms' });
}

/** What the chat read found once the chat went quiet, acted on as in the app. */
const chatRead = (leadId: string, over: Partial<Extraction> = {}) =>
  chats.apply({
    orgId,
    leadId,
    chatFrom: new Date(Date.now() - HOUR),
    extraction: {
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
      summary: 'Small talk.',
      ...over,
    },
  });

/** Moves the lead's sequence history (its enrolment and events) back, as if it had begun that long ago. */
async function rewind(leadId: string, ms: number): Promise<void> {
  const by = `${Math.round(ms / 1000)} seconds`;
  await prisma.$executeRaw`UPDATE sequence_enrollments SET enrolled_at = enrolled_at - ${by}::interval WHERE lead_id = ${leadId}::uuid`;
  await prisma.$executeRaw`UPDATE lead_events SET created_at = created_at - ${by}::interval WHERE lead_id = ${leadId}::uuid`;
}

/** Moves every timestamp of the lead's texts back, as if that long had passed. */
const textsAgo = (leadId: string, ms: number) => prisma.message.updateMany({ where: { leadId, direction: 'inbound' }, data: { createdAt: new Date(Date.now() - ms) } });
const live = (leadId: string) =>
  prisma.sequenceEnrollment.findFirst({ where: { leadId, status: { in: ['active', 'paused'] } }, select: { sequenceId: true, currentStep: true, nextActionAt: true } });
const stops = (leadId: string) =>
  prisma.sequenceEnrollment.findMany({ where: { leadId, status: 'stopped' }, orderBy: { enrolledAt: 'asc' }, select: { sequenceId: true, stoppedReason: true, currentStep: true } });
const leadNow = (id: string) =>
  prisma.lead.findUniqueOrThrow({ where: { id }, select: { status: true, followUpReason: true, callbackAt: true, reviewReasons: true, temperature: true } });
const sent = (leadId: string) => outbox.filter((o) => o.leadId === leadId);
const nameOf = (sequenceId?: string) => Object.entries(ids).find(([, id]) => id === sequenceId)?.[0] ?? 'none';
const where = async (leadId: string) => {
  const e = await live(leadId);
  return e ? `${nameOf(e.sequenceId)}@${e.currentStep}` : 'none';
};

interface Outcome {
  name: string;
  expected: string;
  pass: boolean;
  detail: string;
}
const results: Outcome[] = [];
async function scenario(name: string, expected: string, run: () => Promise<string | void>): Promise<void> {
  try {
    results.push({ name, expected, pass: true, detail: (await run()) ?? '' });
  } catch (error) {
    results.push({ name, expected, pass: false, detail: (error as Error).message });
  }
}
function check(ok: boolean, why: string): void {
  if (!ok) throw new Error(why);
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `followup-flow-int ${randomUUID().slice(0, 8)}` } })).id;
  await prisma.organizationSetting.create({ data: { orgId, timezone: 'Europe/London' } });
  for (const [key, s] of Object.entries(SEQUENCES) as [keyof typeof SEQUENCES, (typeof SEQUENCES)[keyof typeof SEQUENCES]][]) {
    ids[key] = (await prisma.sequence.create({ data: { orgId, code: s.code, name: s.name, status: 'active', triggers: s.triggers as never, steps: s.steps as never } })).id;
  }
}, 60_000);

afterAll(async () => {
  console.log(
    [
      '',
      'Follow-up flow on the real database:',
      ...results.map((o) => `  ${o.pass ? 'PASS' : 'FAIL'}  ${o.name}\n        expected: ${o.expected}\n        ${o.detail}`),
    ].join('\n'),
  );
  if (orgId) await prisma.organization.deleteMany({ where: { id: orgId } });
  await prisma.$disconnect();
});

describe('follow-up: replies, callbacks and status changes inside a sequence', () => {
  it('runs every scenario', async () => {
    await scenario(
      'S1: replied to the "missed you" text, then silent for days',
      'the chat moves nothing; the 24h sweep leaves the lead alone; the next call waits while they text, then goes once the chat is quiet',
      async () => {
        const id = await parkedLead('Silent');
        check(await followup.enroll(orgId, id, SEQUENCES.noResponse.code), 'not enrolled');
        await runStep(id); // step 1: the call
        check(sent(id).map((o) => o.kind).join() === 'call', `step 1 sent ${JSON.stringify(sent(id))}`);
        await placeCall(id, 'no_answer');
        await runStep(id); // step 2: "Sorry I missed you", the call was missed
        check(sent(id).at(-1)?.text === 'Sorry I missed you', `step 2 sent ${JSON.stringify(sent(id).at(-1))}`);
        await leadTexts(id, 'Who is this?');
        await chatRead(id);
        check((await leadNow(id)).status === 'engaged', `status ${(await leadNow(id)).status}`);
        check((await where(id)) === 'noResponse@3', `after the chat: ${await where(id)}`);
        check(!(await leadNow(id)).reviewReasons.includes(CHAT_ANSWERED_REVIEW), 'flagged although a sequence is running');
        await sweep();
        const swept = await leadNow(id);
        check(swept.status === 'engaged' && (await where(id)) === 'noResponse@3', `the sweep moved it: ${swept.status}, ${await where(id)}`);
        const before = sent(id).length;
        await textsAgo(id, 10 * 60_000);
        await runStep(id); // step 3 due while the chat is still going (10 min ago)
        check(sent(id).length === before, 'called into a live chat');
        await textsAgo(id, 3 * DAY);
        await runStep(id); // three days of silence
        check(sent(id).at(-1)?.kind === 'call' && sent(id).length === before + 1, `step 3: ${JSON.stringify(sent(id).slice(before))}`);
        return `call, missed text, reply; held during the chat; called after the silence; now ${await where(id)}`;
      },
    );

    await scenario('E2: texted us after the missed call, before the "missed you" text', 'that text is skipped (the AI is already chatting); the sequence goes on', async () => {
      const id = await parkedLead('Quick');
      await followup.enroll(orgId, id, SEQUENCES.noResponse.code);
      await runStep(id); // the call is queued…
      await rewind(id, HOUR); // …an hour ago,
      await placeCall(id, 'no_answer', new Date(Date.now() - 50 * 60_000)); // rang unanswered 50 min ago,
      await leadTexts(id, 'Saw a missed call, what is this about?', new Date(Date.now() - 45 * 60_000)); // and they texted 5 min after it
      await runStep(id);
      check(!sent(id).some((o) => o.text === 'Sorry I missed you'), 'sent the missed-call text anyway');
      check((await where(id)) === 'noResponse@3', `now ${await where(id)}`);
      return `skipped; now ${await where(id)}`;
    });

    await scenario(
      'S2: "call me in 5 min" by text, mid-sequence; the callback is missed',
      'a call at +5 min, the sequence stops; after the miss the lead is back in the same sequence at the step it was on',
      async () => {
        const id = await parkedLead('Busy', { followUpReason: 'not_ready', temperature: 'warm' });
        await followup.enroll(orgId, id, SEQUENCES.warm.code);
        await runStep(id); // w1 text
        await leadTexts(id, 'Call me in 5 min');
        const res = await callbacks.schedule({ orgId, leadId: id, callId: null }, { inMinutes: 5 });
        check(res.ok, `schedule refused: ${JSON.stringify(res)}`);
        const cb = sent(id).find((o) => o.kind === 'callback');
        const inMin = cb?.at ? Math.round((cb.at.getTime() - Date.now()) / 60_000) : null;
        check(inMin === 5, `callback in ${inMin} min`);
        const l = await leadNow(id);
        check(l.status === 'follow_up' && l.followUpReason === 'callback_requested', `lead ${l.status}/${l.followUpReason}`);
        check((await where(id)) === 'none', `still in ${await where(id)}`);
        // The callback rings at its time and is not answered (no retries set).
        await prisma.lead.update({ where: { id }, data: { callbackAt: new Date(Date.now() - 1000) } });
        const call = await placeCall(id, 'no_answer');
        await callbacks.onCallEnded(call.ccid, new Date());
        check((await where(id)) === 'warm@2', `after the missed callback: ${await where(id)}`);
        return `callback at +${inMin} min; missed; back in ${await where(id)}`;
      },
    );

    await scenario(
      'S2b: the callback is answered and they talk (scored warm)',
      'not put back in "Call me back later": the Warm sequence goes on from where the request stopped it',
      async () => {
        const id = await parkedLead('Talker', { followUpReason: 'not_ready', temperature: 'warm' });
        await followup.enroll(orgId, id, SEQUENCES.warm.code);
        await runStep(id);
        await callbacks.schedule({ orgId, leadId: id, callId: null }, { inMinutes: 5 });
        await prisma.lead.update({ where: { id }, data: { callbackAt: new Date(Date.now() - 1000) } });
        const call = await placeCall(id, 'connected');
        await callbacks.onCallEnded(call.ccid, new Date());
        await engine.qualified(orgId, id, 'warm', 'Talked on the callback', { callId: call.id, callStartedAt: call.createdAt });
        const l = await leadNow(id);
        check(l.followUpReason === 'not_ready', `reason ${l.followUpReason}`);
        check((await where(id)) === 'warm@2', `now ${await where(id)}`);
        return `${l.status}/${l.followUpReason}, ${await where(id)}`;
      },
    );

    await scenario('S2c: asked for a call by text, the AI set no time', 'the "Call me back later" sequence replaces the one they were in', async () => {
      const id = await parkedLead('Later');
      await followup.enroll(orgId, id, SEQUENCES.noResponse.code);
      await runStep(id);
      await leadTexts(id, 'Can someone call me sometime?');
      await chatRead(id, { callback_requested: true });
      const l = await leadNow(id);
      check(l.status === 'follow_up' && l.followUpReason === 'callback_requested', `lead ${l.status}/${l.followUpReason}`);
      check((await where(id)) === 'callMeBack@1', `now ${await where(id)}`);
      const s = await stops(id);
      check(s.at(-1)?.stoppedReason === 'moved_to_other_sequence', `stops ${JSON.stringify(s)}`);
      return `${l.followUpReason}; ${await where(id)}`;
    });

    await scenario('S3a: "No thanks" by text', 'not interested; the sequence ends at once and its next step sends nothing', async () => {
      const id = await parkedLead('No');
      await followup.enroll(orgId, id, SEQUENCES.noResponse.code);
      await runStep(id);
      await leadTexts(id, 'No thanks, not interested');
      await engine.setStatus(orgId, id, 'not_interested' as LeadStatus, 'Not interested, said by SMS', { source: 'sms_reply' });
      check((await where(id)) === 'none', `still in ${await where(id)}`);
      check((await stops(id)).at(-1)?.stoppedReason === 'lead_not_interested', `stops ${JSON.stringify(await stops(id))}`);
      return `${(await leadNow(id)).status}; sequence stopped`;
    });

    await scenario('S3b: asks for a person by text', 'hot: an agent is alerted, every sequence ends at once', async () => {
      const id = await parkedLead('Person');
      await followup.enroll(orgId, id, SEQUENCES.noResponse.code);
      await runStep(id);
      await leadTexts(id, 'Can I talk to a real agent?');
      slack.leadHot.mockClear();
      await chatRead(id, { human_requested: true });
      const l = await leadNow(id);
      check(l.status === 'interested', `status ${l.status}`);
      check((await where(id)) === 'none', `still in ${await where(id)}`);
      check((await stops(id)).at(-1)?.stoppedReason === 'lead_interested', `stops ${JSON.stringify(await stops(id))}`);
      check(slack.leadHot.mock.calls.length === 1, 'no hot alert');
      return `${l.status}, alerted, sequence stopped`;
    });

    await scenario('S3c: an agent marks the lead hot by hand', 'the sequence ends at once, not at its next step', async () => {
      const id = await parkedLead('Marked');
      await followup.enroll(orgId, id, SEQUENCES.noResponse.code);
      await engine.setStatus(orgId, id, 'interested' as LeadStatus, 'Spoke to them', { actor: { type: 'user', id: randomUUID() } });
      check((await where(id)) === 'none', `still in ${await where(id)}`);
      return `stopped: ${(await stops(id)).at(-1)?.stoppedReason}`;
    });

    await scenario('E6: texts after their sequence has ended', 'flagged for an agent instead of being left alone', async () => {
      const id = await parkedLead('Late');
      await chatRead(id);
      check((await leadNow(id)).reviewReasons.includes(CHAT_ANSWERED_REVIEW), `reasons ${JSON.stringify((await leadNow(id)).reviewReasons)}`);
      return 'flagged';
    });

    await scenario(
      'Agent parks the lead for a callback, then back to no answer',
      '"Call me back later" replaces "No response"; back in "No response" it goes on from its step, not step 1',
      async () => {
        const id = await parkedLead('Moved');
        await followup.enroll(orgId, id, SEQUENCES.noResponse.code);
        await runStep(id);
        await placeCall(id, 'no_answer');
        await runStep(id); // now at step 3
        const actor = { type: 'user' as const, id: randomUUID() };
        await engine.setStatus(orgId, id, 'engaged' as LeadStatus, 'Talked in the office', { actor });
        await engine.setStatus(orgId, id, 'follow_up' as LeadStatus, 'Call next week', { followUpReason: 'callback_requested', actor });
        const first = await where(id);
        await engine.setStatus(orgId, id, 'engaged' as LeadStatus, 'Again', { actor });
        await engine.setStatus(orgId, id, 'follow_up' as LeadStatus, 'No answer again', { followUpReason: 'no_answer', actor });
        const second = await where(id);
        check(first === 'callMeBack@1', `parked for a callback: ${first}`);
        check(second === 'noResponse@3', `back to no answer: ${second}`);
        return `${first}, then ${second}`;
      },
    );

    await scenario('"Not ready" with no sequence of its own', 'the Warm sequence, by the lead\'s temperature', async () => {
      const id = await parkedLead('Warmish', { status: 'contacting', followUpReason: null, temperature: 'warm' });
      await engine.setStatus(orgId, id, 'follow_up' as LeadStatus, 'Strategy over', { followUpReason: 'not_ready', source: 'strategy' });
      check((await where(id)) === 'warm@1', `now ${await where(id)}`);
      return await where(id);
    });

    const failed = results.filter((r) => !r.pass);
    expect(failed.map((f) => `${f.name}: ${f.detail}`)).toEqual([]);
  }, 180_000);
});
