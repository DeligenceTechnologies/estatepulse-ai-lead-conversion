import { Module } from '@nestjs/common';
import { DemoCallController } from './demo-call.controller';
import { DemoCallLogService } from './demo-call-log.service';
import { DemoCallService } from './demo-call.service';

/** RedisService comes from the global ServiceProviderModule. No organization is involved. */
@Module({
  controllers: [DemoCallController],
  providers: [DemoCallService, DemoCallLogService],
})
export class DemoCallModule {}
