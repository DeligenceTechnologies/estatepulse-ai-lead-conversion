import { ConsentStatus, type Prisma } from '@prisma/client';
import type { AuthContext } from '@/auth/auth.types';
import { spoken } from '@/calendar/booking/booking-time';
import { AppError } from '@/common/errors/app-error';
import type { GuardedPrisma, PrismaService } from '@/common/prisma/prisma.service';
import { contactZone, leadZone } from '@/common/utils/lead-timezone';
import { nextLeadContactAt } from '@/common/utils/quiet-hours';
import type { EventsBus } from '@/events/events.bus';
import type { FollowupService } from '@/followup/followup.service';
import { leadOrigin } from '@/compliance/consent-standing';
import { DEFAULT_CONSENT_POLICY, consentRequired } from '@/compliance/outbound-gate';
import { smsConsentFor } from '@/lead/consent-records';
import { isSuppressed } from '@/lead/contact-suppression';
import { fullName } from '@/lead/lead-scope';
import type { LeadStateService } from '@/lead/lead-state.service';
import type { OptOutService } from '@/telnyx/opt-out.service';
import { OptedOutError, type SmsService } from '@/telnyx/sms.service';
import type { SmsConversationService } from '@/telnyx/sms/sms-conversation.service';
import { agentMessageForAi } from '@/telnyx/sms/sms-prompt';

export interface LeadTextDeps {
  prisma: GuardedPrisma;
  sms: SmsService;
  conversations: SmsConversationService;
  optOuts: OptOutService;
  followup: FollowupService;
  state: LeadStateService;
  events: EventsBus;
}

export const MAX_TEXT = 640;
/** A card can wait up to 10 minutes; a send that slips this far past the window's start still counts as on time. */
const WINDOW_SLACK_MS = 60_000;

/** What a text needs to know about the lead. */
export const TEXT_LEAD = {
  id: true,
  firstName: true,
  lastName: true,
  phone: true,
  normalizedPhone: true,
  timezone: true,
  dncStatus: true,
  consentStatus: true,
  assignedToId: true,
  leadSource: { select: { provider: true, connectionMethod: true } },
  takenOverById: true,
  takenOverBy: { select: { firstName: true, lastName: true, email: true } },
  updatedAt: true,
} satisfies Prisma.LeadSelect;

export type TextLead = Prisma.LeadGetPayload<{ select: typeof TEXT_LEAD }>;

/**
 * Why this person may not write to the lead in their own words, or null when they may. The app's rule
 * (Chat History): a person texts a lead only in a chat they have taken over, and only the agent the
 * lead is assigned to can take it over. Taking over stops the AI answering and tells the lead a person
 * is writing now. Ask RealtyVA is not a way around that, for an owner either.
 */
export function takeoverBlocker(auth: AuthContext, lead: TextLead): string | null {
  if (lead.takenOverById === auth.userId) return null;
  if (lead.takenOverById) return heldBy(lead);
  return lead.assignedToId === auth.userId
    ? "A person can text a lead only after taking over the lead's chat, and this chat is not taken over. Tell the user to open the lead's thread in Chat History and click Take over chat (the AI then stops answering that lead); after that they can ask again or type there. Nothing was sent."
    : 'Only the agent a lead is assigned to can text the lead personally, after taking over the chat in Chat History. This lead is not assigned to this user, so nothing was sent. Do not try another way.';
}

const heldBy = (lead: TextLead): string => {
  const holder = lead.takenOverBy ? fullName(lead.takenOverBy.firstName, lead.takenOverBy.lastName, lead.takenOverBy.email) : 'An agent';
  return `${holder} has taken over this lead's text chat and is answering personally, so the assistant does not text them.`;
};

/**
 * Why a text from Ask RealtyVA cannot go to the lead now, or null when it can: no number,
 * do-not-contact, withdrawn consent, the office's own consent rule or Canada's (the same two the AI's
 * texts ask, engine.service textBlocked), another agent holding the chat, or outside the hours we text
 * in on the lead's clock (the law's windows and the office's quiet hours; the office's days off are
 * for automated outreach).
 *
 * Consent that is only "pending" does not hold a text back (owner's rule, lead/consent.ts): a lead
 * that came in by itself (a form, an app, a file) gave its own details. A lead typed in by hand
 * without consent never gets here: it waits in consent review and is not a lead yet (findVisibleLead).
 *
 * `personal`: the words are the user's own (text_send), so the chat must be theirs (takeoverBlocker).
 * It is asked after the reasons no takeover would change, and before the ones that pass with time.
 */
