/**
 * The alerts RealtyVA can post to Slack, and how an office's choice is stored
 * on its Slack connection (`settings.alerts`). The setup screen lists this
 * catalog from the server (resource kind "alerts"), so labels live here only.
 */
export const SLACK_ALERTS = [
  {
    kind: 'lead_replied',
    label: 'A lead replied by text',
    description: 'The AI is off for the lead, so a person has to answer. The agent’s DM includes the text.',
    dm: true,
  },
  {
    kind: 'lead_assigned',
    label: 'A lead was assigned',
    description: 'The agent gets a DM when a lead is assigned to them.',
    dm: true,
  },
  {
    kind: 'lead_hot',
    label: 'A lead turned hot',
    description: 'A call qualified the lead as hot.',
    dm: true,
  },
  {
    kind: 'meeting_booked',
    label: 'A meeting was booked',
    description: 'The lead booked a meeting, on a call or through your calendar link.',
    dm: true,
  },
  {
    kind: 'meeting_canceled',
    label: 'A meeting was canceled',
    description: 'The lead’s meeting was canceled and the lead went back to follow-up.',
    dm: true,
  },
  {
    kind: 'transfer_missed',
    label: 'Nobody took a live transfer',
    description: 'A lead asked for an agent on a call and no agent picked up.',
    dm: true,
  },
  {
    kind: 'connection_broken',
    label: 'A connection stopped working',
    description: 'Your calendar or phone account needs to be reconnected.',
    dm: false,
  },
  {
    kind: 'daily_summary',
    label: 'Daily summary',
    description: 'The day’s numbers at your daily summary time. Independent of the summary email.',
    dm: false,
  },
] as const;

export type SlackAlertKind = (typeof SLACK_ALERTS)[number]['kind'];

export const SLACK_ALERT_KINDS: readonly SlackAlertKind[] = SLACK_ALERTS.map((a) => a.kind);

/** Alerts that can also go to the agent the lead belongs to, as a direct message. */
export const SLACK_DM_ALERT_KINDS: ReadonlySet<SlackAlertKind> = new Set(SLACK_ALERTS.filter((a) => a.dm).map((a) => a.kind));

export interface SlackChannelRef {
  id: string;
  /** Kept for the summary line; Slack's id is what the post uses. */
  name: string;
}

export interface SlackAlertSettings {
  /** False until the owner saved the alerts screen once. */
  saved: boolean;
  channels: Partial<Record<SlackAlertKind, SlackChannelRef>>;
  /** Agents get their own alerts as a direct message from the bot. */
  dmAgents: boolean;
}

const CHANNEL_ID = /^[CG][A-Z0-9]{1,30}$/;

export function isSlackChannelId(value: unknown): value is string {
  return typeof value === 'string' && CHANNEL_ID.test(value);
}

/** Reads `settings.alerts` defensively: anything malformed counts as not chosen. */
export function readAlertSettings(settings: unknown): SlackAlertSettings {
  const alerts = isObject(settings) && isObject(settings.alerts) ? settings.alerts : null;
  if (!alerts) return { saved: false, channels: {}, dmAgents: true };

  const channels: SlackAlertSettings['channels'] = {};
  const stored = isObject(alerts.channels) ? alerts.channels : {};
  for (const kind of SLACK_ALERT_KINDS) {
    const ref = stored[kind];
    if (isObject(ref) && isSlackChannelId(ref.id)) {
      channels[kind] = { id: ref.id, name: typeof ref.name === 'string' ? ref.name.slice(0, 80) : ref.id };
    }
  }
  return { saved: true, channels, dmAgents: alerts.dmAgents !== false };
}

/** "3 alerts in #leads, #ops · agent DMs on", for the connection row. */
export function describeAlertSettings(s: SlackAlertSettings): string {
  const chosen = Object.values(s.channels);
  const names = [...new Set(chosen.map((c) => `#${c.name}`))];
  const where = chosen.length ? `${chosen.length} alert${chosen.length === 1 ? '' : 's'} in ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` +${names.length - 3}` : ''}` : 'No channel alerts';
  return `${where} · agent DMs ${s.dmAgents ? 'on' : 'off'}`;
}

function isObject(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Whether the assistant answers @mentions in channels (in a thread, for everyone in the channel
 * to read). Off by default; an admin turns it on from the Slack card, accepting that answers are
 * visible to the whole channel. Stored as `settings.channelAssistant = { on, by, at }`.
 */
export function channelAssistantOn(settings: unknown): boolean {
  return isObject(settings) && isObject(settings.channelAssistant) && settings.channelAssistant.on === true;
}
