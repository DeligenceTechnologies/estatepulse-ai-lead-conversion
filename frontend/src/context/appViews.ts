/**
 * The signed-in app's section paths (/dashboard, /leads, ...) and how a URL maps
 * to a view. Kept apart from AppContext, which pulls in the demo store, so the
 * public routes in Root can check a path without loading the app.
 */

// A runtime list, not just a union, because the URL is parsed back into a view.
const APP_VIEWS = [
  // The home page: Ask RealtyVA, the assistant's full-page chat. Live API.
  'assistant',
  'dashboard',
  'leads',
  'conversations',
  'calls',
  'appointments',
  // Live API: every bulk launch (Start now / Schedule) and what came of its leads (/outreach/batches).
  'outreach',
  'followups',
  'agents',
  'integrations',
  'ai_settings',
  // Live API: leads imported from CSV / Excel files waiting for approval, plus
  // leads added by hand waiting for their consent (its "Consent needed" tab).
  'import_review',
  // Live API: leads added by hand waiting for their consent.
  'consent_review',
  // Live API: leads that look like the same person, to merge or dismiss.
  'duplicates',
  // Live API: one's own working hours and calendar link (/agents/me/availability, availability.view).
  'my_availability',
  // Live API: the organization's roles and what each may do.
  'roles',
  // Old Calendar page; now redirects to Settings → Calendar.
  'meetings',
  // Live API: org_settings (timezone, business hours) plus the Telnyx and
  // calendar connections, one tab each.
  'settings',
  // Live API: plans, Stripe checkout and plan changes (GET /api/billing/*).
  'pricing',
  // Live API: requests to the RealtyVA team (/api/v1/support). Everyone may open it.
  'support',
  // Live API: AI token usage, with which AI the office runs on (/v1/ai-usage, /v1/ai-settings).
  'ai_usage',
] as const;

export type AppView = (typeof APP_VIEWS)[number];

/** `my_availability` <-> `/my-availability`. The URL is the one source of truth for the active view. */
export const pathForView = (view: AppView): string => '/' + view.replace(/_/g, '-');
/** Old URLs that still open their page after a rename (bookmarks, shared links). */
const RENAMED_VIEWS: Record<string, AppView> = {
  meeting_types: 'meetings',
  // Calendar members moved into Team Members (its "Calendar members" drawer).
  calendar_members: 'agents',
  // Team Availability was removed; old links land on Appointments.
  team_availability: 'appointments',
  // The AI connection moved to Settings › Ask RealtyVA; its old page link lands on AI Usage.
  ai_connection: 'ai_usage',
  // The agent app's own page, from before agents and owners shared one app.
  availability: 'my_availability',
};

const viewId = (pathname: string): string => pathname.replace(/^\/+|\/+$/g, '').replace(/-/g, '_');
export const isRenamedPath = (pathname: string): boolean => Object.hasOwn(RENAMED_VIEWS, viewId(pathname));

export const viewForPath = (pathname: string): AppView | null => {
  const id = viewId(pathname);
  if (Object.hasOwn(RENAMED_VIEWS, id)) return RENAMED_VIEWS[id];
  return (APP_VIEWS as readonly string[]).includes(id) ? (id as AppView) : null;
};

/**
 * True when `pathname` is a section of the signed-in app.
 * Root uses it so a signed-out visitor on an unknown address gets "Page not
 * found" rather than the sign-in form: a sign-in form answering any made-up
 * URL is what a phishing kit looks like to Google Safe Browsing.
 */
export const isAppPath = (pathname: string): boolean => viewForPath(pathname) !== null;
