import { describe, expect, it } from 'vitest';
import type { SlackPostJobData } from '@/queue/slack/slack.types';
import { SlackAlerts } from './slack-alerts.service';
import { dailySummaryMessages, esc, leadRepliedMessages } from './slack-messages';

const ORG = 'org-1';
const LEAD = 'lead-1';
const AGENT = 'agent-1';

/** Lets the fire-and-forget work finish. */
const flush = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

type Alerts = { channels?: Record<string, { id: string; name: string }>; dmAgents?: boolean };

const setup = (opts: { slack?: Alerts | null | 'unsaved'; lead?: Record<string, unknown>; agents?: { id: string; email: string }[] } = {}) => {
  const jobs: { data: SlackPostJobData; dedupeKey?: string }[] = [];
  const slack = opts.slack === undefined ? { channels: { lead_replied: { id: 'CLEADS', name: 'leads' } }, dmAgents: true } : opts.slack;
  const lead = {
    firstName: 'Jane',
    lastName: 'Doe',
    assignedToId: AGENT,
    takenOverById: null,
    aiSummary: 'Wants a 3 bed in Austin, budget 600k',
    leadSource: { name: 'Zillow' },
    ...opts.lead,
  };
  const agents = opts.agents ?? [{ id: AGENT, email: 'agent@office.com' }];
  const prisma = {
    integrationConnection: {
      findFirst: async () => (slack === null ? null : { id: 'conn-1', settings: slack === 'unsaved' ? {} : { alerts: slack } }),
      findMany: async () => (slack === null || slack === 'unsaved' ? [] : [{ orgId: ORG, settings: { alerts: slack } }]),
    },
    lead: { findFirst: async () => lead },
    user: {
      findFirst: async ({ where }: any) => ({ firstName: where.id === AGENT ? 'Alex' : 'Sam', lastName: 'Smith' }),
      findMany: async ({ where }: any) => agents.filter((a) => where.id.in.includes(a.id)),
    },
    calendarMeeting: { findFirst: async () => null },
    organizationSetting: { findUnique: async () => ({ timezone: 'America/New_York' }) },
  };
  const queue = { enqueue: async (data: SlackPostJobData, o: { dedupeKey?: string } = {}) => (jobs.push({ data, dedupeKey: o.dedupeKey }), 'job') };
  const alerts = new SlackAlerts(prisma as any, queue as any, { get: () => 'https://app.example.com/' } as any);
  return { alerts, jobs };
};

