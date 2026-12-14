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
import { AiPlatformModule } from './platform/ai-platform.module';
import { AiPlatformService } from './platform/ai-platform.service';
import { RoutedModelProvider } from './platform/routed.provider';
import { MODEL_PROVIDER } from './providers/model-provider';
import { ToolRegistry } from './tools/tool-registry.service';

@Module({
  imports: [LeadModule, HistoryModule, CalendarModule, TelnyxModule, FollowupModule, IntegrationsModule, AiPlatformModule],
  controllers: [AssistantController],
  providers: [
    { provide: AssistantConfig, inject: [ConfigService], useFactory: AssistantConfig.fromConfigService },
    // The provider, model and effort are read per request from the admin console's settings (the .env's until saved there).
    {
      provide: MODEL_PROVIDER,
      inject: [AssistantConfig, AiPlatformService],
      useFactory: (config: AssistantConfig, platform: AiPlatformService) => (config.enabled ? new RoutedModelProvider(platform) : null),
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
