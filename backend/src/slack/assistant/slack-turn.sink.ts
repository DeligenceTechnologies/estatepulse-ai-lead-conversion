import { Logger } from '@nestjs/common';
import type { AssistantEvent } from '@/assistant/assistant-orchestrator.service';
import type { RefLink } from '@/assistant/assistant-ref.service';
import type { ActionView } from '@/assistant/assistant-thread.service';
import type { EventSink } from '@/assistant/event-stream';
import { esc } from '../alerts/slack-messages';
import { actionCardBlocks, answerBlocks, context, section, toMrkdwn } from './slack-format';

/** Progress (the "is thinking" status line) changes at most this often. */
const PROGRESS_EVERY_MS = 2_500;
const FALLBACK_TEXT_LIMIT = 300;

/** Where the sink writes: the thread's "is thinking" status, and the one reply at the end. */
export interface SlackTurnOutput {
  progress: (label: string) => Promise<void>;
  deliver: (text: string, blocks: Record<string, unknown>[]) => Promise<void>;
}

/**
 * An assistant turn's events, collected into one Slack reply: while it runs, the thread's status
 * says what the assistant is doing (now and then); at the end one message carries the answer, the
 * leads it names as links, and an Approve/Cancel card for each change it proposes. The turn itself
 * is unchanged: it runs exactly as for the app.
 */
export class SlackTurnSink implements EventSink {
  private readonly logger = new Logger(SlackTurnSink.name);
  private readonly segments: string[] = [];
  private current = '';
  private readonly refs: Record<string, RefLink> = {};
  private readonly actions = new Map<string, ActionView>();
  private readonly errors: string[] = [];
  private lastProgress = 0;
  private chain: Promise<void> = Promise.resolve();
  threadId: string | null = null;

  constructor(
    private readonly output: SlackTurnOutput,
    private readonly appUrl: string | undefined,
    threadId: string | null,
  ) {
    this.threadId = threadId;
  }

  send = (event: AssistantEvent): void => {
    switch (event.type) {
      case 'thread':
        this.threadId = event.threadId;
        return;
      case 'text':
        this.current += event.text;
        return;
      case 'tool.started':
        this.closeSegment();
        this.progress(event.label);
        return;
      case 'action':
        this.actions.set(event.action.id, event.action);
        return;
      case 'refs':
        Object.assign(this.refs, event.refs);
        return;
      case 'error':
        this.errors.push(event.message);
        return;
      default:
        return;
    }
  };

  /** The latest status the turn reported for an action, if it reported one. */
  statusOf(actionId: string): ActionView['status'] | null {
    return this.actions.get(actionId)?.status ?? null;
  }

  /** A failure before the turn could start (limits, budget, a full chat), shown in place of an answer. */
  fail(message: string): void {
    this.errors.push(message);
  }

  /** Writes the final message. Waits for any progress update still on its way, so it is never overwritten. */
  async finish(): Promise<void> {
    this.closeSegment();
    const answer = toMrkdwn(this.segments.join('\n\n'), this.refs, this.appUrl);
    const blocks: Record<string, unknown>[] = answer ? answerBlocks(answer) : [];
    const chatUrl = this.appUrl && this.threadId ? `${this.appUrl}/assistant?chat=${encodeURIComponent(this.threadId)}` : undefined;

    for (const action of this.actions.values()) {
      if (action.status === 'proposed') blocks.push({ type: 'divider' }, ...actionCardBlocks(action, chatUrl));
      else if (action.status === 'executed') blocks.push(context(`✅ ${esc(action.title)}`));
      else if (action.status === 'failed') blocks.push(context(`⚠️ ${esc(action.title)}: ${esc(action.error ?? 'it did not go through')}`));
    }
    for (const error of this.errors) blocks.push(section(`⚠️ ${esc(error)}`));
    if (!blocks.length) blocks.push(section('Done.'));

    const plain = this.segments.join(' ').replace(/\s+/g, ' ').trim() || this.errors[0] || 'RealtyVA answered';
    const text = plain.length > FALLBACK_TEXT_LIMIT ? `${plain.slice(0, FALLBACK_TEXT_LIMIT - 1)}…` : plain;
    await this.chain;
    await this.output.deliver(text, blocks);
  }

  private closeSegment(): void {
    if (this.current.trim()) this.segments.push(this.current.trim());
    this.current = '';
  }

  /** At most one progress update every PROGRESS_EVERY_MS, in order, never failing the turn. */
  private progress(label: string): void {
    const now = Date.now();
    if (now - this.lastProgress < PROGRESS_EVERY_MS) return;
    this.lastProgress = now;
    this.chain = this.chain
      .then(() => this.output.progress(label))
      .catch((error) => this.logger.debug(`progress update skipped: ${(error as Error).message}`));
  }
}
