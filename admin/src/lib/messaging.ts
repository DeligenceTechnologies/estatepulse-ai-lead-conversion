/** SMS & Calls across customer organizations (backend: /api/admin/messaging*). Lead phones arrive masked. */

/** A URL value that must be one of `allowed`. */
export const pick = <T extends string>(v: string | null, allowed: readonly T[], fallback: T): T => (v && (allowed as readonly string[]).includes(v) ? (v as T) : fallback);
/** Sets URL query values; null (or the default) removes one. */
export type Update = (next: Record<string, string | null>) => void;

export interface MessagingOverview {
  range: {days: number; since: string; bucket: 'hour' | 'day'; timeZone: string};
  texts: {
    sent: number;
    delivered: number;
    failed: number;
    pending: number;
    received: number;
    byAi: number;
    byAgent: number;
    leadsTexted: number;
    leadsReplied: number;
    deliveryRate: number | null;
    replyRate: number | null;
    prev: {sent: number; deliveryRate: number | null; replyRate: number | null; failed: number};
  };
  calls: {
    placed: number;
    inbound: number;
    connected: number;
    voicemail: number;
    failed: number;
    live: number;
    minutes: number;
    avgConnectedSeconds: number;
    dncDetected: number;
    connectRate: number | null;
    prev: {placed: number; minutes: number; connectRate: number | null};
  };
  transfers: {total: number; connected: number; no_agent: number; abandoned: number; failed: number};
  optOuts: {current: number; prev: number};
  trend: {t: string; sent: number; delivered: number; failed: number; received: number; calls: number; connected: number; minutes: number}[];
  callOutcomes: {outcome: string; count: number; minutes: number}[];
  failureReasons: {code: string | null; reason: string | null; count: number; organizations: number; topCarrier: string | null; lastAt: string}[];
  /** 7 rows (Mon…Sun) × 24 hours, in each organization's own time zone. */
  replyHeatmap: number[][];
  accounts: {organizations: number; connected: number; keyRejected: number; noNumber: number; missing: number};
}

export type MessagingIssue = 'key_rejected' | 'no_account' | 'no_number' | 'low_delivery' | 'failures';

export interface MessagingOrgRow {
  id: string;
  name: string;
  suspended: boolean;
  leads: number;
  texts: {sent: number; delivered: number; failed: number; received: number; deliveryRate: number | null};
  calls: {placed: number; connected: number; minutes: number; connectRate: number | null};
  optOuts: number;
  lastActivityAt: string | null;
  account: {status: string; label: string | null; phoneNumber: string | null; keyRejected: boolean; lastErrorAt: string | null; since: string | null} | null;
  issues: MessagingIssue[];
}

export interface MessagingOrgList {
  rows: MessagingOrgRow[];
  total: number;
  page: number;
  pageSize: number;
  counts: {all: number; attention: number; active: number; no_account: number};
  lowDeliveryRate: number;
}

interface LogBase {
  id: string;
  at: string;
  organization: {id: string; name: string};
  lead: {id: string; name: string | null; phone: string | null};
}

export interface TextLogRow extends LogBase {
  direction: 'inbound' | 'outbound';
  sender: 'ai' | 'user' | 'lead';
  agentName: string | null;
  status: 'pending' | 'sent' | 'delivered' | 'failed' | 'received';
  preview: string;
  failureCode: string | null;
  failureReason: string | null;
  carrier: string | null;
  deliveredAt: string | null;
}

export interface CallLogRow extends LogBase {
  direction: string;
  status: string;
  disposition: string | null;
  durationSeconds: number | null;
  summary: string | null;
  hasRecording: boolean;
  handoffRequested: boolean;
  dncDetected: boolean;
  transferStatus: string | null;
}

export type MessagingLog = {total: number; page: number; pageSize: number} & ({kind: 'texts'; rows: TextLogRow[]} | {kind: 'calls'; rows: CallLogRow[]});

type Tone = 'good' | 'warn' | 'bad' | 'info' | 'neutral';

/** How a call ended, in words, with a colour for charts and a tone for pills. */
export const CALL_OUTCOME: Record<string, {label: string; tone: Tone; color: string}> = {
  connected: {label: 'Talked', tone: 'good', color: 'var(--s1)'},
  voicemail: {label: 'Voicemail', tone: 'info', color: 'var(--s3)'},
  no_answer: {label: 'No answer', tone: 'neutral', color: 'var(--s5)'},
  busy: {label: 'Busy', tone: 'neutral', color: 'var(--s6)'},
  rejected: {label: 'Declined', tone: 'warn', color: 'var(--s4)'},
  short: {label: 'Hung up early', tone: 'warn', color: 'var(--s7)'},
  invalid_number: {label: 'Wrong number', tone: 'bad', color: 'var(--s8)'},
  failed: {label: 'Failed', tone: 'bad', color: 'var(--s8)'},
  in_progress: {label: 'In progress', tone: 'info', color: 'var(--s2)'},
  unknown: {label: 'Not recorded', tone: 'neutral', color: 'var(--s5)'},
};

export const callOutcomeOf = (r: CallLogRow): string =>
  ['queued', 'ringing', 'in_progress'].includes(r.status) ? 'in_progress' : (r.disposition ?? (r.status === 'failed' ? 'failed' : r.status === 'no_answer' ? 'no_answer' : 'unknown'));

export const TEXT_STATUS: Record<TextLogRow['status'], {label: string; tone: Tone}> = {
  delivered: {label: 'Delivered', tone: 'good'},
  failed: {label: 'Failed', tone: 'bad'},
  sent: {label: 'Sent', tone: 'info'},
  pending: {label: 'Sending', tone: 'info'},
  received: {label: 'Received', tone: 'neutral'},
};

export const TRANSFER_STATUS: Record<string, string> = {
  connected: 'Agent took it',
  no_agent: 'No agent answered',
  abandoned: 'Lead hung up',
  failed: 'Transfer failed',
  dialing: 'Ringing agents',
};

export const ISSUE: Record<MessagingIssue, {label: string; tone: Tone; explain: string}> = {
  key_rejected: {label: 'Key rejected', tone: 'bad', explain: 'Telnyx refuses their API key: every text and call fails until they reconnect it.'},
  no_account: {label: 'No Telnyx', tone: 'warn', explain: 'No Telnyx account connected: the AI cannot text or call their leads.'},
  no_number: {label: 'No number', tone: 'warn', explain: 'Telnyx is connected but no phone number is set to send from.'},
  low_delivery: {label: 'Low delivery', tone: 'bad', explain: 'Many texts are not delivered: check the failure reasons (often carrier filtering or 10DLC registration).'},
  failures: {label: 'Failures', tone: 'warn', explain: 'Ten or more texts failed in this period.'},
};
