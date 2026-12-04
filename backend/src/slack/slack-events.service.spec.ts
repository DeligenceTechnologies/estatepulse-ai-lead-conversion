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
const setup = (opts: { secret?: string | null; rows?: { nangoConnectionId: string; providerConfigKey: string }[] } = {}) => {
  const redisKeys = new Set<string>();
  const proxied: { method?: string; endpoint: string; data?: any; retries?: number }[] = [];
  const reauth: { id: string; reason: string }[] = [];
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
  );
  return { service, proxied, reauth };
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

  it('never answers a bot, an edited message, or a workspace with no office', async () => {
    const bot = setup();
    await bot.service.handleEvent(envelope({ type: 'app_mention', user: 'U1', channel: 'C1', bot_id: 'B1' }));
    await bot.service.handleEvent(envelope({ type: 'app_mention', user: 'U1', channel: 'C1', subtype: 'message_changed' }, 'Ev003'));
    expect(bot.proxied).toHaveLength(0);
    const orphan = setup({ rows: [] });
    await orphan.service.handleEvent(envelope({ type: 'app_mention', user: 'U1', channel: 'C1' }));
    expect(orphan.proxied).toHaveLength(0);
  });

  it('answers a direct message with a "coming soon" note, once per person per 10 minutes', async () => {
    const { service, proxied } = setup();
    const dm = (user: string, eventId: string) => envelope({ type: 'message', channel_type: 'im', user, channel: 'D1', ts: '1.0' }, eventId);
    await service.handleEvent(dm('U1', 'EvDm1'));
    expect(proxied).toHaveLength(1);
    expect(proxied[0]).toMatchObject({
      method: 'POST',
      endpoint: '/chat.postMessage',
      connectionId: 'nango-conn-1',
      retries: 0,
      data: { channel: 'D1', text: expect.stringContaining('<https://app.example.com/|RealtyVA home page>') },
    });
    expect(proxied[0].data).not.toHaveProperty('thread_ts');

    await service.handleEvent(dm('U1', 'EvDm2'));
    expect(proxied).toHaveLength(1);
    await service.handleEvent(dm('U2', 'EvDm3'));
    expect(proxied).toHaveLength(2);
  });

  it('never answers its own DM, an edit, a channel message, or a workspace with no office', async () => {
    const { service, proxied } = setup();
    await service.handleEvent(envelope({ type: 'message', channel_type: 'im', user: 'UBOT', channel: 'D1', bot_id: 'BBOT' }, 'Ev1'));
    await service.handleEvent(envelope({ type: 'message', channel_type: 'im', user: 'U1', channel: 'D1', subtype: 'message_changed' }, 'Ev2'));
    await service.handleEvent(envelope({ type: 'message', channel_type: 'channel', user: 'U1', channel: 'C1' }, 'Ev3'));
    expect(proxied).toHaveLength(0);
    const orphan = setup({ rows: [] });
    await orphan.service.handleEvent(envelope({ type: 'message', channel_type: 'im', user: 'U1', channel: 'D1' }));
    expect(orphan.proxied).toHaveLength(0);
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
