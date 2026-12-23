import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import type { AuthContext } from '@/auth/auth.types';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import { CreateSupportTicketDto, SupportMessageDto } from './dto/support.dto';
import { SupportService, type CustomerTicketFilter } from './support.service';
import { AllowWithoutAccess } from '@/trial/allow-without-access.decorator';

const FILTERS: CustomerTicketFilter[] = ['active', 'closed', 'all'];

/**
 * Help & support in the customer app (served at /api/v1/support). Every signed-in person may ask
 * for help, so no permission is required; what each one sees is scoped in SupportService.
 */
@Controller('v1/support')
@AllowWithoutAccess()
export class SupportController {
  constructor(private readonly support: SupportService) {}

  @Get('summary')
  summary(@CurrentAuth() auth: AuthContext) {
    return this.support.summary(auth);
  }

  @Get('tickets')
  list(@CurrentAuth() auth: AuthContext, @Query('status') status?: string) {
    return this.support.list(auth, FILTERS.includes(status as CustomerTicketFilter) ? (status as CustomerTicketFilter) : 'active');
  }

  @Post('tickets')
  create(@CurrentAuth() auth: AuthContext, @Body() dto: CreateSupportTicketDto, @Headers('user-agent') userAgent?: string) {
    return this.support.create(auth, dto, userAgent);
  }

  @Get('tickets/:id')
  get(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.support.get(auth, id);
  }

  @Post('tickets/:id/messages')
  @HttpCode(HttpStatus.OK)
  reply(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SupportMessageDto) {
    return this.support.reply(auth, id, dto.message);
  }

  @Post('tickets/:id/resolve')
  @HttpCode(HttpStatus.OK)
  resolve(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.support.resolve(auth, id);
  }
}
