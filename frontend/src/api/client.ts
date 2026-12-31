import {
  NETWORK_MESSAGE,
  decodeError,
  endSessionIfUnauthenticated,
  getFreshToken,
  hasStoredSession,
  refreshAccessToken,
} from '../lib/api';
import type { FollowUpReason } from '../types';
import type { Paginated } from '../utils/usersApi';
import type { ReviewApprovals } from '../utils/leadReview';
import type { OutreachChoice, OutreachSummary } from '../utils/outreachApi';

/**
 * Typed client for the RealtyVA ingestion API.
 *
 * IMPORTANT: nothing under src/api/ may import from src/context/AppContext, and
 * nothing under src/context/ may import from here. AppContext is the in-browser
 * demo store (localStorage); this module talks to the real backend. Keeping the
 * dependency one-directional is what stops the two from being accidentally
 * merged — see the DEMO / LIVE badges in the UI.
 *
 * Requests go to a relative `/api` path, which the Vite dev server forwards to
 * the backend (and `VITE_API_URL` points at in production), carrying the same
 * session token the rest of the app uses. The backend's guard reads the
 * organization off that token.
 *
 * No API key is involved. An ingestion key can read a whole tenant, so it must
 * never reach the browser; and because the org comes from the session rather
 * than from a key baked into the build, two logged-in organizations can never
 * share one credential.
 */

// Same rule as src/lib/api.ts: relative in development, where the Vite proxy
// makes the API same-origin, and an absolute origin in production, where the
// SPA is served from a CDN that has no /api of its own.
const BASE = `${import.meta.env.VITE_API_URL ?? ''}/api`;

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const send = async (token: string | null): Promise<Response> => {
    try {
      return await fetch(`${BASE}${path}`, {
        ...init,
        headers: {
          'Content-Type': 'application/json',
          // Same session token the rest of the app uses. The bridge rejects the
          // request without it, so an expired session fails here rather than
          // silently reading another org's data.
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(init?.headers ?? {}),
        },
      });
    } catch {
      throw new ApiError(0, 'NETWORK', NETWORK_MESSAGE);
    }
  };

  let res = await send(await getFreshToken());
  let body = await readBody(res);

  // Expired between the freshness check and the server: refresh once, replay.
  if (res.status === 401 && hasStoredSession() && decodeError(401, body).code === 'TOKEN_EXPIRED') {
    try {
      res = await send(await refreshAccessToken());
      body = await readBody(res);
    } catch {
      /* the refresh ended the session; fall through to the 401 below */
    }
  }

  if (res.status === 204) return undefined as T;

  if (!res.ok) {
    // A non-JSON body (a proxy error page) decodes to no code at all, which
    // endSessionIfUnauthenticated treats as a rejected token on a 401.
    const err = body === null ? null : decodeError(res.status, body);

    // A rejected session ends here exactly as it does in lib/api's apiFetch.
    // Without this the view showed "your session has expired" inside a shell
    // that still believed it was signed in, until the user reloaded by hand.
    endSessionIfUnauthenticated(res.status, err?.code);

    throw new ApiError(res.status, err?.code ?? `HTTP_${res.status}`, err?.message ?? friendlyMessage(res.status));
  }

  return body as T;
}

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    // Non-JSON response (a proxy error page, typically).
    return null;
  }
}

function friendlyMessage(status: number): string {
  switch (status) {
    case 401:
      return 'Your session has expired. Sign in again.';
    case 404:
      return 'Not found.';
    case 429:
      return 'Too many requests. Please wait a moment and try again.';
    case 503:
      return 'RealtyVA is briefly unavailable. Please try again in a moment.';
    default:
      return status >= 500 ? 'Something went wrong on our end. Please try again.' : 'That request could not be completed.';
  }
}

// --- Types -----------------------------------------------------------------

// --- Endpoints -------------------------------------------------------------

export const api = {
  health: () => request<{ status: string; database: string; time: string }>('/v1/health'),
};

// --- Leads -----------------------------------------------------------------

