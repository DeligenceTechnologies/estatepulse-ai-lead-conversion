import { Inject, Injectable, Logger, OnModuleDestroy, forwardRef } from '@nestjs/common';
import { CallDisposition, CallStatus, ConsentStatus, FollowUpReason, LeadStatus, type LeadTemperature, type Prisma, type SequenceTrigger } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import { leadZone } from '@/common/utils/lead-timezone';
import { TZ_HOLD_MAX_MS, TZ_RECHECK_MS, ZONE_HELD_REVIEW, gateLine, nextLeadContactAt, quietHoursOf, type QuietHours } from '@/common/utils/quiet-hours';
import { CALLBACK_UNSCHEDULED_REVIEW, FollowupService, NO_SEQUENCE_REVIEW } from '@/followup/followup.service';
import { skipDaysOf, unfillablePlaceholders, unfillableSkipReason, unmetCondition } from '@/followup/journey';
import { consentPolicyOf, consentRequired } from '@/compliance/outbound-gate';
import { leadOrigin } from '@/compliance/consent-standing';
import { CASL_CONSENT_REVIEW, CONSENT_POLICY_REVIEW, CONSENT_WITHDRAWN, mayContact } from '@/lead/consent';
import { smsConsentFor } from '@/lead/consent-records';
import { LeadStateService, type Actor } from '@/lead/lead-state.service';
import { INACTIVE_STATUSES, IN_STRATEGY_STATUSES, OUTCOME_STATUSES, callbackPending, textBackPending, textBackRecheckAt } from '@/lead/lead-status';
import { hasUpcomingMeeting } from '@/lead/upcoming-meeting';
import { ActivityService } from './activity.service';
import { OptOutService } from './opt-out.service';
import { countryHeldReview, isJunkRefusal, orgCountryRefusal, orgDestinationRefusal, type Refusal } from './destinations';
import { OptedOutError, SMS_RETRY_DELAYS_MS, SmsService, isTransientSmsError } from './sms.service';
import { StrategyStoreService, offsetMs, stepOffsets, type StrategyStep } from './strategy-store.service';
import { CallQueue } from './calls/call.queue';
import { CONVERSATION_MIN_SECS } from './calls/call.types';
import { SmsConversationService } from './sms/sms-conversation.service';
import { TelnyxCredentialsService } from './telnyx-credentials.service';
import { NO_NUMBER_HOLD, senderReadiness, type SenderBlock } from './sender-readiness';
import { fillTemplate } from './template';
import { reviewHolds } from '../lead/review-hold';
import { SlackAlerts } from '@/slack/alerts/slack-alerts.service';


const FINALIZE_AFTER_MS = 90_000;
/** A step held behind an open call looks again this often, and goes ahead anyway after the longest hold. */
const CALL_HOLD_RECHECK_MS = 30_000;
const CALL_HOLD_MAX_MS = 30 * 60_000;
/** How long the strategy waits for a conversation to be scored before closing on its own. */
const SCORING_WAIT_MS = 10 * 60_000;

/** However short a call step's wait, a text chat must have been quiet this long before the call. */
const MIN_CHAT_QUIET_MS = 2 * 60_000;

/** The longest wait one timer can hold (~24.8 days); a longer one is taken in pieces. */
const MAX_TIMER_MS = 2_147_483_647;
/** A step that throws is tried again after this, doubling each time up to the cap; past the last try the lead is parked. */
export const STEP_RETRY_BASE_MS = 10_000;
export const STEP_RETRY_MAX_MS = 5 * 60_000;
export const MAX_STEP_FAILURES = 5;
/** The review flag on a lead whose strategy was parked because a step kept failing. */
export const STEP_FAILED_REVIEW = 'Outreach stopped: a strategy step kept failing';
export { ZONE_HELD_REVIEW } from '@/common/utils/quiet-hours';

/** While the organization has nothing to send from, a step looks again this often. */
export const SENDER_RECHECK_MS = 60_000;
/** How often a step held only by test mode (CONTACT_ONLY_NUMBERS) looks again. */
const TEST_ONLY_RECHECK_MS = 60 * 60_000;
/** Shown on the lead while its outreach waits for the organization's setup, in the owner's words. */
export const NO_SENDER_HOLD = NO_NUMBER_HOLD;

const OPEN_CALL: CallStatus[] = [CallStatus.queued, CallStatus.ringing, CallStatus.in_progress];

/**
 * Which steps are still to run after a restart, and when the first of them is
 * due. The steps the strategy logged as run (sent, skipped or failed) are
 * matched by id; a lead from before that log existed is matched against the
 * calls and texts on record instead.
 */
export function remainingSteps(
  steps: StrategyStep[],
  done: { stepIds: ReadonlySet<string>; calls: number; texts: number },
  enrolledAt: number,
): { remaining: StrategyStep[]; dueAt: number } {
  const offsets = stepOffsets(steps);
  let calls = done.calls;
  let texts = done.texts;
  const byId = done.stepIds.size > 0;
  let firstIndex = -1;
  const remaining = steps.filter((s, i) => {
    let left: boolean;
    if (byId) left = !done.stepIds.has(s.id);
    else if (s.channel === 'voice') {
      left = calls === 0;
      if (!left) calls -= 1;
    } else {
      left = texts === 0;
      if (!left) texts -= 1;
    }
    if (left && firstIndex < 0) firstIndex = i;
    return left;
  });
  return { remaining, dueAt: enrolledAt + (firstIndex < 0 ? 0 : offsets[firstIndex]) };
}

/**
 * The events that show a lead has left the strategy: it was stopped, or moved to a status outside it
 * (follow-up, an outcome). A lead with one of these that is engaged again replied or talked later.
 */
export const LEFT_STRATEGY = {
  OR: [{ type: 'strategy_stopped' }, { type: 'status_changed', toStatus: { notIn: IN_STRATEGY_STATUSES } }],
} satisfies Prisma.LeadEventWhereInput;

/** What the calls this strategy placed say about the next step. */
export interface CallState {
  /** Queued, ringing or live. */
  open: boolean;
  /** The latest call was a conversation. */
  talked: boolean;
  /** That conversation has been scored. */
  scored: boolean;
  /** How the latest call that has ended went; null before any has. */
  lastCall: CallDisposition | null;
  /** When the latest call ended; null while none has. */
  endedAt: number | null;
}

interface Guardrails {
  respectQuietHours?: boolean;
  quietHours?: QuietHours;
  skipDays?: unknown;
  /** The office's consent policy (ConsentPolicy); read with consentPolicyOf. */
  consent?: unknown;
}

