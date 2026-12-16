import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifySlackSignature } from '@/common/utils/crypto';
import { SlackEventsService, type SlackEnvelope } from './slack-events.service';
import { SlackWebhooksController } from './slack-webhooks.controller';

const SECRET = '8f742231b10e8888abcd99yyyzzz85a5';
const TEAM = 'T0123ABC';

const signed = (body: string, secret = SECRET, timestamp = String(Math.floor(Date.now() / 1000))) => ({
  rawBody: Buffer.from(body),
  headers: {
    'x-slack-request-timestamp': timestamp,
    'x-slack-signature': `v0=${createHmac('sha256', secret).update(`v0:${timestamp}:${body}`).digest('hex')}`,
  } as Record<string, unknown>,
});

/** The service with stand-ins that record what it did. */
const setup = (opts: { secret?: string | null; rows?: { nangoConnectionId: string; providerConfigKey: string; settings?: unknown }[] } = {}) => {
  const redisKeys = new Set<string>();
  const proxied: { method?: string; endpoint: string; data?: any; retries?: number }[] = [];
  const reauth: { id: string; reason: string }[] = [];
  const assistant = { dms: [] as unknown[][], clicks: [] as unknown[][], mentions: [] as unknown[][] };
  const userChanges: unknown[][] = [];
  const rows = opts.rows ?? [{ nangoConnectionId: 'nango-conn-1', providerConfigKey: 'slack' }];
  const service = new SlackEventsService(
    {
      get: (key: string) =>
        key === 'SLACK_SIGNING_SECRET' ? (opts.secret === undefined ? SECRET : opts.secret) : key === 'APP_URL' ? 'https://app.example.com/' : undefined,
    } as any,
    {
      client: {
        set: async (key: string) => (redisKeys.has(key) ? null : (redisKeys.add(key), 'OK')),
      },
    } as any,
    {
      integrationConnection: {
        findMany: async () => rows,
        findFirst: async () => rows[0] ?? null,
      },
    } as any,
    { proxy: async (config: any) => (proxied.push(config), { ok: true }) } as any,
    { markReauthRequired: async (id: string, reason: string) => void reauth.push({ id, reason }) } as any,
    {
      onDirectMessage: async (...args: unknown[]) => void assistant.dms.push(args),
      onMention: async (...args: unknown[]) => void assistant.mentions.push(args),
      onBlockActions: async (...args: unknown[]) => void assistant.clicks.push(args),
    } as any,
    { onSlackUserChanged: async (...args: unknown[]) => void userChanges.push(args) } as any,
  );
  return { service, proxied, reauth, assistant, userChanges };
};

const envelope = (event: Record<string, unknown>, eventId = 'Ev001'): SlackEnvelope => ({
  type: 'event_callback',
  team_id: TEAM,
  event_id: eventId,
  event: event as SlackEnvelope['event'],
});

describe('verifySlackSignature', () => {
  it('accepts Slack’s own HMAC and nothing else', () => {
    const body = '{"type":"event_callback"}';
    const { rawBody, headers } = signed(body);
    const args = { signingSecret: SECRET, rawBody, timestamp: headers['x-slack-request-timestamp'] as string };
    expect(verifySlackSignature({ ...args, signature: headers['x-slack-signature'] as string })).toBe(true);
    expect(verifySlackSignature({ ...args, signature: signed(body, 'another-secret').headers['x-slack-signature'] as string })).toBe(false);
    expect(verifySlackSignature({ ...args, rawBody: Buffer.from(`${body} `), signature: headers['x-slack-signature'] as string })).toBe(false);
    expect(verifySlackSignature({ ...args, signature: undefined })).toBe(false);
  });

  it('refuses a request older than 5 minutes (a replay)', () => {
    const old = String(Math.floor(Date.now() / 1000) - 301);
    const { rawBody, headers } = signed('{}', SECRET, old);
    expect(verifySlackSignature({ signingSecret: SECRET, rawBody, timestamp: old, signature: headers['x-slack-signature'] as string })).toBe(false);
  });
});

