import { Inject, Injectable, Logger, forwardRef } from '@nestjs/common';
import { CallDisposition, ConsentStatus, EnrollmentStatus, FollowUpReason, LeadStatus, SequenceTrigger } from '@prisma/client';
import { localDate, parseTime, resolveDay, spoken, zonedToUtc } from '@/calendar/booking/booking-time';
import { PrismaService } from '@/common/prisma/prisma.service';
import { contactZone, leadZone, type LeadZone } from '@/common/utils/lead-timezone';
import { inQuietHours, nextAllowedAt, nextLeadContactAt } from '@/common/utils/quiet-hours';
import { CALLBACK_NEEDS_CONSENT_REVIEW, FollowupService } from '@/followup/followup.service';
import { isSuppressed } from '@/lead/contact-suppression';
import { LeadStateService } from '@/lead/lead-state.service';
import { ActivityService } from '../activity.service';
import { CallQueue } from '../calls/call.queue';
import { EngineService } from '../engine.service';
import { SmsService } from '../sms.service';
import { SmsConversationService } from '../sms/sms-conversation.service';
import { fillTemplate } from '../template';
import type { AssistantToolCaller } from './assistant-tool-auth.service';
import { CallToolsService } from './call-tools.service';
import { originOf, recordConsent } from '@/lead/consent-records';
import { consentRequired } from '@/compliance/outbound-gate';

/** "Call me later", with no time named. */
export const LATER_MS = 3 * 60 * 60_000;
/** The furthest ahead a callback may be set. */
export const MAX_AHEAD_MS = 14 * 24 * 60 * 60_000;
/** A time this close to now, or past, is not a callback. */
const MIN_AHEAD_MS = 2 * 60_000;

/** Statuses a callback request moves to follow_up · callback_requested; a hot lead keeps its status. */
const PARKS: LeadStatus[] = [LeadStatus.new, LeadStatus.contacting, LeadStatus.engaged, LeadStatus.follow_up, LeadStatus.unresponsive, LeadStatus.not_interested];
const KEEPS: LeadStatus[] = [LeadStatus.interested, LeadStatus.appointment_requested];

export type CallbackResult =
  | { ok: true; scheduled: true; at: string; spoken: string; say: string }
  | { ok: false; reason: string; say: string; suggested?: { at: string; spoken: string } };

/**
 * The time the lead asked to be called back (or texted), in the organization's
 * time zone and contact window. No day and no time means "later": LATER_MS
 * from now, moved into the window. `minAheadMs` is the soonest it can be.
 * Pure, so the rules can be tested.
 */
export function resolveCallback(
  input: { day?: string; time?: string; inMinutes?: number },
  now: Date,
  timeZone: string,
  quiet?: { start: string; end: string },
  minAheadMs = MIN_AHEAD_MS,
): { ok: true; at: Date } | { ok: false; reason: string; suggested?: Date } {
  if (!input.day?.trim() && !input.time?.trim()) {
    if (input.inMinutes === undefined) return { ok: true, at: nextAllowedAt(timeZone, quiet, new Date(now.getTime() + LATER_MS)) };
    // "Call me in 5 minutes": the call they are on has to end first.
    const at = new Date(now.getTime() + Math.max(input.inMinutes * 60_000, minAheadMs));
    if (at.getTime() > now.getTime() + MAX_AHEAD_MS) return { ok: false, reason: 'too_far' };
    if (quiet && inQuietHours(timeZone, quiet, at)) return { ok: false, reason: 'outside_hours', suggested: nextAllowedAt(timeZone, quiet, at) };
    return { ok: true, at };
  }
  const time = parseTime(input.time);
  if (!time) return { ok: false, reason: 'time_needed' };
  const day = input.day?.trim() ? resolveDay(input.day, now, timeZone) : localDate(now, timeZone);
  if (!day) return { ok: false, reason: 'bad_day' };
  const at = zonedToUtc(day, time, timeZone);
  if (at.getTime() < now.getTime() + minAheadMs) return { ok: false, reason: 'in_the_past' };
  if (at.getTime() > now.getTime() + MAX_AHEAD_MS) return { ok: false, reason: 'too_far' };
  if (quiet && inQuietHours(timeZone, quiet, at)) return { ok: false, reason: 'outside_hours', suggested: nextAllowedAt(timeZone, quiet, at) };
  return { ok: true, at };
}

/**
 * A time that fits the organization's hours may still fall outside the legal
 * calling hours of the lead's jurisdiction (a Sunday morning in Texas): then
 * it is "outside hours" with the first legal moment suggested. A lead with no
 * usable zone keeps the time; the worker holds the call until a zone is set.
 */
