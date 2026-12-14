import { BadRequestException, Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import type { AuthContext } from '@/auth/auth.types';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import { AdminDashboardService, DASHBOARD_RANGES, type DashboardRange } from './admin-dashboard.service';
import { AdminActivityService, SECURITY_KINDS, SECURITY_PAGE_SIZES } from './admin-activity.service';
import { AdminDemoCallsService, DEMO_PAGE_SIZES, DEMO_STATUSES, type DemoStatus } from './admin-demo-calls.service';
import { AdminOrganizationsService, ORG_PAGE_SIZES, ORG_SORTS, ORG_STATUSES, type OrgSort, type OrgStatusFilter } from './admin-organizations.service';
import { AdminSearchService, SEARCH_MAX } from './admin-search.service';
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
