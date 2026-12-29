import { safeName } from '../telnyx/lead-data';
import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  ActorType,
  ConsentStatus,
  EnrollmentStatus,
  FollowUpReason,
  LeadStatus,
  Prisma,
  SequenceStatus,
  SequenceTrigger,
  type EnrolledBy,
  type Sequence,
} from '@prisma/client';
import { lockOrganization } from '@/calendar/connection/calendar-access.service';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import { contactZone, leadZone } from '@/common/utils/lead-timezone';
import { minutesOfDay, nextContactAt, nextLocalMidnight, quietHoursOf, type QuietHours } from '@/common/utils/quiet-hours';
import { LeadStateService } from '@/lead/lead-state.service';
import { IN_STRATEGY_STATUSES, OUTCOME_STATUSES, callbackPending, isLeadStatus } from '@/lead/lead-status';
import type { Actor } from '@/lead/lead-state.service';
import { consentPolicyOf, type ConsentPolicy } from '@/compliance/outbound-gate';
import { LIFECYCLE_EVENT, executionPhase, stopReasonText } from './execution-state';
import { fullName } from '@/lead/lead-scope';
import { StrategyStoreService } from '@/telnyx/strategy-store.service';
import { destinationRefusal, orgContactCountries } from '@/telnyx/destinations';
import { CallQueue } from '@/telnyx/calls/call.queue';
import { TelnyxCredentialsService } from '@/telnyx/telnyx-credentials.service';
import { READY, senderReadiness, type SenderReadiness } from '@/telnyx/sender-readiness';
import { originOf } from '@/lead/consent-records';
import { stepBlocker } from './step-blocker';
import { journeySteps, stepMinutes } from './enrollment-journey';
import { leadEventRows } from '@/lead/lead-event-rows';
import { NOTHING_RUNNING_NOTES, NO_SEQUENCE_REVIEW, NOT_REACHED_REVIEW, REVIEW_NOTES, SEQUENCE_DELETED_REVIEW, reviewHolds } from '../lead/review-hold';
import type { CreateSequenceDto, EnrollLeadsDto, LeadFilterDto, MatchingLeadsQueryDto, ReplaceStepsDto, UpdateSequenceDto } from './dto/sequence.dto';
import {
  fitConditions,
  limitSlot,
  limitsOf,
  skipDaysOf,
  badPlaceholderMessage,
  badPlaceholders,
  type ContactLimits,
  type StepConditions,
  type StepVoicemail,
} from './journey';

export const TRIGGER_LABELS: Record<SequenceTrigger, string> = {
  qualified_hot: 'Qualified as hot',
  qualified_warm: 'Qualified as warm',
  qualified_cold: 'Qualified as cold',
  follow_up_no_answer: 'Follow-up: No answer',
  follow_up_not_ready: 'Follow-up: Not ready',
  follow_up_callback_requested: 'Follow-up: Callback requested',
  follow_up_needs_time: 'Follow-up: Needs time',
  follow_up_other: 'Follow-up: Other',
  follow_up_appointment_canceled: 'Follow-up: Meeting canceled',
};

export interface SequenceStep {
  /**
   * Stable across edits, so a lead in the sequence keeps its place when steps are added, removed or
   * moved (remapStep), and a step it already got is never sent to it again. Steps saved before ids
   * existed have none until the sequence is next saved.
   */
  id?: string;
  actionType: 'sms' | 'voice';
  delayMinutes: number;
  messageTemplate: string | null;
  /** A call step: why the AI is calling, given to it as {{call_context}}. */
  voicePrompt: string | null;
  maxAttempts: number;
  onlyIf?: StepConditions;
  voicemail?: StepVoicemail;
}

/** The organization's contact window and limits, shared by the strategy, every sequence and the call worker. */
/** A lead whose next step moved to its new day when the steps were saved (replaceSteps). */
interface DayShift {
  id: string;
  leadId: string;
  /** The step it waits for, numbered as saved. */
  step: number;
  channel: 'sms' | 'voice';
  at: Date;
  /** Its new day had already passed: it goes at the next allowed time. */
  now: boolean;
}

export interface Guardrails {
  timeZone: string;
  quiet?: QuietHours;
  skipDays: number[];
  limits: ContactLimits;
  /** Whether a channel needs consent on record (the office's consent policy); default: any lead that did not withdraw it. */
  consent: ConsentPolicy;
}

export interface EnrollSkip {
  leadId: string;
  leadName: string;
  /**
   * number_not_allowed: a country the office does not contact, or a premium-rate number (destinations.ts).
   * no_phone: nothing to call or text.
   */
  reason: 'dnc' | 'already_enrolled' | 'not_found' | 'in_strategy' | 'consent_revoked' | 'outcome_status' | 'number_not_allowed' | 'no_phone' | 'needs_review';
}

/** A live sequence a lead could be added to, for the lead's page and Follow-ups → Not in a sequence. */
export interface SequenceOption {
  id: string;
  name: string;
  triggers: SequenceTrigger[];
}

/** Where one lead stands for follow-up, for its page: the sequence it is in, or what it may join and why not. */
export interface LeadSequencePlace {
  live: { enrollmentId: string; sequenceId: string; sequenceName: string; paused: boolean } | null;
  /** Why it cannot join any sequence now, in words; null when it can. */
  blocked: string | null;
  /** The live sequence for its situation, if there is one. */
  suggestedId: string | null;
  options: SequenceOption[];
}

/** A lead in Follow-up with nothing running (no live sequence, no callback ahead), for Follow-ups → Not in a sequence. */
export interface NotRunningLead {
  leadId: string;
  leadName: string;
  leadPhone: string | null;
  /** Its situation as a sequence category, when it has one. */
  situation: SequenceTrigger | null;
  /** Its outreach is paused: added to a sequence, it joins paused. */
  paused: boolean;
  /** Waiting in Leads → Needs review: Approve there decides (and may put it back), so it is not added from the list. */
  needsReview: boolean;
  /** The sequence it was last in, and why that ended; null when it never was in one. */
  last: { sequenceName: string | null; status: EnrollmentStatus; reason: string | null; at: string | null } | null;
  suggestedId: string | null;
}

type Db = Prisma.TransactionClient | PrismaService;

/** An enrolment that just moved, as the lifecycle events need it. */
interface MovedEnrollment {
  id: string;
  orgId: string;
  leadId: string;
  sequenceId: string;
  currentStep: number;
}
const MOVED = { id: true, orgId: true, leadId: true, sequenceId: true, currentStep: true } as const;

const MAX_ENROLL_PER_CALL = 500;
const LIVE: EnrollmentStatus[] = [EnrollmentStatus.active, EnrollmentStatus.paused];

/**
 * Review flags a sequence leaves on a lead when it ends without anything deciding what comes next,
 * so a person sees it in the lead list instead of the lead sitting there with nothing running.
 */
export const ANSWERED_REVIEW = 'Answered during follow-up, but nothing was booked: an agent should reach out';
export const CALL_UNSCORED_REVIEW = 'Talked on a follow-up call that could not be analysed: an agent should decide what is next';
/** A sequence whose steps kept failing (the database or a provider kept erroring) was stopped. */
export const STEP_FAILED_FOLLOWUP_REVIEW = 'Follow-up stopped: a sequence step kept failing';
/** The lead asked for a call back but no time was set and no sequence will call them: a person must. */
export const CALLBACK_UNSCHEDULED_REVIEW = 'Asked for a call back, but no time was set and no sequence will call: an agent should call them';
/** The callback call itself could not be placed (a provider error, not a missed call): a person calls instead. */
export const CALLBACK_NOT_PLACED_REVIEW = 'Asked for a call back, but the call could not be placed: an agent should call them';
/** The lead asked for a callback, but the office's consent policy keeps AI calls to leads with consent on record, and this one has none. */
export const CALLBACK_NEEDS_CONSENT_REVIEW = 'Asked for a call back, but AI calls need consent on record and there is none: an agent should call them';
/** A step a run claimed and never finished, too long ago to send again safely: it may or may not have reached the lead. */
export const STEP_UNCERTAIN_REVIEW = 'A follow-up step may not have gone out (the server stopped while sending it): check the lead';

/** A lead who replied by text when no sequence was running for them, and the chat booked nothing. */
export const CHAT_ANSWERED_REVIEW = 'Replied by text, but nothing was booked and no follow-up is running: an agent should reach out';
// NO_SEQUENCE_REVIEW, NOT_REACHED_REVIEW and SEQUENCE_DELETED_REVIEW live in lead/review-hold.ts: they are
// notes ("nothing is running"), not holds, and a lead listed only with them may still join a sequence.
export { NO_SEQUENCE_REVIEW, NOT_REACHED_REVIEW, SEQUENCE_DELETED_REVIEW };
/** The runner ended its sequence because the office does not contact its number's country (or it is premium-rate). */
export const COUNTRY_STOPPED_REVIEW =
  "Its follow-up stopped: the AI doesn't contact this number's country. Add it in Call Assistant → Countries the AI Contacts, then approve to carry on";

/**
 * Flags that mean "its sequence was taken away, nothing decided against following up": approving
 * the lead puts it back in the live sequence for its situation (FollowupService.rejoinAfterReview).
 * Flags that ask a person to reach out themselves (answered, callback, never reached) are not here:
 * approving those only clears them, or the lead would get the whole sequence again.
 * The frontend's leadReview.ts matches the same texts to say so before Approve.
 */
export const REJOIN_ON_APPROVE: readonly string[] = [SEQUENCE_DELETED_REVIEW, NO_SEQUENCE_REVIEW, COUNTRY_STOPPED_REVIEW, STEP_FAILED_FOLLOWUP_REVIEW];

/** Where a sequence a lead was in stood when it ended, so the same sequence can go on from there. */
export interface StoppedPlace {
  sequenceId: string;
  currentStep: number;
}

/**
 * Why a sequence can end part-way and be taken up again where it stood: the lead talked on a call,
 * asked for a callback, or was moved to another sequence (by what they said, or by a person). Back in
 * the same sequence within RESUME_WITHIN_MS, they carry on from that step and never get its first
 * steps twice. A sequence that ran to its end, or stopped for any other reason, starts again.
 */
export const RESUMABLE_STOPS = ['lead_talked', 'callback_requested', 'moved_to_other_sequence'] as const;
export const RESUME_WITHIN_MS = 30 * 86_400_000;
/** A sequence call that did not go through on the carrier's or Telnyx's side is placed once more, this long after. */
export const PROVIDER_RETRY_MS = 10 * 60_000;

/** A hot lead goes straight to an agent (interested ends automation), so a sequence on this trigger never sends. */
export const HOT_TRIGGER_NOTE = 'Hot leads go straight to an agent, so a sequence for "Qualified as hot" never sends anything.';

/** Refuses the hot trigger when it is newly added; a sequence that already carries it may keep it. */
function assertNoNewHotTrigger(triggers: SequenceTrigger[], had: SequenceTrigger[] = []): void {
  if (triggers.includes(SequenceTrigger.qualified_hot) && !had.includes(SequenceTrigger.qualified_hot)) {
    throw new AppError('VALIDATION_ERROR', HOT_TRIGGER_NOTE, [{ path: 'enrollTriggers', message: HOT_TRIGGER_NOTE }]);
  }
}

