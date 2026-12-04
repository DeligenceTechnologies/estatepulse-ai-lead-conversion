import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsString, Length } from 'class-validator';
import type { AuthContext } from '@/auth/auth.types';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import { RequirePermissions } from '@/role/decorators/require-permissions.decorator';
import { PERMISSIONS } from '@/role/permissions';
import { SlackLinkService } from './slack-link.service';

class SlackLinkDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(20, 100)
  token!: string;
}

/**
 * The page the bot's "Link your account" button opens. Signed in, with the assistant's own
 * permission: linking is only for chatting with the assistant in Slack.
 */
@Controller('v1/slack')
@RequirePermissions(PERMISSIONS.ASSISTANT_USE)
export class SlackLinkController {
  constructor(private readonly links: SlackLinkService) {}

  @Get('link')
  preview(@CurrentAuth() auth: AuthContext, @Query() query: SlackLinkDto) {
    return this.links.preview(auth, query.token);
  }

  @Post('link')
  confirm(@CurrentAuth() auth: AuthContext, @Body() body: SlackLinkDto) {
    return this.links.confirm(auth, body.token);
  }
}
