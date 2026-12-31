import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import { isQuietHours, type QuietHours } from '@/common/utils/quiet-hours';
import { DEFAULT_LIMITS, badPlaceholderMessage, badPlaceholders, fitConditions, limitsOf, skipDaysOf, type StepConditions, type StepVoicemail } from '@/followup/journey';
import { DEFAULT_CONSENT_POLICY, consentPolicyOf } from '@/compliance/outbound-gate';

export interface StrategyStep {
  id: string;
  after: { value: number; unit: 'seconds' | 'minutes' | 'hours' | 'days' };
  channel: 'sms' | 'voice';
  action?: string;
  template?: string;
  message?: string;
  /** When the step runs at all; unset, always. */
  onlyIf?: StepConditions;
  /** A call step: what it leaves on an answering machine. Unset is the organization's setting. */
  voicemail?: StepVoicemail;
  /** A call step: why the AI is calling, given to it as {{call_context}}. */
  context?: string;
}

/** The widest contact hours an office may save: the same 8 AM to 9 PM the Contact rules card allows. */
export const CONTACT_HOURS_LIMIT = { from: '08:00', to: '21:00' } as const;

const UNIT_MS: Record<string, number> = { seconds: 1_000, minutes: 60_000, hours: 3_600_000, days: 86_400_000 };

/** A step's own wait: after the step before it, or after enrolment for the first step. */
export const offsetMs = (after: StrategyStep['after']): number => (after?.value ?? 0) * (UNIT_MS[after?.unit] ?? 1000);

/** How long after enrolment each step is due: the waits of every step up to and including it. */
export function stepOffsets(steps: StrategyStep[]): number[] {
  let at = 0;
  return steps.map((step) => (at += offsetMs(step.after)));
}

export interface Strategy {
  name: string;
  guardrails: Record<string, unknown>;
  steps: StrategyStep[];
}

export function defaultStrategy(): Strategy {
  return {
    name: 'Outbound Communication Strategy',
    guardrails: {
      respectQuietHours: true,
      quietHours: { start: '21:00', end: '08:00' },
      stopOn: ['appointment_booked', 'human_takeover', 'dnc', 'qualified'],
      limits: { ...DEFAULT_LIMITS },
      skipDays: [],
      consent: { ...DEFAULT_CONSENT_POLICY },
    },
    steps: [
      {
        id: 's1',
        after: { value: 0, unit: 'minutes' },
        channel: 'sms',
        action: 'send_sms',
        message:
          "Hi {{firstName}}, this is {{brokerage}}. Are you looking to buy in the next few months? Reply anytime, or I'll give you a quick call.",
      },
      { id: 's2', after: { value: 1, unit: 'minutes' }, channel: 'voice', action: 'ai_call' },
      {
        id: 's3',
        after: { value: 5, unit: 'minutes' },
        channel: 'sms',
        action: 'send_sms',
        message: "Hi {{firstName}}, just tried you with a quick call about your home search. When's a good time to chat?",
        onlyIf: { lastCallMissed: true },
      },
    ],
  };
}

/** The step without a condition: the first step, which has nothing before it to check. */
function alwaysRuns(step: StrategyStep): StrategyStep {
  if (!step.onlyIf) return step;
  const { onlyIf: _dropped, ...rest } = step;
  return rest;
}

/** A step as stored: only the condition its place allows, and the call options only on a call step. */
function cleanStep(step: StrategyStep, previous: StrategyStep | undefined): StrategyStep {
  const { onlyIf, voicemail, context, ...rest } = step;
  const conditions = fitConditions(onlyIf, previous?.channel);
  const voice = step.channel === 'voice';
  return {
    ...rest,
    ...(conditions ? { onlyIf: conditions } : {}),
    ...(voice && voicemail && voicemail !== 'default' ? { voicemail } : {}),
    ...(voice && context?.trim() ? { context: context.trim() } : {}),
  };
}

