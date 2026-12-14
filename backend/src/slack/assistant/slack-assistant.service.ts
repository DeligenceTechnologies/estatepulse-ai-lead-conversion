import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import type { IntegrationConnection } from '@prisma/client';
import type { Queue } from 'bullmq';
import { PrismaService } from '@/common/prisma/prisma.service';
import { RedisService } from '@/common/service/redis.service';
import { sha256Hex } from '@/common/utils/crypto';
import { SLACK_ASSISTANT_QUEUE, SlackAssistantJob } from '@/queue/queue.constants';
import { SlackQueue } from '@/queue/slack/slack.queue';
import { CONFIRM_ACTION_ID, REJECT_ACTION_ID } from './slack-format';
import { SlackLinkService } from './slack-link.service';
import type { SlackTurnJobData } from './slack-turn.worker';

/** An unlinked member who keeps writing in a DM gets the link offer once in this window. */
const OFFER_COOLDOWN_SECONDS = 10 * 60;
/** The assistant's own message limit (SendMessageDto). */
const MAX_TEXT = 4000;

export interface SlackDirectMessage {
  user: string;
  channel: string;
  text?: string;
  ts?: string;
  thread_ts?: string;
}

/** The parts of a block_actions payload used here (https://docs.slack.dev/reference/interaction-payloads/block_actions-payload). */
export interface SlackBlockActions {
  type?: string;
  team?: { id?: string };
  user?: { id?: string };
  channel?: { id?: string };
  message?: { ts?: string; thread_ts?: string; blocks?: Record<string, unknown>[] };
  actions?: { action_id?: string; value?: string }[];
}

/**
 * The assistant in a Slack DM. A linked member's message, or a click on an Approve/Cancel card,
 * is queued as a turn (SlackTurnWorker), so Slack is answered within its 3 seconds. A member who
 * is not linked yet gets a "Link your account" button instead; nothing they wrote reaches the
 * assistant until they are.
 */
@Injectable()
export class SlackAssistantService {
  private readonly logger = new Logger(SlackAssistantService.name);

  constructor(
    @InjectQueue(SLACK_ASSISTANT_QUEUE) private readonly turns: Queue<SlackTurnJobData>,
    private readonly links: SlackLinkService,
    private readonly alerts: SlackQueue,
    private readonly redis: RedisService,
    private readonly prisma: PrismaService,
  ) {}

  async onDirectMessage(row: IntegrationConnection, teamId: string, event: SlackDirectMessage): Promise<void> {
    const text = fromSlackText(event.text ?? '', botUserOf(row));
    if (!text) return;
    const userId = await this.links.userFor(row.orgId, teamId, event.user);
    if (!userId) return this.offerLink(row, teamId, event, false);
    await this.queueTurn(row, teamId, userId, event, text, { place: 'dm', threadTs: event.thread_ts });
  }

  /**
   * An @mention in a channel, with the office's "assistant in channels" switch on. The answer goes
   * in a thread under the message, for the channel to read, and each person in a thread has their
   * own chat with the assistant, as themselves.
   */
  async onMention(row: IntegrationConnection, teamId: string, event: SlackDirectMessage): Promise<void> {
    const text = fromSlackText(event.text ?? '', botUserOf(row));
    const root = event.thread_ts ?? event.ts;
    if (!root) return;
    const userId = await this.links.userFor(row.orgId, teamId, event.user);
    // Not under the mention itself: Slack hides an ephemeral message in a thread that has no replies yet.
    if (!userId) return this.offerLink(row, teamId, event, true);
    if (!text) return;
    await this.queueTurn(row, teamId, userId, event, text, { place: 'channel', threadTs: root });
  }

  private async queueTurn(
    row: IntegrationConnection,
    teamId: string,
    userId: string,
    event: SlackDirectMessage,
    text: string,
    where: { place: 'dm' | 'channel'; threadTs?: string },
  ): Promise<void> {
    await this.turns.add(
      SlackAssistantJob.Message,
      {
        orgId: row.orgId,
        connectionId: row.id,
        teamId,
        slackUserId: event.user,
        channel: event.channel,
        userId,
        text: text.slice(0, MAX_TEXT),
        ...(event.ts ? { messageTs: event.ts } : {}),
        ...(where.threadTs ? { threadTs: where.threadTs } : {}),
        ...(where.place === 'channel' ? { place: 'channel' as const } : {}),
      },
      { jobId: `slack-turn-${sha256Hex(`${teamId}:${event.channel}:${event.ts ?? Date.now()}`).slice(0, 40)}` },
    );
  }

