import { Global, Module } from '@nestjs/common';
import { TrialController } from './trial.controller';
import { TrialJobsService } from './trial-jobs.service';
import { TrialMailService } from './trial-mail.service';
import { TrialService } from './trial.service';

/**
 * The free month and the lock when it ends. Global: signing in starts a trial and the admin console
 * changes one. AccessGuard is registered in AuthModule, after the session and permission guards.
 */
@Global()
@Module({
  controllers: [TrialController],
  providers: [TrialService, TrialMailService, TrialJobsService],
  exports: [TrialService, TrialMailService],
})
export class TrialModule {}
