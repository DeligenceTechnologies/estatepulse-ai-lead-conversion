/**
 * The arithmetic of credits, with no database in it. Every amount is a whole number of tenths of a credit,
 * and money is whole micro-dollars or cents, so nothing here can drift by rounding twice.
 */

export interface CreditRates {
  /** What one credit pays for, US dollars x 1,000,000. */
  creditValueMicros: number;
  /** A message's credits are rounded up to a multiple of this many tenths. */
  roundingStepTenths: number;
}

/**
 * What one message costs in credits: the provider cost of all its steps together, rounded up once.
 * A cost of 0 (nothing was billed) is 0 credits; anything above it is at least one step.
 */
export function creditsTenthsFor(costMicros: number, rates: CreditRates): number {
  if (!Number.isFinite(costMicros) || costMicros <= 0) return 0;
  const value = Math.max(1, Math.floor(rates.creditValueMicros));
  const step = Math.max(1, Math.floor(rates.roundingStepTenths));
  // cost / value credits = cost * 10 / value tenths. Integer division rounded up, then up to the step.
  const cost = BigInt(Math.ceil(costMicros));
  const tenths = (cost * 10n + BigInt(value) - 1n) / BigInt(value);
  const stepped = ((tenths + BigInt(step) - 1n) / BigInt(step)) * BigInt(step);
  return Number(stepped);
}

/**
 * The share of a month's credits for the days that are left of it, rounded down to 0.1 credit: an upgrade
 * or an extra user bought on day 20 of 30 gets a third of the month's credits, not all of them.
 * Outside the period (before its start, or a period that makes no sense) the whole amount is given.
 */
export function prorateTenths(tenths: number, now: Date, periodStart: Date | null, periodEnd: Date | null): number {
  if (tenths <= 0) return 0;
  if (!periodStart || !periodEnd) return tenths;
  const total = periodEnd.getTime() - periodStart.getTime();
  const left = periodEnd.getTime() - now.getTime();
  if (total <= 0 || left >= total) return tenths;
  if (left <= 0) return 0;
  return Number((BigInt(tenths) * BigInt(left)) / BigInt(total));
}

/** The reminder levels as they are used: whole percents from 1 to 99, highest first, with 0 always last. */
export function alertLevels(reminderLevels: readonly number[]): number[] {
  const levels = [...new Set(reminderLevels.map((l) => Math.floor(l)).filter((l) => l > 0 && l < 100))].sort((a, b) => b - a);
  return [...levels, 0];
}

/**
 * Which reminders a balance has reached. The percentage is the whole balance (monthly and purchased)
 * against the month's plan credits, extra-user credits included. With no plan credits to measure against
 * (a cancelled plan living on purchased credits) only "nothing left" can be reached.
 */
export function reachedLevels(balanceTenths: number, baseTenths: number, reminderLevels: readonly number[]): number[] {
  return alertLevels(reminderLevels).filter((level) => (level === 0 ? balanceTenths <= 0 : baseTenths > 0 && balanceTenths * 100 <= baseTenths * level));
}

/** Whole percent of the month's plan credits that is left; null when there is nothing to measure against. */
export function percentLeft(balanceTenths: number, baseTenths: number): number | null {
  return baseTenths > 0 ? Math.floor((balanceTenths * 100) / baseTenths) : null;
}

/**
 * Whether AI on RealtyVA's key is paused: nothing left, or at or below the pause level of the month's
 * plan credits. A pause level of 0 pauses only when nothing is left.
 */
export function isPaused(balanceTenths: number, baseTenths: number, pausePercent: number): boolean {
  if (balanceTenths <= 0) return true;
  return pausePercent > 0 && baseTenths > 0 && balanceTenths * 100 <= baseTenths * pausePercent;
}

/** Tenths as people read them: 5000 -> "500", 18 -> "1.8". */
export const formatCredits = (tenths: number): string => (tenths % 10 === 0 ? String(tenths / 10) : (tenths / 10).toFixed(1));
