import { Module } from '@nestjs/common';
import { AiPlatformModule } from '@/assistant/platform/ai-platform.module';
import { AuthModule } from '@/auth/auth.module';
import { AdminAiService } from './admin-ai.service';
import { AdminBillingController } from './admin-billing.controller';
import { AdminBillingService } from './admin-billing.service';
import { AdminSystemService } from './admin-system.service';
import { AdminSupportController } from './admin-support.controller';
import { AdminAuditController } from './admin-audit.controller';
import { AdminAuditService } from './admin-audit.service';
import { AdminSupportService } from './admin-support.service';
import { DemoCallModule } from '@/demo-call/demo-call.module';
import { SupportModule } from '@/support/support.module';
import { SiteActivityModule } from '@/site-activity/site-activity.module';
import { IntegrationsModule } from '@/integrations/integrations.module';
import { AdminActivityService } from './admin-activity.service';
import { AdminDashboardService } from './admin-dashboard.service';
import { AdminReportsService } from './admin-reports.service';
import { AdminEmailService } from './admin-email.service';
import { AdminTelnyxService } from './admin-telnyx.service';
import { AdminDemoCallsService } from './admin-demo-calls.service';
import { AdminOrganizationsService } from './admin-organizations.service';
import { AdminController } from './admin.controller';
import { AdminNangoController } from './admin-nango.controller';
import { AdminSearchService } from './admin-search.service';
import { AdminMessagingService } from './admin-messaging.service';
import { AdminSuspensionService } from './admin-suspension.service';
import { AdminUsersService } from './admin-users.service';
import { AdminAccessService } from './admin-access.service';
import { AdminService } from './admin.service';
import { PlatformAdminGuard } from './platform-admin.guard';

@Module({
  imports: [AuthModule, IntegrationsModule, AiPlatformModule, SupportModule, SiteActivityModule, DemoCallModule],
  controllers: [AdminController, AdminNangoController, AdminSupportController, AdminAuditController, AdminBillingController],
  providers: [AdminService, AdminAccessService, AdminActivityService, AdminDashboardService, AdminDemoCallsService, AdminOrganizationsService, AdminSearchService, AdminSuspensionService, AdminUsersService, AdminMessagingService, AdminAiService, AdminBillingService, AdminSystemService, AdminReportsService, AdminEmailService, AdminTelnyxService, AdminSupportService, AdminAuditService, PlatformAdminGuard],
})
export class AdminModule {}
