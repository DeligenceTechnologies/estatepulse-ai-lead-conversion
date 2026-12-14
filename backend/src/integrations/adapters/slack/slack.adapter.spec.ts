import { describe, expect, it } from 'vitest';
import { NangoError } from '../../nango/nango.service';
import { ConnectionRefused, type AdapterContext } from '../adapter.interface';
import { SLACK_BOT_SCOPES, SlackAdapter } from './slack.adapter';

const ORG = 'org-1';
const NANGO_CONN = 'nango-conn-1';
const TEAM = 'T0123ABC';

type Row = { orgId: string; externalAccountId: string | null; accountName: string | null };

/** A Prisma stand-in that records the query and answers with `rows`. */
const prismaWith = (rows: Row[]) => {
  const calls: unknown[] = [];
  return {
    calls,
    prisma: { integrationConnection: { findMany: async (args: unknown) => (calls.push(args), rows) } } as any,
  };
};

/** A connection whose Slack answers auth.test with `answer` (or throws it). */
const ctx = (answer: unknown): AdapterContext => ({
  connectionId: 'new',
  orgId: ORG,
  settings: {},
  actorId: 'user-1',
  client: {
    providerConfigKey: 'slack',
    nangoConnectionId: NANGO_CONN,
    get: async (endpoint: string) => {
      expect(endpoint).toBe('/auth.test');
      if (answer instanceof Error) throw answer;
      return answer;
    },
  } as any,
});

const AUTH_OK = { ok: true, team: 'Sunny Realty', team_id: TEAM, url: 'https://sunny.slack.com/', user_id: 'UBOT', bot_id: 'BBOT' };

const refusal = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ConnectionRefused) return error.code;
    throw error;
  }
  throw new Error('expected a refusal');
};

describe('SlackAdapter.identify', () => {
  it('names the workspace and keeps its team id for routing events', async () => {
    const { prisma, calls } = prismaWith([]);
    const identity = await new SlackAdapter(prisma).identify(ctx(AUTH_OK));
    expect(identity).toEqual({
      accountName: 'Sunny Realty',
      accountEmail: null,
      externalAccountId: TEAM,
      metadata: { teamId: TEAM, teamUrl: 'https://sunny.slack.com/', botUserId: 'UBOT', botId: 'BBOT' },
    });
    // Its own Nango connection (a reconnect) and closed rows never count against it.
    expect(calls[0]).toMatchObject({
      where: { provider: 'slack', status: { not: 'disconnected' }, nangoConnectionId: { not: NANGO_CONN }, OR: [{ externalAccountId: TEAM }, { orgId: ORG }] },
    });
  });

  it('refuses a workspace another office already connected', async () => {
    const { prisma } = prismaWith([{ orgId: 'org-2', externalAccountId: TEAM, accountName: 'Sunny Realty' }]);
    expect(await refusal(new SlackAdapter(prisma).identify(ctx(AUTH_OK)))).toBe('SLACK_WORKSPACE_IN_USE');
  });

  it('refuses connecting the same workspace twice in one office', async () => {
    const { prisma } = prismaWith([{ orgId: ORG, externalAccountId: TEAM, accountName: 'Sunny Realty' }]);
    expect(await refusal(new SlackAdapter(prisma).identify(ctx(AUTH_OK)))).toBe('SLACK_WORKSPACE_ALREADY_CONNECTED');
  });

  it('refuses a second workspace for an office that has one', async () => {
    const { prisma } = prismaWith([{ orgId: ORG, externalAccountId: 'T_OTHER', accountName: 'Old Team' }]);
    const adapter = new SlackAdapter(prisma);
    await expect(adapter.identify(ctx(AUTH_OK))).rejects.toThrow('(Old Team)');
    expect(await refusal(adapter.identify(ctx(AUTH_OK)))).toBe('SLACK_ONE_WORKSPACE');
  });

  it('refuses an Enterprise Grid org-wide install', async () => {
    const { prisma } = prismaWith([]);
    const answer = { ok: true, team: null, team_id: null, is_enterprise_install: true };
    expect(await refusal(new SlackAdapter(prisma).identify(ctx(answer)))).toBe('SLACK_ENTERPRISE_UNSUPPORTED');
  });

  it('reports a revoked token as reauth, which the connect flow turns into "try again"', async () => {
    const { prisma } = prismaWith([]);
    const error = await new SlackAdapter(prisma).identify(ctx({ ok: false, error: 'invalid_auth' })).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NangoError);
    expect((error as NangoError).kind).toBe('REAUTH');
  });

  it('refuses rather than link a workspace it could not read (no team id = no events)', async () => {
    const { prisma } = prismaWith([]);
    expect(await refusal(new SlackAdapter(prisma).identify(ctx(new Error('socket hang up'))))).toBe('SLACK_UNREACHABLE');
    expect(await refusal(new SlackAdapter(prisma).identify(ctx({ ok: false, error: 'fatal_error' })))).toBe('SLACK_UNREACHABLE');
  });
});

