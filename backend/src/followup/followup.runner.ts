import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CallDisposition, CallStatus, DeliveryStatus, EnrollmentStatus, LeadStatus, Prisma, SequenceStatus, type ConsentStatus } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '@/common/prisma/prisma.service';
import type { IntegrationEnv } from '@/common/utils/interface';
import { HOLD_REASON, orgHold } from '@/common/utils/org-suspension';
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
import { ANSWERED_REVIEW, CALL_UNSCORED_REVIEW, COUNTRY_STOPPED_REVIEW, FollowupService, NOT_REACHED_REVIEW, PROVIDER_RETRY_MS, RESUME_WITHIN_MS, STEP_FAILED_FOLLOWUP_REVIEW, STEP_UNCERTAIN_REVIEW, stepsOf, type SequenceStep } from './followup.service';
import { conditionCheck, unfillablePlaceholders, unfillableSkipReason, unmetCondition, type JourneyFacts } from './journey';
import { isSuppressed } from '@/lead/contact-suppression';
import { CASL_CONSENT_REVIEW, CONSENT_POLICY_REVIEW } from '@/lead/consent';
import { originOf, smsConsentFor } from '@/lead/consent-records';
import { outboundGate, type ConsentPolicy } from '@/compliance/outbound-gate';
import { heartbeat } from '@/common/service/system-telemetry';
import { KEY_REJECTED_HOLD, SETUP_RECHECK_MS } from '@/telnyx/sender-readiness';
import { isTelnyxKeyRejected } from '@/telnyx/telnyx-api';

/** How often a step of a suspended organization looks again. */
const SUSPENDED_RECHECK_MS = 30 * 60_000;
/** The hold logged on the lead (once a day) while the office cannot send the step; not "Step held —", which heldTooLong reads as a time-zone hold. */
const SENDER_HOLD = 'Step waits —';
/** How often a step held only by test mode (CONTACT_ONLY_NUMBERS) looks again. */
const TEST_ONLY_RECHECK_MS = 60 * 60_000;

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
  consentStatus: ConsentStatus;
}

/** What the step being worked on carries into its events: the enrolment, the sequence version, the step. */
interface StepContext {
  row: ClaimedEnrollment;
  step: SequenceStep;
  version: number;
}

/** The idempotency key of one try of one step of one enrolment: claimed once, ever (lead_events_idempotency_key_key). */
export const stepKey = (enrollmentId: string, step: SequenceStep, current: number, attempt: number | string): string =>
  `followup:${enrollmentId}:${step.id ?? `n${current}`}:${attempt}`;

/**
 * The key a step's text goes to Telnyx under: one for every try of the step. A retry after an
 * answer that never reached us (a dropped connection), or a resend after a restart, is then answered
 * by Telnyx with the first send instead of texting the lead twice. Telnyx replays only a send that
 * succeeded, so a try that really failed is still tried again.
 */
export const stepSendKey = (enrollmentId: string, step: SequenceStep, current: number): string => stepKey(enrollmentId, step, current, 'send');

/**
 * A step claimed by a run that never finished (the server stopped between the claim and the send) is
 * sent again, under the same keys, only this soon after the claim: Telnyx replays a send's answer for
 * 24 hours, and a finished call job is kept a day, so within this either deduplicates a first send
 * that did get out. Later than this, nobody can tell, and a person is asked instead.
 */
