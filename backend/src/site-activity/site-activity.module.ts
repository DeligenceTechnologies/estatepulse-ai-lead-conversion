import { Module } from '@nestjs/common';
import { SiteActivityController } from './site-activity.controller';
import { SiteActivityRecorder } from './site-activity.recorder';
import { SiteActivityRetentionService } from './site-activity-retention.service';
import { SiteLiveService } from './site-live.service';

/** Website traffic (cookieless page views) and the security log, both read by the admin console. */
@Module({
  controllers: [SiteActivityController],
  providers: [SiteActivityRecorder, SiteActivityRetentionService, SiteLiveService],
  exports: [SiteActivityRecorder, SiteLiveService],
})
export class SiteActivityModule {}
