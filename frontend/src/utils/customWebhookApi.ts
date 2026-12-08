import { apiFetch } from '../lib/api';

/**
 * Custom webhooks (backend/src/custom-webhook): one URL any app, form or
 * website can post a lead to, mapped by the owner from the first payload.
 * The secret is returned once, as `newSecret`, on create and on rotation.
 */

const BASE = '/v1/custom-webhooks';

export type CustomAuth =
  | { mode: 'none' }
  | { mode: 'header_secret'; headerName: string }
  | { mode: 'hmac'; headerName: string; algorithm: 'sha256' | 'sha1'; encoding: 'hex' | 'base64'; prefix?: string }
  | { mode: 'basic'; username: string };

export type CustomTarget =
  | 'full_name'
  | 'first_name'
  | 'last_name'
  | 'phone'
  | 'email'
  | 'timezone'
  | 'location'
  | 'timeline'
  | 'budget_range'
  | 'min_budget'
  | 'max_budget'
  | 'bedrooms'
  | 'motivation'
  | 'consent'
  | 'utm_source'
  | 'utm_medium'
  | 'utm_campaign'
  | 'custom';

export interface MappingField {
  path: string;
  target: CustomTarget;
  /** The extra field's name; only with target `custom`. */
  customName?: string;
}

export type WebhookStatus = 'listening' | 'active' | 'paused';

export interface CustomWebhook {
  id: string;
  name: string;
  leadSourceId: string;
  status: WebhookStatus;
  /** Null when the server has no PUBLIC_API_URL. */
  webhookUrl: string | null;
  tokenPrefix: string;
  auth: CustomAuth;
  deliveryIdHeader: string | null;
  secret: { last4: string | null; setAt: string | null; previousValidUntil: string | null } | null;
  mapping: { fields: MappingField[]; version: number; updatedAt: string | null };
  counts: { deliveries: number; held: number; failed: number; leads: number };
  droppedCount: number;
  lastDeliveryAt: string | null;
  lastLeadAt: string | null;
  lastRejected: { at: string; reason: string | null } | null;
  activatedAt: string | null;
  createdAt: string;
}

/** Create and secret-minting updates return the secret, once. */
export interface CustomWebhookWithSecret extends CustomWebhook {
  newSecret: string | null;
}

export interface SamplePath {
  path: string;
  value: string;
  type: string;
}

export interface CustomWebhookSample extends CustomWebhook {
  delivery: { id: string; receivedAt: string; held: boolean } | null;
  paths: SamplePath[];
  truncated: boolean;
  suggested: MappingField[];
}

export interface LeadPreview {
  wouldCreate: boolean;
  values: Record<string, string | number>;
  consent: boolean | null;
  customFields: Record<string, string>;
  reviewReasons: string[];
  warnings: string[];
}

export interface TestResult {
  delivery: { id: string; receivedAt: string };
  preview: LeadPreview;
}

export interface Delivery {
  id: string;
  status: 'held' | 'processed' | 'skipped' | 'failed';
  heldReason: string | null;
  outcome: string | null;
  leadId: string | null;
  errorMessage: string | null;
  attempts: number;
  usedPreviousSecret: boolean;
  receivedAt: string;
  processedAt: string | null;
}

export const customWebhookApi = {
  list: () => apiFetch<CustomWebhook[]>(BASE, { auth: true }),
  get: (id: string) => apiFetch<CustomWebhook>(`${BASE}/${id}`, { auth: true }),
  create: (body: { name: string; auth: CustomAuth; deliveryIdHeader?: string }) =>
    apiFetch<CustomWebhookWithSecret>(BASE, { method: 'POST', body, auth: true }),
  update: (id: string, body: { name?: string; auth?: CustomAuth; deliveryIdHeader?: string | null; rotateSecret?: boolean }) =>
    apiFetch<CustomWebhookWithSecret>(`${BASE}/${id}`, { method: 'PATCH', body, auth: true }),
  remove: (id: string) => apiFetch<void>(`${BASE}/${id}`, { method: 'DELETE', auth: true }),
  sample: (id: string) => apiFetch<CustomWebhookSample>(`${BASE}/${id}/sample`, { auth: true }),
  deliveries: (id: string) => apiFetch<Delivery[]>(`${BASE}/${id}/deliveries`, { auth: true }),
  saveMapping: (id: string, fields: MappingField[]) =>
    apiFetch<CustomWebhook>(`${BASE}/${id}/mapping`, { method: 'PUT', body: { fields }, auth: true }),
  /** A dry run over the last payload: the draft when `fields` is given, the saved mapping otherwise. */
  test: (id: string, fields?: MappingField[]) =>
    apiFetch<TestResult>(`${BASE}/${id}/test`, { method: 'POST', body: fields ? { fields } : {}, auth: true }),
  activate: (id: string) => apiFetch<CustomWebhook & { released: number }>(`${BASE}/${id}/activate`, { method: 'POST', body: {}, auth: true }),
  pause: (id: string) => apiFetch<CustomWebhook>(`${BASE}/${id}/pause`, { method: 'POST', body: {}, auth: true }),
  resume: (id: string) => apiFetch<CustomWebhook & { released: number }>(`${BASE}/${id}/resume`, { method: 'POST', body: {}, auth: true }),
  retry: (id: string) => apiFetch<CustomWebhook & { released: number }>(`${BASE}/${id}/retry`, { method: 'POST', body: {}, auth: true }),
};
