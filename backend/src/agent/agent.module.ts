import { Module } from '@nestjs/common';
import { TelnyxModule } from '@/telnyx/telnyx.module';
import { AgentController } from './agent.controller';

@Module({
  imports: [TelnyxModule],
  controllers: [AgentController],
})
export class AgentModule {}
