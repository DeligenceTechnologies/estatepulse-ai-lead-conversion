import { Module } from '@nestjs/common';
import { DemoCallController } from './demo-call.controller';
import { DemoCallService } from './demo-call.service';

/** RedisService comes from the global ServiceProviderModule. No organization is involved. */
@Module({
  controllers: [DemoCallController],
  providers: [DemoCallService],
})
export class DemoCallModule {}