export const stepsOf = (sequence: Pick<Sequence, 'steps'>): SequenceStep[] =>
  Array.isArray(sequence.steps) ? (sequence.steps as unknown as SequenceStep[]) : [];

const isInStrategy = (lead: { status: LeadStatus; firstContactAt: Date | null; automationPaused: boolean }) =>
  !lead.automationPaused && lead.firstContactAt !== null && IN_STRATEGY_STATUSES.includes(lead.status);

/** A draft may be saved with no steps while it is built; a live sequence must have something to send. */
export const LIVE_NEEDS_A_STEP = 'Add at least one step before launching this sequence.';

/**
 * The situation a lead in Follow-up is in, for one category: what the engine enrols on.
 * A scored lead is parked with "not ready" and its temperature, or with "callback requested"
 * when it asked for one, so each lead falls in exactly one of the offered categories.
 * Hot leads go straight to an agent and are never parked, so "hot" matches nobody.
 */
export function situationWhere(trigger: SequenceTrigger): Prisma.LeadWhereInput | null {
  if (trigger === SequenceTrigger.qualified_warm) return { followUpReason: FollowUpReason.not_ready, temperature: 'warm' };
  if (trigger === SequenceTrigger.qualified_cold) return { followUpReason: FollowUpReason.not_ready, temperature: 'cold' };
  if (trigger === SequenceTrigger.qualified_hot) return null;
  const reason = trigger.replace(/^follow_up_/, '');
  return (Object.values(FollowUpReason) as string[]).includes(reason) ? { followUpReason: reason as FollowUpReason } : null;
}

/**
 * The categories a parked lead falls in, in the order the engine tries them: its follow-up reason,
 * then for "not ready" its temperature (warm/cold). Empty when it has no reason.
 */
export function situationTriggers(lead: { followUpReason: FollowUpReason | null; temperature: string | null }): SequenceTrigger[] {
  if (!lead.followUpReason) return [];
  const out: SequenceTrigger[] = [];
  const byReason = `follow_up_${lead.followUpReason}`;
  if ((Object.values(SequenceTrigger) as string[]).includes(byReason)) out.push(byReason as SequenceTrigger);
  if (lead.followUpReason === FollowUpReason.not_ready && (lead.temperature === 'warm' || lead.temperature === 'cold')) {
    out.push(lead.temperature === 'warm' ? SequenceTrigger.qualified_warm : SequenceTrigger.qualified_cold);
  }
  return out;
}

/** The one category to show for a parked lead: Warm or Cold for "not ready" with a temperature, else its reason's. */
export function situationOf(lead: { followUpReason: FollowUpReason | null; temperature: string | null }): SequenceTrigger | null {
  const all = situationTriggers(lead);
  return all.find((t) => t === SequenceTrigger.qualified_warm || t === SequenceTrigger.qualified_cold) ?? all[0] ?? null;
}

/**
 * Why a lead's page does not offer "Add to sequence" now, in words; null when it does. enrollLeads' rules, plus a
 * callback still ahead: something is already coming for it (enrollLeads takes such a lead and holds its steps).
 */
export function joinBlock(
  lead: {
    status: LeadStatus;
    dncStatus: boolean;
    consentStatus: ConsentStatus;
    firstContactAt: Date | null;
    automationPaused: boolean;
    callbackAt: Date | null;
    phone: string | null;
    mergedIntoId: string | null;
  },
  now = Date.now(),
): string | null {
  if (lead.mergedIntoId) return 'This lead was merged into another one.';
  if (lead.dncStatus) return 'This lead asked not to be contacted.';
  if (lead.consentStatus === ConsentStatus.revoked) return 'This lead withdrew consent.';
  if (isInStrategy(lead)) return 'First-contact outreach is still running for this lead.';
  if (OUTCOME_STATUSES.includes(lead.status)) return `Its status is ${lead.status.replace(/_/g, ' ')}, so no sequence starts.`;
  if (!lead.phone) return 'This lead has no phone number to call or text.';
  if (callbackPending(lead, now)) return 'A callback is set for this lead; it comes first.';
  return null;
}

/**
 * Leads that match any of `triggers` right now and could start a sequence today: in Follow-up,
 * not opted out, consent not withdrawn, no callback still ahead (it comes first), and in no live
 * sequence (a lead is in one at a time). With `sequenceId`, leads that already had that sequence,
 * in any state, are left out: starting it again would send them the first steps twice.
 */
export function matchingWhere(
  orgId: string,
  triggers: SequenceTrigger[],
  sequenceId?: string,
  now = new Date(),
  /** Leads listed in Needs review only with notes (FollowupService.noteOnlyLeadIds): they may start too. */
  noteOnly: readonly string[] = [],
): Prisma.LeadWhereInput | null {
  const situations = triggers.map(situationWhere).filter((w): w is Prisma.LeadWhereInput => w !== null);
  if (situations.length === 0) return null;
  return {
    orgId,
    status: LeadStatus.follow_up,
    dncStatus: false,
    consentStatus: { not: ConsentStatus.revoked },
    // Nothing to text or call without one (enrollLeads skips it), so it is not counted as starting.
    phone: { not: null },
    // Waiting in Needs review for a person's decision: not contacted until approved, so not counted as
    // starting. One listed there only with notes ("nothing is running") may start.
    ...(noteOnly.length ? {} : { needsReview: false }),
    // A copy merged into another lead is hidden: the person is counted, and started, once (S5).
    mergedIntoId: null,
    AND: [
      { OR: [{ callbackAt: null }, { callbackAt: { lte: now } }] },
      { OR: situations },
      { enrollments: { none: sequenceId ? { OR: [{ status: { in: LIVE } }, { sequenceId }] } : { status: { in: LIVE } } } },
      ...(noteOnly.length ? [{ OR: [{ needsReview: false }, { id: { in: [...noteOnly] } }] }] : []),
    ],
  };
}

/**
 * Nurture sequences: timed SMS and AI-call steps a lead is enrolled in when
 * the strategy parks them, when a call scores them, or by hand. Each
 * enrolment condition belongs to at most one active sequence per organization.
 */
@Injectable()
export class FollowupService {
  private readonly logger = new Logger(FollowupService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly strategies: StrategyStoreService,
    private readonly state: LeadStateService,
    // Optional for unit and integration suites only, which then count every office as ready; Nest always injects it.
    private readonly creds?: TelnyxCredentialsService,
    // Optional for the same suites (no failed-call retry from a hang-up then); Nest always injects it.
    private readonly calls?: CallQueue,
  ) {}

  /**
   * A follow-up call just ended "failed": the carrier or Telnyx dropped it, so the lead never had a
   * chance to answer. Its one retry is placed PROVIDER_RETRY_MS on, from now, not when the next step
   * comes due (days later, or never for a last step). The same job key and the same step_retry record
   * as the runner's own retry (FollowupRunner.retryFailedCall), so either way it is placed once. Only
   * for the call of the step just before this one, sent in the last 2 hours. True when it was queued.
   */
  async retryFailedCallSoon(orgId: string, leadId: string): Promise<boolean> {
    if (!this.calls) return false;
    const e = await this.prisma.sequenceEnrollment.findFirst({
      where: { orgId, leadId, status: EnrollmentStatus.active },
      select: { id: true, sequenceId: true, currentStep: true, enrolledAt: true, sequence: { select: { steps: true } } },
    });
    if (!e) return false;
    const previousNo = e.currentStep - 1;
    const previous = stepsOf(e.sequence)[previousNo - 1];
    if (!previous || previous.actionType !== 'voice') return false;
    const ofThatStep = [{ payload: { path: ['enrollmentId'], equals: e.id } }, { payload: { path: ['step'], equals: previousNo } }];
    const [sent, tried] = await Promise.all([
      this.prisma.leadEvent.findFirst({
        where: { leadId, type: 'step_sent', channel: 'voice', createdAt: { gte: new Date(Date.now() - 2 * 3_600_000) }, AND: ofThatStep },
        select: { id: true },
      }),
      this.prisma.leadEvent.findFirst({ where: { leadId, type: 'step_retry', channel: 'voice', createdAt: { gte: e.enrolledAt }, AND: ofThatStep }, select: { id: true } }),
    ]);
    if (!sent || tried) return false;
    const at = new Date(Date.now() + PROVIDER_RETRY_MS);
    await this.calls.schedule(
      {
        orgId,
        leadId,
        source: 'followup',
        sequenceId: e.sequenceId,
        enrollmentId: e.id,
        step: previousNo,
        ...(previous.id ? { stepId: previous.id } : {}),
        providerRetry: true,
        ...(previous.voicemail && previous.voicemail !== 'default' ? { voicemail: previous.voicemail } : {}),
        ...(previous.voicePrompt?.trim() ? { context: previous.voicePrompt.trim() } : {}),
      },
      at,
      `followup:${e.id}:${previousNo}:provider-retry`,
    );
    await this.state.record({
      orgId,
      leadId,
      source: 'followup',
      channel: 'voice',
      type: 'step_retry',
      reason: `The call did not go through on the carrier's or provider's side, so it is placed once more in ${PROVIDER_RETRY_MS / 60_000} min`,
      payload: { enrollmentId: e.id, sequenceId: e.sequenceId, step: previousNo, ...(previous.id ? { stepId: previous.id } : {}), attempt: 1 },
    });
    return true;
  }

  /**
   * Whether the office can send a text, or place an AI call, at all (sender-readiness.ts): what the
   * runner holds a step for, and what the list says from the day a lead joins.
   */
  senderReadiness(orgId: string): Promise<SenderReadiness> {
    return this.creds ? senderReadiness(this.prisma, this.creds, orgId) : Promise.resolve(READY);
  }

  /**
   * A number the office's AI may not contact (a country it does not contact, a premium-rate number):
   * the runner would end the sequence on its first step, so the lead is not added at all. An
   * undialable number is left to the time-zone hold, as the runner leaves it.
   */
  private refusalFor(phone: string | null, channel: 'sms' | 'voice', countries: readonly string[]): string | null {
    if (!phone) return null;
    // Test mode does not refuse a lead: its steps only wait on a server set up for testing (the runner).
    const refused = destinationRefusal(phone, countries);
    return refused && refused.kind !== 'invalid' ? refused.reason : null;
  }

  /**
   * Records why a lead is being held back (no time zone, a closed window),
   * once per reason per day: an hourly re-check must not fill the timeline.
   */
  /** True the first time a hold is recorded (one a day per lead and reason), so its gate logs once and whispers after. */
  async holdOnce(orgId: string, leadId: string, reason: string, source: string, channel?: 'sms' | 'voice'): Promise<boolean> {
    const recent = await this.prisma.leadEvent.findFirst({
      where: { leadId, type: 'contact_held', reason, createdAt: { gte: new Date(Date.now() - 24 * 60 * 60_000) } },
      select: { id: true },
    });
    if (recent) return false;
    this.state.quietly({ orgId, leadId, type: 'contact_held', source, reason, ...(channel ? { channel } : {}) });
    return true;
  }

