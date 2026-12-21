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
import { WebhookInboxService } from '@/telnyx/webhook-inbox.service';
import { OutcomeService } from '@/telnyx/tools/outcome.service';
import { FollowupRunner } from './followup.runner';
import { CHAT_ANSWERED_REVIEW, FollowupService, STEP_UNCERTAIN_REVIEW } from './followup.service';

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
/** As Telnyx does with an Idempotency-Key: a key it has answered before gets that answer again, and nothing more is sent. */
const answeredKeys = new Map<string, { id: string; text: string }>();
const sms = {
  sendSms: vi.fn(async (_org: string, phone: string, text: string, opts?: { idempotencyKey?: string }) => {
    const prior = opts?.idempotencyKey ? answeredKeys.get(opts.idempotencyKey) : undefined;
    if (prior) return prior;
    outbox.push({ leadId: phoneToLead.get(phone) ?? 'unknown', kind: 'text', text });
    const answer = { id: `fake-sms-${randomUUID()}`, text };
    if (opts?.idempotencyKey) answeredKeys.set(opts.idempotencyKey, answer);
    return answer;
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

    await scenario(
      'R1: every sequence move is in the lead history, with its reason',
      'joining writes sequence_enrolled; a stop writes sequence_stopped from active, with the enrolment id and the reason code',
      async () => {
        const id = await parkedLead('History');
        await followup.enroll(orgId, id, SEQUENCES.noResponse.code);
        await followup.stopForLead(orgId, id, 'lead_not_interested');
        const rows = await prisma.leadEvent.findMany({ where: { leadId: id, type: { startsWith: 'sequence_' } }, orderBy: { createdAt: 'asc' }, select: { type: true, reason: true, payload: true } });
        const enr = await prisma.sequenceEnrollment.findFirstOrThrow({ where: { leadId: id }, select: { id: true } });
        check(rows.map((r) => r.type).join() === 'sequence_enrolled,sequence_stopped', `events ${rows.map((r) => r.type)}`);
        const stopped = rows[1].payload as Record<string, unknown>;
        check(stopped.enrollmentId === enr.id && stopped.from === 'active' && stopped.to === 'stopped' && stopped.reasonCode === 'lead_not_interested', `payload ${JSON.stringify(stopped)}`);
        check(rows[1].reason === 'The lead said they are not interested', `reason ${rows[1].reason}`);
        return rows.map((r) => `${r.type} (${r.reason})`).join('; ');
      },
    );

    await scenario(
      'R2: a step claimed by a run that died is not sent again after a restart',
      'the database refuses a second claim of the same try (unique idempotency key); the rerun sends nothing and says so',
      async () => {
        const id = await parkedLead('Restart', { followUpReason: 'not_ready', temperature: 'warm' });
        await followup.enroll(orgId, id, SEQUENCES.warm.code);
        const e = await prisma.sequenceEnrollment.findFirstOrThrow({ where: { leadId: id, status: 'active' } });
        await runStep(id); // w1 goes out
        check(sent(id).filter((o) => o.kind === 'text').length === 1, `first run sent ${JSON.stringify(sent(id))}`);
        // The server died right after sending: the text is on record, but neither the step_sent line
        // (written without waiting) nor the move to step 2 made it. Only the claim is left.
        await prisma.leadEvent.deleteMany({ where: { leadId: id, type: 'step_sent' } });
        await prisma.sequenceEnrollment.update({ where: { id: e.id }, data: { currentStep: 1 } });
        await runStep(id);
        check(sent(id).filter((o) => o.kind === 'text').length === 1, `sent twice: ${JSON.stringify(sent(id))}`);
        const claims = await prisma.leadEvent.count({ where: { leadId: id, type: 'step_started' } });
        check(claims === 1, `${claims} claims`);
        const skipped = await prisma.leadEvent.findFirst({ where: { leadId: id, type: 'step_skipped' }, orderBy: { createdAt: 'desc' }, select: { reason: true } });
        check(/already went out before a restart/.test(skipped?.reason ?? ''), `skipped: ${skipped?.reason}`);
        // And the index itself refuses a second row with the key.
        const key = `followup:${e.id}:w1:0`;
        let refused = false;
        try {
          await prisma.leadEvent.create({ data: { orgId, leadId: id, type: 'step_started', source: 'followup', actorType: 'system', idempotencyKey: key } });
        } catch (error) {
          refused = (error as { code?: string }).code === 'P2002';
        }
        check(refused, 'the database took a second claim');
        return `one text, one claim; rerun: "${skipped?.reason}"`;
      },
    );

    await scenario(
      'R3: a stop that comes in while a run holds the step wins',
      'the run finds its claim gone and sends nothing; the enrolment stays stopped',
      async () => {
        const id = await parkedLead('Raced', { followUpReason: 'not_ready', temperature: 'warm' });
        await followup.enroll(orgId, id, SEQUENCES.warm.code);
        const e = await prisma.sequenceEnrollment.findFirstOrThrow({ where: { leadId: id, status: 'active' } });
        await prisma.sequenceEnrollment.update({ where: { id: e.id }, data: { lockedBy: (runner as any).instanceId, lockedAt: new Date(), nextActionAt: new Date() } });
        // The lead opts out (or an agent stops it) while this run holds the row.
        await followup.stopForLead(orgId, id, 'opted_out');
        await (runner as any).execute({ id: e.id, organization_id: e.orgId, lead_id: e.leadId, sequence_id: e.sequenceId, current_step: e.currentStep, attempts: 1, enrolled_at: e.enrolledAt });
        await sleep(300);
        check(sent(id).length === 0, `sent ${JSON.stringify(sent(id))}`);
        const after = await prisma.sequenceEnrollment.findUniqueOrThrow({ where: { id: e.id }, select: { status: true, stoppedReason: true, lockedBy: true } });
        check(after.status === 'stopped' && after.stoppedReason === 'opted_out' && after.lockedBy === null, `enrolment ${JSON.stringify(after)}`);
        return `${after.status} (${after.stoppedReason}), nothing sent`;
      },
    );

    await scenario(
      'R4: a call that failed on the provider side is placed once more, not treated as missed',
      'a retry call for the same enrolment and step 10 min later; after a second failure "text if missed" is skipped',
      async () => {
        const id = await parkedLead('Carrier');
        await followup.enroll(orgId, id, SEQUENCES.noResponse.code);
        await runStep(id); // n1: the call
        await placeCall(id, 'failed');
        calls.schedule.mockClear();
        await runStep(id); // n2 looks at the call: failed on the carrier's side
        check(calls.schedule.mock.calls.length === 1, `retries queued: ${calls.schedule.mock.calls.length}`);
        const [job, at, key] = calls.schedule.mock.calls[0] as unknown as [Record<string, unknown>, Date, string];
        const e = await prisma.sequenceEnrollment.findFirstOrThrow({ where: { leadId: id, status: 'active' } });
        check(job.enrollmentId === e.id && job.step === 1 && key === `followup:${e.id}:1:provider-retry`, `job ${JSON.stringify(job)} key ${key}`);
        check(Math.abs(at.getTime() - Date.now() - 10 * 60_000) < 5_000, `retry at ${at.toISOString()}`);
        check(!sent(id).some((o) => o.text === 'Sorry I missed you'), 'sent the missed-call text for a call that never rang');
        // The retry is placed and fails as well.
        await prisma.call.updateMany({ where: { leadId: id }, data: { createdAt: new Date(Date.now() - 60_000) } });
        await placeCall(id, 'failed');
        await runStep(id);
        check(calls.schedule.mock.calls.length === 1, 'retried twice');
        check(!sent(id).some((o) => o.text === 'Sorry I missed you'), 'sent the missed-call text after the second failure');
        check((await where(id)) === 'noResponse@3', `now ${await where(id)}`);
        return `one retry (${key}); text skipped; now ${await where(id)}`;
      },
    );

    await scenario(
      'R5: in the no-answer follow-up, answered by text with what they want, then silent',
      'moved to the sequence for their score (Warm), not kept in "No response"; never made hot by the reply alone',
      async () => {
        const id = await parkedLead('Answered');
        await followup.enroll(orgId, id, SEQUENCES.noResponse.code);
        await runStep(id);
        await placeCall(id, 'no_answer');
        await runStep(id); // "Sorry I missed you"
        await leadTexts(id, 'Yes, still looking for a 3 bed in Leeds, in the next couple of months');
        await chatRead(id, { timeline: '1_3_months', location_identified: true, location: 'Leeds', bedrooms: 3, lead_score: 55, lead_temperature: 'warm', summary: 'Wants a 3 bed in Leeds in 1-3 months.' });
        const l = await leadNow(id);
        check(l.status === 'follow_up' && l.followUpReason === 'not_ready' && l.temperature === 'warm', `lead ${JSON.stringify(l)}`);
        check((await where(id)) === 'warm@1', `now ${await where(id)}`);
        check((await stops(id)).at(-1)?.stoppedReason === 'moved_to_other_sequence', `stops ${JSON.stringify(await stops(id))}`);
        const line = await prisma.leadEvent.findFirst({ where: { leadId: id, type: 'sequence_stopped' }, orderBy: { createdAt: 'desc' }, select: { source: true } });
        check(line?.source === 'sms_chat', `stop logged by ${line?.source}`);
        return `${l.status}/${l.followUpReason}/${l.temperature}; ${await where(id)}`;
      },
    );

    await scenario(
      'R6: the webhook inbox on the real database',
      'the same event twice is acted on once; a failed one is kept and run again by the sweep; only its own provider is touched',
      async () => {
        const inbox = new WebhookInboxService(prisma);
        const provider = `int-test-${randomUUID().slice(0, 8)}`;
        const seen: string[] = [];
        const event = { provider, eventId: `evt-${randomUUID()}`, eventType: 'message.received', orgId, payload: { n: 1 } };
        check((await inbox.run(event, async (e) => void seen.push(e.eventId))) === 'processed', 'first delivery not processed');
        check((await inbox.run(event, async (e) => void seen.push(e.eventId))) === 'duplicate', 'second delivery not dropped');
        check(seen.length === 1, `acted on ${seen.length} times`);

        const broken = { ...event, eventId: `evt-${randomUUID()}` };
        check((await inbox.run(broken, async () => Promise.reject(new Error('db blip')))) === 'failed', 'failure not reported');
        const kept = await prisma.webhookEvent.findUniqueOrThrow({ where: { provider_eventId: { provider, eventId: broken.eventId } } });
        check(kept.status === 'failed' && kept.attempts === 1 && kept.lastError === 'db blip', `kept ${JSON.stringify(kept)}`);
        inbox.register(provider, async (e) => void seen.push(e.eventId));
        check((await inbox.sweep(new Date()), seen.length === 1), 'swept before its retry time');
        await inbox.sweep(new Date(Date.now() + 10 * 60_000));
        check(seen.at(-1) === broken.eventId, `sweep ran ${JSON.stringify(seen)}`);
        const done = await prisma.webhookEvent.findUniqueOrThrow({ where: { provider_eventId: { provider, eventId: broken.eventId } } });
        check(done.status === 'processed' && done.attempts === 2, `after the sweep ${done.status}/${done.attempts}`);
        await prisma.webhookEvent.deleteMany({ where: { provider } });
        return `acted on once; failed one retried by the sweep (${done.status} after ${done.attempts} tries)`;
      },
    );

    await scenario(
      'R7: a step claimed by a run that died before or during the send goes out once after a restart',
      'nothing on record: sent again under the same key; a first send the provider took is answered by it, not repeated',
      async () => {
        // (a) The run died after the claim, before the text left: the restart sends it.
        const a = await parkedLead('ClaimOnly', { followUpReason: 'not_ready', temperature: 'warm' });
        await followup.enroll(orgId, a, SEQUENCES.warm.code);
        const ea = await prisma.sequenceEnrollment.findFirstOrThrow({ where: { leadId: a, status: 'active' } });
        await prisma.leadEvent.create({ data: { orgId, leadId: a, type: 'step_started', source: 'followup', actorType: 'system', idempotencyKey: `followup:${ea.id}:w1:0` } });
        await runStep(a);
        check(sent(a).filter((o) => o.kind === 'text').length === 1, `(a) sent ${JSON.stringify(sent(a))}`);
        const resumed = await prisma.leadEvent.findFirst({ where: { leadId: a, type: 'step_sent' }, select: { payload: true } });
        check((resumed?.payload as { resumed?: boolean } | null)?.resumed === true, `(a) step_sent ${JSON.stringify(resumed?.payload)}`);

        // (b) The provider took the text, then the run died before anything was recorded: the restart's
        // resend is answered by the provider under the same key, and the lead gets one text.
        const b = await parkedLead('SentNotRecorded', { followUpReason: 'not_ready', temperature: 'warm' });
        await followup.enroll(orgId, b, SEQUENCES.warm.code);
        const eb = await prisma.sequenceEnrollment.findFirstOrThrow({ where: { leadId: b, status: 'active' } });
        await runStep(b);
        await prisma.message.deleteMany({ where: { leadId: b } });
        await prisma.leadEvent.deleteMany({ where: { leadId: b, type: 'step_sent' } });
        await prisma.sequenceEnrollment.update({ where: { id: eb.id }, data: { currentStep: 1 } });
        await runStep(b);
        check(sent(b).filter((o) => o.kind === 'text').length === 1, `(b) the lead got ${sent(b).length} texts`);
        const rows = await prisma.message.count({ where: { leadId: b, direction: 'outbound' } });
        check(rows === 1, `(b) ${rows} message rows`);
        return 'claim only: sent once after the restart; sent but not recorded: provider answered the resend, one text';
      },
    );

    await scenario(
      'R8: a step claimed too long ago to deduplicate is not sent, and a person is asked',
      'claimed 13 hours ago with nothing on record: skipped, flagged for a person',
      async () => {
        const id = await parkedLead('OldClaim', { followUpReason: 'not_ready', temperature: 'warm' });
        await followup.enroll(orgId, id, SEQUENCES.warm.code);
        const e = await prisma.sequenceEnrollment.findFirstOrThrow({ where: { leadId: id, status: 'active' } });
        await prisma.leadEvent.create({
          data: { orgId, leadId: id, type: 'step_started', source: 'followup', actorType: 'system', idempotencyKey: `followup:${e.id}:w1:0`, createdAt: new Date(Date.now() - 13 * 3_600_000) },
        });
        await runStep(id);
        check(sent(id).length === 0, `sent ${JSON.stringify(sent(id))}`);
        check((await leadNow(id)).reviewReasons.includes(STEP_UNCERTAIN_REVIEW), `reasons ${JSON.stringify((await leadNow(id)).reviewReasons)}`);
        return 'not sent; flagged for a person';
      },
    );

    await scenario(
      'R9: a lead added to a sequence by hand while a callback is pending waits for the callback',
      'the step is held (no text, no call) until the callback has had its time',
      async () => {
        const id = await parkedLead('CallbackFirst', { followUpReason: 'not_ready', temperature: 'warm', callbackAt: new Date(Date.now() + 2 * 3_600_000) });
        const seq = await prisma.sequence.findFirstOrThrow({ where: { orgId, code: SEQUENCES.warm.code }, select: { id: true } });
        const r = await followup.enrollLeads(orgId, seq.id, { leadIds: [id] } as never, null);
        check(r.enrolled === 1, `enrolled ${JSON.stringify(r)}`);
        await runStep(id);
        check(sent(id).length === 0, `sent ${JSON.stringify(sent(id))}`);
        const held = await prisma.leadEvent.findFirst({ where: { leadId: id, type: 'contact_held' }, select: { reason: true } });
        check(/callback the lead asked for/.test(held?.reason ?? ''), `held: ${held?.reason}`);
        const e = await prisma.sequenceEnrollment.findFirstOrThrow({ where: { leadId: id, status: 'active' } });
        check(e.currentStep === 1 && !!e.nextActionAt && e.nextActionAt > new Date(), `enrolment ${e.currentStep} due ${e.nextActionAt?.toISOString()}`);
        return `held: "${held?.reason}"`;
      },
    );

    await scenario(
      'R10: a text we sent and its receipt make one row, whichever lands first',
      'the receipt stored it as the AI reply first (or the provider replayed a send): recordSms adds no second row',
      async () => {
        const id = await parkedLead('OneRow');
        const providerId = `fake-sms-${randomUUID()}`;
        await prisma.message.create({ data: { orgId, leadId: id, senderType: 'ai', direction: 'outbound', channel: 'sms', body: 'Hi', providerMessageId: providerId, deliveryStatus: 'delivered', sentAt: new Date() } });
        await Promise.all([activity.recordSms(orgId, id, 'Hi', true, providerId), activity.recordSms(orgId, id, 'Hi', true, providerId)]);
        const rows = await prisma.message.count({ where: { providerMessageId: providerId } });
        check(rows === 1, `${rows} rows`);
        return `${rows} row`;
      },
    );

    await scenario(
      'R11: a call is recorded once when its webhook and the worker both record it at the same moment',
      'startCall twice at once for one call id (adoption racing the worker): one call row',
      async () => {
        const id = await parkedLead('OneCall');
        const ccid = `fake-call-${randomUUID()}`;
        await Promise.all([activity.startCall(orgId, id, ccid), activity.startCall(orgId, id, ccid), activity.startCall(orgId, id, ccid)]);
        const rows = await prisma.call.count({ where: { providerCallId: ccid } });
        check(rows === 1, `${rows} rows`);
        return `${rows} row`;
      },
    );

    const failed = results.filter((r) => !r.pass);
    expect(failed.map((f) => `${f.name}: ${f.detail}`)).toEqual([]);
  }, 300_000);
});
