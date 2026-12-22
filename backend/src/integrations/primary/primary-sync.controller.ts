import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import type { AuthContext } from '@/auth/auth.types';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import { RequirePermissions } from '@/role/decorators/require-permissions.decorator';
import { PERMISSIONS } from '@/role/permissions';
import { ChoosePrimarySyncDto } from '../dto/integrations.dto';
import { INTEGRATIONS_ROUTE } from '../integrations.constants';
import { PrimarySyncService } from './primary-sync.service';
import type { PrimaryOption, PrimarySyncView } from './primary.types';
import { AllowWithoutAccess } from '@/trial/allow-without-access.decorator';

/**
 * Primary sync: the one connected app that holds a copy of the organization's
 * approved leads. Reading needs integration.read; choosing, switching,
 * stopping and retrying need integration.update. The organization always
 * comes from the session, never from the request.
 */
@Controller(`${INTEGRATIONS_ROUTE}/primary-sync`)
export class PrimarySyncController {
  constructor(private readonly primary: PrimarySyncService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.INTEGRATION_VIEW)
  view(@CurrentAuth() auth: AuthContext): Promise<PrimarySyncView> {
    return this.primary.view(auth.organizationId);
  }

  /** What the owner picks before an account can be primary (Airtable: bases they may add a table to). */
  @Get('options/:connectionId')
  @RequirePermissions(PERMISSIONS.INTEGRATION_CONNECT)
  options(@CurrentAuth() auth: AuthContext, @Param('connectionId', ParseUUIDPipe) connectionId: string): Promise<PrimaryOption[]> {
    return this.primary.options(auth.organizationId, connectionId);
  }

  /** Makes an account primary (switching from the current one), or changes its fields. Needs confirm=true. */
  @Put()
  @RequirePermissions(PERMISSIONS.INTEGRATION_CONNECT)
  choose(@CurrentAuth() auth: AuthContext, @Body() body: ChoosePrimarySyncDto): Promise<PrimarySyncView> {
    return this.primary.choose(auth, body);
  }

  /** No primary app: nothing is written anywhere. Copies already made stay in the app. */
  @Delete()
  @AllowWithoutAccess()
  @RequirePermissions(PERMISSIONS.INTEGRATION_DISCONNECT)
  disable(@CurrentAuth() auth: AuthContext): Promise<PrimarySyncView> {
    return this.primary.disable(auth);
  }

  @Post('retry')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.INTEGRATION_CONNECT)
  retry(@CurrentAuth() auth: AuthContext): Promise<PrimarySyncView> {
    return this.primary.retry(auth);
  }

  /** Approves the leads that only wait because they came from a connected app, so they sync. */
  @Post('approve-waiting')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.INTEGRATION_CONNECT, PERMISSIONS.LEAD_OUTREACH)
  approveWaiting(@CurrentAuth() auth: AuthContext): Promise<PrimarySyncView> {
    return this.primary.approveWaiting(auth);
  }

  /** The owner read the notice that per-source two-way sync has ended. */
  @Post('dismiss-notice')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.INTEGRATION_CONNECT)
  dismissNotice(@CurrentAuth() auth: AuthContext): Promise<PrimarySyncView> {
    return this.primary.dismissNotice(auth);
  }
}
