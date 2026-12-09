import { Body, Controller, HttpCode, HttpStatus, Post, Req, type RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { Public } from '@/auth/decorators/public.decorator';
import { DemoCallDto } from './demo-call.dto';
import { DemoCallService, type DemoCallEvent } from './demo-call.service';

@Controller('demo-call')
export class DemoCallController {
  constructor(private readonly demo: DemoCallService) {}

  /** The homepage's "Call me now". Answers the same for a bot caught by the hidden field. */
  @Public()
  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  async request(@Body() dto: DemoCallDto, @Req() req: Request) {
    await this.demo.request(dto, req.ip);
    return { success: true };
  }

  /** Telnyx's events for demo calls; always 200, so Telnyx does not retry. */
  @Public()
  @Post('events')
  @HttpCode(HttpStatus.OK)
  async events(@Body() body: DemoCallEvent, @Req() req: RawBodyRequest<Request>) {
    await this.demo.onEvent(body, {
      signature: req.header('telnyx-signature-ed25519'),
      timestamp: req.header('telnyx-timestamp'),
      rawBody: req.rawBody,
    });
    return { received: true };
  }
}
