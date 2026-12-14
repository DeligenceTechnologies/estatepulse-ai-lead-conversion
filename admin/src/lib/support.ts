import {apiFetch} from './api';

export type TicketStatus = 'open' | 'pending' | 'resolved' | 'closed';
export type TicketPriority = 'low' | 'normal' | 'high' | 'urgent';
export type TicketTopic = 'billing' | 'integrations' | 'messaging' | 'assistant' | 'account' | 'bug' | 'other';
export type SlaState = 'met' | 'late' | 'overdue' | 'due_soon' | 'on_track' | 'none';
export type SupportView = 'open' | 'mine' | 'unassigned' | 'overdue' | 'pending' | 'resolved' | 'closed' | 'all';

export interface TicketRow {
  id: string;
  number: number;
  subject: string;
  topic: TicketTopic;
  priority: TicketPriority;
  status: TicketStatus;
  source: 'app' | 'staff' | 'website';
  requesterName: string;
  requesterEmail: string;
  assigneeId: string | null;
  assigneeName: string | null;
  firstResponseDueAt: string;
  firstRespondedAt: string | null;
  lastCustomerAt: string | null;
  lastStaffAt: string | null;
  createdAt: string;
  updatedAt: string;
  organization: {id: string; name: string};
  replies: number;
  sla: SlaState;
  awaitingUs: boolean;
}

export type Counts = Record<SupportView | 'enquiries', number>;

export interface TicketList {
  total: number;
  page: number;
  pageSize: number;
  counts: Counts;
  tickets: TicketRow[];
}

export interface Staff {
  id: string;
  name: string;
  email: string;
}

export interface ThreadMessage {
  id: string;
  authorType: 'customer' | 'staff' | 'system';
  authorId: string | null;
  authorName: string;
  body: string;
  internal: boolean;
  createdAt: string;
}

export interface TicketDetail {
  ticket: TicketRow & {
    orgId: string;
    requesterId: string | null;
    context: {page?: string | null; userAgent?: string | null; plan?: string; subscriptionStatus?: string | null; impact?: string; openedBy?: string};
    customerUnread: boolean;
    resolvedAt: string | null;
    closedAt: string | null;
  };
  messages: ThreadMessage[];
  organization: {
    id: string;
    name: string;
    status: string;
    createdAt: string;
    subscription: {plan: string; status: string; currentPeriodEnd: string | null} | null;
    _count: {users: number; leads: number};
    suspended: boolean;
    requesterSuspended: boolean;
  } | null;
  requester: {id: string; name: string; email: string; status: string; lastLoginAt: string | null; roles: string[]} | null;
  otherTickets: {id: string; number: number; subject: string; status: TicketStatus; createdAt: string}[];
  staff: Staff[];
}

export interface SupportStats {
  firstResponseSec: number | null;
  resolveSec: number | null;
  slaMetPct: number | null;
  resolved30d: number;
  byTopic: {topic: TicketTopic; label: string; count: number}[];
  created: {day: string; count: number}[];
}

export interface Macro {
  id: string;
  title: string;
  body: string;
  updatedAt: string;
}

export type EnquiryTopic = 'demo' | 'pricing' | 'setup' | 'partnership' | 'support' | 'other';

export interface Enquiry {
  id: string;
  topic: EnquiryTopic;
  name: string;
  email: string;
  company: string | null;
  phone: string | null;
  message: string;
  page: string | null;
  createdAt: string;
  handledAt: string | null;
  handledByName: string | null;
  account: {userId: string; orgId: string; organizationName: string} | null;
}

export interface EnquiryList {
  total: number;
  page: number;
  pageSize: number;
  newCount: number;
  enquiries: Enquiry[];
}

export interface Member {
  id: string;
  name: string;
  email: string;
  status: string;
  admin: boolean;
}

const json = (method: string, body?: unknown): RequestInit => ({method, ...(body === undefined ? {} : {body: JSON.stringify(body)})});

