import { apiFetch } from '../lib/api';
import type { WorkingDay } from './workingHours';

/**
 * Team members (users) and roles, against the backend's /user and /roles
 * modules. A user may hold several roles and gets every permission of each; an
 * "agent" is simply a user who does not hold the system Owner role.
 *
 * Every call is permission-checked server-side (user.read, user.create, ...);
 * the UI hides controls the caller lacks as a courtesy only.
 */

export type UserStatus = 'active' | 'inactive';

export interface RoleSummary {
  id: string;
  name: string;
  /** The Owner role: every permission, cannot be edited. */
  isSystem: boolean;
}

/** Where the account was created: in RealtyVA, or added from the connected Calendly / Cal.com. */
export type UserSource = 'web' | 'calendly' | 'cal';

export const USER_SOURCE_LABEL: Record<UserSource, string> = {
  web: 'RealtyVA',
  calendly: 'Calendly',
  cal: 'Cal.com',
};

/** One row of GET /user. */
export interface TeamMember {
  id: string;
  orgId: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  status: UserStatus;
  /** Set once at creation. */
  source: UserSource;
  /** IANA time zone, e.g. "America/Chicago" (default America/New_York). */
  timezone: string;
  /** How many leads routing may hand them at once; 0 = none (server default 25). */
  maxActiveLeads: number;
  /** Seven days, wall-clock in `timezone` (server default Mon-Fri 09:00-18:00). */
  workingHours: WorkingDay[];
  /** Live call transfers: hot leads on an AI call may be put through to their phone. */
  acceptsLiveTransfers: boolean;
  /** ZIP codes or city names they cover, lowercased; empty = everywhere. */
  serviceAreas: string[];
  /**
   * Leads currently assigned to them. Not sent by the server until lead
   * assignment is built on this backend; the UI shows "—" while absent.
   */
  activeLeads?: number;
  lastLoginAt: string | null;
  /** When they last chose a password; null until they first do (through the invite link). */
  passwordChangedAt?: string | null;
  createdAt: string;
  updatedAt: string;
  /** Every role the member holds, in the order they were given. */
  roles: RoleSummary[];
  /** Permissions given to this member alone, on top of their roles (Team › Edit › Access). */
  extraPermissions?: string[];
  /** Inactive because RealtyVA staff suspended them: the office cannot reactivate them itself. Sent by the list only. */
  suspendedByStaff?: boolean;
}

export interface Role extends RoleSummary {
  description: string | null;
  permissions: string[];
  _count: { users: number };
}

export interface PaginationMeta {
  page: number;
  limit: number;
  count: number;
  total: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPrevPage: boolean;
}

export interface Paginated<T> {
  data: T[];
  meta: PaginationMeta;
}

/**
 * What GET /user accepts: search matches name, email and phone (every word must be found); the
 * filters are status and role; the only sort is by join date (createdAt).
 */
export interface ListMembersParams {
  page?: number;
  limit?: number;
  search?: string;
  roleIds?: string[];
  status?: UserStatus;
  /** Join date order; newest first by default. */
  sortOrder?: 'asc' | 'desc';
}

/** Builds a query string, leaving out empty values so the server's defaults apply. */
const toQuery = (params: Record<string, string | number | string[] | undefined>): string => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === '') continue;
    if (Array.isArray(value)) {
      if (value.length) query.set(key, value.join(','));
    } else {
      query.set(key, String(value));
    }
  }
  const text = query.toString();
  return text ? `?${text}` : '';
};

/** One page of the caller's organization's members (the server scopes it to the session). */
export const listMembers = (params: ListMembersParams = {}): Promise<Paginated<TeamMember>> =>
  apiFetch<Paginated<TeamMember>>(
    `/user${toQuery({
      page: params.page,
      limit: params.limit,
      search: params.search?.trim(),
      roleId: params.roleIds,
      status: params.status,
      sortBy: params.sortOrder ? 'createdAt' : undefined,
      sortOrder: params.sortOrder,
    })}`,
    { auth: true },
  );

export interface NewMemberInput {
  orgId: string;
  firstName: string;
  lastName: string;
  email: string;
  /** Optional, with its country code. Without one they cannot take live transfers. */
  phone?: string | null;
  /** IANA time zone; the server defaults to America/New_York when omitted. */
  timezone?: string;
  /** 0-1000; the server defaults to 25 when omitted. */
  maxActiveLeads?: number;
  /** All seven days; the server defaults to Mon-Fri 09:00-18:00 when omitted. */
  workingHours?: WorkingDay[];
  /** Needs a phone number with its country code. */
  acceptsLiveTransfers?: boolean;
  /** ZIP codes or cities they cover; at least one. */
  serviceAreas: string[];
  /** At least one; the member gets every permission of each. */
  roleIds: string[];
}

