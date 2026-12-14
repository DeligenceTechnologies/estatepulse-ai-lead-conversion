import { Module } from '@nestjs/common';
import { SiteActivityController } from './site-activity.controller';
import { SiteActivityRecorder } from './site-activity.recorder';
import { SiteActivityRetentionService } from './site-activity-retention.service';

/** Website traffic (cookieless page views) and the security log, both read by the admin console. */
@Module({
  controllers: [SiteActivityController],
  providers: [SiteActivityRecorder, SiteActivityRetentionService],
  exports: [SiteActivityRecorder],
})
export class SiteActivityModule {}
