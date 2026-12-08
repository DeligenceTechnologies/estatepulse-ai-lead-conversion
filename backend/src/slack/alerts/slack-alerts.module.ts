import { Global, Module } from '@nestjs/common';
import { SlackAlerts } from './slack-alerts.service';

/**
 * Global, so the places that raise alerts (leads, texts, calls, calendars,
 * the daily summary) inject SlackAlerts without importing Slack's module. It
 * only reads the database and queues; SlackPostWorker in SlackModule posts.
 */
@Global()
@Module({
  providers: [SlackAlerts],
  exports: [SlackAlerts],
})
export class SlackAlertsModule {}