  async guardrailsFor(orgId: string): Promise<Guardrails> {
    // A failed read throws, never falls back to "no rules": consent, limits and quiet hours are the
    // office's compliance settings, and a step sent without them could break the law. The runner takes
    // the error as a passing one and the step waits for its next try (S11).
    const [settings, strategy] = await Promise.all([
      this.prisma.organizationSetting.findUnique({ where: { orgId }, select: { timezone: true } }),
      this.strategies.getStrategy(orgId),
    ]);
    const g = (strategy?.guardrails ?? {}) as { respectQuietHours?: boolean; quietHours?: QuietHours; skipDays?: unknown; limits?: unknown; consent?: unknown };
    return {
      timeZone: settings?.timezone ?? 'UTC',
      quiet: quietHoursOf(g),
      skipDays: skipDaysOf(g.skipDays),
      limits: limitsOf(g.limits),
      consent: consentPolicyOf(g.consent),
    };
  }

  /**
   * When our next call or text to the lead may go: now, or in the next day's
   * contact window when today's limit is used, or a few minutes on when the
   * same number on another lead was just reached (DUPLICATE_GAP_MINUTES). Texts
   * count the journey's own (strategy and sequence steps), not the AI's chat
   * replies; calls count every call placed. Both count per phone, across every
   * lead with it: a person who filled in two forms still gets one day's worth.
   * The day a limit counts, and the day it rolls over to, are the LEAD's; the
   * organization's only while the lead has no usable zone.
   */
  async contactSlot(orgId: string, leadId: string, channel: 'sms' | 'voice', now = new Date()): Promise<{ at: Date; reason: string | null }> {
    const g = await this.guardrailsFor(orgId);
    const lead = await this.prisma.lead.findFirst({ where: { id: leadId, orgId }, select: { timezone: true, normalizedPhone: true } });
    const limit = channel === 'voice' ? g.limits.callsPerDay : g.limits.smsPerDay;
    // No limit to count and no other lead that could share the number: nothing to wait for.
    if (!limit && !lead?.normalizedPhone) return { at: now, reason: null };
    const timeZone = (lead && contactZone(leadZone(lead))) ?? g.timeZone;
    const dayStart = new Date(now.getTime() - minutesOfDay(timeZone, now) * 60_000 - (now.getTime() % 60_000));
    const who = lead?.normalizedPhone ? { lead: { orgId, normalizedPhone: lead.normalizedPhone } } : { leadId };
    // The same number on another lead record: the only touches the duplicate gap looks at.
    const others = lead?.normalizedPhone ? { lead: { orgId, normalizedPhone: lead.normalizedPhone }, leadId: { not: leadId } } : null;
    const [sentToday, last] =
      channel === 'voice'
        ? await Promise.all([
            limit ? this.prisma.call.count({ where: { ...who, providerCallId: { not: null }, createdAt: { gte: dayStart } } }) : 0,
            others ? this.prisma.call.findFirst({ where: { ...others, providerCallId: { not: null } }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } }) : null,
          ])
        : await Promise.all([
            limit ? this.prisma.leadEvent.count({ where: { ...who, type: 'step_sent', channel: 'sms', createdAt: { gte: dayStart } } }) : 0,
            others ? this.prisma.leadEvent.findFirst({ where: { ...others, type: 'step_sent', channel: 'sms' }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } }) : null,
          ]);
    const tomorrow = nextContactAt(timeZone, g.quiet, g.skipDays, nextLocalMidnight(timeZone, now));
    return limitSlot({ channel, now, limits: g.limits, sentToday, otherLeadAt: last?.createdAt ?? null, tomorrow });
  }

  /** Not every follow-up reason has a trigger (a canceled meeting has none yet); those find no sequence. */
  async sequenceForTrigger(orgId: string, trigger: SequenceTrigger): Promise<string | undefined> {
    if (!(Object.values(SequenceTrigger) as string[]).includes(trigger)) return undefined;
    const sequence = await this.prisma.sequence.findFirst({
      where: { orgId, status: SequenceStatus.active, triggers: { has: trigger } },
      select: { code: true },
    });
    return sequence?.code;
  }

  /**
   * Enrols one lead, unless it is do-not-contact, still in the strategy, or already in a sequence.
   * `resume`: where sequences the lead just left stood (a call ended them). When this is one of them,
   * the lead goes on from that step rather than from the first, so it never gets the first text twice.
   */
  async enroll(orgId: string, leadId: string, code: string, opts: { resume?: StoppedPlace[]; actor?: Actor } = {}): Promise<boolean> {
    const lead = await this.prisma.lead.findFirst({
      where: { id: leadId, orgId },
      select: { dncStatus: true, status: true, firstContactAt: true, automationPaused: true, needsReview: true, reviewReasons: true, callbackAt: true, consentStatus: true, phone: true },
    });
    // Withdrawn consent: never enrolled. Pending consent does not hold a lead back (lead/consent.ts): a
    // lead typed in by hand without it is paused by consent review, and the runner pauses its steps.
    if (!lead || lead.dncStatus || lead.consentStatus === ConsentStatus.revoked || isInStrategy(lead)) return false;
    // Waiting for a person's decision means no contact: it joins when someone approves it (rejoinAfterReview
    // runs after the flag is cleared). Listed only with notes ("nothing is running"), it joins as usual.
    if (reviewHolds(lead)) {
      this.logger.log(`lead ${leadId} not enrolled into ${code}: it is waiting in Needs review`);
      return false;
    }
    // A result was reached (booked, hot, not interested, closed...): no sales sequence starts on it by itself.
    if (OUTCOME_STATUSES.includes(lead.status)) {
      this.logger.log(`lead ${leadId} not enrolled into ${code}: its status is ${lead.status}`);
      return false;
    }
    // The lead asked to be called at a set time: nothing else contacts them before it.
    if (callbackPending(lead)) {
      this.logger.log(`lead ${leadId} not enrolled into ${code}: a callback is due ${lead.callbackAt?.toISOString()}`);
      return false;
    }
    const sequence = await this.prisma.sequence.findFirst({ where: { orgId, code, status: SequenceStatus.active } });
    const steps = sequence ? stepsOf(sequence) : [];
    if (!sequence || steps.length === 0) return false;

    // Back in a sequence it left part-way: on from where it was; past the last step, into the close-out wait.
    const from = Math.max(1, opts.resume?.find((r) => r.sequenceId === sequence.id)?.currentStep ?? (await this.resumableStep(leadId, sequence.id)) ?? 1);
    const step = steps[from - 1];
    const refused = lead.phone ? this.refusalFor(lead.phone, step?.actionType ?? 'sms', await orgContactCountries(this.prisma, orgId)) : null;
    if (refused) {
      this.logger.log(`lead ${leadId} not enrolled into ${code}: ${refused}`);
      return false;
    }
    const due = step ? await this.dueAt(orgId, step.delayMinutes) : new Date(Date.now() + sequence.closeOutHours * 3_600_000);
    const currentStep = step ? from : steps.length + 1;
    // Its outreach is paused: it joins paused, so the list says so from today, and its first step keeps
    // its due time for when outreach is resumed (resumeForLead).
    const status = lead.automationPaused ? EnrollmentStatus.paused : EnrollmentStatus.active;
    // A person's approval put it back (rejoinAfterReview): said as theirs in the history and on the row.
    const byUser = opts.actor?.type === 'user' && opts.actor.id ? opts.actor.id : null;
    try {
      await this.prisma.$transaction(async (tx) => {
        const created = await tx.sequenceEnrollment.create({
          data: { orgId, leadId, sequenceId: sequence.id, currentStep, status, nextActionAt: due, ...(byUser ? { enrolledBy: 'manual', enrolledByUserId: byUser } : {}) },
          select: MOVED,
        });
        const why = status === EnrollmentStatus.paused ? 'joined_paused' : from > 1 ? 'resumed_where_it_left_off' : 'enrolled';
        await this.logMoves(tx, [created], 'enrolled', why, { to: status, actor: opts.actor, extra: { resumed: from > 1, dueAt: due.toISOString() } });
        if ((lead.reviewReasons ?? []).some((r) => NOTHING_RUNNING_NOTES.includes(r))) await this.clearNothingRunningNotes(tx, [leadId]);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return false;
      throw error;
    }
    this.logger.log(`enrolled lead ${leadId} into ${code} at step ${currentStep}, due ${due.toISOString()}${status === EnrollmentStatus.paused ? ' (paused: its outreach is paused)' : ''}`);
    return true;
  }

  /**
   * The step the lead's last time in this sequence stopped at, when that is one to go on from
   * (RESUMABLE_STOPS, recent); null to start at the first step.
   */
  private async resumableStep(leadId: string, sequenceId: string, now = Date.now()): Promise<number | null> {
    const last = await this.prisma.sequenceEnrollment.findFirst({
      where: { leadId, sequenceId },
      orderBy: { enrolledAt: 'desc' },
      select: { status: true, stoppedReason: true, stoppedAt: true, currentStep: true },
    });
    const resumable =
      last?.status === EnrollmentStatus.stopped &&
      (RESUMABLE_STOPS as readonly string[]).includes(last.stoppedReason ?? '') &&
      !!last.stoppedAt &&
      now - last.stoppedAt.getTime() < RESUME_WITHIN_MS;
    return resumable ? last.currentStep : null;
  }

  /**
   * Leads in Follow-up that are listed in Needs review only with notes (review-hold.ts): nothing holds
   * them, so they count as "matching today" and may start a sequence. The ones waiting for a person's
   * decision are not returned.
   */
  private async noteOnlyLeadIds(orgId: string): Promise<string[]> {
    const rows = await this.prisma.lead.findMany({
      where: { orgId, status: LeadStatus.follow_up, needsReview: true, reviewReasons: { hasSome: [...REVIEW_NOTES] } },
      select: { id: true, needsReview: true, reviewReasons: true },
      take: 5000,
    });
    return rows.filter((l) => l.needsReview && !reviewHolds(l)).map((l) => l.id);
  }

  /**
   * A lead that just joined a sequence is no longer one "nothing is running" for: those notes come off,
   * and it leaves Needs review when no other reason is left. Otherwise the Leads page would list a lead
   * as waiting while its sequence texts and calls it (QA M-9).
   */
  private async clearNothingRunningNotes(tx: Prisma.TransactionClient, leadIds: readonly string[]): Promise<void> {
    if (leadIds.length === 0) return;
    const notes = [...NOTHING_RUNNING_NOTES];
    await tx.$executeRaw`
      UPDATE leads AS l
         SET review_reasons = ARRAY(SELECT r FROM unnest(l.review_reasons) AS r WHERE r <> ALL(${notes}::text[])),
             needs_review = EXISTS (SELECT 1 FROM unnest(l.review_reasons) AS r WHERE r <> ALL(${notes}::text[])),
             updated_at = now()
       WHERE l.id = ANY(${[...leadIds]}::uuid[]) AND l.needs_review AND l.review_reasons && ${notes}::text[]`;
  }

  /** Puts a review flag on the lead (once), so a person sees why it needs them in the lead list. */
  async flagForPerson(leadId: string, reason: string): Promise<void> {
    const lead = await this.prisma.lead.findUnique({ where: { id: leadId }, select: { reviewReasons: true, needsReview: true } });
    if (!lead || (lead.needsReview && lead.reviewReasons.includes(reason))) return;
    await this.prisma.lead.update({
      where: { id: leadId },
      data: { needsReview: true, ...(lead.reviewReasons.includes(reason) ? {} : { reviewReasons: { push: reason } }) },
    });
  }

  /**
   * The one rule for follow-up: a lead in Follow-up has a sequence running, a callback ahead, or a
   * flag for a person. Called where something just ended a lead's sequence and may have put nothing
   * in its place; flags it with `reason` when nothing runs. An opted-out, merged or taken-over lead
   * is left alone (nothing should run, or a person already has it).
   */
  async flagIfNothingRuns(orgId: string, leadId: string, reason: string): Promise<boolean> {
    const lead = await this.prisma.lead.findFirst({
      where: { id: leadId, orgId },
      select: { status: true, dncStatus: true, mergedIntoId: true, takenOverById: true, callbackAt: true, consentStatus: true },
    });
    if (!lead || lead.status !== LeadStatus.follow_up || lead.dncStatus || lead.mergedIntoId || lead.takenOverById) return false;
    if (lead.consentStatus === ConsentStatus.revoked || callbackPending(lead)) return false;
    if (await this.liveEnrollment(orgId, leadId)) return false;
    await this.flagForPerson(leadId, reason);
    this.logger.log(`lead ${leadId} is in Follow-up with nothing running: flagged (${reason})`);
    return true;
  }

  /** The sequence the lead's situation (follow-up reason, then temperature) puts it in, if one is live. */
  async sequenceCodeFor(orgId: string, lead: { followUpReason: FollowUpReason | null; temperature: string | null }): Promise<string | undefined> {
    for (const trigger of situationTriggers(lead)) {
      const code = await this.sequenceForTrigger(orgId, trigger);
      if (code) return code;
    }
    return undefined;
  }

  /**
   * Where each lead's last time in `sequenceId` stopped part-way (any reason, within RESUME_WITHIN_MS),
   * so a lead put back by a person goes on from there and never gets its first steps twice. One that
   * ran to its end starts again: that is what a person asks for by adding it once more.
   */
  private async lastStoppedPlaces(sequenceId: string, leadIds: readonly string[], now = Date.now()): Promise<Map<string, number>> {
    if (!leadIds.length) return new Map();
    const rows = await this.prisma.sequenceEnrollment.findMany({
      where: { sequenceId, leadId: { in: [...leadIds] } },
      orderBy: { enrolledAt: 'desc' },
      select: { leadId: true, status: true, stoppedAt: true, currentStep: true },
    });
    const places = new Map<string, number>();
    const seen = new Set<string>();
    for (const r of rows) {
      if (seen.has(r.leadId)) continue;
      seen.add(r.leadId);
      if (r.status === EnrollmentStatus.stopped && r.stoppedAt && now - r.stoppedAt.getTime() < RESUME_WITHIN_MS && r.currentStep > 1) places.set(r.leadId, r.currentStep);
    }
    return places;
  }

  /**
   * Approved at Needs review with a flag that means its sequence was taken away (REJOIN_ON_APPROVE):
   * it goes back into the live sequence for its situation, on from where it stopped if that was this
   * sequence. `noSequence` when none is live for it (Follow-ups → Not in a sequence lists it); null
   * when approving does not put leads back (another flag, not in Follow-up, already in one).
   */
  async rejoinAfterReview(orgId: string, leadId: string, reasons: readonly string[], userId: string): Promise<{ sequenceName: string } | { noSequence: true } | null> {
    if (!reasons.some((r) => REJOIN_ON_APPROVE.includes(r))) return null;
    const lead = await this.prisma.lead.findFirst({ where: { id: leadId, orgId }, select: { status: true, followUpReason: true, temperature: true } });
    if (lead?.status !== LeadStatus.follow_up || (await this.liveEnrollment(orgId, leadId))) return null;
    const code = await this.sequenceCodeFor(orgId, lead);
    if (!code) return { noSequence: true };
    const sequence = await this.prisma.sequence.findFirst({ where: { orgId, code, status: SequenceStatus.active }, select: { id: true, name: true } });
    if (!sequence) return { noSequence: true };
    const place = (await this.lastStoppedPlaces(sequence.id, [leadId])).get(leadId);
    const joined = await this.enroll(orgId, leadId, code, {
      resume: place ? [{ sequenceId: sequence.id, currentStep: place }] : undefined,
      actor: { type: ActorType.user, id: userId },
    });
    return joined ? { sequenceName: sequence.name } : null;
  }

  /** The office's live sequences, as a lead may be added to them, and the one for each situation. */
  private async liveOptions(orgId: string): Promise<SequenceOption[]> {
    const rows = await this.prisma.sequence.findMany({
      where: { orgId, status: SequenceStatus.active },
      orderBy: { createdAt: 'asc' },
      select: { id: true, name: true, triggers: true, steps: true },
    });
    return rows.filter((s) => stepsOf(s).length > 0).map((s) => ({ id: s.id, name: s.name, triggers: s.triggers }));
  }

  /**
   * Where one lead stands for follow-up, for its page: the sequence it is in, or the live ones it may
   * be added to (the one for its situation first) and, when it may not, why. Same rules as enrollLeads.
   */
  async leadPlace(orgId: string, leadId: string, scope: Prisma.LeadWhereInput = {}): Promise<LeadSequencePlace> {
    const lead = await this.prisma.lead.findFirst({
      where: { AND: [{ id: leadId, orgId }, scope] },
      select: {
        status: true,
        followUpReason: true,
        temperature: true,
        dncStatus: true,
        consentStatus: true,
        firstContactAt: true,
        automationPaused: true,
        callbackAt: true,
        phone: true,
        mergedIntoId: true,
      },
    });
    if (!lead) throw new AppError('NOT_FOUND', 'No such lead');
    const [live, options] = await Promise.all([
      this.prisma.sequenceEnrollment.findFirst({
        where: { orgId, leadId, status: { in: LIVE } },
        select: { id: true, sequenceId: true, status: true, sequence: { select: { name: true } } },
      }),
      this.liveOptions(orgId),
    ]);
    const suggested = situationTriggers(lead)
      .map((t) => options.find((o) => o.triggers.includes(t)))
      .find(Boolean);
    return {
      live: live ? { enrollmentId: live.id, sequenceId: live.sequenceId, sequenceName: live.sequence.name, paused: live.status === EnrollmentStatus.paused } : null,
      blocked: live ? null : joinBlock(lead),
      suggestedId: suggested?.id ?? null,
      options,
    };
  }

  /**
   * Leads in Follow-up with nothing running: no live sequence, no callback ahead, not opted out,
   * merged or taken over by an agent. Newest change first, at most `limit`, with the total.
   */
  async notRunning(orgId: string, limit: number, scope: Prisma.LeadWhereInput = {}): Promise<{ total: number; leads: NotRunningLead[] }> {
    const now = new Date();
    const where: Prisma.LeadWhereInput = {
      AND: [
        {
          orgId,
          status: LeadStatus.follow_up,
          dncStatus: false,
          mergedIntoId: null,
          takenOverById: null,
          consentStatus: { not: ConsentStatus.revoked },
          OR: [{ callbackAt: null }, { callbackAt: { lte: now } }],
          enrollments: { none: { status: { in: LIVE } } },
        },
        scope,
      ],
    };
    const [total, rows, options] = await Promise.all([
      this.prisma.lead.count({ where }),
      this.prisma.lead.findMany({
        where,
        orderBy: { updatedAt: 'desc' },
        take: Math.min(Math.max(limit, 1), 200),
        select: {
          id: true,
          firstName: true,
          lastName: true,
          phone: true,
          followUpReason: true,
          temperature: true,
          automationPaused: true,
          needsReview: true,
          reviewReasons: true,
          enrollments: {
            orderBy: { enrolledAt: 'desc' },
            take: 1,
            select: { status: true, stoppedReason: true, stoppedAt: true, completedAt: true, sequence: { select: { name: true } } },
          },
        },
      }),
      this.liveOptions(orgId),
    ]);
    const leads = rows.map((l): NotRunningLead => {
      const triggers = situationTriggers(l);
      const last = l.enrollments[0];
      const suggested = triggers.map((t) => options.find((o) => o.triggers.includes(t))).find(Boolean);
      return {
        leadId: l.id,
        leadName: fullName(l.firstName, l.lastName, 'Unknown lead'),
        leadPhone: l.phone,
        situation: situationOf(l),
        paused: l.automationPaused,
        // Only a lead waiting for a decision is sent to its page to be approved; one listed with notes alone can be added here.
        needsReview: reviewHolds(l),
        last: last
          ? { sequenceName: last.sequence?.name ?? null, status: last.status, reason: last.stoppedReason, at: (last.stoppedAt ?? last.completedAt)?.toISOString() ?? null }
          : null,
        suggestedId: suggested?.id ?? null,
      };
    });
    return { total, leads };
  }

  async stopForLead(
    orgId: string,
    leadId: string,
    reason: string,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<number> {
    const moved = await this.stopWhere(db, { orgId, leadId, status: { in: LIVE } }, reason.slice(0, 100));
    return moved.length;
  }

  /**
   * Stops every live enrolment `where` matches, each one only if it is still live when the update
   * runs, and logs one sequence_stopped event for each, in the same transaction.
   */
  private async stopWhere(
    db: Db,
    where: Prisma.SequenceEnrollmentWhereInput,
    reason: string,
    opts: { actor?: Actor; source?: string; callId?: string | null } = {},
  ): Promise<MovedEnrollment[]> {
    const run = async (tx: Db) => {
      const before = await tx.sequenceEnrollment.findMany({ where: { ...where, status: { in: LIVE } }, select: { id: true, status: true } });
      if (!before.length) return [];
      const moved = await tx.sequenceEnrollment.updateManyAndReturn({
        where: { id: { in: before.map((b) => b.id) }, status: { in: LIVE } },
        data: { status: EnrollmentStatus.stopped, stoppedAt: new Date(), stoppedReason: reason, nextActionAt: null, lockedBy: null, lockedAt: null },
        select: MOVED,
      });
      const from = new Map(before.map((b) => [b.id, b.status]));
      for (const status of LIVE) {
        await this.logMoves(tx, moved.filter((m) => from.get(m.id) === status), EnrollmentStatus.stopped, reason, { from: status, to: EnrollmentStatus.stopped, ...opts });
      }
      return moved;
    };
    return db === this.prisma ? this.prisma.$transaction(run) : run(db);
  }

  /**
   * One lead event per enrolment that moved (sequence_enrolled, _paused, _resumed, _stopped,
   * _completed), with the reason, so the lead's history says what happened to its sequence and
   * why. Written with the move, in the same transaction.
   */
  async logMoves(
    db: Db,
    rows: MovedEnrollment[],
    kind: keyof typeof LIFECYCLE_EVENT,
    reasonCode: string,
    opts: {
      from?: EnrollmentStatus;
      to: EnrollmentStatus;
      actor?: Actor;
      source?: string;
      extra?: Record<string, Prisma.InputJsonValue>;
      /** Said in place of the reason code's usual text, when there is more to say (which country, which call). */
      reason?: string;
      /** The call that caused the move, linked on the history line. */
      callId?: string | null;
    },
  ): Promise<void> {
    if (!rows.length) return;
    const actor = opts.actor ?? { type: 'system' as const };
    await db.leadEvent.createMany({
      data: rows.map((r) => ({
        orgId: r.orgId,
        leadId: r.leadId,
        type: LIFECYCLE_EVENT[kind],
        source: (opts.source ?? 'followup').slice(0, 30),
        actorType: actor.type,
        actorId: actor.id ?? null,
        reason: (opts.reason ?? stopReasonText(reasonCode)).slice(0, 2000),
        ...(opts.callId ? { callId: opts.callId } : {}),
        payload: {
          enrollmentId: r.id,
          sequenceId: r.sequenceId,
          step: r.currentStep,
          ...(opts.from ? { from: opts.from } : {}),
          to: opts.to,
          reasonCode,
          ...(opts.extra ?? {}),
        },
      })),
    });
  }

  /**
   * The lead talked on a call: the sequence they were in ends now, as the runner would end it at its
   * next step ('lead_talked'), so the call's score can move them into the sequence for what they said
   * (a lead is in one sequence at a time). Only one that began before the call: the same call can be
   * scored twice, and the sequence its first score started keeps running. Returns where each stood.
   */
  async stopForConversation(orgId: string, leadId: string, callStartedAt: Date, callId: string | null = null): Promise<StoppedPlace[]> {
    const moved = await this.stopWhere(this.prisma, { orgId, leadId, enrolledAt: { lt: callStartedAt } }, 'lead_talked', { source: 'scoring', callId });
    return moved.map(({ sequenceId, currentStep }) => ({ sequenceId, currentStep }));
  }

  /** Ends every live sequence of the lead and returns where each stood, so the one it goes to next can resume (enroll). */
  async stopLive(orgId: string, leadId: string, reason: (typeof RESUMABLE_STOPS)[number], opts: { source?: string } = {}): Promise<StoppedPlace[]> {
    const moved = await this.stopWhere(this.prisma, { orgId, leadId }, reason, opts);
    return moved.map(({ sequenceId, currentStep }) => ({ sequenceId, currentStep }));
  }

  /** The lead's live sequence, if any (a lead is in one at a time). */
  liveEnrollment(orgId: string, leadId: string) {
    return this.prisma.sequenceEnrollment.findFirst({
      where: { orgId, leadId, status: { in: LIVE } },
      select: { id: true, sequenceId: true, currentStep: true, sequence: { select: { code: true } } },
    });
  }

  async pauseForLead(orgId: string, leadId: string, db: Prisma.TransactionClient | PrismaService = this.prisma, reason = 'outreach_paused'): Promise<number> {
    const run = async (tx: Db) => {
      const moved = await tx.sequenceEnrollment.updateManyAndReturn({
        where: { orgId, leadId, status: EnrollmentStatus.active },
        // The due time is kept: on resume a step still ahead keeps its day (and a live edit of the
        // sequence moves it meanwhile), so a pause never makes the next step go out early.
        data: { status: EnrollmentStatus.paused, lockedBy: null, lockedAt: null },
        select: MOVED,
      });
      await this.logMoves(tx, moved, EnrollmentStatus.paused, reason, { from: EnrollmentStatus.active, to: EnrollmentStatus.paused });
      return moved.length;
    };
    return db === this.prisma ? this.prisma.$transaction(run) : run(db);
  }

  /**
   * Paused enrolments go on from their current step. A step still due after `at` keeps its time (the
   * pause kept it; one that joined paused kept its first step's); one whose time passed during the
   * pause, or that has none, is due at `at` (the next allowed minute), never all at once before it.
   */
  async resumeForLead(orgId: string, leadId: string, at: Date, db: Prisma.TransactionClient | PrismaService = this.prisma): Promise<number> {
    const run = async (tx: Db) => {
      const data = { status: EnrollmentStatus.active, attempts: 0, lockedBy: null, lockedAt: null };
      const kept = await tx.sequenceEnrollment.updateManyAndReturn({
        where: { orgId, leadId, status: EnrollmentStatus.paused, nextActionAt: { gt: at } },
        data,
        select: { ...MOVED, nextActionAt: true },
      });
      const moved = await tx.sequenceEnrollment.updateManyAndReturn({
        where: { orgId, leadId, status: EnrollmentStatus.paused },
        data: { ...data, nextActionAt: at },
        select: MOVED,
      });
      for (const k of kept) {
        await this.logMoves(tx, [k], 'resumed', 'outreach_resumed', { from: EnrollmentStatus.paused, to: EnrollmentStatus.active, extra: { dueAt: k.nextActionAt!.toISOString() } });
      }
      await this.logMoves(tx, moved, 'resumed', 'outreach_resumed', { from: EnrollmentStatus.paused, to: EnrollmentStatus.active, extra: { dueAt: at.toISOString() } });
      return kept.length + moved.length;
    };
    return db === this.prisma ? this.prisma.$transaction(run) : run(db);
  }

  async createSequence(orgId: string, input: CreateSequenceDto) {
    const status = input.status ?? SequenceStatus.active;
    const triggers = input.enrollTriggers ?? [];
    assertNoNewHotTrigger(triggers);
    const created = await this.prisma.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      // No code given: one is made from the name, with a number added when the organization already uses it.
      const code =
        input.code ??
        freeCode(codeFromName(input.name), new Set((await tx.sequence.findMany({ where: { orgId }, select: { code: true } })).map((s) => s.code)));
      const existing = await tx.sequence.findFirst({ where: { orgId, code }, select: { name: true, status: true } });
      if (existing) {
        throw new AppError(
          'CONFLICT',
          existing.status === SequenceStatus.archived
            ? `The archived sequence "${existing.name}" already uses that code. Pick another.`
            : `"${existing.name}" already uses that code.`,
        );
      }
      await this.assertNameFree(tx, orgId, input.name);
      if (status === SequenceStatus.active) {
        if (input.steps.length === 0) throw new AppError('VALIDATION_ERROR', LIVE_NEEDS_A_STEP, [{ path: 'steps', message: LIVE_NEEDS_A_STEP }]);
        await this.assertTriggersFree(tx, orgId, triggers);
      }
      return tx.sequence.create({
        data: {
          orgId,
          code,
          name: input.name,
          description: input.description ?? null,
          status,
          ...(status === SequenceStatus.active ? { launchedAt: new Date() } : {}),
          triggers,
          steps: toSteps(input.steps) as unknown as Prisma.InputJsonArray,
          ...(input.closeOutHours !== undefined ? { closeOutHours: input.closeOutHours } : {}),
          ...(input.closeOutUnresponsive !== undefined ? { closeOutUnresponsive: input.closeOutUnresponsive } : {}),
        },
        select: { id: true },
      });
    });
    return this.getSequence(orgId, created.id);
  }

  async updateSequence(orgId: string, id: string, input: UpdateSequenceDto) {
    await this.prisma.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      const current = await this.owned(orgId, id, tx);
      const status = input.status ?? current.status;
      const triggers = input.enrollTriggers ?? current.triggers;
      assertNoNewHotTrigger(triggers, current.triggers);
      // Only a rename is checked: a sequence that shared a name before this rule can still be saved.
      if (input.name !== undefined && input.name !== current.name) await this.assertNameFree(tx, orgId, input.name, id);
      if (status === SequenceStatus.active) {
        if (stepsOf(current).length === 0) throw new AppError('VALIDATION_ERROR', LIVE_NEEDS_A_STEP, [{ path: 'status', message: LIVE_NEEDS_A_STEP }]);
        // Switching it on: a text saved before saving refused unknown placeholders is caught here (QA M-8).
        // Not on other edits of a live sequence: a rename must not be refused for its texts.
        if (input.status === SequenceStatus.active && current.status !== SequenceStatus.active) {
          stepsOf(current).forEach((step, i) => {
            const bad = step.actionType === 'sms' ? badPlaceholders(step.messageTemplate ?? '') : [];
            if (!bad.length) return;
            const message = badPlaceholderMessage(i + 1, bad);
            throw new AppError('VALIDATION_ERROR', message, [{ path: `steps.${i}.messageTemplate`, message }]);
          });
        }
        // "Move it here": the categories asked for leave the other live sequences first, in this transaction.
        const take = (input.takeTriggers ?? []).filter((t) => triggers.includes(t));
        if (take.length) await this.releaseTriggers(tx, orgId, take, id);
        await this.assertTriggersFree(tx, orgId, triggers, id);
      }
      await tx.sequence.update({
        where: { id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          // Its first time live: turned off later, it is paused, not a draft.
          ...(input.status === SequenceStatus.active && !current.launchedAt ? { launchedAt: new Date() } : {}),
          ...(input.enrollTriggers !== undefined ? { triggers: input.enrollTriggers } : {}),
          ...(input.closeOutHours !== undefined ? { closeOutHours: input.closeOutHours } : {}),
          ...(input.closeOutUnresponsive !== undefined ? { closeOutUnresponsive: input.closeOutUnresponsive } : {}),
        },
      });
    });
    return this.getSequence(orgId, id);
  }

  /**
   * Every lead in the sequence (running or paused) keeps its place, by step id (remapStep): a step
   * added, removed or moved never makes it get a step twice or skip one it was waiting for. Under
   * the organization lock, so two people saving at once go one after the other.
   */
  async replaceSteps(orgId: string, id: string, input: ReplaceStepsDto, userId: string | null = null) {
    const steps = toSteps(input.steps);
    // Read outside the transaction, which holds the organization lock: only needed if a lead's day moves.
    const rules = await this.guardrailsFor(orgId);
    const rescheduled = await this.prisma.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      const current = await this.owned(orgId, id, tx);
      if (steps.length === 0 && current.status === SequenceStatus.active) {
        throw new AppError('VALIDATION_ERROR', 'A live sequence needs at least one step.', [{ path: 'steps', message: 'A live sequence needs at least one step.' }]);
      }
      const before = stepsOf(current);
      // A new version: every step a lead is sent from now on records it, so the history says which wording they got.
      await tx.sequence.update({ where: { id }, data: { steps: steps as unknown as Prisma.InputJsonArray, version: { increment: 1 } } });
      // Read before the renumbering below: each shift is worked out from the step the lead was waiting for.
      const shifts = await this.dayShifts(tx, orgId, id, before, steps, rules);
      const places = await tx.sequenceEnrollment.groupBy({ by: ['currentStep'], where: { orgId, sequenceId: id, status: { in: LIVE } } });
      const moves = places.map(({ currentStep }) => ({ from: currentStep, to: remapStep(before, steps, currentStep) })).filter((m) => m.from !== m.to);
      if (moves.length === 0) return this.applyShifts(tx, orgId, id, shifts, userId);
      // Every step it was still to get was removed: it gets the sequence's full wait to answer, from now.
      const intoCloseOut = moves.filter((m) => m.from <= before.length && m.to > steps.length).map((m) => m.from);
      const closeOutAt = new Date(Date.now() + current.closeOutHours * 3_600_000);
      const nextAction = intoCloseOut.length
        ? Prisma.sql`CASE WHEN status = 'active' AND current_step IN (${Prisma.join(intoCloseOut)}) THEN GREATEST(next_action_at, ${closeOutAt}) ELSE next_action_at END`
        : Prisma.sql`next_action_at`;
      // One statement, so a lead moved from step 2 to 3 is not moved again with those on step 3.
      await tx.$executeRaw`
        UPDATE sequence_enrollments
           SET current_step = CASE current_step ${Prisma.join(
             moves.map((m) => Prisma.sql`WHEN ${m.from}::int THEN ${m.to}::int`),
             ' ',
           )} END,
               next_action_at = ${nextAction},
               updated_at = now()
         WHERE organization_id = ${orgId}::uuid AND sequence_id = ${id}::uuid AND status IN ('active', 'paused')
           AND current_step IN (${Prisma.join(moves.map((m) => m.from))})`;
      return this.applyShifts(tx, orgId, id, shifts, userId);
    });
    // `rescheduled`: how many leads already in it had their next step moved to its new day, for the save message.
    return { ...(await this.getSequence(orgId, id)), rescheduled };
  }

  /**
   * The new due time of every lead in the sequence whose next step is now on a different day.
   * The builder sets each step on "Day N" after the lead joins, so a lead's next step moves by
   * as much as that step's day moved: Day 7 made Day 9 is two days later, and a step put in front
   * of it is due on its own day. Moving a step the lead already had changes nothing for them.
   * The shift is added to the time the lead is due now, so a wait it was already given (quiet
   * hours, a chat still going) is kept. A day that has already passed goes at the next allowed
   * time, never before now. A lead mid-step (a call being placed, a retry) is left alone.
   */
  private async dayShifts(
    tx: Prisma.TransactionClient,
    orgId: string,
    sequenceId: string,
    before: SequenceStep[],
    after: SequenceStep[],
    { timeZone, quiet, skipDays }: Guardrails,
  ): Promise<DayShift[]> {
    const dayBefore = stepMinutes(before);
    const dayAfter = stepMinutes(after);
    const rows = await tx.sequenceEnrollment.findMany({
      where: { orgId, sequenceId, status: { in: LIVE }, lockedBy: null, attempts: 0, nextActionAt: { not: null }, currentStep: { lte: before.length } },
      select: { id: true, leadId: true, currentStep: true, nextActionAt: true },
    });
    const now = new Date();
    const moved = rows.flatMap((row) => {
      const to = remapStep(before, after, row.currentStep);
      // Every step still to come was removed: the close-out wait (replaceSteps) decides its time.
      if (to > after.length) return [];
      const shift = dayAfter[to - 1] - dayBefore[row.currentStep - 1];
      return shift === 0 ? [] : [{ id: row.id, leadId: row.leadId, step: to, channel: after[to - 1].actionType, at: new Date(row.nextActionAt!.getTime() + shift * 60_000) }];
    });
    return moved.map(({ at, ...rest }) => {
      const passed = at <= now;
      return { ...rest, at: nextContactAt(timeZone, quiet, skipDays, passed ? now : at), now: passed };
    });
  }

  private async applyShifts(tx: Prisma.TransactionClient, orgId: string, sequenceId: string, shifts: DayShift[], userId: string | null) {
    for (let i = 0; i < shifts.length; i += 1000) {
      const part = shifts.slice(i, i + 1000);
      await tx.$executeRaw`
        UPDATE sequence_enrollments e
           SET next_action_at = v.at, updated_at = now()
          FROM (VALUES ${Prisma.join(part.map((x) => Prisma.sql`(${x.id}::uuid, ${x.at}::timestamptz)`))}) AS v(id, at)
         WHERE e.id = v.id AND e.organization_id = ${orgId}::uuid AND e.sequence_id = ${sequenceId}::uuid AND e.locked_by IS NULL`;
    }
    if (shifts.length) {
      // The lead's history says why its next step's date changed, and who changed it.
      await tx.leadEvent.createMany({
        data: shifts.map((x) => ({
          orgId,
          leadId: x.leadId,
          type: 'sequence_rescheduled',
          source: 'followup',
          channel: x.channel,
          actorType: userId ? ActorType.user : ActorType.system,
          actorId: userId,
          reason: x.now
            ? "The sequence was edited and this step's new day has already passed, so it goes at the next allowed time"
            : 'The sequence was edited, so this step moved to its new day',
          payload: { sequenceId, enrollmentId: x.id, step: x.step, at: x.at.toISOString() },
        })),
      });
      this.logger.log(`sequence ${sequenceId}: ${shifts.length} lead(s) moved to the new step days`);
    }
    return { moved: shifts.length, now: shifts.filter((x) => x.now).length };
  }

  async archiveSequence(orgId: string, id: string) {
    await this.owned(orgId, id);
    const stopped = await this.prisma.$transaction(async (tx) => {
      const moved = await this.stopWhere(tx, { orgId, sequenceId: id }, 'sequence_archived');
      await tx.sequence.update({ where: { id }, data: { status: SequenceStatus.archived } });
      // Left in Follow-up with nothing running, they would wait forever: each goes to Needs review instead.
      const leadIds = [...new Set(moved.map((m) => m.leadId))];
      if (leadIds.length) {
        await tx.$executeRaw`
          UPDATE leads
             SET needs_review = true,
                 review_reasons = CASE WHEN ${SEQUENCE_DELETED_REVIEW} = ANY(review_reasons) THEN review_reasons
                                       ELSE array_append(review_reasons, ${SEQUENCE_DELETED_REVIEW}) END,
                 updated_at = now()
           WHERE organization_id = ${orgId}::uuid AND id IN (${Prisma.join(leadIds.map((l) => Prisma.sql`${l}::uuid`))})`;
      }
      return moved.length;
    });
    return { archived: true, stoppedEnrollments: stopped };
  }

  /** `scope` narrows to the leads the caller may see (ownLeadsOnly); empty for the whole office. */
  async previewFilter(orgId: string, filter: LeadFilterDto, scope: Prisma.LeadWhereInput = {}) {
    const where: Prisma.LeadWhereInput = { AND: [this.leadWhere(orgId, filter), scope] };
    const [total, rows] = await Promise.all([
      this.prisma.lead.count({ where }),
      this.prisma.lead.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: 25,
        select: { id: true, firstName: true, lastName: true, phone: true, temperature: true, status: true },
      }),
    ]);
    return {
      total,
      cap: MAX_ENROLL_PER_CALL,
      sample: rows.map((l) => ({
        id: l.id,
        name: fullName(l.firstName, l.lastName, 'Unknown lead'),
        phone: l.phone,
        temperature: l.temperature,
        status: l.status,
      })),
    };
  }

  /**
   * How many leads are in each category right now and could start a sequence today (matchingWhere),
   * and how many are in any of `query.triggers`, each lead once. Shown on the category chips and in
   * the launch dialog ("Also start the N leads that match today").
   */
  async matchingLeads(orgId: string, query: MatchingLeadsQueryDto, scope: Prisma.LeadWhereInput = {}) {
    const now = new Date();
    const all = Object.values(SequenceTrigger);
    const noteOnly = await this.noteOnlyLeadIds(orgId);
    const counts = await Promise.all(
      all.map(async (t) => {
        const where = matchingWhere(orgId, [t], query.sequenceId, now, noteOnly);
        return [t, where ? await this.prisma.lead.count({ where: { AND: [where, scope] } }) : 0] as const;
      }),
    );
    const totalWhere = query.triggers?.length ? matchingWhere(orgId, query.triggers, query.sequenceId, now, noteOnly) : null;
    // The launch dialog names them so a person can check, and untick, who is contacted (QA M-10).
    // The same leads in the same order as "start the matching leads" takes them (enrollLeads).
    const leads =
      query.withLeads && totalWhere
        ? (
            await this.prisma.lead.findMany({
              where: { AND: [totalWhere, scope] },
              orderBy: { createdAt: 'desc' },
              take: MAX_ENROLL_PER_CALL,
              select: { id: true, firstName: true, lastName: true, phone: true },
            })
          ).map((l) => ({ id: l.id, name: fullName(l.firstName, l.lastName, 'Unknown lead'), phone: l.phone }))
        : undefined;
    return {
      byTrigger: Object.fromEntries(counts) as Record<SequenceTrigger, number>,
      total: totalWhere ? await this.prisma.lead.count({ where: { AND: [totalWhere, scope] } }) : 0,
      cap: MAX_ENROLL_PER_CALL,
      ...(leads ? { leads } : {}),
    };
  }

  async enrollLeads(orgId: string, sequenceId: string, input: EnrollLeadsDto, userId: string | null, scope: Prisma.LeadWhereInput = {}) {
    const sequence = await this.owned(orgId, sequenceId);
    if (sequence.status !== SequenceStatus.active) {
      throw new AppError('VALIDATION_ERROR', 'That sequence is not active, so nothing can be added to it.');
    }
    const first = stepsOf(sequence)[0];
    if (!first) throw new AppError('VALIDATION_ERROR', 'That sequence has no steps yet.');

    if (input.matching && !matchingWhere(orgId, sequence.triggers, sequence.id)) return { matched: 0, enrolled: 0, skipped: [], dryRun: !!input.dryRun };
    const noteOnly = input.matching ? await this.noteOnlyLeadIds(orgId) : [];
    const matchNow = () => matchingWhere(orgId, sequence.triggers, sequence.id, new Date(), noteOnly)!;
    const picked: Prisma.LeadWhereInput = input.matching
      ? // With a list from the launch dialog, only the leads left ticked there start (and only if they still match).
        input.onlyLeadIds
        ? { AND: [matchNow(), { id: { in: input.onlyLeadIds } }] }
        : matchNow()
      : input.filter
        ? this.leadWhere(orgId, input.filter)
        : { orgId, id: { in: input.leadIds ?? [] } };
    // A lead the caller may not see is "not found", never named.
    const where: Prisma.LeadWhereInput = { AND: [picked, scope] };
    const [matchedRows, matched] = await Promise.all([
      this.prisma.lead.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: MAX_ENROLL_PER_CALL,
        select: { id: true, firstName: true, lastName: true, dncStatus: true, status: true, firstContactAt: true, automationPaused: true, needsReview: true, reviewReasons: true, consentStatus: true, phone: true, callbackAt: true },
      }),
      this.prisma.lead.count({ where }),
    ]);
    const countries = matchedRows.some((l) => l.phone) ? await orgContactCountries(this.prisma, orgId) : [];
    const nameOf = (l: { firstName: string | null; lastName: string | null }) => fullName(l.firstName, l.lastName, 'Unknown lead');
    const skipped: EnrollSkip[] = [];
    if (input.leadIds) {
      const found = new Set(matchedRows.map((l) => l.id));
      for (const id of input.leadIds) if (!found.has(id)) skipped.push({ leadId: id, leadName: 'Unknown lead', reason: 'not_found' });
    }
    const eligible = matchedRows.filter((lead) => {
      if (lead.dncStatus) skipped.push({ leadId: lead.id, leadName: nameOf(lead), reason: 'dnc' });
      else if (lead.consentStatus === ConsentStatus.revoked) skipped.push({ leadId: lead.id, leadName: nameOf(lead), reason: 'consent_revoked' });
      else if (isInStrategy(lead)) skipped.push({ leadId: lead.id, leadName: nameOf(lead), reason: 'in_strategy' });
      // Waiting for a person's decision: no contact until someone approves the lead.
      else if (reviewHolds(lead)) skipped.push({ leadId: lead.id, leadName: nameOf(lead), reason: 'needs_review' });
      // Booked, hot, not interested, closed...: the runner would end it before its first step, so it is not added.
      else if (OUTCOME_STATUSES.includes(lead.status)) skipped.push({ leadId: lead.id, leadName: nameOf(lead), reason: 'outcome_status' });
      // Nothing to text or call: it would only wait for a time zone it can never get.
      else if (!lead.phone) skipped.push({ leadId: lead.id, leadName: nameOf(lead), reason: 'no_phone' });
      // A country the office does not contact: the runner would end it on its first step, so it is not added.
      else if (this.refusalFor(lead.phone, first.actionType, countries)) skipped.push({ leadId: lead.id, leadName: nameOf(lead), reason: 'number_not_allowed' });
      // A callback still ahead does not refuse it: it joins, and its steps wait until the callback has had its time
      // (the runner's hold), as a person who adds it by hand expects. The lead's page does not offer Add then.
      else return true;
      return false;
    });
    if (input.dryRun) return { matched, enrolled: 0, skipped, dryRun: true };

    const steps = stepsOf(sequence);
    const enrolledBy: EnrolledBy = input.filter || input.matching ? 'bulk' : 'manual';
    // Put back by hand into a sequence it stopped part-way: on from that step, never its first steps twice.
    // (The matching path never picks a lead that had this sequence: matchingWhere leaves those out.)
    const places = enrolledBy === 'manual' ? await this.lastStoppedPlaces(sequenceId, eligible.map((l) => l.id)) : new Map<string, number>();
    const fromOf = (leadId: string) => Math.min(places.get(leadId) ?? 1, steps.length);
    const dueByStep = new Map<number, Date>();
    for (const lead of eligible) {
      const from = fromOf(lead.id);
      if (!dueByStep.has(from)) dueByStep.set(from, await this.dueAt(orgId, steps[from - 1].delayMinutes));
    }
    const due = dueByStep.get(1) ?? (await this.dueAt(orgId, first.delayMinutes));
    const inserted = eligible.length
      ? await this.prisma.$transaction(async (tx) => {
          const rows = await tx.sequenceEnrollment.createManyAndReturn({
            data: eligible.map((lead) => ({
              orgId,
              leadId: lead.id,
              sequenceId,
              currentStep: fromOf(lead.id),
              // Its outreach is paused: it joins paused (shown so from today); the first step keeps its time for when it is resumed.
              status: lead.automationPaused ? EnrollmentStatus.paused : EnrollmentStatus.active,
              nextActionAt: dueByStep.get(fromOf(lead.id)) ?? due,
              enrolledBy,
              enrolledByUserId: userId,
            })),
            skipDuplicates: true,
            select: { ...MOVED, status: true, nextActionAt: true },
          });
          const noted = new Set(eligible.filter((l) => (l.reviewReasons ?? []).some((r) => NOTHING_RUNNING_NOTES.includes(r))).map((l) => l.id));
          await this.clearNothingRunningNotes(tx, rows.map((r) => r.leadId).filter((id) => noted.has(id)));
          const actor = { type: userId ? ('user' as const) : ('system' as const), id: userId };
          const running = rows.filter((r) => r.status === EnrollmentStatus.active);
          const paused = rows.filter((r) => r.status === EnrollmentStatus.paused);
          const fresh = running.filter((r) => r.currentStep === 1);
          await this.logMoves(tx, fresh, 'enrolled', enrolledBy === 'bulk' ? 'added_with_matching_leads' : 'added_by_hand', {
            to: EnrollmentStatus.active,
            actor,
            extra: { dueAt: due.toISOString() },
          });
          for (const r of running.filter((x) => x.currentStep > 1)) {
            await this.logMoves(tx, [r], 'enrolled', 'added_by_hand', {
              to: EnrollmentStatus.active,
              actor,
              reason: `Added back by hand: goes on from step ${r.currentStep}, where it stopped`,
              extra: { dueAt: (r.nextActionAt ?? due).toISOString(), resumed: true },
            });
          }
          await this.logMoves(tx, paused, 'enrolled', 'joined_paused', { to: EnrollmentStatus.paused, actor, extra: { dueAt: due.toISOString() } });
          return rows;
        })
      : [];
    const insertedIds = new Set(inserted.map((r) => r.leadId));
    for (const lead of eligible) {
      if (!insertedIds.has(lead.id)) skipped.push({ leadId: lead.id, leadName: nameOf(lead), reason: 'already_enrolled' });
    }
    if (insertedIds.size > 0) {
      await this.state.moveMany([...insertedIds], LeadStatus.follow_up, {
        source: 'followup',
        reason: `Added to ${sequence.name} by hand`,
        onlyFrom: IN_STRATEGY_STATUSES,
        actor: { type: userId ? 'user' : 'system', id: userId },
        data: { followUpReason: FollowUpReason.needs_time },
      });
    }
    const paused = inserted.filter((r) => r.status === EnrollmentStatus.paused).length;
    const resumed = inserted.filter((r) => r.currentStep > 1).map((r) => ({ leadId: r.leadId, step: r.currentStep }));
    this.logger.log(`${enrolledBy} enrolment into ${sequence.code}: ${insertedIds.size} added (${paused} paused, ${resumed.length} resumed), ${skipped.length} skipped`);
    return { matched, enrolled: insertedIds.size, paused, resumed, skipped, dryRun: false };
  }

  async stopEnrollment(orgId: string, enrollmentId: string, userId: string | null = null, scope: { lead?: Prisma.LeadWhereInput } = {}) {
    const moved = await this.stopWhere(this.prisma, { orgId, id: enrollmentId, ...scope }, 'removed_by_user', {
      actor: userId ? { type: 'user', id: userId } : undefined,
    });
    if (moved.length === 0) throw new AppError('NOT_FOUND', 'No live enrolment with that id');
    return { stopped: true };
  }

  async getSequence(orgId: string, id: string, scope: { lead?: Prisma.LeadWhereInput } = {}) {
    const one = (await this.listSequences(orgId, scope)).find((s) => s.id === id);
    if (!one) throw new AppError('NOT_FOUND', 'No such sequence');
    return one;
  }

  /** Each sequence's counts are of the leads `scope` keeps (ownLeadRows): the caller's own without lead.view_all. */
  async listSequences(orgId: string, scope: { lead?: Prisma.LeadWhereInput } = {}) {
    const [sequences, counts] = await Promise.all([
      this.prisma.sequence.findMany({ where: { orgId }, orderBy: { createdAt: 'asc' } }),
      this.prisma.sequenceEnrollment.groupBy({ by: ['sequenceId', 'status'], where: { orgId, ...scope }, _count: { _all: true } }),
    ]);
    const countOf = (sequenceId: string, status: EnrollmentStatus) =>
      counts.find((c) => c.sequenceId === sequenceId && c.status === status)?._count._all ?? 0;
    return sequences.map((s) => ({
      id: s.id,
      code: s.code,
      name: s.name,
      description: s.description,
      status: s.status,
      enrollTriggers: [...s.triggers].sort(),
      closeOutHours: s.closeOutHours,
      closeOutUnresponsive: s.closeOutUnresponsive,
      activeCount: countOf(s.id, EnrollmentStatus.active),
      pausedCount: countOf(s.id, EnrollmentStatus.paused),
      completedCount: countOf(s.id, EnrollmentStatus.completed),
      stoppedCount: countOf(s.id, EnrollmentStatus.stopped),
      launchedAt: s.launchedAt?.toISOString() ?? null,
      createdAt: s.createdAt.toISOString(),
      steps: stepsOf(s).map((step, i) => ({ stepOrder: i + 1, ...step })),
    }));
  }

  async listEnrollments(orgId: string, limit = 100, scope: Prisma.SequenceEnrollmentWhereInput = {}) {
    const [rows, { limits, quiet, skipDays, consent }, office, countries] = await Promise.all([
      this.prisma.sequenceEnrollment.findMany({
        where: { orgId, ...scope },
        orderBy: [{ status: 'asc' }, { nextActionAt: 'asc' }],
        take: Math.min(Math.max(limit, 1), 200),
        include: {
          lead: {
            select: {
              firstName: true,
              lastName: true,
              phone: true,
              temperature: true,
              callbackAt: true,
              // What step-blocker.ts needs to say why the next step cannot go.
              normalizedPhone: true,
              timezone: true,
              status: true,
              dncStatus: true,
              consentStatus: true,
              automationPaused: true,
              mergedIntoId: true,
              leadSource: { select: { provider: true, connectionMethod: true } },
            },
          },
          sequence: { select: { code: true, name: true, steps: true } },
        },
      }),
      this.guardrailsFor(orgId),
      this.senderReadiness(orgId),
      orgContactCountries(this.prisma, orgId),
    ]);
    // The lead's latest text, for "the lead is texting, the next step waits": only running rows need it.
    const running = [...new Set(rows.filter((e) => e.status === EnrollmentStatus.active).map((e) => e.leadId))];
    const lastTexts = running.length
      ? await this.prisma.message.groupBy({ by: ['leadId'], where: { leadId: { in: running }, channel: 'sms', direction: 'inbound' }, _max: { createdAt: true } })
      : [];
    const lastTextOf = new Map(lastTexts.map((t) => [t.leadId, t._max.createdAt]));
    const now = new Date();
    /** Why the step a running lead waits for cannot go out when it comes due; null when nothing known now stands in the way. */
    const blockerOf = (e: (typeof rows)[number]): string | null => {
      if (e.status !== EnrollmentStatus.active || e.lockedBy || !e.lead || !e.sequence) return null;
      const step = stepsOf(e.sequence)[e.currentStep - 1];
      if (!step) return null;
      return stepBlocker({
        channel: step.actionType,
        office,
        lead: { ...e.lead, mergedIntoId: e.lead.mergedIntoId ?? null, origin: originOf(e.lead) },
        policy: consent,
        countries,
        rules: { quiet, skipDays },
        now,
      });
    };
    return rows.map((e) => {
      const blockedReason = blockerOf(e);
      return {
      id: e.id,
      leadId: e.leadId,
      leadName: fullName(e.lead?.firstName, e.lead?.lastName, 'Unknown lead'),
      leadPhone: e.lead?.phone ?? null,
      temperature: e.lead?.temperature ?? null,
      sequenceCode: e.sequence?.code ?? null,
      sequenceName: e.sequence?.name ?? null,
      currentStep: e.currentStep,
      /** Every step has run; the lead has until nextActionAt to answer before the close-out. */
      awaitingReply: e.status === EnrollmentStatus.active && e.sequence !== null && e.currentStep > stepsOf(e.sequence).length,
      status: e.status,
      /** Where the lead stands, finer than status (execution-state.ts). */
      phase: executionPhase(e, {
        stepCount: e.sequence ? stepsOf(e.sequence).length : null,
        lastInboundAt: lastTextOf.get(e.leadId) ?? null,
        chatQuietMinutes: limits.chatQuietMinutes,
        callbackAt: e.lead?.callbackAt ?? null,
        now,
        blocker: blockedReason,
      }),
      /** With phase 'blocked': why its next step cannot go out, in the owner's words, from the day it joined. */
      blockedReason,
      callbackAt: e.lead?.callbackAt?.toISOString() ?? null,
      nextActionAt: e.nextActionAt?.toISOString() ?? null,
      enrolledAt: e.enrolledAt.toISOString(),
      stoppedReason: e.stoppedReason,
      lastError: e.lastError,
      enrolledBy: e.enrolledBy,
      };
    });
  }

  /**
   * One lead's way through its sequence for the step panel: the same row the list shows, each step
   * with what it did or when it is due (enrollment-journey.ts), the wait after the last step, and the
   * lead's history while it was in the sequence, as the lead's History tab reads it.
   */
  async enrollmentJourney(orgId: string, id: string, scope: Prisma.SequenceEnrollmentWhereInput = {}) {
    const [row] = await this.listEnrollments(orgId, 1, { ...scope, id });
    if (!row) throw new AppError('NOT_FOUND', 'That lead is no longer in this sequence.');
    const e = await this.prisma.sequenceEnrollment.findFirstOrThrow({
      where: { id, orgId },
      select: {
        leadId: true,
        status: true,
        currentStep: true,
        nextActionAt: true,
        enrolledAt: true,
        completedAt: true,
        stoppedAt: true,
        sequence: { select: { id: true, name: true, status: true, steps: true, closeOutHours: true, closeOutUnresponsive: true } },
      },
    });
    // While it was in the sequence: from a moment before it joined (the join is logged with it) to a moment after it left.
    const from = new Date(e.enrolledAt.getTime() - 5_000);
    const ended = e.stoppedAt ?? e.completedAt;
    const window = { gte: from, ...(ended ? { lte: new Date(ended.getTime() + 60_000) } : {}) };
    const [log, calls] = await Promise.all([
      this.prisma.leadEvent.findMany({ where: { orgId, leadId: e.leadId, createdAt: window }, orderBy: { createdAt: 'asc' }, take: 500 }),
      this.prisma.call.findMany({ where: { orgId, leadId: e.leadId, createdAt: window }, orderBy: { createdAt: 'asc' }, select: { status: true, disposition: true, createdAt: true } }),
    ]);
    // The names as the sender puts them in (ActivityService.leadVariables), so a step reads as the lead got it.
    const [who, office] = await Promise.all([
      this.prisma.lead.findFirst({ where: { id: e.leadId, orgId }, select: { firstName: true, lastName: true } }),
      this.prisma.organization.findUnique({ where: { id: orgId }, select: { name: true } }),
    ]);
    const first = safeName(who?.firstName);
    const last = safeName(who?.lastName);
    const names = { firstName: first || 'there', lastName: last, fullName: fullName(first || null, last || null), brokerage: office?.name ?? 'our team' };
    const { steps, closeOut } = journeySteps({
      steps: stepsOf(e.sequence),
      enrollment: { id, status: e.status, currentStep: e.currentStep, nextActionAt: e.nextActionAt, completedAt: e.completedAt },
      closeOutHours: e.sequence.closeOutHours,
      closeOutUnresponsive: e.sequence.closeOutUnresponsive,
      log,
      calls,
      names,
    });
    return {
      enrollment: row,
      sequence: { id: e.sequence.id, name: e.sequence.name, status: e.sequence.status },
      steps,
      closeOut,
      /** Newest first, as the lead's History tab lists them. */
      events: await leadEventRows(this.prisma, orgId, [...log].reverse()),
    };
  }

  async dueAt(orgId: string, delayMinutes: number): Promise<Date> {
    const { timeZone, quiet, skipDays } = await this.guardrailsFor(orgId);
    return nextContactAt(timeZone, quiet, skipDays, new Date(Date.now() + delayMinutes * 60_000));
  }

  private async owned(orgId: string, id: string, db: Prisma.TransactionClient | PrismaService = this.prisma) {
    const row = await db.sequence.findFirst({ where: { id, orgId } });
    if (!row) throw new AppError('NOT_FOUND', 'No such sequence');
    return row;
  }

  /**
   * One name, one sequence: two with the same name cannot be told apart in the list or on a lead.
   * Letter case and outer spaces do not make a name different; a deleted (archived) sequence frees its
   * name. Runs under the organization lock, so two saves cannot both take one name.
   */
  private async assertNameFree(tx: Prisma.TransactionClient, orgId: string, name: string, exceptId?: string) {
    const taken = await tx.sequence.findFirst({
      where: {
        orgId,
        status: { not: SequenceStatus.archived },
        name: { equals: name.trim(), mode: 'insensitive' },
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
      select: { name: true },
    });
    if (taken) {
      const message = `You already have a sequence named “${taken.name}”. Give this one a different name.`;
      throw new AppError('VALIDATION_ERROR', message, [{ path: 'name', message }]);
    }
  }

  /** Runs under the organization lock, so two saves cannot both claim one condition. */
  private async assertTriggersFree(tx: Prisma.TransactionClient, orgId: string, triggers: SequenceTrigger[], exceptId?: string) {
    if (!triggers.length) return;
    const holder = await tx.sequence.findFirst({
      where: { orgId, status: SequenceStatus.active, triggers: { hasSome: triggers }, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
      select: { name: true, triggers: true },
    });
    if (holder) {
      const taken = holder.triggers.find((t) => triggers.includes(t))!;
      throw new AppError('CONFLICT', `"${holder.name}" already claims "${TRIGGER_LABELS[taken]}". Clear it there first.`);
    }
  }

  /** Takes `triggers` off every other live sequence that holds them; under the organization lock, as assertTriggersFree. */
  private async releaseTriggers(tx: Prisma.TransactionClient, orgId: string, triggers: SequenceTrigger[], exceptId: string) {
    const holders = await tx.sequence.findMany({
      where: { orgId, status: SequenceStatus.active, triggers: { hasSome: triggers }, NOT: { id: exceptId } },
      select: { id: true, name: true, triggers: true },
    });
    for (const h of holders) {
      const moved = h.triggers.filter((t) => triggers.includes(t));
      await tx.sequence.update({ where: { id: h.id }, data: { triggers: h.triggers.filter((t) => !triggers.includes(t)) } });
      this.logger.log(`moved ${moved.join(', ')} from "${h.name}" (${h.id}) to sequence ${exceptId}`);
    }
  }

  private leadWhere(orgId: string, f: LeadFilterDto): Prisma.LeadWhereInput {
    return {
      orgId,
      dncStatus: false,
      ...(f.temperature ? { temperature: f.temperature } : {}),
      ...(f.status && isLeadStatus(f.status) ? { status: f.status } : {}),
      ...(f.sourceId ? { leadSourceId: f.sourceId } : {}),
      ...(f.createdFrom || f.createdTo
        ? { createdAt: { ...(f.createdFrom ? { gte: new Date(f.createdFrom) } : {}), ...(f.createdTo ? { lte: new Date(f.createdTo) } : {}) } }
        : {}),
      ...(f.noReply ? { firstResponseAt: null } : {}),
      ...(f.neverContacted ? { lastContactAt: null } : {}),
      ...(f.q
        ? {
            OR: [
              { firstName: { contains: f.q, mode: 'insensitive' as const } },
              { lastName: { contains: f.q, mode: 'insensitive' as const } },
              { phone: { contains: f.q } },
              { normalizedPhone: { contains: f.q } },
            ],
          }
        : {}),
    };
  }
}

/** "Open house follow-up" -> "OPEN_HOUSE_FOLLOW_UP": the code rule's shape, at most 50 characters. */
export function codeFromName(name: string): string {
  const words = name
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .toUpperCase()
    .split(' ')
    .filter(Boolean)
    .join('_');
  const code = /^[A-Z]/.test(words) ? words : `SEQ_${words}`;
  return (code.length >= 2 ? code : 'SEQUENCE').slice(0, 50).replace(/_+$/, '');
}

/** `base`, or `base_2`, `base_3`... whichever the organization does not use yet. */
export function freeCode(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const suffix = `_${n}`;
    const code = `${base.slice(0, 50 - suffix.length)}${suffix}`;
    if (!taken.has(code)) return code;
  }
}

