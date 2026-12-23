import { Body, Controller, HttpCode, HttpStatus, Logger, Post, Req, type OnModuleInit, type RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { leadByPhone } from '@/lead/duplicates/merged-redirect';
import { Public } from '@/auth/decorators/public.decorator';
import { orgHold } from '@/common/utils/org-suspension';
import { PrismaService } from '@/common/prisma/prisma.service';
import { verifyTelnyxSignature } from '@/common/utils/crypto';
import { ActivityService } from './activity.service';
import { callIntent, dialOf } from './calls/call.types';
import { InboundSmsService } from './inbound-sms.service';
import { LeadScoringService } from './lead-scoring.service';
import { normalizePhone, phoneHint } from './phone';
import { VARIABLES_TIMEOUT_MS } from './sms/sms-conversation.service';
import { TelnyxCredentialsService } from './telnyx-credentials.service';
import { CallbackService } from './tools/callback.service';
import { TransferLegs } from './transfer-legs';
import { WebhookInboxService, type InboxEvent } from './webhook-inbox.service';

/**
 * Call and messaging events from Telnyx, answered 200 quickly so Telnyx never
 * retries into a pile-up; the work runs after the response. Every event must
 * carry a valid Telnyx signature for the account's saved public key, or it is
 * ignored.
 *
 * The events that change what happens to a lead (a call's hang-up, a text in,
 * a text's receipt) are signature-checked and stored in the webhook inbox
 * BEFORE the 200: once Telnyx has its 200 it never sends the event again, so
 * one not on disk by then is one a crash could lose. The same event twice is
 * acted on once, and one whose work failed or never finished (the server
 * stopped) is run again by the inbox's sweep. A failure before the event is
 * stored answers 500, so Telnyx sends it again.
 */
/** Half the assistant's budget: past this the next slow query would lose the lead's details entirely. */
const SLOW_VARIABLES_MS = Math.floor(VARIABLES_TIMEOUT_MS / 2);

@Public()
@Controller('webhooks/telnyx')
export class TelnyxWebhookController implements OnModuleInit {
  private readonly logger = new Logger('TelnyxWebhook');

  constructor(
    private readonly activity: ActivityService,
    private readonly inbound: InboundSmsService,
    private readonly scoring: LeadScoringService,
    private readonly creds: TelnyxCredentialsService,
    private readonly prisma: PrismaService,
    private readonly callbacks: CallbackService,
    private readonly legs: TransferLegs,
    private readonly inbox: WebhookInboxService,
  ) {}

  onModuleInit(): void {
    this.inbox.register(PROVIDER, (event) => this.replay(event));
  }

  @Post('voice')
  @HttpCode(HttpStatus.OK)
  async voice(@Body() body: any, @Req() req: RawBodyRequest<Request>): Promise<{ received: true }> {
    const type: string | undefined = body?.data?.event_type;
    const payload = body?.data?.payload;
    const ccid: string | undefined = payload?.call_control_id;
    if (ccid && type) {
      const delivery = this.delivery(req);
      // A lead call's hang-up is checked and stored before the 200 (see the class comment), and acted on after.
      if (type === 'call.hangup') {
        const taken = await this.takeHangup(ccid, payload, body, delivery);
        if (taken) void this.inbox.process(taken.event, (e) => this.replay(e), taken.taken);
        return { received: true };
      }
      void (async () => {
        // A leg we dialed to an agent for a live transfer is no call of a lead's: its events go to the transfer.
        const leg = await this.legs.findAgentLeg(ccid, payload?.client_state);
        if (leg) {
          if (await this.signedFor(leg.orgId, delivery, true)) await this.legs.onAgentLegEvent(leg, ccid, type, payload);
          return;
        }
        const call = await this.leadCall(ccid, type, payload, delivery);
        if (!call) return;
        const intent = callIntent(payload?.client_state);
        if (type === 'call.answered') await this.activity.onCallAnswered(ccid, intent);
        else if (type === 'call.machine.premium.detection.ended') await this.activity.onMachineDetection(ccid, payload?.result, intent);
        else if (type === 'call.machine.premium.greeting.ended') await this.activity.onGreetingEnded(ccid, intent);
        else if (type === 'call.speak.ended') await this.activity.onSpeakEnded(ccid, payload?.status);
        else if (type === 'call.conversation.created') await this.activity.onConversationStarted(ccid);
        else if (type === 'call.recording.saved') await this.activity.onRecordingSaved(ccid, payload);
        else if (type === 'call.recording.transcription.saved') {
          await this.activity.onTranscriptionSaved(ccid, payload);
          this.scoring.onTranscriptSaved(ccid);
        } else if (type === 'call.conversation.ended') {
          this.scoring.onConversationEnded(ccid, payload);
        } else if (type === 'call.conversation_insights.generated') {
          await this.scoring.onInsightsGenerated(ccid, payload, delivery);
        }
      })().catch((error) => this.logger.error(`voice ${type}: ${(error as Error).message}`));
    }
    return { received: true };
  }

  @Post('messaging')
  @HttpCode(HttpStatus.OK)
  async messaging(@Body() body: any, @Req() req: RawBodyRequest<Request>): Promise<{ received: true }> {
    const type: string | undefined = body?.data?.event_type;
    const payload = body?.data?.payload;
    if (payload && (type === 'message.received' || type === 'message.finalized')) {
      const delivery = this.delivery(req);
      // Checked and stored before the 200 (see the class comment); acted on after it.
      // A received text is addressed to our number; a finalized one was sent from it.
      const ours = type === 'message.received' ? (payload?.to?.[0]?.phone_number ?? payload?.to?.phone_number) : payload?.from?.phone_number;
      const orgId = await this.creds.orgForNumber(normalizePhone(ours));
      // A receipt for a text we sent can be placed without a signature. An inbound text never
      // can: it is the lead speaking, and a forged one would set DNC, pause the outreach or
      // put words in front of the AI classifier.
      const receipt = type === 'message.finalized' ? () => this.weSent(payload?.id) : false;
      if (!orgId || !(await this.signedFor(orgId, delivery, receipt))) return { received: true };
      const event: InboxEvent = { provider: PROVIDER, eventId: eventIdOf(body, `${type}:${payload?.id ?? ''}`), eventType: type, orgId, payload };
      const taken = await this.inbox.accept(event);
      if (taken !== 'duplicate') void this.inbox.process(event, (e) => this.replay(e), taken);
    }
    return { received: true };
  }

  /**
   * Telnyx asks for a conversation's variables when it starts (a call, or a
   * text chat): the lead's details. Answered within the assistant's timeout;
   * an unknown lead gets none, and the assistant goes on without them. A text
   * chat an agent has taken over, or with a lead who opted out, is also marked
   * AI-paused, which covers a conversation Telnyx starts later (the lead's
   * first text, or one after the inactivity limit). Only the chat context the
   * channel's own prompt reads is sent, so a text chat is never handed the raw
   * chat log.
   */
  @Post('assistant-variables')
  @HttpCode(HttpStatus.OK)
  async assistantVariables(
    @Body() body: any,
    @Req() req: RawBodyRequest<Request>,
  ): Promise<{ dynamic_variables?: Record<string, string>; conversation?: { metadata: { ai_disabled: true } } }> {
    const p = body?.data?.payload ?? {};
    // Telnyx waits on this before the assistant speaks or texts, so it is the
    // one RealtyVA path on a conversation's critical path. Nothing here
    // changes what is returned; it only records how long it took.
    const startedAt = Date.now();
    const ms = () => Date.now() - startedAt;
    const convo = typeof p.telnyx_conversation_id === 'string' && p.telnyx_conversation_id ? ` conversation ${p.telnyx_conversation_id}` : '';
    try {
      let orgId: string | null = null;
      let leadId: string | null = null;
      let aiPaused = false;
      let fromOurCall = false;
      const ccid = typeof p.call_control_id === 'string' ? p.call_control_id : '';
      if (ccid) {
        const call = await this.activity.callByProvider(ccid);
        if (call) {
          ({ orgId, leadId } = call);
          fromOurCall = true;
        }
      }
      if (!leadId) {
        orgId = await this.creds.orgForNumber(normalizePhone(p.telnyx_agent_target));
        const lead = orgId
          ? await leadByPhone(this.prisma, orgId, normalizePhone(p.telnyx_end_user_target), { id: true, takenOverById: true, dncStatus: true })
          : null;
        leadId = lead?.id ?? null;
        // Never on a call: a paused phone_call conversation would leave the lead in silence.
        // The office on hold (suspended, or its trial ended) is the same: the text is still saved, and no AI answers it.
        aiPaused =
          p.telnyx_conversation_channel === 'sms_chat' &&
          Boolean(lead?.takenOverById || lead?.dncStatus || (orgId && (await orgHold(this.prisma, orgId))));
      }
      const channel = String(p.telnyx_conversation_channel ?? 'unknown');
      if (!orgId || !leadId) {
        this.logger.warn(`assistant variables (${channel})${convo}: no lead for ${JSON.stringify({ keys: Object.keys(body?.data ?? body ?? {}), to: phoneHint(p.telnyx_end_user_target), from: p.telnyx_agent_target })} after ${ms()}ms`);
        return {};
      }
      if (!(await this.signedFor(orgId, this.delivery(req), fromOurCall))) return {};
      const variables = await this.activity.leadVariables(orgId, leadId);
      const elapsed = ms();
      // Ids and timing only — never a variable's value, which carries the
      // lead's name, phone and the text being replied to.
      const line = `assistant variables (${channel})${convo} for org ${orgId} lead ${leadId} in ${elapsed}ms`;
      if (elapsed >= SLOW_VARIABLES_MS) this.logger.warn(`${line} — slow, the assistant gives up at ${VARIABLES_TIMEOUT_MS}ms`);
      else this.logger.log(line);
      // On a call, the call's own context was given when the assistant started; an empty one here must not replace it.
      if (ccid) delete variables.call_context;
      // The prompt reads the chat log only on a call that follows texting, and the text being
      // replied to only in a chat; each is blanked where its own channel never reads it, so the
      // answer carries no conversation the asker could not already see.
      if (!(ccid || channel === 'phone_call')) variables.recent_sms = '';
      if (channel !== 'sms_chat') variables.last_outbound_sms = '';
      return { dynamic_variables: variables, ...(aiPaused ? { conversation: { metadata: { ai_disabled: true as const } } } : {}) };
    } catch (error) {
      this.logger.error(`assistant variables (${p.telnyx_conversation_channel})${convo}: failed after ${ms()}ms — ${(error as Error).message}`);
      return {};
    }
  }

  /**
   * A hang-up, checked and stored in the inbox: what process() then acts on, or null (a transfer leg's,
   * handled on its own; not a call of ours; unsigned; or a repeat of one already stored).
   */
  private async takeHangup(
    ccid: string,
    payload: any,
    body: any,
    delivery: ReturnType<TelnyxWebhookController['delivery']>,
  ): Promise<{ event: InboxEvent; taken: 'stored' | 'unstored' } | null> {
    const leg = await this.legs.findAgentLeg(ccid, payload?.client_state);
    if (leg) {
      void (async () => {
        if (await this.signedFor(leg.orgId, delivery, true)) await this.legs.onAgentLegEvent(leg, ccid, 'call.hangup', payload);
      })().catch((error) => this.logger.error(`voice call.hangup (transfer leg): ${(error as Error).message}`));
      return null;
    }
    const call = await this.leadCall(ccid, 'call.hangup', payload, delivery);
    if (!call) return null;
    const event: InboxEvent = { provider: PROVIDER, eventId: eventIdOf(body, `call.hangup:${ccid}`), eventType: 'call.hangup', orgId: call.orgId, payload };
    const taken = await this.inbox.accept(event);
    return taken === 'duplicate' ? null : { event, taken };
  }

  /** The lead call an event is about, once its signature checks out: the one on record, or one adopted from its own events. */
  private async leadCall(ccid: string, type: string, payload: any, delivery: ReturnType<TelnyxWebhookController['delivery']>): Promise<{ orgId: string; leadId: string } | null> {
    const call = await this.activity.callByProvider(ccid);
    if (call) return (await this.signedFor(call.orgId, delivery, true)) ? call : null;
    return this.adopt(ccid, type, payload, delivery);
  }

  /**
   * A call the call worker dialed whose record was never written: the server stopped between Telnyx
   * taking the dial and startCall. Its own events say who it is for (client_state, which only we set,
   * with `dial` on every call the worker places), so the record is made from them: the AI still joins
   * when the lead picks up, the hang-up is recorded, and the worker's next run of the job finds the
   * call on record and does not dial again. Only an event signed with the organization's key can do
   * this, and only for a lead of that organization. call.initiated is left alone: it can come before
   * the worker's own startCall, which then records the call as usual.
   */
  private async adopt(ccid: string, type: string, payload: any, delivery: ReturnType<TelnyxWebhookController['delivery']>): Promise<{ orgId: string; leadId: string } | null> {
    if (type === 'call.initiated') return null;
    const dial = dialOf(payload?.client_state);
    if (!dial || !(await this.signedFor(dial.orgId, delivery, false))) return null;
    const lead = await this.prisma.lead.findFirst({ where: { id: dial.leadId, orgId: dial.orgId }, select: { id: true } });
    if (!lead) return null;
    this.logger.warn(`call ${ccid} to lead ${dial.leadId} (job ${dial.dial}) was placed but not on record; recorded from its ${type} event`);
    await this.activity.startCall(dial.orgId, dial.leadId, ccid, callIntent(payload?.client_state));
    return this.activity.callByProvider(ccid);
  }

  /**
   * A lead's call ended. Its signature was checked when it came in; the sweep may run it again
   * (`retry`), and then what follows the hang-up runs again too: the run before may have saved the
   * end and stopped before the callback's follow-up.
   */
  private async onHangup(payload: any, retry = false): Promise<void> {
    const ccid: string = payload?.call_control_id;
    // First: agents still being rung for this lead are let go at once.
    await this.legs.onLeadHangup(ccid).catch((error) => this.logger.error(`transfer on hangup ${ccid}: ${(error as Error).message}`));
    // The same hang-up twice (Telnyx retrying) must not count a callback miss twice: only the run
    // that ended the call, or a sweep finishing one that stopped part-way, goes on.
    if (await this.activity.onCallHangup(ccid, payload, { retry })) await this.callbacks.onCallEnded(ccid);
  }

  /** A stored, already signed event, acted on (at delivery, or again by the inbox's sweep). */
  private async replay(event: InboxEvent): Promise<void> {
    const payload = event.payload as any;
    const retry = event.retry === true;
    if (event.eventType === 'call.hangup') return this.onHangup(payload, retry);
    if (event.eventType === 'message.received') return this.inbound.onMessageReceived(payload, { retry });
    if (event.eventType === 'message.finalized' && event.orgId) return this.inbound.onMessageFinalized(event.orgId, payload);
    throw new Error(`no handler for stored ${event.eventType}`);
  }

  private delivery(req: RawBodyRequest<Request>) {
    return {
      signature: req.header('telnyx-signature-ed25519'),
      timestamp: req.header('telnyx-timestamp'),
      rawBody: req.rawBody,
    };
  }

  /**
   * An event is acted on only when it carries a valid signature for the
   * account's saved public key. A key is required to connect, so this is the
   * normal path; `ours` covers an account connected before the key was asked
   * for, where an event that names something we created — a call we placed, a
   * text we sent — is still taken and everything else is dropped, so nobody
   * can post invented leads or texts at an unkeyed account.
   */
  private async signedFor(
    orgId: string,
    delivery: ReturnType<TelnyxWebhookController['delivery']>,
    ours: boolean | (() => Promise<boolean>) = false,
  ): Promise<boolean> {
    const c = await this.creds.getCreds(orgId).catch(() => null);
    if (c?.publicKey) {
      const ok = verifyTelnyxSignature({ publicKey: c.publicKey, ...delivery });
      if (!ok) this.logger.warn(`Telnyx event for org ${orgId} failed signature verification — ignored`);
      return ok;
    }
    if (typeof ours === 'function' ? await ours() : ours) return true;
    this.logger.warn(`Unsigned Telnyx event for org ${orgId} ignored — save that account's Telnyx public key`);
    return false;
  }

  /** A delivery receipt for a text we sent: the one messaging event we can place without a signature. */
  private async weSent(providerMessageId: unknown): Promise<boolean> {
    if (typeof providerMessageId !== 'string' || !providerMessageId) return false;
    const sent = await this.prisma.message.findFirst({ where: { providerMessageId, direction: 'outbound' }, select: { id: true } });
    return sent !== null;
  }
}

const PROVIDER = 'telnyx';

/** Telnyx's own id for the event (the same on a retry), or a stand-in made from what it is about. */
function eventIdOf(body: any, fallback: string): string {
  const id = body?.data?.id;
  return typeof id === 'string' && id ? id : fallback;
}
