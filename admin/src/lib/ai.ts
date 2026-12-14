/** Ask RealtyVA (the in-app assistant) across customers, and its platform setup (backend: /api/admin/ai*). */
import {apiFetch} from './api';

export type AiProvider = 'claude' | 'openai';
export type AiEffort = 'low' | 'medium' | 'high';
export type BudgetSource = 'plan' | 'default' | 'admin' | 'office';

export interface AiRuntime {
  serverEnabled: boolean;
  adminEnabled: boolean;
  provider: AiProvider;
  model: string;
  claudeModel: string;
  openaiModel: string;
  effort: AiEffort;
  defaultBudgetMicros: number | null;
  keySet: boolean;
  enabled: boolean;
  source: 'admin' | 'env';
  updatedAt: string | null;
  updatedBy: string | null;
  updatedByName: string | null;
}

export interface AiKeyInfo {
  variable: string;
  set: boolean;
  hint: string | null;
}

export interface AiSettings {
  runtime: AiRuntime;
  env: {serverEnabled: boolean; provider: AiProvider; claudeModel: string; openaiModel: string};
  keys: Record<AiProvider, AiKeyInfo>;
  efforts: AiEffort[];
  models: {provider: AiProvider; model: string; label: string | null; inputUsd: number; outputUsd: number}[];
  billing: {enforced: boolean; fallbackDefaultMicros: number; plans: {plan: string; name: string; budgetMicros: number}[]};
}

export interface AiOverview {
  range: {days: number; since: string; bucket: 'hour' | 'day'; timeZone: string};
  runtime: {provider: AiProvider; model: string; effort: AiEffort; enabled: boolean; source: 'admin' | 'env'};
  month: {
    period: string;
    costMicros: number;
    requests: number;
    offices: number;
    lastMonthCostMicros: number;
    projectedMicros: number;
    cacheHitPct: number | null;
    madeUpRefs: number;
    ungroundedClaims: number;
    near: number;
    over: number;
  };
  kpis: {
    costMicros: number;
    prevCostMicros: number;
    estimatedMicros: number;
    requests: number;
    prevRequests: number;
    questions: number;
    prevQuestions: number;
    chats: number;
    prevChats: number;
    users: number;
    prevUsers: number;
    offices: number;
    prevOffices: number;
    costPerQuestionMicros: number | null;
    tokens: {input: number; output: number; cacheRead: number; cacheWrite: number; thinking: number};
    cacheHitPct: number | null;
    refusals: number;
    cutOff: number;
  };
  trend: {t: string; costMicros: number; requests: number; questions: number}[];
  byModel: {model: string; requests: number; costMicros: number; estimatedMicros: number; tokens: {input: number; output: number; cacheRead: number; cacheWrite: number}}[];
  feedback: {up: number; down: number; prevUp: number; prevDown: number; helpfulPct: number | null; reasons: {reason: string; count: number}[]};
  tools: {tool: string; calls: number; failed: number; writes: number; done: number; declined: number}[];
  topOffices: AiOrgRow[];
}

export interface AiPrice {
  id: string;
  provider: AiProvider;
  model: string;
  label: string | null;
  inputUsd: number;
  outputUsd: number;
  cacheReadUsd: number;
  cacheWriteUsd: number;
  cacheWrite1hUsd: number;
  longPromptTokens: number | null;
  longPromptMultiplier: number | null;
  updatedAt: string;
  inUse: boolean;
  active: boolean;
  requests30d: number;
  lastUsedAt: string | null;
}

export interface AiOrgRow {
  id: string;
  name: string;
  plan: string;
  officeEnabled: boolean;
  usedMicros: number;
  requests: number;
  budgetMicros: number;
  budgetSource: BudgetSource;
  planBudgetMicros: number;
  adminBudgetMicros: number | null;
  officeLimitMicros: number | null;
  share: number | null;
  users: number;
  lastUsedAt: string | null;
}

export interface AiOrgList {
  period: string;
  nearLimitPct: number;
  counts: Record<'all' | 'active' | 'near' | 'over' | 'custom' | 'off', number>;
  total: number;
  page: number;
  pageSize: number;
  rows: AiOrgRow[];
}

