import { apiFetch } from '../lib/api';

/**
 * The organization's AI connection (RealtyVA's AI, or the organization's own key: bring your own key) and AI usage.
 * Owners change the connection; everyone may see it. A saved key never comes back from the server: only
 * a hint such as "sk-ant-…x9Qa", to owners. The key an owner types is sent once, over HTTPS, and is never
 * kept in the browser (no storage of any kind).
 */

export type AiProvider = 'claude' | 'openai';
export type AiKeyMode = 'APP_KEY' | 'PERSONAL_KEY';
export type AiKeyStatus = 'UNTESTED' | 'CONNECTED' | 'INVALID' | 'ERROR';

export interface ModelChoice {
  model: string;
  label: string;
}

export interface OrganizationKeyView {
  provider: AiProvider;
  providerLabel: string;
  model: string;
  modelPicked: string | null;
  hint: string | null;
  status: AiKeyStatus;
  statusMessage: string | null;
  lastValidatedAt: string | null;
  updatedAt: string;
}

export interface AiSettingsView {
  mode: AiKeyMode;
  /** The caller may change the connection (organization.update). */
  canManage: boolean;
  personalKeysAvailable: boolean;
  organizationKey: OrganizationKeyView | null;
  providers: { id: AiProvider; label: string; defaultModel: string; models: ModelChoice[] }[];
  appKey: { available: boolean };
  credits: { enabled: boolean };
}

export interface ConnectionResult {
  ok: boolean;
  status: AiKeyStatus;
  message: string;
  modelName: string | null;
  ms: number;
}

/**
 * Tokens as the provider billed them. inputTokens (everything the AI read) = newInputTokens (read fresh,
 * full price) + cacheReadTokens (reused from the provider's cache, much cheaper) + cacheWriteTokens
 * (stored in the cache for later requests). totalTokens = inputTokens + outputTokens.
 */
export interface TokenTotals {
  requests: number;
  inputTokens: number;
  newInputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export type UsageScope = 'me' | 'organization';

export interface UsageSummary {
  scope: UsageScope;
  from: string;
  to: string;
  totals: TokenTotals & { successful: number; failed: number };
  byProvider: (TokenTotals & { provider: string })[];
  byModel: (TokenTotals & { provider: string; model: string })[];
  byMode: (TokenTotals & { mode: AiKeyMode })[];
  byFeature: (TokenTotals & { feature: string })[];
  byDay: (TokenTotals & { day: string })[];
  byUser?: (TokenTotals & { userId: string | null; name: string })[];
}

export interface UsageHistoryRow {
  id: string;
  at: string;
  provider: string;
  model: string;
  feature: string;
  mode: AiKeyMode;
  status: 'SUCCESS' | 'FAILED';
  errorCategory: string | null;
  inputTokens: number;
  newInputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  totalTokens: number;
  user?: string | null;
}

export interface UsageHistoryPage {
  items: UsageHistoryRow[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface UsageFilter {
  scope: UsageScope;
  /** One member's requests (scope is then ignored); anyone but oneself needs ai_usage.view_all. */
  userId?: string;
  from: string;
  to: string;
  tz: string;
}

const qs = (params: Record<string, string | number | undefined>): string => {
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') search.set(k, String(v));
  return search.toString();
};

export const getAiSettings = () => apiFetch<AiSettingsView>('/v1/ai-settings', { auth: true });

export const saveApiKey = (body: { provider: AiProvider; apiKey: string; model?: string | null; activate?: boolean }) =>
  apiFetch<{ view: AiSettingsView; result: ConnectionResult }>('/v1/ai-settings/api-key', { method: 'POST', auth: true, body });

export const testAiConnection = () =>
  apiFetch<{ view: AiSettingsView; result: ConnectionResult }>('/v1/ai-settings/test-connection', { method: 'POST', auth: true });

export const removeApiKey = () => apiFetch<AiSettingsView>('/v1/ai-settings/api-key', { method: 'DELETE', auth: true });

export const setAiUsageMode = (mode: AiKeyMode) => apiFetch<AiSettingsView>('/v1/ai-settings/usage-mode', { method: 'PATCH', auth: true, body: { mode } });

export const setAiModel = (model: string | null) =>
  apiFetch<{ view: AiSettingsView; result: ConnectionResult }>('/v1/ai-settings/model', { method: 'PATCH', auth: true, body: { model } });

/** Everyone whose usage can be picked one by one (ai_usage.view_all). */
export const getAiUsageMembers = () => apiFetch<{ id: string; name: string }[]>('/v1/ai-usage/members', { auth: true });

export const getAiUsageSummary = (f: UsageFilter) => apiFetch<UsageSummary>(`/v1/ai-usage/summary?${qs({ ...f })}`, { auth: true });

export const getAiUsageHistory = (f: UsageFilter & { page: number; pageSize: number; mode?: AiKeyMode; status?: 'SUCCESS' | 'FAILED' }) =>
  apiFetch<UsageHistoryPage>(`/v1/ai-usage/history?${qs({ ...f })}`, { auth: true });

/** "12,345" or "1.2M": token counts, compact once they get large. */
export const tokens = (n: number): string =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M` : n >= 100_000 ? `${Math.round(n / 1000)}K` : n.toLocaleString('en-US');

export const PROVIDER_NAME: Record<string, string> = { claude: 'Anthropic (Claude)', openai: 'OpenAI' };
export const FEATURE_NAME: Record<string, string> = { virtual_assistant: 'Ask RealtyVA', chat_summary: 'Chat summary' };
export const MODE_NAME: Record<AiKeyMode, string> = { APP_KEY: "RealtyVA's AI", PERSONAL_KEY: 'Own key' };
export const ERROR_NAME: Record<string, string> = {
  invalid_key: 'Key rejected',
  permission_denied: 'Model not allowed',
  model_not_found: 'Unknown model',
  rate_limited: 'Rate limited',
  out_of_credit: 'Out of credit',
  unavailable: 'Provider unavailable',
  cancelled: 'Stopped',
  bad_request: 'Request refused',
  provider_error: 'Provider error',
};
