import { Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import type { AuthContext } from '@/auth/auth.types';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import { AllowWithoutAccess } from './allow-without-access.decorator';
import { TrialService } from './trial.service';

/** /api/access: how long the caller's organization may use RealtyVA. Everyone in it may read this. */
@Controller('access')
@AllowWithoutAccess()
export class TrialController {
  constructor(private readonly trials: TrialService) {}

  @Get()
  summary(@CurrentAuth() auth: AuthContext) {
    return this.trials.summary(auth.organizationId);
  }

  /** Someone pressed "Book a demo": staff see it in the admin console. It changes nothing about access. */
  @Post('demo-click')
  @HttpCode(HttpStatus.NO_CONTENT)
  async demoClick(@CurrentAuth() auth: AuthContext): Promise<void> {
    await this.trials.demoClicked(auth.organizationId);
  }
}
