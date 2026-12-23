import { Body, Controller, Delete, Get, Logger, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional, IsString, Length } from 'class-validator';
import type { Response } from 'express';
import type { AuthContext } from '@/auth/auth.types';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import { Public } from '@/auth/decorators/public.decorator';
import { RequirePermissions } from '@/role/decorators/require-permissions.decorator';
import { PERMISSIONS } from '@/role/permissions';
import { SlackLinkService } from './slack-link.service';
import { SlackSignInService } from './slack-sign-in.service';
import { AllowWithoutAccess } from '@/trial/allow-without-access.decorator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

class SlackLinkDto {
  @Transform(trim)
  @IsString()
  @Length(20, 100)
  token!: string;
}

class StartSignInDto {
  /** The bot's link token, when the sign-in starts from the Slack DM's link page. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(20, 100)
  linkToken?: string;
}

class SignInResultDto {
  @Transform(trim)
  @IsString()
  @Length(20, 100)
  id!: string;
}

class ConfirmSignInDto extends SignInResultDto {
  /** The user saw that the Slack email is not their RealtyVA email, and wants it linked anyway. */
  @IsOptional()
  @IsBoolean()
  confirmDifferentEmail?: boolean;
}

/**
 * A person's own Slack account: its status, linking it (the bot's link, or Sign in with Slack) and
 * unlinking it. Any signed-in member may link their own Slack account, since their own alerts go to
 * it as DMs; the assistant still answers only roles with Ask RealtyVA. Admins can see who is linked
 * and unlink people, but can never link anyone's Slack account but their own.
 */
@Controller('v1/slack')
export class SlackLinkController {
  constructor(
    private readonly links: SlackLinkService,
    private readonly signIn: SlackSignInService,
  ) {}

  @Get('me')
  status(@CurrentAuth() auth: AuthContext) {
    return this.links.status(auth);
  }

  @Delete('me/link')
  @AllowWithoutAccess()
  unlinkSelf(@CurrentAuth() auth: AuthContext) {
    return this.links.unlinkSelf(auth);
  }

  /** The page the bot's "Link my account" button opens. */
  @Get('link')
  preview(@CurrentAuth() auth: AuthContext, @Query() query: SlackLinkDto) {
    return this.links.preview(auth, query.token);
  }

  /** One click, for a Slack account whose email is the user's RealtyVA email. */
  @Post('link')
  confirm(@CurrentAuth() auth: AuthContext, @Body() body: SlackLinkDto) {
    return this.links.confirm(auth, body.token);
  }

  /** Slack's sign-in address: the browser goes there, and Slack sends it back to the callback. */
  @Post('sign-in')
  startSignIn(@CurrentAuth() auth: AuthContext, @Body() body: StartSignInDto) {
    return this.signIn.start(auth, body.linkToken);
  }

  @Get('sign-in/result')
  signInResult(@CurrentAuth() auth: AuthContext, @Query() query: SignInResultDto) {
    return this.signIn.result(auth, query.id);
  }

  @Post('sign-in/confirm')
  confirmSignIn(@CurrentAuth() auth: AuthContext, @Body() body: ConfirmSignInDto) {
    return this.signIn.confirm(auth, body.id, body.confirmDifferentEmail === true);
  }

  /** Who in the office linked a Slack account, for the Slack card in Integrations. */
  @Get('members')
  @RequirePermissions(PERMISSIONS.INTEGRATION_VIEW)
  members(@CurrentAuth() auth: AuthContext) {
    return this.links.members(auth);
  }

  @Delete('members/:userId')
  @AllowWithoutAccess()
  @RequirePermissions(PERMISSIONS.INTEGRATION_DISCONNECT)
  unlinkMember(@CurrentAuth() auth: AuthContext, @Param('userId', new ParseUUIDPipe()) userId: string) {
    return this.links.unlinkMember(auth, userId);
  }
}

/**
 * Where Slack sends the browser back after Sign in with Slack: the Redirect URL in the Slack app's
 * settings. A root route (root-routes.ts), so the registered URL never moves with the API prefix.
 */
@Public()
@Controller('slack/sign-in')
export class SlackSignInCallbackController {
  private readonly logger = new Logger('SlackSignIn');

  constructor(private readonly signIn: SlackSignInService) {}

  @Get('callback')
  async callback(@Query() query: Record<string, unknown>, @Res() res: Response): Promise<void> {
    const text = (v: unknown) => (typeof v === 'string' && v.length <= 2_000 ? v : undefined);
    const to = await this.signIn.callback({ code: text(query.code), state: text(query.state), error: text(query.error) });
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (!to) {
      this.logger.warn('Slack sign-in callback reached a server without SLACK_CLIENT_ID/SECRET, PUBLIC_API_URL or APP_URL');
      res.status(503).type('text/plain').send('Slack sign-in is not set up on this server.');
      return;
    }
    res.redirect(302, to);
  }
}
