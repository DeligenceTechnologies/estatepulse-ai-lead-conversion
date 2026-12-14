import { BadRequestException, Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import type { AuthContext } from '@/auth/auth.types';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import { AdminAiService, AI_ORG_FILTERS, AI_ORG_SORTS, type AiOrgFilter, type AiOrgSort } from './admin-ai.service';
import { AdminSystemService, SYSTEM_RANGES, type SystemRange } from './admin-system.service';
import { AdminDashboardService, DASHBOARD_RANGES, type DashboardRange } from './admin-dashboard.service';
import { CheckAiModelDto, CreateAiPriceDto, SetOrgAiBudgetDto, UpdateAiPriceDto, UpdateAiSettingsDto } from './dto/ai.dto';
import { AdminActivityService, SECURITY_KINDS, SECURITY_PAGE_SIZES } from './admin-activity.service';
import { AdminDemoCallsService, DEMO_PAGE_SIZES, DEMO_STATUSES, type DemoStatus } from './admin-demo-calls.service';
import { AdminOrganizationsService, ORG_PAGE_SIZES, ORG_SORTS, ORG_STATUSES, type OrgSort, type OrgStatusFilter } from './admin-organizations.service';
import { AdminSearchService, SEARCH_MAX } from './admin-search.service';
import {
  AdminLeadsService,
  LEAD_FLAGS,
  LEAD_PAGE_SIZES,
  LEAD_SORTS,
  LEAD_SOURCE_RE,
  LEAD_STAGES,
  LEAD_TEMPS,
  type LeadFlag,
  type LeadSort,
  type LeadStage,
  type LeadTempFilter,
} from './admin-leads.service';
import {
  AdminMessagingService,
  CALL_STATUSES,
  LOG_KINDS,
  LOG_PAGE_SIZES,
  MESSAGING_ORG_FILTERS,
  MESSAGING_ORG_SORTS,
  TEXT_STATUSES,
  type LogKind,
  type MessagingOrgFilter,
  type MessagingOrgSort,
} from './admin-messaging.service';
import { AdminSuspensionService } from './admin-suspension.service';
import { AdminUsersService, USER_PAGE_SIZES, USER_ROLES, USER_SORTS, USER_STATUSES, type UserRoleFilter, type UserSort, type UserStatusFilter } from './admin-users.service';
import { ReactivateAccountDto, SuspendAccountDto } from './dto/suspension.dto';
import { AdminService } from './admin.service';
import { CreateAdminDto } from './dto/create-admin.dto';
import { PlatformAdminGuard } from './platform-admin.guard';

/** The admin console's API (served at /api/admin). RealtyVA staff only. */
@Controller('admin')
@UseGuards(PlatformAdminGuard)
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly dashboard: AdminDashboardService,
    private readonly searcher: AdminSearchService,
    private readonly demoCalls: AdminDemoCallsService,
    private readonly activity: AdminActivityService,
    private readonly organizations: AdminOrganizationsService,
    private readonly suspensions: AdminSuspensionService,
    private readonly users: AdminUsersService,
    private readonly leads: AdminLeadsService,
    private readonly messaging: AdminMessagingService,
    private readonly ai: AdminAiService,
    private readonly system: AdminSystemService,
  ) {}

  @Get('me')
  me(@CurrentAuth() auth: AuthContext) {
    return this.admin.me(auth);
  }

  /**
   * The platform overview across every customer organization. `days`: 1 (today), 7, 30 (default)
   * or 90. `tz`: the admin's IANA zone, for where days start (UTC when missing or unknown).
   */
  @Get('dashboard')
  overview(@Query('days') days?: string, @Query('tz') tz?: string) {
    return this.dashboard.overview(parseRange(days), knownZone(tz));
  }

  /** The homepage "Call me now" demo: requests, calls on our Telnyx account, talk time, balance. Same `days` and `tz` as the dashboard. */
  @Get('demo-calls')
  demoCallsOverview(@Query('days') days?: string, @Query('tz') tz?: string) {
    return this.demoCalls.overview(parseRange(days), knownZone(tz));
  }

  /** The console's search box: organizations, users and leads (at most 5 of each). */
  @Get('search')
  search(@Query('q') q?: string) {
    if (typeof q !== 'string') return this.searcher.search('');
    if (q.length > SEARCH_MAX) throw new BadRequestException(`q is at most ${SEARCH_MAX} characters.`);
    return this.searcher.search(q);
  }

  /**
   * Every homepage demo request, newest first, a page at a time. `status`: all | answered |
   * not_answered | in_progress | refused | failed. `q`: name, company, email or phone digits.
   * `days`: 1, 7, 30, 90 or all (default). `page` from 1; `pageSize`: 10, 25 (default), 50 or 100.
   */
  @Get('demo-calls/requests')
  demoCallRequests(
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('status') status?: string,
    @Query('q') q?: string,
    @Query('days') days?: string,
    @Query('tz') tz?: string,
  ) {
    const p = parsePage(page);
    const size = parsePageSize(pageSize, DEMO_PAGE_SIZES);
    const st = status === undefined || status === '' ? 'all' : status;
    if (!(DEMO_STATUSES as readonly string[]).includes(st)) {
      throw new BadRequestException(`status must be one of ${DEMO_STATUSES.join(', ')}.`);
    }
    if (typeof q === 'string' && q.length > 100) throw new BadRequestException('q is at most 100 characters.');
    return this.demoCalls.list({
      page: p,
      pageSize: size,
      status: st as DemoStatus,
      q: typeof q === 'string' ? q : '',
      days: days === undefined || days === '' || days === 'all' ? null : parseRange(days),
      tz: knownZone(tz),
    });
  }

  /** Website traffic, account activity and the security status. Same `days` and `tz` as the dashboard. */
  @Get('activity')
  activityOverview(@Query('days') days?: string, @Query('tz') tz?: string) {
    return this.activity.overview(parseRange(days), knownZone(tz));
  }

  /**
   * The security log a page at a time. `kind`: one of the event kinds, or all (default). `q`: an
   * address (from its start), email or path. `days`: 1, 7, 30, 90 or all (default).
   */
  @Get('activity/security')
  securityEvents(
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('kind') kind?: string,
    @Query('q') q?: string,
    @Query('days') days?: string,
    @Query('tz') tz?: string,
  ) {
    const k = kind === undefined || kind === '' || kind === 'all' ? null : kind;
    if (k !== null && !(SECURITY_KINDS as string[]).includes(k)) {
      throw new BadRequestException(`kind must be all or one of ${SECURITY_KINDS.join(', ')}.`);
    }
    if (typeof q === 'string' && q.length > 100) throw new BadRequestException('q is at most 100 characters.');
    return this.activity.events({
      page: parsePage(page),
      pageSize: parsePageSize(pageSize, SECURITY_PAGE_SIZES),
      kind: k as (typeof SECURITY_KINDS)[number] | null,
      q: typeof q === 'string' ? q : '',
      days: days === undefined || days === '' || days === 'all' ? null : parseRange(days),
      tz: knownZone(tz),
    });
  }

  /**
   * Customer organizations a page at a time. `status`: all (default) | active | inactive. `sort`:
   * newest (default) | oldest | name | leads | leads_30d | members | active. `q`: organization name,
   * a member's name or email, or an organization id.
   */
  @Get('organizations')
  listOrganizations(
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('status') status?: string,
    @Query('sort') sort?: string,
    @Query('q') q?: string,
  ) {
    const st = status === undefined || status === '' ? 'all' : status;
    if (!(ORG_STATUSES as readonly string[]).includes(st)) throw new BadRequestException(`status must be one of ${ORG_STATUSES.join(', ')}.`);
    const so = sort === undefined || sort === '' ? 'newest' : sort;
    if (!(ORG_SORTS as readonly string[]).includes(so)) throw new BadRequestException(`sort must be one of ${ORG_SORTS.join(', ')}.`);
    if (typeof q === 'string' && q.length > 100) throw new BadRequestException('q is at most 100 characters.');
    return this.organizations.list({
      page: parsePage(page),
      pageSize: parsePageSize(pageSize, ORG_PAGE_SIZES),
      status: st as OrgStatusFilter,
      sort: so as OrgSort,
      q: typeof q === 'string' ? q : '',
    });
  }

  /** One organization: owner, settings, lead and outreach numbers, members, integrations, recent leads and activity. */
  @Get('organizations/:id')
  organization(@Param('id') id: string) {
    return this.organizations.detail(id);
  }

  /** Suspends a customer organization: nobody can sign in and nothing goes out to its leads. Emails its members unless `notify` is false. */
  @Post('organizations/:id/suspend')
  @HttpCode(HttpStatus.OK)
  suspendOrganization(@Param('id') id: string, @Body() dto: SuspendAccountDto, @CurrentAuth() auth: AuthContext) {
    return this.suspensions.suspendOrganization(id, dto, auth);
  }

  @Post('organizations/:id/reactivate')
  @HttpCode(HttpStatus.OK)
  reactivateOrganization(@Param('id') id: string, @Body() dto: ReactivateAccountDto, @CurrentAuth() auth: AuthContext) {
    return this.suspensions.reactivateOrganization(id, dto, auth);
  }

  /**
   * Leads across customer organizations, a page at a time. Tabs (stage): all, new, working, booked,
   * lost, review. Filters: temperature, flag, source (provider code or MANUAL), org, days. `q` matches
   * a name, email, organization, phone digits or a lead id.
   */
  @Get('leads')
  listLeads(
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('stage') stage?: string,
    @Query('temperature') temperature?: string,
    @Query('flag') flag?: string,
    @Query('source') source?: string,
    @Query('org') org?: string,
    @Query('days') days?: string,
    @Query('sort') sort?: string,
    @Query('q') q?: string,
  ) {
    if (source !== undefined && source !== '' && !LEAD_SOURCE_RE.test(source)) throw new BadRequestException('source is a lead source code such as WEBHOOK, or MANUAL.');
    return this.leads.list({
      page: parsePage(page),
      pageSize: parsePageSize(pageSize, LEAD_PAGE_SIZES),
      stage: oneOf('stage', stage, LEAD_STAGES, 'all') as LeadStage,
      temperature: oneOf('temperature', temperature, LEAD_TEMPS, 'all') as LeadTempFilter,
      flag: oneOf('flag', flag, LEAD_FLAGS, 'all') as LeadFlag,
      source: source || null,
      orgId: parseOrgId(org),
      days: days === undefined || days === '' || days === 'all' ? null : parseRange(days),
      sort: oneOf('sort', sort, LEAD_SORTS, 'newest') as LeadSort,
      q: parseQ(q),
    });
  }

  /** The cards above the leads list: new leads, reached, speed to first contact, booked, for the last `days`. */
  @Get('leads/summary')
  leadsSummary(@Query('days') days?: string, @Query('org') org?: string) {
    return this.leads.summary(parseRange(days), parseOrgId(org));
  }

  /**
   * SMS and calls across customer organizations for the last `days` (1, 7, 30, 90; `tz` buckets the
   * chart): volumes and rates against the period before, why texts fail, how calls end, Telnyx accounts.
   */
  @Get('messaging')
  messagingOverview(@Query('days') days?: string, @Query('tz') tz?: string, @Query('org') org?: string) {
    return this.messaging.overview(parseRange(days), knownZone(tz), parseOrgId(org));
  }

  /** Each organization's Telnyx account and texting and calling in the period. Filters: all, attention, active, no_account. */
  @Get('messaging/organizations')
  messagingOrganizations(
    @Query('days') days?: string,
    @Query('tz') tz?: string,
    @Query('filter') filter?: string,
    @Query('sort') sort?: string,
    @Query('q') q?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.messaging.organizations(parseRange(days), knownZone(tz), {
      filter: oneOf('filter', filter, MESSAGING_ORG_FILTERS, 'all') as MessagingOrgFilter,
      sort: oneOf('sort', sort, MESSAGING_ORG_SORTS, 'texts') as MessagingOrgSort,
      q: parseQ(q).trim(),
      page: parsePage(page),
      pageSize: parsePageSize(pageSize, LOG_PAGE_SIZES),
    });
  }

  /** Every text (kind=texts) or call (kind=calls) in the period, newest first. Lead phones masked; text bodies cut to a preview. */
  @Get('messaging/log')
  messagingLog(
    @Query('kind') kind?: string,
    @Query('status') status?: string,
    @Query('days') days?: string,
    @Query('tz') tz?: string,
    @Query('org') org?: string,
    @Query('q') q?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const k = oneOf('kind', kind, LOG_KINDS, 'texts') as LogKind;
    return this.messaging.log(
      {
        kind: k,
        status: oneOf('status', status, k === 'texts' ? TEXT_STATUSES : CALL_STATUSES, 'all'),
        days: parseRange(days),
        orgId: parseOrgId(org),
        q: parseQ(q),
        page: parsePage(page),
        pageSize: parsePageSize(pageSize, LOG_PAGE_SIZES),
      },
      knownZone(tz),
    );
  }

  /** Database, Redis, queues, background jobs, API traffic and third parties, checked now. */
  @Get('system')
  systemStatus(@Query('hours') hours?: string) {
    const h = Number(hours);
    return this.system.status((SYSTEM_RANGES as readonly number[]).includes(h) ? (h as SystemRange) : 6);
  }

  /** Puts a queue's failed jobs back to run. */
  @Post('system/queues/:name/retry')
  @HttpCode(HttpStatus.OK)
  retryFailedJobs(@CurrentAuth() auth: AuthContext, @Param('name') name: string) {
    return this.system.retryFailed(auth, name);
  }

  /** Puts one failed job back to run. */
  @Post('system/queues/:name/jobs/:jobId/retry')
  @HttpCode(HttpStatus.OK)
  retryFailedJob(@CurrentAuth() auth: AuthContext, @Param('name') name: string, @Param('jobId') jobId: string) {
    return this.system.retryJob(auth, name, jobId.slice(0, 100));
  }

  /** Deletes a queue's failed jobs. */
  @Post('system/queues/:name/clear-failed')
  @HttpCode(HttpStatus.OK)
  clearFailedJobs(@CurrentAuth() auth: AuthContext, @Param('name') name: string) {
    return this.system.clearFailed(auth, name);
  }

  /** Stops workers taking new jobs from a queue; resume starts them again. */
  @Post('system/queues/:name/pause')
  @HttpCode(HttpStatus.OK)
  pauseQueue(@CurrentAuth() auth: AuthContext, @Param('name') name: string) {
    return this.system.setPaused(auth, name, true);
  }

  @Post('system/queues/:name/resume')
  @HttpCode(HttpStatus.OK)
  resumeQueue(@CurrentAuth() auth: AuthContext, @Param('name') name: string) {
    return this.system.setPaused(auth, name, false);
  }

  /**
   * Ask RealtyVA across customer offices for the last `days` (1, 7, 30, 90): spend, questions, models,
   * answer quality and tools, plus this month against the allowances.
   */
  @Get('ai')
  aiOverview(@Query('days') days?: string, @Query('tz') tz?: string) {
    return this.ai.overview(parseRange(days), knownZone(tz));
  }

  /** The provider, model and effort that answer, the API keys' state (never the keys) and the allowances. */
  @Get('ai/settings')
  aiSettings() {
    return this.ai.settings();
  }

  /** Changes take effect on the next message in every office. Each change is audited. */
  @Patch('ai/settings')
  updateAiSettings(@CurrentAuth() auth: AuthContext, @Body() body: UpdateAiSettingsDto) {
    return this.ai.updateSettings(auth, body);
  }

  /** Asks the provider whether the key in the .env can use a model. Free: no tokens are spent. */
  @Post('ai/check')
  @HttpCode(HttpStatus.OK)
  checkAiModel(@Body() body: CheckAiModelDto) {
    return this.ai.checkModel(body.provider, body.model);
  }

  /** What each model costs us; every request is costed with this list. */
  @Get('ai/prices')
  aiPrices() {
    return this.ai.prices();
  }

  @Post('ai/prices')
  createAiPrice(@CurrentAuth() auth: AuthContext, @Body() body: CreateAiPriceDto) {
    return this.ai.createPrice(auth, body);
  }

  @Patch('ai/prices/:id')
  updateAiPrice(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateAiPriceDto) {
    return this.ai.updatePrice(auth, id, body);
  }

  @Delete('ai/prices/:id')
  deleteAiPrice(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.ai.deletePrice(auth, id);
  }

  /** Each office's assistant month against its allowance. Filters: all, active, near, over, custom, off. */
  @Get('ai/organizations')
  aiOrganizations(@Query('filter') filter?: string, @Query('sort') sort?: string, @Query('q') q?: string, @Query('page') page?: string, @Query('pageSize') pageSize?: string) {
    return this.ai.organizations({
      filter: oneOf('filter', filter, AI_ORG_FILTERS, 'all') as AiOrgFilter,
      sort: oneOf('sort', sort, AI_ORG_SORTS, 'spend') as AiOrgSort,
      q: parseQ(q),
      page: parsePage(page),
      pageSize: parsePageSize(pageSize, [25, 50, 100]),
    });
  }

  /** Staff's own monthly allowance for one office, in place of its plan's; null goes back to the plan's. */
  @Patch('ai/organizations/:orgId/budget')
  setAiBudget(@CurrentAuth() auth: AuthContext, @Param('orgId', ParseUUIDPipe) orgId: string, @Body() body: SetOrgAiBudgetDto) {
    return this.ai.setOrgBudget(auth, orgId, body.monthlyBudgetUsd ?? null);
  }

  /** One lead's full story: details, calls, texts, follow-ups, meetings and status changes. Phone masked. */
  @Get('leads/:id')
  leadDetail(@Param('id') id: string) {
    return this.leads.detail(id);
  }

  /**
   * Customer users, a page at a time. Tabs: all, active, suspended (their own account or their
   * organization's), never_signed_in, unverified. `q` matches a name, email, organization name,
   * or a user or organization id.
   */
  @Get('users')
  listUsers(
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('status') status?: string,
    @Query('role') role?: string,
    @Query('sort') sort?: string,
    @Query('q') q?: string,
  ) {
    return this.users.list({
      page: parsePage(page),
      pageSize: parsePageSize(pageSize, USER_PAGE_SIZES),
      status: oneOf('status', status, USER_STATUSES, 'all') as UserStatusFilter,
      role: oneOf('role', role, USER_ROLES, 'all') as UserRoleFilter,
      sort: oneOf('sort', sort, USER_SORTS, 'newest') as UserSort,
      q: parseQ(q),
    });
  }

  /** One user: profile, organization, roles, workload, signed-in devices, activity and suspensions. */
  @Get('users/:id')
  userDetail(@Param('id') id: string) {
    return this.users.detail(id);
  }

  /** Ends every session of the user, on every device. */
  @Post('users/:id/sign-out')
  @HttpCode(HttpStatus.OK)
  signOutUser(@Param('id') id: string, @CurrentAuth() auth: AuthContext) {
    return this.users.signOutEverywhere(id, auth);
  }

  /** Emails the user a password reset link, the one "Forgot password" sends. */
  @Post('users/:id/password-reset')
  @HttpCode(HttpStatus.OK)
  sendUserPasswordReset(@Param('id') id: string, @CurrentAuth() auth: AuthContext) {
    return this.users.sendPasswordReset(id, auth);
  }

  /** Suspends one member of a customer organization; the rest of it carries on. Emails them unless `notify` is false. */
  @Post('users/:id/suspend')
  @HttpCode(HttpStatus.OK)
  suspendUser(@Param('id') id: string, @Body() dto: SuspendAccountDto, @CurrentAuth() auth: AuthContext) {
    return this.suspensions.suspendUser(id, dto, auth);
  }

  @Post('users/:id/reactivate')
  @HttpCode(HttpStatus.OK)
  reactivateUser(@Param('id') id: string, @Body() dto: ReactivateAccountDto, @CurrentAuth() auth: AuthContext) {
    return this.suspensions.reactivateUser(id, dto, auth);
  }

  @Get('admins')
  listAdmins() {
    return this.admin.listAdmins();
  }

  @Post('admins')
  createAdmin(@Body() dto: CreateAdminDto) {
    return this.admin.createAdmin(dto);
  }
}

