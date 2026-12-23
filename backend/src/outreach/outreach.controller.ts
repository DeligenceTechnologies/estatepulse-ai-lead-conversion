import { Body, CanActivate, Controller, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import type { AuthContext } from '@/auth/auth.types';
import { httpError } from '@/common/errors/app-error';
import type { IntegrationEnv } from '@/common/utils/interface';
import { RequirePermissions } from '@/role/decorators/require-permissions.decorator';
import { PERMISSIONS } from '@/role/permissions';
import { RescheduleDto } from './outreach.dto';
import { OutreachService, RESULT_FILTERS, type ResultFilter } from './outreach.service';
import { AllowWithoutAccess } from '@/trial/allow-without-access.decorator';

/** Switched off, every /outreach route answers 404. */
@Injectable()
class OutreachSchedulingEnabledGuard implements CanActivate {
  constructor(private readonly config: ConfigService<IntegrationEnv, true>) {}

  canActivate(): boolean {
    if (!this.config.get('OUTREACH_SCHEDULING_ENABLED', { infer: true })) {
      throw httpError(404, 'OUTREACH_SCHEDULING_DISABLED', 'Outreach scheduling is not enabled on this server.');
    }
    return true;
  }
}

@Controller('outreach')
@UseGuards(OutreachSchedulingEnabledGuard)
export class OutreachController {
  constructor(private readonly outreach: OutreachService) {}

  @Get('config')
  @RequirePermissions(PERMISSIONS.IMPORT_VIEW)
  config(@CurrentAuth() auth: AuthContext) {
    return this.outreach.config(auth.organizationId);
  }

  @Get('batches')
  @RequirePermissions(PERMISSIONS.IMPORT_VIEW)
  list(@CurrentAuth() auth: AuthContext) {
    return this.outreach.list(auth.organizationId);
  }

  /** The Outreach page: one launch's leads and what came of each, `result` filtering (all, talked, failed…). */
  @Get('batches/:id/leads')
  @RequirePermissions(PERMISSIONS.IMPORT_VIEW)
  leads(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('result') result?: string,
    @Query('page') page?: string,
  ) {
    const filter = (result ?? 'all') as ResultFilter;
    if (!RESULT_FILTERS.includes(filter)) throw httpError(400, 'VALIDATION_ERROR', `result must be one of: ${RESULT_FILTERS.join(', ')}`);
    const n = page === undefined ? 1 : Number(page);
    if (!Number.isInteger(n) || n < 1 || n > 10_000) throw httpError(400, 'VALIDATION_ERROR', 'page must be a whole number from 1');
    return this.outreach.leads(auth.organizationId, id, filter, n);
  }

  @Post('batches/:id/cancel')
  @AllowWithoutAccess()
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.IMPORT_APPROVE)
  cancel(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.outreach.cancel(auth, id);
  }

  @Post('batches/:id/reschedule')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.IMPORT_APPROVE)
  reschedule(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: RescheduleDto) {
    return this.outreach.reschedule(auth, id, body);
  }
}
