import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import type { AuthContext } from '@/auth/auth.types';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import { StaffCreateTicketDto, StaffSupportMessageDto, SupportMacroDto, UpdateSupportTicketDto } from '@/support/dto/support.dto';
import { SUPPORT_PRIORITIES, SUPPORT_TOPICS } from '@/support/support.constants';
import { CONTACT_TOPICS } from './admin-support.topics';
import { AdminSupportService, ENQUIRY_FILTERS, SUPPORT_PAGE_SIZES, SUPPORT_VIEWS, type EnquiryFilter, type SupportView } from './admin-support.service';
import { PlatformAdminGuard } from './platform-admin.guard';

const oneOf = <T extends string>(v: string | undefined, list: readonly T[], fallback: T): T => (list.includes(v as T) ? (v as T) : fallback);
const orNull = <T extends string>(v: string | undefined, list: readonly T[]): T | null => (list.includes(v as T) ? (v as T) : null);
const page = (v?: string) => Math.max(1, Math.min(10_000, Number.parseInt(v ?? '1', 10) || 1));
const size = (v?: string) => (SUPPORT_PAGE_SIZES as readonly number[]).find((n) => n === Number(v)) ?? 25;
const text = (v?: string) => (v ?? '').slice(0, 100);

/** Support in the admin console (served at /api/admin/support). RealtyVA staff only. */
@Controller('admin/support')
@UseGuards(PlatformAdminGuard)
export class AdminSupportController {
  constructor(private readonly support: AdminSupportService) {}

  @Get('counts')
  counts(@CurrentAuth() auth: AuthContext) {
    return this.support.counts(auth);
  }

  @Get('stats')
  stats() {
    return this.support.stats();
  }

  @Get('staff')
  staff() {
    return this.support.staff();
  }

  @Get('tickets')
  list(@CurrentAuth() auth: AuthContext, @Query() q: Record<string, string | undefined>) {
    return this.support.list(auth, {
      view: oneOf<SupportView>(q.view, SUPPORT_VIEWS, 'open'),
      q: text(q.q),
      topic: orNull(q.topic, SUPPORT_TOPICS),
      priority: orNull(q.priority, SUPPORT_PRIORITIES),
      page: page(q.page),
      pageSize: size(q.pageSize),
    });
  }

  @Post('tickets')
  create(@CurrentAuth() auth: AuthContext, @Body() dto: StaffCreateTicketDto) {
    return this.support.create(auth, dto);
  }

  @Get('tickets/:id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.support.get(id);
  }

  @Patch('tickets/:id')
  update(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateSupportTicketDto) {
    return this.support.update(auth, id, dto);
  }

  @Post('tickets/:id/messages')
  @HttpCode(HttpStatus.OK)
  reply(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: StaffSupportMessageDto) {
    return this.support.reply(auth, id, dto);
  }

  @Get('organizations/:orgId/members')
  members(@Param('orgId', ParseUUIDPipe) orgId: string) {
    return this.support.members(orgId);
  }

  @Get('macros')
  macros() {
    return this.support.macros();
  }

  @Post('macros')
  createMacro(@CurrentAuth() auth: AuthContext, @Body() dto: SupportMacroDto) {
    return this.support.createMacro(auth, dto);
  }

  @Patch('macros/:id')
  updateMacro(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SupportMacroDto) {
    return this.support.updateMacro(auth, id, dto);
  }

  @Delete('macros/:id')
  deleteMacro(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.support.deleteMacro(auth, id);
  }

  @Get('enquiries')
  enquiries(@Query() q: Record<string, string | undefined>) {
    return this.support.enquiries({
      filter: oneOf<EnquiryFilter>(q.filter, ENQUIRY_FILTERS, 'new'),
      topic: orNull(q.topic, CONTACT_TOPICS),
      q: text(q.q),
      page: page(q.page),
      pageSize: size(q.pageSize),
    });
  }

  @Post('enquiries/:id/handled')
  @HttpCode(HttpStatus.OK)
  handled(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.support.setEnquiryHandled(auth, id, true);
  }

  @Delete('enquiries/:id/handled')
  unhandled(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.support.setEnquiryHandled(auth, id, false);
  }
}
