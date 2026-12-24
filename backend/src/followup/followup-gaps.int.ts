import { randomUUID } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditService } from '@/audit/audit.service';
import { PrismaService } from '@/common/prisma/prisma.service';
import { LeadReviewService } from '@/lead/lead-review.service';
import { LeadStateService } from '@/lead/lead-state.service';
import { ActivityService } from '@/telnyx/activity.service';
import { EngineService } from '@/telnyx/engine.service';
import { OptOutService } from '@/telnyx/opt-out.service';
import { FollowupRunner } from './followup.runner';
import { FollowupService, NO_SEQUENCE_REVIEW, SEQUENCE_DELETED_REVIEW } from './followup.service';

/**
 * Real database: no lead in Follow-up is left with nothing running and nobody told (2026-12-23 review,
 * F2/F3). Covers the flag when a call leaves a lead with no sequence, Approve putting a lead back into
 * the live sequence for its situation, "Add to sequence" by hand going on from where it stopped,
 * Follow-ups → Not in a sequence, and what the lead's page offers. Nothing is sent: no runner runs.
 */

const prisma = new PrismaService({ get: () => undefined } as unknown as ConfigService);
const state = new LeadStateService(prisma);
const strategies = { getStrategy: async () => ({ name: 'Gaps test', guardrails: { respectQuietHours: false, limits: {}, skipDays: [] }, steps: [] }) };
const followup = new FollowupService(prisma, strategies as never, state);
const reviews = new LeadReviewService(prisma, new AuditService(prisma), state, { get: () => false } as never, followup);
const creds = { getCreds: async () => ({ apiKey: 'fake', fromNumber: '+447700900000' }) };
const activity = new ActivityService(prisma, creds as never, null as never, null as never, null as never, null as never, state, null as never, null as never, { get: async () => [] } as never);
const optOuts = new OptOutService(prisma, state, followup);
const slack = { leadHot: vi.fn(), meetingBooked: vi.fn(), meetingCanceled: vi.fn() };
const sms = { sendSms: vi.fn() };
const calls = { enqueue: vi.fn(), schedule: vi.fn() };
const engine = new EngineService(prisma, strategies as never, sms as never, calls as never, activity, followup, state, { appendOurMessage: async () => undefined } as never, optOuts, creds as never, slack as never);

let orgId: string;
let userId: string;
const seq: Record<string, string> = {};

const STEPS = [
  { id: 's1', actionType: 'sms', delayMinutes: 0, messageTemplate: 'Hi {{firstName}}', voicePrompt: null, maxAttempts: 1 },
  { id: 's2', actionType: 'voice', delayMinutes: 1440, messageTemplate: null, voicePrompt: 'Second', maxAttempts: 1 },
  { id: 's3', actionType: 'sms', delayMinutes: 2880, messageTemplate: 'Last one', voicePrompt: null, maxAttempts: 1 },
];

async function newSequence(key: string, triggers: string[]): Promise<string> {
  const row = await prisma.sequence.create({
    data: { orgId, code: `gaps-${key}-${randomUUID().slice(0, 6)}`, name: key, status: 'active', triggers: triggers as never, steps: STEPS as never, closeOutHours: 48 },
  });
  seq[key] = row.id;
  return row.id;
}

let phoneN = 0;
async function newLead(name: string, o: { reason?: string; temperature?: string; phone?: string | null; callbackAt?: Date; paused?: boolean } = {}): Promise<string> {
  phoneN += 1;
  const phone = o.phone === undefined ? `+1312555${String(1000 + phoneN).slice(-4)}` : o.phone;
  const lead = await prisma.lead.create({
    data: {
      orgId,
      firstName: name,
      lastName: 'Gaps',
      phone,
      normalizedPhone: phone,
      phoneValid: !!phone,
      timezone: 'America/Chicago',
      status: 'follow_up',
      followUpReason: (o.reason ?? 'no_answer') as never,
      consentStatus: 'granted',
      firstContactAt: new Date(Date.now() - 3 * 86_400_000),
      automationPaused: o.paused ?? false,
      ...(o.temperature ? { temperature: o.temperature as never } : {}),
      ...(o.callbackAt ? { callbackAt: o.callbackAt } : {}),
    },
  });
  return lead.id;
}

const live = (leadId: string) =>
  prisma.sequenceEnrollment.findFirst({ where: { leadId, status: { in: ['active', 'paused'] } }, select: { sequenceId: true, currentStep: true, status: true, enrolledBy: true, enrolledByUserId: true } });
