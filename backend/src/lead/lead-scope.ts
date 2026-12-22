import { Prisma } from '@prisma/client';
import type { AuthContext } from '@/auth/auth.types';
import { PERMISSIONS, type Permission } from '@/role/permissions';
import { AWAITING_CONSENT_REVIEW } from './consent';

/**
 * A role that makes its holder someone leads, live transfers and chats are handed to: any role but
 * the Owner's, whatever its name, so every team member gets leads. The Owner role is left out on
 * purpose (owners assign leftover leads by hand); an owner who also works leads holds another role as
 * well. RealtyVA staff (platform.admin) never get leads.
 */
export const LEAD_TAKER_ROLE_WHERE = {
  isSystem: false,
  NOT: { permissions: { has: 'platform.admin' } },
} satisfies Prisma.RoleWhereInput;

/** The same test on a role already loaded (the Team list's "takes leads"). */
export const isLeadTakerRole = (role: { isSystem: boolean; permissions: readonly string[] }): boolean =>
  !role.isSystem && !role.permissions.includes('platform.admin');

export const canReadAllLeads = (auth: AuthContext) => auth.permissions.includes(PERMISSIONS.LEAD_VIEW_ALL);

/** With lead.view_all every lead (merged-away ones aside); anyone else only the leads assigned to them. */
export const visibleLeads = (auth: AuthContext) =>
  ({
    orgId: auth.organizationId,
    // A lead merged into another is kept only for undo and history; the person lives on the survivor.
    mergedIntoId: null,
    ...(canReadAllLeads(auth) ? {} : { assignedToId: auth.userId }),
  }) satisfies Prisma.LeadWhereInput;

/**
 * For pages that are about the office's leads but are not the Leads page (follow-ups, live transfers):
 * nothing more with lead.view_all, else only leads assigned to the caller. Add it to a lead where.
 */
export const ownLeadsOnly = (auth: AuthContext): Prisma.LeadWhereInput => (canReadAllLeads(auth) ? {} : { assignedToId: auth.userId });

/** `{ lead: ownLeadsOnly }` for a row that belongs to a lead, or nothing when the caller sees every lead. */
export const ownLeadRows = (auth: AuthContext): { lead?: Prisma.LeadWhereInput } => (canReadAllLeads(auth) ? {} : { lead: { assignedToId: auth.userId } });

/**
 * Whether a page with its own whole-office permission (Call History's call.view_all, Chat History's
 * conversation.view_all, the Dashboard's, Appointments') shows every lead to the caller: with it, or
 * with lead.view_all, which already opens every lead and its calls and texts.
 */
export const seesWholeOffice = (auth: AuthContext, pageAll: Permission) => canReadAllLeads(auth) || auth.permissions.includes(pageAll);

/** visibleLeads for such a page. */
export const leadsSeenOn = (auth: AuthContext, pageAll: Permission) =>
  ({
    orgId: auth.organizationId,
    mergedIntoId: null,
    ...(seesWholeOffice(auth, pageAll) ? {} : { assignedToId: auth.userId }),
  }) satisfies Prisma.LeadWhereInput;

/**
 * A lead still waiting in Import Review (or rejected there), or a manual lead awaiting consent
 * review, stays out of every lead list: it is not a lead the office works until the owner decides.
 */
export const OUTSIDE_CONSENT_REVIEW = {
  importRows: { none: { reviewState: { in: ['pending', 'rejected'] } } },
  NOT: AWAITING_CONSENT_REVIEW,
} satisfies Prisma.LeadWhereInput;

/** Whether a lead (aliased `l`) may start outreach; the outreach runner re-checks it at release. Never while an agent holds its chat. */
export const RELEASABLE_LEAD = Prisma.sql`l.automation_paused AND NOT l.dnc_status AND l.status = 'new' AND l.normalized_phone IS NOT NULL AND l.taken_over_by_id IS NULL`;

export const fullName = (first: string | null | undefined, last: string | null | undefined, fallback = '') =>
  [first, last].filter(Boolean).join(' ').trim() || fallback;
