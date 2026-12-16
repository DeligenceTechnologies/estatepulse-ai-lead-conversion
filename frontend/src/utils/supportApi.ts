import { apiFetch } from '../lib/api';

/**
 * Help & support: requests to the RealtyVA team and their conversation (/api/v1/support).
 * Everyone sees their own requests; an owner or admin (organization.update) sees the whole office's.
 */

export type SupportTopic = 'billing' | 'integrations' | 'messaging' | 'assistant' | 'account' | 'bug' | 'other';
export type SupportImpact = 'question' | 'problem' | 'blocking';
export type SupportStatus = 'open' | 'pending' | 'resolved' | 'closed';

export interface SupportTicketRow {
  id: string;
  number: number;
  subject: string;
  topic: SupportTopic;
  status: SupportStatus;
  requesterName: string;
  customerUnread: boolean;
  mine: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SupportList {
  tickets: SupportTicketRow[];
  unread: number;
  active: number;
  seesWholeOffice: boolean;
}

export interface SupportMessage {
  id: string;
  authorType: 'customer' | 'staff' | 'system';
  authorName: string;
  body: string;
  mine: boolean;
  createdAt: string;
}

export interface SupportThread {
  ticket: {
    id: string;
    number: number;
    subject: string;
    topic: SupportTopic;
    status: SupportStatus;
    requesterName: string;
    mine: boolean;
    createdAt: string;
    updatedAt: string;
    closedAt: string | null;
  };
  messages: SupportMessage[];
}

export const supportApi = {
  list: (status: 'active' | 'closed') =>
    apiFetch<SupportList>(`/v1/support/tickets?status=${status}`, {
      auth: true,
    }),
  summary: () =>
    apiFetch<{ unread: number; active: number }>('/v1/support/summary', {
      auth: true,
    }),
  get: (id: string) => apiFetch<SupportThread>(`/v1/support/tickets/${id}`, { auth: true }),
  create: (body: { topic: SupportTopic; impact: SupportImpact; subject: string; message: string; page?: string }) =>
    apiFetch<{ id: string; number: number }>('/v1/support/tickets', {
      method: 'POST',
      body,
      auth: true,
    }),
  reply: (id: string, message: string) =>
    apiFetch<{ reopened: boolean }>(`/v1/support/tickets/${id}/messages`, {
      method: 'POST',
      body: { message },
      auth: true,
    }),
  resolve: (id: string) =>
    apiFetch<{ status: SupportStatus }>(`/v1/support/tickets/${id}/resolve`, {
      method: 'POST',
      auth: true,
    }),
};

/** Fired after a request changes, so the sidebar badge refreshes. */
export const SUPPORT_CHANGED_EVENT = 'realtyva:support-changed';
export const supportChanged = () => window.dispatchEvent(new Event(SUPPORT_CHANGED_EVENT));

export const TOPICS: { value: SupportTopic; label: string; hint: string }[] = [
  {
    value: 'bug',
    label: 'Something is broken',
    hint: 'An error, a page that will not load, data that looks wrong',
  },
  {
    value: 'integrations',
    label: 'Integrations & imports',
    hint: 'Lead sources, CRMs, Google Sheets, file imports',
  },
  {
    value: 'messaging',
    label: 'Texts & calls',
    hint: 'SMS, AI calls, phone numbers, delivery',
  },
  { value: 'assistant', label: 'Ask RealtyVA', hint: 'The in-app assistant' },
  {
    value: 'billing',
    label: 'Billing & plans',
    hint: 'Invoices, payments, changing plan',
  },
  {
    value: 'account',
    label: 'Account & team',
    hint: 'Sign-in, team members, roles',
  },
  { value: 'other', label: 'Something else', hint: 'Questions and ideas' },
];

export const TOPIC_LABEL = Object.fromEntries(TOPICS.map((t) => [t.value, t.label])) as Record<SupportTopic, string>;

export const IMPACTS: { value: SupportImpact; label: string; hint: string }[] = [
  { value: 'question', label: 'A question', hint: 'Nothing is broken' },
  {
    value: 'problem',
    label: 'Something isn’t working',
    hint: 'I can still work',
  },
  {
    value: 'blocking',
    label: 'It’s stopping our work',
    hint: 'Leads or calls are affected',
  },
];

export const STATUS_INFO: Record<SupportStatus, { label: string; tone: string }> = {
  open: {
    label: 'With RealtyVA',
    tone: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  },
  pending: {
    label: 'Awaiting your reply',
    tone: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  },
  resolved: {
    label: 'Solved',
    tone: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  },
  closed: {
    label: 'Closed',
    tone: 'bg-slate-500/15 text-slate-300 border-slate-600',
  },
};
