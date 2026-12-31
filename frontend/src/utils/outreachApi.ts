import { ApiError, apiFetch } from '../lib/api';

/**
 * "Call now / schedule" for approved imports (the backend's OUTREACH_SCHEDULING_ENABLED).
 * Switched off, every endpoint answers 404. `getOutreachConfig` asks the capability
 * flag first and, when it is off, resolves to null without calling them, so the
 * screens hide the scheduling controls with no failed request in the console.
 */

export type OutreachMode = 'now' | 'scheduled';

/**
 * How leads approved in bulk go on: called now, called from a time, or `save`: kept in Leads with no
 * outreach ("Save without calling") until someone starts them from Leads → Saved only.
 */
export interface OutreachChoice {
  mode: OutreachMode | 'save';
  /** Scheduled only: a wall-clock date (YYYY-MM-DD), time (HH:mm) and IANA zone. */
  date?: string;
  time?: string;
  timeZone?: string;
}

export interface OutreachSummary {
  batchId: string;
  mode: OutreachMode;
  startAt: string;
  timeZone: string;
  queued: number;
}

export interface OutreachConfig {
  timeZone: string;
  /** Null when the organization does not hold outreach back at night. */
  quietHours: { start: string; end: string } | null;
  /** Days of the week (0 = Sunday) nobody is contacted. Missing from a server older than the field: none. */
  skipDays?: number[];
  /** The concurrent call limit the call worker enforces (Call Capacity card). */
  maxConcurrentCalls: number;
  reservedCallSlots: number;
}

export type OutreachBatchStatus = 'pending' | 'running' | 'completed' | 'cancelled';

/** Where a launch came from. Null on launches from before the Outreach page (shown as "Bulk outreach"). */
export type LaunchSourceKind = 'file' | 'import_review' | 'app' | 'needs_review' | 'saved';

export interface OutreachBatch {
  id: string;
  mode: OutreachMode;
  status: OutreachBatchStatus;
  startAt: string;
  timeZone: string;
  total: number;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  /** The file's or the connected app's name, when there is one. */
  source: { kind: LaunchSourceKind | null; name: string | null };
  /**
   * What came of each lead, from the calls since its release (the best one wins): talked, voicemail,
   * no answer, failed, texted only, still waiting (incl. on a call now), skipped, cancelled.
   * `booked` overlaps the others; `removed`: leads deleted since the launch.
   */
  progress: {
    talked: number;
    voicemail: number;
    noAnswer: number;
    failed: number;
    texted: number;
    waiting: number;
    /** Texted or called once already, with more outreach steps to come. Overlaps the counts above. */
    inProgress?: number;
    skipped: number;
    /** Approved with the launch but never added to it (do not contact, no phone to call): not in its lead list. */
    held: number;
    cancelled: number;
    booked: number;
    removed: number;
  };
}

/** What came of one lead of a launch. `calling`: a call is going on, or its result is not in yet. */
export type LeadResult = 'talked' | 'voicemail' | 'no_answer' | 'failed' | 'calling' | 'texted' | 'waiting' | 'skipped' | 'cancelled';
export type LaunchLeadFilter = 'all' | 'talked' | 'voicemail' | 'no_answer' | 'failed' | 'waiting' | 'texted' | 'skipped' | 'cancelled' | 'booked';

export interface LaunchLead {
  leadId: string;
  name: string;
  phone: string | null;
  leadStatus: string;
  result: LeadResult;
  calls: number;
  lastCallAt: string | null;
  /** Skipped only: DO_NOT_CONTACT, STATUS_CHANGED, NO_DIALABLE_PHONE, AGENT_TAKEOVER, ALREADY_RELEASED. */
  skipReason: string | null;
}

export interface LaunchLeadsPage {
  items: LaunchLead[];
  total: number;
  page: number;
  pageSize: number;
}

const BASE = '/outreach';

// One question per page load, however many screens ask; forgotten after a failure so the next one asks again.
let enabledOnce: Promise<boolean> | null = null;

/** Whether the server has outreach scheduling on. A server from before the flag existed answers 404: off. */
export const outreachSchedulingEnabled = (): Promise<boolean> =>
  (enabledOnce ??= apiFetch<{ enabled: boolean }>(`${BASE}/enabled`, { auth: true })
    .then((r) => r.enabled)
    .catch((e) => {
      enabledOnce = null;
      if (e instanceof ApiError && e.status === 404) return false;
      throw e;
    }));

export const getOutreachConfig = async (): Promise<OutreachConfig | null> => {
  if (!(await outreachSchedulingEnabled())) return null;
  return apiFetch<OutreachConfig>(`${BASE}/config`, { auth: true }).catch((e) => {
    // Switched off between the two calls: the same as off.
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  });
};

export const listOutreachBatches = (): Promise<OutreachBatch[]> =>
  apiFetch<{ items: OutreachBatch[] }>(`${BASE}/batches`, { auth: true }).then((r) => r.items);

export const listLaunchLeads = (id: string, result: LaunchLeadFilter, page: number): Promise<LaunchLeadsPage> =>
  apiFetch(`${BASE}/batches/${id}/leads?result=${result}&page=${page}`, { auth: true });

export const cancelOutreachBatch = (id: string): Promise<{ cancelled: true; notStarted: number; repaused: number }> =>
  apiFetch(`${BASE}/batches/${id}/cancel`, { method: 'POST', auth: true });

export const rescheduleOutreachBatch = (id: string, when: { date: string; time: string; timeZone: string }): Promise<{ id: string; startAt: string; timeZone: string }> =>
  apiFetch(`${BASE}/batches/${id}/reschedule`, { method: 'POST', body: when, auth: true });

/** The wall clock in `timeZone` right now, as "YYYY-MM-DD HH:mm" — comparable as a string. */
export function wallClockNow(timeZone: string, now = new Date()): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
      .formatToParts(now)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

/** The earliest start worth offering in `timeZone`: at least 5 minutes out, on a 5-minute mark. */
export function earliestStart(timeZone: string, now = new Date()): { date: string; time: string } {
  const step = 5 * 60_000;
  const [date, time] = wallClockNow(timeZone, new Date(Math.ceil((now.getTime() + step) / step) * step)).split(' ');
  return { date, time };
}

/** `when` as it is while still ahead in its zone, else moved up to the earliest start. */
export const upcoming = <T extends { date: string; time: string; timeZone: string }>(when: T): T =>
  `${when.date} ${when.time}` > wallClockNow(when.timeZone) ? when : { ...when, ...earliestStart(when.timeZone) };

/** When a batch launches, in its own zone, e.g. "Tue, Oct 21, 6:00 PM IST". */
export function startLabel(startAt: string, timeZone: string): string {
  return new Date(startAt).toLocaleString('en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
}
