import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, forwardRef, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CallDisposition, CallStatus, EnrollmentStatus, LeadStatus, SequenceStatus, type Prisma } from '@prisma/client';
import { DelayedError, UnrecoverableError, type Job } from 'bullmq';
import { PrismaService } from '@/common/prisma/prisma.service';
import type { QueueEnv } from '@/common/utils/interface';
import { HOLD_REASON, OrganizationOnHoldError, orgHold } from '@/common/utils/org-suspension';
import { SETUP_RECHECK_MS } from '@/telnyx/sender-readiness';
import { legalCallCap } from '@/common/utils/call-windows';
import { leadZone } from '@/common/utils/lead-timezone';
import { TZ_RECHECK_MS, gateLine, nextLeadContactAt } from '@/common/utils/quiet-hours';
import { outboundGate } from '@/compliance/outbound-gate';
import { CALLBACK_NEEDS_CONSENT_REVIEW, CALLBACK_NOT_PLACED_REVIEW, FollowupService, stepsOf } from '@/followup/followup.service';
import { isSuppressed } from '@/lead/contact-suppression';
import { originOf } from '@/lead/consent-records';
import { IN_STRATEGY_STATUSES, textBackPending, textBackRecheckAt } from '@/lead/lead-status';
import { LeadStateService } from '@/lead/lead-state.service';
import { hasUpcomingMeeting } from '@/lead/upcoming-meeting';
import { CALL_QUEUE, CallJob } from '@/queue/queue.constants';
import { ActivityService } from '../activity.service';
import { NumberNotAllowedError } from '../destinations';
import { isTelnyxKeyRejected } from '../telnyx-api';
import { VoiceService, WEBHOOK_UNREACHABLE } from '../voice.service';
import { CallSlots } from './call-slots';
import { DEFAULT_CALL_LIMIT, type CallIntent, type CallJobData } from './call.types';

const LIMIT_CACHE_MS = 30_000;
const SLOT_WAIT_MS = 5_000;
const SLOT_WAIT_JITTER_MS = 5_000;
/** A callback due while the lead is still on our previous call waits this long and looks again. */
const LIVE_CALL_WAIT_MS = 30_000;
/** A call row older than this still marked live is a lost hangup, not a call in progress. */
const LIVE_CALL_MAX_AGE_MS = 30 * 60_000;
/** How often a call queued for a suspended organization looks again. */
const SUSPENDED_RECHECK_MS = 30 * 60_000;
/** How often a call its sequence queued looks again while that sequence is switched off. */
export const SEQUENCE_OFF_RECHECK_MS = 15 * 60_000;
/** Our public webhook URL is down (tunnel or deploy): nothing was dialed, so the call waits this long and looks again. */
export const WEBHOOK_WAIT_MS = 2 * 60_000;
/** Telnyx or the network failing the dial (not the lead, not the number) is tried once more after this. */
export const DIAL_RETRY_MS = 10 * 60_000;
/** Clocks of two servers (or the database's and ours) may differ by this much when a call record is matched to a dial. */
const DIAL_CLOCK_SKEW_MS = 60_000;
/**
 * What the lead's history says for a call Telnyx would not take because the account's lines were
 * all in use. Nothing is lost: the call is tried again as lines free up. Said once a day per lead.
 */
export const TELNYX_BUSY_HOLD =
  'Call waits: your Telnyx account had no free line (its limit on calls at the same time). It is tried again as lines free up. If this happens often, lower "Calls at the same time" or ask Telnyx to raise your limit';
/** Telnyx could not reach this server, so a call would be answered into silence: not dialed, tried again shortly. */
export const WEBHOOK_DOWN_HOLD = 'Call waits: RealtyVA could not be reached by Telnyx just now, so it was not dialed. It is tried again in a few minutes';

export function isCapacityError(message: string): boolean {
  return /failed 429|channel limit|concurrent call|too many/i.test(message);
}

/** Telnyx unreachable, or failing on its side: the dial may work a little later. */
export function isTransientDialError(message: string): boolean {
  return /Telnyx unreachable|failed 5\d\d\b/i.test(message);
}

