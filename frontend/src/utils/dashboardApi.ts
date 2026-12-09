import { apiFetch } from '../lib/api';

/** The owner's office-wide numbers. Organization is the session's; no params. */
export interface OwnerDashboard {
  leads: {
    total: number;
    last7Days: number;
    /** The seven days before those, so the tile can show which way the week went. */
    previous7Days: number;
    /** new | contacted | qualified | nurture | booked | closed | lost */
    byStatus: Record<string, number>;
    /** Open leads only (not booked, closed or lost). */
    byTemperature: { hot: number; warm: number; cold: number; unrated: number };
  };
  /** Lead created -> first outreach, last 30 days. Nulls when nothing was contacted. */
  speedToLead: { sample: number; medianSeconds: number | null; within60sPct: number | null };
  attention: {
    hotUnassigned: number;
    neverContacted: number;
    needsReview: number;
    /** Imported leads still waiting in Import Review; they count nowhere else until approved. Absent on an older server. */
    awaitingImportReview?: number;
  };
  calls7Days: { total: number; byStatus: Record<string, number> };
  upcomingAppointments: number;
  sources30Days: { name: string; count: number }[];
  /**
   * The last 14 days, oldest first, today last, in the office's time zone: leads that arrived,
   * AI calls placed and texts sent. Missing from an older backend, and empty if its read failed.
   */
  trend14Days?: { day: string; leads: number; calls: number; texts: number }[];
}

export const getOwnerDashboard = (): Promise<OwnerDashboard> =>
  apiFetch<OwnerDashboard>('/dashboard', { auth: true });
