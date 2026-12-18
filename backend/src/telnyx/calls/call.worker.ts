import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, forwardRef, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CallDisposition, CallStatus, EnrollmentStatus, LeadStatus, SequenceStatus } from '@prisma/client';
import { DelayedError, UnrecoverableError, type Job } from 'bullmq';
import { PrismaService } from '@/common/prisma/prisma.service';
import type { QueueEnv } from '@/common/utils/interface';
import { OrganizationSuspendedError, isOrgSuspended } from '@/common/utils/org-suspension';
import { leadZone } from '@/common/utils/lead-timezone';
import { TZ_RECHECK_MS, gateLine, nextLeadContactAt } from '@/common/utils/quiet-hours';
import { FollowupService } from '@/followup/followup.service';
import { isSuppressed } from '@/lead/contact-suppression';
import { IN_STRATEGY_STATUSES, OUTCOME_STATUSES, textBackPending, textBackRecheckAt } from '@/lead/lead-status';
import { hasUpcomingMeeting } from '@/lead/upcoming-meeting';
import { CALL_QUEUE, CallJob } from '@/queue/queue.constants';
import { ActivityService } from '../activity.service';
import { NumberNotAllowedError } from '../destinations';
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

/** A callback the lead asked for is kept even after a hot result: the AI promised it. */
const CALLBACK_BLOCKED = OUTCOME_STATUSES.filter((s) => s !== LeadStatus.interested && s !== LeadStatus.appointment_requested);

export function isCapacityError(message: string): boolean {
  return /failed 429|channel limit|concurrent call|too many/i.test(message);
}