const leadNow = (id: string) => prisma.lead.findUniqueOrThrow({ where: { id }, select: { needsReview: true, reviewReasons: true } });

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `followup-gaps-int ${randomUUID().slice(0, 8)}` } })).id;
  await prisma.organizationSetting.create({ data: { orgId, timezone: 'America/Chicago' } });
  userId = (await prisma.user.create({ data: { orgId, firstName: 'Dana', lastName: 'Gaps', email: `gaps-${randomUUID()}@example.test`, password: 'not-a-real-hash' } })).id;
}, 60_000);

afterAll(async () => {
  if (orgId) await prisma.organization.deleteMany({ where: { id: orgId } });
  await prisma.$disconnect();
}, 60_000);

describe('follow-up: no lead left with nothing running', () => {
  it('a lead talks on a call in No response, is scored warm, and no Warm sequence is live: flagged for a person', async () => {
    await newSequence('No response', ['follow_up_no_answer']);
    const lead = await newLead('Talker');
    const code = (await prisma.sequence.findUniqueOrThrow({ where: { id: seq['No response'] } })).code;
    expect(await followup.enroll(orgId, lead, code)).toBe(true);
    // The sequence's call: it started after the lead joined (only a sequence it was already in ends for it).
    await new Promise((r) => setTimeout(r, 20));
    await engine.qualified(orgId, lead, 'warm', 'Maybe in six months', { callId: null as never, callStartedAt: new Date() });
    expect(await live(lead)).toBeNull();
    expect((await leadNow(lead)).reviewReasons).toContain(NO_SEQUENCE_REVIEW);
  });

  it('the flag is only for a lead with nothing running: not with a live sequence, a callback ahead, or an opt-out', async () => {
    const running = await newLead('Running');
    const code = (await prisma.sequence.findUniqueOrThrow({ where: { id: seq['No response'] } })).code;
    await followup.enroll(orgId, running, code);
    expect(await followup.flagIfNothingRuns(orgId, running, 'x')).toBe(false);

    const callback = await newLead('Callback', { callbackAt: new Date(Date.now() + 3_600_000) });
    expect(await followup.flagIfNothingRuns(orgId, callback, 'x')).toBe(false);

    const optedOut = await newLead('Opted');
    await prisma.lead.update({ where: { id: optedOut }, data: { dncStatus: true } });
    expect(await followup.flagIfNothingRuns(orgId, optedOut, 'x')).toBe(false);

    const idle = await newLead('Idle');
    expect(await followup.flagIfNothingRuns(orgId, idle, 'x')).toBe(true);
    expect((await leadNow(idle)).reviewReasons).toEqual(['x']);
  });

  it('a sequence is deleted mid-run; Approve puts its lead back into the new live one for its situation, as the approver', async () => {
    const lead = await newLead('Deleted');
    const code = (await prisma.sequence.findUniqueOrThrow({ where: { id: seq['No response'] } })).code;
    await followup.enroll(orgId, lead, code);
    await followup.archiveSequence(orgId, seq['No response']);
    expect((await leadNow(lead)).reviewReasons).toContain(SEQUENCE_DELETED_REVIEW);
    expect(await live(lead)).toBeNull();

    // No sequence for "no response" yet: approved, and told so; the lead is listed as not in a sequence.
    const first = await reviews.approve(orgId, userId, lead);
    expect(first).toEqual({ released: false, held: null, noSequence: true });
    expect((await leadNow(lead)).needsReview).toBe(false);
    expect((await followup.notRunning(orgId, 100)).leads.map((l) => l.leadId)).toContain(lead);

    // Flag it again (a second delete) with a live replacement: Approve puts it in from step 1.
    await newSequence('No response 2', ['follow_up_no_answer']);
    await followup.flagForPerson(lead, SEQUENCE_DELETED_REVIEW);
    const second = await reviews.approve(orgId, userId, lead);
    expect(second).toEqual({ released: false, held: null, rejoined: 'No response 2' });
    expect(await live(lead)).toMatchObject({ sequenceId: seq['No response 2'], currentStep: 1, status: 'active', enrolledBy: 'manual', enrolledByUserId: userId });
    const event = await prisma.leadEvent.findFirst({ where: { leadId: lead, type: 'sequence_enrolled' }, orderBy: { createdAt: 'desc' } });
    expect(event).toMatchObject({ actorType: 'user', actorId: userId });
  });

  it('a paused lead approved back joins paused; another flag (an agent should reach out) is only cleared', async () => {
    const paused = await newLead('PausedBack', { paused: true });
    await followup.flagForPerson(paused, SEQUENCE_DELETED_REVIEW);
    expect(await reviews.approve(orgId, userId, paused)).toMatchObject({ rejoined: 'No response 2', rejoinedPaused: true });
    expect(await live(paused)).toMatchObject({ status: 'paused' });

    const answered = await newLead('Answered');
    await followup.flagForPerson(answered, 'Answered during follow-up, but nothing was booked: an agent should reach out');
    expect(await reviews.approve(orgId, userId, answered)).toEqual({ released: false, held: null });
    expect(await live(answered)).toBeNull();
  });

  it('removed by hand, then added back to the same sequence: goes on from where it stopped, never its first step twice', async () => {
    const lead = await newLead('Removed');
    const code = (await prisma.sequence.findUniqueOrThrow({ where: { id: seq['No response 2'] } })).code;
    await followup.enroll(orgId, lead, code);
    const enrolment = await prisma.sequenceEnrollment.findFirstOrThrow({ where: { leadId: lead, status: 'active' } });
    await prisma.sequenceEnrollment.update({ where: { id: enrolment.id }, data: { currentStep: 2 } });
    await followup.stopEnrollment(orgId, enrolment.id, userId);

    const listed = (await followup.notRunning(orgId, 100)).leads.find((l) => l.leadId === lead);
    expect(listed).toMatchObject({ situation: 'follow_up_no_answer', suggestedId: seq['No response 2'], last: { sequenceName: 'No response 2', status: 'stopped', reason: 'removed_by_user' } });

    const result = await followup.enrollLeads(orgId, seq['No response 2'], { leadIds: [lead] }, userId);
    expect(result).toMatchObject({ enrolled: 1, resumed: [{ leadId: lead, step: 2 }] });
    const back = await prisma.sequenceEnrollment.findFirstOrThrow({ where: { leadId: lead, status: 'active' } });
    expect(back.currentStep).toBe(2);
    // Step 2 is a day after joining: due a day on (in contact hours), not now.
    expect(back.nextActionAt!.getTime()).toBeGreaterThan(Date.now() + 20 * 3_600_000);
    const line = await prisma.leadEvent.findFirst({ where: { leadId: lead, type: 'sequence_enrolled' }, orderBy: { createdAt: 'desc' } });
    expect(line?.reason).toMatch(/goes on from step 2/);
    expect((await followup.notRunning(orgId, 100)).leads.map((l) => l.leadId)).not.toContain(lead);
  });

  it('adding by hand refuses a lead with no phone, with the reason; a callback ahead joins and waits for it', async () => {
    const callback = await newLead('LaterCall', { callbackAt: new Date(Date.now() + 3_600_000) });
    const noPhone = await newLead('NoPhone', { phone: null });
    const fine = await newLead('Fine');
    const result = await followup.enrollLeads(orgId, seq['No response 2'], { leadIds: [callback, noPhone, fine] }, userId);
    expect(result.enrolled).toBe(2);
    expect(result.skipped.map((x) => [x.leadId, x.reason])).toEqual([[noPhone, 'no_phone']]);
    // Its steps wait for the callback (followup-flow R9 checks the runner holds them).
    expect(await prisma.sequenceEnrollment.count({ where: { leadId: callback, status: 'active' } })).toBe(1);
  });

  it("the lead's page: in a sequence, or what it may join and why not", async () => {
    const warm = await newLead('WarmOne', { reason: 'not_ready', temperature: 'warm' });
    await newSequence('Warm', ['qualified_warm']);
    const place = await followup.leadPlace(orgId, warm);
    expect(place).toMatchObject({ live: null, blocked: null, suggestedId: seq['Warm'] });
    expect(place.options.map((o) => o.name)).toEqual(expect.arrayContaining(['No response 2', 'Warm']));
    expect(place.options.map((o) => o.name)).not.toContain('No response');

    await followup.enrollLeads(orgId, seq['Warm'], { leadIds: [warm] }, userId);
    expect((await followup.leadPlace(orgId, warm)).live).toMatchObject({ sequenceName: 'Warm', paused: false });

    const blocked = await newLead('Blocked', { callbackAt: new Date(Date.now() + 3_600_000) });
    expect((await followup.leadPlace(orgId, blocked)).blocked).toMatch(/callback/);
    const merged = await newLead('Merged');
    await prisma.lead.update({ where: { id: merged }, data: { mergedIntoId: warm } });
    expect((await followup.leadPlace(orgId, merged)).blocked).toMatch(/merged/);
    // A merged copy is never listed as waiting.
    expect((await followup.notRunning(orgId, 100)).leads.map((l) => l.leadId)).not.toContain(merged);
  });
});

