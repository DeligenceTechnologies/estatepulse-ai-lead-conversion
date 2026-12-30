import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import type { AuthContext } from '@/auth/auth.types';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import { AppError } from '@/common/errors/app-error';
import { RequirePermissions } from '@/role/decorators/require-permissions.decorator';
import { PERMISSIONS } from '@/role/permissions';
import { AssistantService } from './assistant.service';
import { AttachAssistantDto, CallCapacityDto, CreateAssistantDto, MessagingProfilesLookupDto, NumbersLookupDto, PointMessagingWebhookDto, PhoneNumberDto, ReconnectDto, RenameAccountDto, TelnyxCredentialsDto } from './dto/telnyx.dto';
import { CallCapacityService } from './calls/call-capacity.service';
import { MessagingWebhookService } from './messaging-webhook.service';
import { NumbersService } from './numbers.service';
import { normalizePhone } from './phone';
import { TelnyxCredentialsService, type TelnyxCreds } from './telnyx-credentials.service';
import { AllowWithoutAccess } from '@/trial/allow-without-access.decorator';

/** The organization's Telnyx accounts, phone numbers and AI assistant. */
@Controller('telnyx')
export class TelnyxController {
  constructor(
    private readonly creds: TelnyxCredentialsService,
    private readonly assistant: AssistantService,
    private readonly numbers: NumbersService,
    private readonly capacity: CallCapacityService,
    private readonly messagingWebhook: MessagingWebhookService,
  ) {}

  @Get('status')
  @RequirePermissions(PERMISSIONS.INTEGRATION_VIEW)
  status(@CurrentAuth() auth: AuthContext) {
    return this.creds.publicStatus(auth.organizationId);
  }

  @Put('credentials')
  @RequirePermissions(PERMISSIONS.INTEGRATION_CONNECT)
  async saveCredentials(@CurrentAuth() auth: AuthContext, @Body() body: TelnyxCredentialsDto) {
    const current = await this.creds.getCreds(auth.organizationId);
    await this.creds.saveCreds(auth.organizationId, await this.validated(auth.organizationId, body, current));
    void this.capacity.pushToTelnyx(auth.organizationId);
    return this.creds.publicStatus(auth.organizationId);
  }

