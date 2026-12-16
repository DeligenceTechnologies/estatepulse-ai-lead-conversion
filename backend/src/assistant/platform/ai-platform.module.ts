import { Module } from '@nestjs/common';
import { AiKeys } from './ai-keys';
import { AiPlatformService } from './ai-platform.service';

/** The assistant's platform-wide setup (provider, model, prices, allowances), shared by the assistant and the admin console. */
@Module({
  providers: [AiKeys, AiPlatformService],
  exports: [AiPlatformService],
})
export class AiPlatformModule {}
