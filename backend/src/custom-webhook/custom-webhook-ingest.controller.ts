import { Controller, Logger, Param, Post, Req, Res, type RawBodyRequest } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '@/auth/decorators/public.decorator';
import { CUSTOM_WEBHOOK_INGEST_ROUTE } from './constants';
import { CustomWebhookIngestService, type CustomIngestResult } from './custom-webhook-ingest.service';

/**
 * The URL an owner pastes into any app: POST /webhooks/custom/:token, at the
 * root (root-routes.ts) so it never moves with the API prefix. The token in the
 * path is the credential; the webhook's own auth mode (none, shared header,
 * HMAC, basic) is checked on top of it.
 *
 * Status codes are load-bearing: a sender retries on non-2xx, so a request we
 * cannot use (400/401/415) must not read like a failure of ours (500/503), and
 * a dropped or held delivery is acknowledged with a 2xx so a forgotten setup
 * does not turn into a month of retries.
 */
@Public()
@Controller(CUSTOM_WEBHOOK_INGEST_ROUTE)
export class CustomWebhookIngestController {
  private readonly logger = new Logger('CustomWebhook');

  constructor(private readonly ingest: CustomWebhookIngestService) {}

  @Post(':token')
  async receive(@Param('token') token: string, @Req() req: RawBodyRequest<Request>, @Res() res: Response): Promise<void> {
    // Only the two body types the parsers decode; anything else arrived as bytes nobody read.
    if (!req.is('application/json') && !req.is('application/x-www-form-urlencoded')) {
      res.status(415).json({ error: 'unsupported_content_type', detail: 'Send application/json or application/x-www-form-urlencoded' });
      return;
    }
    const rawBody = req.rawBody;
    if (!rawBody || rawBody.byteLength === 0) {
      res.status(400).json({ error: 'empty_body' });
      return;
    }

    let result: CustomIngestResult;
    try {
      result = await this.ingest.receive({ token, rawBody, body: req.body as unknown, headers: req.headers as Record<string, unknown> });
    } catch (error) {
      // Nothing durable was written: the sender's retry is the only copy, so ask for one.
      this.logger.error(`Custom webhook delivery could not be stored: ${(error as Error).message}`);
      res.status(503).set('Retry-After', '60').json({ error: 'temporarily_unavailable' });
      return;
    }

    switch (result.kind) {
      case 'processed':
        res.status(200).json({ received: true, deliveryId: result.deliveryId, outcome: result.outcome });
        return;
      case 'duplicate':
        res.status(200).json({ received: true, duplicate: true, deliveryId: result.deliveryId });
        return;
      case 'held':
        // Stored, waiting for the owner (a mapping, or a resume). Nothing for the sender to do.
        res.status(202).json({ received: true, held: true, reason: result.reason, deliveryId: result.deliveryId });
        return;
      case 'dropped':
        res.status(202).json({ received: false, dropped: true, reason: result.reason });
        return;
      case 'rejected':
        res.status(401).json({ error: result.reason });
        return;
      case 'invalid_payload':
        res.status(400).json({ error: 'invalid_payload', detail: result.detail });
        return;
      case 'failed':
        // Stored but not processed: a retry of the same delivery processes it again.
        res.status(500).json({ error: 'processing_failed', deliveryId: result.deliveryId || undefined });
        return;
      case 'unknown_token':
        res.status(404).json({ error: 'not_found' });
        return;
    }
  }
}