/** Whether the welcome email (a link to choose their password) reached the new member. */
export interface CredentialsEmail {
  sent: boolean;
  to: string;
  /** Present only when `sent` is false. */
  reason?: string;
}

export interface CreatedMember extends TeamMember {
  credentialsEmail: CredentialsEmail;
}

/**
 * The server generates the password and emails it, with the sign-in email, to
 * the new member; the password itself never comes back to the browser.
 */
export const createMember = (input: NewMemberInput): Promise<CreatedMember> =>
  apiFetch<CreatedMember>('/user', { method: 'POST', body: input, auth: true });

/**
 * Added but not in yet: they never signed in and never chose a password, so the invite email is still
 * their only way in. The server applies the same test before it sends another.
 */
export const invitePending = (member: Pick<TeamMember, 'status' | 'lastLoginAt' | 'passwordChangedAt'>): boolean =>
  member.status === 'active' && !member.lastLoginAt && !member.passwordChangedAt;

/** The welcome email again, with a new link; the links sent before stop working. */
export const resendInvite = (id: string): Promise<CredentialsEmail> =>
  apiFetch<CredentialsEmail>(`/user/${id}/invite`, { method: 'POST', auth: true });

/** Only the keys sent are changed. `password` sets a new one (an admin reset). */
export type MemberUpdate = Partial<Omit<NewMemberInput, 'orgId'>> & {
  password?: string;
  /** Replaces what they were given alone; [] takes it all away. */
  extraPermissions?: string[];
};

export const updateMember = (id: string, input: MemberUpdate): Promise<TeamMember> =>
  apiFetch<TeamMember>(`/user/${id}`, { method: 'PATCH', body: input, auth: true });

/** What a member holds that deleting them leaves without a person (GET /user/:id/removal). */
export interface RemovalImpact {
  /** Every lead assigned to them. */
  leads: number;
  /** Those still being worked. */
  openLeads: number;
  /** Text chats they took over from the AI. */
  takenOverChats: number;
  /** Meetings they host that have not started and are not canceled. */
  upcomingMeetings: number;
}

/** Refused exactly as the delete would be (not an Owner, the last Owner), and changes nothing. */
export const getRemovalImpact = (id: string): Promise<RemovalImpact> =>
  apiFetch<RemovalImpact>(`/user/${id}/removal`, { auth: true });

/** What deactivating a member leaves waiting (GET /user/:id/deactivation). */
export interface DeactivationImpact extends RemovalImpact {
  /** "Calendly" or "Cal.com" when the connected calendar can still book meetings with them; null otherwise. */
  calendar: string | null;
}

/** Refused exactly as the deactivation would be, and changes nothing. */
export const getDeactivationImpact = (id: string): Promise<DeactivationImpact> =>
  apiFetch<DeactivationImpact>(`/user/${id}/deactivation`, { auth: true });

/** They cannot sign in and get no new leads or transfers; everything of theirs stays in their name. */
export const deactivateMember = (id: string): Promise<{ id: string; status: 'inactive'; releasedChats: number }> =>
  apiFetch(`/user/${id}/deactivate`, { method: 'POST', auth: true });

export const reactivateMember = (id: string): Promise<{ id: string; status: 'active' }> =>
  apiFetch(`/user/${id}/reactivate`, { method: 'POST', auth: true });

export const deleteMember = (id: string): Promise<TeamMember> =>
  apiFetch<TeamMember>(`/user/${id}`, { method: 'DELETE', auth: true });

/** Every role of the organization, for pickers and filters (Owner first). */
export const listRoles = async (): Promise<Role[]> =>
  (await apiFetch<Paginated<Role>>('/roles?limit=100', { auth: true })).data;

/** One module of GET /roles/permissions, e.g. "Users" with its four permissions. */
export interface PermissionGroup {
  module: string;
  label: string;
  /** The sidebar section its page sits in (Home, Build, Leads, Data, Scheduling, System). */
  section?: string;
  /** What a role can add here; empty for a page every member has and no role changes (Availability). */
  permissions: { key: string; label: string }[];
}

/** The catalog the role editor offers, grouped by module. */
export const listPermissionGroups = (): Promise<PermissionGroup[]> =>
  apiFetch<PermissionGroup[]>('/roles/permissions', { auth: true });

export interface RoleInput {
  name: string;
  description?: string;
  permissions: string[];
}

export const createRole = (input: RoleInput): Promise<Role> =>
  apiFetch<Role>('/roles', { method: 'POST', body: input, auth: true });

/** Only the keys sent are changed. The Owner role is refused server-side. */
export const updateRole = (id: string, input: Partial<RoleInput>): Promise<Role> =>
  apiFetch<Role>(`/roles/${id}`, { method: 'PATCH', body: input, auth: true });

/** Refused while any user still has the role. */
export const deleteRole = (id: string): Promise<Role> =>
  apiFetch<Role>(`/roles/${id}`, { method: 'DELETE', auth: true });
