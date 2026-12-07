import { Module } from '@nestjs/common';
import { AirtableModule } from '@/airtable/airtable.module';
import { GoogleSheetsModule } from '@/google-sheets/google-sheets.module';
import { AirtableContacts } from './airtable/airtable-contacts';
import { CrmConnectionsService } from './crm-connections.service';
import { CrmContactsService } from './crm-contacts.service';
import { CrmController } from './crm.controller';
import { CrmOutboxRunner } from './crm-outbox.runner';
import { CrmRegistry } from './crm-registry';
import { CrmRowEditService } from './crm-row-edit.service';
import { CrmSyncService } from './crm-sync.service';
import { CrmWebhooksController } from './crm-webhooks.controller';
import { CrmWebhooksService } from './crm-webhooks.service';
import { BoldTrailClient } from './boldtrail/boldtrail.client';
import { HubSpotClient } from './hubspot/hubspot.client';

/**
 * CRM integrations (HubSpot, BoldTrail), importing through the Google Sheets engine and its review queue.
 * Also the provider-neutral contacts layer Ask EstatePulse's CRM tools use (CrmContactsService), which
 * covers Airtable tables too, and the outbox that delivers the changes those tools queue.
 */
@Module({
  imports: [GoogleSheetsModule, AirtableModule],
  controllers: [CrmController, CrmWebhooksController],
  providers: [
    HubSpotClient,
    BoldTrailClient,
    CrmRegistry,
    CrmConnectionsService,
    CrmSyncService,
    CrmWebhooksService,
    CrmRowEditService,
    AirtableContacts,
    CrmContactsService,
    CrmOutboxRunner,
  ],
  exports: [CrmContactsService, CrmOutboxRunner],
})
export class CrmModule {}