export const STEP_RESUME_MAX_MS = 12 * 3_600_000;
/** A call step's job still waiting in the queue (for a slot, the lead's hours, the redial gap) holds the next step up to this long. */
export const CALL_QUEUE_HOLD_MAX_MS = 24 * 3_600_000;
/** A callback the lead asked for holds the sequence until this long after its time (time for the call to be made). */
export const CALLBACK_HOLD_AFTER_MS = 30 * 60_000;
const CALLBACK_HOLD = 'Step held — a callback the lead asked for comes first';
const TEXT_BACK_HOLD = 'Step held — the text the lead asked for comes first';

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
      // Suspended by RealtyVA staff, or its trial ended: the step waits, unspent, and is looked at again every half hour.
      const onHold = await orgHold(this.prisma, row.organization_id);
      if (onHold) {
        // Said once a day in the lead's history, so a step that did not go out is never a mystery.
        await this.followup.holdOnce(row.organization_id, row.lead_id, `${SENDER_HOLD} ${HOLD_REASON[onHold]}`, 'followup');
        return void (await this.deferTo(row, new Date(Date.now() + SUSPENDED_RECHECK_MS)));
      }
      const lead = await this.liveLead(row);
      if (!lead) return;

      const sequence = await this.prisma.sequence.findUnique({
        where: { id: row.sequence_id },
        select: { steps: true, status: true, closeOutHours: true, closeOutUnresponsive: true, version: true },
      });
      // Switched off after the claim: left due, for when it is switched on again (claim() skips it till then).
      if (sequence?.status === SequenceStatus.inactive) return void (await this.deferTo(row, new Date()));
      const steps = sequence ? stepsOf(sequence) : [];
      const step = steps[row.current_step - 1];
      if (sequence && !step && steps.length > 0 && row.current_step > steps.length) return void (await this.closeOut(row, lead, sequence.closeOutUnresponsive));
      if (!sequence || !step) return void (await this.finish(row, EnrollmentStatus.completed, 'exhausted'));
      const closeOutMs = sequence.closeOutHours * 3_600_000;
      const ctx: StepContext = { row, step, version: sequence.version };

      // The office cannot send this step at all: no Telnyx account, no number, or no AI assistant for a
      // call (it would ring the lead into silence). That is the office's setup, not the lead's doing:
      // the step waits, unspent, and goes once it is connected (as the new-lead strategy waits).
      const notReady = (await this.followup.senderReadiness(row.organization_id))[step.actionType];
      if (notReady) {
        await this.followup.holdOnce(row.organization_id, row.lead_id, `${SENDER_HOLD} ${notReady.reason}`, 'followup', step.actionType);
        return void (await this.deferTo(row, new Date(Date.now() + SETUP_RECHECK_MS)));
      }

      const { quiet, skipDays, limits, consent } = await this.followup.guardrailsFor(row.organization_id);
      const chatQuietMs = limits.chatQuietMinutes * 60_000;
      if (await this.callbackWait(row, lead)) return;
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
        // The same words the new-lead outreach uses for it (engine.service.ts), once a day per reason.
        await this.followup.holdOnce(row.organization_id, row.lead_id, `Waiting for the lead's contact window: ${window.reason ?? 'outside contact hours'}`, 'followup', step.actionType);
        return void (await this.deferTo(row, window.allowedAt));
      }

      // As in the strategy: nothing over a call that is not over, and nothing canned after a conversation.
      const journey = await this.journeyState(row);
      if (journey.callOpen) return void (await this.deferTo(row, new Date(Date.now() + CALL_HOLD_RECHECK_MS)));
      // A pick-up is a conversation once the call analysis says a person was there; it comes a minute or two after.
      if (journey.lastCall === CallDisposition.connected && !journey.lastCallScored && journey.lastCallEndedAt && Date.now() - journey.lastCallEndedAt.getTime() < ANALYSIS_WAIT_MS) {
        return void (await this.deferTo(row, new Date(Date.now() + CALL_HOLD_RECHECK_MS)));
      }
      const event = { orgId: row.organization_id, leadId: row.lead_id, source: 'followup', channel: step.actionType, payload: stepPayload(ctx) };
      if (journey.lastCall === CallDisposition.connected) {
        await this.finish(row, EnrollmentStatus.stopped, 'lead_talked');
        // No score came (the analysis failed or never arrived), so nothing will decide it: a person does.
        if (!journey.lastCallScored) await this.followup.flagForPerson(row.lead_id, CALL_UNSCORED_REVIEW);
        return;
      }
      // A premium-rate number, or one in a country the office does not contact, ends the sequence once.
      const refused = lead.phone ? await orgDestinationRefusal(this.prisma, row.organization_id, lead.phone, step.actionType) : null;
      // Test mode (CONTACT_ONLY_NUMBERS) keeps this server from the number: the step waits, as it would
      // for any setup, and the sequence is never ended or flagged for it. Only a server set up for
      // testing has the list, and the leads of every office in its database are left as they were.
      if (refused?.kind === 'test_only') {
        this.logger.debug(`enrolment ${row.id}: step ${row.current_step} waits: ${refused.reason}`);
        return void (await this.deferTo(row, new Date(Date.now() + TEST_ONLY_RECHECK_MS)));
      }
      if (refused && refused.kind !== 'invalid') {
        if (isJunkRefusal(refused)) await this.activity.markInvalid(row.lead_id, `Invalid number: ${refused.reason}`);
        await this.finish(row, EnrollmentStatus.stopped, 'number_not_allowed', this.prisma, refused.reason);
        // A country the office stopped contacting (not a junk number, which is now invalid): nothing else
        // will reach the lead, so a person decides; once the country is added back, approving carries on.
        if (!isJunkRefusal(refused)) await this.followup.flagIfNothingRuns(row.organization_id, row.lead_id, COUNTRY_STOPPED_REVIEW);
        return;
      }
      // The call step before this one did not go through on the provider's side (not the lead's doing):
      // it is placed once more before anything that depends on how it went.
      if (await this.retryFailedCall(ctx, steps, journey)) return;
      // A condition is about the step before: the first step has none and always runs, whatever an old row stores.
      const onlyIf = row.current_step === 1 ? undefined : step.onlyIf;
      const unmet = unmetCondition(onlyIf, journey);
      const condition = conditionCheck(onlyIf, journey);
      if (unmet) {
        this.state.quietly({ ...event, type: 'step_skipped', reason: unmet, payload: stepPayload(ctx, { condition }) });
        return void (await this.advance(row, steps, closeOutMs));
      }
      // The steps were edited and this one was moved after one the lead is past: it already has it.
      if (step.id && (await this.alreadySent(row, step.id))) {
        this.state.quietly({ ...event, type: 'step_skipped', reason: 'The lead already got this step (the steps were reordered)' });
        return void (await this.advance(row, steps, closeOutMs));
      }
      // A text to a Canadian number with no consent in force (CASL: express, or implied by an inquiry or a
      // business relationship that has not run out): skipped, never held for ever; the calls go on, and
      // a person is asked to record consent. Checked before the day's limit so a skipped text uses none.
      if (step.actionType === 'sms') {
        const casl = await smsConsentFor(this.prisma, row.organization_id, row.lead_id, consent);
        if (casl.applies && !casl.standing.ok) {
          this.state.quietly({ ...event, type: 'step_skipped', reason: casl.standing.reason, payload: stepPayload(ctx, { consent: casl.standing.code }) });
          await this.followup.flagForPerson(row.lead_id, CASL_CONSENT_REVIEW);
          return void (await this.advance(row, steps, closeOutMs));
        }
      }
      // The day's limit or the gap since our last touch on this channel: the step waits, it is not dropped.
      // The same clock as this run: contactSlot's own "now" would be a few ms later than ours,
      // and a step free to go would look held (to a moment already past) on every run, never sent.
      const slot = await this.followup.contactSlot(row.organization_id, row.lead_id, step.actionType, now);
      if (slot.at > now) {
        this.state.quietly({ ...event, type: 'step_held', reason: slot.reason });
        return void (await this.deferTo(row, slot.at));
      }
      // Looked at once more right before anything goes out: a reply, an opt-out, a booking, a pause or
      // a consent the office requires may have come in (or gone) while the step was being decided.
      const fresh = await this.liveLead(row, { channel: step.actionType, policy: consent });
      if (!fresh || (await this.callbackWait(row, fresh)) || (await this.textBackWait(row, fresh, chatQuietMs)) || (await this.chatBusy(row, chatQuietMs))) return;
      if (!(await this.stillMine(row))) return;
      const prepared = await this.prepare(ctx);
      if (prepared === null) return void (await this.advance(row, steps, closeOutMs));
      // The step is claimed under its idempotency key just before it goes out. A key already taken
      // means an earlier run started this very try and never finished (a restart, a lost lease): it is
      // sent again only when nothing is on record as sent and the provider can still deduplicate it
      // (claimStep); otherwise it is never sent twice.
      const attempt = step.actionType === 'sms' ? await this.retriesOf(row) : 0;
      const claim = await this.claimStep(ctx, attempt, condition);
      if (!claim) return void (await this.advance(row, steps, closeOutMs));
      const outcome = await this.fire(ctx, fresh, prepared, attempt, condition, claim === 'resumed');
      if (outcome.kind === 'retry') return void (await this.deferTo(row, outcome.at));
      if (outcome.kind === 'stopped') return;
      await this.advance(row, steps, closeOutMs);
    } catch (error) {
      await this.onFailure(row, (error as Error).message);
    }
  }

  /**
   * The lead when a step may go to it; otherwise the enrolment is stopped, paused or held, and null.
   * Asks the one outbound gate (compliance/outbound-gate.ts) every sender asks. With `send`, the
   * step's channel is known, so the office's consent policy for it is checked too.
   */
  private async liveLead(row: ClaimedEnrollment, send?: { channel: 'sms' | 'voice'; policy: ConsentPolicy }): Promise<LiveLead | null> {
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
        needsReview: true,
        reviewReasons: true,
        textBackAt: true,
        callbackAt: true,
        consentStatus: true,
        mergedIntoId: true,
        leadSource: { select: { provider: true, connectionMethod: true } },
      },
    });
    if (!lead) {
      await this.finish(row, EnrollmentStatus.stopped, 'lead_deleted');
      return null;
    }
    const verdict = outboundGate(
      {
        ...lead,
        // An imported lead (CRM, sheet, file) under the office's imports rule needs consent on record.
        origin: originOf(lead),
        // The number may have opted out on another lead's record; dncStatus already says it for this one.
        suppressed: !lead.dncStatus && (await isSuppressed(this.prisma, row.organization_id, lead.normalizedPhone)),
        // Only asked when nothing before it has already said no (a booked status says it, too).
        meetingAhead: !OUTCOME_STATUSES.includes(lead.status) && (await hasUpcomingMeeting(this.prisma, row.organization_id, row.lead_id)),
      },
      { channel: send?.channel ?? 'sms', purpose: 'sequence', policy: send?.policy },
    );
    if (verdict.ok) return lead;
    if (verdict.action === 'pause') await this.pause(row, 'outreach_paused');
    else if (verdict.code === 'needs_review') {
      // Not paused: looked at again, so the step goes once someone approves the lead.
      await this.followup.holdOnce(row.organization_id, row.lead_id, verdict.reason, 'followup');
      await this.deferTo(row, new Date(Date.now() + TZ_RECHECK_MS));
    } else if (verdict.action === 'hold') await this.holdForConsent(row, verdict.reason);
    else {
      // A meeting on the calendar ends the sequence whatever the status says, and the status follows it.
      if (verdict.code === 'appointment_booked') {
        await this.state.move(row.lead_id, LeadStatus.appointment_booked, { source: 'calendar', reason: 'A meeting with the lead is on the calendar' });
      }
      await this.finish(row, EnrollmentStatus.stopped, verdict.code);
    }
    return null;
  }

  /**
   * The office only contacts leads with consent on record on this channel, and this lead has none.
   * The step waits and looks again every hour; the lead is flagged once and listed in consent
   * review, where recording the consent lets the step go at its next look. Never sent meanwhile.
   */
  private async holdForConsent(row: ClaimedEnrollment, reason: string): Promise<void> {
    const first = await this.followup.holdOnce(row.organization_id, row.lead_id, reason, 'followup');
    if (first) await this.followup.flagForPerson(row.lead_id, CONSENT_POLICY_REVIEW);
    await this.deferTo(row, new Date(Date.now() + TZ_RECHECK_MS));
  }

  /**
   * A callback the lead asked for comes first, however the lead got into the sequence (a person
   * adding them by hand included): no step goes until CALLBACK_HOLD_AFTER_MS after its time, by when
   * the callback has been made, moved or given up. Looked at again every few minutes, so a callback
   * that is cleared stops holding the step.
   */
  private async callbackWait(row: ClaimedEnrollment, lead: { callbackAt: Date | null }): Promise<boolean> {
    if (!lead.callbackAt) return false;
    const until = lead.callbackAt.getTime() + CALLBACK_HOLD_AFTER_MS;
    if (until <= Date.now()) return false;
    await this.followup.holdOnce(row.organization_id, row.lead_id, CALLBACK_HOLD, 'followup');
    await this.deferTo(row, new Date(Math.min(until, Date.now() + TEXT_BACK_RECHECK_MS)));
    return true;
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
    await this.followup.holdOnce(row.organization_id, row.lead_id, TEXT_BACK_HOLD, 'followup');
    await this.deferTo(row, new Date(Math.min(until, Date.now() + TEXT_BACK_RECHECK_MS)));
    return true;
  }

  /** A lead texting with the AI is not sent the next step until the chat has been quiet as long as the organization set: deferred to then. */
  /**
   * Whose texts are the lead's: this record's, and those of any other record in the office with the
   * same number (two form fills that were never merged). A reply lands on one record only (the newest
   * with the number), yet it is the same person: the "no reply yet" checks, the chat wait and the
   * close-out all count it, so the older record never texts "no reply yet" in the middle of a chat (S10).
   */
  private async textsFrom(row: ClaimedEnrollment): Promise<Prisma.MessageWhereInput> {
    const lead = await this.prisma.lead.findFirst({ where: { id: row.lead_id, orgId: row.organization_id }, select: { normalizedPhone: true } });
    return lead?.normalizedPhone ? { lead: { orgId: row.organization_id, normalizedPhone: lead.normalizedPhone } } : { leadId: row.lead_id };
  }

  private async chatBusy(row: ClaimedEnrollment, quietMs: number): Promise<boolean> {
    if (quietMs <= 0) return false;
    const lastReply = await this.prisma.message.findFirst({
      where: { ...(await this.textsFrom(row)), channel: 'sms', direction: 'inbound' },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    const chatQuietAt = lastReply ? lastReply.createdAt.getTime() + quietMs : 0;
    if (chatQuietAt <= Date.now()) return false;
    await this.followup.holdOnce(
      row.organization_id,
      row.lead_id,
      `Step waits — the lead is texting. It goes out once the chat has been quiet for ${Math.round(quietMs / 60_000)} min (set in Contact rules)`,
      'followup',
    );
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
    this.logger.log(`lead ${row.lead_id}: paused for its time zone: ${reason}`);
    await this.pause(row, 'no_time_zone');
  }

  /**
   * Every write the runner makes is conditional on the enrolment still being this run's (the lease)
   * and still running: a stop, pause or opt-out that landed while the step was being decided is never
   * undone by it, and a row another instance took back is left to that instance.
   */
  private mine(row: ClaimedEnrollment): Prisma.SequenceEnrollmentWhereInput {
    return { id: row.id, lockedBy: this.instanceId, status: EnrollmentStatus.active };
  }

  /** A wait on purpose, not a failure: the count of failed tries in a row (attempts) starts again. */
  private async deferTo(row: ClaimedEnrollment, at: Date): Promise<void> {
    await this.prisma.sequenceEnrollment.updateMany({ where: this.mine(row), data: { nextActionAt: at, attempts: 0, lockedBy: null, lockedAt: null } });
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
    const from = await this.textsFrom(row);
    const [latest, queued, reply, lastStep] = await Promise.all([
      this.prisma.call.findFirst({
        where: { leadId: row.lead_id, createdAt: { gte: since } },
        orderBy: { createdAt: 'desc' },
        select: { status: true, disposition: true, endedAt: true, createdAt: true, extractedIntel: true },
      }),
      // A call step sent, or a call tried again: either queues a call that may not be on record yet.
      this.prisma.leadEvent.findFirst({
        where: { leadId: row.lead_id, source: 'followup', type: { in: ['step_sent', 'step_retry'] }, channel: 'voice', createdAt: { gte: since } },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true, payload: true },
      }),
      this.prisma.message.findFirst({ where: { ...from, channel: 'sms', direction: 'inbound', createdAt: { gte: since } }, select: { id: true } }),
      this.prisma.leadEvent.findFirst({
        where: { leadId: row.lead_id, source: 'followup', type: { in: ['step_sent', 'step_skipped', 'step_failed'] }, createdAt: { gte: since } },
        orderBy: { createdAt: 'desc' },
        select: { type: true, payload: true },
      }),
    ]);
    const textedSinceLastCall = latest
      ? (await this.prisma.message.findFirst({ where: { ...from, channel: 'sms', direction: 'inbound', createdAt: { gte: latest.createdAt } }, select: { id: true } })) !== null
      : false;
    const live = !!latest && (latest.status === CallStatus.ringing || latest.status === CallStatus.in_progress) && latest.createdAt >= holdFrom;
    // A call we queued that has not been placed yet (waiting for a slot, quiet hours or the redial gap).
    // Past CALL_HOLD_MAX_MS it still holds while its job is waiting in the queue (a bulk add that keeps
    // every slot busy for hours): the next step never goes before it, nor queues a second call beside it.
    const waiting = !!queued && (!latest || latest.createdAt < queued.createdAt);
    const notPlaced =
      waiting &&
      (queued.createdAt >= holdFrom ||
        (queued.createdAt.getTime() >= Date.now() - CALL_QUEUE_HOLD_MAX_MS && (await this.stillQueued(queued.payload))));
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

  /** Whether the call job a step_sent event names (its providerRef) is still to run. False when unknown or the queue cannot say. */
  private async stillQueued(payload: unknown): Promise<boolean> {
    const ref = (payload as { providerRef?: unknown } | null)?.providerRef;
    if (typeof ref !== 'string' || !ref) return false;
    try {
      return await this.calls.isPending(ref);
    } catch (error) {
      this.logger.warn(`call job ${ref}: could not read its state: ${(error as Error).message}`);
      return false;
    }
  }

  /**
   * What the step will send, worked out before it is claimed, so the claim and the send sit next to
   * each other: the text with the lead's details filled in, or the call. Null when there is nothing to
   * send (a text that came out empty), which is logged as skipped.
   */
  private async prepare(ctx: StepContext): Promise<{ text: string } | { call: true } | null> {
    const { row, step } = ctx;
    if (step.actionType !== 'sms') return { call: true };
    const [org, variables] = await Promise.all([
      this.prisma.organization.findUnique({ where: { id: row.organization_id }, select: { name: true } }),
      this.activity.leadVariables(row.organization_id, row.lead_id),
    ]);
    // The lead's name as leadVariables cleaned it, never the raw field: a form may hold anything there.
    const given = { ...variables, brokerage: org?.name ?? 'our team' };
    // A text saved before saving refused unknown placeholders: it never goes out with one in it (QA M-8).
    const bad = unfillablePlaceholders(String(step.messageTemplate ?? ''), given);
    if (bad.length) {
      this.logger.warn(`enrolment ${row.id}: step ${row.current_step} not sent, its text has placeholders that cannot be filled in (${bad.join(', ')})`);
      this.state.quietly({
        orgId: row.organization_id,
        leadId: row.lead_id,
        source: 'followup',
        channel: 'sms',
        type: 'step_skipped',
        reason: unfillableSkipReason(bad),
        payload: stepPayload(ctx),
      });
      return null;
    }
    const text = fillTemplate(String(step.messageTemplate ?? ''), given);
    if (text) return { text };
    this.state.quietly({
      orgId: row.organization_id,
      leadId: row.lead_id,
      source: 'followup',
      channel: 'sms',
      type: 'step_skipped',
      reason: 'The message came out empty once the lead details were filled in',
      payload: stepPayload(ctx),
    });
    return null;
  }

  /**
   * Claims one try of the step: writes its step_started event under the step's idempotency key.
   * 'claimed': this run has it. When the key was already claimed, an earlier run started this try and
   * never finished it (the server stopped between the claim and the send):
   * - 'resumed' when nothing is on record as sent and the claim is under STEP_RESUME_MAX_MS old: the
   *   step goes again under the same keys, so a first send that did get out is deduplicated by Telnyx
   *   (a text's Idempotency-Key) or by the call queue (the job id), never sent twice;
   * - null otherwise: logged as skipped, and a person is asked when it is not known to have gone out.
   */
  private async claimStep(ctx: StepContext, attempt: number, condition: ReturnType<typeof conditionCheck>): Promise<'claimed' | 'resumed' | null> {
    const { row, step } = ctx;
    const key = stepKey(row.id, step, row.current_step, attempt);
    const base = { orgId: row.organization_id, leadId: row.lead_id, source: 'followup', channel: step.actionType };
    try {
      await this.prisma.leadEvent.create({
        data: { ...base, type: 'step_started', actorType: 'system', idempotencyKey: key, payload: stepPayload(ctx, { attempt, idempotencyKey: key, condition }) },
      });
      return 'claimed';
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
      const earlier = await this.prisma.leadEvent.findFirst({ where: { idempotencyKey: key }, select: { createdAt: true } });
      const went = earlier ? await this.wentOutSince(row, step.actionType, earlier.createdAt) : false;
      if (earlier && !went && Date.now() - earlier.createdAt.getTime() < STEP_RESUME_MAX_MS) {
        this.logger.warn(`enrolment ${row.id}: step ${row.current_step} try ${attempt} was started before a restart and is not on record as sent; sent again under the same key`);
        return 'resumed';
      }
      this.logger.warn(`enrolment ${row.id}: step ${row.current_step} try ${attempt} was already started; not sent again`);
      this.state.quietly({
        ...base,
        type: 'step_skipped',
        reason: went
          ? 'This step already went out before a restart, so it is not sent twice'
          : 'This step was started before a restart and is not on record as sent; it is not sent again, and a person is asked to check',
        payload: stepPayload(ctx, { attempt, idempotencyKey: key }),
      });
      if (!went) await this.followup.flagForPerson(row.lead_id, STEP_UNCERTAIN_REVIEW);
      return null;
    }
  }

  /** Whether a text or a call to the lead is on record since `since` (a step claimed then, and maybe sent). */
  private async wentOutSince(row: ClaimedEnrollment, channel: 'sms' | 'voice', since: Date): Promise<boolean> {
    const found =
      channel === 'sms'
        ? await this.prisma.message.findFirst({ where: { leadId: row.lead_id, channel: 'sms', direction: 'outbound', createdAt: { gte: since } }, select: { id: true } })
        : await this.prisma.call.findFirst({ where: { leadId: row.lead_id, createdAt: { gte: since } }, select: { id: true } });
    return found !== null;
  }

  /**
   * The call step right before this one ended "failed": the dial went out but the carrier or Telnyx
   * dropped it, so the lead never had a chance to answer. That is not a missed call. It is placed once
   * more PROVIDER_RETRY_MS later (the call worker keeps every contact rule), and this step waits for
   * it; a second failure goes on, and a "text if missed" after it is skipped as not a missed call.
   * True when the retry was queued.
   */
  private async retryFailedCall(ctx: StepContext, steps: SequenceStep[], journey: JourneyFacts): Promise<boolean> {
    const { row } = ctx;
    const previousNo = row.current_step - 1;
    const previous = steps[previousNo - 1];
    if (!previous || previous.actionType !== 'voice' || journey.lastCall !== CallDisposition.failed) return false;
    const tried = await this.prisma.leadEvent.findFirst({
      where: {
        leadId: row.lead_id,
        type: 'step_retry',
        channel: 'voice',
        createdAt: { gte: new Date(row.enrolled_at) },
        AND: [{ payload: { path: ['enrollmentId'], equals: row.id } }, { payload: { path: ['step'], equals: previousNo } }],
      },
      select: { id: true },
    });
    if (tried) return false;
    const at = new Date(Date.now() + PROVIDER_RETRY_MS);
    await this.calls.schedule(
      {
        orgId: row.organization_id,
        leadId: row.lead_id,
        source: 'followup',
        sequenceId: row.sequence_id,
        enrollmentId: row.id,
        step: previousNo,
        ...(previous.id ? { stepId: previous.id } : {}),
        providerRetry: true,
        ...(previous.voicemail && previous.voicemail !== 'default' ? { voicemail: previous.voicemail } : {}),
        ...(previous.voicePrompt?.trim() ? { context: previous.voicePrompt.trim() } : {}),
      },
      at,
      `followup:${row.id}:${previousNo}:provider-retry`,
    );
    await this.state.record({
      orgId: row.organization_id,
      leadId: row.lead_id,
      source: 'followup',
      channel: 'voice',
      type: 'step_retry',
      reason: `The call did not go through on the carrier's or provider's side, so it is placed once more in ${PROVIDER_RETRY_MS / 60_000} min`,
      payload: { ...stepPayload({ ...ctx, step: previous }), step: previousNo, attempt: 1 },
    });
    await this.deferTo(row, new Date(at.getTime() + CALL_HOLD_RECHECK_MS));
    return true;
  }

  /**
   * Sends the prepared text or queues the call. A text that failed for a passing reason (Telnyx busy
   * or down) is due again a while later, twice at most, each try under its own key; one to a number
   * that replied STOP to us opts the number out and ends this.
   */
  private async fire(
    ctx: StepContext,
    lead: { phone: string | null },
    prepared: { text: string } | { call: true },
    attempt: number,
    condition: ReturnType<typeof conditionCheck>,
    resumed = false,
  ): Promise<StepOutcome> {
    const { row, step } = ctx;
    const key = stepKey(row.id, step, row.current_step, attempt);
    const resumedMark = resumed ? { resumed: true } : {};
    const event = {
      orgId: row.organization_id,
      leadId: row.lead_id,
      source: 'followup',
      channel: step.actionType,
      payload: stepPayload(ctx, { attempt, idempotencyKey: key, condition, ...resumedMark }),
    };
    if ('text' in prepared) {
      const text = prepared.text;
      try {
        const sent = await this.sms.sendSms(row.organization_id, lead.phone ?? '', text, { outreach: true, idempotencyKey: stepSendKey(row.id, step, row.current_step) });
        await this.activity.recordSms(row.organization_id, row.lead_id, sent.text, true, sent.id);
        this.state.quietly({ ...event, type: 'step_sent', payload: stepPayload(ctx, { attempt, idempotencyKey: key, condition, providerRef: sent.id ?? null, ...resumedMark }) });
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
        // Telnyx refused the office's key (sms.service flagged it): nothing went out, so the step is not
        // used up. It waits like any step of an office whose texts cannot go (sender-readiness.ts).
        if (isTelnyxKeyRejected(error)) {
          await this.followup.holdOnce(row.organization_id, row.lead_id, `${SENDER_HOLD} ${KEY_REJECTED_HOLD}`, 'followup', 'sms');
          return { kind: 'retry', at: new Date(Date.now() + SETUP_RECHECK_MS) };
        }
        const tries = isTransientSmsError(error) ? attempt : SMS_RETRY_DELAYS_MS.length;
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
      const jobId = await this.calls.enqueue(
        {
          orgId: row.organization_id,
          leadId: row.lead_id,
          source: 'followup',
          sequenceId: row.sequence_id,
          enrollmentId: row.id,
          step: row.current_step,
          ...(step.id ? { stepId: step.id } : {}),
          ...(step.voicemail && step.voicemail !== 'default' ? { voicemail: step.voicemail } : {}),
          ...(step.voicePrompt?.trim() ? { context: step.voicePrompt.trim() } : {}),
        },
        // Keyed by the step's id: after an edit renumbers the steps, a later step that now has an
        // earlier step's number is still a new call, not the finished job of that number.
        { dedupeKey: `followup:${row.id}:${step.id ?? row.current_step}` },
      );
      this.state.quietly({ ...event, type: 'step_sent', reason: 'Call queued', payload: stepPayload(ctx, { attempt, idempotencyKey: key, condition, providerRef: jobId, ...resumedMark }) });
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
        channel: 'sms',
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
      await this.prisma.sequenceEnrollment.updateMany({
        where: { ...this.mine(row), currentStep: row.current_step },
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
    // On the step this run worked on: steps saved meanwhile renumber current_step (replaceSteps), and
    // this write would then land on the renumbered row. Left alone, the lease runs out and the row is
    // looked at again at its new step (a step already sent is recognised by its id).
    await this.prisma.sequenceEnrollment.updateMany({
      where: { ...this.mine(row), currentStep: row.current_step },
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
    if (journey.replied || journey.lastCall === CallDisposition.connected || (await this.talkedBeforeRejoin(row))) {
      await this.finish(row, EnrollmentStatus.completed, 'lead_responded');
      // A callback they asked for is already their next step.
      if (!callbackPending(lead)) await this.followup.flagForPerson(row.lead_id, ANSWERED_REVIEW);
      return;
    }
    if (!(await this.reachedLead(row))) {
      const said = 'None of the sequence texts was delivered and no call went through, so the lead was not marked unresponsive';
      await this.finish(row, EnrollmentStatus.stopped, 'not_reached', this.prisma, said);
      await this.followup.flagForPerson(row.lead_id, NOT_REACHED_REVIEW);
      return;
    }
    if (!markUnresponsive) return void (await this.finish(row, EnrollmentStatus.completed, 'exhausted'));
    const reason = 'Follow-up sequence exhausted with no response';
    await this.prisma.$transaction(async (tx) => {
      // Stopped, paused or taken back meanwhile: the lead is not marked unresponsive by a run that no longer owns it.
      if (!(await this.finish(row, EnrollmentStatus.completed, 'exhausted', tx))) return;
      await this.state.move(row.lead_id, LeadStatus.unresponsive, { source: 'followup', reason, data: { lostReason: reason } }, tx);
    });
  }

  /**
   * This enrolment carries on one of the same sequence that stopped because the lead talked or asked
   * for a callback (it rejoined where it had got to): the lead responded on this sequence, even if
   * nothing since did. Without this the close-out counts only from the rejoin and calls them unresponsive.
   */
  private async talkedBeforeRejoin(row: ClaimedEnrollment): Promise<boolean> {
    const joined = new Date(row.enrolled_at).getTime();
    const earlier = await this.prisma.sequenceEnrollment.findFirst({
      where: {
        leadId: row.lead_id,
        sequenceId: row.sequence_id,
        id: { not: row.id },
        status: EnrollmentStatus.stopped,
        stoppedReason: { in: ['lead_talked', 'callback_requested'] },
        stoppedAt: { gte: new Date(joined - RESUME_WITHIN_MS), lte: new Date(joined + 60_000) },
      },
      select: { id: true },
    });
    return earlier !== null;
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

  /**
   * Ends the enrolment (completed or stopped) if it is still this run's and still running, and logs the
   * move in the lead's history in the same transaction. False when it had already moved: nothing then.
   */
  /** Ends the enrolment if this run still owns it, with its history line (`said`: more than the reason code's usual text). */
  private async finish(
    row: ClaimedEnrollment,
    status: EnrollmentStatus,
    reason: string,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
    said?: string,
  ): Promise<boolean> {
    const run = async (tx: Prisma.TransactionClient | PrismaService) => {
      const moved = await tx.sequenceEnrollment.updateManyAndReturn({
        where: this.mine(row),
        data: {
          status,
          nextActionAt: null,
          lockedBy: null,
          lockedAt: null,
          ...(status === EnrollmentStatus.completed ? { completedAt: new Date() } : { stoppedAt: new Date(), stoppedReason: reason }),
        },
        select: MOVED,
      });
      await this.followup.logMoves(tx, moved, status, reason, { from: EnrollmentStatus.active, to: status, ...(said ? { reason: said } : {}) });
      return moved.length > 0;
    };
    return db === this.prisma ? this.prisma.$transaction(run) : run(db);
  }

  private async pause(row: ClaimedEnrollment, reason: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const moved = await tx.sequenceEnrollment.updateManyAndReturn({
        where: this.mine(row),
        data: { status: EnrollmentStatus.paused, nextActionAt: null, lockedBy: null, lockedAt: null },
        select: MOVED,
      });
      await this.followup.logMoves(tx, moved, EnrollmentStatus.paused, reason, { from: EnrollmentStatus.active, to: EnrollmentStatus.paused });
    });
  }

  /**
   * Something threw while the step was worked on (the database or a provider erroring). It is tried
   * again with a growing wait (2, 4, 8... minutes, an hour at most); after MAX_ATTEMPTS in a row the
   * enrolment stops as failed and the lead is flagged for a person, never left quietly with nothing.
   */
  private async onFailure(row: ClaimedEnrollment, message: string): Promise<void> {
    const dead = row.attempts >= MAX_ATTEMPTS;
    this.logger.warn(`enrolment ${row.id} attempt ${row.attempts} failed${dead ? ', giving up' : ''}: ${message}`);
    try {
      if (!dead) {
        await this.prisma.sequenceEnrollment.updateMany({
          where: { id: row.id, lockedBy: this.instanceId },
          data: { nextActionAt: new Date(Date.now() + Math.min(2 ** row.attempts, 60) * 60_000), lastError: message.slice(0, 2000), lockedBy: null, lockedAt: null },
        });
        return;
      }
      const stopped = await this.prisma.$transaction(async (tx) => {
        const moved = await tx.sequenceEnrollment.updateManyAndReturn({
          where: this.mine(row),
          data: { status: EnrollmentStatus.stopped, stoppedAt: new Date(), stoppedReason: 'failed', nextActionAt: null, lastError: message.slice(0, 2000), lockedBy: null, lockedAt: null },
          select: MOVED,
        });
        await this.followup.logMoves(tx, moved, EnrollmentStatus.stopped, 'failed', { from: EnrollmentStatus.active, to: EnrollmentStatus.stopped });
        return moved.length > 0;
      });
      if (stopped) await this.followup.flagForPerson(row.lead_id, STEP_FAILED_FOLLOWUP_REVIEW);
    } catch (error) {
      this.logger.error(`enrolment ${row.id}: recording its failure failed too: ${(error as Error).message}`);
    }
  }
}

const MOVED = { id: true, orgId: true, leadId: true, sequenceId: true, currentStep: true } as const;

/**
 * What a step's events carry: the enrolment (the execution id), the sequence and the version of its
 * steps, the step's place and id, and whatever the event adds (the try, its idempotency key, how its
 * condition was judged, the provider's id for what went out). No message text, no phone number.
 */
function stepPayload(ctx: StepContext, extra: Record<string, unknown> = {}): Prisma.InputJsonObject {
  const { row, step, version } = ctx;
  const defined = Object.fromEntries(Object.entries(extra).filter(([, v]) => v !== undefined && v !== null)) as Prisma.InputJsonObject;
  return {
    enrollmentId: row.id,
    sequenceId: row.sequence_id,
    sequenceVersion: version,
    step: row.current_step,
    ...(step.id ? { stepId: step.id } : {}),
    ...defined,
  };
}
