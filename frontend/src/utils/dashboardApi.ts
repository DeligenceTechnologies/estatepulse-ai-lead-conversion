import { apiFetch } from '../lib/api';

/** The dashboard's numbers: the whole office, or only the reader's own leads. Organization is the session's; no params. */
export interface OwnerDashboard {
  leads: {
    total: number;
    /** Today and the six days before it, in the office's time zone: the last seven days of trend14Days. */
    last7Days: number;
    /** The seven days before those, so the tile can show which way the week went. */
    previous7Days: number;
    /** Keyed by the backend's LeadStatus (new, contacting, engaged, follow_up, ...). */
    byStatus: Record<string, number>;
    /** Open leads only (not booked, closed or lost). */
    byTemperature: { hot: number; warm: number; cold: number; unrated: number };
  };
  /** Lead created -> first outreach, for leads of the last 30 days. Nulls when nothing was contacted. */
  speedToLead: { sample: number; medianSeconds: number | null; within60sPct: number | null };
  attention: {
    hotUnassigned: number;
    neverContacted: number;
    needsReview: number;
    /** Leads waiting in Import Review (rows of uploaded files, and leads added by hand that need consent); they count nowhere else until approved. Absent on an older server. */
    awaitingImportReview?: number;
  };
  calls7Days: {
    total: number;
    byStatus: Record<string, number>;
    /**
     * One result per call: talked | handoff | voicemail | no_answer | failed | running. A call that ended
     * on voicemail is "completed" by status, so only this says whether anyone talked. Absent on an older server.
     */
    byResult?: Record<string, number>;
  };
  upcomingAppointments: number;
  sources30Days: { name: string; count: number }[];
  /**
   * The last 14 days, oldest first, today last, in the office's time zone: leads that arrived,
   * AI calls placed and texts sent (failed ones left out). Missing from an older backend, and empty if its read failed.
   */
  trend14Days?: { day: string; leads: number; calls: number; texts: number }[];
}

export const getOwnerDashboard = (): Promise<OwnerDashboard> =>
  apiFetch<OwnerDashboard>('/dashboard', { auth: true });
