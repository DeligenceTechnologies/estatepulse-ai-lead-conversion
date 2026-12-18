import { Controller, HttpCode, HttpStatus, NotFoundException, Post } from '@nestjs/common';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import type { AuthContext } from '@/auth/auth.types';
import { PrismaService } from '@/common/prisma/prisma.service';
import { RequirePermissions } from '@/role/decorators/require-permissions.decorator';
import { PERMISSIONS } from '@/role/permissions';
import { CALENDAR_ROUTE } from '../calendar.types';
import { inUse } from '../connection/connection-state';
import { CalendarSyncService, SYNC_STATUS_FIELDS, syncState, type SyncOutcome, type SyncState } from './calendar-sync.service';

/** The one "Sync now" button: re-reads members, schedules and meetings from the connected calendar. */
@Controller(CALENDAR_ROUTE)
export class CalendarSyncController {
  constructor(
    private readonly sync: CalendarSyncService,
    private readonly prisma: PrismaService,
  ) {}

  @Post('sync')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.ORGANIZATION_CALENDAR)
  async syncNow(@CurrentAuth() auth: AuthContext): Promise<{ outcome: SyncOutcome; sync: SyncState }> {
    const outcome = await this.sync.syncNow(auth.organizationId);
    const connection = await this.prisma.calendarConnection.findFirst({
      where: inUse(auth.organizationId),
      select: SYNC_STATUS_FIELDS,
    });
    if (!connection) throw new NotFoundException('No calendar is connected.');
    return { outcome, sync: syncState(connection) };
  }
}