describe('SlackEventsService', () => {
  it('says "not configured" without a signing secret', () => {
    const { rawBody, headers } = signed('{}');
    expect(setup({ secret: null }).service.verify(rawBody, headers)).toBe('not_configured');
    expect(setup().service.verify(rawBody, headers)).toBe('ok');
  });

  it('parks the connection as "reconnect" when the app is removed from the workspace', async () => {
    const { service, reauth } = setup();
    await service.handleEvent(envelope({ type: 'app_uninstalled' }));
    expect(reauth).toEqual([{ id: 'nango-conn-1', reason: expect.stringContaining('removed from this Slack workspace') }]);
  });

  it('handles a redelivered event once', async () => {
    const { service, reauth } = setup();
    await service.handleEvent(envelope({ type: 'app_uninstalled' }, 'EvSame'));
    await service.handleEvent(envelope({ type: 'app_uninstalled' }, 'EvSame'));
    expect(reauth).toHaveLength(1);
  });

  it('ignores revoked user tokens (RealtyVA only uses the bot token)', async () => {
    const { service, reauth } = setup();
    await service.handleEvent(envelope({ type: 'tokens_revoked', tokens: { oauth: ['U1'] } }));
    expect(reauth).toHaveLength(0);
    await service.handleEvent(envelope({ type: 'tokens_revoked', tokens: { bot: ['UBOT'] } }, 'Ev002'));
    expect(reauth).toHaveLength(1);
  });

  it('answers an @mention privately, once, pointing to direct messages', async () => {
    const { service, proxied } = setup();
    await service.handleEvent(envelope({ type: 'app_mention', user: 'U1', channel: 'C1', ts: '1.0', thread_ts: '0.9' }));
    expect(proxied).toHaveLength(1);
    expect(proxied[0]).toMatchObject({
      method: 'POST',
      endpoint: '/chat.postEphemeral',
      providerConfigKey: 'slack',
      connectionId: 'nango-conn-1',
      retries: 0,
      data: { channel: 'C1', user: 'U1', thread_ts: '0.9', text: expect.stringContaining('direct messages') },
    });
  });

  it('hands an @mention to the assistant only when the office turned on the assistant in channels', async () => {
    const on = setup({ rows: [{ nangoConnectionId: 'nango-conn-1', providerConfigKey: 'slack', settings: { channelAssistant: { on: true } } }] });
    await on.service.handleEvent(envelope({ type: 'app_mention', user: 'U1', channel: 'C1', text: '<@UBOT> hot leads?', ts: '1.0' }));
    expect(on.assistant.mentions).toHaveLength(1);
    expect(on.proxied).toHaveLength(0);
  });

  it('never answers in a channel shared with another company, even with the assistant in channels on', async () => {
    const on = setup({ rows: [{ nangoConnectionId: 'nango-conn-1', providerConfigKey: 'slack', settings: { channelAssistant: { on: true } } }] });
    await on.service.handleEvent({ ...envelope({ type: 'app_mention', user: 'U1', channel: 'C1', text: '<@UBOT> hot leads?', ts: '1.0' }), is_ext_shared_channel: true });
    expect(on.assistant.mentions).toHaveLength(0);
    expect(on.proxied).toHaveLength(1);
    expect(on.proxied[0]).toMatchObject({ endpoint: '/chat.postEphemeral', data: { user: 'U1', text: expect.stringContaining('shared with another company') } });
  });

  it('never answers a bot, an edited message, or a workspace with no office', async () => {
    const bot = setup();
    await bot.service.handleEvent(envelope({ type: 'app_mention', user: 'U1', channel: 'C1', bot_id: 'B1' }));
    await bot.service.handleEvent(envelope({ type: 'app_mention', user: 'U1', channel: 'C1', subtype: 'message_changed' }, 'Ev003'));
    expect(bot.proxied).toHaveLength(0);
    const orphan = setup({ rows: [] });
    await orphan.service.handleEvent(envelope({ type: 'app_mention', user: 'U1', channel: 'C1' }));
    expect(orphan.proxied).toHaveLength(0);
  });

  it('hands a direct message to the assistant, with the office it belongs to', async () => {
    const { service, assistant, proxied } = setup();
    await service.handleEvent(envelope({ type: 'message', channel_type: 'im', user: 'U1', channel: 'D1', text: 'my hot leads?', ts: '1.0' }));
    expect(assistant.dms).toEqual([
      [expect.objectContaining({ nangoConnectionId: 'nango-conn-1' }), TEAM, { user: 'U1', channel: 'D1', text: 'my hot leads?', ts: '1.0', thread_ts: undefined }],
    ]);
    expect(proxied).toHaveLength(0);
  });

  it('never passes on its own DM, an edit, a channel message, or a workspace with no office', async () => {
    const { service, assistant } = setup();
    await service.handleEvent(envelope({ type: 'message', channel_type: 'im', user: 'UBOT', channel: 'D1', bot_id: 'BBOT' }, 'Ev1'));
    await service.handleEvent(envelope({ type: 'message', channel_type: 'im', user: 'U1', channel: 'D1', subtype: 'message_changed' }, 'Ev2'));
    await service.handleEvent(envelope({ type: 'message', channel_type: 'channel', user: 'U1', channel: 'C1' }, 'Ev3'));
    expect(assistant.dms).toHaveLength(0);
    const orphan = setup({ rows: [] });
    await orphan.service.handleEvent(envelope({ type: 'message', channel_type: 'im', user: 'U1', channel: 'D1' }));
    expect(orphan.assistant.dms).toHaveLength(0);
  });

  it('passes Approve and Cancel clicks to the assistant, and ignores anything else', async () => {
    const { service, assistant } = setup();
    const click = { type: 'block_actions', team: { id: TEAM }, user: { id: 'U1' }, actions: [{ action_id: 'assistant_confirm', value: 'a1' }] };
    await service.handleInteraction(JSON.stringify(click));
    await service.handleInteraction(JSON.stringify({ type: 'view_submission', team: { id: TEAM } }));
    await service.handleInteraction('not json');
    expect(assistant.clicks).toEqual([[expect.objectContaining({ nangoConnectionId: 'nango-conn-1' }), click]]);
  });

  it('passes a member change (deactivated, new email) to the account links, and never treats it as a message', async () => {
    const { service, userChanges, assistant } = setup();
    const user = { id: 'U7', deleted: true, profile: { email: 'rahul@gmail.com' } };
    await service.handleEvent(envelope({ type: 'user_change', user }, 'EvU1'));
    expect(userChanges).toEqual([[TEAM, user]]);
    expect(assistant.dms).toHaveLength(0);
  });

  it('handles a redelivered event once (Slack retries)', async () => {
    const { service, assistant } = setup();
    const dm = envelope({ type: 'message', channel_type: 'im', user: 'U1', channel: 'D1', text: 'hi', ts: '1.0' }, 'EvRetry');
    await service.handleEvent(dm);
    await service.handleEvent(dm);
    expect(assistant.dms).toHaveLength(1);
  });

  it('marks the connection "reconnect" when Slack refuses the token on a reply', async () => {
    const { service, reauth } = setup();
    (service as any).nango.proxy = async () => ({ ok: false, error: 'token_revoked' });
    await service.handleEvent(envelope({ type: 'app_mention', user: 'U1', channel: 'C1' }));
    expect(reauth).toEqual([{ id: 'nango-conn-1', reason: expect.stringContaining('Reconnect') }]);
  });
});

describe('SlackWebhooksController', () => {
  const response = () => {
    const res: any = { statusCode: 0, body: undefined as unknown, ended: false };
    res.status = (code: number) => ((res.statusCode = code), res);
    res.json = (body: unknown) => ((res.body = body), res);
    res.end = () => ((res.ended = true), res);
    return res;
  };

  it('answers Slack’s URL check with the challenge, only when signed', () => {
    const body = JSON.stringify({ type: 'url_verification', challenge: 'abc123' });
    const controller = new SlackWebhooksController(setup().service);
    const ok = response();
    controller.events(signed(body) as any, ok);
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toEqual({ challenge: 'abc123' });

    const forged = response();
    controller.events(signed(body, 'not-the-secret') as any, forged);
    expect(forged.statusCode).toBe(401);
    expect(forged.body).toEqual({ error: 'invalid_signature' });
  });

  it('acks an event at once', () => {
    const body = JSON.stringify(envelope({ type: 'app_home_opened' }));
    const res = response();
    new SlackWebhooksController(setup().service).events(signed(body) as any, res);
    expect(res.statusCode).toBe(200);
    expect(res.ended).toBe(true);
  });
});
