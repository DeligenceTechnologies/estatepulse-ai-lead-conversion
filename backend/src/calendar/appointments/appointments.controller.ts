import { Controller, Get, Query } from '@nestjs/common';
import type { AuthContext } from '@/auth/auth.types';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import { RequirePermissions } from '@/role/decorators/require-permissions.decorator';
import { PERMISSIONS } from '@/role/permissions';
import { seesWholeOffice } from '@/lead/lead-scope';
import { AppointmentsService } from './appointments.service';
import { AppointmentRangeQuery } from './dto/appointment-range.query';

@Controller('appointments')
export class AppointmentsController {
  constructor(private readonly appointments: AppointmentsService) {}

  /** The whole office's meetings with appointment.view_all (or lead.view_all), else only the caller's own. */
  @Get()
  @RequirePermissions(PERMISSIONS.APPOINTMENT_VIEW)
  list(@CurrentAuth() auth: AuthContext, @Query() query: AppointmentRangeQuery) {
    const all = seesWholeOffice(auth, PERMISSIONS.APPOINTMENT_VIEW_ALL);
    return this.appointments.listInRange(auth.organizationId, { ...query, ...(all ? {} : { mineOf: auth.userId }) });
  }
}