/**
 * Telnyx took the dial request but gave no answer in time (our 20 s limit): the call may well be
 * ringing. Never dialed again on a guess; a call that did go out is still recorded from its own
 * signed webhooks (the controller adopts it), and the AI joins it.
 */
export function isAmbiguousDialError(message: string): boolean {
  return /^Telnyx unreachable/i.test(message) && /abort|timeout|timed out/i.test(message);
}

/** Telnyx refuses the dial itself for a number that does not exist (error 10010, D50: no valid LRN); no webhook follows. */
export function isInvalidNumberError(message: string): boolean {
  return /destination number is invalid/i.test(message);
}

@Processor(CALL_QUEUE, { autorun: false })
export class CallWorker extends WorkerHost implements OnApplicationBootstrap {
  private readonly logger = new Logger(CallWorker.name);
  private readonly limits = new Map<string, { value: number; until: number }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<QueueEnv, true>,
    @Inject(forwardRef(() => FollowupService)) private readonly followup: FollowupService,
    private readonly voice: VoiceService,
    private readonly activity: ActivityService,
    private readonly slots: CallSlots,
    private readonly state: LeadStateService,
  ) {
    super();
  }

  onApplicationBootstrap(): void {
    if (!this.config.get('CALL_WORKER_ENABLED', { infer: true })) {
      this.logger.log('Call worker is off on this instance (CALL_WORKER_ENABLED=false)');
      return;
    }
    this.worker.concurrency = this.config.get('CALL_WORKER_CONCURRENCY', { infer: true });
    void this.worker.run().catch((error) => this.logger.error(`Call worker stopped: ${(error as Error).message}`));
    this.logger.log(`Call worker started (concurrency ${this.worker.concurrency})`);
  }

  async process(job: Job<CallJobData>, token?: string): Promise<void> {
    if (job.name !== CallJob.Dial) throw new UnrecoverableError(`Unknown call job "${job.name}"`);
    const { orgId, leadId, sequenceId, callbackAt } = job.data;
    const callback = job.data.source === 'callback';
    const intent: CallIntent = {
      ...(job.data.voicemail && job.data.voicemail !== 'default' ? { voicemail: job.data.voicemail } : {}),
      ...(job.data.context ? { context: job.data.context } : {}),
    };

    const lead = await this.prisma.lead.findUnique({
      where: { id: leadId },
      select: {
        phone: true,
        normalizedPhone: true,
        timezone: true,
        status: true,
        dncStatus: true,
        automationPaused: true,
        needsReview: true,
        reviewReasons: true,
        callbackAt: true,
        textBackAt: true,
        consentStatus: true,
        mergedIntoId: true,
        leadSource: { select: { provider: true, connectionMethod: true } },
      },
    });
    if (!lead) {
      this.logger.log(`Call for lead ${leadId} dropped: the lead is gone`);
      return;
    }
    // An earlier run of this job reached the dial and never came back from it (the server stopped, and
    // BullMQ handed the stalled job out again): the phone may have rung. Not dialed again on a guess.
    if (job.data.dialing) return this.afterUnfinishedDial(job.data);
    // The same gate every sender asks (compliance/outbound-gate.ts), right before the phone rings. A
    // callback the lead asked for is kept for a hot lead, but never gets past an opt-out or the office's
    // consent policy (its imports rule included): a person calls instead (below).
    const { quiet, skipDays, limits, consent } = await this.followup.guardrailsFor(orgId);
    const verdict = outboundGate(
      {
        status: lead.status,
        dncStatus: lead.dncStatus,
        consentStatus: lead.consentStatus,
        automationPaused: lead.automationPaused,
        needsReview: lead.needsReview,
        reviewReasons: lead.reviewReasons,
        mergedIntoId: lead.mergedIntoId ?? null,
        origin: originOf(lead),
        // The number itself may have opted out on another lead's record.
        suppressed: !lead.dncStatus && (await isSuppressed(this.prisma, orgId, lead.normalizedPhone)),
        // The meeting check comes later, with its own wording; a booked status already says it.
        meetingAhead: false,
      },
      { channel: 'voice', purpose: callback ? 'callback' : job.data.source === 'strategy' ? 'strategy' : 'sequence', policy: consent },
    );
    if (!verdict.ok && verdict.action === 'hold') {
      // A callback is for the hour the lead chose: not placed hours later when consent turns up, but handed to a person now.
      if (callback) {
        this.dropped(job.data, `the lead asked for it, but ${verdict.reason.charAt(0).toLowerCase()}${verdict.reason.slice(1)}`);
        await this.followup.flagForPerson(leadId, CALLBACK_NEEDS_CONSENT_REVIEW);
        return;
      }
      await this.followup.holdOnce(orgId, leadId, `Call held — ${verdict.reason}`, 'call_worker', 'voice');
      return this.delay(job, Date.now() + TZ_RECHECK_MS, token);
    }
    if (!verdict.ok) return this.dropped(job.data, `the lead can no longer be called: ${verdict.reason.toLowerCase()}`);
    // Suspended by RealtyVA staff, or its trial ended. A strategy or sequence call waits and goes when that
    // changes (every check below runs again then); a callback was for an hour the lead chose, so it is dropped.
    const onHold = await orgHold(this.prisma, orgId);
    if (onHold) {
      if (callback) {
        // The lead chose the hour, so it is not held for later: said in its history, and a person calls.
        this.dropped(job.data, HOLD_REASON[onHold]);
        await this.followup.flagForPerson(leadId, CALLBACK_NOT_PLACED_REVIEW);
        return;
      }
      this.logger.log(`Call for lead ${leadId} waits: ${HOLD_REASON[onHold]}`);
      await this.followup.holdOnce(orgId, leadId, `Call waits: ${HOLD_REASON[onHold]}`, 'call_worker', 'voice');
      return this.delay(job, Date.now() + SUSPENDED_RECHECK_MS, token);
    }
    // No Telnyx account, no number, or no AI assistant (sender-readiness.ts): the dial would fail and be
    // spent, or ring the lead into silence. A strategy or sequence call waits for the setup; a callback
    // was for an hour the lead chose, so a person is asked to call instead.
    const notReady = (await this.followup.senderReadiness(orgId)).voice;
    if (notReady) {
      if (callback) {
        this.dropped(job.data, notReady.reason);
        await this.followup.flagForPerson(leadId, CALLBACK_NOT_PLACED_REVIEW);
        return;
      }
      await this.followup.holdOnce(orgId, leadId, `Call held — ${notReady.reason}`, 'call_worker', 'voice');
      return this.delay(job, Date.now() + SETUP_RECHECK_MS, token);
    }
    if (callback && lead.callbackAt?.toISOString() !== callbackAt) {
      // Not worth a history line: a moved callback has its own job, and a cleared one its own event.
      this.logger.log(`Callback for lead ${leadId} at ${callbackAt} dropped: it was moved or cleared since`);
      return;
    }
    // The job can run before its time: setting the lead's zone promotes every delayed job they have.
    // The hour the lead asked for is theirs, so it waits for it again.
    const due = callback && callbackAt ? Date.parse(callbackAt) : 0;
    if (due > Date.now()) {
      this.logger.log(`Callback for lead ${leadId} is not due until ${callbackAt}: waiting`);
      return this.delay(job, due, token);
    }
    // Queued by a strategy or sequence the lead has since left (it ended, was stopped or swapped).
    const enrolled = await this.stillEnrolled(job.data, lead.status);
    if (enrolled === 'left') return this.dropped(job.data, `the lead has left the ${job.data.source === 'followup' ? 'sequence' : 'outreach'} that queued it`);
    // Its sequence was switched off: the call waits with the rest of it, and goes once it is on again.
    if (enrolled === 'off') {
      this.logger.log(`Call for lead ${leadId} waits: its sequence is switched off`);
      await this.followup.holdOnce(orgId, leadId, 'Call waits: its follow-up sequence is switched off. It goes out once the sequence is on again', 'call_worker', 'voice');
      return this.delay(job, Date.now() + SEQUENCE_OFF_RECHECK_MS, token);
    }
    if (await hasUpcomingMeeting(this.prisma, orgId, leadId)) return this.dropped(job.data, 'a meeting with the lead is on the calendar');
    // A strategy or sequence call queued before the lead asked to be texted waits for that text; a callback they asked for does not.
    if (!callback && textBackPending(lead)) {
      await this.followup.holdOnce(orgId, leadId, 'Call waits: the text the lead asked for comes first', 'call_worker', 'voice');
      return this.delay(job, textBackRecheckAt(lead), token);
    }
    // A sequence call never rings into a text chat that is going on: the lead texted after the step
    // queued it, so it waits until the chat has been quiet as long as the office set, as the step did.
    if (job.data.source === 'followup' && limits.chatQuietMinutes > 0) {
      const lastText = await this.prisma.message.findFirst({
        where: { leadId, channel: 'sms', direction: 'inbound' },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      });
      const quietAt = (lastText?.createdAt.getTime() ?? 0) + limits.chatQuietMinutes * 60_000;
      if (quietAt > Date.now()) {
        this.logger.log(`Call for lead ${leadId} waits: they are texting with the AI`);
        await this.followup.holdOnce(
          orgId,
          leadId,
          `Call waits: the lead is texting. It goes out once the chat has been quiet for ${limits.chatQuietMinutes} min (set in Contact rules)`,
          'call_worker',
          'voice',
        );
        return this.delay(job, quietAt, token);
      }
    }
    // Never two calls to one person at once: a call to the number (on this lead or another with it)
    // still ringing or live holds this one, whatever queued it (a callback, the strategy, a sequence).
    const sameNumber = lead.normalizedPhone ? { lead: { orgId, normalizedPhone: lead.normalizedPhone } } : { leadId };
    if (await this.liveOn(sameNumber)) {
      this.logger.log(`Call for lead ${leadId} waits: another call to the number is ringing or live`);
      return this.delay(job, Date.now() + LIVE_CALL_WAIT_MS, token);
    }
    if (!callback && limits.redialGapMinutes > 0) {
      // The organization's wait after a decline or a busy line.
      const gapMs = limits.redialGapMinutes * 60_000;
      const last = await this.prisma.call.findFirst({ where: { leadId }, orderBy: { createdAt: 'desc' }, select: { disposition: true, endedAt: true } });
      const declined = last?.disposition === CallDisposition.busy || last?.disposition === CallDisposition.rejected;
      if (declined && last.endedAt && last.endedAt.getTime() + gapMs > Date.now()) {
        this.logger.log(`Call for lead ${leadId} waits: they declined or were busy at ${last.endedAt.toISOString()}`);
        await this.followup.holdOnce(
          orgId,
          leadId,
          `Call waits: the lead declined the last call or was busy, so the next one waits ${limits.redialGapMinutes} min (set in Contact rules)`,
          'call_worker',
          'voice',
        );
        return this.delay(job, last.endedAt.getTime() + gapMs, token);
      }
    }

    // On the LEAD's clock, right before the dial: quiet hours and the legal calling hours of their
    // jurisdiction; a callback they asked for also ignores the organization's days off. A lead whose
    // zone is unknown or ambiguous is never dialed; the job looks again every hour until someone sets it.
    const zone = leadZone(lead);
    const window = nextLeadContactAt(zone, { quiet, skipDays }, new Date(), { callback });
    if (!window.allowedAt) {
      const first = await this.followup.holdOnce(orgId, leadId, `Call held — ${window.reason}`, 'call_worker', 'voice');
      this.logger[first ? 'log' : 'debug'](gateLine(orgId, leadId, zone, window, 'held'));
      return this.delay(job, Date.now() + TZ_RECHECK_MS, token);
    }
    if (window.allowedAt.getTime() > Date.now()) {
      const first = await this.followup.holdOnce(orgId, leadId, `Call waits for the lead's contact window: ${window.reason}`, 'call_worker', 'voice');
      this.logger[first ? 'log' : 'debug'](gateLine(orgId, leadId, zone, window, 'deferred'));
      return this.delay(job, window.allowedAt.getTime(), token);
    }
    this.logger.debug(gateLine(orgId, leadId, zone, window, 'allowed'));

    // The state's cap on calls to one person in 24 hours (Florida, Maryland, Oklahoma), counted over
    // every call to the number, whichever lead it was on and whatever queued it.
    const cap = legalCallCap(zone.jurisdiction);
    if (cap) {
      const recent = await this.prisma.call.findMany({
        where: { ...sameNumber, direction: 'outbound', providerCallId: { not: null }, createdAt: { gte: new Date(Date.now() - cap.hours * 3_600_000) } },
        orderBy: { createdAt: 'desc' },
        take: cap.calls,
        select: { createdAt: true },
      });
      if (recent.length >= cap.calls) {
        const why = `${cap.jurisdiction} allows ${cap.calls} calls in ${cap.hours} hours (${cap.source})`;
        // A callback is for the hour the lead chose: a person calls instead of the AI calling hours later.
        if (callback) {
          this.dropped(job.data, why);
          await this.followup.flagForPerson(leadId, CALLBACK_NOT_PLACED_REVIEW);
          return;
        }
        await this.followup.holdOnce(orgId, leadId, `Call waits: ${why}`, 'call_worker', 'voice');
        return this.delay(job, recent[cap.calls - 1].createdAt.getTime() + cap.hours * 3_600_000 + DIAL_CLOCK_SKEW_MS, token);
      }
    }
    // The one retry after a failed dial: placed only if the first dial did not get through after all
    // (its call recorded since, from its own webhooks).
    if (job.data.firstDialAt && (await this.callSince(leadId, job.data.firstDialAt))) {
      this.logger.log(`Call for lead ${leadId}: the dial at ${job.data.firstDialAt} got through after all; not dialed again`);
      return;
    }

    const slotId = String(job.id);
    if (!(await this.slots.acquire(orgId, slotId, await this.limitFor(orgId)))) {
      return this.delay(job, Date.now() + SLOT_WAIT_MS + Math.floor(Math.random() * SLOT_WAIT_JITTER_MS), token);
    }
    // The live-call check above is a read; another job for the same number may be between its own
    // check and its dial right now. Only the holder of the number's claim dials, and it checks again
    // while holding it: a call another job placed a moment ago is on record by then.
    const number = lead.normalizedPhone ?? leadId;
    if (!(await this.slots.claimNumber(orgId, number, slotId)) || (await this.liveOn(sameNumber))) {
      await this.slots.release(orgId, slotId);
      await this.slots.releaseNumber(orgId, number, slotId);
      this.logger.log(`Call for lead ${leadId} waits: another call to the number is being dialed or is live`);
      return this.delay(job, Date.now() + LIVE_CALL_WAIT_MS, token);
    }
    // The office's calls a day and its gap between touches, both counted for the number over every lead
    // record with it, were checked when the step queued this call. Another record may have queued its own
    // before either rang, and been called since: looked at again here, under the number's claim, so two
    // records never make two calls where the office allows one. Not for the one retry of a call that
    // failed on the carrier's side: that call never reached the lead.
    if (job.data.source === 'followup' && !job.data.providerRetry) {
      const slot = await this.followup.contactSlot(orgId, leadId, 'voice');
      if (slot.at.getTime() > Date.now()) {
        await this.slots.release(orgId, slotId);
        await this.slots.releaseNumber(orgId, number, slotId);
        await this.followup.holdOnce(orgId, leadId, `Call waits: ${slot.reason ?? "the office's limit for this number"}`, 'call_worker', 'voice');
        return this.delay(job, slot.at.getTime(), token);
      }
    }
    // Kept (it lapses after NUMBER_CLAIM_MS) when the phone may be ringing with no record yet.
    let keepNumber = false;
    try {
      await this.dialHeld(job, token, { orgId, leadId, sequenceId, callback, intent, phone: lead.phone ?? '', slotId }, () => (keepNumber = true));
    } finally {
      if (!keepNumber) await this.slots.releaseNumber(orgId, number, slotId).catch((error) => this.logger.warn(`Releasing the dial claim for lead ${leadId}: ${(error as Error).message}`));
    }
  }

  /** The dial itself, under the org's call slot and the number's claim (process). */
  private async dialHeld(
    job: Job<CallJobData>,
    token: string | undefined,
    d: { orgId: string; leadId: string; sequenceId?: string; callback: boolean; intent: CallIntent; phone: string; slotId: string },
    unrecorded: () => void,
  ): Promise<void> {
    const { orgId, leadId, sequenceId, callback, intent, slotId } = d;

    // Marked on the job (Redis) before the dial: a run that never comes back from placeCall leaves it
    // set, and the job's next run knows the phone may be ringing. A failure to mark fails the job
    // before anything was dialed, which is safe to retry.
    const dialAt = new Date().toISOString();
    await job.updateData({ ...job.data, dialing: dialAt });
    let call: { call_control_id?: string };
    try {
      // `dial` marks the call as one this worker placed: a signed webhook of it can make its record
      // if this server stops before startCall does (TelnyxWebhookController.adopt).
      call = await this.voice.placeCall(orgId, d.phone, { leadId, orgId, ...(sequenceId ? { sequenceId } : {}), ...intent, dial: String(job.id) });
    } catch (error) {
      await this.slots.release(orgId, slotId);
      const message = (error as Error).message;
      if (isAmbiguousDialError(message)) {
        unrecorded();
        this.dropped(job.data, `Telnyx did not answer the dial in time, so whether the phone rang is not known; it is not dialed again (${message})`);
        if (callback) await this.followup.flagForPerson(leadId, CALLBACK_NOT_PLACED_REVIEW);
        return;
      }
      // Telnyx answered with a refusal, or the request never left us: nothing is in doubt any more.
      await job.updateData({ ...job.data, dialing: undefined });
      // Suspended between the check above and the dial: nothing went out, so it simply waits.
      if (error instanceof OrganizationOnHoldError) return this.delay(job, Date.now() + SUSPENDED_RECHECK_MS, token);
      // Telnyx refused the office's key (voice.service flagged it): nothing was dialed. The call waits;
      // its next run is held by the sender check until the key works again, so no step is used up.
      if (isTelnyxKeyRejected(error)) {
        this.logger.warn(`Telnyx refused the key of org ${orgId}; call for lead ${leadId} waits: ${message}`);
        return this.delay(job, Date.now() + SETUP_RECHECK_MS, token);
      }
      if (isCapacityError(message)) {
        this.logger.warn(`Telnyx is at capacity for org ${orgId}; call for lead ${leadId} waits: ${message}`);
        await this.followup.holdOnce(orgId, leadId, TELNYX_BUSY_HOLD, 'call_worker', 'voice');
        return this.delay(job, Date.now() + SLOT_WAIT_MS * 6, token);
      }
      if (message.startsWith(WEBHOOK_UNREACHABLE)) {
        this.logger.warn(`Call for lead ${leadId} waits ${WEBHOOK_WAIT_MS / 60_000} min, not dialed: ${message}`);
        await this.followup.holdOnce(orgId, leadId, WEBHOOK_DOWN_HOLD, 'call_worker', 'voice');
        return this.delay(job, Date.now() + WEBHOOK_WAIT_MS, token);
      }
      if (isTransientDialError(message) && !job.data.dialRetried) {
        this.logger.warn(`Dial for lead ${leadId} failed on Telnyx's side; one retry in ${DIAL_RETRY_MS / 60_000} min: ${message}`);
        await this.followup.holdOnce(orgId, leadId, `Call waits: Telnyx could not place it just now. It is tried once more in ${DIAL_RETRY_MS / 60_000} min`, 'call_worker', 'voice');
        await job.updateData({ ...job.data, dialing: undefined, dialRetried: true, firstDialAt: dialAt });
        return this.delay(job, Date.now() + DIAL_RETRY_MS, token);
      }
      // Refused before dialing (destinations.ts): a junk number is the lead's, as is one Telnyx says does not exist.
      const refused = error instanceof NumberNotAllowedError ? error : null;
      const invalid = isInvalidNumberError(message) || Boolean(refused?.junk);
      await this.activity.recordCallFailed(orgId, leadId, message, invalid ? CallDisposition.invalid_number : CallDisposition.failed);
      if (invalid) await this.activity.markInvalid(leadId, refused ? `Invalid number: ${message}` : 'Invalid number (Telnyx D50: the number does not exist)');
      // No hang-up follows a call that was never placed, so the callback's own retry never runs:
      // the lead asked to be called, and a person is told instead of the request going quiet.
      else if (callback) await this.followup.flagForPerson(leadId, CALLBACK_NOT_PLACED_REVIEW);
      return;
    }

    // The lead's phone is ringing from here on, so nothing below may fail the
    // job: a retry would dial them a second time, and the first call, with no
    // record, would never get the AI and play them silence. The record (which
    // lets the AI join) comes first; the slot bookkeeping after it only logs.
    try {
      await this.activity.startCall(orgId, leadId, call.call_control_id, intent);
    } catch (error) {
      unrecorded();
      this.logger.error(`Call ${call.call_control_id ?? '(no id)'} to lead ${leadId} was placed but not fully recorded: ${(error as Error).message}`);
    }
    try {
      if (call.call_control_id) await this.slots.rename(orgId, slotId, call.call_control_id);
      else await this.slots.release(orgId, slotId);
    } catch (error) {
      // The slot then lapses on its own expiry: at worst it holds one place a little longer.
      this.logger.warn(`Slot bookkeeping for the call to lead ${leadId} failed: ${(error as Error).message}`);
    }
  }

  /**
   * A strategy call needs the lead still in the strategy; a sequence call, the very enrolment that
   * queued it still active (by its id; a job from before ids were carried, any active enrolment of
   * that sequence), and waits ('off') while the sequence is switched off. A callback has its own check.
   */
  private async stillEnrolled(data: CallJobData, status: LeadStatus): Promise<'yes' | 'left' | 'off'> {
    if (data.source === 'strategy') return IN_STRATEGY_STATUSES.includes(status) ? 'yes' : 'left';
    if (data.source !== 'followup' || !data.sequenceId) return 'yes';
    const enrolment = await this.prisma.sequenceEnrollment.findFirst({
      where: { leadId: data.leadId, sequenceId: data.sequenceId, status: EnrollmentStatus.active, ...(data.enrollmentId ? { id: data.enrollmentId } : {}) },
      select: { currentStep: true, sequence: { select: { status: true, steps: true } } },
    });
    if (!enrolment) return 'left';
    // The enrolment went on past the step after this call (it waited longer than the runner holds for
    // a queued call): a later step has gone out or queued its own call, so this one would ring out of order.
    // The step's place now, found by its id: steps saved meanwhile renumber the enrolment (a step added
    // in front of it moves it down), and the number the job was queued with would read as gone past.
    const at = data.stepId ? stepsOf(enrolment.sequence).findIndex((s) => s.id === data.stepId) : -1;
    const place = at >= 0 ? at + 1 : data.step;
    if (data.enrollmentId && place && enrolment.currentStep > place + 1) return 'left';
    return enrolment.sequence.status === SequenceStatus.inactive ? 'off' : 'yes';
  }

  /** A call to the number still ringing or live (one older than LIVE_CALL_MAX_AGE_MS is taken as stale). */
  private async liveOn(sameNumber: Prisma.CallWhereInput): Promise<boolean> {
    const live = await this.prisma.call.count({
      where: { ...sameNumber, status: { in: [CallStatus.ringing, CallStatus.in_progress] }, createdAt: { gte: new Date(Date.now() - LIVE_CALL_MAX_AGE_MS) } },
    });
    return live > 0;
  }

  /** A call to the lead on record since `iso` (less the clock skew): one placed, or adopted from its webhooks. */
  private async callSince(leadId: string, iso: string): Promise<boolean> {
    const found = await this.prisma.call.findFirst({ where: { leadId, createdAt: { gte: new Date(Date.parse(iso) - DIAL_CLOCK_SKEW_MS) } }, select: { id: true } });
    return found !== null;
  }

  /**
   * The job's earlier run reached the dial (job.data.dialing) and never handled Telnyx's answer. A call
   * on record since then (startCall ran, or its webhooks were adopted) means it went out: done. With
   * none, nobody can tell whether the phone rang, so it is not dialed again: logged, and for a
   * callback the lead asked for, a person is asked to call.
   */
  private async afterUnfinishedDial(data: CallJobData): Promise<void> {
    if (await this.callSince(data.leadId, data.dialing!)) {
      this.logger.log(`Call for lead ${data.leadId}: the dial at ${data.dialing} was cut off but the call is on record; not dialed again`);
      return;
    }
    this.dropped(data, 'the server stopped while this call was being dialed, so whether the phone rang is not known; it is not dialed again');
    if (data.source === 'callback') await this.followup.flagForPerson(data.leadId, CALLBACK_NOT_PLACED_REVIEW);
  }

  /**
   * A queued call that will not be placed. Logged in the lead's history (call_dropped) as well as the
   * server log, so "the AI was going to call and didn't" always has a reason a person can read.
   */
  private dropped(data: CallJobData, why: string): void {
    this.logger.log(`Call for lead ${data.leadId} dropped: ${why}`);
    this.state.quietly({
      orgId: data.orgId,
      leadId: data.leadId,
      type: 'call_dropped',
      source: 'call_worker',
      channel: 'voice',
      reason: `Call not placed: ${why}`.slice(0, 500),
      payload: {
        purpose: data.source,
        ...(data.sequenceId ? { sequenceId: data.sequenceId } : {}),
        ...(data.enrollmentId ? { enrollmentId: data.enrollmentId } : {}),
        ...(data.step ? { step: data.step } : {}),
      },
    });
  }

  private async delay(job: Job<CallJobData>, until: number, token?: string): Promise<never> {
    await job.moveToDelayed(until, token);
    throw new DelayedError();
  }

  private async limitFor(orgId: string): Promise<number> {
    const cached = this.limits.get(orgId);
    if (cached && cached.until > Date.now()) return cached.value;
    const settings = await this.prisma.organizationSetting.findUnique({ where: { orgId }, select: { maxConcurrentCalls: true } });
    const value = settings?.maxConcurrentCalls ?? DEFAULT_CALL_LIMIT;
    this.limits.set(orgId, { value, until: Date.now() + LIMIT_CACHE_MS });
    return value;
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<CallJobData> | undefined, error: Error): void {
    if (!job || error instanceof DelayedError) return;
    this.logger.error(`Call job ${job.id} for lead ${job.data.leadId} failed on attempt ${job.attemptsMade}: ${error.message}`);
    // Out of tries (or refused outright): the call will not be placed. Said in the lead's history, and
    // a callback the lead asked for goes to a person rather than lapsing.
    const final = error instanceof UnrecoverableError || job.attemptsMade >= (job.opts.attempts ?? 1);
    if (!final || job.name !== CallJob.Dial) return;
    this.dropped(job.data, `the call job kept failing (${error.message})`);
    if (job.data.source === 'callback') {
      void this.followup.flagForPerson(job.data.leadId, CALLBACK_NOT_PLACED_REVIEW).catch((e) => this.logger.error(`flag callback ${job.data.leadId}: ${(e as Error).message}`));
    }
  }

  @OnWorkerEvent('error')
  onError(error: Error): void {
    this.logger.error(`Call worker error: ${error.message}`);
  }
}