/**
 * Where a lead stands with outreach, for the line under its status: waiting in a
 * scheduled batch, queued for a call slot, just released to the strategy,
 * skipped at release, paused, or not called yet (saved without calling, a cancelled schedule,
 * paused before its first call). Null when the status already says it all.
 */
export type LeadOutreach =
  | { state: 'scheduled'; startAt: string; timeZone: string }
  | { state: 'waiting' | 'released' | 'paused' | 'not_called' | 'up_next' }
  | { state: 'skipped'; reason: string | null };

/**
 * The lead's own time zone, worked out on every read: the zone their source
 * provided or an agent set (`verified`), else their phone's area code
 * (`inferred`); `needs_review` when the number sits in more than one zone or
 * is toll-free, `unknown` without a usable number. Only verified and inferred
 * leads are contacted. The jurisdiction is an estimate from the phone number,
 * never proof of where they live; it picks the legal calling hours.
 */
export interface LeadTimezone {
  zone: string | null;
  status: 'verified' | 'inferred' | 'needs_review' | 'unknown';
  source: 'provided' | 'phone' | null;
  /** False: no usable phone number, so the lead cannot be called or texted whatever the zone. */
  hasPhone: boolean;
  candidates: string[];
  jurisdiction: { country: string | null; region: string | null; status: 'estimated' | 'conflict' | 'unknown' };
  /** Why, in a few words: "from area code 604", "toll-free or non-geographic number". */
  reason: string;
}

export interface LiveLead {
  id: string;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  phone: string | null;
  phoneValid: boolean;
  /** False => the address is stored but is never used to match this lead to another. */
  emailValid: boolean;
  status: string;
  /** Why the lead is in this status (e.g. "Call failed: …", "No answer …"); shown on hover. */
  statusReason: string | null;
  /** Set only when status is follow_up. */
  followUpReason: FollowUpReason | null;
  temperature: string | null;
  score: number;
  location: string | null;
  timeline: string | null;
  buyingIntent: string | null;
  financingStatus: string | null;
  minBudget: number | null;
  maxBudget: number | null;
  bedrooms: number | null;
  motivation: string | null;
  consentStatus: string;
  dncStatus: boolean;
  /** True: nothing automated contacts this lead until it is released. */
  automationPaused?: boolean;
  outreach?: LeadOutreach | null;
  timezone: LeadTimezone;
  customFields: Record<string, string>;
  /** An answer we could not store, or a contact detail we could not use. */
  needsReview: boolean;
  reviewReasons: string[];
  submissionCount: number;
  /**
   * Open pairs on the Duplicates screen this lead is in (0 when none). A pair
   * answered "Not the same person" no longer counts, so the warning goes with it.
   */
  openDuplicates: number;
  /**
   * `name` is the form's label ('Buyer Inquiry'). `type` is the transport and is
   * always 'webhook'; the badge reads `provider`/`connectionMethod` instead, so
   * a form connected through Tally's API says so.
   */
  source: {
    id: string;
    name: string;
    type: string;
    provider: string | null;
    connectionMethod: string | null;
  } | null;
  /** The one current assignment; null means unassigned. */
  assignedAgent: {
    /** agent_profiles.id */
    id: string;
    name: string;
    /** 'manual' today; routing will add 'geographic' and 'round_robin'. */
    assignmentType: string;
    assignedAt: string;
  } | null;
  createdAt: string;
  updatedAt: string;
}

/** What PUT /v1/leads/:id/assignment answers. */
export interface LeadAssignment {
  leadId: string;
  agent: { id: string; name: string };
  assignmentType: string;
  assignedAt: string;
  /** False when the lead was already with that agent and nothing changed. */
  changed: boolean;
}

/**
 * Fired on window after this tab changes a lead, so the pipeline refetches at
 * once. The server's live `lead.assigned` event does the same for other tabs;
 * this one does not depend on the stream being connected.
 */
export const LEADS_CHANGED_EVENT = 'realtyva:leads-changed';

