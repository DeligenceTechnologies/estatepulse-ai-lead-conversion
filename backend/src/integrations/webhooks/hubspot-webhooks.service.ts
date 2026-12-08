import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { PrismaService } from '@/common/prisma/prisma.service';
import { verifyHubSpotSignatureV3 } from '@/common/utils/crypto';
import { hubspotPropertyName } from '../adapters/hubspot/hubspot.primary';
import { OAuthEnvCredentials } from '../nango/oauth-env';
import { PRIMARY_FIELDS } from '../primary/primary-fields';
import { PrimarySyncService } from '../primary/primary-sync.service';

export type HubSpotVerdict = 'ok' | 'invalid_signature' | 'not_configured';

/** The fields of a HubSpot webhook event this handler reads. */
interface HubSpotEvent {
  subscriptionType?: unknown;
  portalId?: unknown;
  objectId?: unknown;
  propertyName?: unknown;
  appId?: unknown;
  changeSource?: unknown;
  sourceId?: unknown;
}

/** Most events one request is read for (HubSpot batches them). */
const MAX_EVENTS = 500;
const NUMERIC_ID = /^\d{1,20}$/;

/** The RealtyVA properties that sync both ways: an edit to one of them in HubSpot comes back to the lead. */
export const HUBSPOT_TWO_WAY_PROPERTIES: ReadonlySet<string> = new Set(
  PRIMARY_FIELDS.filter((f) => f.direction === 'both').map((f) => hubspotPropertyName(f.key)),
);

/**
 * HubSpot webhooks (the app's webhooks-hsmeta.json). They carry no token:
 * they only say which contact changed in which portal. The contact is then
 * read through Nango like any other read, by the primary sync job.
 *
 * Today only edits to RealtyVA's two-way properties are used, on accounts
 * that are the organization's primary sync app. Everything else is answered
 * and ignored; the timed read every five minutes still covers anything missed.
 */
@Injectable()
export class HubSpotWebhooksService {
  private readonly logger = new Logger('HubSpotWebhook');

  constructor(
    private readonly prisma: PrismaService,
    private readonly oauthEnv: OAuthEnvCredentials,
    private readonly config: ConfigService,
    private readonly primary: PrimarySyncService,
  ) {}

  /** Checked before anything in the body is read. */
  verify(req: Request & { rawBody?: Buffer }): HubSpotVerdict {
    const clientSecret = this.oauthEnv.for('hubspot', false)?.clientSecret;
    if (!clientSecret) return 'not_configured';
    const header = (name: string): string | undefined => {
      const v = req.headers[name];
      return Array.isArray(v) ? v[0] : v;
    };
    const path = req.originalUrl || req.url;
    const uris: string[] = [];
    const publicUrl = String(this.config.get('PUBLIC_API_URL') ?? '').replace(/\/+$/, '');
    if (publicUrl) uris.push(`${new URL(publicUrl).origin}${path}`);
    const proto = header('x-forwarded-proto')?.split(',')[0]?.trim() || req.protocol;
    const host = header('x-forwarded-host')?.split(',')[0]?.trim() || header('host');
    if (host) uris.push(`${proto}://${host}${path}`);
    const ok = verifyHubSpotSignatureV3({
      clientSecret,
      signature: header('x-hubspot-signature-v3'),
      timestamp: header('x-hubspot-request-timestamp'),
      method: req.method,
      uris,
      rawBody: req.rawBody,
    });
    return ok ? 'ok' : 'invalid_signature';
  }

  /** Groups RealtyVA field edits by portal and asks the primary sync of each matching account to read them now. */
  async handle(body: unknown): Promise<void> {
    if (!Array.isArray(body)) return;
    const byPortal = new Map<string, Set<string>>();
    for (const raw of body.slice(0, MAX_EVENTS) as HubSpotEvent[]) {
      if (!raw || typeof raw !== 'object' || raw.subscriptionType !== 'contact.propertyChange') continue;
      if (typeof raw.propertyName !== 'string' || !HUBSPOT_TWO_WAY_PROPERTIES.has(raw.propertyName)) continue;
      const portal = String(raw.portalId ?? '');
      const contact = String(raw.objectId ?? '');
      if (!NUMERIC_ID.test(portal) || !NUMERIC_ID.test(contact)) continue;
      // RealtyVA's own write coming back: nothing new to read.
      if (raw.changeSource === 'INTEGRATION' && raw.sourceId !== undefined && String(raw.sourceId) === String(raw.appId)) continue;
      const ids = byPortal.get(portal) ?? new Set<string>();
      ids.add(contact);
      byPortal.set(portal, ids);
    }
    if (!byPortal.size) return;

    const rows = await this.prisma.integrationConnection.findMany({
      where: { provider: 'hubspot', externalAccountId: { in: [...byPortal.keys()] }, status: 'connected', primarySync: true, primaryError: null },
      select: { id: true, externalAccountId: true },
    });
    for (const row of rows) {
      const ids = [...(byPortal.get(row.externalAccountId ?? '') ?? [])];
      if (!ids.length) continue;
      await this.primary.readSoon(row.id, ids);
      this.logger.log(`HubSpot portal ${row.externalAccountId}: ${ids.length} contact(s) changed, read queued for connection ${row.id}`);
    }
  }
}
