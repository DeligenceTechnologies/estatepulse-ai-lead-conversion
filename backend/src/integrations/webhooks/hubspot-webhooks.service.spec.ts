import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { hubspotSignedUri, verifyHubSpotSignatureV3 } from '@/common/utils/crypto';
import { HUBSPOT_TWO_WAY_PROPERTIES, HubSpotWebhooksService } from './hubspot-webhooks.service';

const SECRET = 'client-secret';
const URL_ = 'https://api.example.com/webhooks/hubspot';
const sign = (body: string, ts: string, uri = URL_, method = 'POST') =>
  createHmac('sha256', SECRET).update(`${method}${uri}${body}${ts}`).digest('base64');

describe('verifyHubSpotSignatureV3', () => {
  const body = '[{"objectId":1}]';
  const now = 1_765_000_000_000;
  const ts = String(now);

  it('accepts HubSpot\'s signature over method + URI + body + timestamp', () => {
    expect(verifyHubSpotSignatureV3({ clientSecret: SECRET, signature: sign(body, ts), timestamp: ts, method: 'POST', uris: [URL_], rawBody: Buffer.from(body), nowMs: now })).toBe(true);
  });

  it('accepts it when one of the possible URLs matches (behind a tunnel or proxy)', () => {
    expect(
      verifyHubSpotSignatureV3({ clientSecret: SECRET, signature: sign(body, ts), timestamp: ts, method: 'POST', uris: ['http://localhost:4000/webhooks/hubspot', URL_], rawBody: Buffer.from(body), nowMs: now }),
    ).toBe(true);
  });

  it('refuses a changed body, another secret, a missing header and a request older than 5 minutes', () => {
    const base = { clientSecret: SECRET, signature: sign(body, ts), timestamp: ts, method: 'POST', uris: [URL_], rawBody: Buffer.from(body), nowMs: now };
    expect(verifyHubSpotSignatureV3({ ...base, rawBody: Buffer.from('[{"objectId":2}]') })).toBe(false);
    expect(verifyHubSpotSignatureV3({ ...base, clientSecret: 'other' })).toBe(false);
    expect(verifyHubSpotSignatureV3({ ...base, signature: undefined })).toBe(false);
    expect(verifyHubSpotSignatureV3({ ...base, nowMs: now + 5 * 60_000 + 1 })).toBe(false);
    expect(verifyHubSpotSignatureV3({ ...base, timestamp: 'abc' })).toBe(false);
  });

  it('decodes only the escapes HubSpot decodes, and only in the query string', () => {
    expect(hubspotSignedUri('https://x.com/a%3Ab?q=%3A%2F%20')).toBe('https://x.com/a%3Ab?q=:/%20');
  });
});

function setup(rows: { id: string; externalAccountId: string }[]) {
  const findMany = vi.fn(async ({ where }: { where: { externalAccountId: { in: string[] } } }) => rows.filter((r) => where.externalAccountId.in.includes(r.externalAccountId)));
  const prisma = { integrationConnection: { findMany } };
  const primary = { readSoon: vi.fn(async () => undefined) };
  const oauthEnv = { for: () => ({ clientId: 'id', clientSecret: SECRET, scopes: null, source: 'HUBSPOT' }) };
  const config = { get: (k: string) => (k === 'PUBLIC_API_URL' ? 'https://api.example.com' : undefined) };
  const svc = new HubSpotWebhooksService(prisma as never, oauthEnv as never, config as never, primary as never);
  return { svc, primary, findMany };
}

const event = (o: Record<string, unknown>) => ({ subscriptionType: 'contact.propertyChange', portalId: 111, objectId: 501, propertyName: 'realtyva_location', appId: 9, changeSource: 'CRM_UI', sourceId: 'userId:1', ...o });

describe('HubSpotWebhooksService.handle', () => {
  it('knows the ten two-way RealtyVA properties', () => {
    expect([...HUBSPOT_TWO_WAY_PROPERTIES].sort()).toEqual(
      ['realtyva_bedrooms', 'realtyva_email', 'realtyva_first_name', 'realtyva_last_name', 'realtyva_location', 'realtyva_max_budget', 'realtyva_min_budget', 'realtyva_motivation', 'realtyva_phone', 'realtyva_timeline'].sort(),
    );
  });

  it('asks the portal\'s primary account to read the changed contacts, once per contact', async () => {
    const { svc, primary, findMany } = setup([{ id: 'conn-1', externalAccountId: '111' }]);
    await svc.handle([event({}), event({ propertyName: 'realtyva_timeline' }), event({ objectId: 502 })]);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ provider: 'hubspot', primarySync: true, status: 'connected', primaryError: null }) }));
    expect(primary.readSoon).toHaveBeenCalledWith('conn-1', ['501', '502']);
  });

  it('ignores other properties, other event types, bad ids, RealtyVA\'s own writes and a non-array body', async () => {
    const { svc, primary, findMany } = setup([{ id: 'conn-1', externalAccountId: '111' }]);
    await svc.handle([
      event({ propertyName: 'firstname' }),
      event({ propertyName: 'realtyva_status' }),
      event({ subscriptionType: 'contact.creation' }),
      event({ objectId: 'x1' }),
      event({ portalId: '1; drop' }),
      event({ changeSource: 'INTEGRATION', sourceId: '9' }),
    ]);
    await svc.handle({ not: 'an array' });
    expect(findMany).not.toHaveBeenCalled();
    expect(primary.readSoon).not.toHaveBeenCalled();
  });

  it('a portal no organization has as its primary app reads nothing; each portal only reaches its own accounts', async () => {
    const { svc, primary } = setup([{ id: 'conn-1', externalAccountId: '111' }]);
    await svc.handle([event({ portalId: 222, objectId: 900 }), event({ objectId: 501 })]);
    expect(primary.readSoon).toHaveBeenCalledTimes(1);
    expect(primary.readSoon).toHaveBeenCalledWith('conn-1', ['501']);
  });

  it('verify: accepts a request signed for the public URL, refuses one signed with another secret', () => {
    const { svc } = setup([]);
    const body = '[]';
    const ts = String(Date.now());
    const req = (signature: string) =>
      ({
        method: 'POST',
        originalUrl: '/webhooks/hubspot',
        protocol: 'http',
        headers: { host: 'localhost:4000', 'x-hubspot-signature-v3': signature, 'x-hubspot-request-timestamp': ts },
        rawBody: Buffer.from(body),
      }) as never;
    expect(svc.verify(req(sign(body, ts)))).toBe('ok');
    expect(svc.verify(req(createHmac('sha256', 'nope').update(`POST${URL_}${body}${ts}`).digest('base64')))).toBe('invalid_signature');
  });
});