export interface LeadStats {
  byStatus: Record<string, number>;
  byTemperature: Record<string, number>;
  total: number;
  /** Leads waiting for a person to approve them (All Leads → Needs review; the Dashboard's "Flagged for review"). */
  needsReview: number;
  /** Leads → Saved only: in Leads, never contacted, nothing starts by itself. All are status new. Missing from an older server. */
  notCalled?: number;
  /** New leads outreach reaches next by itself: the sidebar badge. Missing from an older server. */
  upNext?: number;
  /** Sources and agents that hold at least one lead: the Leads screen's filter options. */
  /** `code` is unique per organization; `name` is not, so it is what tells two alike apart. */
  sources: { id: string; name: string; code: string }[];
  /** Keyed by user id — the same id a lead's assignment holds. */
  agents: { id: string; name: string }[];
}

/** New leads outreach reaches next by itself, for the sidebar badge (the server's count; older servers: New less Saved only). */
export const upNextCount = (s: Pick<LeadStats, 'byStatus' | 'notCalled' | 'upNext'>): number =>
  s.upNext ?? Math.max(0, (s.byStatus.new ?? 0) - (s.notCalled ?? 0));

/**
 * What GET /v1/leads accepts: search matches first name, last name, phone,
 * email and location; the filters narrow the page server-side.
 */
export interface ListLeadsParams {
  page?: number;
  limit?: number;
  search?: string;
  status?: string;
  temperature?: string;
  sourceId?: string;
  agentId?: string;
  /** Only leads nobody holds. */
  unassigned?: boolean;
  /** Only leads waiting for a person to approve them. */
  needsReview?: boolean;
  /** 'true': only Leads → Saved only. 'false': leave them out. */
  notCalled?: 'true' | 'false';
}

/** Which leads to start: these ids, or every lead in Saved only matching the list's filters ("Select all N"). */
export interface StartSelection {
  leadIds?: string[];
  filter?: { search?: string; sourceId?: string; agentId?: string; unassigned?: boolean };
}

/** What starting would do, counted, shown before anyone confirms (POST /v1/leads/outreach/start/preview). */
export interface StartPreview {
  selected: number;
  ready: number;
  skipped: { noPhone: number; agentTexting: number; gone: number };
  heldForCountry: number;
  /** The countries the office contacts, and the countries of the numbers held back (ISO codes). Missing on an older server. */
  countries?: { contacted: string[]; refused: string[] };
  warnings: { consentNeeded: number; timezoneUnknown: number };
  phoneLine: boolean;
  /** AI calls can go out (a number and an AI assistant). Missing on an older server. */
  aiCalls?: boolean;
  scheduling: boolean;
  max: number;
}

export interface StartResult {
  started: number;
  skipped: StartPreview['skipped'];
  heldForCountry: number;
  outreach?: OutreachSummary;
}

// --- Providers & connections ----------------------------------------------

/** What POST /v1/leads takes. */
export interface NewLeadInput {
  firstName: string;
  lastName?: string;
  phone?: string;
  email?: string;
  location?: string;
  timeline?: string;
  minBudget?: number;
  maxBudget?: number;
  bedrooms?: number;
  notes?: string;
  /** The lead's own IANA zone. Left out, their phone number decides. */
  timezone?: string;
  /** The lead agreed to be called and texted. */
  consent: boolean;
  /** Let the AI start calling right away; otherwise the lead waits paused. */
  startOutreach: boolean;
}

  /**
 * What PATCH /v1/leads/:id takes: only the fields that changed. null clears a field;
 * the first name can be changed but not cleared, and a phone or an email must remain.
 */
export interface LeadPatch {
  firstName?: string;
  lastName?: string | null;
  phone?: string | null;
  email?: string | null;
  location?: string | null;
  timeline?: string | null;
  minBudget?: number | null;
  maxBudget?: number | null;
  bedrooms?: number | null;
  financingStatus?: string | null;
  notes?: string | null;
}

/** What PATCH /v1/leads/:id answers. */
export interface LeadUpdateResult {
  lead: LiveLead;
  /** The fields that actually changed; empty when the form matched what was stored. */
  changed: string[];
  /** The new phone or email belongs to someone who opted out: the lead is now do-not-contact and paused. */
  becameDoNotContact: boolean;
}

