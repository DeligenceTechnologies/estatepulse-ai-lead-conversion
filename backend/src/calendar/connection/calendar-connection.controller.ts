import { Controller, Delete, Get, HttpCode, HttpStatus } from '@nestjs/common';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import type { AuthContext } from '@/auth/auth.types';
import { RequirePermissions } from '@/role/decorators/require-permissions.decorator';
import { PERMISSIONS } from '@/role/permissions';
import { CALENDAR_ROUTE } from '../calendar.types';
import { CalendarConnectionService } from './calendar-connection.service';
import { AllowWithoutAccess } from '@/trial/allow-without-access.decorator';

/** The organization's calendar connection (Settings → Calendar). Changes need organization.calendar. */
@Controller(CALENDAR_ROUTE)
export class CalendarConnectionController {
  constructor(private readonly connections: CalendarConnectionService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.ORGANIZATION_VIEW)
  status(@CurrentAuth() auth: AuthContext) {
    return this.connections.status(auth.organizationId);
  }

  @Delete()
  @AllowWithoutAccess()
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermissions(PERMISSIONS.ORGANIZATION_CALENDAR)
  disconnect(@CurrentAuth() auth: AuthContext) {
    return this.connections.disconnect(auth.organizationId);
  }
}
