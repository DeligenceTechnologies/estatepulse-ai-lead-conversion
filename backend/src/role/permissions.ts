/**
 * Every permission in RealtyVA, one module per page of the sidebar and in the sidebar's order, so the
 * Roles screen reads like the app. A module's first permission (view, or use for Ask RealtyVA) opens
 * its page; the others are the actions on that page, and each brings it along (withBasePermissions).
 *
 * One page for everyone: Leads, Chat History, Call History, Appointments and the Dashboard show the
 * leads assigned to the person with `view`, and the whole office with `view_all` (visibleLeads).
 * Who gets leads is a permission too (lead.receive), not a role's name.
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
  /** Leads, live transfers and chats can be handed to them (LEAD_TAKER_ROLE_WHERE). */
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
  permissions: { key: Permission; label: string }[];
}

const P = PERMISSIONS;

export const PERMISSION_GROUPS: readonly PermissionGroup[] = [
  {
    module: 'assistant',
    label: 'Ask RealtyVA',
    section: 'Home',
    permissions: [
      { key: P.ASSISTANT_USE, label: 'Use Ask RealtyVA' },
      { key: P.ASSISTANT_BULK, label: 'Approve an action on more than 10 leads at once' },
      { key: P.ASSISTANT_CRM_WRITE, label: 'Edit CRM contacts and add CRM notes from the chat' },
      { key: P.ASSISTANT_MANAGE, label: 'Manage Ask RealtyVA: on or off, monthly limit, microphone, AI key' },
    ],
  },
  {
    module: 'dashboard',
    label: 'Dashboard',
    section: 'Home',
    permissions: [
      { key: P.DASHBOARD_VIEW, label: 'View the dashboard for their own leads' },
      { key: P.DASHBOARD_VIEW_ALL, label: 'See the whole office on the dashboard' },
    ],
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
    permissions: [
      { key: P.LEAD_VIEW, label: 'View the leads assigned to them' },
      { key: P.LEAD_VIEW_ALL, label: 'View every lead in the office' },
      { key: P.LEAD_CREATE, label: 'Add a lead by hand' },
      { key: P.LEAD_EDIT, label: 'Edit leads: status, details, notes, time zone, meetings' },
      { key: P.LEAD_ASSIGN, label: 'Assign leads to team members' },
      { key: P.LEAD_OUTREACH, label: 'Start, pause and resume outreach' },
      { key: P.LEAD_RECEIVE, label: 'Get leads assigned, and live transfers' },
    ],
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
    permissions: [
      { key: P.CALL_VIEW, label: 'View calls with their own leads, with recordings and transcripts' },
      { key: P.CALL_VIEW_ALL, label: 'View every call in the office' },
    ],
  },
  {
    module: 'conversation',
    label: 'Chat History',
    section: 'Data',
    permissions: [
      { key: P.CONVERSATION_VIEW, label: 'View texts with their own leads' },
      { key: P.CONVERSATION_VIEW_ALL, label: 'View every text thread in the office' },
      { key: P.CONVERSATION_TAKEOVER, label: 'Take over a chat from the AI and text their own lead' },
    ],
  },
  {
    module: 'ai_usage',
    label: 'AI Usage',
    section: 'Data',
    permissions: [
      { key: P.AI_USAGE_VIEW, label: 'View their own AI usage' },
      { key: P.AI_USAGE_VIEW_ALL, label: "View the whole office's AI usage" },
    ],
  },
  {
    module: 'appointment',
    label: 'Appointments',
    section: 'Scheduling',
    permissions: [
      { key: P.APPOINTMENT_VIEW, label: 'View their own meetings' },
      { key: P.APPOINTMENT_VIEW_ALL, label: "View the whole office's meetings" },
    ],
  },
  {
    module: 'availability',
    label: 'Availability',
    section: 'Scheduling',
    permissions: [
      { key: P.AVAILABILITY_VIEW, label: 'View their own working hours and calendar link' },
      { key: P.AVAILABILITY_EDIT, label: 'Change their own working hours' },
    ],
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

/** Every permission, in the Roles screen's (and the sidebar's) order. */
export const ALL_PERMISSIONS: readonly Permission[] = PERMISSION_GROUPS.flatMap((g) => g.permissions.map((p) => p.key));

export const DEFAULT_ROLES = {
  OWNER: {
    name: 'Owner',
    description: 'Full access to everything in the organization.',
    isSystem: true,
    permissions: [] as Permission[],
  },
  /**
   * Made with every organization: someone who works the leads assigned to them. The same pages as the
   * owner's, showing only their own leads; anything more is added on the Roles screen.
   */
  AGENT: {
    name: 'Agent',
    description: 'Works the leads assigned to them.',
    isSystem: false,
    permissions: [
      P.ASSISTANT_USE,
      P.DASHBOARD_VIEW,
      P.AI_USAGE_VIEW,
      P.LEAD_VIEW,
      P.LEAD_RECEIVE,
      P.CALL_VIEW,
      P.CONVERSATION_VIEW,
      P.CONVERSATION_TAKEOVER,
      P.APPOINTMENT_VIEW,
      P.AVAILABILITY_VIEW,
      P.AVAILABILITY_EDIT,
    ] as Permission[],
  },
} as const;

/** A module's base permission, which its others need: its view, or use for Ask RealtyVA. */
export function basePermissionOf(group: PermissionGroup): Permission | undefined {
  return group.permissions[0]?.key;
}

/**
 * A role's permissions as they are stored: any permission of a module bringing that module's base with
 * it (editing leads you cannot see makes no sense), unknown keys and duplicates dropped, in catalog
 * order. The Roles screen does the same while editing; this keeps a role whole whatever client sends it.
 */
export function withBasePermissions(permissions: readonly string[]): Permission[] {
  const wanted = new Set(permissions);
  for (const group of PERMISSION_GROUPS) {
    const base = basePermissionOf(group);
    if (base && group.permissions.some((p) => wanted.has(p.key))) wanted.add(base);
  }
  return ALL_PERMISSIONS.filter((p) => wanted.has(p));
}

/** A user holding several roles gets every permission of each; the system role grants all. */
export function effectivePermissions(roles: readonly { isSystem: boolean; permissions: readonly string[] }[]): string[] {
  if (roles.some((role) => role.isSystem)) return [...ALL_PERMISSIONS];
  return [...new Set(roles.flatMap((role) => role.permissions))];
}
