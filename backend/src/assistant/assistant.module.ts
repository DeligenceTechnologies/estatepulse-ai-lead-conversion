import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CalendarModule } from '@/calendar/calendar.module';
import { FollowupModule } from '@/followup/followup.module';
import { HistoryModule } from '@/history/history.module';
import { IntegrationsModule } from '@/integrations/integrations.module';
import { LeadModule } from '@/lead/lead.module';
import { TelnyxModule } from '@/telnyx/telnyx.module';
import { AssistantActionService } from './assistant-action.service';
import { AssistantActivityService } from './assistant-activity.service';
import { AssistantBulkRunner } from './assistant-bulk.runner';
import { AssistantCompactor } from './assistant-compaction.service';
import { AssistantRetentionService } from './assistant-retention.service';
import { AssistantLimitsService } from './assistant-limits.service';
import { AssistantMemoryService } from './assistant-memory.service';
import { AssistantOrchestrator } from './assistant-orchestrator.service';
import { AssistantRefService } from './assistant-ref.service';
import { AssistantSettingsService } from './assistant-settings.service';
import { AssistantThreadService } from './assistant-thread.service';
import { AssistantUsageService } from './assistant-usage.service';
import { AssistantConfig } from './assistant.config';
import { AssistantController } from './assistant.controller';
import { AssistantService } from './assistant.service';
import { AiKeyVault } from './byok/ai-key-vault';
import { AiSettingsController, AiUsageController } from './byok/ai-settings.controller';
import { AiUsageLogService } from './byok/ai-usage-log.service';
import { AiConnectionService } from './byok/ai-connection.service';
import { AiPlatformModule } from './platform/ai-platform.module';
import { AiPlatformService } from './platform/ai-platform.service';
import { CreditMeterService } from '@/billing/credits/credit-meter.service';
import { RoutedModelProvider } from './platform/routed.provider';
import { MODEL_PROVIDER } from './providers/model-provider';
import { ToolRegistry } from './tools/tool-registry.service';

@Module({
  imports: [LeadModule, HistoryModule, CalendarModule, TelnyxModule, FollowupModule, IntegrationsModule, AiPlatformModule],
  controllers: [AssistantController, AiSettingsController, AiUsageController],
  providers: [
    { provide: AssistantConfig, inject: [ConfigService], useFactory: AssistantConfig.fromConfigService },
    // Bring your own key: the office's choice of whose API key answers it, and one usage row per request.
    AiKeyVault,
    AiConnectionService,
    AiUsageLogService,
    // Per request: the office's own key when an owner chose it, else the admin console's provider, model and
    // effort (the .env's until saved there).
    {
      provide: MODEL_PROVIDER,
      inject: [AssistantConfig, AiPlatformService, AiConnectionService, AiUsageLogService, CreditMeterService],
      useFactory: (config: AssistantConfig, platform: AiPlatformService, keys: AiConnectionService, usageLog: AiUsageLogService, meter: CreditMeterService) =>
        config.enabled ? new RoutedModelProvider(platform, keys, usageLog, meter) : null,
    },
    ToolRegistry,
    AssistantRefService,
    AssistantSettingsService,
    AssistantActivityService,
    AssistantMemoryService,
    AssistantBulkRunner,
    AssistantRetentionService,
    AssistantUsageService,
    AssistantLimitsService,
    AssistantThreadService,
    AssistantActionService,
    AssistantOrchestrator,
    AssistantCompactor,
    AssistantService,
  ],
  // For the assistant in a Slack DM (SlackModule), which runs the same turns outside a browser request.
  exports: [AssistantService, AssistantOrchestrator],
})
export class AssistantModule {}
