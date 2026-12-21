import { Inject, Injectable, Logger, forwardRef } from '@nestjs/common';
import { DeliveryStatus, LeadStatus, LeadTemperature } from '@prisma/client';
import { leadByPhone } from '@/lead/duplicates/merged-redirect';
import { PrismaService } from '@/common/prisma/prisma.service';
import { EventsBus } from '@/events/events.bus';
import { FollowupService } from '@/followup/followup.service';
import { DNC_REVIEW_REASON, isSuppressed, startsDoNotContact } from '@/lead/contact-suppression';
import { LeadStateService } from '@/lead/lead-state.service';
import { AssistantService } from './assistant.service';
import { EngineService } from './engine.service';
import { LeadMemoryService } from './lead-memory.service';
import { OptOutService } from './opt-out.service';
import { normalizePhone, phoneHint } from './phone';
import { SmsService } from './sms.service';
import { SmsConversationService } from './sms/sms-conversation.service';
import { businessDetails } from './sms/sms-compliance';
import { SmsIntentService, type SmsIntentResult } from './sms/sms-intent.service';
import { helpReply, optOutConfirmation, saidInFrench, smsKeyword, type KeywordMatch } from './sms/sms-keywords';
import { TelnyxCredentialsService } from './telnyx-credentials.service';
import { CallToolsService } from './tools/call-tools.service';
import { TextBackService } from './tools/text-back.service';
import { SlackAlerts } from '@/slack/alerts/slack-alerts.service';
import { recordConsent } from '@/lead/consent-records';

/** How many earlier texts the intent check reads with the newest one. */
const INTENT_CONTEXT = 6;
/** The intent check is tried this many times before the text is left to a person. */
const INTENT_TRIES = 2;
export const INTENT_UNCHECKED_REVIEW = 'A text could not be checked for an opt-out: read it before contacting the lead again';
/** On a lead made from a number that texted us without being one: the AI answers it like any lead, and the owner looks at who it is. */
export const STRANGER_REVIEW = 'Texted us from a number that was not a lead: see who it is in Conversations';
/** Leads made from unknown numbers per organization per hour: past it, a flood of strangers (spam) is dropped. */
export const STRANGER_LEADS_PER_HOUR = 20;

const LEAD_FIELDS = { id: true, firstResponseAt: true, dncStatus: true, takenOverById: true } as const;

/** A webhook's timestamp, or null when it is missing or unreadable. */
const providerTime = (value: unknown): Date | null => {
  const at = typeof value === 'string' && value ? new Date(value) : null;
  return at && !Number.isNaN(at.getTime()) ? at : null;
};

/**
 * Texts a lead sends back. An opt-out in any clear words is honoured at once
 * for the phone (do-not-contact on every lead with it, every sequence
 * stopped), START from an opted-out number lifts it, and HELP gets who we are.
 * Any other reply either goes to the AI assistant, which answers it on Telnyx
 * while this side records it, or, when the org has not turned that on, pauses
 * automation so a person takes over; either way the intent check looks for an
 * opt-out in other words, and when it cannot tell, automation stops until a
 * person reads it. In a chat an agent has taken over, the agent answers. A
 * number that is not a lead becomes one, flagged for the owner; a text from
 * one of our own numbers is ignored.
 */
@Injectable()
export class InboundSmsService {
  private readonly logger = new Logger(InboundSmsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly creds: TelnyxCredentialsService,
    @Inject(forwardRef(() => FollowupService)) private readonly followup: FollowupService,
    private readonly state: LeadStateService,
    private readonly engine: EngineService,
    private readonly conversations: SmsConversationService,
    private readonly intents: SmsIntentService,
    private readonly textBacks: TextBackService,
    private readonly callTools: CallToolsService,
    private readonly events: EventsBus,
    private readonly memory: LeadMemoryService,
    private readonly optOuts: OptOutService,
    private readonly sms: SmsService,
    private readonly assistants: AssistantService,
    private readonly slack: SlackAlerts,
  ) {}

