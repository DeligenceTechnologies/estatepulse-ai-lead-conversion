import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import type { AuthContext } from '@/auth/auth.types';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import { AdminBillingService } from './admin-billing.service';
import { CreateCreditPackDto, GrantCreditsDto, MarginQueryDto, RemoveCreditsDto, UpdateBillingPlanDto, UpdateBillingSettingsDto, UpdateCreditPackDto } from './dto/billing.dto';
import { PlatformAdminGuard } from './platform-admin.guard';

/**
 * Pricing and AI credits in the admin console (served at /api/admin/billing). RealtyVA staff only.
 * Every change is audited and applies to all organizations within seconds, without a release.
 */
@Controller('admin/billing')
@UseGuards(PlatformAdminGuard)
export class AdminBillingController {
  constructor(private readonly billing: AdminBillingService) {}

  /** Plans, credit packs and the credit settings. */
  @Get('pricing')
  pricing() {
    return this.billing.pricing();
  }

  @Patch('plans/:key')
  updatePlan(@CurrentAuth() auth: AuthContext, @Param('key') key: string, @Body() body: UpdateBillingPlanDto) {
    return this.billing.updatePlan(auth, key, body);
  }

  @Post('packs')
  createPack(@CurrentAuth() auth: AuthContext, @Body() body: CreateCreditPackDto) {
    return this.billing.createPack(auth, body);
  }

  @Patch('packs/:id')
  updatePack(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateCreditPackDto) {
    return this.billing.updatePack(auth, id, body);
  }

  @Delete('packs/:id')
  deletePack(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.billing.deletePack(auth, id);
  }

  @Patch('settings')
  updateSettings(@CurrentAuth() auth: AuthContext, @Body() body: UpdateBillingSettingsDto) {
    return this.billing.updateSettings(auth, body);
  }

  /** Credits charged against real AI cost: `days` is 7, 30 (default) or 90. */
  @Get('margin')
  margin(@Query() query: MarginQueryDto) {
    return this.billing.margin(query.days === '7' ? 7 : query.days === '90' ? 90 : 30);
  }

  /** One organization's balance by lot and its ledger, newest first. */
  @Get('organizations/:id/credits')
  organizationCredits(@Param('id', ParseUUIDPipe) id: string, @Query('page') page?: string) {
    return this.billing.organizationCredits(id, Number(page) > 0 ? Number(page) : 1);
  }

  @Post('organizations/:id/credits/grant')
  @HttpCode(HttpStatus.OK)
  grantCredits(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: GrantCreditsDto) {
    return this.billing.grantCredits(auth, id, body);
  }

  @Post('organizations/:id/credits/remove')
  @HttpCode(HttpStatus.OK)
  removeCredits(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: RemoveCreditsDto) {
    return this.billing.removeCredits(auth, id, body);
  }
}
