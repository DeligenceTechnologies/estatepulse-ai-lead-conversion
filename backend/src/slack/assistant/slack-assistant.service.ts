import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import type { IntegrationConnection } from '@prisma/client';
import type { Queue } from 'bullmq';
import { RedisService } from '@/common/service/redis.service';
import { sha256Hex } from '@/common/utils/crypto';
import { SLACK_ASSISTANT_QUEUE, SlackAssistantJob } from '@/queue/queue.constants';
import { SlackQueue } from '@/queue/slack/slack.queue';
import { CONFIRM_ACTION_ID, REJECT_ACTION_ID } from './slack-format';
import { SlackLinkService } from './slack-link.service';
import type { SlackTurnJobData } from './slack-turn.worker';

/** An unlinked member who keeps writing gets the link offer once in this window. */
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
  message?: { ts?: string; blocks?: Record<string, unknown>[] };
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
  ) {}

  async onDirectMessage(row: IntegrationConnection, teamId: string, event: SlackDirectMessage): Promise<void> {
    const text = fromSlackText(event.text ?? '');
    if (!text) return;
    const base = { orgId: row.orgId, connectionId: row.id, teamId, slackUserId: event.user, channel: event.channel };
    const userId = await this.links.userFor(row.orgId, teamId, event.user);
    if (!userId) return this.offerLink(row, teamId, event);

    await this.turns.add(SlackAssistantJob.Message, { ...base, userId, text: text.slice(0, MAX_TEXT), ...(event.thread_ts ? { threadTs: event.thread_ts } : {}) }, {
      jobId: `slack-turn-${sha256Hex(`${teamId}:${event.channel}:${event.ts ?? Date.now()}`).slice(0, 40)}`,
    });
  }

  /** An Approve or Cancel click. Only the member linked to the user the card belongs to gets anywhere: decide() checks the owner. */
  async onBlockActions(row: IntegrationConnection, payload: SlackBlockActions): Promise<void> {
    const teamId = payload.team?.id;
    const slackUserId = payload.user?.id;
    const channel = payload.channel?.id;
    const click = payload.actions?.[0];
    if (!teamId || !slackUserId || !channel || !click?.value) return;
    const decision = click.action_id === CONFIRM_ACTION_ID ? 'confirm' : click.action_id === REJECT_ACTION_ID ? 'reject' : null;
    if (!decision) return;
    const userId = await this.links.userFor(row.orgId, teamId, slackUserId);
    if (!userId) return;

    await this.turns.add(
      SlackAssistantJob.Decide,
      {
        orgId: row.orgId,
        connectionId: row.id,
        teamId,
        userId,
        slackUserId,
        channel,
        actionId: click.value.slice(0, 64),
        decision,
        cardTs: payload.message?.ts,
        cardBlocks: payload.message?.blocks,
      },
      // A double click is one decision.
      { jobId: `slack-decide-${sha256Hex(`${click.value}:${decision}`).slice(0, 40)}` },
    );
  }

  private async offerLink(row: IntegrationConnection, teamId: string, event: SlackDirectMessage): Promise<void> {
    const fresh = await this.redis.client
      .set(`slack-link-offer:${teamId}:${event.user}`, '1', 'EX', OFFER_COOLDOWN_SECONDS, 'NX')
      .then((r) => r === 'OK')
      .catch(() => true);
    if (!fresh) return;
    const url = await this.links.offer({ orgId: row.orgId, connectionId: row.id, teamId, slackUserId: event.user });
    const text = url
      ? 'Hi! To chat with me here, link your RealtyVA account first. It takes one click, and you need to be signed in to RealtyVA.'
      : 'Hi! To chat with me here, your RealtyVA account has to be linked first. Ask your RealtyVA admin.';
    await this.alerts.enqueue({
      kind: 'link_offer',
      orgId: row.orgId,
      connectionId: row.id,
      to: { channel: event.channel },
      text,
      blocks: [
        { type: 'section', text: { type: 'mrkdwn', text } },
        ...(url
          ? [
              {
                type: 'actions',
                elements: [{ type: 'button', style: 'primary', text: { type: 'plain_text', text: 'Link my account' }, url, action_id: 'open_in_realtyva' }],
              },
              { type: 'context', elements: [{ type: 'mrkdwn', text: 'The link works for 30 minutes, and only for the RealtyVA user with the same email as this Slack account.' }] },
            ]
          : []),
      ],
    });
  }
}

/** Slack's message text as the person typed it: entities decoded, links and mentions as plain text. */
export function fromSlackText(text: string): string {
  return text
    .replace(/<(https?:[^|>]+)\|([^>]+)>/g, '$2 ($1)')
    .replace(/<(https?:[^>]+)>/g, '$1')
    .replace(/<mailto:[^|>]+\|([^>]+)>/g, '$1')
    .replace(/<[@#!][^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim();
}
