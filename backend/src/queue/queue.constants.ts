export const EMAIL_QUEUE = 'email';

export const EmailJob = {
  Send: 'send',
} as const;

export const CALL_QUEUE = 'call';

export const CallJob = {
  Dial: 'dial',
} as const;

export const TEXT_QUEUE = 'text';

export const TextJob = {
  /** A text the lead asked for at a set time ("message me in 10 minutes"). */
  TextBack: 'text-back',
} as const;

export const INTEGRATION_SYNC_QUEUE = 'integration-sync';

export const IntegrationSyncJob = {
  /** Reads one connection's records from the provider and imports them as leads. */
  Sync: 'sync',
  /** Writes one linked record's lead changes back to the provider (two-way sync). */
  Push: 'push',
  /** Sends one connection's new and changed leads to the table the owner picked ("Send leads"). */
  Mirror: 'mirror',
} as const;

export const SLACK_QUEUE = 'slack';

export const SlackJob = {
  /** One alert posted to a Slack channel, or to an agent as a direct message. */
  Post: 'post',
} as const;

export const SLACK_ASSISTANT_QUEUE = 'slack-assistant';

export const SlackAssistantJob = {
  /** A direct message to the bot from a linked agent: one assistant turn, answered in the DM. */
  Message: 'message',
  /** An Approve or Cancel click on a card the assistant posted in Slack. */
  Decide: 'decide',
} as const;
