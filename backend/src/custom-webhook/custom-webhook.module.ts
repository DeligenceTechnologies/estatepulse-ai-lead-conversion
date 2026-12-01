import { Module } from '@nestjs/common';
import { EventsModule } from '@/events/events.module';
import { CustomWebhookIngestController } from './custom-webhook-ingest.controller';
import { CustomWebhookIngestService } from './custom-webhook-ingest.service';
import { CustomWebhookLeadsService } from './custom-webhook-leads.service';
import { CustomWebhookController } from './custom-webhook.controller';
import { CustomWebhookService } from './custom-webhook.service';

/**
 * Custom webhooks: a URL any app, form or website can post a lead to, mapped by
 * the owner from the first payload that arrives. Built by EstatePulse rather
 * than through Nango (there is no third-party account to connect), so it lives
 * beside the integrations module, not inside it. PrismaService, SecretBoxService,
 * AuditService and LeadIntakeService come from the global ServiceProviderModule.
 */
@Module({
  imports: [EventsModule],
  controllers: [CustomWebhookIngestController, CustomWebhookController],
  providers: [CustomWebhookIngestService, CustomWebhookLeadsService, CustomWebhookService],
})
export class CustomWebhookModule {}
