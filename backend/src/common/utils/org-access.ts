import { resolveAccess } from '@/billing/access-policy';
import type { PrismaService } from '@/common/prisma/prisma.service';
import { SubscriptionPlan } from '@prisma/client';

/**
 * off: no trials at all. observe: trials run and are shown, and what would be blocked once one ends
 * is only logged. enforce: an organization whose access ended is locked.
 */
export type TrialMode = 'off' | 'observe' | 'enforce';

/** TRIAL_MODE, checked at boot by env.validation.ts. */
export function trialMode(): TrialMode {
  const mode = process.env.TRIAL_MODE;
  return mode === 'off' || mode === 'enforce' ? mode : 'observe';
}

const DAY_MS = 86_400_000;

/** none: no trial has started (nothing is locked). subscribed: a paid plan, whatever the trial says. */
export type AccessState = 'none' | 'subscribed' | 'trial' | 'granted' | 'ended';

export interface OrgAccess {
  state: AccessState;
  endsAt: Date | null;
  /** Whole days left, rounded up: 1 on the last day, 0 once ended. Null when nothing is running out. */
  daysLeft: number | null;
}

type Reader = Pick<PrismaService, 'organizationTrial' | 'subscription'>;

/** The one place that decides whether an organization may use the app: a paid plan, or time left. Always the server's clock. */
export async function readOrgAccess(prisma: Reader, orgId: string, now = new Date()): Promise<OrgAccess> {
  const [trial, subscription] = await Promise.all([
    prisma.organizationTrial.findUnique({ where: { orgId }, select: { endsAt: true, grantedAt: true } }),
    prisma.subscription.findUnique({ where: { orgId }, select: { plan: true, status: true, pastDueSince: true } }),
  ]);
  const graceDays = Number(process.env.BILLING_PAST_DUE_GRACE_DAYS ?? 7);
  if (resolveAccess(subscription, now, Number.isFinite(graceDays) ? graceDays : 7).plan !== SubscriptionPlan.FREE) {
    return { state: 'subscribed', endsAt: null, daysLeft: null };
  }
  if (!trial) return { state: 'none', endsAt: null, daysLeft: null };
  const left = trial.endsAt.getTime() - now.getTime();
  if (left <= 0) return { state: 'ended', endsAt: trial.endsAt, daysLeft: 0 };
  return { state: trial.grantedAt ? 'granted' : 'trial', endsAt: trial.endsAt, daysLeft: Math.ceil(left / DAY_MS) };
}