/**
 * Where a lead on step `current` (1-based; past the end = waiting out the close-out) goes when the
 * steps `before` are replaced by `after`: to the first step, in the new order, it has not had yet,
 * except a new step put in front of the steps it has had (that is behind it now). A step it had that
 * now comes later is skipped when reached (the runner's alreadySent), so nothing goes out twice and
 * no step it was still waiting for is lost. Steps without ids (saved before ids existed), or no step
 * kept at all, fall back to positions as they were.
 */
export function remapStep(before: SequenceStep[], after: SequenceStep[], current: number): number {
  const at = new Map(after.flatMap((s, i) => (s.id ? [[s.id, i] as const] : [])));
  if (!before.some((s) => s.id && at.has(s.id))) {
    // Past the new last step: onto it; in the close-out wait: still in it, or on to steps added after it.
    if (current > before.length) return after.length < before.length ? after.length + 1 : current;
    return Math.min(current, after.length);
  }
  const old = new Set(before.flatMap((s) => (s.id ? [s.id] : [])));
  const had = new Set(before.slice(0, Math.max(0, current - 1)).flatMap((s) => (s.id ? [s.id] : [])));
  const lastHad = Math.max(-1, ...[...had].map((id) => at.get(id) ?? -1));
  const next = after.findIndex((s, i) => !(s.id && had.has(s.id)) && (i > lastHad || (!!s.id && old.has(s.id))));
  return next === -1 ? after.length + 1 : next + 1;
}