export function withinLeadHours(
  resolved: ReturnType<typeof resolveCallback>,
  zone: LeadZone,
  quiet?: { start: string; end: string },
): ReturnType<typeof resolveCallback> {
  if (!resolved.ok) return resolved;
  const legal = nextLeadContactAt(zone, { quiet, skipDays: [] }, resolved.at, { callback: true });
  if (legal.allowedAt && legal.allowedAt.getTime() > resolved.at.getTime()) return { ok: false, reason: 'outside_hours', suggested: legal.allowedAt };
  return resolved;
}

/** "between 08:00 and 21:00", or the law's hours when the organization switched its own off. */
export const hoursSay = (quiet?: { start: string; end: string }): string => (quiet ? `between ${quiet.end} and ${quiet.start}` : 'within legal calling hours');

/** What the AI is told when the time it passed cannot be used, for schedule_callback or schedule_text. */
export function retrySay(reason: string, tool: 'schedule_callback' | 'schedule_text'): string {
  const say: Record<string, string> = {
    time_needed: `Ask what time suits them, then call ${tool} again with day and time.`,
    bad_day: `Ask which day suits them, then call ${tool} again.`,
    in_the_past: 'That time has already passed today. Ask whether they mean tomorrow or a later time today.',
    too_far: 'That is more than two weeks away. Ask for a time within the next two weeks.',
  };
  return say[reason] ?? `Ask them for another time, then call ${tool} again.`;
}

/**
 * Callbacks the lead asked for. Setting one parks the lead (follow_up ·
 * callback_requested, or a hot lead keeps its status), stops the strategy and
 * every sequence, and queues the call for that exact time: nothing else
 * contacts the lead before it. After the call that set it, the lead gets the
 * time by SMS (an org setting). A missed callback is tried again as the
 * organization set it (by default once, 15 minutes later); after the last try
 * the lead goes back to the sequence the request interrupted, from the step it
 * was on, or else to the no-answer follow-up.
 */
@Injectable()
export class CallbackService {
  private readonly logger = new Logger(CallbackService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly state: LeadStateService,
    @Inject(forwardRef(() => FollowupService)) private readonly followup: FollowupService,
    private readonly engine: EngineService,
    private readonly calls: CallQueue,
    private readonly sms: SmsService,
    private readonly activity: ActivityService,
    private readonly conversations: SmsConversationService,
    private readonly tools: CallToolsService,
  ) {}

