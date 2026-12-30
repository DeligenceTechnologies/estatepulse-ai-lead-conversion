import {apiFetch} from './api';

/**
 * Pricing in the console (/api/admin/billing): plans, credit packs and the settings that turn AI cost into
 * credits. Money travels as whole cents and credits as whole tenths of a credit, so nothing is rounded twice.
 */

export type PlanKey = 'trial' | 'starter' | 'team' | 'brokerage';

export type BillingPlanRow = {
  key: PlanKey;
  name: string;
  description: string;
  priceCents: number;
  currency: string;
  usersIncluded: number;
  creditsTenths: number;
  features: string[];
  active: boolean;
  recommended: boolean;
  hasStripePrice: boolean;
  updatedAt: string;
};

export type CreditPackRow = {
  id: string;
  creditsTenths: number;
  priceCents: number;
  currency: string;
  validMonths: number;
  sortOrder: number;
  active: boolean;
  hasStripePrice: boolean;
  updatedAt: string;
};

export type BillingSettingsRow = {
  creditValueMicros: number;
  roundingStepTenths: number;
  extraUserPriceCents: number;
  extraUserCreditsTenths: number;
  reminderLevels: number[];
  assistantPausePercent: number;
  trialDays: number;
  trialUsers: number;
  creditsEnforced: boolean;
  updatedAt: string;
  updatedBy: string | null;
};

export type Pricing = {plans: BillingPlanRow[]; packs: CreditPackRow[]; settings: BillingSettingsRow | null};

export type Margin = {
  days: number;
  creditValueMicros: number;
  enforced: boolean;
  totals: {messages: number; organizations: number; costMicros: number; creditsTenths: number; chargedTenths: number; avgCreditsTenthsPerMessage: number; avgCostMicrosPerMessage: number};
  byDay: {day: string; messages: number; costMicros: number; creditsTenths: number; chargedTenths: number}[];
  byOrganization: {orgId: string; name: string; messages: number; costMicros: number; creditsTenths: number; chargedTenths: number}[];
  byModel: {provider: string; model: string; requests: number; costMicros: number}[];
};

export type PlanPatch = Partial<Pick<BillingPlanRow, 'name' | 'description' | 'priceCents' | 'usersIncluded' | 'creditsTenths' | 'active' | 'recommended'>>;
export type PackInput = Pick<CreditPackRow, 'creditsTenths' | 'priceCents'> & Partial<Pick<CreditPackRow, 'validMonths' | 'sortOrder' | 'active'>>;
export type SettingsPatch = Partial<Omit<BillingSettingsRow, 'updatedAt' | 'updatedBy'>>;

const json = (method: string, body?: unknown): RequestInit => ({method, ...(body === undefined ? {} : {body: JSON.stringify(body)})});

export const billingApi = {
  updatePlan: (key: PlanKey, patch: PlanPatch) => apiFetch<Pricing>(`/admin/billing/plans/${key}`, json('PATCH', patch)),
  createPack: (input: PackInput) => apiFetch<Pricing>('/admin/billing/packs', json('POST', input)),
  updatePack: (id: string, patch: Partial<PackInput>) => apiFetch<Pricing>(`/admin/billing/packs/${id}`, json('PATCH', patch)),
  deletePack: (id: string) => apiFetch<Pricing>(`/admin/billing/packs/${id}`, json('DELETE')),
  updateSettings: (patch: SettingsPatch) => apiFetch<Pricing>('/admin/billing/settings', json('PATCH', patch)),
};

// ------------------------------------------------------------------ what is typed and what is shown

/** "25" or "19.99" dollars -> cents; null when it is not a price. */
export function dollarsToCents(text: string): number | null {
  const t = text.trim().replace(/^\$/, '');
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(t)) return null;
  return Math.round(Number(t) * 100);
}

/** "500" or "1.5" credits -> tenths of a credit; null when it is not an amount. */
export function creditsToTenths(text: string): number | null {
  const t = text.trim().replace(/,/g, '');
  if (!/^\d{1,8}(\.\d)?$/.test(t)) return null;
  return Math.round(Number(t) * 10);
}

/** A whole number within [min, max]; null otherwise. */
export function wholeNumber(text: string, min: number, max: number): number | null {
  const t = text.trim();
  if (!/^\d{1,9}$/.test(t)) return null;
  const n = Number(t);
  return n >= min && n <= max ? n : null;
}

/** "40, 20, 10" -> [40, 20, 10], highest first; null unless 0 to 5 different whole percents from 1 to 99. */
export function parseLevels(text: string): number[] | null {
  const parts = text.split(/[\s,]+/).filter(Boolean);
  if (parts.length > 5) return null;
  const levels: number[] = [];
  for (const part of parts) {
    const n = wholeNumber(part.replace(/%$/, ''), 1, 99);
    if (n === null || levels.includes(n)) return null;
    levels.push(n);
  }
  return levels.sort((a, b) => b - a);
}

export const usd = (cents: number): string => (cents / 100).toLocaleString('en-US', {style: 'currency', currency: 'USD', minimumFractionDigits: cents % 100 === 0 ? 0 : 2});
export const credits = (tenths: number): string => (tenths / 10).toLocaleString('en-US', {maximumFractionDigits: 1});
/** Micro-dollars as dollars, with the cents that matter for small amounts. */
export const usdMicros = (micros: number): string => {
  const dollars = micros / 1_000_000;
  return dollars.toLocaleString('en-US', {style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: dollars !== 0 && Math.abs(dollars) < 1 ? 4 : 2});
};

/** What the credits of a plan or pack are worth in AI cost, and what share of the price that is. */
export function creditCost(creditsTenths: number, priceCents: number, creditValueMicros: number): {costCents: number; share: number | null} {
  const costCents = (creditsTenths / 10) * (creditValueMicros / 10_000);
  return {costCents, share: priceCents > 0 ? costCents / priceCents : null};
}

/** What RealtyVA kept of what the credits charged were worth: (credits value − AI cost) / credits value. */
export function marginShare(chargedOrCountedTenths: number, costMicros: number, creditValueMicros: number): number | null {
  const worth = (chargedOrCountedTenths / 10) * creditValueMicros;
  return worth > 0 ? (worth - costMicros) / worth : null;
}