  /**
   * `retry`: the inbox's sweep running a text whose first run failed or stopped part-way. The text is
   * then usually stored already, and is acted on all the same (a STOP above all), never skipped as seen.
   */
  async onMessageReceived(payload: any, opts: { retry?: boolean } = {}): Promise<void> {
    const from = normalizePhone(payload?.from?.phone_number);
    const to = normalizePhone(payload?.to?.[0]?.phone_number ?? payload?.to?.phone_number);
    const text = String(payload?.text ?? '');
    const providerId: string | null = payload?.id ?? null;
    // When Telnyx got the text. With the AI answering, this webhook comes only after the AI's reply, so
    // the time it reaches us would put the reply above the text it answers: the text is dated by this.
    const receivedAt = providerTime(payload?.received_at) ?? new Date();
    if (!from || !to) return;

    const orgId = await this.creds.orgForNumber(to);
    if (!orgId) {
      this.logger.warn(`message.received for ${to}, which no organization owns`);
      return;
    }
    // One of our own numbers (another organization's, or a test line) is never a lead: answering it is how two AIs loop.
    if (await this.creds.orgForNumber(from)) {
      this.logger.warn(`message.received from ${from}, one of our own numbers: ignored`);
      return;
    }
    // Seen: a repeat delivery, which is dropped; or, on the inbox's retry, the text the run before stored
    // and then never finished acting on, which goes on from here without being stored twice.
    let seen = false;
    if (providerId) {
      seen = (await this.prisma.message.findFirst({ where: { providerMessageId: providerId, direction: 'inbound' }, select: { id: true } })) !== null;
      if (seen && !opts.retry) return;
    }
    let lead = await leadByPhone(this.prisma, orgId, from, LEAD_FIELDS);
    const word = smsKeyword(text, payload?.autoresponse_type);
    if (!lead) {
      if (word) return this.onStranger(orgId, from, to, word);
      lead = await this.strangerLead(orgId, from);
      if (!lead) return;
    }

    // Checked again and stored under a lock on the provider's id: the same text delivered twice at
    // once (a Telnyx retry racing the first try) is acted on once. A store that fails is logged and the
    // text is still acted on: what the lead said (STOP above all) must never be dropped.
    const leadId = lead.id;
    const fresh = seen
      ? true
      : await this.prisma
          .$transaction(async (tx) => {
            if (providerId) {
              await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sms:${providerId}`}))`;
              if (await tx.message.findFirst({ where: { providerMessageId: providerId, direction: 'inbound' }, select: { id: true } })) return false;
            }
            await tx.message.create({
              data: {
                orgId,
                leadId,
                senderType: 'lead',
                direction: 'inbound',
                channel: 'sms',
                body: text,
                providerMessageId: providerId,
                deliveryStatus: 'delivered',
                sentAt: receivedAt,
                deliveredAt: receivedAt,
                createdAt: receivedAt,
              },
            });
            return true;
          })
          .catch((error) => {
            this.logger.error(`storeInbound: ${(error as Error).message}`);
            return true;
          });
    if (!fresh) return;
    this.events.publish({ organizationId: orgId, type: 'conversation.updated', leadSourceId: null, leadId: lead.id });
    await this.textBacks.onLeadTexted(orgId, lead.id).catch((error) => this.logger.warn(`text back check: ${(error as Error).message}`));

    const isFirst = !lead.firstResponseAt;
    const aiOn = await this.conversations.isEnabled(orgId);
    if (word?.kind === 'opt_out') {
      // Finishing a run that stopped part-way, on a lead already opted out by it: done, and no second confirmation.
      if (seen && (lead.dncStatus || (await isSuppressed(this.prisma, orgId, from)))) return;
      // Telnyx confirmed its own keywords, and the AI has already answered a chat it holds.
      const confirm = !word.byTelnyx && !(await this.aiAnswers(orgId, from, aiOn));
      return this.onOptOut(orgId, lead.id, from, word.byTelnyx ? 'Opted out by SMS' : `Asked by SMS to stop: ${quote(text)}`, { isFirst, confirm, french: word.french, aiOn });
    }
    if (word?.kind === 'opt_in' && (lead.dncStatus || (await isSuppressed(this.prisma, orgId, from)))) {
      return this.onOptIn(orgId, lead.id, from, isFirst, await this.aiAnswers(orgId, from, aiOn));
    }
    if (word?.kind === 'help') await this.sendHelp(orgId, lead.id, from, to, word.french);
    // Whoever answers, the AI or a person, what the lead says is remembered once the chat goes quiet.
    this.memory.onLeadText(orgId, lead.id);
    if (lead.takenOverById) return this.onAgentChat(orgId, lead.id, from, text, isFirst, receivedAt);
    if (aiOn) return this.onChatReply(orgId, lead.id, from, text, isFirst, receivedAt);
    return this.onHumanReply(orgId, lead.id, from, text, isFirst, receivedAt);
  }

