import { Module } from '@nestjs/common';
import { LeadModule } from '@/lead/lead.module';
import { FileImportController, ImportReviewController } from './file-import.controller';
import { FileImportService } from './file-import.service';
import { ImportEngineService } from './import-engine.service';
import { ImportReviewService } from './import-review.service';

/**
 * CSV / Excel lead import and Import Review: an uploaded file's rows become
 * leads held for the owner, who approves (outreach may start) or rejects them.
 * PrismaService, AuditService and LeadIntakeService come from the global
 * ServiceProviderModule; EventsBus from the global EventsModule.
 */
@Module({
  imports: [LeadModule],
  controllers: [FileImportController, ImportReviewController],
  providers: [FileImportService, ImportEngineService, ImportReviewService],
})
export class FileImportModule {}