interface Enrollment {
  orgId: string;
  leadId: string;
  /** When the lead was claimed (first_contact_at): calls placed since then are this strategy's. */
  startedAt: number;
  voiceAttempts: number;
  timers: NodeJS.Timeout[];
  stopped: boolean;
  total: number;
  /** Steps not run yet, in order; each one is scheduled only once the one before it has run. */
  queue: StrategyStep[];
  /** Holds already logged, by step and reason, so a step re-checked every 30 s logs its hold once. */
  held: Set<string>;
  /** When this lead's step was first held for a missing zone; cleared once the gate lets it through. Starts again after a restart. */
  zoneHeldSince?: number;
  /** The step run last was skipped, so a condition on the next one has nothing to check. */
  previousSkipped: boolean;
  /** Steps whose text or call has gone out (or was being sent): a retry after an error never sends one twice. */
  sent: Set<string>;
  /** Times each step's text was tried again after a failure that may pass (SMS_RETRY_DELAYS_MS). */
  smsRetries: Map<string, number>;
  /** Errors in a row; reset once a run gets through. */
  failures: number;
}

/**
 * Runs the outreach strategy for each new lead: the configured SMS and AI call
 * steps one after another, each waiting its own time after the step before,
 * held back during quiet hours, while a call is open and while the lead is
 * texting with the AI, and stopped the moment the lead books, opts out,
 * withdraws consent or reaches any outcome. A lead who withdrew consent is
 * never started. Enrolment is claimed in the database (first_contact_at),
 * so only one instance ever runs a lead; in-flight leads are resumed after a
 * restart by LeadWatcherService.
 */
/**
 * Why the new-lead outreach is over for this lead, in the words its history shows; null while it
 * goes on. Each of these stops the steps that are left, so each is said: a step that never went
 * out must never be a mystery to the office.
 */
export function endedWhy(lead: { dncStatus: boolean; automationPaused: boolean; needsReview?: boolean | null; reviewReasons?: readonly string[] | null; status: LeadStatus }): string | null {
  if (lead.dncStatus) return 'The lead is on do-not-contact, so the steps left were not sent';
  if (lead.automationPaused) return 'Outreach is paused for this lead, so the steps left were not sent';
  if (reviewHolds(lead)) return 'The lead is waiting in Needs review, so the steps left were not sent. Outreach starts again once it is approved';
  if (OUTCOME_STATUSES.includes(lead.status) || !IN_STRATEGY_STATUSES.includes(lead.status)) {
    return `The lead's status is now ${lead.status.replace(/_/g, ' ')}, so the steps left were not sent`;
  }
  return null;
}

