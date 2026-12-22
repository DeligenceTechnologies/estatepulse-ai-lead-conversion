import { randomUUID } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import type { CallDisposition, LeadStatus } from '@prisma/client';
import { DelayedError, Queue, Worker, type Job } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/auth/auth.types';
import { redisOptions } from '@/common/config/redis.config';
import { PrismaService } from '@/common/prisma/prisma.service';
import { RedisService } from '@/common/service/redis.service';
import { leadZone } from '@/common/utils/lead-timezone';
import { nextLeadContactAt, weekdayOf } from '@/common/utils/quiet-hours';
import { CASL_CONSENT_REVIEW, CONSENT_POLICY_REVIEW } from '@/lead/consent';
import { LeadStateService } from '@/lead/lead-state.service';
import { LeadsController } from '@/lead/leads.controller';
import { CALL_QUEUE } from '@/queue/queue.constants';
import { ActivityService } from '@/telnyx/activity.service';
import { CallSlots } from '@/telnyx/calls/call-slots';
import { CallQueue } from '@/telnyx/calls/call.queue';
import type { CallJobData } from '@/telnyx/calls/call.types';
import { CallWorker } from '@/telnyx/calls/call.worker';
import { ChatOutcomeService } from '@/telnyx/chat-outcome.service';
import { EngineService } from '@/telnyx/engine.service';
import { DEFAULT_POINTS, DEFAULT_THRESHOLDS, type Extraction } from '@/telnyx/lead-scoring';
import { OptOutService } from '@/telnyx/opt-out.service';
import { CallbackService } from '@/telnyx/tools/callback.service';
import { OutcomeService } from '@/telnyx/tools/outcome.service';
import { FollowupRunner } from './followup.runner';
import { ANSWERED_REVIEW, CALLBACK_NOT_PLACED_REVIEW, CALL_UNSCORED_REVIEW, FollowupService, NOT_REACHED_REVIEW } from './followup.service';

/**
 * Long, branching follow-up sequences run end to end on the real database (backend/.env) and a real
 * call queue (BullMQ on the REDIS_URL Redis, under a throwaway int-test prefix). The runner decides each
 * step, the real CallWorker takes each queued call and decides whether to dial it, and calls end through
 * the same hang-up code the Telnyx webhook runs (ActivityService.onCallHangup, CallbackService.onCallEnded).
 * Only Telnyx and the AI are stand-ins: a dial returns a made-up call id, a text is recorded and never
 * sent, and how a call ended, or what a chat said, is handed in by the scenario. Nothing reaches a phone.
 *
 * Leads get a time zone where it is early afternoon now (their phone still decides the state rules, the
 * Florida call cap and CASL), so the suite runs at any hour. Waits are skipped by moving the lead's own
 * history back (elapse) and by promoting delayed call jobs; every check still runs on the real clock.
 * The runner is driven one enrolment at a time, for this test's office only: never its poll.
 * Run: npx vitest run -c vitest.integration.config.ts src/followup/followup-complex.int.ts
 */

const prisma = new PrismaService({ get: () => undefined } as unknown as ConfigService);
const state = new LeadStateService(prisma);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---- the office's rules, changed per scenario -------------------------------------------------------

type Rules = {
  respectQuietHours?: boolean;
  quietHours?: { start: string; end: string };
  skipDays?: number[];
  limits?: Partial<{ callsPerDay: number; smsPerDay: number; redialGapMinutes: number; chatQuietMinutes: number }>;
  consent?: Record<string, unknown>;
};
const baseRules = () => ({
  respectQuietHours: false,
  quietHours: undefined as { start: string; end: string } | undefined,
  skipDays: [] as number[],
  limits: { callsPerDay: 0, smsPerDay: 0, redialGapMinutes: 0, chatQuietMinutes: 30 },
  consent: undefined as Record<string, unknown> | undefined,
});
let guardrails = baseRules();
function setRules(patch: Rules = {}): void {
  const base = baseRules();
  guardrails = { ...base, ...patch, limits: { ...base.limits, ...(patch.limits ?? {}) } } as typeof guardrails;
}
const strategies = { getStrategy: async () => ({ name: 'Complex test', guardrails, steps: [] }) };
let callbackRetry = { retryAttempts: 0, retryMinutes: 15 };
const callTools = {
  settings: async () => ({ confirmSms: false, confirmMessage: '', textBack: false, textBackMessage: '', ...callbackRetry }),
};

// ---- Redis: the real call queue and call slots, under a prefix only this run uses ------------------

const prefix = `int-test-${randomUUID()}`;
const env: Record<string, unknown> = {
  QUEUE_PREFIX: prefix,
  CALL_SLOT_TTL_MS: 60_000,
  FOLLOWUP_BATCH_SIZE: 20,
  FOLLOWUP_POLL_MS: 3_600_000,
  FOLLOWUP_STUCK_AFTER_MS: 600_000,
  AI_OPENING_WAIT_MS: 0,
};
const config = {
  get: (k: string) => env[k],
  getOrThrow: (k: string) => (k === 'REDIS_URL' ? process.env.REDIS_URL : env[k]),
} as unknown as ConfigService;
const redis = new RedisService(config as never);
const slots = new CallSlots(redis, config as never);
const connection = { ...redisOptions(process.env.REDIS_URL!), maxRetriesPerRequest: null };
const queue = new Queue<CallJobData>(CALL_QUEUE, { connection, prefix });
const callQueue = new CallQueue(queue as never);
/** Takes jobs by hand (no processor): each one is handed to the real CallWorker.process. */
const puller = new Worker<CallJobData>(CALL_QUEUE, null, { connection, prefix, lockDuration: 60_000 });

// ---- Telnyx stand-ins ------------------------------------------------------------------------------

/** Every text handed to "Telnyx", by phone. A key it has answered before gets that answer again (Idempotency-Key). */
const outbox: { phone: string; text: string }[] = [];
const answeredKeys = new Map<string, { id: string; text: string }>();
/** Errors the next sends to a phone get, in order. */
const smsFailures = new Map<string, string[]>();
const sms = {
  sendSms: vi.fn(async (_org: string, phone: string, text: string, opts?: { idempotencyKey?: string }) => {
    const prior = opts?.idempotencyKey ? answeredKeys.get(opts.idempotencyKey) : undefined;
    if (prior) return prior;
    const failure = smsFailures.get(phone)?.shift();
    if (failure) throw new Error(failure);
    outbox.push({ phone, text });
    const answer = { id: `fake-sms-${randomUUID()}`, text };
    if (opts?.idempotencyKey) answeredKeys.set(opts.idempotencyKey, answer);
    return answer;
  }),
};
/** Every dial the worker asked "Telnyx" for, with what it passed along. */
const dials: { leadId: string; phone: string; meta: Record<string, unknown>; ccid?: string; error?: string }[] = [];
const dialFailures = new Map<string, string[]>();
const voice = {
  placeCall: vi.fn(async (_org: string, phone: string, meta: Record<string, unknown>) => {
    const failure = dialFailures.get(phone)?.shift();
    if (failure) {
      dials.push({ leadId: String(meta.leadId), phone, meta, error: failure });
      throw new Error(failure);
    }
    const ccid = `fake-ccid-${randomUUID()}`;
    dials.push({ leadId: String(meta.leadId), phone, meta, ccid });
    return { call_control_id: ccid };
  }),
};
const creds = { getCreds: async () => ({ apiKey: 'fake', fromNumber: '+12895550100' }) };
const conversations = { appendOurMessage: async () => undefined, pauseAi: async () => undefined };
const slack = { leadHot: vi.fn(), meetingBooked: vi.fn(), meetingCanceled: vi.fn() };

// ---- the real services --------------------------------------------------------------------------------

const followup = new FollowupService(prisma, strategies as never, state);
const activity = new ActivityService(
  prisma,
  creds as never,
  null as never,
  { greetingOf: async () => null } as never,
  slots,
  config as never,
  state,
  null as never,
  null as never,
  { get: async () => [] } as never,
);
const optOuts = new OptOutService(prisma, state, followup);
const engine = new EngineService(prisma, strategies as never, sms as never, callQueue, activity, followup, state, conversations as never, optOuts, creds as never, slack as never);
const runner = new FollowupRunner(prisma, config as never, followup, sms as never, callQueue, activity, state, conversations as never, optOuts);
const callbacks = new CallbackService(prisma, state, followup, engine, callQueue, sms as never, activity, conversations as never, callTools as never);
const outcomes = new OutcomeService(prisma, state, optOuts, engine);
const scoring = { getSettings: async () => ({ thresholds: DEFAULT_THRESHOLDS, points: DEFAULT_POINTS }) };
const chats = new ChatOutcomeService(prisma, { onChatRead: () => undefined } as never, scoring as never, engine, followup, outcomes);
const callWorker = new CallWorker(prisma, config as never, followup, voice as never, activity, slots, state);
const fake = () => new Proxy({}, { get: () => vi.fn(async () => ({})) }) as any;
const leads = new LeadsController(prisma, fake(), fake(), fake(), fake(), fake(), fake());

let orgId: string;
let orgName: string;
let admin: AuthContext;
let formSourceId: string;
let crmSourceId: string;

// ---- the sequences ----------------------------------------------------------------------------------

