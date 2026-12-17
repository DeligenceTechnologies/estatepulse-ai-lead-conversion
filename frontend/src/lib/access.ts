import type { AppView } from '../context/appViews';
import type { Role as MemberRole } from '../utils/usersApi';
import type { AuthRole, Role } from './api';

/**
 * Which screens a signed-in person may open, read from their permissions rather than their role's
 * name: a custom role ("Transaction coordinator") opens exactly the screens its permissions reach.
 *
 * Each office screen needs the permission the backend asks for on the route the screen loads from
 * (@RequirePermissions). A screen not listed reads only routes every signed-in user may call, which
 * the server scopes to the leads they may see (Conversations, AI Calls).
 */
export const VIEW_PERMISSION: Partial<Record<AppView, string>> = {
  assistant: 'assistant.use', // /v1/assistant
  ai_usage: 'assistant.use', // /v1/ai-usage, /v1/ai-settings
  dashboard: 'lead.read', // GET /dashboard
  leads: 'lead.read', // GET /v1/leads
  appointments: 'lead.read', // GET /appointments
  duplicates: 'lead.read', // GET /v1/duplicates
  followups: 'automation.read', // GET /v1/sequences
  import_review: 'lead.import', // /integrations/file-import/review
  consent_review: 'lead.import', // /v1/leads/consent-review
  agents: 'user.read', // GET /user
  roles: 'role.read', // GET /roles
  integrations: 'integration.read', // /integrations/connections, /telnyx/status
  ai_settings: 'automation.read', // /strategy, /voicemail, /sms-conversation ...
  settings: 'organization.read', // GET /org-settings
  meetings: 'organization.read', // now Settings → Calendar
  pricing: 'billing.read', // /billing/subscription
};

export const canOpenView = (view: AppView, permissions: readonly string[]): boolean => {
  const needed = VIEW_PERMISSION[view];
  return needed === undefined || permissions.includes(needed);
};

/** The office shell's screens in sidebar order: where it opens for someone who may not see the one asked for. */
const OFFICE_ORDER: readonly AppView[] = [
  'dashboard',
  'leads',
  'conversations',
  'calls',
  'followups',
  'appointments',
  'agents',
  'roles',
  'integrations',
  'ai_settings',
  'pricing',
  'settings',
];

export const firstOpenView = (permissions: readonly string[]): AppView =>
  OFFICE_ORDER.find((view) => canOpenView(view, permissions)) ?? 'conversations';

/**
 * Permissions that open an office screen the agent workspace has no version of. Ask RealtyVA is
 * in both shells, so assistant.use alone keeps someone in the agent workspace.
 */
const OFFICE_PERMISSIONS = new Set(Object.values(VIEW_PERMISSION).filter((p) => p !== 'assistant.use'));

/**
 * The shells a person may open. 'owner' is the office app (every screen, each shown when its
 * permission is held): with the Owner role, or with any permission that opens an office screen.
 * 'agent' is the agent workspace (their own leads): with any role other than Owner. The first is
 * where they land; holding both, they can switch.
 */
export function profilesFor(roles: readonly Pick<AuthRole, 'isSystem'>[], permissions: readonly string[]): Role[] {
  const office = roles.some((r) => r.isSystem) || permissions.some((p) => OFFICE_PERMISSIONS.has(p));
  const agent = roles.some((r) => !r.isSystem);
  return [...(office ? (['owner'] as const) : []), ...(agent ? (['agent'] as const) : [])];
}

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
