import { createHash, createHmac, createPublicKey, timingSafeEqual, verify } from 'node:crypto';

export function sha256Hex(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex');
}

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** AAD values that bind a sealed secret to its row. */
export const aad = {
  integration: (orgId: string, integrationId: string) => `${orgId}:${integrationId}:integration`,
  customWebhookToken: (orgId: string, webhookId: string) => `${orgId}:${webhookId}:custom_webhook_token`,
  customWebhookSecret: (orgId: string, webhookId: string) => `${orgId}:${webhookId}:custom_webhook_secret`,
  /** A direct integration connection's login (custom-email IMAP/SMTP). */
  connectionCredentials: (orgId: string, connectionId: string) => `${orgId}:${connectionId}:connection_credentials`,
};

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const TELNYX_TOLERANCE_SECONDS = 300;

/** Telnyx signs `${timestamp}|${body}` with the account's Ed25519 key. */
export function verifyTelnyxSignature(input: {
  publicKey: string;
  signature: string | undefined;
  timestamp: string | undefined;
  rawBody: Buffer | undefined;
  nowSeconds?: number;
}): boolean {
  const { publicKey, signature, timestamp, rawBody } = input;
  if (!publicKey || !signature || !timestamp || !rawBody) return false;
  const ts = Number(timestamp);
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (!Number.isFinite(ts) || Math.abs(now - ts) > TELNYX_TOLERANCE_SECONDS) return false;
  try {
    const raw = Buffer.from(publicKey, 'base64');
    if (raw.length !== 32) return false;
    const key = createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, raw]), format: 'der', type: 'spki' });
    return verify(null, Buffer.concat([Buffer.from(`${timestamp}|`), rawBody]), key, Buffer.from(signature, 'base64'));
  } catch {
    return false;
  }
}

const SLACK_TOLERANCE_SECONDS = 300;

/**
 * Slack signs `v0:${timestamp}:${body}` with the app's signing secret
 * (HMAC-SHA256, hex) and sends it as `X-Slack-Signature: v0=<hex>`. Requests
 * more than 5 minutes old are refused, so a captured one cannot be replayed.
 */
export function verifySlackSignature(input: {
  signingSecret: string;
  signature: string | undefined;
  timestamp: string | undefined;
  rawBody: Buffer | undefined;
  nowSeconds?: number;
}): boolean {
  const { signingSecret, signature, timestamp, rawBody } = input;
  if (!signingSecret || !signature || !timestamp || !rawBody) return false;
  if (!/^\d{1,12}$/.test(timestamp)) return false;
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(timestamp)) > SLACK_TOLERANCE_SECONDS) return false;
  const expected = `v0=${createHmac('sha256', signingSecret).update(Buffer.concat([Buffer.from(`v0:${timestamp}:`), rawBody])).digest('hex')}`;
  return safeEqual(expected, signature);
}

const HUBSPOT_TOLERANCE_MS = 5 * 60_000;
/** The only escapes HubSpot decodes in the query string before signing. */
const HUBSPOT_QUERY_DECODE: Record<string, string> = {
  '%3A': ':', '%2F': '/', '%3F': '?', '%40': '@', '%21': '!', '%24': '$', '%27': "'", '%28': '(', '%29': ')', '%2A': '*', '%2C': ',', '%3B': ';',
};

/** The request URI as HubSpot signs it: the query string with those escapes decoded, the rest as is. */
export function hubspotSignedUri(url: string): string {
  const q = url.indexOf('?');
  if (q < 0) return url;
  return url.slice(0, q + 1) + url.slice(q + 1).replace(/%(3A|2F|3F|40|21|24|27|28|29|2A|2C|3B)/gi, (m) => HUBSPOT_QUERY_DECODE[m.toUpperCase()]);
}

/**
 * HubSpot's v3 request signature: base64 HMAC-SHA256, keyed with the app's
 * client secret, of method + full request URI + raw body + timestamp, sent as
 * X-HubSpot-Signature-v3 with X-HubSpot-Request-Timestamp (milliseconds).
 * Requests more than 5 minutes old are refused. `uris` are the URLs the request
 * may have been sent to (behind a proxy or tunnel the server cannot see which
 * one HubSpot used); every one still needs the secret.
 */
export function verifyHubSpotSignatureV3(input: {
  clientSecret: string;
  signature: string | undefined;
  timestamp: string | undefined;
  method: string;
  uris: string[];
  rawBody: Buffer | undefined;
  nowMs?: number;
}): boolean {
  const { clientSecret, signature, timestamp, method, rawBody } = input;
  if (!clientSecret || !signature || !timestamp || !rawBody) return false;
  if (!/^\d{1,15}$/.test(timestamp)) return false;
  const now = input.nowMs ?? Date.now();
  if (Math.abs(now - Number(timestamp)) > HUBSPOT_TOLERANCE_MS) return false;
  return [...new Set(input.uris)].some((uri) => {
    const expected = createHmac('sha256', clientSecret)
      .update(Buffer.concat([Buffer.from(`${method.toUpperCase()}${hubspotSignedUri(uri)}`, 'utf8'), rawBody, Buffer.from(timestamp, 'utf8')]))
      .digest('base64');
    return safeEqual(expected, signature);
  });
}