describe('SlackAdapter scopes', () => {
  it('asks for exactly the bot scopes in the dev app manifest', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const manifest = readFileSync(resolve(__dirname, '../../../../../docs/slack/slack-app-manifest.dev.yaml'), 'utf8');
    const list = (key: string) => {
      const block = manifest.split(`    ${key}:\n`)[1].split(/\n(?! {6}- )/)[0];
      return [...block.matchAll(/^\s+- ([a-z_:.]+)/gm)].map((m) => m[1]);
    };
    expect(list('bot')).toEqual([...SLACK_BOT_SCOPES]);
    // Sign in with Slack's user scopes, for members linking their own account: never in the bot install.
    expect(list('user')).toEqual(['openid', 'email', 'profile']);
    expect(SLACK_BOT_SCOPES.some((s) => ['openid', 'email', 'profile'].includes(s))).toBe(false);
  });
});

describe('SlackAdapter alerts setup', () => {
  /** A connection whose Slack lists `pages` of channels for conversations.list. */
  const listing = (pages: { id: string; name: string; is_private?: boolean; is_member?: boolean; is_archived?: boolean }[][]): AdapterContext => ({
    connectionId: 'conn-1',
    orgId: ORG,
    settings: {},
    actorId: 'user-1',
    client: {
      providerConfigKey: 'slack',
      nangoConnectionId: NANGO_CONN,
      get: async (endpoint: string, params: Record<string, string>) => {
        expect(endpoint).toBe('/conversations.list');
        const page = params.cursor ? Number(params.cursor) : 0;
        return { ok: true, channels: pages[page], response_metadata: { next_cursor: pages[page + 1] ? String(page + 1) : '' } };
      },
    } as any,
  });
  const adapter = () => new SlackAdapter(prismaWith([]).prisma);

  it('asks the owner to pick channels until the alerts were saved once', () => {
    const setup = adapter().setup;
    expect(setup.state({})).toEqual({ complete: false, missing: expect.stringContaining('Slack channels'), summary: null });
    const saved = { alerts: { channels: { lead_hot: { id: 'C1', name: 'leads' }, daily_summary: { id: 'C2', name: 'ops' } }, dmAgents: false } };
    expect(setup.state(saved)).toEqual({ complete: true, missing: null, summary: '2 alerts in #leads, #ops · agent DMs off' });
  });

  it('lists the channels the bot can post to: public ones, and private ones it was invited to', async () => {
    const ctx = listing([
      [
        { id: 'C2', name: 'sales' },
        { id: 'G1', name: 'managers', is_private: true, is_member: true },
      ],
      [
        { id: 'G2', name: 'secret', is_private: true, is_member: false },
        { id: 'C3', name: 'old', is_archived: true },
        { id: 'C1', name: 'leads' },
      ],
    ]);
    const channels = await adapter().setup.listResources(ctx, 'channels', null);
    expect(channels.map((c) => [c.name, (c.detail as { private: boolean }).private])).toEqual([
      ['leads', false],
      ['managers', true],
      ['sales', false],
    ]);
  });

  it('saves the assistant-in-channels switch without touching the alerts, and records who turned it on', async () => {
    const ctx = { ...listing([[]]), actorId: 'owner-1', settings: { alerts: { channels: {}, dmAgents: false } } };
    const saved = await adapter().setup.saveSettings(ctx, { channelAssistant: true });
    expect(saved).toEqual({ alerts: { channels: {}, dmAgents: false }, channelAssistant: { on: true, by: 'owner-1', at: expect.any(String) } });
    expect(adapter().setup.state(saved).summary).toBe('No channel alerts · agent DMs off · assistant in channels');
    await expect(adapter().setup.saveSettings(ctx, { channelAssistant: 'yes' })).rejects.toThrow('on or off');
  });

  it('lists every alert, marking the ones that can also DM the agent', async () => {
    const alerts = await adapter().setup.listResources(listing([[]]), 'alerts', null);
    expect(alerts.find((a) => a.id === 'lead_replied')?.detail).toMatchObject({ dm: true });
    expect(alerts.find((a) => a.id === 'daily_summary')?.detail).toMatchObject({ dm: false });
  });

  it('saves only channels Slack still lists, with their names', async () => {
    const ctx = listing([[{ id: 'C1', name: 'leads' }]]);
    const setup = adapter().setup;
    expect(await setup.saveSettings(ctx, { channels: { lead_hot: 'C1', lead_replied: null, daily_summary: '' }, dmAgents: true })).toEqual({
      alerts: { channels: { lead_hot: { id: 'C1', name: 'leads' } }, dmAgents: true },
    });
    await expect(setup.saveSettings(ctx, { channels: { lead_hot: 'C9' } })).rejects.toThrow('gone or private');
    await expect(setup.saveSettings(ctx, { channels: { lead_vanished: 'C1' } })).rejects.toThrow('Unknown Slack alert');
    await expect(setup.saveSettings(ctx, { channels: { lead_hot: 'not-an-id' } })).rejects.toThrow('from the list');
  });
});