  async schedule(ctx: AssistantToolCaller, input: { day?: string; time?: string; inMinutes?: number; note?: string }, now = new Date()): Promise<CallbackResult> {
    const lead = await this.prisma.lead.findFirst({
      where: { id: ctx.leadId, orgId: ctx.orgId },
      select: { status: true, dncStatus: true, normalizedPhone: true, timezone: true, consentStatus: true, leadSource: { select: { provider: true, connectionMethod: true } } },
    });
    if (!lead) return { ok: false, reason: 'lead_not_found', say: 'Say someone from the team will be in touch.' };
    if (lead.status === LeadStatus.appointment_booked) {
      return { ok: false, reason: 'already_booked', say: 'Their appointment is already booked; say the agent will be in touch before it.' };
    }
    // The call worker would refuse the call anyway (outboundGate): the lead is never told it is coming,
    // and nothing running for them is stopped for it.
    const optedOut = lead.dncStatus || lead.consentStatus === ConsentStatus.revoked || (await isSuppressed(this.prisma, ctx.orgId, lead.normalizedPhone));
    if (optedOut || (!PARKS.includes(lead.status) && !KEEPS.includes(lead.status))) {
      return { ok: false, reason: 'not_callable', say: 'Do not offer a callback. Say someone from the team will be in touch if needed.' };
    }

    // "Their time" is the lead's own zone when it is known; the office's only to read "tomorrow at 3"
    // when it is not (the call worker still refuses to dial until someone sets it).
    const { timeZone: officeZone, quiet, consent } = await this.followup.guardrailsFor(ctx.orgId);
    // The office keeps AI calls to leads with consent on record (all of them, or imported ones), and
    // asking to be called back is not that: no AI call is promised; a person is asked to call them.
    if (consentRequired(consent, 'voice', originOf(lead)) && lead.consentStatus !== ConsentStatus.granted) {
      await this.followup.flagForPerson(ctx.leadId, CALLBACK_NEEDS_CONSENT_REVIEW);
      return { ok: false, reason: 'needs_person', say: 'Do not promise an automatic call. Say a member of the team will call them back personally.' };
    }
    const zone = leadZone(lead);
    const timeZone = contactZone(zone) ?? officeZone;
    const resolved = withinLeadHours(resolveCallback(input, now, timeZone, quiet), zone, quiet);
    if (!resolved.ok) {
      if (resolved.reason === 'outside_hours' && resolved.suggested) {
        const when = spoken(resolved.suggested, timeZone);
        return {
          ok: false,
          reason: 'outside_hours',
          say: `We only call ${hoursSay(quiet)} their time. Offer ${when} instead, or ask for another time in those hours.`,
          suggested: { at: resolved.suggested.toISOString(), spoken: when },
        };
      }
      return { ok: false, reason: resolved.reason, say: retrySay(resolved.reason, 'schedule_callback') };
    }

    const at = resolved.at;
    const when = spoken(at, timeZone);
    const source = ctx.callId ? 'call' : 'sms_chat';
    const reason = `Asked to be called back on ${when}${input.note ? ` (${input.note})` : ''}`;
    if (KEEPS.includes(lead.status)) {
      await this.prisma.lead.update({ where: { id: ctx.leadId }, data: { callbackAt: at } });
    } else {
      const { moved } = await this.state.move(ctx.leadId, LeadStatus.follow_up, {
        source,
        reason,
        channel: ctx.callId ? 'voice' : 'sms',
        callId: ctx.callId,
        alsoFrom: [LeadStatus.unresponsive, LeadStatus.not_interested],
        data: { callbackAt: at, followUpReason: FollowUpReason.callback_requested, aiSummary: reason.slice(0, 2000) },
      });
      if (!moved) return { ok: false, reason: 'not_callable', say: 'Say someone from the team will be in touch.' };
    }
    this.engine.stopStrategy(ctx.orgId, ctx.leadId, source, 'Callback requested');
    await this.followup.stopForLead(ctx.orgId, ctx.leadId, 'callback_requested');
    await this.calls.schedule(
      { orgId: ctx.orgId, leadId: ctx.leadId, source: 'callback', callbackAt: at.toISOString() },
      at,
      `callback:${ctx.leadId}:${at.getTime()}`,
    );
    // The request is kept as evidence for that one call: purpose callback, never consent to marketing.
    await recordConsent(this.prisma, {
      orgId: ctx.orgId,
      leadId: ctx.leadId,
      phone: lead.normalizedPhone,
      channel: 'voice',
      purpose: 'callback',
      basis: 'request',
      source: 'callback_request',
      evidence: { via: source, callId: ctx.callId ?? null, callbackAt: at.toISOString(), note: input.note?.slice(0, 200) ?? null },
      obtainedAt: new Date(),
      expiresAt: new Date(at.getTime() + 24 * 3_600_000),
    }).catch((error) => this.logger.warn(`callback evidence for lead ${ctx.leadId}: ${(error as Error).message}`));
    this.state.quietly({
      orgId: ctx.orgId,
      leadId: ctx.leadId,
      type: 'callback_scheduled',
      source,
      channel: ctx.callId ? 'voice' : 'sms',
      callId: ctx.callId,
      reason: input.note?.slice(0, 500) || null,
      payload: { at: at.toISOString(), spoken: when },
    });
    const say = ctx.callId
      ? `Confirm you will call them back on ${when}, then say goodbye.`
      : `Confirm in your reply that you will call them on ${when}.`;
    return { ok: true, scheduled: true, at: at.toISOString(), spoken: when, say };
  }

