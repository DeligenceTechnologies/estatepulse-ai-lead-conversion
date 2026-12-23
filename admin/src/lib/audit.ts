import {Bot, Building2, CreditCard, LifeBuoy, PlugZap, Server, Sparkles, UserRound, Users, Webhook, type LucideIcon} from 'lucide-react';
import type {Tone} from '@/components/ui';

export type AuditCategory = 'account' | 'organization' | 'billing' | 'leads' | 'integrations' | 'assistant' | 'support' | 'system' | 'other';
export type AuditActor = 'staff' | 'customer' | 'automated';
export type AuditRange = '24h' | '7d' | '30d' | '90d' | 'all';
export type ActorKind = 'staff' | 'customer' | 'ai' | 'system' | 'webhook';

export interface AuditEvent {
  id: string;
  orgId: string | null;
  actorType: 'user' | 'ai' | 'system' | 'webhook';
  actorId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  payload: unknown;
  durationMs: number | null;
  createdAt: string;
  category: AuditCategory;
  actor: {kind: ActorKind; id: string | null; name: string; email: string | null};
  organization: {id: string; name: string} | null;
  /** What it was done to, by name: the integration and account, the person, the ticket. */
  subject: {name: string; detail: string | null; link: {kind: 'organization' | 'user' | 'ticket'; id: string} | null} | null;
}

export interface AuditList {
  total: number;
  page: number;
  pageSize: number;
  facets: {total: number; byCategory: Record<AuditCategory, number>; actions: {action: string; count: number}[]};
  events: AuditEvent[];
}

export interface AuditDetail {
  event: AuditEvent;
  related: AuditEvent[];
}