const SEQUENCES = {
  deep: {
    code: 'cx-deep',
    name: 'No answer, nine steps',
    triggers: ['follow_up_no_answer'],
    closeOutHours: 24,
    closeOutUnresponsive: true,
    steps: [
      { id: 'd1', actionType: 'voice', delayMinutes: 0, messageTemplate: null, voicePrompt: 'First call after the form', maxAttempts: 1, voicemail: 'leave' },
      { id: 'd2', actionType: 'sms', delayMinutes: 5, messageTemplate: 'Hi {{firstName}}, sorry I missed you. {{brokerage}} here about homes in {{location}}.', voicePrompt: null, maxAttempts: 1, onlyIf: { lastCallMissed: true } },
      { id: 'd3', actionType: 'voice', delayMinutes: 1440, messageTemplate: null, voicePrompt: 'Second try', maxAttempts: 1, voicemail: 'skip' },
      { id: 'd4', actionType: 'sms', delayMinutes: 10, messageTemplate: 'Tried you again, {{firstName}}. Text back any time.', voicePrompt: null, maxAttempts: 1, onlyIf: { lastCallMissed: true } },
      { id: 'd5', actionType: 'sms', delayMinutes: 2880, messageTemplate: 'Still looking around {{budget}}?', voicePrompt: null, maxAttempts: 1, onlyIf: { noReply: true } },
      { id: 'd6', actionType: 'voice', delayMinutes: 2880, messageTemplate: null, voicePrompt: 'Third try', maxAttempts: 1 },
      { id: 'd7', actionType: 'sms', delayMinutes: 5, messageTemplate: 'Missed you again', voicePrompt: null, maxAttempts: 1, onlyIf: { lastCallMissed: true } },
      { id: 'd8', actionType: 'sms', delayMinutes: 5760, messageTemplate: 'Last check-in from {{brokerage}}', voicePrompt: null, maxAttempts: 1, onlyIf: { noReply: true } },
      { id: 'd9', actionType: 'voice', delayMinutes: 7200, messageTemplate: null, voicePrompt: 'Final call', maxAttempts: 1 },
    ],
  },
  nurture: {
    code: 'cx-nurture',
    name: 'Warm lead, six steps',
    triggers: ['qualified_warm'],
    closeOutHours: 48,
    closeOutUnresponsive: false,
    steps: [
      { id: 'w1', actionType: 'sms', delayMinutes: 0, messageTemplate: 'Great talking, {{firstName}}', voicePrompt: null, maxAttempts: 1 },
      { id: 'w2', actionType: 'voice', delayMinutes: 2880, messageTemplate: null, voicePrompt: 'Check in', maxAttempts: 1 },
      { id: 'w3', actionType: 'sms', delayMinutes: 5, messageTemplate: 'Sorry I missed you', voicePrompt: null, maxAttempts: 1, onlyIf: { lastCallMissed: true } },
      { id: 'w4', actionType: 'sms', delayMinutes: 1440, messageTemplate: 'Any questions about {{location}}?', voicePrompt: null, maxAttempts: 1, onlyIf: { noReply: true } },
      { id: 'w5', actionType: 'voice', delayMinutes: 2880, messageTemplate: null, voicePrompt: 'Second check in', maxAttempts: 1, voicemail: 'leave' },
      { id: 'w6', actionType: 'sms', delayMinutes: 4320, messageTemplate: 'New listings this week', voicePrompt: null, maxAttempts: 1 },
    ],
  },
  burst: {
    code: 'cx-burst',
    name: 'Three texts and two calls at once',
    triggers: ['follow_up_other'],
    closeOutHours: 48,
    closeOutUnresponsive: true,
    steps: [
      { id: 's1', actionType: 'sms', delayMinutes: 0, messageTemplate: 'One', voicePrompt: null, maxAttempts: 1 },
      { id: 's2', actionType: 'sms', delayMinutes: 0, messageTemplate: 'Two', voicePrompt: null, maxAttempts: 1 },
      { id: 's3', actionType: 'sms', delayMinutes: 0, messageTemplate: 'Three', voicePrompt: null, maxAttempts: 1 },
      { id: 'v1', actionType: 'voice', delayMinutes: 0, messageTemplate: null, voicePrompt: 'Call one', maxAttempts: 1 },
      { id: 'v2', actionType: 'voice', delayMinutes: 0, messageTemplate: null, voicePrompt: 'Call two', maxAttempts: 1 },
    ],
  },
  calls: {
    code: 'cx-calls',
    name: 'Four calls in a row',
    triggers: ['follow_up_needs_time'],
    closeOutHours: 48,
    closeOutUnresponsive: true,
    steps: [1, 2, 3, 4].map((n) => ({ id: `c${n}`, actionType: 'voice', delayMinutes: 0, messageTemplate: null, voicePrompt: `Call ${n}`, maxAttempts: 1 })),
  },
  short: {
    code: 'cx-short',
    name: 'One call, one text',
    triggers: ['qualified_cold'],
    closeOutHours: 48,
    closeOutUnresponsive: true,
    steps: [
      { id: 't1', actionType: 'voice', delayMinutes: 0, messageTemplate: null, voicePrompt: 'Only call', maxAttempts: 1 },
      { id: 't2', actionType: 'sms', delayMinutes: 0, messageTemplate: 'Hi {{firstName}}', voicePrompt: null, maxAttempts: 1 },
    ],
  },
  edit: {
    code: 'cx-edit',
    name: 'Edited while running',
    triggers: [],
    closeOutHours: 48,
    closeOutUnresponsive: true,
    steps: [
      { id: 'e1', actionType: 'voice', delayMinutes: 0, messageTemplate: null, voicePrompt: 'Edit test call', maxAttempts: 1 },
      { id: 'e2', actionType: 'sms', delayMinutes: 5, messageTemplate: 'Sorry I missed you', voicePrompt: null, maxAttempts: 1, onlyIf: { lastCallMissed: true } },
      { id: 'e3', actionType: 'voice', delayMinutes: 1440, messageTemplate: null, voicePrompt: 'Edit test call two', maxAttempts: 1 },
      { id: 'e4', actionType: 'sms', delayMinutes: 1440, messageTemplate: 'Last one', voicePrompt: null, maxAttempts: 1 },
    ],
  },
};
type SeqKey = keyof typeof SEQUENCES;
const ids = Object.fromEntries(Object.keys(SEQUENCES).map((k) => [k, ''])) as Record<SeqKey, string>;

// ---- leads ----------------------------------------------------------------------------------------

/** Zones covering every UTC offset; the one where it is nearest 13:00 now, with the lead's legal hours open now and for two hours, is used. */
const ZONES = [
  'Pacific/Kiritimati', 'Pacific/Auckland', 'Australia/Sydney', 'Asia/Tokyo', 'Asia/Shanghai', 'Asia/Bangkok', 'Asia/Dhaka',
  'Asia/Karachi', 'Asia/Dubai', 'Europe/Moscow', 'Africa/Cairo', 'Europe/Paris', 'Europe/London', 'Atlantic/Azores', 'America/Noronha',
  'America/Sao_Paulo', 'America/Halifax', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles',
  'America/Anchorage', 'Pacific/Honolulu', 'Pacific/Pago_Pago',
];
function localTime(tz: string, at = new Date()): { hour: number; minute: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).formatToParts(at).map((p) => [p.type, p.value]),
  );
  return { hour: Number(parts.hour), minute: Number(parts.minute) };
}
function middayZone(phone: string): string {
  const now = new Date();
  const later = new Date(now.getTime() + 2 * HOUR);
  const ranked = ZONES.map((tz) => {
    const t = localTime(tz, now);
    return { tz, distance: Math.abs(t.hour + t.minute / 60 - 13) };
  }).sort((a, b) => a.distance - b.distance);
  for (const { tz } of ranked) {
    const zone = leadZone({ timezone: tz, normalizedPhone: phone, phone } as never);
    const open = (at: Date) => {
      const w = nextLeadContactAt(zone, { quiet: undefined, skipDays: [] }, at);
      return !!w.allowedAt && w.allowedAt.getTime() <= at.getTime();
    };
    if (open(now) && open(later)) return tz;
  }
  throw new Error(`no zone where ${phone} may be contacted for the next two hours`);
}

let phoneSeq = 10;
/** A fictional number (555-01xx) in Chicago (no state rules), Miami (Florida's cap) or Toronto (CASL). */
const newPhone = (area: '312' | '305' | '416') => `+1${area}55501${String(phoneSeq++).padStart(2, '0')}`;

interface LeadOptions {
  area?: '312' | '305' | '416';
  phone?: string;
  source?: 'form' | 'crm';
  consent?: 'granted' | 'pending';
  createdAt?: Date;
  reason?: string;
  temperature?: string;
}
/** A lead parked in follow-up after its new-lead run, as the strategy leaves one. */
async function newLead(name: string, o: LeadOptions = {}): Promise<{ id: string; phone: string; zone: string }> {
  const phone = o.phone ?? newPhone(o.area ?? '312');
  const zone = middayZone(phone);
  const firstContactAt = new Date(Date.now() - 3 * DAY);
  const lead = await prisma.lead.create({
    data: {
      orgId,
      firstName: name,
      lastName: 'Complex',
      phone,
      normalizedPhone: phone,
      phoneValid: true,
      timezone: zone,
      status: 'follow_up',
      followUpReason: (o.reason ?? 'no_answer') as never,
      consentStatus: o.consent ?? 'granted',
      firstContactAt,
      location: 'Lincoln Park',
      maxBudget: 650000,
      ...(o.temperature ? { temperature: o.temperature as never } : {}),
      ...(o.source ? { leadSourceId: o.source === 'form' ? formSourceId : crmSourceId } : {}),
      ...(o.createdAt ? { createdAt: o.createdAt } : {}),
    },
  });
  await prisma.leadEvent.create({
    data: { orgId, leadId: lead.id, type: 'status_changed', fromStatus: 'contacting', toStatus: 'follow_up', source: 'strategy', actorType: 'system', createdAt: new Date(firstContactAt.getTime() + HOUR) },
  });
  return { id: lead.id, phone, zone };
}