  /**
   * After every call (once its disposition is saved): the call that set a
   * callback sends the confirmation; the callback call itself clears it when
   * they talked, or is tried once more, then handed to the no-answer follow-up.
   */
  async onCallEnded(ccid: string, now = new Date()): Promise<void> {
    const call = await this.prisma.call.findFirst({
      where: { providerCallId: ccid },
      orderBy: { createdAt: 'desc' },
      select: { id: true, orgId: true, leadId: true, disposition: true },
    });
    if (!call) return;
    const lead = await this.prisma.lead.findUnique({
      where: { id: call.leadId },
      select: { callbackAt: true, phone: true, normalizedPhone: true, timezone: true, dncStatus: true },
    });
    if (!lead?.callbackAt) return;

    const setHere = await this.prisma.leadEvent.findFirst({ where: { leadId: call.leadId, callId: call.id, type: 'callback_scheduled' }, select: { id: true } });
    if (setHere) {
      if (!lead.dncStatus) await this.confirm(call.orgId, call.leadId, lead, lead.callbackAt);
      return;
    }
    // Placed before the callback was due (a call already ringing when it was set): not the callback.
    if (lead.callbackAt.getTime() > now.getTime()) return;

    const base = { orgId: call.orgId, leadId: call.leadId, source: 'callback', channel: 'voice', callId: call.id } as const;
    if (call.disposition === CallDisposition.connected) {
      await this.prisma.lead.update({ where: { id: call.leadId }, data: { callbackAt: null } });
      this.state.quietly({ ...base, type: 'callback_done' });
      return;
    }

    const lastSet = await this.prisma.leadEvent.findFirst({
      where: { leadId: call.leadId, type: 'callback_scheduled' },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    // This call's miss is counted once: the inbox may run a hang-up again to finish what a run that
    // stopped part-way left (TelnyxWebhookController.onHangup), and that run may have logged it.
    const [counted, logged] = await Promise.all([
      this.prisma.leadEvent.count({ where: { leadId: call.leadId, type: 'callback_missed', ...(lastSet ? { createdAt: { gte: lastSet.createdAt } } : {}) } }),
      this.prisma.leadEvent.findFirst({ where: { leadId: call.leadId, callId: call.id, type: 'callback_missed' }, select: { id: true } }),
    ]);
    const missed = logged ? counted - 1 : counted;
    if (!logged) await this.state.record({ ...base, type: 'callback_missed', reason: call.disposition ?? null, payload: { attempt: missed + 1 } });
    // The organization's retry: how many more tries, and how long after a miss.
    const { retryAttempts, retryMinutes } = await this.tools.settings(call.orgId);
    if (missed < retryAttempts) {
      const at = new Date(now.getTime() + retryMinutes * 60_000);
      await this.prisma.lead.update({ where: { id: call.leadId }, data: { callbackAt: at } });
      await this.calls.schedule({ orgId: call.orgId, leadId: call.leadId, source: 'callback', callbackAt: at.toISOString() }, at, `callback:${call.leadId}:${at.getTime()}`);
      return;
    }
    // Given up. The callback is cleared only once the lead has been handed on: a run that fails or
    // stops before that leaves it set and past due (it holds nothing then), so the inbox's retry of the
    // hang-up comes back here and finishes the job.
    await this.handOn(call, missed);
    await this.prisma.lead.update({ where: { id: call.leadId }, data: { callbackAt: null } });
  }

  /** The callback was missed for the last time: a hot lead stays with its agent; a parked one goes back to its sequence or on to the no-answer one. */
  private async handOn(call: { id: string; orgId: string; leadId: string }, missed: number): Promise<void> {
    // A hot lead stays with its agent; a parked one goes on to the no-answer follow-up. So does one
    // that texted after asking (a reply makes it engaged), or it would be left with nothing running.
    const { moved } = await this.state.move(call.leadId, LeadStatus.follow_up, {
      source: 'callback',
      reason: missed === 0 ? 'Missed the callback' : `Missed the callback ${missed + 1} times`,
      callId: call.id,
      onlyFrom: [LeadStatus.follow_up, LeadStatus.engaged],
      data: { followUpReason: FollowUpReason.no_answer },
    });
    if (!moved) return;
    // Asked for in the middle of a sequence: back to it, from the step it was on (FollowupService.enroll
    // resumes a sequence a callback request ended). Otherwise, or if that one is off now, the no-answer one.
    const interrupted = await this.prisma.sequenceEnrollment.findFirst({
      where: { leadId: call.leadId },
      orderBy: { enrolledAt: 'desc' },
      select: { status: true, stoppedReason: true, sequence: { select: { code: true } } },
    });
    const back = interrupted?.status === EnrollmentStatus.stopped && interrupted.stoppedReason === 'callback_requested';
    if (back && (await this.followup.enroll(call.orgId, call.leadId, interrupted.sequence.code))) return;
    const code = await this.followup.sequenceForTrigger(call.orgId, SequenceTrigger.follow_up_no_answer);
    if (code) await this.followup.enroll(call.orgId, call.leadId, code);
  }

  /**
   * The confirmation of a callback the lead just asked for on the call: a reply
   * to their own request, so it is not gated like an outbound step. The time
   * is spoken in the lead's zone when it is known.
   */
  private async confirm(orgId: string, leadId: string, lead: { phone: string | null; normalizedPhone: string | null; timezone: string | null }, at: Date): Promise<void> {
    const settings = await this.tools.settings(orgId);
    const phone = lead.phone;
    if (!settings.confirmSms || !phone) return;
    const [{ timeZone: officeZone }, variables] = await Promise.all([this.followup.guardrailsFor(orgId), this.activity.leadVariables(orgId, leadId)]);
    const text = fillTemplate(settings.confirmMessage, { ...variables, callbackTime: spoken(at, contactZone(leadZone(lead)) ?? officeZone) });
    try {
      const sent = await this.sms.sendSms(orgId, phone, text);
      await this.activity.recordSms(orgId, leadId, text, true, sent.id);
      await this.conversations.appendOurMessage(orgId, phone, text).catch(() => undefined);
    } catch (error) {
      this.logger.warn(`callback confirmation for lead ${leadId}: ${(error as Error).message}`);
      await this.activity.recordSms(orgId, leadId, text, false, (error as Error).message);
    }
  }
}