  /**
   * The account's messaging profiles by name, for the list in Advanced settings. With a key that is
   * not saved yet, the profiles of that key's account; the number tells which one it sits on.
   */
  @Post('messaging-profiles/lookup')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.INTEGRATION_CONNECT)
  async messagingProfiles(@CurrentAuth() auth: AuthContext, @Body() body: MessagingProfilesLookupDto) {
    const current = await this.creds.getCreds(auth.organizationId);
    const apiKey = body.apiKey || current?.apiKey || '';
    const fromNumber = normalizePhone(body.fromNumber || current?.fromNumber || '');
    return apiKey ? this.messagingWebhook.profiles(apiKey, fromNumber) : { profiles: [], numberProfileId: '' };
  }

  /** Whether replies and STOP texts to the connected number reach this app (QA M-2). Reads only. */
  @Get('messaging-webhook')
  @RequirePermissions(PERMISSIONS.INTEGRATION_VIEW)
  messagingWebhookCheck(@CurrentAuth() auth: AuthContext) {
    return this.messagingWebhook.check(auth.organizationId);
  }

  /** Sends the number's replies to this app. Another system's address is replaced only with `replace: true`. */
  @Post('messaging-webhook')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.INTEGRATION_CONNECT)
  pointMessagingWebhook(@CurrentAuth() auth: AuthContext, @Body() body: PointMessagingWebhookDto) {
    return this.messagingWebhook.pointHere(auth.organizationId, body.replace === true);
  }

  @Get('accounts')
  @RequirePermissions(PERMISSIONS.INTEGRATION_VIEW)
  async listAccounts(@CurrentAuth() auth: AuthContext) {
    return { accounts: await this.creds.listAccounts(auth.organizationId) };
  }

  @Post('accounts')
  @RequirePermissions(PERMISSIONS.INTEGRATION_CONNECT)
  async addAccount(@CurrentAuth() auth: AuthContext, @Body() body: TelnyxCredentialsDto) {
    if (!body.apiKey) throw new AppError('VALIDATION_ERROR', 'A Telnyx API key is required to add an account.');
    await this.creds.createAccount(auth.organizationId, await this.validated(auth.organizationId, body, null));
    void this.capacity.pushToTelnyx(auth.organizationId);
    return this.creds.publicStatus(auth.organizationId);
  }

  @Post('accounts/:id/activate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.INTEGRATION_CONNECT)
  async activateAccount(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.creds.activateAccount(auth.organizationId, id);
    void this.capacity.pushToTelnyx(auth.organizationId);
    return this.creds.publicStatus(auth.organizationId);
  }

  @Patch('accounts/:id')
  @RequirePermissions(PERMISSIONS.INTEGRATION_CONNECT)
  async renameAccount(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: RenameAccountDto) {
    await this.creds.renameAccount(auth.organizationId, id, body.label);
    return { accounts: await this.creds.listAccounts(auth.organizationId) };
  }

  @Delete('accounts/:id')
  @AllowWithoutAccess()
  @RequirePermissions(PERMISSIONS.INTEGRATION_DISCONNECT)
  async deleteAccount(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.creds.deleteAccount(auth.organizationId, id);
    return this.creds.publicStatus(auth.organizationId);
  }

  @Delete('credentials')
  @AllowWithoutAccess()
  @RequirePermissions(PERMISSIONS.INTEGRATION_DISCONNECT)
  async clearCredentials(@CurrentAuth() auth: AuthContext) {
    await this.creds.clearCreds(auth.organizationId);
    return this.creds.publicStatus(auth.organizationId);
  }

  @Post('reconnect')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.INTEGRATION_CONNECT)
  async reconnect(@CurrentAuth() auth: AuthContext, @Body() body: ReconnectDto) {
    await this.creds.reconnect(auth.organizationId, body.accountId);
    void this.capacity.pushToTelnyx(auth.organizationId);
    return this.creds.publicStatus(auth.organizationId);
  }

  @Get('call-capacity')
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_VIEW)
  callCapacity(@CurrentAuth() auth: AuthContext) {
    return this.capacity.status(auth.organizationId);
  }

  @Put('call-capacity')
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_EDIT)
  setCallCapacity(@CurrentAuth() auth: AuthContext, @Body() body: CallCapacityDto) {
    return this.capacity.setLimit(auth.organizationId, body.maxConcurrentCalls);
  }

  @Post('assistant/create')
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_EDIT)
  async createAssistant(@CurrentAuth() auth: AuthContext, @Body() body: CreateAssistantDto) {
    const assistant = await this.assistant.createAssistant(auth.organizationId, body);
    return { assistant, status: await this.creds.publicStatus(auth.organizationId), textsLeftBehind: await this.assistant.textsLeftBehind(auth.organizationId) };
  }

  @Get('assistants')
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_VIEW)
  async listAssistants(@CurrentAuth() auth: AuthContext) {
    return { assistants: await this.assistant.listAssistants(auth.organizationId) };
  }

  @Post('assistant/attach')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_EDIT)
  async attachAssistant(@CurrentAuth() auth: AuthContext, @Body() body: AttachAssistantDto) {
    const assistant = await this.assistant.setAssistantId(auth.organizationId, body.assistantId);
    return { assistant, status: await this.creds.publicStatus(auth.organizationId), textsLeftBehind: await this.assistant.textsLeftBehind(auth.organizationId) };
  }

  @Get('numbers/available')
  @RequirePermissions(PERMISSIONS.INTEGRATION_VIEW)
  async available(
    @CurrentAuth() auth: AuthContext,
    @Query('country') country?: string,
    @Query('area') area?: string,
    @Query('features') features?: string,
    @Query('type') type?: string,
    @Query('limit', new ParseIntPipe({ optional: true })) limit?: number,
  ) {
    const numbers = await this.numbers.searchAvailable(auth.organizationId, {
      country: (country || 'US').slice(0, 2),
      areaCode: area?.slice(0, 10) || undefined,
      features: features ? features.split(',').slice(0, 5) : undefined,
      type: type?.slice(0, 20) || 'local',
      limit: Math.min(Math.max(limit ?? 10, 1), 50),
    });
    return { numbers };
  }

  @Get('numbers/owned')
  @RequirePermissions(PERMISSIONS.INTEGRATION_VIEW)
  async owned(@CurrentAuth() auth: AuthContext) {
    return { numbers: await this.numbers.listOwned(auth.organizationId) };
  }

  /**
   * Verify a key and list the numbers it owns, so the From Number can be picked
   * rather than typed. With no key in the body the stored one is used.
   */
  @Post('numbers/lookup')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.INTEGRATION_PHONE_NUMBERS)
  async lookup(@CurrentAuth() auth: AuthContext, @Body() body: NumbersLookupDto) {
    const apiKey = body.apiKey?.trim();
    if (!apiKey) return { numbers: await this.numbers.listOwned(auth.organizationId) };
    return { numbers: await this.numbers.listOwnedForKey(apiKey) };
  }

  @Post('numbers/buy')
  @RequirePermissions(PERMISSIONS.INTEGRATION_PHONE_NUMBERS)
  async buy(@CurrentAuth() auth: AuthContext, @Body() body: PhoneNumberDto) {
    return { order: await this.numbers.buyNumber(auth.organizationId, body.phone_number) };
  }

  @Post('numbers/assign')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.INTEGRATION_PHONE_NUMBERS)
  async assign(@CurrentAuth() auth: AuthContext, @Body() body: PhoneNumberDto) {
    const result = await this.numbers.assignNumber(auth.organizationId, body.phone_number);
    return { ...result, status: await this.creds.publicStatus(auth.organizationId) };
  }

  @Post('numbers/unassign')
  @AllowWithoutAccess()
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.INTEGRATION_PHONE_NUMBERS)
  async unassign(@CurrentAuth() auth: AuthContext, @Body() body: PhoneNumberDto) {
    const result = await this.numbers.unassignNumber(auth.organizationId, body.phone_number);
    return { ...result, status: await this.creds.publicStatus(auth.organizationId) };
  }

  /** Checks what calls need before saving: a key, the webhook public key, an E.164 from-number and a Call Control application. */
  private async validated(orgId: string, body: TelnyxCredentialsDto, current: TelnyxCreds | null): Promise<Partial<TelnyxCreds>> {
    const apiKey = body.apiKey || current?.apiKey || '';
    if (!apiKey) throw new AppError('VALIDATION_ERROR', 'A Telnyx API key is required.');
    // Without it every webhook that account sends is unverifiable, and unverified events are dropped.
    const publicKey = body.publicKey || current?.publicKey || '';
    if (!publicKey) {
      throw new AppError(
        'VALIDATION_ERROR',
        'A Telnyx public key is required to verify webhooks. Copy it from Telnyx → Account Settings → API Keys → Public Key.',
      );
    }
    // Stored the one way the webhooks look it up, so "+1 (202) 555-0123" still routes.
    const fromNumber = normalizePhone(body.fromNumber !== undefined ? body.fromNumber : current?.fromNumber || '');
    if (!/^\+[0-9]{7,15}$/.test(fromNumber)) {
      throw new AppError('VALIDATION_ERROR', 'A From Number in E.164 format (e.g. +12025550123) is required to place calls.');
    }
    // Otherwise an organization could claim someone else's number and collect their leads' replies.
    if (!(await this.numbers.ownsNumber(apiKey, fromNumber))) {
      throw new AppError('VALIDATION_ERROR', 'That number is not on the Telnyx account this API key belongs to. Pick one of your own numbers, or buy it in Telnyx first.');
    }
    // Before anything is changed at Telnyx: a number another office uses is refused outright (M-1).
    await this.creds.assertNumberFree(orgId, fromNumber);
    const connectionId = body.connectionId || (await this.creds.findCallControlApp(apiKey));
    if (!connectionId) {
      throw new AppError(
        'VALIDATION_ERROR',
        'No Call Control Application found on your Telnyx account. Create one in Telnyx → Voice → Call Control → Applications (with a webhook URL), then connect again.',
      );
    }
    // Never silently moved to another profile: replies and STOPs follow the profile's webhook.
    const messaging = await this.creds.resolveMessagingProfile(apiKey, fromNumber, body.messagingProfileId || undefined);
    if (messaging.id && messaging.move) await this.creds.applyMessagingProfile(apiKey, fromNumber, messaging.numberId, messaging.id);
    return {
      connectionId,
      fromNumber,
      messagingProfileId: messaging.id,
      ...(body.apiKey ? { apiKey: body.apiKey } : {}),
      publicKey,
      ...(body.label !== undefined ? { label: body.label } : {}),
    };
  }
}
