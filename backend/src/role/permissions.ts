export const PERMISSIONS = {
  ORGANIZATION_READ: 'organization.read',
  ORGANIZATION_UPDATE: 'organization.update',

  USER_READ: 'user.read',
  USER_CREATE: 'user.create',
  USER_UPDATE: 'user.update',
  USER_DELETE: 'user.delete',

  ROLE_READ: 'role.read',
  ROLE_CREATE: 'role.create',
  ROLE_UPDATE: 'role.update',
  ROLE_DELETE: 'role.delete',

  LEAD_READ: 'lead.read',
  LEAD_UPDATE: 'lead.update',
  LEAD_ASSIGN: 'lead.assign',
  LEAD_IMPORT: 'lead.import',

  INTEGRATION_READ: 'integration.read',
  INTEGRATION_UPDATE: 'integration.update',

  AUTOMATION_READ: 'automation.read',
  AUTOMATION_UPDATE: 'automation.update',

  /** Use Ask RealtyVA at all: the home page chat, the bar on other pages and the Activity panel. */
  ASSISTANT_USE: 'assistant.use',
  /** Approve one Ask RealtyVA action on more than 10 leads at once. */
  ASSISTANT_BULK: 'assistant.bulk',
  /**
   * Change a CRM contact (HubSpot, Airtable and the others) from Ask RealtyVA. Never in the Agent
   * role by default: an owner turns it on per role.
   */
  ASSISTANT_CRM_WRITE: 'assistant.crm_write',

  BILLING_READ: 'billing.read',
  BILLING_MANAGE: 'billing.manage',
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const ALL_PERMISSIONS: readonly Permission[] = Object.values(PERMISSIONS);

export interface PermissionGroup {
  module: string;
  label: string;
  permissions: { key: Permission; label: string }[];
}

export const PERMISSION_GROUPS: readonly PermissionGroup[] = [
  {
    module: 'organization',
    label: 'Organization',
    permissions: [
      { key: PERMISSIONS.ORGANIZATION_READ, label: 'View organization' },
      { key: PERMISSIONS.ORGANIZATION_UPDATE, label: 'Edit organization settings' },
    ],
  },
  {
    module: 'user',
    label: 'Users',
    permissions: [
      { key: PERMISSIONS.USER_READ, label: 'View users' },
      { key: PERMISSIONS.USER_CREATE, label: 'Invite / create users' },
      { key: PERMISSIONS.USER_UPDATE, label: 'Edit users and assign roles' },
      { key: PERMISSIONS.USER_DELETE, label: 'Delete users' },
    ],
  },
  {
    module: 'role',
    label: 'Roles & permissions',
    permissions: [
      { key: PERMISSIONS.ROLE_READ, label: 'View roles' },
      { key: PERMISSIONS.ROLE_CREATE, label: 'Create roles' },
      { key: PERMISSIONS.ROLE_UPDATE, label: 'Edit roles and their permissions' },
      { key: PERMISSIONS.ROLE_DELETE, label: 'Delete roles' },
    ],
  },
  {
    module: 'lead',
    label: 'Leads',
    permissions: [
      { key: PERMISSIONS.LEAD_READ, label: 'View all leads, calls and conversations' },
      { key: PERMISSIONS.LEAD_UPDATE, label: 'Change lead status and start outreach' },
      { key: PERMISSIONS.LEAD_ASSIGN, label: 'Assign leads to agents' },
      { key: PERMISSIONS.LEAD_IMPORT, label: 'Import leads and review imports' },
    ],
  },
  {
    module: 'integration',
    label: 'Integrations',
    permissions: [
      { key: PERMISSIONS.INTEGRATION_READ, label: 'View lead sources and connected accounts' },
      { key: PERMISSIONS.INTEGRATION_UPDATE, label: 'Connect and manage lead sources and accounts' },
    ],
  },
  {
    module: 'automation',
    label: 'AI and automation',
    permissions: [
      { key: PERMISSIONS.AUTOMATION_READ, label: 'View the AI assistant, outreach strategy and sequences' },
      { key: PERMISSIONS.AUTOMATION_UPDATE, label: 'Edit the AI assistant, outreach strategy and sequences' },
    ],
  },
  {
    // assistant.use is this module's base permission, as .read is for the others: the Roles screen
    // adds it with assistant.bulk, and taking it away takes assistant.bulk too.
    module: 'assistant',
    label: 'Ask RealtyVA',
    permissions: [
      { key: PERMISSIONS.ASSISTANT_USE, label: 'Use Ask RealtyVA (chat, the bar on every page, Activity panel)' },
      { key: PERMISSIONS.ASSISTANT_BULK, label: 'Approve an Ask RealtyVA action on more than 10 leads at once' },
      { key: PERMISSIONS.ASSISTANT_CRM_WRITE, label: 'Edit CRM contacts and add CRM notes from Ask RealtyVA (HubSpot, Airtable)' },
    ],
  },
  {
    module: 'billing',
    label: 'Billing',
    permissions: [
      { key: PERMISSIONS.BILLING_READ, label: 'View the plan, usage and invoices' },
      { key: PERMISSIONS.BILLING_MANAGE, label: 'Subscribe, change plan, cancel and manage payment methods' },
    ],
  },
];

export const DEFAULT_ROLES = {
  OWNER: {
    name: 'Owner',
    description: 'Full access to everything in the organization.',
    isSystem: true,
    permissions: [] as Permission[],
  },
  AGENT: {
    name: 'Agent',
    description: 'Works leads assigned to them.',
    isSystem: false,
    permissions: [PERMISSIONS.ASSISTANT_USE] as Permission[],
  },
} as const;

/** A module's base permission, which its others need: `<module>.read`, or assistant.use for Ask RealtyVA. */
export function basePermissionOf(group: PermissionGroup): Permission | undefined {
  return group.permissions.find((p) => p.key.endsWith('.read') || p.key === PERMISSIONS.ASSISTANT_USE)?.key;
}

/**
 * A role's permissions as they are stored: any permission of a module brings that module's base with
 * it (editing leads you cannot see makes no sense), duplicates dropped, in catalog order. The Roles
 * screen does the same while editing; this keeps a role whole whatever client sends it.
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
export function effectivePermissions(roles: readonly { isSystem: boolean; permissions: string[] }[]): string[] {
  if (roles.some((role) => role.isSystem)) return [...ALL_PERMISSIONS];
  return [...new Set(roles.flatMap((role) => role.permissions))];
}