/** The organization's outreach cadence for new leads: what is sent, through which channel, and when. */
@Injectable()
export class StrategyStoreService {
  constructor(private readonly prisma: PrismaService) {}

  /** Anything a saved strategy lacks (a strategy saved before a bug fix may have lost its guardrails) falls back to the default. */
  async getStrategy(orgId: string): Promise<Strategy> {
    const settings = await this.prisma.organizationSetting.findUnique({ where: { orgId }, select: { outreachStrategy: true } });
    const saved = settings?.outreachStrategy as unknown as Partial<Strategy> | null;
    const base = defaultStrategy();
    if (!saved) return base;
    const strategy = { ...base, ...saved, guardrails: { ...base.guardrails, ...(saved.guardrails ?? {}) } };
    // A condition is about the step before, so the first step never has one and always runs. Saving
    // already drops it; this holds the same for a first step stored before saving did.
    return { ...strategy, steps: (strategy.steps ?? []).map((step, i) => (i === 0 ? alwaysRuns(step) : step)) };
  }

  /** Only the fields the patch sets are changed: a validated DTO carries every optional field, unset ones as undefined. */
  async saveStrategy(orgId: string, patch: Partial<Strategy>): Promise<Strategy> {
    const set = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)) as Partial<Strategy>;
    const current = await this.getStrategy(orgId);
    const next: Strategy = { ...current, ...set };
    if (set.guardrails) {
      // Quiet hours only narrow the legal window, so a value that cannot be read is refused rather than stored as "never quiet".
      if ('quietHours' in set.guardrails && !isQuietHours(set.guardrails.quietHours)) {
        throw new AppError('VALIDATION_ERROR', 'Quiet hours need a start and an end as HH:MM, 00:00 to 23:59.');
      }
      // The hours an office may choose are 08:00 to 21:00, as on the page: stored as the quiet hours, so
      // contact runs from `end` to `start`. Sending keeps to the legal hours whatever is stored; this
      // stops a wider window from being saved (and shown) at all. Rows saved earlier are left as they are.
      if ('quietHours' in set.guardrails) {
        const { start: until, end: from } = set.guardrails.quietHours as QuietHours;
        if (from < CONTACT_HOURS_LIMIT.from || until > CONTACT_HOURS_LIMIT.to || from >= until) {
          throw new AppError('VALIDATION_ERROR', 'Contact hours must start at 8 AM or later, end at 9 PM or earlier, and start before they end.');
        }
      }
      if ('respectQuietHours' in set.guardrails && typeof set.guardrails.respectQuietHours !== 'boolean') {
        throw new AppError('VALIDATION_ERROR', 'respectQuietHours must be true or false.');
      }
      // The old "safety limit" (maxVoiceAttempts) is gone: the call steps are the count. A value an
      // older page still sends, or one stored before, is dropped here and never read by the engine.
      const { maxVoiceAttempts: _gone, ...g } = { ...current.guardrails, ...set.guardrails } as Record<string, unknown>;
      next.guardrails = { ...g, limits: limitsOf(g.limits), skipDays: skipDaysOf(g.skipDays), consent: consentPolicyOf(g.consent) };
    }
    if (set.steps) {
      // A placeholder we cannot fill in is dropped from the text, or sent as typed: refused, and named (QA M-8).
      set.steps.forEach((step, i) => {
        const bad = step.channel === 'sms' ? badPlaceholders(step.message ?? '') : [];
        if (bad.length) throw new AppError('VALIDATION_ERROR', badPlaceholderMessage(i + 1, bad));
      });
      next.steps = set.steps.map((step, i, all) => cleanStep(step, all[i - 1]));
    }
    const outreachStrategy = next as unknown as Prisma.InputJsonObject;
    await this.prisma.organizationSetting.upsert({
      where: { orgId },
      create: { orgId, outreachStrategy },
      update: { outreachStrategy },
    });
    return next;
  }
}
