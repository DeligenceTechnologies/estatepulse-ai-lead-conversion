import type { DailySummaryStats } from '@/daily-summary/daily-summary.stats';

/**
 * The text of each Slack alert. Channel versions carry no contact details or
 * message text: a channel can include people who should not see them. The
 * agent's own DM may quote what the lead wrote. Anything that came from a lead
 * or a form is escaped, so a name like "<!channel>" can never ping anyone.
 */
export interface SlackMessage {
  /** mrkdwn; also the notification text and the fallback where blocks do not show. */
  text: string;
  blocks?: Record<string, unknown>[];
}

export interface AlertMessages {
  channel?: SlackMessage;
  dm?: SlackMessage;
}

const QUOTE_LIMIT = 500;
const SUMMARY_LIMIT = 400;

/** Slack's three control characters in mrkdwn. */
export function esc(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function bold(value: string): string {
  return `*${esc(value).replace(/\*/g, '∗')}*`;
}

function clip(value: string, limit: number): string {
  const flat = value.trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1).trimEnd()}…` : flat;
}

/** A Slack quote block of the lead's words. */
function quote(value: string): string {
  return clip(value, QUOTE_LIMIT)
    .split(/\r?\n/)
    .map((line) => `>${esc(line)}`)
    .join('\n');
}

function message(text: string, button?: { label: string; url?: string }): SlackMessage {
  const blocks: Record<string, unknown>[] = [{ type: 'section', text: { type: 'mrkdwn', text } }];
  if (button?.url) {
    blocks.push({
      type: 'actions',
      elements: [{ type: 'button', text: { type: 'plain_text', text: button.label }, url: button.url, action_id: 'open_in_realtyva' }],
    });
  }
  return { text, blocks };
}

const openLead = (url?: string) => ({ label: 'Open lead', url });

export interface LeadRef {
  name: string;
  source?: string | null;
  url?: string;
}

const from = (lead: LeadRef) => (lead.source ? ` from ${esc(lead.source)}` : '');

export function leadRepliedMessages(lead: LeadRef, text: string): AlertMessages {
  return {
    channel: message(`💬 ${bold(lead.name)} replied by text and needs a person to answer.`, openLead(lead.url)),
    dm: message(`💬 ${bold(lead.name)} replied by text:\n${quote(text)}`, openLead(lead.url)),
  };
}

/** A lead whose chat an agent took over texted again: only that agent hears about it. */
export function agentChatMessages(lead: LeadRef, text: string): AlertMessages {
  return { dm: message(`💬 ${bold(lead.name)} texted in the chat you took over:\n${quote(text)}`, openLead(lead.url)) };
}

export function leadAssignedMessages(lead: LeadRef, agentName: string, byName: string | null): AlertMessages {
  const by = byName ? ` by ${esc(byName)}` : '';
  return {
    channel: message(`📥 ${bold(lead.name)}${from(lead)} was assigned to ${esc(agentName)}${by}.`, openLead(lead.url)),
    dm: message(`📥 ${bold(lead.name)}${from(lead)} was assigned to you${by}.`, openLead(lead.url)),
  };
}

export function leadHotMessages(lead: LeadRef, summary: string | null): AlertMessages {
  const note = summary?.trim() ? `\n${esc(clip(summary, SUMMARY_LIMIT))}` : '';
  return {
    channel: message(`🔥 ${bold(lead.name)}${from(lead)} is a hot lead.`, openLead(lead.url)),
    dm: message(`🔥 ${bold(lead.name)}${from(lead)} is a hot lead.${note}`, openLead(lead.url)),
  };
}

export function meetingBookedMessages(lead: LeadRef, when: string | null, host: string | null): AlertMessages {
  const at = when ? ` for ${bold(when)}` : '';
  const withHost = host ? ` with ${esc(host)}` : '';
  const text = `📅 ${bold(lead.name)} booked a meeting${at}${withHost}.`;
  return { channel: message(text, openLead(lead.url)), dm: message(text, openLead(lead.url)) };
}

export function meetingCanceledMessages(lead: LeadRef): AlertMessages {
  const text = `❌ ${bold(lead.name)}’s meeting was canceled. The lead is back in follow-up.`;
  return { channel: message(text, openLead(lead.url)), dm: message(text, openLead(lead.url)) };
}

export function transferMissedMessages(lead: LeadRef): AlertMessages {
  const text = `📞 ${bold(lead.name)} asked for an agent on a call, and nobody picked up. The AI took the call back. Call the lead soon.`;
  return { channel: message(text, openLead(lead.url)), dm: message(text, openLead(lead.url)) };
}

export function connectionBrokenMessages(provider: string, account: string | null, impact: string, reconnectUrl?: string): AlertMessages {
  const which = account ? ` (${esc(account)})` : '';
  return { channel: message(`⚠️ ${bold(provider)}${which} stopped working. ${esc(impact)}`, { label: 'Reconnect', url: reconnectUrl }) };
}

export function dailySummaryMessages(input: { dayLabel: string; coverage: string; stats: DailySummaryStats; dashboardUrl?: string }): AlertMessages {
  const { leads, calls, texts, meetings, attention } = input.stats;
  const lines = [
    `📊 ${bold(`Daily summary, ${input.dayLabel}`)} (${esc(input.coverage)})`,
    `• New leads: ${leads.total}${leads.hot ? `, ${leads.hot} hot` : ''}`,
    `• Calls: ${calls.total}, ${calls.connected} connected`,
    `• Texts: ${texts.sent} sent, ${texts.replies} replies`,
    `• Meetings: ${meetings.booked} booked, ${meetings.canceled} canceled, ${meetings.tomorrow} tomorrow`,
  ];
  if (leads.topSources.length) lines.push(`• Top sources: ${leads.topSources.slice(0, 3).map((s) => `${esc(s.name)} (${s.count})`).join(', ')}`);
  if (attention.needsReview || attention.unassigned) {
    lines.push(`• Needs attention: ${attention.needsReview} to review, ${attention.unassigned} unassigned`);
  }
  return { channel: message(lines.join('\n'), { label: 'Open dashboard', url: input.dashboardUrl }) };
}
