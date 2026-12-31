import { Module } from '@nestjs/common';
import { TelnyxModule } from '@/telnyx/telnyx.module';
import { MemberStatusService } from './member-status.service';
import { UserController } from './user.controller';

/** UserService itself is global (ServiceProviderModule). TelnyxModule brings ChatTakeoverService. */
@Module({
  imports: [TelnyxModule],
  controllers: [UserController],
  providers: [MemberStatusService],
})
export class UserModule {}