  /**
   * A number no lead has texted us something other than a keyword: it becomes
   * a lead, so the brokerage sees the chat (QA SMS07). The AI answers it like
   * any lead, and the owner is flagged to see who it is (STRANGER_REVIEW; user's
   * decision, 2026-11-04). Outreach never starts on it. Two texts at once make
   * one lead, and past STRANGER_LEADS_PER_HOUR in an hour the organization gets
   * no more (spam); null then.
   */
  private async strangerLead(orgId: string, phone: string) {
    const since = new Date(Date.now() - 3_600_000);
    const made = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`stranger:${orgId}:${phone}`}))`;
      // Another text from the number got here first and made the lead.
      const existing = await tx.lead.findFirst({ where: { orgId, normalizedPhone: phone }, orderBy: { createdAt: 'desc' }, select: LEAD_FIELDS });
      if (existing) return { lead: existing, created: false };
      const recent = await tx.lead.count({ where: { orgId, reviewReasons: { has: STRANGER_REVIEW }, createdAt: { gte: since } } });
      if (recent >= STRANGER_LEADS_PER_HOUR) return null;
      const dnc = await startsDoNotContact(tx, orgId, phone, null);
      const lead = await tx.lead.create({
        data: {
          orgId,
          phone,
          normalizedPhone: phone,
          phoneValid: true,
          status: LeadStatus.new,
          temperature: LeadTemperature.cold,
          score: 0,
          dncStatus: dnc,
          automationPaused: true,
          needsReview: true,
          reviewReasons: dnc ? [STRANGER_REVIEW, DNC_REVIEW_REASON] : [STRANGER_REVIEW],
          lastSubmissionAt: new Date(),
        },
        select: LEAD_FIELDS,
      });
      // The lead wrote to the office first: an inquiry, which in Canada is implied consent for a time.
      await recordConsent(tx, { orgId, leadId: lead.id, phone, channel: 'all', purpose: 'marketing', basis: 'inquiry', source: 'inbound_sms', evidence: { how: 'The lead texted the office first' }, obtainedAt: new Date() });
      return { lead, created: true };
    });
    if (!made) {
      this.logger.warn(`org ${orgId}: ${STRANGER_LEADS_PER_HOUR} leads from unknown numbers in the last hour; a text from ${phoneHint(phone)} is dropped`);
      return null;
    }
    if (made.created) {
      this.state.quietly({ orgId, leadId: made.lead.id, type: 'created_from_sms', source: 'sms_reply', channel: 'sms', reason: 'A number that was not a lead texted us' });
      this.events.publish({ organizationId: orgId, type: 'lead.created', leadSourceId: null });
    }
    return made.lead;
  }

  /**
   * A keyword from a number no lead has. An opt-out still counts: the number is
   * suppressed, so a lead created with it later starts do-not-contact.
   */
  private async onStranger(orgId: string, from: string, to: string, word: KeywordMatch): Promise<void> {
    if (word.kind === 'opt_out') {
      await this.optOuts.optOut(orgId, { phone: from }, { source: 'sms_reply', reason: 'Opted out by SMS before becoming a lead', channel: 'sms' });
      if (!word.byTelnyx && !(await this.conversations.isEnabled(orgId))) {
        await this.notify(orgId, null, from, optOutConfirmation(await this.brokerage(orgId), word.french));
      }
      return;
    }
    if (word.kind === 'opt_in') {
      await this.optOuts.optIn(orgId, from, 'Opted back in by SMS (START)');
      return;
    }
    return this.sendHelp(orgId, null, from, to, word.french);
  }

  /**
   * A text sent from our number reached its end state. One we sent is marked
   * delivered or failed; one we did not send is the AI assistant's reply in a
   * chat, stored so the conversation shows both sides.
   */
  async onMessageFinalized(orgId: string, payload: any): Promise<void> {
    const providerId: string | null = payload?.id ?? null;
    if (!providerId) return;
    const recipient = payload?.to?.[0] ?? {};
    const state = String(recipient.status ?? '');
    const delivered = state === 'delivered';
    const failed = state === 'delivery_failed' || state === 'sending_failed';
    // Telnyx says why in errors[0] ({ code: "40008", title: "Undeliverable", detail }) and who carries the number in to[0].carrier.
    const error = Array.isArray(payload?.errors) ? payload.errors[0] : null;
    const carrier = typeof recipient.carrier === 'string' && recipient.carrier.trim() ? recipient.carrier.trim().slice(0, 100) : null;
    const outcome = {
      deliveryStatus: delivered ? DeliveryStatus.delivered : failed ? DeliveryStatus.failed : DeliveryStatus.sent,
      ...(delivered ? { deliveredAt: new Date() } : {}),
      ...(failed
        ? {
            failedAt: new Date(),
            failureCode: String(error?.code ?? state).slice(0, 30),
            failureReason: String(error?.title || error?.detail || (state === 'sending_failed' ? 'Sending failed' : 'Delivery failed')).slice(0, 255),
          }
        : {}),
      ...(carrier ? { carrier } : {}),
    };
    // A receipt that is not final (still "sent") never overwrites one that is: receipts can arrive out of order.
    const settled = delivered || failed;
    const known = await this.prisma.message.findFirst({ where: { providerMessageId: providerId, direction: 'outbound' }, select: { id: true } });
    if (known) {
      await this.prisma.message.updateMany({
        where: { id: known.id, ...(settled ? {} : { deliveryStatus: { in: [DeliveryStatus.pending, DeliveryStatus.sent] } }) },
        data: outcome,
      });
      return;
    }
    const to = normalizePhone(recipient.phone_number);
    if (!to || !(await this.conversations.isEnabled(orgId))) return;
    const lead = await leadByPhone(this.prisma, orgId, to, { id: true, takenOverById: true });
    if (!lead) return;
    // The AI's reply, stored once even when its receipt comes twice at once.
    const stored = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sms:${providerId}`}))`;
      if (await tx.message.findFirst({ where: { providerMessageId: providerId, direction: 'outbound' }, select: { id: true } })) return false;
      await tx.message.create({
        data: {
          orgId,
          leadId: lead.id,
          senderType: 'ai',
          direction: 'outbound',
          channel: 'sms',
          body: String(payload?.text ?? ''),
          providerMessageId: providerId,
          sentAt: providerTime(payload?.sent_at) ?? new Date(),
          ...outcome,
        },
      });
      return true;
    });
    if (!stored) return;
    await this.prisma.lead.update({ where: { id: lead.id }, data: { lastContactAt: new Date() } }).catch(() => undefined);
    this.events.publish({ organizationId: orgId, type: 'conversation.updated', leadSourceId: null, leadId: lead.id });
    // The AI answered in a chat an agent holds: a new conversation (inactivity), or a text that beat the pause. Pause it again.
    if (lead.takenOverById) {
      this.logger.warn(`lead ${lead.id}: the AI replied in a chat an agent has taken over; pausing it again`);
      await this.conversations.pauseAi(orgId, to, true).catch((error) => this.logger.error(`re-pausing the AI for lead ${lead.id}: ${(error as Error).message}`));
    }
  }

  /**
   * Do-not-contact for every lead with the phone, in one transaction (see
   * OptOutService). Then the one confirmation text, unless Telnyx or the AI
   * sent it, and the AI stops answering this number's texts.
   */
  private async onOptOut(
    orgId: string,
    leadId: string,
    phone: string,
    reason: string,
    o: { isFirst: boolean; confirm: boolean; french: boolean; aiOn: boolean },
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.lead.update({ where: { id: leadId }, data: { lastContactAt: new Date(), ...(o.isFirst ? { firstResponseAt: new Date() } : {}) } });
      await this.optOuts.optOut(orgId, { leadId, phone }, { source: 'sms_reply', reason, channel: 'sms' }, tx);
    });
    if (o.confirm) await this.notify(orgId, leadId, phone, optOutConfirmation(await this.brokerage(orgId), o.french));
    if (o.aiOn) await this.conversations.pauseAi(orgId, phone, true).catch((error) => this.logger.warn(`lead ${leadId}: pausing the AI after an opt-out: ${(error as Error).message}`));
  }

  /** Clears do-not-contact for the phone but leaves automation paused: a person decides what happens next. */
  private async onOptIn(orgId: string, leadId: string, phone: string, isFirst: boolean, resumeAi: boolean): Promise<void> {
    await this.optOuts.optIn(orgId, phone, 'Opted back in by SMS (START)');
    await this.prisma.lead.update({ where: { id: leadId }, data: { lastContactAt: new Date(), ...(isFirst ? { firstResponseAt: new Date() } : {}) } });
    if (resumeAi) await this.conversations.pauseAi(orgId, phone, false).catch((error) => this.logger.warn(`lead ${leadId}: letting the AI answer again: ${(error as Error).message}`));
  }

  /**
   * A reply the AI assistant answers: the lead is engaged and automation keeps
   * going (the strategy holds its call until the chat goes quiet). A reply that
   * ends the conversation in the lead's own words is recorded at once.
   */
  private async onChatReply(orgId: string, leadId: string, from: string, text: string, isFirst: boolean, receivedAt: Date): Promise<void> {
    // The AI may need a callback or a text later in this chat; a no-op when its tools are already on.
    void this.callTools.ensure(orgId);
    // An org that only takes inbound texts never places an outbound call, so it
    // never reaches ensureCallSetup: this is its only chance to recover a
    // knowledge sync that failed when the owner saved. Memoized per assistant,
    // and fired without awaiting — this runs after Telnyx has already answered,
    // so it is off the reply path and must not delay recording the message.
    void this.assistants.ensureKnowledge(orgId);
    await this.prisma.lead.update({ where: { id: leadId }, data: { lastContactAt: new Date(), ...(isFirst ? { firstResponseAt: new Date() } : {}) } });
    await this.state.move(leadId, LeadStatus.engaged, { source: 'sms_reply', reason: 'Replied by SMS; the AI is answering', channel: 'sms' });

    const result = await this.readIntent(orgId, leadId, text, receivedAt);
    if (!result) return this.unchecked(orgId, leadId);
    if (result.intent === 'continue') return;

    this.state.quietly({ orgId, leadId, type: 'sms_intent', source: 'sms_reply', channel: 'sms', reason: result.reason, payload: { intent: result.intent } });
    const quoted = quote(text);
    // The AI has already answered it, as its prompt asks: with the confirmation.
    // The AI has already answered it with the confirmation, as its prompt asks, unless an agent holds a chat with the number, which pauses the AI for it: the confirmation is ours then.
    if (result.intent === 'opt_out') {
      const confirm = !(await this.aiAnswers(orgId, from, true));
      return this.onOptOut(orgId, leadId, from, `Asked by SMS to stop: ${quoted}`, { isFirst: false, confirm, french: saidInFrench(text), aiOn: true });
    }
    if (result.intent === 'wrong_number') {
      await this.engine.setStatus(orgId, leadId, LeadStatus.invalid, `Wrong number, said by SMS: ${quoted}`, { source: 'sms_reply' });
      return;
    }
    await this.engine.setStatus(orgId, leadId, LeadStatus.not_interested, `Not interested, said by SMS: ${quoted}`, { source: 'sms_reply' });
  }

  /**
   * A text in a chat an agent has taken over: the agent answers it, so the
   * intent check does not run and nothing moves the lead (a STOP is still
   * honoured before this). It goes into the AI's copy of the chat, which
   * Telnyx does not keep while the AI is paused, for when it is handed back.
   */
  private async onAgentChat(orgId: string, leadId: string, from: string, text: string, isFirst: boolean, receivedAt: Date): Promise<void> {
    await this.prisma.lead.update({ where: { id: leadId }, data: { lastContactAt: new Date(), ...(isFirst ? { firstResponseAt: new Date() } : {}) } });
    await this.conversations
      .appendToChat(orgId, from, 'user', text, receivedAt)
      .catch((error) => this.logger.warn(`lead ${leadId}: adding a text to the paused AI chat failed: ${(error as Error).message}`));
    this.slack.agentChatReply(orgId, leadId, text, receivedAt);
  }

  /**
   * A reply a person answers: automation pauses for them. An opt-out in other
   * words cannot wait until they read it, so the intent check still runs; the
   * rest of what it finds is theirs to act on.
   */
  private async onHumanReply(orgId: string, leadId: string, from: string, text: string, isFirst: boolean, receivedAt: Date): Promise<void> {
    await this.prisma.lead.update({
      where: { id: leadId },
      data: { automationPaused: true, lastContactAt: new Date(), ...(isFirst ? { firstResponseAt: new Date() } : {}) },
    });
    await this.state.move(leadId, LeadStatus.engaged, { source: 'sms_reply', reason: 'Replied by SMS', channel: 'sms' });
    await this.followup.pauseForLead(orgId, leadId);

    const result = await this.readIntent(orgId, leadId, text, receivedAt);
    // Someone has to answer, unless the lead asked to stop (an unreadable text still needs a person).
    if (result?.intent !== 'opt_out') this.slack.leadReplied(orgId, leadId, text, receivedAt);
    if (!result) return this.unchecked(orgId, leadId);
    if (result.intent !== 'opt_out') return;
    this.state.quietly({ orgId, leadId, type: 'sms_intent', source: 'sms_reply', channel: 'sms', reason: result.reason, payload: { intent: result.intent } });
    await this.onOptOut(orgId, leadId, from, `Asked by SMS to stop: ${quote(text)}`, { isFirst: false, confirm: true, french: saidInFrench(text), aiOn: false });
  }

  /** The intent of the newest text, read with the texts before it; null when the check failed every try. */
  private async readIntent(orgId: string, leadId: string, text: string, receivedAt: Date): Promise<SmsIntentResult | null> {
    // The texts before this one; the AI's answer to it may already be stored, and is not context for it.
    const recent = await this.prisma.message.findMany({
      where: { orgId, leadId, channel: 'sms', createdAt: { lt: receivedAt } },
      orderBy: { createdAt: 'desc' },
      take: INTENT_CONTEXT,
      select: { direction: true, body: true },
    });
    const earlier = recent.reverse().map((m) => ({ from: m.direction === 'inbound' ? ('lead' as const) : ('us' as const), text: m.body ?? '' }));
    for (let attempt = 1; attempt <= INTENT_TRIES; attempt += 1) {
      try {
        return await this.intents.classify(orgId, earlier, text);
      } catch (error) {
        this.logger.warn(`intent of a text from lead ${leadId}, try ${attempt} of ${INTENT_TRIES}: ${(error as Error).message}`);
      }
    }
    return null;
  }

  /**
   * Nobody could tell whether the text asked us to stop. Never fail open on a
   * possible opt-out: automation pauses and the lead is flagged until a person
   * reads it.
   */
  private async unchecked(orgId: string, leadId: string): Promise<void> {
    const lead = await this.prisma.lead.findUnique({ where: { id: leadId }, select: { reviewReasons: true } });
    const flag = Boolean(lead && !lead.reviewReasons.includes(INTENT_UNCHECKED_REVIEW));
    await this.prisma.lead.update({
      where: { id: leadId },
      data: { automationPaused: true, needsReview: true, ...(flag ? { reviewReasons: { push: INTENT_UNCHECKED_REVIEW } } : {}) },
    });
    await this.followup.pauseForLead(orgId, leadId);
    this.state.quietly({ orgId, leadId, type: 'sms_intent_failed', source: 'sms_reply', channel: 'sms', reason: 'The opt-out check failed; automation paused until a person reads the text' });
    this.events.publish({ organizationId: orgId, type: 'conversation.updated', leadSourceId: null, leadId });
  }

  /** HELP, AIDE or INFO: who is texting, how to reach a person, how to stop. Sent even to an opted-out number. */
  private async sendHelp(orgId: string, leadId: string | null, phone: string, ourNumber: string, french: boolean): Promise<void> {
    const row = await this.prisma.organizationSetting.findUnique({ where: { orgId }, select: { businessDetails: true } });
    await this.notify(orgId, leadId, phone, helpReply(await this.brokerage(orgId), ourNumber, french, businessDetails(row?.businessDetails)));
  }

  /** A text the texting rules require (an opt-out confirmation, a HELP answer), stored with the lead's chat when there is a lead. */
  private async notify(orgId: string, leadId: string | null, phone: string, text: string): Promise<void> {
    try {
      const sent = await this.sms.sendSms(orgId, phone, text, { evenIfOptedOut: true });
      if (!leadId) return;
      await this.prisma.message.create({
        data: { orgId, leadId, senderType: 'ai', direction: 'outbound', channel: 'sms', body: text, providerMessageId: sent.id ?? null, deliveryStatus: 'sent', sentAt: new Date() },
      });
      this.events.publish({ organizationId: orgId, type: 'conversation.updated', leadSourceId: null, leadId });
    } catch (error) {
      this.logger.warn(`notice to ${leadId ? `lead ${leadId}` : 'a number no lead has'}: ${(error as Error).message}`);
    }
  }

  /**
   * Whether the AI answers this number's texts. Its pause is per number (the
   * Telnyx conversation), while a takeover is per lead: an agent holding the
   * chat of any lead with the number keeps the AI quiet for all of them.
   */
  private async aiAnswers(orgId: string, phone: string, aiOn: boolean): Promise<boolean> {
    if (!aiOn) return false;
    return (await this.prisma.lead.count({ where: { orgId, normalizedPhone: phone, takenOverById: { not: null } } })) === 0;
  }

  private async brokerage(orgId: string): Promise<string> {
    const org = await this.prisma.organization.findUnique({ where: { id: orgId }, select: { name: true } });
    return org?.name?.trim() || 'our team';
  }
}

const quote = (text: string) => `"${text.trim().slice(0, 160)}"`;