describe('SlackAlerts', () => {
  it('posts a reply alert to the picked channel and DMs the lead’s agent with the text', async () => {
    const { alerts, jobs } = setup();
    alerts.leadReplied(ORG, LEAD, 'Can we see it Saturday?', new Date('2026-12-04T10:00:00Z'));
    await flush();
    expect(jobs.map((j) => j.data.to)).toEqual([{ channel: 'CLEADS' }, { userId: AGENT, email: 'agent@office.com' }]);
    const [channel, dm] = jobs.map((j) => j.data);
    expect(channel).toMatchObject({ kind: 'lead_replied', orgId: ORG, connectionId: 'conn-1' });
    // The channel never sees what the lead wrote; the agent does.
    expect(channel.text).not.toContain('Saturday');
    expect(dm.text).toContain('>Can we see it Saturday?');
    expect(JSON.stringify(channel.blocks)).toContain('https://app.example.com/leads?lead=lead-1');
    expect(jobs[0].dedupeKey).toMatch(/^lead_replied:lead-1:\d+:channel$/);
  });

  it('sends nothing for an office without Slack, or one that never saved its alerts and has DMs on by default', async () => {
    const none = setup({ slack: null });
    none.alerts.leadReplied(ORG, LEAD, 'hi');
    await flush();
    expect(none.jobs).toHaveLength(0);

    // Not saved yet: no channel, but agent DMs are on by default.
    const fresh = setup({ slack: 'unsaved' });
    fresh.alerts.leadReplied(ORG, LEAD, 'hi');
    await flush();
    expect(fresh.jobs.map((j) => j.data.to)).toEqual([{ userId: AGENT, email: 'agent@office.com' }]);
  });

  it('skips agent DMs when the office turned them off, and an alert with no channel at all', async () => {
    const { alerts, jobs } = setup({ slack: { channels: {}, dmAgents: false } });
    alerts.leadHot(ORG, LEAD);
    alerts.connectionBroken({ orgId: ORG, connectionId: 'cal-1', providerLabel: 'Google Calendar', impact: 'x', reconnectPath: '/settings', brokenAt: new Date() });
    await flush();
    expect(jobs).toHaveLength(0);
  });

  it('never DMs an agent about a lead they assigned to themselves', async () => {
    const { alerts, jobs } = setup({ slack: { channels: { lead_assigned: { id: 'CLEADS', name: 'leads' } }, dmAgents: true } });
    alerts.leadAssigned({ orgId: ORG, leadId: LEAD, agentId: AGENT, actorId: AGENT, assignedAt: new Date() });
    await flush();
    expect(jobs.map((j) => j.data.to)).toEqual([{ channel: 'CLEADS' }]);
    expect(jobs[0].data.text).toContain('was assigned to Alex Smith.');

    const other = setup({ slack: { channels: {}, dmAgents: true } });
    other.alerts.leadAssigned({ orgId: ORG, leadId: LEAD, agentId: AGENT, actorId: 'manager-1', assignedAt: new Date(5) });
    await flush();
    expect(other.jobs.map((j) => j.data.to)).toEqual([{ userId: AGENT, email: 'agent@office.com' }]);
    expect(other.jobs[0].data.text).toContain('assigned to you by Sam Smith');
    expect(other.jobs[0].dedupeKey).toBe(`lead_assigned:${LEAD}:${AGENT}:5:dm:${AGENT}`);
  });

  it('tells only the agent who took over a chat that the lead texted, never a channel', async () => {
    const { alerts, jobs } = setup({ lead: { takenOverById: 'agent-2' }, agents: [{ id: 'agent-2', email: 'two@office.com' }] });
    alerts.agentChatReply(ORG, LEAD, 'Thanks!');
    await flush();
    expect(jobs.map((j) => j.data.to)).toEqual([{ userId: 'agent-2', email: 'two@office.com' }]);
  });

  it('posts the daily summary only to an office that picked a channel for it', async () => {
    const stats = {
      leads: { total: 4, hot: 1, topSources: [{ name: 'Zillow', count: 3 }] },
      calls: { total: 9, connected: 5, noAnswer: 3, failed: 1, talkSeconds: 600 },
      texts: { sent: 12, replies: 4 },
      meetings: { booked: 2, canceled: 0, tomorrow: 1 },
      attention: { needsReview: 0, unassigned: 1 },
    };
    const input = { date: '2026-12-04', dayLabel: 'Fri, Dec 4, 2026', coverage: 'the whole day', stats };
    expect(await setup().alerts.dailySummary(ORG, input)).toBe(false);

    const { alerts, jobs } = setup({ slack: { channels: { daily_summary: { id: 'COPS', name: 'ops' } }, dmAgents: true } });
    expect([...(await alerts.dailySummaryOrgs([ORG]))]).toEqual([ORG]);
    expect(await alerts.dailySummary(ORG, input)).toBe(true);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].data.to).toEqual({ channel: 'COPS' });
    expect(jobs[0].data.text).toContain('New leads: 4, 1 hot');
    expect(jobs[0].dedupeKey).toBe(`daily_summary:${ORG}:2026-12-04:channel`);
  });
});

describe('Slack alert text', () => {
  it('escapes what came from a lead, so a name cannot ping the channel', () => {
    expect(esc('<!channel> & <@U1>')).toBe('&lt;!channel&gt; &amp; &lt;@U1&gt;');
    const { channel, dm } = leadRepliedMessages({ name: '<!here> Bob' }, 'see <!channel>\nsecond line');
    expect(channel!.text).not.toContain('<!here>');
    expect(dm!.text).toContain('>see &lt;!channel&gt;\n>second line');
  });

  it('has no button when the app address is unknown', () => {
    const { channel } = leadRepliedMessages({ name: 'Bob' }, 'hi');
    expect(channel!.blocks).toHaveLength(1);
    const summary = dailySummaryMessages({
      dayLabel: 'Fri',
      coverage: 'the whole day',
      stats: {
        leads: { total: 0, hot: 0, topSources: [] },
        calls: { total: 0, connected: 0, noAnswer: 0, failed: 0, talkSeconds: 0 },
        texts: { sent: 0, replies: 0 },
        meetings: { booked: 0, canceled: 0, tomorrow: 0 },
        attention: { needsReview: 0, unassigned: 0 },
      },
    });
    expect(summary.channel!.blocks).toHaveLength(1);
    expect(summary.dm).toBeUndefined();
  });
});
