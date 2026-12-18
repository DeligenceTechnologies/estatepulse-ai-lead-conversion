import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CallDisposition, CallStatus, ConsentStatus, DeliveryStatus, EnrollmentStatus, LeadStatus, Prisma, SequenceStatus } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '@/common/prisma/prisma.service';
import type { IntegrationEnv } from '@/common/utils/interface';
import { isOrgSuspended } from '@/common/utils/org-suspension';
import { leadZone } from '@/common/utils/lead-timezone';
import { TZ_HOLD_MAX_MS, TZ_RECHECK_MS, ZONE_HELD_REVIEW, gateLine, nextLeadContactAt } from '@/common/utils/quiet-hours';
import { LeadStateService } from '@/lead/lead-state.service';
import { AFTER_TEXT_BACK_MS, OUTCOME_STATUSES, TEXT_BACK_RECHECK_MS, callbackPending } from '@/lead/lead-status';
import { hasUpcomingMeeting } from '@/lead/upcoming-meeting';
import { ActivityService } from '@/telnyx/activity.service';
import { contactOnly, isJunkRefusal, orgDestinationRefusal } from '@/telnyx/destinations';
import { OptOutService } from '@/telnyx/opt-out.service';
import { OptedOutError, SMS_RETRY_DELAYS_MS, SmsService, isTransientSmsError } from '@/telnyx/sms.service';
import { CallQueue } from '@/telnyx/calls/call.queue';
import { SmsConversationService } from '@/telnyx/sms/sms-conversation.service';
import { fillTemplate } from '@/telnyx/template';
import { ANSWERED_REVIEW, CALL_UNSCORED_REVIEW, FollowupService, NOT_REACHED_REVIEW, stepsOf, type SequenceStep } from './followup.service';
import { unmetCondition, type JourneyFacts } from './journey';
import { heartbeat } from '@/common/service/system-telemetry';

/** How often a step of a suspended organization looks again. */
const SUSPENDED_RECHECK_MS = 30 * 60_000;

interface ClaimedEnrollment {
  id: string;
  organization_id: string;
  lead_id: string;
  sequence_id: string;
  current_step: number;
  attempts: number;
  enrolled_at: Date;
}

const MAX_ATTEMPTS = 6;
/**
 * A tick claims batch after batch while steps are due, up to this many, so a few hundred leads due
 * at once (a bulk add) go out in minutes rather than one batch a minute; still bounded, so a backlog
 * after downtime is spread over several minutes instead of going out in one burst.
 */
const MAX_BATCHES_PER_TICK = 5;
/** ...and stops claiming once a tick has run this long, so ticks do not pile up. */
const TICK_BUDGET_MS = 45_000;
/** The hold reason a step waiting for the lead's time zone is logged with (heldTooLong looks for it). */
const ZONE_HOLD = 'Step held —';
/** Calls that did not reach the lead: the dial failed, or the number does not exist. */
const UNREACHED_CALLS: CallDisposition[] = [CallDisposition.failed, CallDisposition.invalid_number];

interface LiveLead {
  firstName: string | null;
  phone: string | null;
  normalizedPhone: string | null;
  timezone: string | null;
  textBackAt: Date | null;
  callbackAt: Date | null;
}

/** What became of a step: done (sent, failed for good, or its call queued), due again at a time, or the enrolment ended with it. */
type StepOutcome = { kind: 'done' } | { kind: 'retry'; at: Date } | { kind: 'stopped' };
/** A step after a call that is still queued, ringing or live looks again this soon. */
export const CALL_HOLD_RECHECK_MS = 30_000;
/** A call still not over after this is a lost hangup or a stuck queue: the next step goes ahead. */
export const CALL_HOLD_MAX_MS = 30 * 60_000;
/** How long a step after a pick-up waits for the call analysis before taking the pick-up as a conversation. */
export const ANALYSIS_WAIT_MS = 10 * 60_000;

/**
 * Sends the sequence step each due enrolment is on. Claims with FOR UPDATE
 * SKIP LOCKED so several instances share the queue, re-checks the lead before
 * every send, defers into the next allowed hour, and retries with backoff.
 */