export const CATEGORY: Record<AuditCategory, {label: string; icon: LucideIcon; tone: string}> = {
  account: {label: 'Accounts', icon: UserRound, tone: 'bg-sky-500/15 text-sky-600 dark:text-sky-300'},
  organization: {label: 'Organizations', icon: Building2, tone: 'bg-violet-500/15 text-violet-600 dark:text-violet-300'},
  billing: {label: 'Billing', icon: CreditCard, tone: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'},
  leads: {label: 'Leads', icon: Users, tone: 'bg-amber-500/15 text-amber-600 dark:text-amber-300'},
  integrations: {label: 'Integrations', icon: PlugZap, tone: 'bg-cyan-500/15 text-cyan-600 dark:text-cyan-300'},
  assistant: {label: 'Virtual Assistant', icon: Sparkles, tone: 'bg-fuchsia-500/15 text-fuchsia-600 dark:text-fuchsia-300'},
  support: {label: 'Support', icon: LifeBuoy, tone: 'bg-rose-500/15 text-rose-600 dark:text-rose-300'},
  system: {label: 'System', icon: Server, tone: 'bg-slate-500/15 text-slate-600 dark:text-slate-300'},
  other: {label: 'Other', icon: Webhook, tone: 'bg-slate-500/15 text-slate-600 dark:text-slate-300'},
};

export const CATEGORY_ORDER: AuditCategory[] = ['account', 'organization', 'billing', 'leads', 'integrations', 'assistant', 'support', 'system', 'other'];

export const ACTOR: Record<ActorKind, {label: string; tone: Tone}> = {
  staff: {label: 'RealtyVA staff', tone: 'brand'},
  customer: {label: 'Customer', tone: 'neutral'},
  ai: {label: 'AI', tone: 'info'},
  system: {label: 'System', tone: 'neutral'},
  webhook: {label: 'Webhook', tone: 'neutral'},
};

export const AUTOMATED_ICON = Bot;

export const RANGES: {value: AuditRange; label: string}[] = [
  {value: '24h', label: '24 hours'},
  {value: '7d', label: '7 days'},
  {value: '30d', label: '30 days'},
  {value: '90d', label: '90 days'},
  {value: 'all', label: 'All time'},
];

/**
 * What happened, as the end of a sentence that starts with who did it. `{x}` is where the subject
 * goes ("connected {x}" → "connected Cal.com"); the second string stands in when there is none.
 */
const ACTION: Record<string, [string, string]> = {
  'ai.price_added': ['added the price for {x}', 'an AI model'],
  'ai.price_removed': ['removed the price for {x}', 'an AI model'],
  'ai.price_updated': ['changed the price for {x}', 'an AI model'],
  'ai.settings_updated': ['changed {x}', 'the Virtual Assistant settings'],
  'appointment.host_unlinked': ['unlinked the host from {x}', 'an appointment'],
  'assistant.bulk': ['ran a bulk Virtual Assistant action', ''],
  'assistant.lead_create': ['added a lead with the Virtual Assistant', ''],
  'assistant.lead_update': ['changed a lead with the Virtual Assistant', ''],
  'audit.exported': ['exported the audit log', ''],
  'billing.checkout_started': ['started checkout', ''],
  'billing.plan_upgraded': ['changed plan', ''],
  'billing.portal_opened': ['opened the billing portal', ''],
  'custom_webhook.created': ['created the webhook {x}', 'a custom webhook'],
  'custom_webhook.deleted': ['deleted the webhook {x}', 'a custom webhook'],
  'custom_webhook.secret_rotated': ['rotated the secret of {x}', 'a custom webhook'],
  'custom_webhook.updated': ['changed the webhook {x}', 'a custom webhook'],
  'file_import.approved': ['approved a lead from a file import', ''],
  'file_import.completed': ['imported the file {x}', 'a file'],
  'file_import.rejected': ['rejected a lead from a file import', ''],
  'file_import.removed': ['removed the file import {x}', 'a file import'],
  'integration.connect_started': ['started connecting {x}', 'an integration'],
  'integration.connected': ['connected {x}', 'an integration'],
  'integration.disconnected': ['disconnected {x}', 'an integration'],
  'integration.reauth_required': ['{x} needs to be signed in again', 'An integration'],
  'integration.reconnected': ['reconnected {x}', 'an integration'],
  'integration.removed_remotely': ['{x} was removed at the provider', 'An integration'],
  'integration.settings_updated': ['changed the settings of {x}', 'an integration'],
  'integration.sync_queued': ['started a sync of {x}', 'an integration'],
  'invoice.marked_uncollectible': ['invoice marked uncollectible', ''],
  'invoice.payment_action_required': ['invoice needs payment action', ''],
  'invoice.voided': ['invoice voided', ''],
  'lead.assigned': ['assigned a lead', ''],
  'lead.assignment_skipped': ['could not assign a lead', ''],
  'lead.chat_taken_over': ['took over a lead conversation', ''],
  'lead.consent_recorded': ['recorded consent for a lead', ''],
  'lead.consent_rejected': ['rejected consent for a lead', ''],
  'lead.created': ['added a lead', ''],
  'lead.merged': ['merged duplicate leads', ''],
  'lead.outreach_paused': ['paused outreach to a lead', ''],
  'lead.outreach_resumed': ['resumed outreach to a lead', ''],
  'lead.reassigned': ['reassigned a lead', ''],
  'lead.resubmitted': ['a lead came in again', ''],
  'lead.review_approved': ['approved a lead for outreach', ''],
  'lead.unmerged': ['undid a lead merge', ''],
  'lead.updated': ['edited a lead', ''],
  'nango.env_applied': ['applied OAuth keys for {x}', 'integrations'],
  'nango.integration_created': ['set up {x} in Nango', 'an integration'],
  'nango.integration_deleted': ['removed {x} from Nango', 'an integration'],
  'nango.integration_updated': ['changed {x} in Nango', 'an integration'],
  'organization.assistant_budget_set_by_staff': ['set the Virtual Assistant limit of {x}', 'the organization'],
  'organization.assistant_settings_updated': ['changed the Virtual Assistant settings of {x}', 'the organization'],
  'organization.access_ended': ['ended the access of {x}', 'the organization'],
  'organization.access_given': ['gave more time to {x}', 'the organization'],
  'organization.reactivated': ['reactivated {x}', 'the organization'],
  'organization.suspended': ['suspended {x}', 'the organization'],
  'outreach_batch.cancelled': ['cancelled an outreach batch', ''],
  'outreach_batch.completed': ['an outreach batch finished', ''],
  'outreach_batch.created': ['scheduled an outreach batch', ''],
  'outreach_batch.rescheduled': ['rescheduled an outreach batch', ''],
  'outreach_batch.started': ['an outreach batch started', ''],
  'primary_sync.disabled': ['turned off CRM sync with {x}', 'the CRM'],
  'primary_sync.enabled': ['turned on CRM sync with {x}', 'a CRM'],
  'primary_sync.leads_approved': ['approved leads from CRM sync', ''],
  'primary_sync.notice_dismissed': ['dismissed the CRM sync notice', ''],
  'primary_sync.paused': ['CRM sync with {x} was paused', 'the CRM'],
  'primary_sync.retried': ['retried CRM sync with {x}', 'the CRM'],
  'primary_sync.switched': ['switched the main CRM to {x}', 'another CRM'],
  'primary_sync.updated': ['changed CRM sync settings for {x}', 'the CRM'],
  'slack.user_linked': ['linked a Slack account to {x}', 'their account'],
  'slack.user_unlinked': ['unlinked Slack from {x}', 'an account'],
  'support.enquiry_handled': ['marked the enquiry from {x} handled', 'a visitor'],
  'support.enquiry_reopened': ['reopened the enquiry from {x}', 'a visitor'],
  'support.macro_created': ['added the saved reply {x}', 'a saved reply'],
  'support.macro_deleted': ['deleted the saved reply {x}', 'a saved reply'],
  'support.macro_updated': ['changed the saved reply {x}', 'a saved reply'],
  'support.note_added': ['added an internal note to {x}', 'a ticket'],
  'support.replied': ['replied to {x}', 'a ticket'],
  'support.ticket_created': ['opened {x}', 'a support ticket'],
  'support.ticket_opened_by_staff': ['opened {x} for the office', 'a ticket'],
  'support.ticket_updated': ['updated {x}', 'a support ticket'],
  'system.queue_failed_cleared': ['deleted the failed jobs in {x}', 'a job queue'],
  'system.queue_failed_retried': ['retried the failed jobs in {x}', 'a job queue'],
  'system.queue_job_retried': ['retried a job in {x}', 'a job queue'],
  'system.queue_paused': ['paused {x}', 'a job queue'],
  'system.queue_resumed': ['resumed {x}', 'a job queue'],
  'user.email_changed': ['changed the email of {x}', 'an account'],
  'user.email_verified': ['confirmed the email of {x}', 'their account'],
  'user.password_reset': ['reset the password of {x}', 'their account'],
  'user.password_reset_sent': ['sent a password reset link to {x}', 'a user'],
  'user.password_set_by_admin': ['set a password for {x}', 'a user'],
  'user.reactivated': ['reactivated {x}', 'a user'],
  'user.signed_out_everywhere': ['signed {x} out everywhere', 'a user'],
  'user.suspended': ['suspended {x}', 'a user'],
  'admin.created': ['added {x} as an admin', 'someone'],
  'admin.email_sent': ['sent {x}', 'an email'],
};

/** The sentence split around the subject, so the page can set the subject in bold. */
export function sentence(event: Pick<AuditEvent, 'action' | 'subject'> & {actorId?: string | null}): {before: string; subject: string | null; after: string} {
  // A person acting on their own account reads "confirmed the email of their account", not their own name twice.
  const self = event.subject?.link?.kind === 'user' && !!event.actorId && event.subject.link.id === event.actorId;
  const e = self ? {...event, subject: null} : event;
  const known = ACTION[e.action];
  if (!known) {
    const [area, ...rest] = e.action.split('.');
    const what = `${area.replace(/_/g, ' ')}: ${rest.join(' ').replace(/_/g, ' ') || 'event'}`;
    return {before: e.subject ? `${what} · ` : what, subject: e.subject?.name ?? null, after: ''};
  }
  const [template, fallback] = known;
  const at = template.indexOf('{x}');
  if (at < 0) return {before: template, subject: null, after: ''};
  if (e.subject) return {before: template.slice(0, at), subject: e.subject.name, after: template.slice(at + 3)};
  return {before: template.replace('{x}', fallback), subject: null, after: ''};
}

/** The whole sentence as text, first letter capital: "Connected Cal.com". */
export function describe(e: Pick<AuditEvent, 'action' | 'subject'> & {actorId?: string | null}): string {
  const s = sentence(e);
  const text = `${s.before}${s.subject ?? ''}${s.after}`.trim();
  return text[0].toUpperCase() + text.slice(1);
}

/** A short name for the action alone, for menus: "Connected an integration". */
export const actionLabel = (action: string) => describe({action, subject: null});

/** Before → after pairs when the event recorded them ({changes: {field: [from, to]}}). */
export function changesOf(payload: unknown): {field: string; from: unknown; to: unknown}[] {
  if (!payload || typeof payload !== 'object') return [];
  const changes = (payload as {changes?: unknown}).changes;
  if (!changes || typeof changes !== 'object') return [];
  // Recorded as [from, to] or as {from, to}.
  return Object.entries(changes as Record<string, unknown>).flatMap(([field, v]) => {
    if (Array.isArray(v) && v.length === 2) return [{field, from: v[0], to: v[1]}];
    if (v && typeof v === 'object' && ('from' in v || 'to' in v)) return [{field, from: (v as {from?: unknown}).from, to: (v as {to?: unknown}).to}];
    return [];
  });
}

export const fieldLabel = (f: string) =>
  f
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .replace(/^./, (c) => c.toUpperCase());

export const show = (v: unknown): string => (v === null || v === undefined || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** Payload keys that are internal ids or never shown (IP addresses are not shown anywhere). */
const HIDDEN = /(^|[a-z])(Id|Ids|ID)$|^id$|^ipAddress$|^providerConfigKey$|^changes$|^by$|^body$|^heading$|^button$|^messageIds$/;

const FACT_LABEL: Record<string, string> = {
  account: 'Account',
  provider: 'Integration',
  summary: 'Setting',
  reason: 'Reason',
  queue: 'Queue',
  jobs: 'Jobs',
  sessions: 'Devices signed out',
  number: 'Ticket',
  topic: 'Topic',
  priority: 'Priority',
  status: 'Status',
  trigger: 'Started by',
  auth: 'Sign-in method',
  method: 'How',
  emailMatched: 'Same email as Slack',
  rejected: 'Leads rejected',
  approvedKept: 'Approved leads kept',
  approved: 'Leads approved',
  released: 'Sent to outreach',
  connections: 'Connections',
  connectionsAffected: 'Connections affected',
  rows: 'Rows',
  scopes: 'Scopes',
  model: 'Model',
  label: 'Name',
  inputUsd: 'Input price ($ / 1M tokens)',
  outputUsd: 'Output price ($ / 1M tokens)',
  beforeMicros: 'Budget before',
  afterMicros: 'Budget after',
  displayName: 'Display name',
  clientIdChanged: 'Client ID changed',
  secretRotated: 'Secret changed',
  source: 'Source',
  startOutreach: 'Start outreach',
  awaitingConsent: 'Waiting for consent',
};

/** The payload as plain label / value pairs, ids and IP addresses left out. */
export function factsOf(payload: unknown, providerName: (p: string) => string): {label: string; value: string}[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return [];
  const out: {label: string; value: string}[] = [];
  for (const [k, v] of Object.entries(payload as Record<string, unknown>)) {
    if (HIDDEN.test(k) || v === undefined || v === '') continue;
    let value: string;
    if (k === 'provider' && typeof v === 'string') value = providerName(v);
    else if (k.endsWith('Micros')) value = v === null ? 'Plan default' : `$${(Number(v) / 1_000_000).toFixed(2)}`;
    else if (k === 'number' && typeof v === 'number') value = `#${v}`;
    else if (k === 'results' && Array.isArray(v))
      value = v.map((r) => `${providerName(String((r as {provider?: unknown}).provider ?? ''))} (${String((r as {outcome?: unknown}).outcome ?? '')})`).join(', ');
    else if (k === 'failed' && Array.isArray(v)) value = v.length ? v.map((f) => String((f as {to?: unknown}).to ?? '')).join(', ') : 'None';
    else if (typeof v === 'boolean') value = v ? 'Yes' : 'No';
    else if (typeof v === 'number') value = v.toLocaleString();
    else if (Array.isArray(v)) value = v.length ? v.map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(', ') : 'None';
    else if (v === null) value = '—';
    else if (typeof v === 'object') continue;
    else value = String(v).replace(/_/g, ' ');
    out.push({label: FACT_LABEL[k] ?? fieldLabel(k), value: value ? value[0].toUpperCase() + value.slice(1) : value});
  }
  return out;
}
