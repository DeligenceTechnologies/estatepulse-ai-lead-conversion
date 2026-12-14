import { Module } from '@nestjs/common';
import { SupportNotifier } from './support-notifier.service';
import { SupportController } from './support.controller';
import { SupportService } from './support.service';

/** Help & support: customers' requests to RealtyVA (the admin console answers them through SupportNotifier). */
@Module({
  controllers: [SupportController],
  providers: [SupportService, SupportNotifier],
  exports: [SupportNotifier],
})
export class SupportModule {}
