import { Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import type { AuthContext } from '@/auth/auth.types';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import { ownLeadRows, ownLeadsOnly } from '@/lead/lead-scope';
import { RequirePermissions } from '@/role/decorators/require-permissions.decorator';
import { PERMISSIONS } from '@/role/permissions';
import { CreateSequenceDto, EnrollLeadsDto, LeadFilterDto, MatchingLeadsQueryDto, ReplaceStepsDto, UpdateSequenceDto } from './dto/sequence.dto';
import { FollowupService } from './followup.service';
import { AllowWithoutAccess } from '@/trial/allow-without-access.decorator';

@Controller('v1/sequences')
export class FollowupController {
  constructor(private readonly followup: FollowupService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.FOLLOWUP_VIEW)
  list(@CurrentAuth() auth: AuthContext) {
    return this.followup.listSequences(auth.organizationId, ownLeadRows(auth));
  }

  @Get('enrollments')
  @RequirePermissions(PERMISSIONS.FOLLOWUP_VIEW)
  enrollments(@CurrentAuth() auth: AuthContext, @Query('limit', new ParseIntPipe({ optional: true })) limit?: number) {
    return this.followup.listEnrollments(auth.organizationId, limit ?? 100, ownLeadRows(auth));
  }

  /** One lead in a sequence, step by step, for the panel a row of "Leads in sequences" opens. */
  @Get('enrollments/:id')
  @RequirePermissions(PERMISSIONS.FOLLOWUP_VIEW)
  enrollment(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.followup.enrollmentJourney(auth.organizationId, id, ownLeadRows(auth));
  }

  /**
   * Whether texts and AI calls can go out for the office at all (sender-readiness.ts): the page's
   * banner when they cannot, so the owner knows why leads in sequences wait, and where to fix it.
   */
  @Get('readiness')
  @RequirePermissions(PERMISSIONS.FOLLOWUP_VIEW)
  readiness(@CurrentAuth() auth: AuthContext) {
    return this.followup.senderReadiness(auth.organizationId);
  }

  /**
   * Leads in Follow-up with nothing running (no live sequence, no callback ahead): Follow-ups →
   * Not in a sequence, so none of them waits unseen. The caller's own leads without lead.view_all.
   */
  @Get('not-running')
  @RequirePermissions(PERMISSIONS.FOLLOWUP_VIEW)
  notRunning(@CurrentAuth() auth: AuthContext, @Query('limit', new ParseIntPipe({ optional: true })) limit?: number) {
    return this.followup.notRunning(auth.organizationId, limit ?? 100, ownLeadsOnly(auth));
  }

  /** One lead's place for follow-up, for its page: the sequence it is in, or the live ones it may be added to and why not. */
  @Get('for-lead/:leadId')
  @RequirePermissions(PERMISSIONS.FOLLOWUP_VIEW)
  forLead(@CurrentAuth() auth: AuthContext, @Param('leadId', ParseUUIDPipe) leadId: string) {
    return this.followup.leadPlace(auth.organizationId, leadId, ownLeadsOnly(auth));
  }

  /** Leads in each category now, and in the ones asked for together (the builder's "N leads match now"). */
  @Get('matching')
  @RequirePermissions(PERMISSIONS.FOLLOWUP_VIEW)
  matching(@CurrentAuth() auth: AuthContext, @Query() query: MatchingLeadsQueryDto) {
    return this.followup.matchingLeads(auth.organizationId, query, ownLeadsOnly(auth));
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.FOLLOWUP_VIEW)
  get(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.followup.getSequence(auth.organizationId, id, ownLeadRows(auth));
  }

  @Post()
  @RequirePermissions(PERMISSIONS.FOLLOWUP_CREATE)
  create(@CurrentAuth() auth: AuthContext, @Body() body: CreateSequenceDto) {
    return this.followup.createSequence(auth.organizationId, body);
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.FOLLOWUP_EDIT)
  update(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateSequenceDto) {
    return this.followup.updateSequence(auth.organizationId, id, body);
  }

  @Put(':id/steps')
  @RequirePermissions(PERMISSIONS.FOLLOWUP_EDIT)
  replaceSteps(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: ReplaceStepsDto) {
    return this.followup.replaceSteps(auth.organizationId, id, body, auth.userId ?? null);
  }

  @Delete(':id')
  @AllowWithoutAccess()
  @RequirePermissions(PERMISSIONS.FOLLOWUP_DELETE)
  archive(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.followup.archiveSequence(auth.organizationId, id);
  }

  @Post('preview')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.FOLLOWUP_VIEW)
  preview(@CurrentAuth() auth: AuthContext, @Body() body: LeadFilterDto) {
    return this.followup.previewFilter(auth.organizationId, body, ownLeadsOnly(auth));
  }

  @Post(':id/enroll')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.FOLLOWUP_EDIT)
  enroll(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: EnrollLeadsDto) {
    return this.followup.enrollLeads(auth.organizationId, id, body, auth.userId, ownLeadsOnly(auth));
  }

  @Post('enrollments/:id/stop')
  @AllowWithoutAccess()
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.FOLLOWUP_EDIT)
  stop(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.followup.stopEnrollment(auth.organizationId, id, auth.userId ?? null, ownLeadRows(auth));
  }
}
