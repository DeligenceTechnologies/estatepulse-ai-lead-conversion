import { Module } from '@nestjs/common';
import { IntegrationsModule } from '@/integrations/integrations.module';
import { SlackEventsService } from './slack-events.service';
import { SlackWebhooksController } from './slack-webhooks.controller';

/**
 * Slack, after it is connected through the Integration Marketplace (the Slack
 * adapter in integrations/adapters/slack). The connection, the bot token and
 * every Slack API call go through Nango; Slack's events come here directly.
 * PrismaService and RedisService come from the global ServiceProviderModule.
 */
@Module({
  imports: [IntegrationsModule],
  controllers: [SlackWebhooksController],
  providers: [SlackEventsService],
})
export class SlackModule {}