/** Telnyx unreachable, or failing on its side: the dial may work a little later. */
export function isTransientDialError(message: string): boolean {
  return /Telnyx unreachable|failed 5\d\d\b/i.test(message);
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
      select: { phone: true, normalizedPhone: true, timezone: true, status: true, dncStatus: true, automationPaused: true, callbackAt: true, textBackAt: true },
    });
    // The number itself may have opted out on another lead's record.
    const optedOut = Boolean(lead && !lead.dncStatus && (await isSuppressed(this.prisma, orgId, lead.normalizedPhone)));
    if (!lead || lead.dncStatus || optedOut || lead.automationPaused || (callback ? CALLBACK_BLOCKED : OUTCOME_STATUSES).includes(lead.status)) {
      this.logger.log(`Call for lead ${leadId} dropped: the lead can no longer be called`);
      return;
    }
    // Suspended by RealtyVA staff. A strategy or sequence call waits and goes when the organization is
    // reactivated (every check below runs again then); a callback was for an hour the lead chose, so it is dropped.
    if (await isOrgSuspended(this.prisma, orgId)) {
      if (callback) {
        this.logger.log(`Callback for lead ${leadId} dropped: the organization is suspended`);
        return;
      }
      this.logger.log(`Call for lead ${leadId} waits: the organization is suspended`);
      return this.delay(job, Date.now() + SUSPENDED_RECHECK_MS, token);
    }
    if (callback && lead.callbackAt?.toISOString() !== callbackAt) {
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
    if (enrolled === 'left') {
      this.logger.log(`Call for lead ${leadId} dropped: the lead has left the ${job.data.source ?? 'journey'} that queued it`);
      return;
    }
    // Its sequence was switched off: the call waits with the rest of it, and goes once it is on again.
    if (enrolled === 'off') {
      this.logger.log(`Call for lead ${leadId} waits: its sequence is switched off`);
      return this.delay(job, Date.now() + SEQUENCE_OFF_RECHECK_MS, token);
    }
    if (await hasUpcomingMeeting(this.prisma, orgId, leadId)) {
      this.logger.log(`Call for lead ${leadId} dropped: a meeting with the lead is on the calendar`);
      return;
    }
    // A strategy or sequence call queued before the lead asked to be texted waits for that text; a callback they asked for does not.
    if (!callback && textBackPending(lead)) return this.delay(job, textBackRecheckAt(lead), token);
    const { quiet, skipDays, limits } = await this.followup.guardrailsFor(orgId);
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
        return this.delay(job, quietAt, token);
      }
    }
    if (callback) {
      const live = await this.prisma.call.count({
        where: { leadId, status: { in: [CallStatus.ringing, CallStatus.in_progress] }, createdAt: { gte: new Date(Date.now() - LIVE_CALL_MAX_AGE_MS) } },
      });
      if (live > 0) return this.delay(job, Date.now() + LIVE_CALL_WAIT_MS, token);
    } else if (limits.redialGapMinutes > 0) {
      // The organization's wait after a decline or a busy line.
      const gapMs = limits.redialGapMinutes * 60_000;
      const last = await this.prisma.call.findFirst({ where: { leadId }, orderBy: { createdAt: 'desc' }, select: { disposition: true, endedAt: true } });
      const declined = last?.disposition === CallDisposition.busy || last?.disposition === CallDisposition.rejected;
      if (declined && last.endedAt && last.endedAt.getTime() + gapMs > Date.now()) {
        this.logger.log(`Call for lead ${leadId} waits: they declined or were busy at ${last.endedAt.toISOString()}`);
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

    const slotId = String(job.id);
    if (!(await this.slots.acquire(orgId, slotId, await this.limitFor(orgId)))) {
      return this.delay(job, Date.now() + SLOT_WAIT_MS + Math.floor(Math.random() * SLOT_WAIT_JITTER_MS), token);
    }

    let call: { call_control_id?: string };
    try {
      call = await this.voice.placeCall(orgId, lead.phone ?? '', { leadId, orgId, ...(sequenceId ? { sequenceId } : {}), ...intent });
    } catch (error) {
      await this.slots.release(orgId, slotId);
      const message = (error as Error).message;
      // Suspended between the check above and the dial: nothing went out, so it simply waits.
      if (error instanceof OrganizationSuspendedError) return this.delay(job, Date.now() + SUSPENDED_RECHECK_MS, token);
      if (isCapacityError(message)) {
        this.logger.warn(`Telnyx is at capacity for org ${orgId}; call for lead ${leadId} waits: ${message}`);
        return this.delay(job, Date.now() + SLOT_WAIT_MS * 6, token);
      }
      if (message.startsWith(WEBHOOK_UNREACHABLE)) {
        this.logger.warn(`Call for lead ${leadId} waits ${WEBHOOK_WAIT_MS / 60_000} min, not dialed: ${message}`);
        return this.delay(job, Date.now() + WEBHOOK_WAIT_MS, token);
      }
      if (isTransientDialError(message) && !job.data.dialRetried) {
        this.logger.warn(`Dial for lead ${leadId} failed on Telnyx's side; one retry in ${DIAL_RETRY_MS / 60_000} min: ${message}`);
        await job.updateData({ ...job.data, dialRetried: true });
        return this.delay(job, Date.now() + DIAL_RETRY_MS, token);
      }
      // Refused before dialing (destinations.ts): a junk number is the lead's, as is one Telnyx says does not exist.
      const refused = error instanceof NumberNotAllowedError ? error : null;
      const invalid = isInvalidNumberError(message) || Boolean(refused?.junk);
      await this.activity.recordCallFailed(orgId, leadId, message, invalid ? CallDisposition.invalid_number : CallDisposition.failed);
      if (invalid) await this.activity.markInvalid(leadId, refused ? `Invalid number: ${message}` : 'Invalid number (Telnyx D50: the number does not exist)');
      return;
    }

    // The lead's phone is ringing from here on, so nothing below may fail the
    // job: a retry would dial them a second time, and the first call, with no
    // record, would never get the AI and play them silence. The record (which
    // lets the AI join) comes first; the slot bookkeeping after it only logs.
    try {
      await this.activity.startCall(orgId, leadId, call.call_control_id, intent);
    } catch (error) {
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
   * A strategy call needs the lead still in the strategy; a sequence call, its enrolment still active,
   * and waits ('off') while the sequence is switched off. A callback has its own check.
   */
  private async stillEnrolled(data: CallJobData, status: LeadStatus): Promise<'yes' | 'left' | 'off'> {
    if (data.source === 'strategy') return IN_STRATEGY_STATUSES.includes(status) ? 'yes' : 'left';
    if (data.source !== 'followup' || !data.sequenceId) return 'yes';
    const enrolment = await this.prisma.sequenceEnrollment.findFirst({
      where: { leadId: data.leadId, sequenceId: data.sequenceId, status: EnrollmentStatus.active },
      select: { sequence: { select: { status: true } } },
    });
    if (!enrolment) return 'left';
    return enrolment.sequence.status === SequenceStatus.inactive ? 'off' : 'yes';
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
  }

  @OnWorkerEvent('error')
  onError(error: Error): void {
    this.logger.error(`Call worker error: ${error.message}`);
  }
}
