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
  assistant: {label: 'AI & assistant', icon: Sparkles, tone: 'bg-fuchsia-500/15 text-fuchsia-600 dark:text-fuchsia-300'},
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

/** What happened, as the end of a sentence that starts with who did it. */
const ACTION: Record<string, string> = {
  'ai.price_added': 'added an AI model price',
  'ai.price_removed': 'removed an AI model price',
  'ai.price_updated': 'changed an AI model price',
  'ai.settings_updated': 'changed the AI assistant settings',
  'assistant.bulk': 'ran a bulk assistant action',
  'audit.exported': 'exported the audit log',
  'billing.checkout_started': 'started checkout',
  'billing.plan_upgraded': 'changed plan',
  'billing.portal_opened': 'opened the billing portal',
  'custom_webhook.created': 'created a custom webhook',
  'custom_webhook.deleted': 'deleted a custom webhook',
  'custom_webhook.secret_rotated': 'rotated a webhook secret',
  'custom_webhook.updated': 'changed a custom webhook',
  'file_import.approved': 'approved a file import',
  'file_import.rejected': 'rejected a file import',
  'file_import.removed': 'removed a file import',
  'integration.connect_started': 'started connecting an integration',
  'integration.connected': 'connected an integration',
  'integration.disconnected': 'disconnected an integration',
  'integration.reauth_required': 'integration needs to sign in again',
  'integration.reconnected': 'reconnected an integration',
  'integration.removed_remotely': 'integration was removed at the provider',
  'integration.settings_updated': 'changed integration settings',
  'integration.sync_queued': 'started an integration sync',
  'invoice.marked_uncollectible': 'invoice marked uncollectible',
  'invoice.payment_action_required': 'invoice needs payment action',
  'invoice.voided': 'invoice voided',
  'lead.assigned': 'assigned a lead',
  'lead.consent_recorded': 'recorded lead consent',
  'lead.consent_rejected': 'rejected lead consent',
  'lead.created': 'created a lead',
  'lead.merged': 'merged duplicate leads',
  'lead.outreach_paused': 'paused outreach to a lead',
  'lead.outreach_resumed': 'resumed outreach to a lead',
  'lead.reassigned': 'reassigned a lead',
  'lead.resubmitted': 'lead submitted again',
  'lead.review_approved': 'approved a lead for outreach',
  'lead.unmerged': 'undid a lead merge',
  'lead.updated': 'edited a lead',
  'nango.env_applied': 'applied Nango settings',
  'nango.integration_created': 'added a Nango integration',
  'nango.integration_deleted': 'deleted a Nango integration',
  'nango.integration_updated': 'changed a Nango integration',
  'organization.assistant_budget_set_by_staff': 'set the assistant budget',
  'organization.assistant_settings_updated': 'changed assistant settings',
  'organization.reactivated': 'reactivated the organization',
  'organization.suspended': 'suspended the organization',
  'outreach_batch.cancelled': 'cancelled an outreach batch',
  'outreach_batch.completed': 'outreach batch finished',
  'outreach_batch.created': 'created an outreach batch',
  'outreach_batch.rescheduled': 'rescheduled an outreach batch',
  'outreach_batch.started': 'started an outreach batch',
  'primary_sync.disabled': 'turned off CRM sync',
  'primary_sync.enabled': 'turned on CRM sync',
  'primary_sync.leads_approved': 'approved leads from CRM sync',
  'primary_sync.paused': 'paused CRM sync',
  'primary_sync.retried': 'retried CRM sync',
  'primary_sync.switched': 'switched the main CRM',
  'primary_sync.updated': 'changed CRM sync settings',
  'slack.user_linked': 'linked a Slack account',
  'support.enquiry_handled': 'marked a website enquiry handled',
  'support.enquiry_reopened': 'reopened a website enquiry',
  'support.macro_created': 'added a saved reply',
  'support.macro_deleted': 'deleted a saved reply',
  'support.macro_updated': 'changed a saved reply',
  'support.note_added': 'added an internal note to a ticket',
  'support.replied': 'replied to a support ticket',
  'support.ticket_created': 'opened a support ticket',
  'support.ticket_opened_by_staff': 'opened a ticket for the office',
  'support.ticket_updated': 'updated a support ticket',
  'system.queue_failed_retried': 'retried failed jobs',
  'system.queue_failed_cleared': 'deleted failed jobs',
  'system.queue_job_retried': 'retried a job',
  'system.queue_paused': 'paused a job queue',
  'system.queue_resumed': 'resumed a job queue',
  'user.email_changed': 'changed an email address',
  'user.email_verified': 'verified their email',
  'user.password_reset': 'reset their password',
  'user.password_reset_sent': 'sent a password reset email',
  'user.password_set_by_admin': 'set a password for a user',
  'user.reactivated': 'reactivated a user',
  'user.signed_out_everywhere': 'signed a user out everywhere',
  'user.suspended': 'suspended a user',
};

/** "support.ticket_updated" → "updated a support ticket"; unknown actions read from their name. */
export function describe(action: string): string {
  if (ACTION[action]) return ACTION[action];
  const [area, ...rest] = action.split('.');
  const what = rest.join(' ').replace(/_/g, ' ');
  return `${area.replace(/_/g, ' ')}: ${what || 'event'}`;
}

/** A short name for the action, for menus: "Updated a support ticket". */
export const actionLabel = (action: string) => {
  const d = describe(action);
  return d[0].toUpperCase() + d.slice(1);
};

/** Before → after pairs when the event recorded them ({changes: {field: [from, to]}}). */
export function changesOf(payload: unknown): {field: string; from: unknown; to: unknown}[] {
  if (!payload || typeof payload !== 'object') return [];
  const changes = (payload as {changes?: unknown}).changes;
  if (!changes || typeof changes !== 'object') return [];
  return Object.entries(changes as Record<string, unknown>)
    .filter(([, v]) => Array.isArray(v) && v.length === 2)
    .map(([field, v]) => ({field, from: (v as unknown[])[0], to: (v as unknown[])[1]}));
}

export const fieldLabel = (f: string) =>
  f
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .replace(/^./, (c) => c.toUpperCase());

export const show = (v: unknown): string => (v === null || v === undefined || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v));
