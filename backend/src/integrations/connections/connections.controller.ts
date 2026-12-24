import { BadRequestException, Body, Controller, Get, Header, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import type { AuthContext } from '@/auth/auth.types';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import { RequirePermissions } from '@/role/decorators/require-permissions.decorator';
import { PERMISSIONS } from '@/role/permissions';
import type { SetupResource } from '../adapters/adapter.interface';
import { ConfirmConnectionDto, ListConnectionsQueryDto, ListResourcesQueryDto, PROVIDER_ID, UpdateCallPlanDto, UpdateSettingsDto } from '../dto/integrations.dto';
import { CallPlanService, type LaunchResult } from '../call-plan.service';
import type { GooglePickerSession } from '../google-picker/google-picker.service';
import { INTEGRATIONS_ROUTE } from '../integrations.constants';
import type { ConnectSessionView, ConnectionView } from '../integrations.types';
import { ConnectionsService } from './connections.service';
import { AllowWithoutAccess } from '@/trial/allow-without-access.decorator';

/**
 * Connected accounts. Reading needs integration.read; connecting, changing
 * and disconnecting need integration.update. The organization always comes
 * from the session, never from the request.
 */
@Controller(INTEGRATIONS_ROUTE)
export class ConnectionsController {
  constructor(
    private readonly connections: ConnectionsService,
    private readonly callPlans: CallPlanService,
  ) {}

  /** A Nango Connect session for one more account of this provider. */
  @Post(':providerId/connect')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.INTEGRATION_CONNECT)
  connect(@CurrentAuth() auth: AuthContext, @Param('providerId') providerId: string): Promise<ConnectSessionView> {
    if (!PROVIDER_ID.test(providerId)) throw new BadRequestException('Unknown integration.');
    return this.connections.startConnect(auth, providerId);
  }

  /** Links what Connect UI reported, after checking with Nango that it belongs to this organization. */
  @Post('connections/confirm')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.INTEGRATION_CONNECT)
  confirm(@CurrentAuth() auth: AuthContext, @Body() body: ConfirmConnectionDto): Promise<ConnectionView> {
    return this.connections.confirm(auth, body.providerConfigKey, body.connectionId);
  }

  @Get('connections')
  @RequirePermissions(PERMISSIONS.INTEGRATION_VIEW)
  list(@CurrentAuth() auth: AuthContext, @Query() query: ListConnectionsQueryDto): Promise<ConnectionView[]> {
    return this.connections.list(auth.organizationId, query);
  }

  @Get('connections/:id')
  @RequirePermissions(PERMISSIONS.INTEGRATION_VIEW)
  get(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<ConnectionView> {
    return this.connections.get(auth.organizationId, id);
  }

  /** A Connect session that repairs this account in place (expired or revoked grant). */
  @Post('connections/:id/reconnect')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.INTEGRATION_CONNECT)
  reconnect(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<ConnectSessionView> {
    return this.connections.startReconnect(auth, id);
  }

  @Post('connections/:id/disconnect')
  @AllowWithoutAccess()
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.INTEGRATION_DISCONNECT)
  disconnect(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<ConnectionView> {
    return this.connections.disconnect(auth, id);
  }

  /** Provider-specific choices for setup, e.g. Airtable bases (kind=bases) or a base's tables (kind=tables&parentId=app…). */
  @Get('connections/:id/resources')
  @RequirePermissions(PERMISSIONS.INTEGRATION_CONNECT)
  resources(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ListResourcesQueryDto,
  ): Promise<SetupResource[]> {
    return this.connections.listResources(auth.organizationId, id, query.kind, query.parentId ?? null);
  }

  /** Opens Google's file picker on this account. Carries a short-lived token, so it is a POST and never cached. */
  @Post('connections/:id/google-picker')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @RequirePermissions(PERMISSIONS.INTEGRATION_CONNECT)
  openGooglePicker(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<GooglePickerSession> {
    return this.connections.openGooglePicker(auth, id);
  }

  @Patch('connections/:id/settings')
  @RequirePermissions(PERMISSIONS.INTEGRATION_CONNECT)
  updateSettings(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateSettingsDto,
  ): Promise<ConnectionView> {
    return this.connections.updateSettings(auth, id, body.settings);
  }

  /**
   * When this app's leads are called: a list app's later contacts (call as they arrive, or wait), and
   * calling the leads that wait only for the go-ahead, now or at a time. Deciding who is called is
   * approving leads, hence import.approve.
   */
  @Put('connections/:id/calling')
  @RequirePermissions(PERMISSIONS.IMPORT_APPROVE)
  updateCalling(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateCallPlanDto,
  ): Promise<{ connection: ConnectionView; launched: LaunchResult | null }> {
    if (body.later === undefined && !body.launch) throw new BadRequestException('Nothing to change.');
    return this.callPlans.update(auth, id, { later: body.later, launch: body.launch });
  }
}
