import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Req, type RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { Public } from '@/auth/decorators/public.decorator';
import { DemoCallDto } from './demo-call.dto';
import { DemoCallService, type DemoCallEvent } from './demo-call.service';
import { DemoToolsService } from './demo-tools.service';

@Controller('demo-call')
export class DemoCallController {
  constructor(
    private readonly demo: DemoCallService,
    private readonly tools: DemoToolsService,
  ) {}

  /** The scenarios the homepage form offers, in order (the first is its default). No prompts or config. */
  @Public()
  @Get('scenarios')
  async scenarios() {
    return { scenarios: await this.demo.listScenarios() };
  }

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

  /**
   * A demo call's AI tool (save_lead_details, book_appointment, transfer_to_agent…), called by
   * Telnyx mid-call. The token in the path is the call's own (DemoToolsService.open); always 200 with
   * { ok, say }, which the AI reads.
   */
  @Public()
  @Post('tools/:token/:tool')
  @HttpCode(HttpStatus.OK)
  async tool(@Param('token') token: string, @Param('tool') tool: string, @Body() body: Record<string, unknown>) {
    return this.tools.handle(token, tool, body && typeof body === 'object' ? body : {});
  }
}
