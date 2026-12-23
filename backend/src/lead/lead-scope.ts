import { ConsentStatus, LeadStatus, OutreachBatchStatus, OutreachItemState, Prisma } from '@prisma/client';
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

/**
 * Leads → Saved only (named NOT_CALLED_YET in code): in Leads, never contacted, and nothing will start
 * by itself. Saved only (an import, an approval, a connected app set to save), a schedule that was cancelled, or a
 * new lead paused by hand before its first call: all the same thing, waiting for someone to start them.
 * Not here: one still in Needs review (it has something to fix first), one queued on a live outreach
 * batch (it is scheduled), and one that may never be contacted (opted out, consent withdrawn).
 */
export const NOT_CALLED_YET = {
  status: LeadStatus.new,
  firstContactAt: null,
  automationPaused: true,
  needsReview: false,
  dncStatus: false,
  consentStatus: { not: ConsentStatus.revoked },
  outreachItems: { none: { state: OutreachItemState.queued, batch: { status: { in: [OutreachBatchStatus.pending, OutreachBatchStatus.running] } } } },
} satisfies Prisma.LeadWhereInput;

/** NOT_CALLED_YET for a lead aliased `l`, in raw SQL. Keep the two in step. */
export const NOT_CALLED_YET_SQL = Prisma.sql`l.status = 'new' AND l.first_contact_at IS NULL AND l.automation_paused AND NOT l.needs_review
  AND NOT l.dnc_status AND l.consent_status <> 'revoked'
  AND NOT EXISTS (
    SELECT 1 FROM outreach_batch_leads AS i JOIN outreach_batches AS b ON b.id = i.batch_id
     WHERE i.lead_id = l.id AND i.state = 'queued' AND b.status IN ('pending', 'running'))`;

/**
 * New leads outreach reaches next, by itself: right away, in their calling hours, when a line is free,
 * or at the start of the batch they are scheduled on. Never contacted, nothing to fix first (not in
 * Needs review), not saved only (NOT_CALLED_YET), and one that may be contacted at all. The sidebar's
 * Leads badge and the dashboard's never-contacted count use it.
 */
export const UP_NEXT = {
  status: LeadStatus.new,
  firstContactAt: null,
  needsReview: false,
  dncStatus: false,
  consentStatus: { not: ConsentStatus.revoked },
  OR: [
    { automationPaused: false },
    { outreachItems: { some: { state: OutreachItemState.queued, batch: { status: { in: [OutreachBatchStatus.pending, OutreachBatchStatus.running] } } } } },
  ],
} satisfies Prisma.LeadWhereInput;

/** UP_NEXT for a lead aliased `l`, in raw SQL. Keep the two in step. */
export const UP_NEXT_SQL = Prisma.sql`l.status = 'new' AND l.first_contact_at IS NULL AND NOT l.needs_review
  AND NOT l.dnc_status AND l.consent_status <> 'revoked'
  AND (NOT l.automation_paused OR EXISTS (
    SELECT 1 FROM outreach_batch_leads AS i JOIN outreach_batches AS b ON b.id = i.batch_id
     WHERE i.lead_id = l.id AND i.state = 'queued' AND b.status IN ('pending', 'running')))`;

/** Whether a lead (aliased `l`) may start outreach; the outreach runner re-checks it at release. Never while an agent holds its chat. */
export const RELEASABLE_LEAD = Prisma.sql`l.automation_paused AND NOT l.dnc_status AND l.status = 'new' AND l.normalized_phone IS NOT NULL AND l.taken_over_by_id IS NULL`;

export const fullName = (first: string | null | undefined, last: string | null | undefined, fallback = '') =>
  [first, last].filter(Boolean).join(' ').trim() || fallback;