export async function textBlocker(
  deps: Pick<LeadTextDeps, 'prisma' | 'followup'>,
  auth: AuthContext,
  lead: TextLead,
  now = new Date(),
  opts: { personal?: boolean } = {},
): Promise<string | null> {
  if (!lead.phone || !lead.normalizedPhone) return 'This lead has no phone number to text.';
  if (lead.dncStatus) return 'This lead asked not to be contacted.';
  if (lead.consentStatus === ConsentStatus.revoked) return 'This lead withdrew consent to be contacted.';
  // The helpers are typed for the plain client; at run time this is still the guarded one.
  const db = deps.prisma as unknown as PrismaService;
  if (await isSuppressed(db, auth.organizationId, lead.normalizedPhone)) return 'This number asked not to be contacted.';
  if (lead.takenOverById && lead.takenOverById !== auth.userId) return heldBy(lead);
  const notTheirs = opts.personal ? takeoverBlocker(auth, lead) : null;
  if (notTheirs) return notTheirs;

  const { quiet, consent } = await deps.followup.guardrailsFor(auth.organizationId);
  const policy = consent ?? DEFAULT_CONSENT_POLICY;
  if (consentRequired(policy, 'sms', leadOrigin(lead.leadSource ?? null)) && lead.consentStatus !== ConsentStatus.granted) {
    return "Your office texts only leads whose consent is on record, and this lead's is not. Record it on Import Review > Consent needed first.";
  }
  const casl = await smsConsentFor(db, auth.organizationId, lead.id, policy, now);
  if (casl.applies && !casl.standing.ok) {
    return `This is a Canadian number with no consent to text in force (${casl.standing.reason}), so the text does not go. Record the lead's consent on Import Review > Consent needed first.`;
  }
  const zone = leadZone(lead);
  const verdict = nextLeadContactAt(zone, { quiet, skipDays: [] }, now);
  if (!verdict.allowedAt) return verdict.reason;
  if (verdict.allowedAt.getTime() > now.getTime() + WINDOW_SLACK_MS) {
    const when = spoken(verdict.allowedAt, contactZone(zone) ?? 'UTC');
    return `It is outside texting hours on the lead's clock${verdict.reason ? ` (${verdict.reason})` : ''}. The earliest it can go is ${when}. The assistant cannot schedule a text for later, so the user has to ask again then.`;
  }
  return null;
}

/** Lines for the card that the person should know before a text goes. */
export function textNotes(auth: AuthContext, lead: TextLead): string {
  const notes = [
    'It goes from the office number; a short opt-out line is added if the rules ask for one.',
    ...(lead.takenOverById === auth.userId ? ['You hold this chat, so a reply comes to you, not to the AI.'] : ['If they reply, the AI answers in the text chat.']),
  ];
  return notes.join(' ');
}

/**
 * Sends a person's text to the lead from the office number, as theirs: kept on the lead's thread
 * under their name, and added to the AI's copy of the chat so its next reply knows about it.
 * A number that replied STOP to us is opted out on the spot, as an automated text would do.
 */
export async function sendLeadText(deps: LeadTextDeps, auth: AuthContext, lead: TextLead, text: string): Promise<{ text: string; footerAdded: boolean }> {
  const { prisma } = deps;
  const orgId = auth.organizationId;
  const phone = lead.phone!;
  const row = await prisma.message.create({
    data: { orgId, leadId: lead.id, direction: 'outbound', channel: 'sms', senderType: 'user', senderUserId: auth.userId, body: text, deliveryStatus: 'pending' },
  });

  let sent: { id?: string; text: string };
  try {
    sent = await deps.sms.sendSms(orgId, phone, text, { outreach: true });
  } catch (error) {
    await prisma.message.update({ where: { id: row.id }, data: { deliveryStatus: 'failed', failedAt: new Date() } });
    changed(deps, orgId, lead.id);
    if (error instanceof OptedOutError) {
      await deps.optOuts.optOut(orgId, { leadId: lead.id }, { source: 'sms_send', reason: error.message, channel: 'sms', actor: { type: 'user', id: auth.userId } });
      throw new AppError('CONFLICT', 'This number replied STOP to us, so the text was not sent. The lead is now do-not-contact.');
    }
    throw new AppError('UPSTREAM_ERROR', `The text was not sent: ${sendFailure((error as Error).message)}`);
  }

  const sentAt = new Date();
  await prisma.message.update({ where: { id: row.id }, data: { body: sent.text, providerMessageId: sent.id ?? null, deliveryStatus: 'sent', sentAt } });
  await prisma.lead.update({ where: { id: lead.id }, data: { lastContactAt: sentAt } });
  const user = await prisma.user.findFirst({ where: { id: auth.userId, orgId }, select: { firstName: true, lastName: true, email: true } });
  const sender = user ? fullName(user.firstName, user.lastName, user.email) : 'Agent';
  deps.conversations
    .appendToChat(orgId, phone, 'assistant', agentMessageForAi(sender, sent.text), sentAt)
    .catch(() => undefined);
  deps.state.quietly({
    orgId,
    leadId: lead.id,
    type: 'text_sent',
    source: 'assistant',
    channel: 'sms',
    actor: { type: 'user', id: auth.userId },
    reason: 'Texted through Ask RealtyVA',
  });
  changed(deps, orgId, lead.id);
  return { text: sent.text, footerAdded: sent.text !== text };
}

/** A send failure in words a person can act on; the phone company's own words otherwise. */
export function sendFailure(message: string): string {
  if (/^No provider connected$|^No from number configured$/i.test(message.trim())) {
    return 'your office has no phone line connected yet. An owner can connect one on the Call Assistant page.';
  }
  return message;
}

function changed(deps: Pick<LeadTextDeps, 'events'>, orgId: string, leadId: string): void {
  deps.events.publish({ organizationId: orgId, type: 'conversation.updated', leadSourceId: null, leadId });
}