export interface ModelCheck {
  ok: boolean;
  ms: number;
  displayName: string | null;
  message: string | null;
}

export type SettingsPatch = Partial<{enabled: boolean; provider: AiProvider; claudeModel: string; openaiModel: string; effort: AiEffort; defaultBudgetUsd: number | null}>;
export type PriceInput = {
  provider: AiProvider;
  model: string;
  label: string | null;
  inputUsd: number;
  outputUsd: number;
  cacheReadUsd: number;
  cacheWriteUsd: number;
  cacheWrite1hUsd: number;
  longPromptTokens: number | null;
  longPromptMultiplier: number | null;
};

const json = (method: string, body?: unknown): RequestInit => ({method, ...(body === undefined ? {} : {body: JSON.stringify(body)})});

export const aiApi = {
  updateSettings: (patch: SettingsPatch) => apiFetch<AiSettings>('/admin/ai/settings', json('PATCH', patch)),
  check: (provider: AiProvider, model: string) => apiFetch<ModelCheck>('/admin/ai/check', json('POST', {provider, model})),
  createPrice: (input: PriceInput) => apiFetch<{id: string; prices: AiPrice[]}>('/admin/ai/prices', json('POST', input)),
  updatePrice: (id: string, input: Omit<PriceInput, 'provider' | 'model'>) => apiFetch<{prices: AiPrice[]}>(`/admin/ai/prices/${id}`, json('PATCH', input)),
  deletePrice: (id: string) => apiFetch<{prices: AiPrice[]}>(`/admin/ai/prices/${id}`, json('DELETE')),
  setOrgBudget: (orgId: string, monthlyBudgetUsd: number | null) => apiFetch<AiOrgRow | null>(`/admin/ai/organizations/${orgId}/budget`, json('PATCH', {monthlyBudgetUsd})),
};

export const PROVIDER_LABEL: Record<AiProvider, string> = {claude: 'Claude (Anthropic)', openai: 'OpenAI'};

export const EFFORT: Record<AiEffort, {label: string; explain: string}> = {
  low: {label: 'Low', explain: 'Fastest and cheapest. Fine for quick lookups; may miss steps on bigger jobs.'},
  medium: {label: 'Medium', explain: 'The balance we recommend: careful enough for multi-step work at a sensible cost.'},
  high: {label: 'High', explain: 'Thinks the most before answering. Slower and costs more per question.'},
};

export const BUDGET_SOURCE: Record<BudgetSource, {label: string; explain: string}> = {
  plan: {label: 'Plan', explain: 'The allowance of the office’s plan.'},
  default: {label: 'Default', explain: 'The default allowance every office gets while billing is not enforced.'},
  admin: {label: 'Set by staff', explain: 'An allowance RealtyVA staff set for this office.'},
  office: {label: 'Owner’s limit', explain: 'The office’s owner set a lower monthly limit in Settings > Ask RealtyVA.'},
};

/** Micro-dollars as money: cents for everyday amounts, more digits below a dollar so small costs are not "$0". */
export const usd = (micros: number | null | undefined, opts: {exact?: boolean} = {}) => {
  if (micros === null || micros === undefined) return '—';
  const v = micros / 1_000_000;
  const digits = opts.exact ? (v !== 0 && Math.abs(v) < 0.01 ? 4 : v !== 0 && Math.abs(v) < 1 ? 3 : 2) : Math.abs(v) >= 1000 ? 0 : 2;
  return v.toLocaleString('en-US', {style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits});
};

/** Dollars per million tokens as a price list shows it. */
export const perM = (v: number) => `$${v.toLocaleString('en-US', {minimumFractionDigits: v > 0 && v < 0.1 ? 3 : 2, maximumFractionDigits: 4})}`;

/** "Claude Opus 5.5" when the price list names the model, else its id. */
export const modelName = (models: {model: string; label: string | null}[], id: string) => models.find((m) => id.startsWith(m.model))?.label ?? id;

export const TOOL_LABEL = (tool: string) => tool.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

export const FEEDBACK_REASON: Record<string, string> = {
  wrong: 'Wrong answer',
  not_done: 'Didn’t do it',
  unclear: 'Unclear',
  other: 'Other',
  none: 'No reason given',
};
