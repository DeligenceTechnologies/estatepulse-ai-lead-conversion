import { Body, Controller, Get, HttpCode, HttpStatus, Post, Put, Query } from '@nestjs/common';
import type { AuthContext } from '@/auth/auth.types';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import { RequirePermissions } from '@/role/decorators/require-permissions.decorator';
import { PERMISSIONS } from '@/role/permissions';
import { UpdateBusinessDetailsDto, UpdateTakeoverGreetingDto } from '../dto/telnyx.dto';
import { BusinessDetailsService } from './business-details.service';
import { ChatTakeoverService } from './chat-takeover.service';
import { SmsConversationService } from './sms-conversation.service';
import { AllowWithoutAccess } from '@/trial/allow-without-access.decorator';

/** Whether the AI assistant answers a lead's texts, or a person does, what the lead is told when an agent takes over, and who the organization is in its texts. */
@Controller('sms-conversation')
export class SmsConversationController {
  constructor(
    private readonly conversations: SmsConversationService,
    private readonly chats: ChatTakeoverService,
    private readonly business: BusinessDetailsService,
  ) {}

  /** With `health`: whether the texts are on the AI in use, so the page can warn and offer a retry after a refresh too. */
  @Get()
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_VIEW)
  status(@CurrentAuth() auth: AuthContext) {
    return this.withHealth(auth.organizationId);
  }

  @Put()
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_EDIT)
  async enable(@CurrentAuth() auth: AuthContext) {
    await this.conversations.enable(auth.organizationId);
    return this.withHealth(auth.organizationId);
  }

  /** The retry behind the page's warning: moves the texts to the AI in use, or finishes cleaning the AI used before. */
  @Post('move')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_EDIT)
  async move(@CurrentAuth() auth: AuthContext) {
    await this.conversations.moveToAssistantInUse(auth.organizationId);
    return this.withHealth(auth.organizationId);
  }

  /**
   * Asked before texts are turned on for an AI (the switch, or putting another AI in use while the
   * AI answers texts): the web address the office set on that AI itself, which would be replaced.
   */
  @Get('own-lead-details-url')
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_VIEW)
  ownVariablesUrl(@CurrentAuth() auth: AuthContext, @Query('assistantId') assistantId?: string) {
    return this.conversations.ownVariablesUrl(auth.organizationId, assistantId);
  }

  private async withHealth(orgId: string) {
    const [status, health] = await Promise.all([this.conversations.status(orgId), this.conversations.health(orgId)]);
    return { ...status, health };
  }

  @Post('disable')
  @AllowWithoutAccess()
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_EDIT)
  async disable(@CurrentAuth() auth: AuthContext) {
    await this.conversations.disable(auth.organizationId);
    return this.withHealth(auth.organizationId);
  }

  @Get('takeover-greeting')
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_VIEW)
  takeoverGreeting(@CurrentAuth() auth: AuthContext) {
    return this.chats.greeting(auth.organizationId);
  }

  @Put('takeover-greeting')
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_EDIT)
  updateTakeoverGreeting(@CurrentAuth() auth: AuthContext, @Body() body: UpdateTakeoverGreetingDto) {
    return this.chats.updateGreeting(auth.organizationId, body);
  }

  @Get('business-details')
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_VIEW)
  businessDetails(@CurrentAuth() auth: AuthContext) {
    return this.business.view(auth.organizationId);
  }

  @Put('business-details')
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_EDIT)
  updateBusinessDetails(@CurrentAuth() auth: AuthContext, @Body() body: UpdateBusinessDetailsDto) {
    return this.business.update(auth.organizationId, body);
  }
}