export const leadsApi = {
  /** One page of leads, newest first. Empty values are left out so the server's defaults apply. */
  list: (params: ListLeadsParams = {}) => {
    const q = new URLSearchParams();
    for (const [key, value] of Object.entries({ ...params, search: params.search?.trim() })) {
      if (value === undefined || value === '' || value === false) continue;
      q.set(key, String(value));
    }
    const qs = q.toString();
    return request<Paginated<LiveLead>>(`/v1/leads${qs ? `?${qs}` : ''}`);
  },
  stats: () => request<LeadStats>('/v1/leads/stats'),
  /** Owner-only. One lead typed in by hand; a phone or an email is required. */
  create: (input: NewLeadInput) =>
    // id is null when the match is a lead the caller cannot see (another agent's).
    // consent: on a match with the box ticked, recorded on that lead now, or withdrawn (the person opted out; not overridden).
    request<{ id: string | null; matchedBy: 'phone' | 'email' | null; consent?: 'recorded' | 'withdrawn' }>('/v1/leads', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  /** One lead, fresh: what the edit form starts from. Needs lead.update; an assigned-only agent sees their own. */
  get: (leadId: string) => request<LiveLead>(`/v1/leads/${leadId}`),
  /** Corrects the lead's own details. Status, consent, DNC, assignment and time zone have their own routes. Needs lead.update. */
  update: (leadId: string, patch: LeadPatch) =>
    request<LeadUpdateResult>(`/v1/leads/${leadId}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  /** Owner-only. Any of the 9 statuses; ends the strategy for an outcome. follow_up takes a reason. */
  setStatus: (leadId: string, status: string, reason?: string, followUpReason?: FollowUpReason) =>
    request<{ ok: true; status: string }>(`/leads/${leadId}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status, ...(reason ? { reason } : {}), ...(followUpReason ? { followUpReason } : {}) }),
    }),
  /** Owner-only. Assigning to someone else is a reassignment; the same agent is a no-op. */
  assign: (leadId: string, agentId: string) =>
    request<LeadAssignment>(`/v1/leads/${leadId}/assignment`, {
      method: 'PUT',
      body: JSON.stringify({ agentId }),
    }),
  /** Leads → Saved only: what starting these leads would do, before anyone confirms. Needs lead.outreach. */
  startPreview: (selection: StartSelection) =>
    request<StartPreview>('/v1/leads/outreach/start/preview', { method: 'POST', body: JSON.stringify(selection) }),
  /** Starts outreach for leads saved without calling: now, or from a chosen time. Needs lead.outreach. */
  startOutreach: (selection: StartSelection, choice: OutreachChoice) =>
    request<StartResult>('/v1/leads/outreach/start', { method: 'POST', body: JSON.stringify({ ...selection, choice }) }),
  /** All Leads → Needs review: approves many held leads at once, each as on its own page. Needs import.approve. */
  approveReviews: (leadIds: string[], outreach?: OutreachChoice) =>
    request<ReviewApprovals>('/v1/leads/review/approve', { method: 'POST', body: JSON.stringify(outreach ? { leadIds, outreach } : { leadIds }) }),
  /** Approves a lead held for review: its reasons clear and outreach starts, unless `held` says why it cannot. Needs lead.update. */
  approveReview: (leadId: string) =>
    request<{
      released: boolean;
      held: 'DO_NOT_CONTACT' | 'NO_DIALABLE_PHONE' | 'COUNTRY_NOT_CONTACTED' | 'NOT_RELEASABLE' | null;
      /** Its follow-up sequence had been taken away: the live one it went back into. */
      rejoined?: string;
      rejoinedPaused?: boolean;
      /** It would have gone back into a sequence, but none is live for its situation. */
      noSequence?: true;
    }>(
      `/v1/leads/${leadId}/review/approve`,
      { method: 'POST' },
    ),
  /** The lead's own time zone, or null to let their phone number decide again. Answers the zone as the list shows it. */
  setTimezone: (leadId: string, timezone: string | null) =>
    request<{ timezone: LeadTimezone }>(`/v1/leads/${leadId}/timezone`, {
      method: 'PUT',
      body: JSON.stringify({ timezone }),
    }),
};
