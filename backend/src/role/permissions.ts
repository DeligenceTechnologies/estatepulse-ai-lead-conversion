/**
 * Every permission in RealtyVA, one module per page of the sidebar and in the sidebar's order, so the
 * Roles screen reads like the app.
 *
 * Three kinds:
 *  - EVERYONE_PERMISSIONS: what every member has whatever their roles, and the Roles screen does not
 *    show: Ask RealtyVA, the Dashboard, Leads, Call and Chat History, AI Usage, Appointments and
 *    Availability, each showing ONLY their own leads and their own data.
 *  - OWNER_ONLY_PERMISSIONS: the whole office on those pages (`view_all`), and working leads (add,
 *    edit, assign, outreach) and Ask RealtyVA's bigger powers. Only the Owner has them; no role can
 *    give them, and a role that still stores one from before gets nothing from it.
 *  - The rest (PERMISSION_GROUPS), given by roles: the other pages (Follow-ups, Integrations,
 *    Settings...). A module's `view`, where it has one, opens its page; its other permissions bring it
 *    along (withBasePermissions).
 *
 * The app's most important rule: only the Owner sees the whole office. Everyone else sees only the
 * leads assigned to them, and the calls, texts, meetings and usage that belong to those leads or to
 * themselves (visibleLeads, leadsSeenOn). Every member other than the Owner gets leads
 * (LEAD_TAKER_ROLE_WHERE); the Owner assigns any lead left over by hand.
 *
 * The server checks these on every route (@RequirePermissions) and in Ask RealtyVA's tools. The app
 * shows a page, or a button, only to whoever holds the permission behind it.
 */
