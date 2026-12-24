import { Module } from '@nestjs/common';
import { TelnyxModule } from '@/telnyx/telnyx.module';
import { FollowupModule } from '@/followup/followup.module';
import { ConsentReviewController } from './consent-review.controller';
import { ConsentReviewService } from './consent-review.service';
import { DashboardController } from './dashboard.controller';
import { DuplicatesController } from './duplicates/duplicates.controller';
import { LeadAssignmentNotifier } from './lead-assignment-notifier.service';
import { LeadAssignmentService } from './lead-assignment.service';
import { LeadEditService } from './lead-edit.service';
import { LeadReviewService } from './lead-review.service';
import { LeadTimezoneService } from './lead-timezone.service';
import { LeadsController } from './leads.controller';
import { LeadNotesController } from './lead-notes.controller';
import { LeadNotesService } from './lead-notes.service';
import { LeadOutreachStartService } from './lead-outreach-start.service';
import { ManualLeadService } from './manual-lead.service';

@Module({
  // FollowupModule: approving a lead whose sequence was taken away puts it back (LeadReviewService).
  imports: [TelnyxModule, FollowupModule],
  controllers: [ConsentReviewController, LeadsController, LeadNotesController, DashboardController, DuplicatesController],
  providers: [ConsentReviewService, LeadAssignmentService, LeadAssignmentNotifier, ManualLeadService, LeadTimezoneService, LeadReviewService, LeadEditService, LeadNotesService, LeadOutreachStartService],
  exports: [LeadAssignmentService, LeadEditService, ManualLeadService, LeadReviewService, LeadNotesService],
})
export class LeadModule {}