  /**
   * An Approve or Cancel click. Only the person who asked decides: in a channel everyone sees the
   * card, so anyone else gets a private note and the card stays as it is.
   */
  async onBlockActions(row: IntegrationConnection, payload: SlackBlockActions): Promise<void> {
    const teamId = payload.team?.id;
    const slackUserId = payload.user?.id;
    const channel = payload.channel?.id;
    const click = payload.actions?.[0];
    if (!teamId || !slackUserId || !channel || !click?.value) return;
    const decision = click.action_id === CONFIRM_ACTION_ID ? 'confirm' : click.action_id === REJECT_ACTION_ID ? 'reject' : null;
    if (!decision) return;
    const actionId = click.value.slice(0, 64);
    const [userId, action] = await Promise.all([
      this.links.userFor(row.orgId, teamId, slackUserId),
      this.prisma.assistantAction.findFirst({ where: { id: actionId, orgId: row.orgId }, select: { userId: true } }),
    ]);
    if (!action) return;
    if (!userId || action.userId !== userId) {
      await this.alerts.enqueue({
        kind: 'not_yours',
        orgId: row.orgId,
        connectionId: row.id,
        to: { channel, ephemeralTo: slackUserId },
        text: 'Only the person who asked RealtyVA for this can approve or cancel it.',
      });
      return;
    }

    await this.turns.add(
      SlackAssistantJob.Decide,
      {
        orgId: row.orgId,
        connectionId: row.id,
        teamId,
        userId,
        slackUserId,
        channel,
        actionId,
        decision,
        // A card in a channel thread: what follows the click goes in the same thread.
        ...(payload.message?.thread_ts ? { threadTs: payload.message.thread_ts } : {}),
        ...(channel.startsWith('D') ? {} : { place: 'channel' as const }),
        cardTs: payload.message?.ts,
        cardBlocks: payload.message?.blocks,
      },
      // A double click is one decision.
      { jobId: `slack-decide-${sha256Hex(`${click.value}:${decision}`).slice(0, 40)}` },
    );
  }

  /**
   * In a channel the offer is private to the person (ephemeral): in the thread when they wrote in
   * one, otherwise in the channel. Slack shows an ephemeral thread message only in a thread that
   * already has replies.
   */
  private async offerLink(row: IntegrationConnection, teamId: string, event: SlackDirectMessage, inChannel: boolean): Promise<void> {
    // In a DM the last offer stays in the chat above, so one in a while is enough. In a channel it is
    // private and gone after a reload, so every mention gets one: silence there looks broken.
    if (!inChannel) {
      const fresh = await this.redis.client
        .set(`slack-link-offer:${teamId}:${event.user}`, '1', 'EX', OFFER_COOLDOWN_SECONDS, 'NX')
        .then((r) => r === 'OK')
        .catch(() => true);
      if (!fresh) return;
    }
    const url = await this.links.offer({ orgId: row.orgId, connectionId: row.id, teamId, slackUserId: event.user });
    const text = url
      ? 'Hi! To chat with me here, link your RealtyVA account first. It takes one click, and you need to be signed in to RealtyVA.'
      : 'Hi! To chat with me here, your RealtyVA account has to be linked first. Ask your RealtyVA admin.';
    await this.alerts.enqueue({
      kind: 'link_offer',
      orgId: row.orgId,
      connectionId: row.id,
      to: inChannel
        ? { channel: event.channel, ephemeralTo: event.user, ...(event.thread_ts ? { threadTs: event.thread_ts } : {}) }
        : { channel: event.channel },
      text,
      blocks: [
        { type: 'section', text: { type: 'mrkdwn', text } },
        ...(url
          ? [
              {
                type: 'actions',
                elements: [{ type: 'button', style: 'primary', text: { type: 'plain_text', text: 'Link my account' }, url, action_id: 'open_in_realtyva' }],
              },
              { type: 'context', elements: [{ type: 'mrkdwn', text: 'The link works for 30 minutes. If this Slack account uses a different email than RealtyVA, you’ll confirm it’s you with Slack.' }] },
            ]
          : []),
      ],
    });
  }
}

/** The bot's own Slack user id, kept on the connection at connect time. */
function botUserOf(row: IntegrationConnection): string | null {
  const meta = row.metadata as { botUserId?: unknown } | null;
  return typeof meta?.botUserId === 'string' ? meta.botUserId : null;
}

/**
 * Slack's message text as the person typed it: entities decoded, links as plain text, the bot's
 * own @mention dropped and anyone else's kept as "@someone" (their name is not looked up).
 */
export function fromSlackText(text: string, botUserId: string | null = null): string {
  return text
    .replace(/<(https?:[^|>]+)\|([^>]+)>/g, '$2 ($1)')
    .replace(/<(https?:[^>]+)>/g, '$1')
    .replace(/<mailto:[^|>]+\|([^>]+)>/g, '$1')
    .replace(/<@([A-Z0-9]+)(\|[^>]*)?>/g, (_m, id: string) => (id === botUserId ? '' : '@someone'))
    .replace(/<#[A-Z0-9]+\|([^>]*)>/g, '#$1')
    .replace(/<[#!][^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim();
}