/** An IANA zone both Node and Postgres know, else UTC. */
function knownZone(tz: string | undefined): string {
  if (!tz || tz.length > 64 || !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){0,2}$/.test(tz)) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
}

/** `days` as the dashboard takes it: 1 (today), 7, 30 (default) or 90. */
/** A query value that must be one of `allowed`; missing or empty means `fallback`. */
function oneOf(name: string, value: string | undefined, allowed: readonly string[], fallback: string): string {
  const v = value === undefined || value === '' ? fallback : value;
  if (!allowed.includes(v)) throw new BadRequestException(`${name} must be one of ${allowed.join(', ')}.`);
  return v;
}

function parseOrgId(org: string | undefined): string | null {
  if (org === undefined || org === '') return null;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(org)) throw new BadRequestException('org must be an organization id.');
  return org;
}

function parseQ(q: string | undefined): string {
  if (typeof q !== 'string') return '';
  if (q.length > 100) throw new BadRequestException('q is at most 100 characters.');
  return q;
}

function parseRange(days: string | undefined): DashboardRange {
  const range = days === undefined || days === '' ? 30 : Number(days);
  if (!(DASHBOARD_RANGES as readonly number[]).includes(range)) {
    throw new BadRequestException(`days must be one of ${DASHBOARD_RANGES.join(', ')}.`);
  }
  return range as DashboardRange;
}

function parsePage(page: string | undefined): number {
  const p = page === undefined || page === '' ? 1 : Number(page);
  if (!Number.isInteger(p) || p < 1 || p > 100_000) throw new BadRequestException('page must be a whole number from 1.');
  return p;
}

/** One of the allowed page sizes; 25 when not given. */
function parsePageSize(pageSize: string | undefined, allowed: readonly number[]): number {
  const size = pageSize === undefined || pageSize === '' ? 25 : Number(pageSize);
  if (!allowed.includes(size)) throw new BadRequestException(`pageSize must be one of ${allowed.join(', ')}.`);
  return size;
}