// ---- driving it ---------------------------------------------------------------------------------

/** The lead's live enrolment, run now as the runner would once it is due. A run that failed is an error here. */
async function runStep(leadId: string): Promise<void> {
  const e = await prisma.sequenceEnrollment.findFirst({ where: { leadId, status: { in: ['active', 'paused'] } } });
  if (!e) throw new Error('no live enrolment to run');
  await prisma.sequenceEnrollment.update({ where: { id: e.id }, data: { lockedBy: (runner as any).instanceId, lockedAt: new Date(), nextActionAt: new Date(), lastError: null } });
  await (runner as any).execute({ id: e.id, organization_id: e.orgId, lead_id: e.leadId, sequence_id: e.sequenceId, current_step: e.currentStep, attempts: 1, enrolled_at: e.enrolledAt });
  await sleep(300); // events are written without waiting
  const after = await prisma.sequenceEnrollment.findUnique({ where: { id: e.id }, select: { lastError: true } });
  if (after?.lastError) throw new Error(`the runner failed on step ${e.currentStep}: ${after.lastError}`);
}

interface Pulled {
  leadId: string;
  source: string;
  step?: number;
  result: 'done' | 'delayed';
  until?: number;
}
/** Every call job that is due goes through the real CallWorker, as BullMQ would hand it out. */
async function drainCalls(): Promise<Pulled[]> {
  const out: Pulled[] = [];
  for (let i = 0; i < 40; i++) {
    const token = randomUUID();
    const job = (await puller.getNextJob(token, { block: false })) as Job<CallJobData> | undefined;
    if (!job) break;
    const seen: Pulled = { leadId: job.data.leadId, source: job.data.source, step: job.data.step, result: 'done' };
    const original = job.moveToDelayed.bind(job);
    job.moveToDelayed = async (until: number, t?: string) => {
      seen.until = until;
      return original(until, t);
    };
    try {
      await callWorker.process(job, token);
      await job.moveToCompleted('done', token, false);
    } catch (error) {
      if (!(error instanceof DelayedError)) {
        await job.moveToFailed(error as Error, token, false);
        throw error;
      }
      seen.result = 'delayed';
    }
    out.push(seen);
  }
  await sleep(250);
  return out;
}

/** The lead's delayed call jobs are due now (their wait is over); returns how many. */
async function promote(leadId: string): Promise<number> {
  let n = 0;
  for (const j of await queue.getDelayed()) {
    if (j.data.leadId !== leadId) continue;
    await j.promote();
    n += 1;
  }
  return n;
}

/** The lead's callback is due now: its time on the lead and on its job moved to a second ago. */
async function callbackDueNow(leadId: string): Promise<void> {
  const at = new Date(Date.now() - 1000);
  await prisma.lead.update({ where: { id: leadId }, data: { callbackAt: at } });
  const jobs = (await queue.getDelayed()).filter((j) => j.data.leadId === leadId && j.data.source === 'callback');
  const latest = jobs.sort((a, b) => Date.parse(b.data.callbackAt ?? '') - Date.parse(a.data.callbackAt ?? ''))[0];
  if (!latest) throw new Error('no callback job waiting');
  await latest.updateData({ ...latest.data, callbackAt: at.toISOString() });
  await latest.promote();
}

/** Time passes for these leads: their enrolments, history, texts and calls move back by `ms`. */
async function elapse(leadIds: string | string[], ms: number): Promise<void> {
  const by = `${Math.round(ms / 1000)} seconds`;
  for (const id of [leadIds].flat()) {
    await prisma.$executeRaw`UPDATE sequence_enrollments SET enrolled_at = enrolled_at - ${by}::interval, stopped_at = stopped_at - ${by}::interval WHERE lead_id = ${id}::uuid`;
    await prisma.$executeRaw`UPDATE lead_events SET created_at = created_at - ${by}::interval WHERE lead_id = ${id}::uuid`;
    await prisma.$executeRaw`UPDATE messages SET created_at = created_at - ${by}::interval, sent_at = sent_at - ${by}::interval, delivered_at = delivered_at - ${by}::interval WHERE lead_id = ${id}::uuid`;
    await prisma.$executeRaw`UPDATE calls SET created_at = created_at - ${by}::interval, started_at = started_at - ${by}::interval, ended_at = ended_at - ${by}::interval WHERE lead_id = ${id}::uuid`;
  }
}

const HANGUPS: Record<string, { hangup_cause: string; sip_hangup_cause?: string }> = {
  no_answer: { hangup_cause: 'timeout' },
  busy: { hangup_cause: 'user_busy' },
  rejected: { hangup_cause: 'call_rejected' },
  failed: { hangup_cause: 'unspecified', sip_hangup_cause: '503' },
  connected: { hangup_cause: 'normal_clearing' },
  voicemail: { hangup_cause: 'normal_clearing' },
};
/**
 * The lead's ringing call ends as Telnyx would report it, through the webhook's own hang-up code. An
 * answered call (connected, voicemail) is first marked answered, as the answered webhook does.
 */
async function hangUp(leadId: string, how: keyof typeof HANGUPS): Promise<{ id: string; createdAt: Date; disposition: CallDisposition | null }> {
  const call = await prisma.call.findFirst({ where: { leadId, status: { in: ['ringing', 'in_progress'] } }, orderBy: { createdAt: 'desc' } });
  if (!call?.providerCallId) throw new Error('no ringing call to hang up');
  if (how === 'connected' || how === 'voicemail') {
    await prisma.call.update({
      where: { id: call.id },
      data: { status: 'in_progress', startedAt: new Date(Date.now() - (how === 'connected' ? 95_000 : 40_000)), ...(how === 'voicemail' ? { disposition: 'voicemail' } : {}) },
    });
  }
  if (await activity.onCallHangup(call.providerCallId, HANGUPS[how])) await callbacks.onCallEnded(call.providerCallId);
  await sleep(250);
  const ended = await prisma.call.findUniqueOrThrow({ where: { id: call.id }, select: { id: true, createdAt: true, disposition: true } });
  if (ended.disposition !== how) throw new Error(`the call ended as ${ended.disposition}, not ${how}`);
  return ended;
}

/** A text from the lead, as InboundSmsService stores it and moves the lead (the AI answers it). */
async function leadTexts(leadId: string, body: string): Promise<void> {
  const at = new Date();
  await prisma.message.create({
    data: { orgId, leadId, senderType: 'lead', direction: 'inbound', channel: 'sms', body, deliveryStatus: 'delivered', sentAt: at, deliveredAt: at, createdAt: at },
  });
  await state.move(leadId, 'engaged' as LeadStatus, { source: 'sms_reply', reason: 'Replied by SMS; the AI is answering', channel: 'sms' });
}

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

// ---- reading it back --------------------------------------------------------------------------------

const live = (leadId: string) =>
  prisma.sequenceEnrollment.findFirst({ where: { leadId, status: { in: ['active', 'paused'] } }, select: { sequenceId: true, currentStep: true, nextActionAt: true, status: true } });
/** The lead's finished enrolments, with why each ended: stopped_reason, or for a completed one the reason code on its history line. */
async function ended(leadId: string) {
  const rows = await prisma.sequenceEnrollment.findMany({
    where: { leadId, status: { in: ['stopped', 'completed'] } },
    orderBy: { enrolledAt: 'asc' },
    select: { id: true, sequenceId: true, status: true, stoppedReason: true, currentStep: true },
  });
  const completed = await prisma.leadEvent.findMany({ where: { leadId, type: 'sequence_completed' }, select: { payload: true } });
  const codeOf = (id: string) => (completed.map((e) => e.payload as { enrollmentId?: string; reasonCode?: string }).find((p) => p.enrollmentId === id)?.reasonCode ?? null);
  return rows.map(({ id, ...r }) => ({ ...r, stoppedReason: r.stoppedReason ?? codeOf(id) }));
}
const leadNow = (id: string) =>
  prisma.lead.findUniqueOrThrow({ where: { id }, select: { status: true, followUpReason: true, callbackAt: true, reviewReasons: true, dncStatus: true, consentStatus: true } });
const nameOf = (sequenceId?: string) => (Object.entries(ids).find(([, id]) => id === sequenceId)?.[0] ?? 'none') as SeqKey | 'none';
async function where(leadId: string): Promise<string> {
  const e = await live(leadId);
  return e ? `${nameOf(e.sequenceId)}@${e.currentStep}` : 'none';
}
/** What was texted to the lead, from the messages table (what recordSms stored). */
const textsTo = async (leadId: string) =>
  (await prisma.message.findMany({ where: { leadId, direction: 'outbound', channel: 'sms' }, orderBy: { createdAt: 'asc' }, select: { body: true, deliveryStatus: true } })).map((m) => m.body ?? '');
