import type { SupportPriority, SupportTicketStatus, SupportTopic } from '@prisma/client';

export const SUPPORT_TOPICS = ['billing', 'integrations', 'messaging', 'assistant', 'account', 'bug', 'other'] as const satisfies readonly SupportTopic[];
export const SUPPORT_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const satisfies readonly SupportPriority[];
export const SUPPORT_STATUSES = ['open', 'pending', 'resolved', 'closed'] as const satisfies readonly SupportTicketStatus[];

export const TOPIC_LABEL: Record<SupportTopic, string> = {
  billing: 'Billing & plans',
  integrations: 'Integrations & imports',
  messaging: 'Texts & calls',
  assistant: 'Ask RealtyVA',
  account: 'Account & team',
  bug: 'Something is broken',
  other: 'Something else',
};

export const STATUS_LABEL: Record<SupportTicketStatus, string> = {
  open: 'Open',
  pending: 'Awaiting reply',
  resolved: 'Solved',
  closed: 'Closed',
};

const HOUR = 3_600_000;

/** How soon RealtyVA answers first, by priority. */
export const FIRST_RESPONSE_MS: Record<SupportPriority, number> = {
  urgent: HOUR,
  high: 4 * HOUR,
  normal: 24 * HOUR,
  low: 72 * HOUR,
};

export const firstResponseDue = (createdAt: Date, priority: SupportPriority) => new Date(createdAt.getTime() + FIRST_RESPONSE_MS[priority]);

/** How much the problem stops the customer, as they put it, and the priority it starts at. */
export const SUPPORT_IMPACTS = ['question', 'problem', 'blocking'] as const;
export type SupportImpact = (typeof SUPPORT_IMPACTS)[number];
export const IMPACT_PRIORITY: Record<SupportImpact, SupportPriority> = {
  question: 'low',
  problem: 'normal',
  blocking: 'high',
};

/** A solved ticket closes itself after this many quiet days. */
export const AUTO_CLOSE_DAYS = 7;

/** At most this many new requests per person a day (a stuck button, a script, abuse). */
export const DAILY_TICKET_LIMIT = 10;

export const MESSAGE_MAX = 10_000;
export const SUBJECT_MAX = 200;

export const ticketRef = (n: number) => `#${n}`;
