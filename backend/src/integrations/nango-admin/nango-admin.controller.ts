import { BadRequestException, Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import type { AuthContext } from '@/auth/auth.types';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import { RequirePermissions } from '@/role/decorators/require-permissions.decorator';
import { PERMISSIONS } from '@/role/permissions';
import { PROVIDER_ID } from '../dto/integrations.dto';
import { INTEGRATIONS_ROUTE } from '../integrations.constants';
import { CatalogQueryDto, CreateNangoIntegrationDto, DeleteNangoIntegrationQueryDto, UpdateNangoIntegrationDto } from './nango-admin.dto';
import { NangoAdminService } from './nango-admin.service';

const key = (uniqueKey: string) => {
  if (!PROVIDER_ID.test(uniqueKey)) throw new BadRequestException('Unknown integration.');
  return uniqueKey;
};

/**
 * Integrations of our Nango environment, managed from the app. Every route
 * needs "integration.update" AND a platform operator's user id (NANGO_ADMIN_USER_IDS),
 * checked in the service.
 */
@Controller(`${INTEGRATIONS_ROUTE}/nango-admin`)
export class NangoAdminController {
  constructor(private readonly admin: NangoAdminService) {}

  /** Whether the signed-in user may use this screen (the UI hides it otherwise). Only needs read access. */
  @Get('access')
  @RequirePermissions(PERMISSIONS.INTEGRATION_READ)
  access(@CurrentAuth() auth: AuthContext) {
    return this.admin.access(auth);
  }

  @Get('catalog')
  @RequirePermissions(PERMISSIONS.INTEGRATION_UPDATE)
  catalog(@CurrentAuth() auth: AuthContext, @Query() query: CatalogQueryDto) {
    return this.admin.catalog(auth, query);
  }

  @Get('integrations')
  @RequirePermissions(PERMISSIONS.INTEGRATION_UPDATE)
  list(@CurrentAuth() auth: AuthContext) {
    return this.admin.list(auth);
  }

  @Get('integrations/:uniqueKey')
  @RequirePermissions(PERMISSIONS.INTEGRATION_UPDATE)
  detail(@CurrentAuth() auth: AuthContext, @Param('uniqueKey') uniqueKey: string) {
    return this.admin.detail(auth, key(uniqueKey));
  }

  @Post('integrations')
  @RequirePermissions(PERMISSIONS.INTEGRATION_UPDATE)
  create(@CurrentAuth() auth: AuthContext, @Body() body: CreateNangoIntegrationDto) {
    return this.admin.create(auth, body);
  }

  @Patch('integrations/:uniqueKey')
  @RequirePermissions(PERMISSIONS.INTEGRATION_UPDATE)
  update(@CurrentAuth() auth: AuthContext, @Param('uniqueKey') uniqueKey: string, @Body() body: UpdateNangoIntegrationDto) {
    return this.admin.update(auth, key(uniqueKey), body);
  }

  @Delete('integrations/:uniqueKey')
  @RequirePermissions(PERMISSIONS.INTEGRATION_UPDATE)
  remove(@CurrentAuth() auth: AuthContext, @Param('uniqueKey') uniqueKey: string, @Query() query: DeleteNangoIntegrationQueryDto) {
    return this.admin.remove(auth, key(uniqueKey), query);
  }
}
