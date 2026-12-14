/**
 * Where a Slack post goes: a channel (or DM) by id, optionally only for one member there
 * (ephemeral, "Only visible to you") and inside a thread; or an agent's DM: the Slack account they
 * linked, else the member with their RealtyVA email.
 */
export type SlackTarget = { channel: string; ephemeralTo?: string; threadTs?: string } | { userId: string; email: string };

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
