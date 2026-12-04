import { Module } from '@nestjs/common';
import { IntegrationsModule } from '@/integrations/integrations.module';
import { SlackPostWorker } from './alerts/slack-post.worker';
import { SlackEventsService } from './slack-events.service';
import { SlackWebhooksController } from './slack-webhooks.controller';

/**
 * Slack, after it is connected through the Integration Marketplace (the Slack
 * adapter in integrations/adapters/slack). The connection, the bot token and
 * every Slack API call go through Nango; Slack's events come here directly.
 * Alerts are queued by SlackAlerts (global SlackAlertsModule) and posted by
 * SlackPostWorker here. PrismaService and RedisService come from the global
 * ServiceProviderModule.
 */
@Module({
  imports: [IntegrationsModule],
  controllers: [SlackWebhooksController],
  providers: [SlackEventsService, SlackPostWorker],
})
export class SlackModule {}
