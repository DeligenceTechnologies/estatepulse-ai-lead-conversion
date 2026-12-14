import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import type { AuthContext } from '@/auth/auth.types';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import { PROVIDER_ID } from '@/integrations/dto/integrations.dto';
import { ApplyEnvDto, CatalogQueryDto, CreateNangoIntegrationDto, DeleteNangoIntegrationQueryDto, UpdateNangoIntegrationDto } from '@/integrations/nango-admin/nango-admin.dto';
import { NangoAdminService } from '@/integrations/nango-admin/nango-admin.service';
import { PlatformAdminGuard } from './platform-admin.guard';

const key = (uniqueKey: string) => {
  if (!PROVIDER_ID.test(uniqueKey)) throw new BadRequestException('Unknown integration.');
  return uniqueKey;
};

/**
 * Our Nango environment (self-hosted or Cloud), managed from the admin console: its status, the
 * provider catalog, and adding, editing and deleting integrations. A Nango integration is shared by
 * every organization, so this is RealtyVA staff only (PlatformAdminGuard, and the service checks again).
 */
@Controller('admin/nango')
@UseGuards(PlatformAdminGuard)
export class AdminNangoController {
  constructor(private readonly nango: NangoAdminService) {}

  /** Host, Connect UI, callback and webhook URLs, and whether Nango answers right now. */
  @Get('status')
  status(@CurrentAuth() auth: AuthContext) {
    return this.nango.status(auth);
  }

  /** Every supported provider: are its OAuth keys in the .env (read live), is it in Nango, does Nango match. */
  @Get('env')
  envSetup(@CurrentAuth() auth: AuthContext) {
    return this.nango.envSetup(auth);
  }

  /** Adds missing integrations and puts the .env keys on those that differ (all, or the providers given). */
  @Post('env/apply')
  @HttpCode(200)
  applyEnv(@CurrentAuth() auth: AuthContext, @Body() body: ApplyEnvDto) {
    return this.nango.applyEnv(auth, body.providers);
  }

  @Get('catalog')
  catalog(@CurrentAuth() auth: AuthContext, @Query() query: CatalogQueryDto) {
    return this.nango.catalog(auth, query);
  }

  @Get('integrations')
  list(@CurrentAuth() auth: AuthContext) {
    return this.nango.list(auth);
  }

  @Get('integrations/:uniqueKey')
  detail(@CurrentAuth() auth: AuthContext, @Param('uniqueKey') uniqueKey: string) {
    return this.nango.detail(auth, key(uniqueKey));
  }

  @Post('integrations')
  create(@CurrentAuth() auth: AuthContext, @Body() body: CreateNangoIntegrationDto) {
    return this.nango.create(auth, body);
  }

  @Patch('integrations/:uniqueKey')
  update(@CurrentAuth() auth: AuthContext, @Param('uniqueKey') uniqueKey: string, @Body() body: UpdateNangoIntegrationDto) {
    return this.nango.update(auth, key(uniqueKey), body);
  }

  @Delete('integrations/:uniqueKey')
  remove(@CurrentAuth() auth: AuthContext, @Param('uniqueKey') uniqueKey: string, @Query() query: DeleteNangoIntegrationQueryDto) {
    return this.nango.remove(auth, key(uniqueKey), query);
  }
}
