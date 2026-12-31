import type { Prisma } from '@prisma/client';
import type { AuthContext } from '@/auth/auth.types';
import { AppError } from '@/common/errors/app-error';
import type { GuardedPrisma } from '@/common/prisma/prisma.service';
import { OUTSIDE_CONSENT_REVIEW, fullName, visibleLeads } from '@/lead/lead-scope';
import type { RefTable } from './refs';

/** Leads the user may see that are not still waiting in import or consent review, plus any extra filter. */
export const visible = (auth: AuthContext, extra: Prisma.LeadWhereInput = {}): Prisma.LeadWhereInput => ({
  AND: [{ ...visibleLeads(auth), ...OUTSIDE_CONSENT_REVIEW }, extra],
});

/** The lead behind a ref, if the user may see it and it is not still waiting in import or consent review. */
export async function findVisibleLead<S extends Prisma.LeadSelect>(prisma: GuardedPrisma, auth: AuthContext, refs: RefTable, ref: string, select: S) {
  const id = await refs.resolve('lead', ref);
  const lead = await prisma.lead.findFirst({ where: visible(auth, { id }), select });
  if (!lead) throw new AppError('NOT_FOUND', `${ref} is still waiting for review. Approve it on the Import Review page first (a lead added without consent is on its Consent needed tab).`);
  return lead as Prisma.LeadGetPayload<{ select: S }>;
}

export const leadName = (l: { firstName: string | null; lastName: string | null }): string => fullName(l.firstName, l.lastName, 'this lead');

/** The office's time zone, which meeting times are shown in. */
export async function officeTimezone(prisma: GuardedPrisma, orgId: string): Promise<string> {
  const settings = await prisma.organizationSetting.findUnique({ where: { orgId }, select: { timezone: true } });
  return settings?.timezone || 'UTC';
}

const USD = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

/** "$450,000" for a card, so a budget is read at a glance. */
export const money = (value: number | string | { toString(): string } | null | undefined): string | null => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value.toString());
  return Number.isFinite(n) ? USD.format(n) : String(value);
};

/**
 * For a confirmation card about one lead: what tells it apart (phone, area, agent), and a warning when
 * other leads the user can see have the very same name, so the person approving checks it is the right one.
 */
export async function leadIdentity(prisma: GuardedPrisma, auth: AuthContext, leadId: string): Promise<string | null> {
  const lead = await prisma.lead.findFirst({
    where: { id: leadId, orgId: auth.organizationId },
    select: { firstName: true, lastName: true, phone: true, email: true, location: true, assignedTo: { select: { firstName: true, lastName: true } } },
  });
  if (!lead) return null;
  const name = fullName(lead.firstName, lead.lastName);
  const parts = [
    name,
    lead.phone ?? lead.email,
    lead.location,
    lead.assignedTo ? `agent ${fullName(lead.assignedTo.firstName, lead.assignedTo.lastName)}` : null,
  ].filter(Boolean);
  let line = parts.join(' · ');
  if (lead.firstName) {
    const namesakes = await prisma.lead.count({
      where: visible(auth, {
        id: { not: leadId },
        mergedIntoId: null,
        firstName: { equals: lead.firstName.trim(), mode: 'insensitive' },
        ...(lead.lastName?.trim() ? { lastName: { equals: lead.lastName.trim(), mode: 'insensitive' } } : { OR: [{ lastName: null }, { lastName: '' }] }),
      }),
    });
    if (namesakes) line += ` — ${namesakes} other lead${namesakes === 1 ? ' is' : 's are'} also named ${name}. Check the phone before confirming.`;
  }
  return line;
}