export const supportApi = {
  reply: (id: string, body: {message: string; internal?: boolean; status?: TicketStatus}) => apiFetch<TicketDetail>(`/admin/support/tickets/${id}/messages`, json('POST', body)),
  update: (id: string, body: {status?: TicketStatus; priority?: TicketPriority; topic?: TicketTopic; assigneeId?: string | null}) =>
    apiFetch<TicketDetail>(`/admin/support/tickets/${id}`, json('PATCH', body)),
  create: (body: {orgId: string; requesterId?: string; topic: TicketTopic; priority: TicketPriority; subject: string; message: string; notify?: boolean; enquiryId?: string}) =>
    apiFetch<{id: string; number: number}>('/admin/support/tickets', json('POST', body)),
  members: (orgId: string) => apiFetch<Member[]>(`/admin/support/organizations/${orgId}/members`),
  createMacro: (body: {title: string; body: string}) => apiFetch<Macro>('/admin/support/macros', json('POST', body)),
  updateMacro: (id: string, body: {title: string; body: string}) => apiFetch<Macro>(`/admin/support/macros/${id}`, json('PATCH', body)),
  deleteMacro: (id: string) => apiFetch<{deleted: boolean}>(`/admin/support/macros/${id}`, json('DELETE')),
  setHandled: (id: string, handled: boolean) => apiFetch<{handled: boolean}>(`/admin/support/enquiries/${id}/handled`, json(handled ? 'POST' : 'DELETE')),
};

export const STATUS: Record<TicketStatus, {label: string; tone: 'info' | 'warn' | 'good' | 'neutral'}> = {
  open: {label: 'Open', tone: 'info'},
  pending: {label: 'Awaiting customer', tone: 'warn'},
  resolved: {label: 'Solved', tone: 'good'},
  closed: {label: 'Closed', tone: 'neutral'},
};

export const PRIORITY: Record<TicketPriority, {label: string; tone: 'bad' | 'warn' | 'neutral' | 'info'}> = {
  urgent: {label: 'Urgent', tone: 'bad'},
  high: {label: 'High', tone: 'warn'},
  normal: {label: 'Normal', tone: 'info'},
  low: {label: 'Low', tone: 'neutral'},
};

export const TOPIC: Record<TicketTopic, string> = {
  billing: 'Billing & plans',
  integrations: 'Integrations & imports',
  messaging: 'Texts & calls',
  assistant: 'Ask RealtyVA',
  account: 'Account & team',
  bug: 'Something is broken',
  other: 'Something else',
};

export const ENQUIRY_TOPIC: Record<EnquiryTopic, string> = {
  demo: 'Demo',
  pricing: 'Pricing',
  setup: 'Setup',
  partnership: 'Partnership',
  support: 'Support',
  other: 'Other',
};

export const VIEWS: {value: SupportView; label: string}[] = [
  {value: 'open', label: 'Open'},
  {value: 'mine', label: 'Mine'},
  {value: 'unassigned', label: 'Unassigned'},
  {value: 'overdue', label: 'Overdue'},
  {value: 'pending', label: 'Awaiting customer'},
  {value: 'resolved', label: 'Solved'},
  {value: 'closed', label: 'Closed'},
  {value: 'all', label: 'All'},
];

/** "due in 3h", "2h overdue", "answered in 14m". */
export function slaText(t: Pick<TicketRow, 'sla' | 'firstResponseDueAt' | 'firstRespondedAt' | 'createdAt'>): string {
  const left = Date.parse(t.firstResponseDueAt) - Date.now();
  if (t.firstRespondedAt) return `answered in ${span(Date.parse(t.firstRespondedAt) - Date.parse(t.createdAt))}`;
  if (t.sla === 'none') return 'no reply needed';
  return left < 0 ? `${span(-left)} overdue` : `reply due in ${span(left)}`;
}

export function span(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60_000));
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}
