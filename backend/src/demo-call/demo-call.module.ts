import { Module } from '@nestjs/common';
import { DemoCallController } from './demo-call.controller';
import { DemoCallLogService } from './demo-call-log.service';
import { DemoCallService } from './demo-call.service';
import { DemoScenarioService } from './demo-scenario.service';
import { DemoToolsService } from './demo-tools.service';

/** RedisService and PrismaService come from the global ServiceProviderModule. No organization is involved. */
@Module({
  controllers: [DemoCallController],
  providers: [DemoCallService, DemoScenarioService, DemoToolsService, DemoCallLogService],
})
export class DemoCallModule {}