const dialsTo = (leadId: string) => dials.filter((d) => d.leadId === leadId && !d.error);
const eventsOf = (leadId: string, type: string) =>
  prisma.leadEvent.findMany({ where: { leadId, type }, orderBy: { createdAt: 'asc' }, select: { reason: true, channel: true, payload: true, createdAt: true } });
const stepOf = (e: { payload: unknown }) => (e.payload as { stepId?: string } | null)?.stepId;
const minutesFromNow = (d: Date | number | null | undefined) => (d == null ? NaN : Math.round((new Date(d).getTime() - Date.now()) / MIN));

interface Outcome {
  name: string;
  expected: string;
  pass: boolean;
  detail: string;
}
const results: Outcome[] = [];
async function scenario(name: string, expected: string, run: () => Promise<string | void>): Promise<void> {
  setRules();
  callbackRetry = { retryAttempts: 0, retryMinutes: 15 };
  try {
    results.push({ name, expected, pass: true, detail: (await run()) ?? '' });
  } catch (error) {
    results.push({ name, expected, pass: false, detail: (error as Error).message });
  } finally {
    setRules();
  }
}
function check(ok: boolean, why: string): void {
  if (!ok) throw new Error(why);
}

beforeAll(async () => {
  orgName = `followup-complex-int ${randomUUID().slice(0, 8)}`;
  orgId = (await prisma.organization.create({ data: { name: orgName } })).id;
  await prisma.organizationSetting.create({ data: { orgId, timezone: 'Europe/London' } });
  for (const [key, s] of Object.entries(SEQUENCES) as [SeqKey, (typeof SEQUENCES)[SeqKey]][]) {
    ids[key] = (
      await prisma.sequence.create({
        data: { orgId, code: s.code, name: s.name, status: 'active', triggers: s.triggers as never, steps: s.steps as never, closeOutHours: s.closeOutHours, closeOutUnresponsive: s.closeOutUnresponsive },
      })
    ).id;
  }
  formSourceId = (await prisma.leadSource.create({ data: { orgId, name: 'Website form', code: `form-${randomUUID().slice(0, 8)}`, provider: 'TYPEFORM', connectionMethod: 'SYNC' } })).id;
  crmSourceId = (await prisma.leadSource.create({ data: { orgId, name: 'CRM', code: `crm-${randomUUID().slice(0, 8)}`, provider: 'HUBSPOT', connectionMethod: 'SYNC' } })).id;
  const user = await prisma.user.create({ data: { orgId, firstName: 'Admin', lastName: 'Complex', email: `complex-${randomUUID()}@example.test`, password: 'not-a-real-hash' } });
  admin = { userId: user.id, organizationId: orgId, sessionId: randomUUID(), roleIds: [], permissions: ['lead.view', 'lead.view_all', 'lead.edit'] } as AuthContext;
}, 60_000);

afterAll(async () => {
  console.log(
    [
      '',
      'Complex follow-up sequences on the real database and call queue:',
      ...results.map((o) => `  ${o.pass ? 'PASS' : 'FAIL'}  ${o.name}\n        expected: ${o.expected}\n        ${o.detail}`),
    ].join('\n'),
  );
  if (orgId) await prisma.organization.deleteMany({ where: { id: orgId } });
  await puller.close();
  await queue.obliterate({ force: true }).catch(() => undefined);
  await queue.close();
  const keys = await redis.client.keys(`${prefix}:*`);
  if (keys.length) await redis.client.del(...keys);
  await redis.client.quit();
  await prisma.$disconnect();
}, 60_000);

