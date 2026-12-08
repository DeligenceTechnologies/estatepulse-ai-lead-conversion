import { Controller, Logger, Post, Req, Res, type RawBodyRequest } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '@/auth/decorators/public.decorator';
import { HubSpotWebhooksService } from './hubspot-webhooks.service';

/**
 * The webhook target in the HubSpot app's config (webhooks-hsmeta.json,
 * settings.targetUrl). A root route, outside /api (root-routes.ts), so the URL
 * given to HubSpot never changes with the app's prefix.
 *
 * Public, authenticated only by HubSpot's v3 signature over the exact bytes
 * received. Answered at once, handled after.
 */
@Public()
@Controller('webhooks/hubspot')
export class HubSpotWebhooksController {
  private readonly logger = new Logger('HubSpotWebhook');

  constructor(private readonly hubspot: HubSpotWebhooksService) {}

  @Post()
  receive(@Req() req: RawBodyRequest<Request>, @Res() res: Response): void {
    if (!req.rawBody || req.rawBody.byteLength === 0) {
      res.status(400).json({ error: 'empty_body' });
      return;
    }
    const verdict = this.hubspot.verify(req);
    if (verdict === 'not_configured') {
      this.logger.warn('HubSpot webhook refused: HUBSPOT_CLIENT_SECRET is not set, so its signature cannot be checked.');
      res.status(503).json({ error: 'not_configured' });
      return;
    }
    if (verdict !== 'ok') {
      this.logger.warn('HubSpot webhook refused: bad or expired signature.');
      res.status(401).json({ error: 'invalid_signature' });
      return;
    }
    let body: unknown;
    try {
      body = JSON.parse(req.rawBody.toString('utf8'));
    } catch {
      res.status(400).json({ error: 'invalid_body' });
      return;
    }
    res.status(200).end();
    this.hubspot.handle(body).catch((error: Error) => this.logger.warn(`HubSpot webhook not handled: ${error.message}`));
  }
}
