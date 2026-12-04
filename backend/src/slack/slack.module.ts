import { Module } from '@nestjs/common';
import { AssistantModule } from '@/assistant/assistant.module';
import { IntegrationsModule } from '@/integrations/integrations.module';
import { SlackPostWorker } from './alerts/slack-post.worker';
import { SlackAssistantService } from './assistant/slack-assistant.service';
import { SlackLinkController } from './assistant/slack-link.controller';
import { SlackLinkService } from './assistant/slack-link.service';
import { SlackTurnWorker } from './assistant/slack-turn.worker';
import { SlackEventsService } from './slack-events.service';
import { SlackWebhooksController } from './slack-webhooks.controller';

/**
 * Slack, after it is connected through the Integration Marketplace (the Slack
 * adapter in integrations/adapters/slack). The connection, the bot token and
 * every Slack API call go through Nango; Slack's events come here directly.
 * Alerts are queued by SlackAlerts (global SlackAlertsModule) and posted by
 * SlackPostWorker here. The assistant answers linked members in a DM
 * (SlackAssistantService queues, SlackTurnWorker runs the turn).
 * PrismaService and RedisService come from the global ServiceProviderModule.
 */
@Module({
  imports: [IntegrationsModule, AssistantModule],
  controllers: [SlackWebhooksController, SlackLinkController],
  providers: [SlackEventsService, SlackPostWorker, SlackLinkService, SlackAssistantService, SlackTurnWorker],
})
export class SlackModule {}
