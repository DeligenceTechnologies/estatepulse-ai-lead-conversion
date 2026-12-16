import { Module } from '@nestjs/common';
import { AssistantModule } from '@/assistant/assistant.module';
import { IntegrationsModule } from '@/integrations/integrations.module';
import { SlackPostWorker } from './alerts/slack-post.worker';
import { SlackAssistantService } from './assistant/slack-assistant.service';
import { SlackLinkController, SlackSignInCallbackController } from './assistant/slack-link.controller';
import { SlackLinkService } from './assistant/slack-link.service';
import { SlackSignInService } from './assistant/slack-sign-in.service';
import { SlackTurnWorker } from './assistant/slack-turn.worker';
import { SlackEventsService } from './slack-events.service';
import { SlackWebhooksController } from './slack-webhooks.controller';

/**
 * Slack, after it is connected through the Integration Marketplace (the Slack
 * adapter in integrations/adapters/slack). The connection, the bot token and
 * every Slack API call go through Nango; Slack's events come here directly.
 * Alerts are queued by SlackAlerts (global SlackAlertsModule) and posted by
 * SlackPostWorker here. The assistant answers linked members in a DM
 * (SlackAssistantService queues, SlackTurnWorker runs the turn). Members link their own Slack
 * account (SlackLinkService; SlackSignInService for Sign in with Slack).
 * PrismaService and RedisService come from the global ServiceProviderModule.
 */
@Module({
  imports: [IntegrationsModule, AssistantModule],
  controllers: [SlackWebhooksController, SlackLinkController, SlackSignInCallbackController],
  providers: [SlackEventsService, SlackPostWorker, SlackLinkService, SlackSignInService, SlackAssistantService, SlackTurnWorker],
})
export class SlackModule {}
