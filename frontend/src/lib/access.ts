import type { AppView } from '../context/appViews';
import type { Role as MemberRole } from '../utils/usersApi';
import type { AuthRole } from './api';

/** What decides which pages someone may open: their permissions. */
export interface Access {
  permissions: readonly string[];
}

/**
 * Which pages a signed-in person may open, from their permissions rather than their role's name: one
 * app and one sidebar for everyone, holding exactly the pages their roles reach. Leads, Chat History,
 * Call History, Appointments and the Dashboard are the same page for everyone; the server shows each
 * person their own leads there, or the whole office with the page's view_all.
 *
 * Each page needs the permission the backend asks for on the route it loads from
 * (@RequirePermissions). A page not listed reads only routes every signed-in user may call
 * (Help & Support).
 */
export const VIEW_PERMISSION: Partial<Record<AppView, string>> = {
  // Home
  assistant: 'assistant.use', // /v1/assistant
  dashboard: 'dashboard.view', // GET /dashboard
  // Build
  ai_settings: 'call_assistant.view', // /assistant, /strategy, /voicemail, /sms-conversation ...
  integrations: 'integration.view', // /integrations/connections, /telnyx/status
  // Leads
  leads: 'lead.view', // GET /v1/leads
  outreach: 'import.view', // GET /outreach/batches
  followups: 'followup.view', // GET /v1/sequences
  import_review: 'import.view', // /integrations/file-import/review
  consent_review: 'import.view', // /v1/leads/consent-review
  duplicates: 'duplicate.view', // GET /v1/duplicates
  // Data
  calls: 'call.view', // /v1/calls
  conversations: 'conversation.view', // /v1/conversations
  ai_usage: 'ai_usage.view', // /v1/ai-usage
  // Scheduling
  appointments: 'appointment.view', // GET /appointments
  my_availability: 'availability.view', // /agents/me/availability
  // System
  pricing: 'billing.view', // /billing/subscription
  settings: 'organization.view', // GET /org-settings
  meetings: 'organization.view', // now Settings → Calendar
  agents: 'user.view', // GET /user
  roles: 'role.view', // GET /roles
};

export const canOpenView = (view: AppView, access: Access): boolean => {
  const needed = VIEW_PERMISSION[view];
  return needed === undefined || access.permissions.includes(needed);
};

/** Pages in sidebar order: where someone lands when the page asked for is not theirs to open. */
const LANDING_ORDER: readonly AppView[] = [
  'dashboard',
  'leads',
  'conversations',
  'calls',
  'outreach',
  'followups',
  'appointments',
  'my_availability',
  'agents',
  'roles',
  'integrations',
  'ai_settings',
  'pricing',
  'settings',
  'assistant',
  'support',
];

export const firstOpenView = (access: Access): AppView => LANDING_ORDER.find((view) => canOpenView(view, access)) ?? 'support';

/**
 * The roles the add/edit member form offers when the roles list (role.read) cannot be read: the
 * caller's own roles, from /auth/me. The server lets someone who is not an Owner give out only
 * access they hold, so these are exactly the ones that are always theirs to give.
 */
export const ownRolesForMemberForm = (roles: readonly AuthRole[]): MemberRole[] =>
  roles.map((r) => ({
    id: r.id,
    name: r.name,
    isSystem: r.isSystem,
    description: r.description,
    permissions: r.permissions,
    // Not known without role.read; the member form does not show it.
    _count: { users: 0 },
  }));