function toSteps(steps: ReplaceStepsDto['steps']): SequenceStep[] {
  const ids = new Set<string>();
  return steps.map((s, i) => {
    const onlyIf = fitConditions(s.onlyIf, steps[i - 1]?.actionType);
    // A typo like {{first_name}} would be dropped from the text without a word, and {First name} sent as typed: refused here.
    const unknown = s.actionType === 'sms' ? badPlaceholders(s.messageTemplate ?? '') : [];
    if (unknown.length) {
      const message = badPlaceholderMessage(i + 1, unknown);
      throw new AppError('VALIDATION_ERROR', message, [{ path: `steps.${i}.messageTemplate`, message }]);
    }
    // A copy that kept the id of the step it was copied from is a new step.
    const id = s.id && !ids.has(s.id) ? s.id : randomUUID();
    ids.add(id);
    return {
      id,
      actionType: s.actionType,
      delayMinutes: s.delayMinutes,
      messageTemplate: s.actionType === 'sms' ? (s.messageTemplate ?? null) : null,
      voicePrompt: s.actionType === 'voice' ? s.voicePrompt?.trim() || null : null,
      maxAttempts: s.maxAttempts ?? 1,
      ...(onlyIf ? { onlyIf } : {}),
      ...(s.actionType === 'voice' && s.voicemail && s.voicemail !== 'default' ? { voicemail: s.voicemail } : {}),
    };
  });
}
