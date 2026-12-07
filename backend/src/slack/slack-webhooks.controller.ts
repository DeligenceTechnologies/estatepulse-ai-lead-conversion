import { Controller, Logger, Post, Req, Res, type RawBodyRequest } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '@/auth/decorators/public.decorator';
import { SlackEventsService, type SlackEnvelope, type SlackVerdict } from './slack-events.service';

/**
 * The Request URLs in the Slack app's settings (Event Subscriptions and
 * Interactivity). Root routes, outside /api (root-routes.ts), so the URLs
 * registered with Slack never change with the app's prefix.
 *
 * Slack waits 3 seconds and then retries, so each request is checked, answered
 * at once, and only then handled.
 */
@Public()
@Controller('webhooks/slack')
export class SlackWebhooksController {
  private readonly logger = new Logger('SlackWebhook');

  constructor(private readonly slack: SlackEventsService) {}

  @Post('events')
  events(@Req() req: RawBodyRequest<Request>, @Res() res: Response): void {
    if (!this.accepted(req, res)) return;

    let envelope: SlackEnvelope;
    try {
      envelope = JSON.parse(req.rawBody!.toString('utf8')) as SlackEnvelope;
    } catch {
      res.status(400).json({ error: 'invalid_body' });
      return;
    }
    if (!envelope || typeof envelope !== 'object') {
      res.status(400).json({ error: 'invalid_body' });
      return;
    }

    // Slack's check when the Request URL is saved in the app settings.
    if (envelope.type === 'url_verification') {
      res.status(200).json({ challenge: typeof envelope.challenge === 'string' ? envelope.challenge : '' });
      return;
    }

    res.status(200).end();
    void this.slack.handleEvent(envelope);
  }

  /** Form-encoded: `payload=<json>`. */
  @Post('interactions')
  interactions(@Req() req: RawBodyRequest<Request>, @Res() res: Response): void {
    if (!this.accepted(req, res)) return;
    const payload = (req.body as { payload?: unknown } | undefined)?.payload;
    res.status(200).end();
    void this.slack.handleInteraction(payload);
  }

  /** Signature first: nothing in the body is read before it verifies. */
  private accepted(req: RawBodyRequest<Request>, res: Response): boolean {
    if (!req.rawBody || req.rawBody.byteLength === 0) {
      res.status(400).json({ error: 'empty_body' });
      return false;
    }
    const verdict: SlackVerdict = this.slack.verify(req.rawBody, req.headers as Record<string, unknown>);
    if (verdict === 'ok') return true;
    if (verdict === 'not_configured') {
      res.status(503).json({ error: 'not_configured' });
      return false;
    }
    this.logger.warn('Refused a Slack request with an invalid or expired signature');
    res.status(401).json({ error: 'invalid_signature' });
    return false;
  }
}