@Injectable()
export class FollowupRunner implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FollowupRunner.name);
  private readonly instanceId = `followup-${randomUUID()}`;
  private timer?: NodeJS.Timeout;
  private running = false;
  private stopped = false;
  private inFlight: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<IntegrationEnv, true>,
    private readonly followup: FollowupService,
    private readonly sms: SmsService,
    private readonly calls: CallQueue,
    private readonly activity: ActivityService,
    private readonly state: LeadStateService,
    private readonly conversations: SmsConversationService,
    private readonly optOuts: OptOutService,
  ) {}

  onModuleInit(): void {
    if (!this.config.get('STRATEGY_ENGINE', { infer: true })) return;
    this.timer = setInterval(() => void this.tick(), this.config.get('FOLLOWUP_POLL_MS', { infer: true }));
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (this.inFlight) await Promise.race([this.inFlight, new Promise((resolve) => setTimeout(resolve, 5000).unref())]).catch(() => undefined);
  }

  private async tick(): Promise<void> {
    heartbeat('followups', this.config.get('FOLLOWUP_POLL_MS', { infer: true }));
    if (this.running || this.stopped) return;
    this.running = true;
    this.inFlight = (async () => {
      try {
        await this.requeueStuck();
        const batch = this.config.get('FOLLOWUP_BATCH_SIZE', { infer: true });
        const until = Date.now() + TICK_BUDGET_MS;
        for (let round = 0; round < MAX_BATCHES_PER_TICK && !this.stopped && Date.now() < until; round += 1) {
          const rows = await this.claim();
          for (const row of rows) {
            if (this.stopped) break;
            await this.execute(row);
          }
          if (rows.length < batch) break;
        }
      } catch (error) {
        this.logger.error(`Follow-up tick failed: ${(error as Error).message}`);
      }
    })();
    try {
      await this.inFlight;
    } finally {
      this.running = false;
      this.inFlight = null;
    }
  }

  private claim(): Promise<ClaimedEnrollment[]> {
    const batch = this.config.get('FOLLOWUP_BATCH_SIZE', { infer: true });
    // Test mode (CONTACT_ONLY_NUMBERS): only the test numbers' enrolments are touched; every other one is left as it is.
    const only = contactOnly();
    const testOnly = only ? Prisma.sql`AND lead_id IN (SELECT id FROM leads WHERE normalized_phone = ANY(${only.numbers}))` : Prisma.empty;
    return this.prisma.$queryRaw<ClaimedEnrollment[]>`
      WITH claimed AS (
        SELECT id FROM sequence_enrollments
         WHERE status = 'active' AND locked_by IS NULL AND next_action_at IS NOT NULL AND next_action_at <= now()
           -- A sequence switched off holds every lead in it where it is; switched on, they go on from there.
           AND sequence_id IN (SELECT id FROM sequences WHERE status = 'active')
           ${testOnly}
         ORDER BY next_action_at, id
         FOR UPDATE SKIP LOCKED
         LIMIT ${batch}
      )
      UPDATE sequence_enrollments e
         SET locked_by = ${this.instanceId}, locked_at = now(), attempts = e.attempts + 1
        FROM claimed
       WHERE e.id = claimed.id
      RETURNING e.id, e.organization_id, e.lead_id, e.sequence_id, e.current_step, e.attempts, e.enrolled_at`;
  }

  private async requeueStuck(): Promise<void> {
    const stuckMs = this.config.get('FOLLOWUP_STUCK_AFTER_MS', { infer: true });
    await this.prisma.$executeRaw`
      UPDATE sequence_enrollments SET locked_by = NULL, locked_at = NULL
       WHERE locked_by IS NOT NULL AND locked_at < now() - make_interval(secs => ${stuckMs / 1000})`;
  }

  /**
   * Still ours, and marked as being worked on now. Another instance takes a claim back after
   * FOLLOWUP_STUCK_AFTER_MS; a row that waited that long in a slow batch is then theirs, and is
   * left to them, so the step never goes out twice.
   */
  private async stillMine(row: ClaimedEnrollment): Promise<boolean> {
    const { count } = await this.prisma.sequenceEnrollment.updateMany({ where: { id: row.id, lockedBy: this.instanceId }, data: { lockedAt: new Date() } });
    if (count === 0) this.logger.warn(`enrolment ${row.id}: its claim was taken back while it waited; left to the instance that has it`);
    return count > 0;
  }

  private async execute(row: ClaimedEnrollment): Promise<void> {
    try {
      if (!(await this.stillMine(row))) return;
      // Suspended by RealtyVA staff: the step waits, unspent, and is looked at again every half hour.
      if (await isOrgSuspended(this.prisma, row.organization_id)) {
        return void (await this.deferTo(row, new Date(Date.now() + SUSPENDED_RECHECK_MS)));
      }
      const lead = await this.liveLead(row);
      if (!lead) return;

      const sequence = await this.prisma.sequence.findUnique({
        where: { id: row.sequence_id },
        select: { steps: true, status: true, closeOutHours: true, closeOutUnresponsive: true },
      });
      // Switched off after the claim: left due, for when it is switched on again (claim() skips it till then).
      if (sequence?.status === SequenceStatus.inactive) return void (await this.deferTo(row, new Date()));
      const steps = sequence ? stepsOf(sequence) : [];
      const step = steps[row.current_step - 1];
      if (sequence && !step && steps.length > 0 && row.current_step > steps.length) return void (await this.closeOut(row, lead, sequence.closeOutUnresponsive));
      if (!sequence || !step) return void (await this.finish(row.id, EnrollmentStatus.completed, 'exhausted'));
      const closeOutMs = sequence.closeOutHours * 3_600_000;

      const { quiet, skipDays, limits } = await this.followup.guardrailsFor(row.organization_id);
      const chatQuietMs = limits.chatQuietMinutes * 60_000;
      if (await this.textBackWait(row, lead, chatQuietMs)) return;
      if (await this.chatBusy(row, chatQuietMs)) return;

      // On the LEAD's clock: quiet hours, days off and the legal calling hours of their jurisdiction.
      // No zone, no step: the enrolment looks again every hour until someone sets one.
      const now = new Date();
      const zone = leadZone(lead);
      const window = nextLeadContactAt(zone, { quiet, skipDays }, now);
      if (!window.allowedAt) {
        const first = await this.followup.holdOnce(row.organization_id, row.lead_id, `${ZONE_HOLD} ${window.reason}`, 'followup');
        this.logger[first ? 'log' : 'debug'](gateLine(row.organization_id, row.lead_id, zone, window, 'held'));
        // As in the strategy: after TZ_HOLD_MAX_MS it goes to a person rather than being looked at hourly for ever.
        if (await this.heldTooLong(row, now)) return void (await this.parkForZone(row, window.reason ?? 'no usable time zone'));
        return void (await this.deferTo(row, new Date(now.getTime() + TZ_RECHECK_MS)));
      }
      if (window.allowedAt > now) {
        this.logger.log(gateLine(row.organization_id, row.lead_id, zone, window, 'deferred'));
        return void (await this.deferTo(row, window.allowedAt));
      }

      // As in the strategy: nothing over a call that is not over, and nothing canned after a conversation.
      const journey = await this.journeyState(row);
      if (journey.callOpen) return void (await this.deferTo(row, new Date(Date.now() + CALL_HOLD_RECHECK_MS)));
      // A pick-up is a conversation once the call analysis says a person was there; it comes a minute or two after.
      if (journey.lastCall === CallDisposition.connected && !journey.lastCallScored && journey.lastCallEndedAt && Date.now() - journey.lastCallEndedAt.getTime() < ANALYSIS_WAIT_MS) {
        return void (await this.deferTo(row, new Date(Date.now() + CALL_HOLD_RECHECK_MS)));
      }
      const event = { orgId: row.organization_id, leadId: row.lead_id, source: 'followup', channel: step.actionType, payload: stepPayload(row, step) };
      if (journey.lastCall === CallDisposition.connected) {
        this.state.quietly({ ...event, type: 'sequence_stopped', reason: 'The lead talked on a call; the call scoring decides what comes next' });
        await this.finish(row.id, EnrollmentStatus.stopped, 'lead_talked');
        // No score came (the analysis failed or never arrived), so nothing will decide it: a person does.
        if (!journey.lastCallScored) await this.followup.flagForPerson(row.lead_id, CALL_UNSCORED_REVIEW);
        return;
      }
      // A premium-rate number, or one in a country the office does not contact, ends the sequence once.
      const refused = lead.phone ? await orgDestinationRefusal(this.prisma, row.organization_id, lead.phone, step.actionType) : null;
      if (refused && refused.kind !== 'invalid') {
        this.state.quietly({ ...event, type: 'sequence_stopped', reason: refused.reason });
        if (isJunkRefusal(refused)) await this.activity.markInvalid(row.lead_id, `Invalid number: ${refused.reason}`);
        return void (await this.finish(row.id, EnrollmentStatus.stopped, 'number_not_allowed'));
      }
      const unmet = unmetCondition(step.onlyIf, journey);
      if (unmet) {
        this.state.quietly({ ...event, type: 'step_skipped', reason: unmet });
        return void (await this.advance(row, steps, closeOutMs));
      }
      // The steps were edited and this one was moved after one the lead is past: it already has it.
      if (step.id && (await this.alreadySent(row, step.id))) {
        this.state.quietly({ ...event, type: 'step_skipped', reason: 'The lead already got this step (the steps were reordered)' });
        return void (await this.advance(row, steps, closeOutMs));
      }
      // The day's limit or the gap since our last touch on this channel: the step waits, it is not dropped.
      // The same clock as this run: contactSlot's own "now" would be a few ms later than ours,
      // and a step free to go would look held (to a moment already past) on every run, never sent.
      const slot = await this.followup.contactSlot(row.organization_id, row.lead_id, step.actionType, now);
      if (slot.at > now) {
        this.state.quietly({ ...event, type: 'step_held', reason: slot.reason });
        return void (await this.deferTo(row, slot.at));
      }
      // Looked at once more right before anything goes out: a reply, an opt-out, a booking or a
      // pause may have come in while the step was being decided.
      const fresh = await this.liveLead(row);
      if (!fresh || (await this.textBackWait(row, fresh, chatQuietMs)) || (await this.chatBusy(row, chatQuietMs))) return;
      if (!(await this.stillMine(row))) return;
      const outcome = await this.fire(row, step, fresh);
      if (outcome.kind === 'retry') return void (await this.deferTo(row, outcome.at));
      if (outcome.kind === 'stopped') return;
      await this.advance(row, steps, closeOutMs);
    } catch (error) {
      await this.onFailure(row, (error as Error).message);
    }
  }

  /** The lead when a step may go to it; otherwise the enrolment is stopped or paused, and null. */
  private async liveLead(row: ClaimedEnrollment): Promise<LiveLead | null> {
    const lead = await this.prisma.lead.findUnique({
      where: { id: row.lead_id },
      select: {
        firstName: true,
        phone: true,
        normalizedPhone: true,
        timezone: true,
        status: true,
        dncStatus: true,
        automationPaused: true,
        textBackAt: true,
        callbackAt: true,
        consentStatus: true,
      },
    });
    if (!lead) await this.finish(row.id, EnrollmentStatus.stopped, 'lead_deleted');
    else if (lead.dncStatus) await this.finish(row.id, EnrollmentStatus.stopped, 'opted_out');
    else if (lead.consentStatus === ConsentStatus.revoked) await this.finish(row.id, EnrollmentStatus.stopped, 'consent_revoked');
    else if (lead.automationPaused) await this.pause(row.id);
    else if (OUTCOME_STATUSES.includes(lead.status)) await this.finish(row.id, EnrollmentStatus.stopped, `lead_${lead.status}`);
    // A meeting on the calendar ends the sequence whatever the status says, and the status follows it.
    else if (await hasUpcomingMeeting(this.prisma, row.organization_id, row.lead_id)) {
      await this.state.move(row.lead_id, LeadStatus.appointment_booked, { source: 'calendar', reason: 'A meeting with the lead is on the calendar' });
      await this.finish(row.id, EnrollmentStatus.stopped, 'appointment_booked');
    } else return lead;
    return null;
  }

  /**
   * A text the lead asked for comes first, and they get the chat's quiet time
   * (at least AFTER_TEXT_BACK_MS) to answer it. The step looks again every few
   * minutes meanwhile, so a text the lead cancelled stops holding it.
   */
  private async textBackWait(row: ClaimedEnrollment, lead: { textBackAt: Date | null }, chatQuietMs: number): Promise<boolean> {
    if (!lead.textBackAt) return false;
    const until = lead.textBackAt.getTime() + Math.max(chatQuietMs, AFTER_TEXT_BACK_MS);
    if (until <= Date.now()) return false;
    await this.deferTo(row, new Date(Math.min(until, Date.now() + TEXT_BACK_RECHECK_MS)));
    return true;
  }

  /** A lead texting with the AI is not sent the next step until the chat has been quiet as long as the organization set: deferred to then. */
  private async chatBusy(row: ClaimedEnrollment, quietMs: number): Promise<boolean> {
    if (quietMs <= 0) return false;
    const lastReply = await this.prisma.message.findFirst({
      where: { leadId: row.lead_id, channel: 'sms', direction: 'inbound' },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    const chatQuietAt = lastReply ? lastReply.createdAt.getTime() + quietMs : 0;
    if (chatQuietAt <= Date.now()) return false;
    await this.deferTo(row, new Date(chatQuietAt));
    return true;
  }

  /** Since this enrolment began, has the step with this id gone out to the lead? */
  private async alreadySent(row: ClaimedEnrollment, stepId: string): Promise<boolean> {
    const sent = await this.prisma.leadEvent.findFirst({
      where: {
        leadId: row.lead_id,
        source: 'followup',
        type: 'step_sent',
        createdAt: { gte: new Date(row.enrolled_at) },
        AND: [{ payload: { path: ['sequenceId'], equals: row.sequence_id } }, { payload: { path: ['stepId'], equals: stepId } }],
      },
      select: { id: true },
    });
    return sent !== null;
  }

  /** The step has been held for a time zone (by this enrolment) for TZ_HOLD_MAX_MS or more. */
  private async heldTooLong(row: ClaimedEnrollment, now: Date): Promise<boolean> {
    const first = await this.prisma.leadEvent.findFirst({
      where: { leadId: row.lead_id, source: 'followup', type: 'contact_held', reason: { startsWith: ZONE_HOLD }, createdAt: { gte: new Date(row.enrolled_at) } },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    });
    return !!first && now.getTime() - first.createdAt.getTime() >= TZ_HOLD_MAX_MS;
  }

  /**
   * Nobody set the lead's time zone in TZ_HOLD_MAX_MS: outreach is paused and the lead flagged, as the
   * strategy does, so the list stops showing it as due. Setting the zone and resuming outreach on the
   * lead carries the sequence on from this step.
   */
  private async parkForZone(row: ClaimedEnrollment, reason: string): Promise<void> {
    const days = TZ_HOLD_MAX_MS / 86_400_000;
    this.logger.warn(`lead ${row.lead_id}: ${days} days without a usable time zone; its sequence is paused for review`);
    await this.prisma.lead.update({ where: { id: row.lead_id }, data: { automationPaused: true } });
    await this.followup.flagForPerson(row.lead_id, ZONE_HELD_REVIEW);
    await this.pause(row.id);
    this.state.quietly({
      orgId: row.organization_id,
      leadId: row.lead_id,
      source: 'followup',
      type: 'sequence_paused',
      reason: `No usable time zone after ${days} days: ${reason}`.slice(0, 500),
      payload: { sequenceId: row.sequence_id, step: row.current_step },
    });
  }

  /** A wait on purpose, not a failure: the count of failed tries in a row (attempts) starts again. */
  private deferTo(row: ClaimedEnrollment, at: Date) {
    return this.prisma.sequenceEnrollment.update({ where: { id: row.id }, data: { nextActionAt: at, attempts: 0, lockedBy: null, lockedAt: null } });
  }

  /**
   * The calls and texts since this enrolment began: whether a call it placed
   * is still queued, ringing or live (up to CALL_HOLD_MAX_MS), how the last
   * call ended, whether the lead has texted back, and whether the step before
   * this one was skipped.
   */
  private async journeyState(
    row: ClaimedEnrollment,
  ): Promise<JourneyFacts & { callOpen: boolean; lastCallScored: boolean; lastCallEndedAt: Date | null }> {
    const since = new Date(row.enrolled_at);
    const holdFrom = new Date(Date.now() - CALL_HOLD_MAX_MS);
    const [latest, queued, reply, lastStep] = await Promise.all([
      this.prisma.call.findFirst({
        where: { leadId: row.lead_id, createdAt: { gte: since } },
        orderBy: { createdAt: 'desc' },
        select: { status: true, disposition: true, endedAt: true, createdAt: true, extractedIntel: true },
      }),
      this.prisma.leadEvent.findFirst({
        where: { leadId: row.lead_id, source: 'followup', type: 'step_sent', channel: 'voice', createdAt: { gte: since } },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      }),
      this.prisma.message.findFirst({ where: { leadId: row.lead_id, channel: 'sms', direction: 'inbound', createdAt: { gte: since } }, select: { id: true } }),
      this.prisma.leadEvent.findFirst({
        where: { leadId: row.lead_id, source: 'followup', type: { in: ['step_sent', 'step_skipped', 'step_failed'] }, createdAt: { gte: since } },
        orderBy: { createdAt: 'desc' },
        select: { type: true, payload: true },
      }),
    ]);
    const textedSinceLastCall = latest
      ? (await this.prisma.message.findFirst({ where: { leadId: row.lead_id, channel: 'sms', direction: 'inbound', createdAt: { gte: latest.createdAt } }, select: { id: true } })) !== null
      : false;
    const live = !!latest && (latest.status === CallStatus.ringing || latest.status === CallStatus.in_progress) && latest.createdAt >= holdFrom;
    // A call we queued that has not been placed yet (waiting for a slot, quiet hours or the redial gap).
    const notPlaced = !!queued && queued.createdAt >= holdFrom && (!latest || latest.createdAt < queued.createdAt);
    const logged = lastStep?.payload as { sequenceId?: string; step?: number } | null | undefined;
    const previousSkipped = lastStep?.type === 'step_skipped' && logged?.sequenceId === row.sequence_id && logged?.step === row.current_step - 1;
    return {
      callOpen: live || notPlaced,
      lastCall: latest?.endedAt ? (latest.disposition ?? null) : null,
      lastCallScored: Boolean((latest?.extractedIntel as { qualification?: unknown } | null)?.qualification),
      lastCallEndedAt: latest?.endedAt ?? null,
      replied: !!reply,
      previousSkipped,
      textedSinceLastCall,
    };
  }

  /**
   * Sends the step's text or queues its call. A text that failed for a passing
   * reason (Telnyx busy or down) is due again a while later, twice at most; one
   * to a number that replied STOP to us opts the number out and ends this.
   */
  private async fire(row: ClaimedEnrollment, step: SequenceStep, lead: { firstName: string | null; phone: string | null }): Promise<StepOutcome> {
    const event = {
      orgId: row.organization_id,
      leadId: row.lead_id,
      source: 'followup',
      channel: step.actionType,
      payload: stepPayload(row, step),
    };
    if (step.actionType === 'sms') {
      const [org, variables] = await Promise.all([
        this.prisma.organization.findUnique({ where: { id: row.organization_id }, select: { name: true } }),
        this.activity.leadVariables(row.organization_id, row.lead_id),
      ]);
      // The lead's name as leadVariables cleaned it, never the raw field: a form may hold anything there.
      const text = fillTemplate(String(step.messageTemplate ?? ''), { ...variables, brokerage: org?.name ?? 'our team' });
      if (!text) {
        this.state.quietly({ ...event, type: 'step_skipped', reason: 'The message came out empty once the lead details were filled in' });
        return { kind: 'done' };
      }
      try {
        const sent = await this.sms.sendSms(row.organization_id, lead.phone ?? '', text, { outreach: true });
        await this.activity.recordSms(row.organization_id, row.lead_id, sent.text, true, sent.id);
        this.state.quietly({ ...event, type: 'step_sent' });
        this.conversations
          .appendOurMessage(row.organization_id, lead.phone, sent.text)
          .catch((error) => this.logger.warn(`lead ${row.lead_id}: adding our text to the AI chat failed: ${(error as Error).message}`));
      } catch (error) {
        const reason = (error as Error).message;
        if (error instanceof OptedOutError) {
          this.state.quietly({ ...event, type: 'step_skipped', reason });
          await this.optOuts.optOut(row.organization_id, { leadId: row.lead_id }, { source: 'sms_send', reason, channel: 'sms' });
          return { kind: 'stopped' };
        }
        const tries = isTransientSmsError(error) ? await this.retriesOf(row) : SMS_RETRY_DELAYS_MS.length;
        if (tries < SMS_RETRY_DELAYS_MS.length) {
          const wait = SMS_RETRY_DELAYS_MS[tries];
          await this.state.record({ ...event, type: 'step_retry', reason: `${reason} (trying again in ${wait / 60_000} min)` });
          return { kind: 'retry', at: new Date(Date.now() + wait) };
        }
        await this.activity.recordSms(row.organization_id, row.lead_id, text, false, reason);
        this.state.quietly({ ...event, type: 'step_failed', reason });
      }
      return { kind: 'done' };
    }
    try {
      await this.calls.enqueue(
        {
          orgId: row.organization_id,
          leadId: row.lead_id,
          source: 'followup',
          sequenceId: row.sequence_id,
          ...(step.voicemail && step.voicemail !== 'default' ? { voicemail: step.voicemail } : {}),
          ...(step.voicePrompt?.trim() ? { context: step.voicePrompt.trim() } : {}),
        },
        { dedupeKey: `followup:${row.id}:${row.current_step}` },
      );
      this.state.quietly({ ...event, type: 'step_sent', reason: 'Call queued' });
    } catch (error) {
      await this.activity.recordCallFailed(row.organization_id, row.lead_id, (error as Error).message);
      this.state.quietly({ ...event, type: 'step_failed', reason: (error as Error).message });
    }
    return { kind: 'done' };
  }

  /** How often this enrolment's current step has already been tried again (its step_retry events). */
  private retriesOf(row: ClaimedEnrollment): Promise<number> {
    return this.prisma.leadEvent.count({
      where: {
        leadId: row.lead_id,
        type: 'step_retry',
        createdAt: { gte: new Date(row.enrolled_at) },
        AND: [{ payload: { path: ['sequenceId'], equals: row.sequence_id } }, { payload: { path: ['step'], equals: row.current_step } }],
      },
    });
  }

  /**
   * Moves to the next step. After the last one the enrolment stays live, one
   * past the end, for the sequence's close-out wait: the lead can still answer,
   * book or be called on that last step before closeOut runs.
   */
  private async advance(row: ClaimedEnrollment, steps: SequenceStep[], closeOutMs: number): Promise<void> {
    const next = steps[row.current_step];
    if (!next) {
      await this.prisma.sequenceEnrollment.update({
        where: { id: row.id },
        data: {
          currentStep: row.current_step + 1,
          nextActionAt: new Date(Date.now() + closeOutMs),
          attempts: 0,
          lockedBy: null,
          lockedAt: null,
          lastError: null,
        },
      });
      return;
    }
    await this.prisma.sequenceEnrollment.update({
      where: { id: row.id },
      data: {
        currentStep: row.current_step + 1,
        nextActionAt: await this.followup.dueAt(row.organization_id, next.delayMinutes),
        attempts: 0,
        lockedBy: null,
        lockedAt: null,
        lastError: null,
      },
    });
  }

  /**
   * Every step ran and the lead stayed silent through the wait after the last
   * one: closed out as unresponsive, or, where the sequence says so, left in
   * follow-up. A lead who replied or talked on a call since the enrolment
   * began did respond, so the sequence just completes; nothing is booked and
   * nothing else will contact them, so a person is asked to pick it up.
   * Silence from a lead none of our texts or calls reached says nothing about
   * them: never unresponsive then, and flagged so someone checks the number
   * or the texting setup.
   */
  private async closeOut(row: ClaimedEnrollment, lead: LiveLead, markUnresponsive: boolean): Promise<void> {
    const journey = await this.journeyState(row);
    if (journey.replied || journey.lastCall === CallDisposition.connected) {
      await this.finish(row.id, EnrollmentStatus.completed, 'lead_responded');
      // A callback they asked for is already their next step.
      if (!callbackPending(lead)) await this.followup.flagForPerson(row.lead_id, ANSWERED_REVIEW);
      return;
    }
    if (!(await this.reachedLead(row))) {
      this.state.quietly({
        orgId: row.organization_id,
        leadId: row.lead_id,
        source: 'followup',
        type: 'sequence_stopped',
        reason: 'None of the sequence texts was delivered and no call went through, so the lead was not marked unresponsive',
        payload: { sequenceId: row.sequence_id },
      });
      await this.finish(row.id, EnrollmentStatus.stopped, 'not_reached');
      await this.followup.flagForPerson(row.lead_id, NOT_REACHED_REVIEW);
      return;
    }
    if (!markUnresponsive) return void (await this.finish(row.id, EnrollmentStatus.completed, 'exhausted'));
    const reason = 'Follow-up sequence exhausted with no response';
    await this.prisma.$transaction(async (tx) => {
      await this.finish(row.id, EnrollmentStatus.completed, 'exhausted', tx);
      await this.state.move(row.lead_id, LeadStatus.unresponsive, { source: 'followup', reason, data: { lostReason: reason } }, tx);
    });
  }

  /**
   * Whether anything this enrolment sent got to the lead: a text not reported failed (delivered, or
   * no report yet), or a call that rang (any end but a failed dial or a number that does not exist).
   */
  private async reachedLead(row: ClaimedEnrollment): Promise<boolean> {
    const since = new Date(row.enrolled_at);
    const [texts, calls] = await Promise.all([
      this.prisma.message.count({
        where: { leadId: row.lead_id, channel: 'sms', direction: 'outbound', createdAt: { gte: since }, deliveryStatus: { not: DeliveryStatus.failed } },
      }),
      this.prisma.call.count({
        where: {
          leadId: row.lead_id,
          createdAt: { gte: since },
          providerCallId: { not: null },
          OR: [{ disposition: null }, { disposition: { notIn: UNREACHED_CALLS } }],
        },
      }),
    ]);
    return texts + calls > 0;
  }

  private finish(id: string, status: EnrollmentStatus, reason: string, db: Prisma.TransactionClient | PrismaService = this.prisma) {
    return db.sequenceEnrollment.update({
      where: { id },
      data: {
        status,
        nextActionAt: null,
        lockedBy: null,
        lockedAt: null,
        ...(status === EnrollmentStatus.completed ? { completedAt: new Date() } : { stoppedAt: new Date(), stoppedReason: reason }),
      },
    });
  }

  private pause(id: string) {
    return this.prisma.sequenceEnrollment.update({
      where: { id },
      data: { status: EnrollmentStatus.paused, nextActionAt: null, lockedBy: null, lockedAt: null },
    });
  }

  private async onFailure(row: ClaimedEnrollment, message: string): Promise<void> {
    const dead = row.attempts >= MAX_ATTEMPTS;
    this.logger.warn(`enrolment ${row.id} attempt ${row.attempts} failed${dead ? ', giving up' : ''}: ${message}`);
    await this.prisma.sequenceEnrollment
      .update({
        where: { id: row.id },
        data: dead
          ? { status: EnrollmentStatus.stopped, stoppedAt: new Date(), stoppedReason: 'failed', nextActionAt: null, lastError: message.slice(0, 2000), lockedBy: null, lockedAt: null }
          : { nextActionAt: new Date(Date.now() + Math.min(2 ** row.attempts, 60) * 60_000), lastError: message.slice(0, 2000), lockedBy: null, lockedAt: null },
      })
      .catch(() => undefined);
  }
}

/** What a step's events carry: the sequence, the step's place, and its id when it has one (alreadySent). */
function stepPayload(row: ClaimedEnrollment, step: SequenceStep): Prisma.InputJsonObject {
  return { sequenceId: row.sequence_id, step: row.current_step, ...(step.id ? { stepId: step.id } : {}) };
}