describe('batch 3: pause keeps the day, a dropped call is retried at once, a talk before a rejoin counts', () => {
  const enrolment = (leadId: string) => prisma.sequenceEnrollment.findFirstOrThrow({ where: { leadId, status: { in: ['active', 'paused'] } } });

  it('F5: pausing keeps the next step on its day; resume keeps it, and a day that passed goes at the next allowed time', async () => {
    const sequenceId = await newSequence('Batch3 pause', []);
    const lead = await newLead('PauseKeep');
    await followup.enrollLeads(orgId, sequenceId, { leadIds: [lead] }, userId);
    const e = await enrolment(lead);
    const due = new Date(Date.now() + 5 * 86_400_000);
    await prisma.sequenceEnrollment.update({ where: { id: e.id }, data: { nextActionAt: due } });

    await followup.pauseForLead(orgId, lead);
    expect(await enrolment(lead)).toMatchObject({ status: 'paused', nextActionAt: due });
    await followup.resumeForLead(orgId, lead, new Date());
    expect(await enrolment(lead)).toMatchObject({ status: 'active', nextActionAt: due });

    await prisma.sequenceEnrollment.update({ where: { id: e.id }, data: { nextActionAt: new Date(Date.now() - 3_600_000) } });
    await followup.pauseForLead(orgId, lead);
    const at = new Date(Date.now() + 60_000);
    await followup.resumeForLead(orgId, lead, at);
    expect(await enrolment(lead)).toMatchObject({ status: 'active', nextActionAt: at });
  });

  it('S3: a sequence call that failed is placed once more 10 minutes on, from the hang-up, once', async () => {
    const queue = { schedule: vi.fn(async () => 'job-retry'), enqueue: vi.fn() };
    const withCalls = new FollowupService(prisma, strategies as never, state, undefined, queue as never);
    const sequenceId = await newSequence('Batch3 dropped', []);
    const lead = await newLead('Dropped');
    await followup.enrollLeads(orgId, sequenceId, { leadIds: [lead] }, userId);
    const e = await enrolment(lead);
    // Step 2 (the call) went out and the enrolment moved on to step 3.
    await prisma.sequenceEnrollment.update({ where: { id: e.id }, data: { currentStep: 3, nextActionAt: new Date(Date.now() + 2 * 86_400_000) } });
    expect(await withCalls.retryFailedCallSoon(orgId, lead)).toBe(false);
    await state.record({ orgId, leadId: lead, source: 'followup', channel: 'voice', type: 'step_sent', reason: 'Call queued', payload: { enrollmentId: e.id, sequenceId, step: 2, stepId: 's2' } });

    const before = Date.now();
    expect(await withCalls.retryFailedCallSoon(orgId, lead)).toBe(true);
    expect(queue.schedule).toHaveBeenCalledWith(expect.objectContaining({ enrollmentId: e.id, step: 2, stepId: 's2', providerRetry: true, source: 'followup' }), expect.any(Date), `followup:${e.id}:2:provider-retry`);
    const at = (queue.schedule.mock.calls[0] as unknown as [unknown, Date])[1].getTime();
    expect(at - before).toBeGreaterThanOrEqual(10 * 60_000 - 1_000);
    expect(at - before).toBeLessThan(11 * 60_000);
    // The step on its own day is not moved, and the retry is placed once.
    expect((await enrolment(lead)).nextActionAt!.getTime()).toBeGreaterThan(Date.now() + 86_400_000);
    expect(await withCalls.retryFailedCallSoon(orgId, lead)).toBe(false);
    expect(queue.schedule).toHaveBeenCalledOnce();
  });

  it('F1: the close-out finds the earlier run of this sequence that stopped because the lead talked', async () => {
    const talked = (row: { id: string; lead_id: string; sequence_id: string; enrolled_at: Date }) =>
      (FollowupRunner.prototype as unknown as { talkedBeforeRejoin(r: unknown): Promise<boolean> }).talkedBeforeRejoin.call({ prisma }, row);
    const sequenceId = await newSequence('Batch3 rejoin', []);
    const lead = await newLead('TalkedThenQuiet');
    await followup.enrollLeads(orgId, sequenceId, { leadIds: [lead] }, userId);
    const first = await enrolment(lead);
    await prisma.sequenceEnrollment.update({ where: { id: first.id }, data: { status: 'stopped', stoppedReason: 'lead_talked', stoppedAt: new Date(), nextActionAt: null } });
    await followup.enrollLeads(orgId, sequenceId, { leadIds: [lead] }, userId);
    const second = await enrolment(lead);
    expect(await talked({ id: second.id, lead_id: lead, sequence_id: sequenceId, enrolled_at: second.enrolledAt })).toBe(true);

    const quiet = await newLead('NeverTalked');
    await followup.enrollLeads(orgId, sequenceId, { leadIds: [quiet] }, userId);
    const only = await enrolment(quiet);
    expect(await talked({ id: only.id, lead_id: quiet, sequence_id: sequenceId, enrolled_at: only.enrolledAt })).toBe(false);
  });
});