describe('complex follow-up sequences, condition by condition', () => {
  it('runs every scenario', async () => {
    // -----------------------------------------------------------------------------------------
    await scenario(
      'X1: nine steps, the lead never answers',
      '4 calls through the worker (voicemail left, then skipped, as each step says), 5 texts with the lead details filled in, every "only if" met, nothing sent while a call was open, then closed out as unresponsive',
      async () => {
        const { id } = await newLead('Silent');
        check(await followup.enroll(orgId, id, SEQUENCES.deep.code), 'not enrolled');
        await runStep(id); // d1: the call is queued
        check((await where(id)) === 'deep@2', `after d1: ${await where(id)}`);
        await runStep(id); // d2 is due while the d1 call is still in the queue
        check((await textsTo(id)).length === 0 && (await where(id)) === 'deep@2', 'texted while the call was still queued');
        await drainCalls();
        const first = dialsTo(id)[0];
        check(dialsTo(id).length === 1, `${dialsTo(id).length} dials`);
        check(first.meta.voicemail === 'leave' && first.meta.context === 'First call after the form' && first.meta.sequenceId === ids.deep && typeof first.meta.dial === 'string', `dial meta ${JSON.stringify(first.meta)}`);
        await runStep(id); // d2 again, the phone is ringing
        check((await textsTo(id)).length === 0, 'texted while the phone was ringing');
        await hangUp(id, 'voicemail');
        await runStep(id); // d2: missed (voicemail) → text
        const expectText = `Hi Silent, sorry I missed you. ${orgName} here about homes in Lincoln Park.`;
        check((await textsTo(id))[0] === expectText, `d2 text: ${JSON.stringify(await textsTo(id))}`);

        await runStep(id); // d3 call
        await drainCalls();
        check(dialsTo(id)[1]?.meta.voicemail === 'skip', `d3 voicemail ${dialsTo(id)[1]?.meta.voicemail}`);
        await hangUp(id, 'no_answer');
        await runStep(id); // d4 missed → text
        await runStep(id); // d5 no reply → text
        await runStep(id); // d6 call
        await drainCalls();
        await hangUp(id, 'rejected');
        await runStep(id); // d7 declined counts as missed → text
        await runStep(id); // d8 no reply → text
        await runStep(id); // d9 call
        await drainCalls();
        await hangUp(id, 'busy');
        check((await where(id)) === 'deep@10', `after d9: ${await where(id)}`);
        const wait = minutesFromNow((await live(id))?.nextActionAt);
        check(Math.abs(wait - 24 * 60) <= 2, `close-out in ${wait} min, not 24 h`);
        await runStep(id); // the close-out
        const texts = await textsTo(id);
        check(
          JSON.stringify(texts) ===
            JSON.stringify([expectText, 'Tried you again, Silent. Text back any time.', 'Still looking around 650000?', 'Missed you again', `Last check-in from ${orgName}`]),
          `texts ${JSON.stringify(texts)}`,
        );
        check(dialsTo(id).length === 4, `${dialsTo(id).length} dials`);
        const sentSteps = (await eventsOf(id, 'step_sent')).map(stepOf);
        check(sentSteps.join() === 'd1,d2,d3,d4,d5,d6,d7,d8,d9', `steps sent ${sentSteps.join()}`);
        const conditions = (await eventsOf(id, 'step_sent')).map((e) => (e.payload as { condition?: { met?: boolean } }).condition).filter(Boolean);
        check(conditions.length === 5 && conditions.every((c) => c!.met === true), `conditions ${JSON.stringify(conditions)}`);
        const done = (await ended(id)).at(-1);
        check(done?.status === 'completed' && done.stoppedReason === 'exhausted', `ended ${JSON.stringify(done)}`);
        check((await leadNow(id)).status === 'unresponsive', `status ${(await leadNow(id)).status}`);
        return `9/9 steps sent (4 calls, 5 texts); close-out after 24 h; lead unresponsive`;
      },
    );

    // -----------------------------------------------------------------------------------------
    await scenario(
      'X2a: the carrier fails a call, then the number turns out not to exist',
      'a Telnyx 503 on the dial is tried once more 10 min later; a call that failed on the carrier side is placed again before the "missed you" text is judged; the text then follows the real miss; a D50 on the next dial marks the lead invalid and ends the sequence',
      async () => {
        const { id, phone } = await newLead('Carrier');
        await followup.enroll(orgId, id, SEQUENCES.deep.code);
        await runStep(id); // d1 queued
        dialFailures.set(phone, ['Telnyx call failed 503: Service Unavailable']);
        const firstTry = (await drainCalls()).filter((p) => p.leadId === id);
        check(firstTry[0]?.result === 'delayed' && Math.abs(minutesFromNow(firstTry[0].until) - 10) <= 1, `first try ${JSON.stringify(firstTry)}`);
        check((await prisma.call.count({ where: { leadId: id } })) === 0, 'a call row for a dial Telnyx refused');
        await runStep(id); // d2 while the call waits for its retry
        check((await textsTo(id)).length === 0, 'texted before the call went out');
        await promote(id);
        await drainCalls();
        check(dialsTo(id).length === 1, `${dialsTo(id).length} dials after the retry`);
        await hangUp(id, 'failed'); // SIP 503 on the network: never reached the lead
        await runStep(id); // d2: the failed call is placed once more first
        const retry = await eventsOf(id, 'step_retry');
        check(retry.some((e) => e.channel === 'voice'), `no provider retry: ${JSON.stringify(retry)}`);
        check((await textsTo(id)).length === 0, 'texted about a call that never rang');
        await runStep(id); // d2 again before the retry rang: still held
        check((await textsTo(id)).length === 0 && (await where(id)) === 'deep@2', 'went on before the retry call');
        await promote(id);
        await drainCalls();
        check(dialsTo(id).length === 2 && dialsTo(id)[1].meta.context === 'First call after the form', `retry dial ${JSON.stringify(dialsTo(id).at(-1)?.meta)}`);
        await hangUp(id, 'no_answer');
        await runStep(id); // d2: now a real miss → text
        check((await textsTo(id)).length === 1, `texts ${JSON.stringify(await textsTo(id))}`);

        await runStep(id); // d3 call: the number does not exist
        dialFailures.set(phone, ['Telnyx call failed 422: destination number is invalid (D50)']);
        await drainCalls();
        const invalidCall = await prisma.call.findFirst({ where: { leadId: id }, orderBy: { createdAt: 'desc' }, select: { disposition: true } });
        check(invalidCall?.disposition === 'invalid_number', `last call ${invalidCall?.disposition}`);
        check((await leadNow(id)).status === 'invalid', `status ${(await leadNow(id)).status}`);
        await runStep(id); // d4: the gate ends it
        const done = (await ended(id)).at(-1);
        check(done?.stoppedReason === 'lead_invalid', `ended ${JSON.stringify(done)}`);
        return `503 retried once; carrier failure re-placed; text after the real miss; D50 → invalid, stopped ${done?.stoppedReason}`;
      },
    );

    // -----------------------------------------------------------------------------------------
    await scenario(
      'X2b: the lead talks on a sequence call, and the analysis scores them warm',
      'nothing else goes while the analysis is pending; the score ends the sequence (lead_talked) and puts the lead back in the same Warm sequence at the next step; that "missed you" step and the "no reply" step after it are skipped (no call missed since, and its condition was about a skipped step); the next call goes',
      async () => {
        const { id } = await newLead('Talker', { reason: 'not_ready', temperature: 'warm' });
        await followup.enroll(orgId, id, SEQUENCES.nurture.code);
        await runStep(id); // w1 text
        await runStep(id); // w2 call
        await drainCalls();
        const call = await hangUp(id, 'connected');
        check((await leadNow(id)).status === 'engaged', `after the talk: ${(await leadNow(id)).status}`);
        await runStep(id); // w3 while the analysis is pending
        check((await textsTo(id)).length === 1 && (await where(id)) === 'nurture@3', 'went on before the call was analysed');
        await prisma.call.update({ where: { id: call.id }, data: { extractedIntel: { qualification: { temperature: 'warm' } } } });
        await engine.qualified(orgId, id, 'warm', 'Talked about Lincoln Park', { callId: call.id, callStartedAt: call.createdAt });
        const stop = (await ended(id)).at(-1);
        check(stop?.stoppedReason === 'lead_talked' && stop.currentStep === 3, `stopped ${JSON.stringify(stop)}`);
        check((await where(id)) === 'nurture@3', `re-enrolled at ${await where(id)}`);
        check((await prisma.leadEvent.count({ where: { leadId: id, payload: { path: ['resumed'], equals: true } } })) === 1, 'the re-enrolment is not marked as resumed');
        await runStep(id); // w3: no call since the new start
        await runStep(id); // w4: its condition was about w3, which was skipped
        const skipped = (await eventsOf(id, 'step_skipped')).map((e) => `${stepOf(e)}: ${e.reason}`);
        check(skipped.length === 2 && /no call has ended yet/.test(skipped[0]) && /step before, which was skipped/.test(skipped[1]), `skipped ${JSON.stringify(skipped)}`);
        await runStep(id); // w5 call
        await drainCalls();
        check(dialsTo(id).length === 2 && dialsTo(id)[1].meta.voicemail === 'leave', `dials ${JSON.stringify(dialsTo(id).map((d) => d.meta))}`);
        await hangUp(id, 'no_answer');
        return `held for the analysis; stopped lead_talked at 3; resumed in nurture@3; w3/w4 skipped; w5 dialed`;
      },
    );

    // -----------------------------------------------------------------------------------------
    await scenario(
      'X2c: the lead talks, but no analysis ever comes',
      'held for 10 minutes; then the sequence ends (lead_talked) and a person is asked to decide',
      async () => {
        const { id } = await newLead('Unscored');
        await followup.enroll(orgId, id, SEQUENCES.deep.code);
        await runStep(id);
        await drainCalls();
        await hangUp(id, 'connected');
        await runStep(id);
        check((await where(id)) === 'deep@2', `moved on at once: ${await where(id)}`);
        await elapse(id, 11 * MIN);
        await runStep(id);
        const done = (await ended(id)).at(-1);
        check(done?.stoppedReason === 'lead_talked', `ended ${JSON.stringify(done)}`);
        check((await leadNow(id)).reviewReasons.includes(CALL_UNSCORED_REVIEW), `reasons ${JSON.stringify((await leadNow(id)).reviewReasons)}`);
        check((await textsTo(id)).length === 0, 'texted after a conversation');
        return 'held, then stopped lead_talked and flagged for a person';
      },
    );

    // -----------------------------------------------------------------------------------------
    await scenario(
      'X3: the lead texts back mid-sequence, and the branches turn',
      'no call into a live chat (runner and worker both wait for 15 quiet minutes); after a declined call the redial gap holds the next call; a text after a missed call skips "sorry I missed you" and, through it, the "no reply" step; a later real miss is texted; "no reply" steps stop once they replied; the close-out says they responded and asks an agent',
      async () => {
        setRules({ limits: { chatQuietMinutes: 15, redialGapMinutes: 60 } });
        const { id } = await newLead('Chatty');
        await followup.enroll(orgId, id, SEQUENCES.deep.code);
        await runStep(id);
        await drainCalls();
        await hangUp(id, 'no_answer');
        await runStep(id); // d2 text
        await leadTexts(id, 'Who is this?');
        await chatRead(id);
        check((await where(id)) === 'deep@3', `the chat moved the sequence: ${await where(id)}`);
        await runStep(id); // d3 call while they are texting
        check(dialsTo(id).length === 1 && (await prisma.leadEvent.count({ where: { leadId: id, type: 'step_sent', channel: 'voice' } })) === 1, 'queued a call into the chat');
        await elapse(id, 20 * MIN);
        await runStep(id); // d3 queued now
        await leadTexts(id, 'Actually, call me after 5');
        const waited = (await drainCalls()).filter((p) => p.leadId === id);
        check(waited[0]?.result === 'delayed' && Math.abs(minutesFromNow(waited[0].until) - 15) <= 1 && dialsTo(id).length === 1, `worker ${JSON.stringify(waited)}`);
        await elapse(id, 20 * MIN);
        await promote(id);
        await drainCalls();
        check(dialsTo(id).length === 2, `${dialsTo(id).length} dials`);
        await hangUp(id, 'rejected');
        await leadTexts(id, 'Sorry, in a meeting');
        await elapse(id, 20 * MIN);
        await runStep(id); // d4: they texted after the call
        await runStep(id); // d5: about d4, which was skipped
        const skipped = (await eventsOf(id, 'step_skipped')).map((e) => `${stepOf(e)}: ${e.reason}`);
        check(skipped.length === 2 && skipped[0].startsWith('d4') && /texted us since/.test(skipped[0]) && skipped[1].startsWith('d5'), `skipped ${JSON.stringify(skipped)}`);
        await runStep(id); // d6 call: declined 20 min ago, the gap is 60
        const gap = (await drainCalls()).filter((p) => p.leadId === id);
        check(gap[0]?.result === 'delayed' && Math.abs(minutesFromNow(gap[0].until) - 40) <= 1, `redial gap ${JSON.stringify(gap)}`);
        await elapse(id, 45 * MIN);
        await promote(id);
        await drainCalls();
        check(dialsTo(id).length === 3, `${dialsTo(id).length} dials`);
        await hangUp(id, 'no_answer');
        await runStep(id); // d7: a real miss, no text since it → sent
        await runStep(id); // d8: they replied (earlier) → skipped
        await runStep(id); // d9 call
        await drainCalls();
        await hangUp(id, 'no_answer');
        await runStep(id); // close-out
        const texts = await textsTo(id);
        check(JSON.stringify(texts) === JSON.stringify([`Hi Chatty, sorry I missed you. ${orgName} here about homes in Lincoln Park.`, 'Missed you again']), `texts ${JSON.stringify(texts)}`);
        const d8 = (await eventsOf(id, 'step_skipped')).find((e) => stepOf(e) === 'd8');
        check(/they have/.test(d8?.reason ?? ''), `d8 ${d8?.reason}`);
        const done = (await ended(id)).at(-1);
        check(done?.status === 'completed' && done.stoppedReason === 'lead_responded', `ended ${JSON.stringify(done)}`);
        const l = await leadNow(id);
        check(l.reviewReasons.includes(ANSWERED_REVIEW) && l.status !== 'unresponsive', `lead ${l.status} ${JSON.stringify(l.reviewReasons)}`);
        return `chat held runner and worker; gap held d6 40 min; d4,d5,d8 skipped; 2 texts, 4 calls; lead_responded + agent flag`;
      },
    );

    // -----------------------------------------------------------------------------------------
    await scenario(
      'X4a: the office allows 2 texts and 1 call a day',
      'the third text and the second call wait for the lead\'s next day (held, never dropped) and go then',
      async () => {
        setRules({ limits: { smsPerDay: 2, callsPerDay: 1 } });
        const { id } = await newLead('Limited', { reason: 'other' });
        await followup.enroll(orgId, id, SEQUENCES.burst.code);
        await runStep(id);
        await runStep(id);
        await runStep(id); // s3: over the day's limit
        check((await textsTo(id)).length === 2, `texts ${JSON.stringify(await textsTo(id))}`);
        const held = (await eventsOf(id, 'step_held')).at(-1);
        const wait = minutesFromNow((await live(id))?.nextActionAt);
        check(!!held && (await where(id)) === 'burst@3' && wait > 8 * 60, `held ${held?.reason}, due in ${wait} min`);
        await elapse(id, DAY);
        await runStep(id); // s3 the next day
        check((await textsTo(id)).length === 3, 's3 not sent the next day');
        await runStep(id); // v1
        await drainCalls();
        await hangUp(id, 'no_answer');
        await runStep(id); // v2: one call a day
        check(dialsTo(id).length === 1 && (await where(id)) === 'burst@5', `v2: ${dialsTo(id).length} dials, ${await where(id)}`);
        await elapse(id, DAY);
        await runStep(id);
        await drainCalls();
        check(dialsTo(id).length === 2, `${dialsTo(id).length} dials the next day`);
        await hangUp(id, 'no_answer');
        return `s3 held "${held?.reason}" then sent; v2 held then dialed`;
      },
    );

    // -----------------------------------------------------------------------------------------
    await scenario(
      'X4b: two lead records with one phone number (texts)',
      'the second record\'s text waits 10 min after the first\'s; the day\'s 2 texts are counted for the number, not per record',
      async () => {
        setRules({ limits: { smsPerDay: 2 } });
        const phone = newPhone('312');
        const a = await newLead('TwinA', { phone, reason: 'other' });
        const b = await newLead('TwinB', { phone, reason: 'other' });
        await followup.enroll(orgId, a.id, SEQUENCES.burst.code);
        await followup.enroll(orgId, b.id, SEQUENCES.burst.code);
        await runStep(a.id); // A s1
        await runStep(b.id); // B s1: same number a moment ago
        check((await textsTo(b.id)).length === 0, 'B texted right after A');
        const wait = minutesFromNow((await live(b.id))?.nextActionAt);
        check(wait >= 9 && wait <= 10, `B due in ${wait} min`);
        await elapse([a.id, b.id], 11 * MIN);
        await runStep(b.id); // B s1 now
        await runStep(a.id); // A s2: the number has had 2 today
        check((await textsTo(b.id)).length === 1 && (await textsTo(a.id)).length === 1, `A ${await textsTo(a.id)}, B ${await textsTo(b.id)}`);
        check(minutesFromNow((await live(a.id))?.nextActionAt) > 8 * 60, 'A s2 not held to the next day');
        return '10-minute gap across records; limit counted per number';
      },
    );

    // -----------------------------------------------------------------------------------------
    await scenario(
      'X4c: two lead records with one phone number (calls, both queued before either rang)',
      'never two calls at once to one number (the second waits while the first rings); and the office\'s 1 call a day is for the number, so the second record is not called the same day',
      async () => {
        setRules({ limits: { callsPerDay: 1 } });
        const phone = newPhone('312');
        const a = await newLead('PairA', { phone });
        const b = await newLead('PairB', { phone });
        await followup.enroll(orgId, a.id, SEQUENCES.deep.code);
        await followup.enroll(orgId, b.id, SEQUENCES.deep.code);
        await runStep(a.id); // A d1 queued
        await runStep(b.id); // B d1 queued: nothing dialed to the number yet
        const first = await drainCalls();
        check(dialsTo(a.id).length + dialsTo(b.id).length === 1, `${dialsTo(a.id).length + dialsTo(b.id).length} dials at once`);
        check(first.some((p) => p.result === 'delayed'), `worker ${JSON.stringify(first)}`);
        const ringing = dialsTo(a.id).length ? a.id : b.id;
        const other = ringing === a.id ? b.id : a.id;
        await hangUp(ringing, 'no_answer');
        await promote(other);
        const second = (await drainCalls()).filter((p) => p.leadId === other);
        const total = dialsTo(a.id).length + dialsTo(b.id).length;
        check(total === 1, `the number was called ${total} times today (callsPerDay 1): worker ${JSON.stringify(second)}`);
        return `second record waited while the first rang, then held to the next day (${minutesFromNow(second[0]?.until)} min)`;
      },
    );

    // -----------------------------------------------------------------------------------------
    await scenario(
      'X5: the office\'s quiet hours and day off, on the lead\'s clock',
      'quiet hours hold the step and a call already queued until they end; on a day off the step and a queued sequence call wait for the next day, while a callback the lead asked for still goes',
      async () => {
        const { id, zone } = await newLead('Hours');
        await followup.enroll(orgId, id, SEQUENCES.deep.code);
        const t = localTime(zone);
        const quiet = { start: `${String(t.hour - 1).padStart(2, '0')}:00`, end: `${String(t.hour + 2).padStart(2, '0')}:00` };
        const toEnd = (t.hour + 2) * 60 - (t.hour * 60 + t.minute);
        setRules({ respectQuietHours: true, quietHours: quiet });
        await runStep(id);
        const due = minutesFromNow((await live(id))?.nextActionAt);
        check(dialsTo(id).length === 0 && (await where(id)) === 'deep@1' && Math.abs(due - toEnd) <= 2, `quiet: due in ${due} min, expected ${toEnd}`);
        setRules();
        await runStep(id); // queued with quiet hours off…
        setRules({ respectQuietHours: true, quietHours: quiet }); // …and they start before the dial
        const held = (await drainCalls()).filter((p) => p.leadId === id);
        check(held[0]?.result === 'delayed' && Math.abs(minutesFromNow(held[0].until) - toEnd) <= 2, `worker ${JSON.stringify(held)}, expected ${toEnd} min`);
        check((await eventsOf(id, 'contact_held')).some((e) => /contact window/.test(e.reason ?? '')), 'no "waits for the window" line');
        setRules();
        await promote(id);
        await drainCalls();
        check(dialsTo(id).length === 1, `${dialsTo(id).length} dials after quiet hours`);
        await hangUp(id, 'no_answer');
        const today = weekdayOf(zone, new Date());
        setRules({ skipDays: [today] });
        await runStep(id); // d2 on a day off
        const off = minutesFromNow((await live(id))?.nextActionAt);
        check((await textsTo(id)).length === 0 && off > 9 * 60, `day off: texted ${(await textsTo(id)).length}, due in ${off} min`);
        const cb = await callbacks.schedule({ orgId, leadId: id, callId: null }, { inMinutes: 5 });
        check(cb.ok, `callback refused ${JSON.stringify(cb)}`);
        await callbackDueNow(id);
        await drainCalls();
        check(dialsTo(id).length === 2 && !dialsTo(id)[1].meta.sequenceId, `callback on the day off: ${JSON.stringify(dialsTo(id).map((d) => d.meta))}`);
        await hangUp(id, 'no_answer');
        check((await where(id)) === 'deep@2', `after the missed callback: ${await where(id)}`);
        return `quiet ${quiet.start}-${quiet.end} held runner and worker ${toEnd} min; day ${today} off held the text ${off} min; callback dialed`;
      },
    );

    // -----------------------------------------------------------------------------------------
    await scenario(
      'X6: Florida, at most 3 calls in 24 hours to one person',
      'the fourth call waits until 24 h after the first; another lead record with the number waits too; a callback for it is not placed and a person is asked; after 24 h the fourth call goes',
      async () => {
        const phone = newPhone('305');
        const a = await newLead('Florida', { phone, reason: 'needs_time' });
        await followup.enroll(orgId, a.id, SEQUENCES.calls.code);
        for (let n = 1; n <= 3; n++) {
          await runStep(a.id);
          await drainCalls();
          await hangUp(a.id, 'no_answer');
        }
        await runStep(a.id); // c4
        const fourth = (await drainCalls()).filter((p) => p.leadId === a.id);
        const firstCall = await prisma.call.findFirstOrThrow({ where: { leadId: a.id }, orderBy: { createdAt: 'asc' } });
        const expectedUntil = firstCall.createdAt.getTime() + DAY + MIN;
        check(fourth[0]?.result === 'delayed' && Math.abs((fourth[0].until ?? 0) - expectedUntil) < 5_000, `fourth ${JSON.stringify(fourth)}`);
        const capLine = (await eventsOf(a.id, 'contact_held')).find((e) => /US-FL allows 3 calls in 24 hours/.test(e.reason ?? ''));
        check(!!capLine, 'no cap line in the history');
        check(dialsTo(a.id).length === 3, `${dialsTo(a.id).length} dials`);

        await elapse(a.id, 30 * MIN);
        const b = await newLead('FloridaTwin', { phone });
        await followup.enroll(orgId, b.id, SEQUENCES.deep.code);
        await runStep(b.id); // B d1 queued
        const twin = (await drainCalls()).filter((p) => p.leadId === b.id);
        check(twin[0]?.result === 'delayed' && dialsTo(b.id).length === 0, `twin ${JSON.stringify(twin)}`);
        const cb = await callbacks.schedule({ orgId, leadId: b.id, callId: null }, { inMinutes: 5 });
        check(cb.ok, `callback refused ${JSON.stringify(cb)}`);
        await callbackDueNow(b.id);
        await promote(b.id);
        await drainCalls();
        check(dialsTo(b.id).length === 0, 'called B over the cap');
        check((await leadNow(b.id)).reviewReasons.includes(CALLBACK_NOT_PLACED_REVIEW), `B reasons ${JSON.stringify((await leadNow(b.id)).reviewReasons)}`);
        const dropped = (await eventsOf(b.id, 'call_dropped')).map((e) => e.reason);
        check(dropped.some((r) => /left the sequence/.test(r ?? '')) && dropped.some((r) => /US-FL allows 3 calls/.test(r ?? '')), `B dropped ${JSON.stringify(dropped)}`);

        await elapse(a.id, DAY);
        await promote(a.id);
        await drainCalls();
        check(dialsTo(a.id).length === 4, `${dialsTo(a.id).length} dials after 24 h`);
        await hangUp(a.id, 'no_answer');
        return `4th call held to +24h; twin held; callback dropped + flagged; 4th dialed after 24 h`;
      },
    );

    // -----------------------------------------------------------------------------------------
    await scenario(
      'X7: the office requires consent on record for imported leads, then for texts',
      'an imported CRM lead is held on calls (flagged for consent review), a form lead goes; a call queued before the rule is held by the worker; recording consent lets both go and clears the flag; with texts set to "recorded", calls go but the text waits until consent is recorded',
      async () => {
        setRules({ consent: { imports: 'recorded' } });
        const crm = await newLead('Imported', { source: 'crm', consent: 'pending' });
        const form = await newLead('FormFill', { source: 'form', consent: 'pending' });
        await followup.enroll(orgId, crm.id, SEQUENCES.deep.code);
        await followup.enroll(orgId, form.id, SEQUENCES.deep.code);
        await runStep(crm.id);
        await runStep(form.id);
        await drainCalls();
        check(dialsTo(crm.id).length === 0 && dialsTo(form.id).length === 1, `dials crm ${dialsTo(crm.id).length}, form ${dialsTo(form.id).length}`);
        check((await where(crm.id)) === 'deep@1' && (await leadNow(crm.id)).reviewReasons.includes(CONSENT_POLICY_REVIEW), `crm ${await where(crm.id)} ${JSON.stringify((await leadNow(crm.id)).reviewReasons)}`);
        await hangUp(form.id, 'no_answer');

        const early = await newLead('ImportedEarly', { source: 'crm', consent: 'pending' });
        await followup.enroll(orgId, early.id, SEQUENCES.deep.code);
        setRules();
        await runStep(early.id); // queued before the rule…
        setRules({ consent: { imports: 'recorded' } }); // …which is switched on before the dial
        const held = (await drainCalls()).filter((p) => p.leadId === early.id);
        check(held[0]?.result === 'delayed' && dialsTo(early.id).length === 0, `worker ${JSON.stringify(held)}`);

        for (const l of [crm, early]) {
          await leads.recordConsent(admin, l.id, { basis: 'express', channel: 'all', obtainedAt: new Date(Date.now() - MIN), evidence: 'Signed the buyer agreement' } as never);
        }
        await runStep(crm.id);
        await promote(early.id);
        await drainCalls();
        check(dialsTo(crm.id).length === 1 && dialsTo(early.id).length === 1, `after consent: crm ${dialsTo(crm.id).length}, early ${dialsTo(early.id).length}`);
        const flagLeft = (await leadNow(crm.id)).reviewReasons.includes(CONSENT_POLICY_REVIEW);
        await hangUp(crm.id, 'no_answer');
        await hangUp(early.id, 'no_answer');

        setRules({ consent: { sms: 'recorded' } });
        const texter = await newLead('TextRule', { source: 'form', consent: 'pending' });
        await followup.enroll(orgId, texter.id, SEQUENCES.deep.code);
        await runStep(texter.id);
        await drainCalls();
        check(dialsTo(texter.id).length === 1, 'the call did not go under a texts-only rule');
        await hangUp(texter.id, 'no_answer');
        await runStep(texter.id); // d2 text: held, not skipped
        check((await textsTo(texter.id)).length === 0 && (await where(texter.id)) === 'deep@2', `text rule: ${await where(texter.id)}`);
        check((await eventsOf(texter.id, 'step_skipped')).length === 0, 'the text was skipped rather than held');
        await leads.recordConsent(admin, texter.id, { basis: 'express', channel: 'sms', obtainedAt: new Date(Date.now() - MIN), evidence: 'Ticked the texts box on the form' } as never);
        await runStep(texter.id);
        check((await textsTo(texter.id)).length === 1, 'text not sent after consent');
        check(!flagLeft, 'consent was recorded on the lead, but "Waiting for consent on record" stayed in Consent Review');
        return 'imports held at runner and worker; consent released both; texts-only rule held the text, not the call';
      },
    );

    // -----------------------------------------------------------------------------------------
    await scenario(
      'X8: a Toronto lead whose form inquiry is 8 months old (CASL)',
      'calls go on; each text is skipped (never held) and the lead is flagged; a "no reply" text after a skipped one is skipped too; recording a fresh inquiry clears the flag and the next "missed you" text goes',
      async () => {
        const { id } = await newLead('Toronto', { area: '416', source: 'form', consent: 'pending', createdAt: new Date(Date.now() - 240 * DAY) });
        await followup.enroll(orgId, id, SEQUENCES.deep.code);
        await runStep(id);
        await drainCalls();
        await hangUp(id, 'no_answer');
        await runStep(id); // d2 text: CASL
        check((await textsTo(id)).length === 0 && (await where(id)) === 'deep@3', `d2: ${await where(id)}`);
        check((await leadNow(id)).reviewReasons.includes(CASL_CONSENT_REVIEW), 'not flagged for CASL');
        await runStep(id);
        await drainCalls();
        await hangUp(id, 'no_answer');
        await runStep(id); // d4 CASL
        await runStep(id); // d5 about d4, skipped
        const skipped = (await eventsOf(id, 'step_skipped')).map((e) => `${stepOf(e)}: ${e.reason}`);
        check(skipped.length === 3 && /CASL/.test(skipped[0]) && /CASL/.test(skipped[1]) && /step before, which was skipped/.test(skipped[2]), `skipped ${JSON.stringify(skipped)}`);
        await leads.recordConsent(admin, id, { basis: 'inquiry', channel: 'sms', obtainedAt: new Date(Date.now() - DAY), evidence: 'Phoned the office about 12 Elm St' } as never);
        check(!(await leadNow(id)).reviewReasons.includes(CASL_CONSENT_REVIEW), 'CASL flag still on');
        await runStep(id); // d6 call
        await drainCalls();
        await hangUp(id, 'no_answer');
        await runStep(id); // d7 missed → text now allowed
        check(JSON.stringify(await textsTo(id)) === JSON.stringify(['Missed you again']), `texts ${JSON.stringify(await textsTo(id))}`);
        check(dialsTo(id).length === 3, `${dialsTo(id).length} dials`);
        return '3 calls; d2,d4 skipped (CASL), d5 skipped (chain); inquiry recorded; d7 texted';
      },
    );

    // -----------------------------------------------------------------------------------------
    await scenario(
      'X9: STOP while a call is queued, with a second lead record on the number',
      'both records become do-not-contact, both sequences stop, the consent on record is withdrawn, and neither queued call is placed (each dropped with its reason)',
      async () => {
        const phone = newPhone('312');
        const a = await newLead('Stopper', { phone });
        const b = await newLead('StopperTwin', { phone, reason: 'not_ready', temperature: 'warm' });
        await leads.recordConsent(admin, a.id, { basis: 'express', channel: 'all', obtainedAt: new Date(Date.now() - DAY), evidence: 'Signed up at the open house' } as never);
        await followup.enroll(orgId, a.id, SEQUENCES.deep.code);
        await followup.enroll(orgId, b.id, SEQUENCES.nurture.code);
        await runStep(a.id); // A d1 queued
        await runStep(b.id); // B w1 text
        await runStep(b.id); // B w2 queued
        check((await textsTo(b.id)).length === 1, 'B w1 not sent');
        await prisma.$transaction((tx) => optOuts.optOut(orgId, { leadId: a.id, phone }, { source: 'sms_reply', reason: 'Replied STOP', channel: 'sms' }, tx));
        const pulled = await drainCalls();
        check(dialsTo(a.id).length + dialsTo(b.id).length === 0, 'a call went to a number that opted out');
        check(pulled.filter((p) => p.leadId === a.id || p.leadId === b.id).length === 2, `pulled ${JSON.stringify(pulled)}`);
        for (const l of [a, b]) {
          const now = await leadNow(l.id);
          check(now.dncStatus, `${l.id} not DNC`);
          check((await ended(l.id)).at(-1)?.stoppedReason === 'opted_out', `${l.id} ended ${JSON.stringify((await ended(l.id)).at(-1))}`);
          check((await eventsOf(l.id, 'call_dropped')).some((e) => /asked not to be contacted/.test(e.reason ?? '')), `${l.id} no drop line`);
        }
        const open = await prisma.consentRecord.count({ where: { orgId, phone, revokedAt: null } });
        check(open === 0, `${open} consent records still in force`);
        return 'both DNC and stopped; consent withdrawn; 2 queued calls dropped';
      },
    );

    // -----------------------------------------------------------------------------------------
    await scenario(
      'X10: the sequence is switched off with a call queued, edited, and switched on',
      'off: the runner and the worker wait (nothing dropped); a step added before the lead\'s place is not sent to it, a step added after is; the queued call is placed once on again; a condition that no longer follows a call is dropped by the edit',
      async () => {
        const { id } = await newLead('Editor');
        await followup.enroll(orgId, id, SEQUENCES.edit.code);
        await runStep(id); // e1 call queued
        await followup.updateSequence(orgId, ids.edit, { status: 'inactive' } as never);
        const off = (await drainCalls()).filter((p) => p.leadId === id);
        check(off[0]?.result === 'delayed' && Math.abs(minutesFromNow(off[0].until) - 15) <= 1 && dialsTo(id).length === 0, `off: ${JSON.stringify(off)}`);
        await runStep(id);
        check((await textsTo(id)).length === 0 && (await where(id)) === 'edit@2', `off: ${await where(id)}`);
        const s = SEQUENCES.edit.steps;
        await followup.replaceSteps(orgId, ids.edit, {
          steps: [
            { id: 'x0', actionType: 'sms', delayMinutes: 0, messageTemplate: 'Added in front' },
            s[0],
            { id: 'x2', actionType: 'sms', delayMinutes: 0, messageTemplate: 'Added after the call' },
            s[1],
            s[2],
            s[3],
          ],
        } as never);
        check((await where(id)) === 'edit@3', `after the edit: ${await where(id)}`);
        const saved = await prisma.sequence.findUniqueOrThrow({ where: { id: ids.edit }, select: { steps: true, version: true } });
        const e2 = (saved.steps as { id: string; onlyIf?: unknown }[]).find((x) => x.id === 'e2');
        check(!e2?.onlyIf, `e2 kept ${JSON.stringify(e2?.onlyIf)} though it now follows a text`);
        await followup.updateSequence(orgId, ids.edit, { status: 'active' } as never);
        await promote(id);
        const on = (await drainCalls()).filter((p) => p.leadId === id);
        check(dialsTo(id).length === 1, `the queued e1 call after switching on: ${dialsTo(id).length} dials, worker ${JSON.stringify(on)}, history ${JSON.stringify((await eventsOf(id, 'call_dropped')).map((e) => e.reason))}`);
        await hangUp(id, 'no_answer');
        await runStep(id); // x2
        await runStep(id); // e2 (no condition now)
        await runStep(id); // e3 call
        await drainCalls();
        check(JSON.stringify(await textsTo(id)) === JSON.stringify(['Added after the call', 'Sorry I missed you']), `texts ${JSON.stringify(await textsTo(id))}`);
        check(dialsTo(id).length === 2, `${dialsTo(id).length} dials`);
        await hangUp(id, 'no_answer');
        return `held while off; remapped to x2; queued call placed once; x0 not sent; version ${saved.version}`;
      },
    );

    // -----------------------------------------------------------------------------------------
    await scenario(
      'X11: "call me in 5 minutes" mid-sequence; the callback is missed twice',
      'the sequence stops for the callback; the job waits for its time; the first miss books one retry 15 min on; after the second miss the lead is back in the same sequence at the step it was on, and its next call goes once the chat is quiet',
      async () => {
        callbackRetry = { retryAttempts: 1, retryMinutes: 15 };
        const { id } = await newLead('Callback', { reason: 'not_ready', temperature: 'warm' });
        await followup.enroll(orgId, id, SEQUENCES.nurture.code);
        await runStep(id); // w1 text
        await leadTexts(id, 'Call me in 5 minutes');
        const cb = await callbacks.schedule({ orgId, leadId: id, callId: null }, { inMinutes: 5 });
        check(cb.ok && (await where(id)) === 'none', `callback ${JSON.stringify(cb)}, ${await where(id)}`);
        await promote(id); // the job runs early (a time-zone change promotes jobs)
        const early = (await drainCalls()).filter((p) => p.leadId === id);
        check(early[0]?.result === 'delayed' && dialsTo(id).length === 0, `early: ${JSON.stringify(early)}`);
        await callbackDueNow(id);
        await drainCalls();
        check(dialsTo(id).length === 1 && !dialsTo(id)[0].meta.sequenceId, `callback dial ${JSON.stringify(dialsTo(id).map((d) => d.meta))}`);
        await hangUp(id, 'no_answer');
        const retryIn = minutesFromNow((await leadNow(id)).callbackAt);
        check(Math.abs(retryIn - 15) <= 1, `retry in ${retryIn} min`);
        await callbackDueNow(id);
        await drainCalls();
        check(dialsTo(id).length === 2, `${dialsTo(id).length} dials`);
        await hangUp(id, 'no_answer');
        check((await where(id)) === 'nurture@2', `after two misses: ${await where(id)}`);
        check((await prisma.leadEvent.count({ where: { leadId: id, type: 'callback_missed' } })) === 2, 'callback_missed not logged twice');
        await runStep(id); // w2 while their text is fresh
        check((await prisma.leadEvent.count({ where: { leadId: id, type: 'step_sent', channel: 'voice' } })) === 0, 'called into the chat');
        await elapse(id, 40 * MIN);
        await runStep(id);
        await drainCalls();
        check(dialsTo(id).length === 3 && dialsTo(id)[2].meta.sequenceId === ids.nurture, `sequence call ${JSON.stringify(dialsTo(id).at(-1)?.meta)}`);
        await hangUp(id, 'no_answer');
        return 'stopped for the callback; 2 callback dials; back in nurture@2; sequence call after the chat went quiet';
      },
    );

    // -----------------------------------------------------------------------------------------
    await scenario(
      'X12: the lead books while a sequence call is queued',
      'the booking ends the sequence at once and the queued call is not placed',
      async () => {
        const { id } = await newLead('Booker');
        await followup.enroll(orgId, id, SEQUENCES.deep.code);
        await runStep(id);
        await engine.setStatus(orgId, id, 'appointment_booked' as LeadStatus, 'Booked a viewing', { source: 'calendar' });
        await drainCalls();
        check(dialsTo(id).length === 0, 'called a booked lead');
        check((await ended(id)).at(-1)?.stoppedReason === 'lead_appointment_booked', `ended ${JSON.stringify((await ended(id)).at(-1))}`);
        const drop = (await eventsOf(id, 'call_dropped')).at(-1);
        check(/appointment booked/.test(drop?.reason ?? ''), `drop ${drop?.reason}`);
        return `stopped; "${drop?.reason}"`;
      },
    );

    // -----------------------------------------------------------------------------------------
    await scenario(
      'X13: nothing ever reaches the lead (carrier failures, then a text Telnyx refuses)',
      'the failed call is placed once more; the text is retried after a passing error, then fails for good; the close-out does not call the lead unresponsive: a person checks the number',
      async () => {
        const { id, phone } = await newLead('Unreached', { reason: 'other', temperature: 'cold' });
        await followup.enroll(orgId, id, SEQUENCES.short.code);
        await runStep(id);
        await drainCalls();
        await hangUp(id, 'failed');
        await runStep(id); // provider retry
        await promote(id);
        await drainCalls();
        await hangUp(id, 'failed');
        smsFailures.set(phone, ['Telnyx unreachable: ECONNRESET', 'Telnyx SMS failed 400: invalid destination']);
        await runStep(id); // t2: passing error → retry
        const retried = (await eventsOf(id, 'step_retry')).filter((e) => e.channel === 'sms');
        check(retried.length === 1 && (await where(id)) === 'short@2', `retry ${JSON.stringify(retried)}, ${await where(id)}`);
        await runStep(id); // t2: refused for good
        check((await eventsOf(id, 'step_failed')).length === 1 && (await where(id)) === 'short@3', `failed: ${await where(id)}`);
        await runStep(id); // close-out
        const done = (await ended(id)).at(-1);
        check(done?.status === 'stopped' && done.stoppedReason === 'not_reached', `ended ${JSON.stringify(done)}`);
        const l = await leadNow(id);
        check(l.status === 'follow_up' && l.reviewReasons.includes(NOT_REACHED_REVIEW), `lead ${l.status} ${JSON.stringify(l.reviewReasons)}`);
        check(dialsTo(id).length === 2, `${dialsTo(id).length} dials`);
        return 'call re-placed once; text retried then failed; not_reached + flag; not unresponsive';
      },
    );

    // -----------------------------------------------------------------------------------------
    await scenario(
      'X14: the warm sequence runs out with no answer, and its office keeps such leads',
      'all six steps go (missed-call and no-reply texts included, voicemail left on the second call); after 48 h it completes and the lead stays in follow-up',
      async () => {
        const { id } = await newLead('Quiet', { reason: 'not_ready', temperature: 'warm' });
        await followup.enroll(orgId, id, SEQUENCES.nurture.code);
        await runStep(id); // w1
        await runStep(id); // w2
        await drainCalls();
        await hangUp(id, 'no_answer');
        await runStep(id); // w3
        await runStep(id); // w4
        await runStep(id); // w5
        await drainCalls();
        await hangUp(id, 'voicemail');
        await runStep(id); // w6
        const wait = minutesFromNow((await live(id))?.nextActionAt);
        check(Math.abs(wait - 48 * 60) <= 2, `close-out in ${wait} min`);
        await runStep(id);
        check((await textsTo(id)).length === 4 && dialsTo(id).length === 2 && dialsTo(id)[1].meta.voicemail === 'leave', `texts ${JSON.stringify(await textsTo(id))}, dials ${dialsTo(id).length}`);
        const done = (await ended(id)).at(-1);
        check(done?.status === 'completed' && done.stoppedReason === 'exhausted', `ended ${JSON.stringify(done)}`);
        check((await leadNow(id)).status === 'follow_up', `status ${(await leadNow(id)).status}`);
        return '6/6 steps; completed after 48 h; still in follow-up';
      },
    );

    const failed = results.filter((r) => !r.pass);
    expect(failed.map((f) => `${f.name}: ${f.detail}`)).toEqual([]);
  }, 900_000);
});
