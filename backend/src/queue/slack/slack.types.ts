/** Where a Slack alert goes: a channel the office picked, or an agent's DM (found by their email). */
export type SlackTarget = { channel: string } | { userId: string; email: string };

export interface SlackPostJobData {
  /** The alert kind, for logs. */
  kind: string;
  orgId: string;
  /** The office's Slack IntegrationConnection row; the post is dropped if it no longer works. */
  connectionId: string;
  to: SlackTarget;
  /** Plain text: the notification and the fallback where blocks do not show. */
  text: string;
  blocks?: Record<string, unknown>[];
}

export interface EnqueueSlackOptions {
  /** Same key, one post: a retried caller or a repeated event never posts twice. */
  dedupeKey?: string;
}