@Injectable()
export class EngineService implements OnModuleDestroy {
  private readonly logger = new Logger('Engine');
  private readonly active = new Map<string, Enrollment>();
  /** Claimed or being resumed, strategy not loaded yet: counted as running, so nothing starts it twice. */
  private readonly starting = new Set<string>();
  /** Organizations already logged as unable to send, so the wait is said once and not on every poll. */
  private readonly waitingForSender = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly strategies: StrategyStoreService,
    private readonly sms: SmsService,
    private readonly calls: CallQueue,
    private readonly activity: ActivityService,
    @Inject(forwardRef(() => FollowupService)) private readonly followup: FollowupService,
    private readonly state: LeadStateService,
    private readonly conversations: SmsConversationService,
    private readonly optOuts: OptOutService,
    private readonly creds: TelnyxCredentialsService,
    private readonly slack: SlackAlerts,
  ) {}

  /**
   * Whether the organization can reach a lead at all: a Telnyx key and a number
   * to call and text from, and for a call an AI assistant (sender-readiness.ts).
   * Without them every step would fail the same way, and that is the
   * organization's setup, not something the lead did: outreach waits instead of
   * spending the lead's steps. An account row that cannot be read counts as
   * able, so a database blip goes down the usual retry path rather than holding
   * every lead. Without `channel`, the text side: whether anything can go out.
   */
  async canReachLeads(orgId: string, channel: 'sms' | 'voice' = 'sms'): Promise<boolean> {
    return (await this.senderBlock(orgId, channel)) === null;
  }

  /** Why a step on `channel` cannot go out now (on hold, no account, no number, no assistant for a call); null when it can. */
  async senderBlock(orgId: string, channel: 'sms' | 'voice'): Promise<SenderBlock | null> {
    const block = (await senderReadiness(this.prisma, this.creds, orgId))[channel];
    const key = `${orgId}:${channel}`;
    if (!block) this.waitingForSender.delete(key);
    else if (!this.waitingForSender.has(key)) {
      this.waitingForSender.add(key);
      this.logger.warn(`org ${orgId}: ${channel === 'voice' ? 'calls' : 'outreach'} wait: ${block.reason}`);
    }
    return block;
  }

  onModuleDestroy(): void {
    for (const enrollment of this.active.values()) this.halt(enrollment);
    this.active.clear();
  }

  async enroll(orgId: string, leadId: string): Promise<void> {
    if (this.isRunning(leadId)) return;
    const lead = await this.prisma.lead.findFirst({ where: { id: leadId, orgId } });
    // A lead who withdrew consent is never started.
    if (!lead || lead.dncStatus || lead.automationPaused || reviewHolds(lead) || !mayContact(lead)) return;
    // Not claimed and not moved to "contacting": nobody has been contacted. The
    // watcher offers the lead again on every poll, so it starts by itself once a
    // number is connected.
    if (!(await this.canReachLeads(orgId))) return;
    // A number in a country the office does not contact is held for review before anything is claimed, so
    // the lead never shows as being contacted when nothing will go out. Junk numbers (premium-rate, no
    // country) still go the first step's way, which marks them invalid.
    if (await this.heldForCountry(orgId, lead)) return;
    const claimedAt = new Date();
    this.starting.add(leadId);
    try {
      // The claim and the status move commit together, so a failed status update never leaves a claimed lead stuck in `new`.
      const claimed = await this.prisma.$transaction(async (tx) => {
        const claim = await tx.lead.updateMany({ where: { id: leadId, firstContactAt: null }, data: { firstContactAt: claimedAt } });
        if (claim.count === 0) return false;
        await this.state.move(leadId, LeadStatus.contacting, { source: 'strategy', reason: 'Outreach strategy started' }, tx);
        return true;
      });
      if (!claimed) return;

      // Should this fail, the lead stays claimed and not running: the watcher resumes it.
      const [strategy, office] = await Promise.all([this.strategies.getStrategy(orgId), this.office(orgId)]);
      const enrollment: Enrollment = {
        orgId,
        leadId,
        startedAt: claimedAt.getTime(),
        voiceAttempts: 0,
        timers: [],
        stopped: false,
        total: strategy.steps.length,
        queue: [...strategy.steps],
        held: new Set(),
        previousSkipped: false,
        sent: new Set(),
        smsRetries: new Map(),
        failures: 0,
      };
      this.active.set(leadId, enrollment);
      this.logger.log(`enrolled lead ${leadId} into "${strategy.name}" — ${strategy.steps.length} steps`);
      const first = enrollment.queue[0];
      this.next(enrollment, first ? claimedAt.getTime() + offsetMs(first.after) : Date.now(), office, strategy.guardrails as Guardrails);
    } finally {
      this.starting.delete(leadId);
    }
  }

  /** Why the AI would not start on this number: it is in a country the office does not contact. Null when it would. */
  countryRefusal(orgId: string, phone: string): Promise<Refusal | null> {
    return orgCountryRefusal(this.prisma, orgId, phone);
  }

  /**
   * True when the lead's number is in a country the office does not contact. The lead stays "new" and
   * unclaimed, paused and flagged for review with the reason, which the watcher leaves alone. Approving it
   * once the country is added lets the watcher start it; approved before, it stays paused until resumed.
   */
  private async heldForCountry(orgId: string, lead: { id: string; phone: string | null; reviewReasons: string[] }): Promise<boolean> {
    if (!lead.phone) return false;
    const refused = await orgCountryRefusal(this.prisma, orgId, lead.phone);
    if (!refused) return false;
    const review = countryHeldReview(refused);
    // Only while nobody has claimed it: a lead claimed meanwhile belongs to the strategy, which checks again at each step.
    const held = await this.prisma.lead.updateMany({
      where: { id: lead.id, orgId, firstContactAt: null, status: LeadStatus.new },
      data: { automationPaused: true, needsReview: true, ...(lead.reviewReasons.includes(review) ? {} : { reviewReasons: { push: review } }) },
    });
    if (held.count > 0) {
      this.state.quietly({ orgId, leadId: lead.id, type: 'contact_held', source: 'strategy', reason: refused.reason });
      this.logger.log(`lead ${lead.id} not started: its number is in a country the office does not contact; held for review`);
    }
    return true;
  }

  /**
   * Picks up a lead whose strategy is not running here (after a restart, or a
   * claim whose start failed), skipping the steps already taken.
   */
  async resume(orgId: string, leadId: string): Promise<boolean> {
    if (this.isRunning(leadId)) return false;
    this.starting.add(leadId);
    try {
      return await this.resumeClaimed(orgId, leadId);
    } finally {
      this.starting.delete(leadId);
    }
  }

  private async resumeClaimed(orgId: string, leadId: string): Promise<boolean> {
    const lead = await this.prisma.lead.findFirst({
      where: { id: leadId, orgId },
      select: { firstContactAt: true, status: true, dncStatus: true, automationPaused: true, needsReview: true, reviewReasons: true, callbackAt: true, consentStatus: true },
    });
    if (!lead?.firstContactAt || lead.dncStatus || lead.automationPaused || reviewHolds(lead) || !mayContact(lead) || !IN_STRATEGY_STATUSES.includes(lead.status)) return false;
    if (callbackPending(lead)) return false;

    const since = lead.firstContactAt;
    if (await this.leftStrategy(leadId, since)) return false;
    const [calls, texts, logged, strategy, office] = await Promise.all([
      this.prisma.call.count({ where: { orgId, leadId, createdAt: { gte: since } } }),
      // The fallback for leads from before the step log; it cannot tell the AI's chat replies from our steps.
      this.prisma.message.count({ where: { orgId, leadId, direction: 'outbound', channel: 'sms', createdAt: { gte: since } } }),
      this.prisma.leadEvent.findMany({
        where: { leadId, source: 'strategy', type: { in: ['step_sent', 'step_skipped', 'step_failed'] }, createdAt: { gte: since } },
        orderBy: { createdAt: 'asc' },
        select: { type: true, payload: true },
      }),
      this.strategies.getStrategy(orgId),
      this.office(orgId),
    ]);
    const stepIds = new Set(logged.map((e) => (e.payload as { stepId?: string } | null)?.stepId).filter((id): id is string => !!id));
    const { remaining, dueAt } = remainingSteps(strategy.steps, { stepIds, calls, texts }, since.getTime());
    const enrollment: Enrollment = {
      orgId,
      leadId,
      startedAt: since.getTime(),
      voiceAttempts: calls,
      timers: [],
      stopped: false,
      total: strategy.steps.length,
      queue: remaining,
      held: new Set(),
      previousSkipped: logged.at(-1)?.type === 'step_skipped',
      sent: new Set(),
      smsRetries: new Map(),
      failures: 0,
    };
    this.active.set(leadId, enrollment);
    this.logger.log(`resumed lead ${leadId} — ${remaining.length} of ${enrollment.total} step(s) left`);
    this.next(enrollment, dueAt, office, strategy.guardrails as Guardrails);
    return true;
  }

  /**
   * A lead that left the strategy (stopped, or moved to follow-up or an outcome) and is back in an
   * in-strategy status, as a reply from follow-up makes it engaged, is not in the strategy again.
   */
  private async leftStrategy(leadId: string, since: Date): Promise<boolean> {
    const left = await this.prisma.leadEvent.findFirst({ where: { leadId, createdAt: { gte: since }, ...LEFT_STRATEGY }, select: { id: true } });
    return left !== null;
  }

  /** The lead's new-lead run is going, or will go on once nothing holds it back. */
  async inStrategy(orgId: string, leadId: string): Promise<boolean> {
    return this.active.has(leadId) || (await this.canResume(orgId, leadId));
  }

  /**
   * Whether resume() can pick the lead's strategy up once nothing holds it back: contacted, still in
   * a strategy status, never left it. A callback ahead only delays it; the watcher resumes after.
   */
  async canResume(orgId: string, leadId: string): Promise<boolean> {
    const lead = await this.prisma.lead.findFirst({ where: { id: leadId, orgId }, select: { firstContactAt: true, status: true, dncStatus: true, consentStatus: true } });
    if (!lead?.firstContactAt || lead.dncStatus || !mayContact(lead) || !IN_STRATEGY_STATUSES.includes(lead.status)) return false;
    return !(await this.leftStrategy(leadId, lead.firstContactAt));
  }

  /**
   * A person paused the lead's outreach: its steps stop here without leaving the strategy, so
   * resume() carries on from the next step once the pause is lifted. Nothing is logged as stopped.
   */
  pauseStrategy(leadId: string): boolean {
    const running = this.active.has(leadId);
    this.stopFor(leadId);
    return running;
  }

  /**
   * A lead whose strategy was interrupted for longer than it could resume is parked for follow-up.
   * Not one that already left it: a follow-up lead who texts back or talks on a call is engaged
   * again, and its sequence or the call's score, not this, decides what comes next.
   */
  async finalizeAbandoned(orgId: string, leadId: string): Promise<boolean> {
    if (this.isRunning(leadId)) return false;
    const lead = await this.prisma.lead.findFirst({ where: { id: leadId, orgId }, select: { status: true, dncStatus: true, aiSummary: true, firstContactAt: true } });
    if (!lead || OUTCOME_STATUSES.includes(lead.status) || lead.dncStatus) return false;
    if (lead.firstContactAt && (await this.leftStrategy(leadId, lead.firstContactAt))) return false;
    await this.activity.exitStrategy(leadId, `Strategy interrupted — ${lead.aiSummary || 'recovered after a restart'}`.slice(0, 2000));
    await this.enrolOnFollowUp(orgId, leadId);
    return true;
  }

  /** The call scored the lead: hot goes to an agent, anything else to follow-up, with the nurture sequence that claims it. */
  async qualified(
    orgId: string,
    leadId: string,
    temperature: LeadTemperature,
    summary?: string,
    opts: { callbackRequested?: boolean; actor?: Actor; callId?: string; callStartedAt?: Date; source?: string } = {},
  ): Promise<void> {
    const isHot = temperature === 'hot';
    const current = await this.prisma.lead.findFirst({ where: { id: leadId, orgId }, select: { status: true, followUpReason: true, callbackAt: true } });
    if (!current) throw new AppError('NOT_FOUND', 'No such lead in this organization');
    let reason: FollowUpReason = FollowUpReason.not_ready;
    if (!isHot) {
      // A callback still ahead keeps the reason. One already made (this may be its very call) does not:
      // what was said on it decides, or the lead would be put in the callback sequence again.
      const askedBefore = current.status === LeadStatus.follow_up && current.followUpReason === FollowUpReason.callback_requested && callbackPending(current);
      if (opts.callbackRequested || askedBefore) reason = FollowUpReason.callback_requested;
    }
    const manual = opts.actor?.type === 'user';
    const { moved } = await this.state.move(leadId, isHot ? LeadStatus.interested : LeadStatus.follow_up, {
      source: manual ? 'agent' : (opts.source ?? 'scoring'),
      manual,
      actor: opts.actor,
      reason: summary ?? `Qualified as ${temperature}`,
      data: { temperature, ...(summary ? { aiSummary: summary } : {}), ...(isHot ? {} : { followUpReason: reason }) },
    });
    if (!moved) {
      // A booked or closed lead keeps its status; the new score still counts.
      await this.prisma.lead.updateMany({ where: { id: leadId, orgId }, data: { temperature } });
      return;
    }
    this.stopFor(leadId);
    // A person who marked it hot already knows.
    if (isHot && !manual) this.slack.leadHot(orgId, leadId);

    try {
      // Hot goes to an agent: every sequence ends now, not when its next step comes up.
      if (isHot) await this.followup.stopForLead(orgId, leadId, 'lead_interested');
      // Scored from a call: the sequence the lead was in ends now, not at its next step, or it would
      // block the sequence for what they said (a lead is in one at a time).
      // (Its history line is written with the stop.)
      const left = opts.callStartedAt ? await this.followup.stopForConversation(orgId, leadId, opts.callStartedAt, opts.callId ?? null) : [];
      const code =
        (!isHot ? await this.followup.sequenceForTrigger(orgId, `follow_up_${reason}` as SequenceTrigger) : undefined) ??
        (await this.followup.sequenceForTrigger(orgId, `qualified_${temperature}` as SequenceTrigger));
      // Scored without a call (a text chat): the sequence it is in gives way to the one for what was said.
      if (!opts.callStartedAt && !isHot && code) await this.switchSequence(orgId, leadId, code, opts.source ?? 'scoring');
      // Scored into the very sequence the call ended: it goes on from where it was, not from step 1.
      else if (code) await this.followup.enroll(orgId, leadId, code, { resume: left });
    } catch (error) {
      this.logger.error(`auto-enrol ${leadId} (${temperature}): ${(error as Error).message}`);
    }
    // Asked to be called back, with no time set and no sequence to call them (none for callbacks, or it
    // is off): a person calls, so the request is never left to lapse.
    if (opts.callbackRequested && !isHot) await this.flagUnscheduledCallback(orgId, leadId);
    // They talked and are parked in Follow-up, but no live sequence took them (none for what they said,
    // or it refused them): a person is told, never left with nothing running. A person who set the
    // score themselves already knows; a callback request has its own flag above.
    else if (!isHot && !manual) await this.flagNothingRuns(orgId, leadId);
  }

  private async flagNothingRuns(orgId: string, leadId: string): Promise<void> {
    try {
      await this.followup.flagIfNothingRuns(orgId, leadId, NO_SEQUENCE_REVIEW);
    } catch (error) {
      this.logger.error(`nothing-runs check ${leadId}: ${(error as Error).message}`);
    }
  }

  private async flagUnscheduledCallback(orgId: string, leadId: string): Promise<void> {
    try {
      const lead = await this.prisma.lead.findFirst({ where: { id: leadId, orgId }, select: { callbackAt: true } });
      if (!lead || callbackPending(lead)) return;
      if (await this.followup.liveEnrollment(orgId, leadId)) return;
      await this.followup.flagForPerson(leadId, CALLBACK_UNSCHEDULED_REVIEW);
    } catch (error) {
      this.logger.error(`callback check ${leadId}: ${(error as Error).message}`);
    }
  }

  /** A booking wins over every status but a wrong number: the lead made it themselves, so it ends all outreach. */
  async appointmentBooked(orgId: string, leadId: string, source = 'calendar'): Promise<void> {
    const lead = await this.prisma.lead.findFirst({ where: { id: leadId, orgId }, select: { id: true } });
    if (!lead) return;
    const { moved } = await this.state.move(leadId, LeadStatus.appointment_booked, { source, reason: 'Appointment booked' });
    if (!moved) return;
    this.slack.meetingBooked(orgId, leadId);
    if (this.active.has(leadId)) {
      this.stopFor(leadId);
      this.state.quietly({ orgId, leadId, type: 'strategy_stopped', source, reason: 'Appointment booked' });
    }
    await this.followup.stopForLead(orgId, leadId, 'appointment_booked');
  }

  /**
   * The lead's meeting was canceled and none other is ahead: the booking no longer holds. The lead goes
   * back to follow-up (appointment_canceled), with the office's sequence for that reason when it has one;
   * otherwise it waits there for an agent. Only from appointment_booked: a lead a person has already
   * moved on is left alone.
   */
  async appointmentCanceled(orgId: string, leadId: string, source = 'calendar'): Promise<boolean> {
    const lead = await this.prisma.lead.findFirst({ where: { id: leadId, orgId }, select: { status: true } });
    if (lead?.status !== LeadStatus.appointment_booked) return false;
    if (await hasUpcomingMeeting(this.prisma, orgId, leadId)) return false;
    const { moved } = await this.state.move(leadId, LeadStatus.follow_up, {
      source,
      reason: 'The meeting was canceled',
      alsoFrom: [LeadStatus.appointment_booked],
      onlyFrom: [LeadStatus.appointment_booked],
      data: { followUpReason: FollowUpReason.appointment_canceled },
    });
    if (!moved) return false;
    this.slack.meetingCanceled(orgId, leadId);
    await this.enrolOnFollowUp(orgId, leadId);
    return true;
  }

  /**
   * Sets a status. A person (actor type user) may set any; anything else is
   * held to the automation rules and returns false when refused.
   */
  async setStatus(
    orgId: string,
    leadId: string,
    status: LeadStatus,
    reason?: string,
    opts: { followUpReason?: FollowUpReason; optOut?: boolean; actor?: Actor; source?: string } = {},
  ): Promise<boolean> {
    const optOut = Boolean(opts.optOut) && status === LeadStatus.not_interested;
    const lead = await this.prisma.lead.findFirst({ where: { id: leadId, orgId }, select: { id: true } });
    if (!lead) throw new AppError('NOT_FOUND', 'No such lead in this organization');
    const manual = opts.actor?.type === 'user';
    // An opt-out sets DNC and stops the sequences together, for the number (OptOutService): never one without the other.
    const moved = await this.prisma.$transaction(async (tx) => {
      const result = await this.state.move(
        leadId,
        status,
        {
          source: opts.source ?? (manual ? 'agent' : 'system'),
          manual,
          actor: opts.actor,
          reason,
          data: {
            ...(reason ? { aiSummary: reason.slice(0, 2000) } : {}),
            ...(status === LeadStatus.follow_up ? { followUpReason: opts.followUpReason ?? FollowUpReason.other } : {}),
            ...(INACTIVE_STATUSES.includes(status) && reason ? { lostReason: reason.slice(0, 255) } : {}),
          },
        },
        tx,
      );
      // It holds for the number, every lead with it, and even when the status cannot move (a booked lead keeps its meeting).
      if (optOut) {
        const source = opts.source ?? (manual ? 'agent' : 'system');
        await this.optOuts.optOut(orgId, { leadId }, { source, reason: reason ?? 'Asked not to be contacted', actor: opts.actor }, tx);
        return true;
      }
      if (!result.moved) return false;
      // An outcome ends every sequence at once (the runner would end it only when its next step came up).
      if (OUTCOME_STATUSES.includes(status)) await this.followup.stopForLead(orgId, leadId, `lead_${status}`, tx);
      return true;
    });
    if (!moved) return false;
    if (!IN_STRATEGY_STATUSES.includes(status)) this.stopFor(leadId);
    // A person who picks the follow-up reason picks its sequence: the one the lead was in gives way.
    if (status === LeadStatus.follow_up) await this.enrolOnFollowUp(orgId, leadId, { switch: manual });
    return true;
  }

  /**
   * Puts the lead in the sequence `code`, leaving the one it is in. Already in it: left running as
   * it is. Back in one it left part-way: it goes on from there (FollowupService.enroll).
   */
  private async switchSequence(orgId: string, leadId: string, code: string, source: string): Promise<void> {
    const live = await this.followup.liveEnrollment(orgId, leadId);
    if (live?.sequence.code === code) return;
    if (live) await this.followup.stopLive(orgId, leadId, 'moved_to_other_sequence', { source });
    await this.followup.enroll(orgId, leadId, code);
  }

  isRunning(leadId: string): boolean {
    return this.active.has(leadId) || this.starting.has(leadId);
  }

  /** Something else now decides the lead's next contact (a callback, an outcome they stated): the strategy stops here. */
  stopStrategy(orgId: string, leadId: string, source: string, reason: string): void {
    if (!this.active.has(leadId)) return;
    this.stopFor(leadId);
    this.state.quietly({ orgId, leadId, type: 'strategy_stopped', source, reason });
  }

  /** Schedules the next queued step for `dueAt`, or the close of the strategy when none is left. */
  private next(e: Enrollment, dueAt: number, office: Office, guardrails: Guardrails): void {
    const step = e.queue.shift();
    if (!step) return this.scheduleFinalize(e);
    this.later(e, () => this.fireStep(e, step, office, guardrails), dueAt - Date.now());
  }

  private async fireStep(e: Enrollment, step: StrategyStep, office: Office, guardrails: Guardrails, heldSince?: number): Promise<void> {
    if (e.stopped) return;
    // Tried again after an error once its text or call had gone out: move on, never send it twice.
    if (e.sent.has(step.id)) return this.next(e, Date.now() + (e.queue[0] ? offsetMs(e.queue[0].after) : 0), office, guardrails);
    const lead = await this.prisma.lead.findUnique({ where: { id: e.leadId } });
    // Needs review means no contact: the outreach stops here and starts again once the lead is approved.
    // Moved out of the strategy (to a follow-up, say) by something that could not stop this timer: a
    // person on another server, or a status written straight to the database. Its call is dropped the
    // same way (CallWorker.stillEnrolled).
    if (!lead) return this.stop(e);
    const over = endedWhy(lead);
    if (over) {
      // Said in the lead's history: the steps left are not sent, and nobody should have to guess why.
      this.state.quietly({ orgId: e.orgId, leadId: e.leadId, type: 'strategy_stopped', source: 'strategy', reason: over });
      return this.stop(e);
    }
    if (!mayContact(lead)) {
      // Withdrawn consent ends the strategy for this lead.
      this.state.quietly({ orgId: e.orgId, leadId: e.leadId, type: 'strategy_stopped', source: 'strategy', reason: CONSENT_WITHDRAWN });
      return this.stop(e);
    }
    // A premium-rate number, or one in a country the office does not contact, ends the strategy once rather
    // than failing at every step. A number nobody can dial goes the usual way (the time-zone hold).
    const refused = lead.phone ? await orgDestinationRefusal(this.prisma, e.orgId, lead.phone, step.channel) : null;
    // Test mode (CONTACT_ONLY_NUMBERS) keeps this server from the number: the step waits and the strategy
    // is never ended for it, so a test server leaves the leads of other offices in its database alone.
    if (refused?.kind === 'test_only') {
      this.logger.debug(`lead ${e.leadId}: strategy step waits: ${refused.reason}`);
      this.later(e, () => this.fireStep(e, step, office, guardrails, heldSince), TEST_ONLY_RECHECK_MS);
      return;
    }
    if (refused && refused.kind !== 'invalid') {
      this.state.quietly({ orgId: e.orgId, leadId: e.leadId, type: 'strategy_stopped', source: 'strategy', reason: refused.reason });
      if (isJunkRefusal(refused)) await this.activity.markInvalid(e.leadId, `Invalid number: ${refused.reason}`);
      return this.stop(e);
    }
    if (callbackPending(lead)) {
      this.state.quietly({ orgId: e.orgId, leadId: e.leadId, type: 'strategy_stopped', source: 'strategy', reason: 'A callback the lead asked for is due' });
      return this.stop(e);
    }
    // A meeting on the calendar ends the strategy whatever the status says, and the status follows it.
    if (await hasUpcomingMeeting(this.prisma, e.orgId, e.leadId)) {
      this.state.quietly({ orgId: e.orgId, leadId: e.leadId, type: 'strategy_stopped', source: 'calendar', reason: 'A meeting with the lead is on the calendar' });
      this.stop(e);
      return this.appointmentBooked(e.orgId, e.leadId, 'calendar');
    }

    const event = { orgId: e.orgId, leadId: e.leadId, source: 'strategy', channel: step.channel, payload: { stepId: step.id } };
    /** Logs the hold once per step and reason; true the first time. */
    const hold = (reason: string): boolean => {
      const key = `${step.id}:${reason}`;
      if (e.held.has(key)) return false;
      e.held.add(key);
      this.state.quietly({ ...event, type: 'step_held', reason });
      return true;
    };

    // The number was disconnected (or never there, for a lead resumed from before
    // this check): the step waits, unspent, and goes out once there is one.
    // A call also needs the AI assistant: without one the lead picks up to silence.
    const notReady = await this.senderBlock(e.orgId, step.channel);
    if (notReady) {
      hold(notReady.reason);
      this.later(e, () => this.fireStep(e, step, office, guardrails, heldSince), SENDER_RECHECK_MS);
      return;
    }

    // On the LEAD's clock: the organization's quiet hours and days off, plus the legal calling
    // hours of the lead's jurisdiction. Checked again every time the step fires, so a timer that
    // waited overnight sees a zone an agent set meanwhile.
    const quiet = quietHoursOf(guardrails);
    const now = Date.now();
    const zone = leadZone(lead);
    const window = nextLeadContactAt(zone, { quiet, skipDays: skipDaysOf(guardrails?.skipDays) }, new Date(now));
    if (!window.allowedAt) {
      e.zoneHeldSince ??= now;
      if (now - e.zoneHeldSince >= TZ_HOLD_MAX_MS) return this.parkForZone(e, window.reason);
      const first = hold(window.reason);
      this.logger[first ? 'log' : 'debug'](gateLine(e.orgId, e.leadId, zone, window, 'held'));
      this.later(e, () => this.fireStep(e, step, office, guardrails, heldSince), TZ_RECHECK_MS);
      return;
    }
    e.zoneHeldSince = undefined;
    if (window.allowedAt.getTime() > now) {
      hold(`Waiting for the lead's contact window: ${window.reason}`);
      this.logger.log(gateLine(e.orgId, e.leadId, zone, window, 'deferred'));
      this.later(e, () => this.fireStep(e, step, office, guardrails, heldSince), window.allowedAt.getTime() - now);
      return;
    }
    this.logger.debug(gateLine(e.orgId, e.leadId, zone, window, 'allowed'));

    // A text the lead asked for comes first: the step waits for it, then goes on by the usual rules.
    if (textBackPending(lead)) {
      hold('Waiting for the text the lead asked for');
      this.later(e, () => this.fireStep(e, step, office, guardrails), textBackRecheckAt(lead) - Date.now());
      return;
    }

    // While the lead is texting with the AI, a canned text would talk over the
    // chat, and a call waits until the chat has gone quiet for the step's wait.
    const chat = await this.chatState(e);
    if (chat.replied && step.channel === 'sms') {
      this.state.quietly({ ...event, type: 'step_skipped', reason: 'The lead is texting with the AI' });
      e.previousSkipped = true;
      return this.next(e, Date.now() + (e.queue[0] ? offsetMs(e.queue[0].after) : 0), office, guardrails);
    }
    if (chat.replied) {
      const quietFor = Date.now() - chat.lastAt;
      const needed = Math.max(offsetMs(step.after), MIN_CHAT_QUIET_MS);
      if (quietFor < needed) {
        hold('Waiting for the text chat to go quiet');
        this.later(e, () => this.fireStep(e, step, office, guardrails), needed - quietFor);
        return;
      }
    }

    // Nothing is sent over a call that is still queued, ringing or live, and
    // nothing follows a conversation: the call's scoring decides what comes next.
    const call = await this.callState(e);
    if (call.open) {
      const since = heldSince ?? Date.now();
      hold('A call is still queued, ringing or live');
      if (Date.now() - since < CALL_HOLD_MAX_MS) {
        this.later(e, () => this.fireStep(e, step, office, guardrails, since), CALL_HOLD_RECHECK_MS);
        return;
      }
      this.logger.warn(`lead ${e.leadId}: step ${step.id} goes ahead after ${CALL_HOLD_MAX_MS / 60_000} min waiting for an open call`);
    }
    // A pick-up is a conversation once the call analysis says a person was there (a voicemail the
    // detection missed is not one). It comes a minute or two after the hang-up.
    if (call.talked && !call.scored && call.endedAt && Date.now() - call.endedAt < SCORING_WAIT_MS) {
      hold('Waiting for the call analysis');
      this.later(e, () => this.fireStep(e, step, office, guardrails), CALL_HOLD_RECHECK_MS);
      return;
    }

    const unmet = call.talked ? null : unmetCondition(step.onlyIf, { lastCall: call.lastCall, replied: chat.replied, previousSkipped: e.previousSkipped });
    // No cap on the calls of one run: its call steps are the count (the old "safety limit" could only
    // skip calls the office had planned, and a value stored for it is ignored). The daily limit below
    // is what spaces them out, and it makes a call wait, never drops it.
    const sending = !call.talked && !unmet;
    let phone = lead.phone;
    if (sending) {
      // The day's limit or the gap since our last touch on this channel: the step waits, it is not dropped.
      const slot = await this.followup.contactSlot(e.orgId, e.leadId, step.channel);
      if (slot.at.getTime() > Date.now()) {
        hold(slot.reason ?? 'Waiting for the contact limits');
        this.later(e, () => this.fireStep(e, step, office, guardrails), slot.at.getTime() - Date.now());
        return;
      }
      // Looked at once more right before anything goes out: a reply, an opt-out, a booking or a
      // pause may have come in while the step was being decided.
      const fresh = await this.prisma.lead.findUnique({ where: { id: e.leadId } });
      if (e.stopped) return;
      const changed = !fresh ? null : (endedWhy(fresh) ?? (!mayContact(fresh) ? CONSENT_WITHDRAWN : callbackPending(fresh) ? 'A callback the lead asked for is due' : null));
      if (!fresh || changed) {
        if (changed) this.state.quietly({ orgId: e.orgId, leadId: e.leadId, type: 'strategy_stopped', source: 'strategy', reason: changed });
        return this.stop(e);
      }
      if (textBackPending(fresh)) return this.fireStep(e, step, office, guardrails, heldSince);
      if (step.channel === 'sms' && (await this.chatState(e)).replied) return this.fireStep(e, step, office, guardrails, heldSince);
      phone = fresh.phone;
      e.sent.add(step.id);
    }

    let blocked: { reason: string; review: string } | null = null;
    let unfillable: string[] = [];
    let variables: Record<string, string> | undefined;
    if (call.talked) {
      this.logger.log(`lead ${e.leadId}: step ${step.id} skipped — the lead already talked on the last call`);
      this.state.quietly({ ...event, type: 'step_skipped', reason: 'The lead already talked on the last call' });
    } else if (unmet) {
      this.state.quietly({ ...event, type: 'step_skipped', reason: unmet });
    } else if (step.channel === 'sms' && (blocked = await this.textBlocked(e, lead, guardrails))) {
      // The office texts only leads with consent on record (for every lead, or for imported ones), or
      // CASL: a Canadian number with no consent to text in force. The new-lead run does not wait (its
      // steps are minutes apart): the text is skipped, said so, and a person is asked to record the
      // consent. A follow-up sequence holds the first kind and skips the second. Calls: the call worker.
      e.sent.delete(step.id);
      this.state.quietly({ ...event, type: 'step_skipped', reason: blocked.reason });
      await this.followup.flagForPerson(e.leadId, blocked.review);
    } else if (step.channel === 'sms' && (unfillable = unfillablePlaceholders(step.message ?? '', { ...(variables = await this.activity.leadVariables(e.orgId, e.leadId)), brokerage: office.brokerage })).length) {
      // Saved before saving refused unknown placeholders: the text never goes out with one in it (QA M-8).
      this.logger.warn(`lead ${e.leadId}: step ${step.id} not sent, its text has placeholders that cannot be filled in (${unfillable.join(', ')})`);
      this.state.quietly({ ...event, type: 'step_skipped', reason: unfillableSkipReason(unfillable) });
    } else if (step.channel === 'sms') {
      variables ??= await this.activity.leadVariables(e.orgId, e.leadId);
      const text = fillTemplate(step.message ?? '', { ...variables, brokerage: office.brokerage });
      try {
        // One key per step of this run of the strategy (its start, firstContactAt, survives a restart): a step
        // resent after a restart that stopped it between the send and its step_sent line, or by a second
        // server running the same lead, is answered by Telnyx with the first send, not sent twice.
        const sent = await this.sms.sendSms(e.orgId, phone ?? '', text, { outreach: true, idempotencyKey: `strategy:${e.leadId}:${e.startedAt}:${step.id}` });
        await this.activity.recordSms(e.orgId, e.leadId, sent.text, true, sent.id);
        this.state.quietly({ ...event, type: 'step_sent' });
        this.conversations
          .appendOurMessage(e.orgId, phone, sent.text)
          .catch((error) => this.logger.warn(`lead ${e.leadId}: adding our text to the AI chat failed: ${(error as Error).message}`));
      } catch (error) {
        const reason = (error as Error).message;
        // The number replied STOP to us before: it is opted out like any STOP, and the strategy ends.
        if (error instanceof OptedOutError) {
          this.state.quietly({ ...event, type: 'step_skipped', reason });
          await this.optOuts.optOut(e.orgId, { leadId: e.leadId }, { source: 'sms_send', reason, channel: 'sms' });
          return this.stop(e);
        }
        // Telnyx busy or down: the same step again in a while, its checks made afresh, before anything after it.
        const tries = e.smsRetries.get(step.id) ?? 0;
        if (isTransientSmsError(error) && tries < SMS_RETRY_DELAYS_MS.length) {
          const wait = SMS_RETRY_DELAYS_MS[tries];
          e.smsRetries.set(step.id, tries + 1);
          e.sent.delete(step.id);
          this.state.quietly({ ...event, type: 'step_retry', reason: `${reason} (trying again in ${wait / 60_000} min)` });
          this.later(e, () => this.fireStep(e, step, office, guardrails), wait);
          return;
        }
        await this.activity.recordSms(e.orgId, e.leadId, text, false, reason);
        this.state.quietly({ ...event, type: 'step_failed', reason });
      }
    } else if (step.channel === 'voice') {
      e.voiceAttempts += 1;
      try {
        await this.calls.enqueue(
          {
            orgId: e.orgId,
            leadId: e.leadId,
            source: 'strategy',
            ...(step.voicemail && step.voicemail !== 'default' ? { voicemail: step.voicemail } : {}),
            ...(step.context ? { context: step.context } : {}),
          },
          { dedupeKey: `strategy:${e.leadId}:${e.startedAt}:${e.voiceAttempts}` },
        );
        this.state.quietly({ ...event, type: 'step_sent', reason: `Call ${e.voiceAttempts} queued` });
      } catch (error) {
        await this.activity.recordCallFailed(e.orgId, e.leadId, (error as Error).message);
        this.state.quietly({ ...event, type: 'step_failed', reason: (error as Error).message });
      }
    }
    e.previousSkipped = call.talked || !!unmet;
    const following = e.queue[0];
    this.next(e, Date.now() + (following ? offsetMs(following.after) : 0), office, guardrails);
  }

  /** The calls placed since the strategy started: one queued but not on record yet counts as open. */
  /** Whether the lead has texted back since the strategy started, and when the chat last moved, on either side. */
  /**
   * Why a strategy text may not go for consent reasons, or null. The office's rule first (consent on
   * record for every lead, or for imported ones), then CASL for a Canadian number.
   */
  private async textBlocked(e: Enrollment, lead: { consentStatus: ConsentStatus; leadSourceId: string | null }, guardrails: Guardrails | undefined): Promise<{ reason: string; review: string } | null> {
    const policy = consentPolicyOf(guardrails?.consent);
    const source = lead.leadSourceId ? await this.prisma.leadSource.findUnique({ where: { id: lead.leadSourceId }, select: { provider: true, connectionMethod: true } }) : null;
    if (consentRequired(policy, 'sms', leadOrigin(source)) && lead.consentStatus !== ConsentStatus.granted) return { reason: CONSENT_POLICY_REVIEW, review: CONSENT_POLICY_REVIEW };
    const casl = await smsConsentFor(this.prisma, e.orgId, e.leadId, policy);
    return casl.applies && !casl.standing.ok ? { reason: casl.standing.reason, review: CASL_CONSENT_REVIEW } : null;
  }

  private async chatState(e: Enrollment): Promise<{ replied: boolean; lastAt: number }> {
    const since = new Date(e.startedAt);
    const [reply, last] = await Promise.all([
      this.prisma.message.findFirst({ where: { leadId: e.leadId, channel: 'sms', direction: 'inbound', createdAt: { gte: since } }, select: { id: true } }),
      this.prisma.message.findFirst({
        where: { leadId: e.leadId, channel: 'sms', createdAt: { gte: since } },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      }),
    ]);
    return { replied: reply !== null, lastAt: last?.createdAt.getTime() ?? 0 };
  }

  private async callState(e: Enrollment): Promise<CallState> {
    const since = new Date(e.startedAt);
    const [placed, latest] = await Promise.all([
      this.prisma.call.count({ where: { leadId: e.leadId, createdAt: { gte: since } } }),
      this.prisma.call.findFirst({
        where: { leadId: e.leadId, createdAt: { gte: since } },
        orderBy: { createdAt: 'desc' },
        select: { status: true, durationSeconds: true, disposition: true, endedAt: true, extractedIntel: true },
      }),
    ]);
    const open = e.voiceAttempts > placed || (latest !== null && OPEN_CALL.includes(latest.status));
    // A voicemail is answered too, so the disposition decides; a call from before dispositions falls back to its length.
    const talked = latest?.disposition
      ? latest.disposition === CallDisposition.connected
      : latest?.status === CallStatus.completed && (latest.durationSeconds ?? 0) >= CONVERSATION_MIN_SECS;
    const scored = Boolean((latest?.extractedIntel as { qualification?: unknown } | null)?.qualification);
    const lastCall = latest?.endedAt ? (latest.disposition ?? null) : null;
    return { open, talked, scored, lastCall, endedAt: latest?.endedAt?.getTime() ?? null };
  }

  private scheduleFinalize(e: Enrollment): void {
    this.later(e, () => this.finalize(e), FINALIZE_AFTER_MS);
  }

  /**
   * Closes the strategy once its last call is over and, if the lead talked,
   * scored: the score decides the follow-up, so closing first would park the
   * lead on a guess.
   */
  private async finalize(e: Enrollment, waitingSince = Date.now()): Promise<void> {
    if (e.stopped) return;
    const lead = await this.prisma.lead.findUnique({ where: { id: e.leadId } });
    if (lead && !OUTCOME_STATUSES.includes(lead.status) && !lead.dncStatus) {
      const call = await this.callState(e);
      const waited = Date.now() - waitingSince;
      if ((call.open && waited < CALL_HOLD_MAX_MS) || (!call.open && call.talked && !call.scored && waited < SCORING_WAIT_MS)) {
        this.later(e, () => this.finalize(e, waitingSince), CALL_HOLD_RECHECK_MS);
        return;
      }
      await this.activity.exitStrategy(e.leadId, `Strategy complete after ${e.total} step(s) — ${lead.aiSummary || 'lead not converted'}`.slice(0, 2000));
      await this.enrolOnFollowUp(e.orgId, e.leadId);
    }
    this.stop(e);
  }

  /**
   * The sequence for a lead parked in follow-up: the one for its reason, and for "not ready" (talked
   * or texted, nothing booked) the Warm or Cold one by its temperature, as a call score picks it.
   * `switch`: the lead leaves the sequence it is in for that one (a person set the reason). With no
   * sequence for the reason, the one it is in goes on: a reason is no request to stop the follow-up.
   */
  private async enrolOnFollowUp(orgId: string, leadId: string, opts: { switch?: boolean } = {}): Promise<void> {
    try {
      const lead = await this.prisma.lead.findFirst({ where: { id: leadId, orgId }, select: { status: true, followUpReason: true, temperature: true } });
      if (lead?.status !== LeadStatus.follow_up || !lead.followUpReason) return;
      // No live sequence for its situation: it waits in Follow-ups → Not in a sequence, where the
      // office sees it (an office may choose to have no sequence for a situation, so no flag).
      const code = await this.followup.sequenceCodeFor(orgId, lead);
      if (!code) return;
      if (opts.switch) await this.switchSequence(orgId, leadId, code, 'agent');
      else await this.followup.enroll(orgId, leadId, code);
    } catch (error) {
      this.logger.error(`follow-up enrol ${leadId}: ${(error as Error).message}`);
    }
  }

  /**
   * Runs `run` after `delayMs`, in pieces when that is longer than one timer
   * holds. A run that throws is tried again with backoff; a fired timer is let go.
   */
  private later(e: Enrollment, run: () => Promise<void>, delayMs: number): void {
    const delay = Math.max(0, delayMs);
    const timer = setTimeout(() => {
      e.timers = e.timers.filter((t) => t !== timer);
      if (delay > MAX_TIMER_MS) return this.later(e, run, delay - MAX_TIMER_MS);
      run().then(
        () => {
          e.failures = 0;
        },
        (error: Error) => this.retry(e, run, error),
      );
    }, Math.min(delay, MAX_TIMER_MS));
    timer.unref();
    e.timers.push(timer);
  }

  /** A database or Redis blip should not leave the lead hanging: try again, waiting longer each time, then park it. */
  private retry(e: Enrollment, run: () => Promise<void>, error: Error): void {
    if (e.stopped) return;
    e.failures += 1;
    if (e.failures > MAX_STEP_FAILURES) return void this.giveUp(e, error);
    const wait = Math.min(STEP_RETRY_BASE_MS * 2 ** (e.failures - 1), STEP_RETRY_MAX_MS);
    this.logger.warn(`lead ${e.leadId}: ${error.message} — try ${e.failures + 1} of ${MAX_STEP_FAILURES + 1} in ${Math.round(wait / 1000)}s`);
    this.later(e, run, wait);
  }

  /**
   * Parks a lead whose step kept failing: flagged for review, out to follow-up
   * and its sequence. It counts as running until then, so the watcher cannot
   * resume it halfway; if even parking fails, the watcher picks it up later.
   */
  private async giveUp(e: Enrollment, error: Error): Promise<void> {
    this.logger.error(`lead ${e.leadId}: giving up after ${MAX_STEP_FAILURES + 1} failed tries: ${error.message}`);
    try {
      const lead = await this.prisma.lead.findUnique({ where: { id: e.leadId }, select: { reviewReasons: true } });
      if (lead && !lead.reviewReasons.includes(STEP_FAILED_REVIEW)) {
        await this.prisma.lead.update({ where: { id: e.leadId }, data: { needsReview: true, reviewReasons: { push: STEP_FAILED_REVIEW } } });
      }
      await this.state.record({ orgId: e.orgId, leadId: e.leadId, type: 'strategy_stopped', source: 'strategy', reason: `A step kept failing: ${error.message}`.slice(0, 500) });
      await this.activity.exitStrategy(e.leadId, `Strategy step kept failing — ${error.message}`.slice(0, 2000));
      await this.enrolOnFollowUp(e.orgId, e.leadId);
    } catch (err) {
      this.logger.error(`lead ${e.leadId}: could not park it either: ${(err as Error).message}`);
    } finally {
      this.stop(e);
    }
  }

  /**
   * Nobody set the zone: the strategy stops rather than re-checking hourly for
   * ever. Automation is paused and the lead flagged for review, so the owner
   * sets the zone and starts them again from the lead.
   */
  private async parkForZone(e: Enrollment, reason: string): Promise<void> {
    const days = TZ_HOLD_MAX_MS / 86_400_000;
    this.logger.warn(`lead ${e.leadId}: ${days} days without a usable time zone — outreach paused for review`);
    try {
      const lead = await this.prisma.lead.findUnique({ where: { id: e.leadId }, select: { reviewReasons: true } });
      await this.prisma.lead.update({
        where: { id: e.leadId },
        data: {
          automationPaused: true,
          needsReview: true,
          ...(lead?.reviewReasons.includes(ZONE_HELD_REVIEW) ? {} : { reviewReasons: { push: ZONE_HELD_REVIEW } }),
        },
      });
      await this.state.record({
        orgId: e.orgId,
        leadId: e.leadId,
        type: 'strategy_stopped',
        source: 'strategy',
        reason: `No usable time zone after ${days} days: ${reason}`.slice(0, 500),
      });
    } catch (error) {
      this.logger.error(`lead ${e.leadId}: could not pause it for review: ${(error as Error).message}`);
    } finally {
      this.stop(e);
    }
  }

  private stopFor(leadId: string): void {
    const e = this.active.get(leadId);
    if (e) this.stop(e);
  }

  private stop(e: Enrollment): void {
    this.halt(e);
    this.active.delete(e.leadId);
  }

  private halt(e: Enrollment): void {
    e.stopped = true;
    e.timers.forEach(clearTimeout);
  }

  private async office(orgId: string): Promise<Office> {
    const org = await this.prisma.organization.findUnique({ where: { id: orgId }, select: { name: true } });
    return { brokerage: org?.name ?? 'our team' };
  }
}

/** What the steps say about the organization. Timing is the lead's own (their zone), not the office's. */
interface Office {
  brokerage: string;
}