export const PERMISSIONS = {
  // Home
  /** Ask RealtyVA at all: the home page chat, the button on every other page, the Activity panel. */
  ASSISTANT_USE: 'assistant.use',
  /** Approve one Ask RealtyVA action on more than 10 leads at once. */
  ASSISTANT_BULK: 'assistant.bulk',
  /** Change a CRM contact (HubSpot, Airtable and the others) from Ask RealtyVA. */
  ASSISTANT_CRM_WRITE: 'assistant.crm_write',
  /** Settings › Ask RealtyVA: turn it on or off, the monthly limit, the microphone, the AI key. */
  ASSISTANT_MANAGE: 'assistant.manage',

  DASHBOARD_VIEW: 'dashboard.view',
  DASHBOARD_VIEW_ALL: 'dashboard.view_all',

  // Build
  CALL_ASSISTANT_VIEW: 'call_assistant.view',
  CALL_ASSISTANT_EDIT: 'call_assistant.edit',

  INTEGRATION_VIEW: 'integration.view',
  INTEGRATION_CONNECT: 'integration.connect',
  INTEGRATION_DISCONNECT: 'integration.disconnect',
  /** Buying a phone number costs money, so it is its own permission. */
  INTEGRATION_PHONE_NUMBERS: 'integration.phone_numbers',

  // Leads
  LEAD_VIEW: 'lead.view',
  LEAD_VIEW_ALL: 'lead.view_all',
  LEAD_CREATE: 'lead.create',
  LEAD_EDIT: 'lead.edit',
  LEAD_ASSIGN: 'lead.assign',
  LEAD_OUTREACH: 'lead.outreach',
  /** Retired: every member but the Owner now gets leads (LEAD_TAKER_ROLE_WHERE). Kept so old roles and clients still validate. */
  LEAD_RECEIVE: 'lead.receive',

  FOLLOWUP_VIEW: 'followup.view',
  FOLLOWUP_CREATE: 'followup.create',
  FOLLOWUP_EDIT: 'followup.edit',
  FOLLOWUP_DELETE: 'followup.delete',

  IMPORT_VIEW: 'import.view',
  IMPORT_UPLOAD: 'import.upload',
  IMPORT_APPROVE: 'import.approve',

  DUPLICATE_VIEW: 'duplicate.view',
  DUPLICATE_MERGE: 'duplicate.merge',

  // Data
  CALL_VIEW: 'call.view',
  CALL_VIEW_ALL: 'call.view_all',

  CONVERSATION_VIEW: 'conversation.view',
  CONVERSATION_VIEW_ALL: 'conversation.view_all',
  /** Take a chat over from the AI and text the lead: only a lead assigned to them. */
  CONVERSATION_TAKEOVER: 'conversation.takeover',

  AI_USAGE_VIEW: 'ai_usage.view',
  AI_USAGE_VIEW_ALL: 'ai_usage.view_all',

  // Scheduling
  APPOINTMENT_VIEW: 'appointment.view',
  APPOINTMENT_VIEW_ALL: 'appointment.view_all',

  /** Availability: their own working hours and calendar link. */
  AVAILABILITY_VIEW: 'availability.view',
  AVAILABILITY_EDIT: 'availability.edit',

  // System
  BILLING_VIEW: 'billing.view',
  BILLING_MANAGE: 'billing.manage',

  ORGANIZATION_VIEW: 'organization.view',
  /** Settings › General: time zone, business hours, daily summary, lead assignment, contact countries. */
  ORGANIZATION_EDIT: 'organization.edit',
  /** Settings › Calendar: connect or disconnect the calendar, its members and meeting types. */
  ORGANIZATION_CALENDAR: 'organization.calendar',
  /** Deleting the whole organization and everything in it. */
  ORGANIZATION_DELETE: 'organization.delete',

  USER_VIEW: 'user.view',
  USER_CREATE: 'user.create',
  USER_EDIT: 'user.edit',
  USER_DELETE: 'user.delete',

  ROLE_VIEW: 'role.view',
  ROLE_CREATE: 'role.create',
  ROLE_EDIT: 'role.edit',
  ROLE_DELETE: 'role.delete',
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export interface PermissionGroup {
  module: string;
  label: string;
  /** The sidebar section the page sits in. */
  section: string;
  /**
   * What every member always has on this page, whatever their roles (EVERYONE_PERMISSIONS). Absent
   * when the page is only for roles that give it.
   */
  everyone?: string;
  /** What a role can add. Empty for a page every member has: the Roles screen does not show it. */
  permissions: { key: Permission; label: string }[];
}

const P = PERMISSIONS;

/** RealtyVA staff's only permission (admin/platform-admin.ts); kept out of the catalog on purpose. */
const PLATFORM_ADMIN_PERMISSION = 'platform.admin';

export const PERMISSION_GROUPS: readonly PermissionGroup[] = [
  {
    module: 'assistant',
    label: 'Ask RealtyVA',
    section: 'Home',
    everyone: 'Use Ask RealtyVA, about their own leads',
    permissions: [],
  },
  {
    module: 'dashboard',
    label: 'Dashboard',
    section: 'Home',
    everyone: 'The dashboard for their own leads',
    permissions: [],
  },
  {
    module: 'call_assistant',
    label: 'Call Assistant',
    section: 'Build',
    permissions: [
      { key: P.CALL_ASSISTANT_VIEW, label: 'View the AI that calls and texts leads' },
      { key: P.CALL_ASSISTANT_EDIT, label: 'Edit its voice, script, knowledge, texts, voicemail, booking and transfers' },
    ],
  },
  {
    module: 'integration',
    label: 'Integrations',
    section: 'Build',
    permissions: [
      { key: P.INTEGRATION_VIEW, label: 'View lead sources and connected accounts' },
      { key: P.INTEGRATION_CONNECT, label: 'Connect, set up and sync accounts' },
      { key: P.INTEGRATION_DISCONNECT, label: 'Disconnect accounts' },
      { key: P.INTEGRATION_PHONE_NUMBERS, label: 'Buy and assign phone numbers' },
    ],
  },
  {
    module: 'lead',
    label: 'Leads',
    section: 'Leads',
    everyone: 'The leads assigned to them',
    permissions: [],
  },
  {
    module: 'followup',
    label: 'Follow-ups',
    section: 'Leads',
    permissions: [
      { key: P.FOLLOWUP_VIEW, label: 'View follow-up sequences' },
      { key: P.FOLLOWUP_CREATE, label: 'Create sequences' },
      { key: P.FOLLOWUP_EDIT, label: 'Edit sequences, turn them on or off, add or stop leads' },
      { key: P.FOLLOWUP_DELETE, label: 'Delete sequences' },
    ],
  },
  {
    module: 'import',
    label: 'Import Review',
    section: 'Leads',
    permissions: [
      { key: P.IMPORT_VIEW, label: 'View imports and leads waiting for review' },
      { key: P.IMPORT_UPLOAD, label: 'Upload lead files' },
      { key: P.IMPORT_APPROVE, label: 'Approve or reject imported leads and their outreach' },
    ],
  },
  {
    module: 'duplicate',
    label: 'Duplicates',
    section: 'Leads',
    permissions: [
      { key: P.DUPLICATE_VIEW, label: 'View possible duplicate leads' },
      { key: P.DUPLICATE_MERGE, label: 'Merge, dismiss and undo merges' },
    ],
  },
  {
    module: 'call',
    label: 'Call History',
    section: 'Data',
    everyone: 'Calls with their own leads, with recordings and transcripts',
    permissions: [],
  },
  {
    module: 'conversation',
    label: 'Chat History',
    section: 'Data',
    everyone: 'Texts with their own leads, and taking a chat over from the AI',
    permissions: [],
  },
  {
    module: 'ai_usage',
    label: 'AI Usage',
    section: 'Data',
    everyone: 'Their own AI usage',
    permissions: [],
  },
  {
    module: 'appointment',
    label: 'Appointments',
    section: 'Scheduling',
    everyone: 'Their own meetings',
    permissions: [],
  },
  {
    module: 'availability',
    label: 'Availability',
    section: 'Scheduling',
    everyone: 'Their own working hours and calendar link, to look at',
    permissions: [],
  },
  {
    module: 'billing',
    label: 'Plans & Billing',
    section: 'System',
    permissions: [
      { key: P.BILLING_VIEW, label: 'View the plan, usage and invoices' },
      { key: P.BILLING_MANAGE, label: 'Change or cancel the plan and payment methods' },
    ],
  },
  {
    module: 'organization',
    label: 'Settings',
    section: 'System',
    permissions: [
      { key: P.ORGANIZATION_VIEW, label: "View the organization's settings" },
      { key: P.ORGANIZATION_EDIT, label: 'Edit general settings: time zone, hours, daily summary, lead assignment' },
      { key: P.ORGANIZATION_CALENDAR, label: 'Connect the calendar and manage its members and meeting types' },
      { key: P.ORGANIZATION_DELETE, label: 'Delete the organization' },
    ],
  },
  {
    module: 'user',
    label: 'Team',
    section: 'System',
    permissions: [
      { key: P.USER_VIEW, label: 'View team members' },
      { key: P.USER_CREATE, label: 'Add team members' },
      { key: P.USER_EDIT, label: 'Edit team members and give roles' },
      { key: P.USER_DELETE, label: 'Remove team members' },
    ],
  },
  {
    module: 'role',
    label: 'Roles & Permissions',
    section: 'System',
    permissions: [
      { key: P.ROLE_VIEW, label: 'View roles' },
      { key: P.ROLE_CREATE, label: 'Create roles' },
      { key: P.ROLE_EDIT, label: 'Edit roles and their permissions' },
      { key: P.ROLE_DELETE, label: 'Delete roles' },
    ],
  },
];

/**
 * What every member has, whatever their roles: their own pages, each showing only their own leads and
 * data. Not on the Roles screen and never stored on a role (withBasePermissions drops them).
 */
export const EVERYONE_PERMISSIONS: readonly Permission[] = [
  P.ASSISTANT_USE,
  P.DASHBOARD_VIEW,
  P.AI_USAGE_VIEW,
  P.LEAD_VIEW,
  P.CALL_VIEW,
  P.CONVERSATION_VIEW,
  P.CONVERSATION_TAKEOVER,
  P.APPOINTMENT_VIEW,
  P.AVAILABILITY_VIEW,
];

/**
 * Only the Owner's: the whole office on the pages every member has, working leads, and Ask RealtyVA's
 * bigger powers. No role gives them (effectivePermissions ignores them on a role).
 */
export const OWNER_ONLY_PERMISSIONS: readonly Permission[] = [
  P.ASSISTANT_BULK,
  P.ASSISTANT_CRM_WRITE,
  P.ASSISTANT_MANAGE,
  P.DASHBOARD_VIEW_ALL,
  P.LEAD_VIEW_ALL,
  P.LEAD_CREATE,
  P.LEAD_EDIT,
  P.LEAD_ASSIGN,
  P.LEAD_OUTREACH,
  P.CALL_VIEW_ALL,
  P.CONVERSATION_VIEW_ALL,
  P.AI_USAGE_VIEW_ALL,
  P.APPOINTMENT_VIEW_ALL,
  P.AVAILABILITY_EDIT,
];

/** Kept only so old roles and clients still validate; they do nothing (LEAD_RECEIVE). */
const RETIRED_PERMISSIONS: readonly Permission[] = [P.LEAD_RECEIVE];

/** The permissions a role can give, in the Roles screen's (and the sidebar's) order. */
export const GRANTABLE_PERMISSIONS: readonly Permission[] = PERMISSION_GROUPS.flatMap((g) => g.permissions.map((p) => p.key));

/** Every permission: what everyone has, what roles give, and the Owner's own. The Owner holds them all. */
export const ALL_PERMISSIONS: readonly Permission[] = [...EVERYONE_PERMISSIONS, ...GRANTABLE_PERMISSIONS, ...OWNER_ONLY_PERMISSIONS, ...RETIRED_PERMISSIONS];

export const DEFAULT_ROLES = {
  OWNER: {
    name: 'Owner',
    description: 'Full access to everything in the organization.',
    isSystem: true,
    permissions: [] as Permission[],
  },
  /**
   * Made with every organization: someone who works the leads assigned to them. Their pages are the
   * ones every member has (EVERYONE_PERMISSIONS), showing only their own leads, and like every member
   * but the Owner they get leads. Other pages are added on the Roles screen.
   */
  AGENT: {
    name: 'Agent',
    description: 'Gets leads and works only the leads assigned to them.',
    isSystem: false,
    permissions: [] as Permission[],
  },
} as const;

/**
 * A module's base permission, which its others need: its `view`, when a role gives it. A module whose
 * page every member has (Leads, Call History...) has none: its permissions stand on their own.
 */
export function basePermissionOf(group: PermissionGroup): Permission | undefined {
  return group.permissions.find((p) => p.key === `${group.module}.view`)?.key;
}

/**
 * A role's permissions as they are stored: any permission of a module bringing that module's base with
 * it (editing follow-ups you cannot see makes no sense), what every member has anyway, unknown keys and
 * duplicates dropped, in catalog order. The Roles screen does the same while editing; this keeps a role whole whatever client sends it.
 */
export function withBasePermissions(permissions: readonly string[]): Permission[] {
  const wanted = new Set(permissions);
  for (const group of PERMISSION_GROUPS) {
    const base = basePermissionOf(group);
    if (base && group.permissions.some((p) => wanted.has(p.key))) wanted.add(base);
  }
  return GRANTABLE_PERMISSIONS.filter((p) => wanted.has(p));
}

/** The request header a browser sends to see the app as an agent (`agent`). Listed in the CORS allowedHeaders (server.ts). */
export const VIEW_AS_HEADER = 'x-view-as';

/**
 * The roles that count for one request. An Owner who also holds another role (an owner who takes
 * leads, "Assign leads to me") may ask to see the app as that role alone: the Owner role is then left
 * out, so they get exactly what an agent gets, their own leads only. It can only take access away:
 * anyone who does not hold both gets their roles back as they are, whatever they asked for.
 */
export function rolesInView<R extends { isSystem: boolean }>(roles: readonly R[], asAgent: boolean): { roles: R[]; viewAs: 'agent' | null; canSwitchView: boolean } {
  const others = roles.filter((role) => !role.isSystem);
  const canSwitchView = others.length > 0 && others.length < roles.length;
  return asAgent && canSwitchView ? { roles: others, viewAs: 'agent', canSwitchView } : { roles: [...roles], viewAs: null, canSwitchView };
}

/**
 * What a member may do: what every member has, what their roles give, and what was given to them alone
 * (`extra`, Team › Edit › Access); the system (Owner) role grants all, the Owner-only permissions
 * included. RealtyVA staff (platform.admin) get nothing of the customer app.
 */
export function effectivePermissions(
  roles: readonly { isSystem: boolean; permissions: readonly string[] }[],
  extra: readonly string[] = [],
): string[] {
  if (roles.some((role) => role.isSystem)) return [...ALL_PERMISSIONS];
  const fromRoles = roles.flatMap((role) => role.permissions);
  if (fromRoles.includes(PLATFORM_ADMIN_PERMISSION)) return [...new Set(fromRoles)];
  const held = [...fromRoles, ...extra];
  // Only what a role can give counts: an Owner-only permission a role still stores from before gives nothing.
  return [...new Set([...EVERYONE_PERMISSIONS, ...held.filter((p) => (GRANTABLE_PERMISSIONS as readonly string[]).includes(p))])];
}
