import { Module } from '@nestjs/common';
import { CalendarModule } from '@/calendar/calendar.module';
import { EventsModule } from '@/events/events.module';
import { AdapterRegistry } from './adapters/adapter.registry';
import type { IntegrationAdapter } from './adapters/adapter.interface';
import { AirtableAdapter } from './adapters/airtable/airtable.adapter';
import { CalComAdapter } from './adapters/cal-com/cal-com.adapter';
import { CalendlyAdapter } from './adapters/calendly/calendly.adapter';
import { CustomEmailAdapter } from './adapters/custom-email/custom-email.adapter';
import { ImapMailboxService } from './adapters/custom-email/imap-mailbox.service';
import { GmailAdapter } from './adapters/gmail/gmail.adapter';
import { GmailMailboxService } from './adapters/gmail/gmail-mailbox.service';
import { GoogleFormsAdapter } from './adapters/google-forms/google-forms.adapter';
import { GoogleSheetsAdapter } from './adapters/google-sheets/google-sheets.adapter';
import { JotformAdapter } from './adapters/jotform/jotform.adapter';
import { HubSpotAdapter } from './adapters/hubspot/hubspot.adapter';
import { FollowUpBossAdapter } from './adapters/follow-up-boss/follow-up-boss.adapter';
import { SlackAdapter } from './adapters/slack/slack.adapter';
import { TallyAdapter } from './adapters/tally/tally.adapter';
import { TypeformAdapter } from './adapters/typeform/typeform.adapter';
import { ConnectedAppsController } from './connected-apps/connected-apps.controller';
import { ConnectedAppsService } from './connected-apps/connected-apps.service';
import { ConnectionsController } from './connections/connections.controller';
import { ConnectionsService } from './connections/connections.service';
import { DirectCredentialsService } from './connections/direct-credentials.service';
import { MailboxService } from './mailbox/mailbox.service';
import { INTEGRATION_ADAPTERS } from './integrations.constants';
import { NangoModule } from './nango/nango.module';
import { NangoAdminController } from './nango-admin/nango-admin.controller';
import { NangoAdminService } from './nango-admin/nango-admin.service';
import { OAuthEnvCredentials } from './nango/oauth-env';
import { NangoEnvCredentialsSync } from './nango/env-credentials-sync.service';
import { PrimarySyncController } from './primary/primary-sync.controller';
import { PrimarySyncService } from './primary/primary-sync.service';
import { ProvidersController } from './providers/providers.controller';
import { ProvidersService } from './providers/providers.service';
import { LeadImporterService } from './sync/lead-importer.service';
import { SyncController } from './sync/sync.controller';
import { SyncService } from './sync/sync.service';
import { SyncScheduler } from './sync/sync.scheduler';
import { IntegrationSyncWorker } from './sync/sync.worker';
import { NangoWebhooksController } from './webhooks/webhooks.controller';
import { NangoWebhooksService } from './webhooks/webhooks.service';
import { HubSpotWebhooksController } from './webhooks/hubspot-webhooks.controller';
import { HubSpotWebhooksService } from './webhooks/hubspot-webhooks.service';

/**
 * The providers RealtyVA implements. Adding one = write an adapter
 * (adapters/<provider>/) and list it here; the marketplace, connect flow,
 * sync queue and webhooks pick it up unchanged.
 */
const ADAPTERS = [AirtableAdapter, HubSpotAdapter, FollowUpBossAdapter, TallyAdapter, TypeformAdapter, GoogleSheetsAdapter, GoogleFormsAdapter, GmailAdapter, CustomEmailAdapter, JotformAdapter, CalComAdapter, CalendlyAdapter, SlackAdapter];

/**
 * The Integration Marketplace on Nango: catalog, connections, syncs and
 * webhooks. PrismaService, AuditService, RedisService and LeadIntakeService come
 * from the global ServiceProviderModule; the BullMQ queue from the global QueueModule.
 */
@Module({
  imports: [EventsModule, NangoModule, CalendarModule],
  controllers: [
    ConnectedAppsController,
    ProvidersController,
    PrimarySyncController,
    ConnectionsController,
    SyncController,
    NangoWebhooksController,
    HubSpotWebhooksController,
    NangoAdminController,
  ],
  providers: [
    ...ADAPTERS,
    {
      provide: INTEGRATION_ADAPTERS,
      inject: ADAPTERS,
      useFactory: (...adapters: IntegrationAdapter[]) => adapters,
    },
    AdapterRegistry,
    ProvidersService,
    ConnectionsService,
    SyncService,
    LeadImporterService,
    PrimarySyncService,
    SyncScheduler,
    IntegrationSyncWorker,
    NangoWebhooksService,
    HubSpotWebhooksService,
    NangoAdminService,
    OAuthEnvCredentials,
    NangoEnvCredentialsSync,
    ConnectedAppsService,
    DirectCredentialsService,
    GmailMailboxService,
    ImapMailboxService,
    MailboxService,
  ],
  exports: [NangoModule, ConnectionsService, ConnectedAppsService, MailboxService],
})
export class IntegrationsModule {}
