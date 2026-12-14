import { Module } from '@nestjs/common';
import { AdminActivityService } from './admin-activity.service';
import { AdminDashboardService } from './admin-dashboard.service';
import { AdminDemoCallsService } from './admin-demo-calls.service';
import { AdminOrganizationsService } from './admin-organizations.service';
import { AdminController } from './admin.controller';
import { AdminSearchService } from './admin-search.service';
import { AdminService } from './admin.service';
import { PlatformAdminGuard } from './platform-admin.guard';

@Module({
  controllers: [AdminController],
  providers: [AdminService, AdminActivityService, AdminDashboardService, AdminDemoCallsService, AdminOrganizationsService, AdminSearchService, PlatformAdminGuard],
})
export class AdminModule {}
