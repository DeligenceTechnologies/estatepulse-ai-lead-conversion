import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Patch, Post, Query } from '@nestjs/common';
import type { AuthContext } from '@/auth/auth.types';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import { AppError } from '@/common/errors/app-error';
import { RequirePermissions } from '@/role/decorators/require-permissions.decorator';
import { PERMISSIONS } from '@/role/permissions';
import { AiUsageLogService, type UsageQuery } from './ai-usage-log.service';
import { SaveApiKeyDto, SetModelDto, SetUsageModeDto, UsageHistoryQueryDto, UsageQueryDto } from './dto/ai-settings.dto';
import { AiConnectionService } from './ai-connection.service';

/** The longest range one usage query may cover. */
const MAX_RANGE_DAYS = 366;
const DEFAULT_RANGE_DAYS = 30;
const DAY_MS = 86_400_000;

/**
 * The organization's AI connection (bring your own key): whose API key answers everyone in the organization. Anyone
 * signed in may see which AI the organization runs on; only those who may update the organization (owners)
 * change it. Every route acts on the caller's own organization; none takes an organization or user id. A saved key
 * is never sent back: responses carry a hint ("sk-ant-…x9Qa"), and only to those who manage it.
 */
@Controller('v1/ai-settings')
@RequirePermissions(PERMISSIONS.ORGANIZATION_UPDATE)
export class AiSettingsController {
  constructor(private readonly connection: AiConnectionService) {}

  /** Open to every signed-in user (an empty list replaces the class's organization.update). */
  @Get()
  @RequirePermissions()
  get(@CurrentAuth() auth: AuthContext) {
    return this.connection.view(auth);
  }

  /** Connects or replaces the organization's key, after checking it with the provider. Rationed per organization. */
  @Post('api-key')
  saveKey(@CurrentAuth() auth: AuthContext, @Body() body: SaveApiKeyDto) {
    return this.connection.saveKey(auth, body);
  }

  @Delete('api-key')
  removeKey(@CurrentAuth() auth: AuthContext) {
    return this.connection.removeKey(auth);
  }

  /** Checks the organization's key with its provider again (a free lookup, no tokens). Rationed per organization. */
  @Post('test-connection')
  @HttpCode(HttpStatus.OK)
  test(@CurrentAuth() auth: AuthContext) {
    return this.connection.testConnection(auth);
  }

  @Patch('usage-mode')
  setMode(@CurrentAuth() auth: AuthContext, @Body() body: SetUsageModeDto) {
    return this.connection.setMode(auth, body.mode);
  }

  @Patch('model')
  setModel(@CurrentAuth() auth: AuthContext, @Body() body: SetModelDto) {
    return this.connection.setModel(auth, body.model);
  }
}

/**
 * Tokens used per request, as the providers reported them. scope=organization (everyone in the organization) needs
 * organization.read; the default is the caller's own requests.
 */
@Controller('v1/ai-usage')
@RequirePermissions(PERMISSIONS.ASSISTANT_USE)
export class AiUsageController {
  constructor(private readonly usage: AiUsageLogService) {}

  @Get('summary')
  summary(@CurrentAuth() auth: AuthContext, @Query() query: UsageQueryDto) {
    return this.usage.summary(auth.organizationId, auth.userId, usageQuery(auth, query), timeZone(query.tz));
  }

  @Get('history')
  history(@CurrentAuth() auth: AuthContext, @Query() query: UsageHistoryQueryDto) {
    return this.usage.history(auth.organizationId, auth.userId, {
      ...usageQuery(auth, query),
      page: query.page ?? 1,
      pageSize: query.pageSize ?? 20,
      mode: query.mode,
      status: query.status,
    });
  }
}

function usageQuery(auth: AuthContext, query: UsageQueryDto): UsageQuery {
  const scope = query.scope ?? 'me';
  if (scope === 'organization' && !auth.permissions.includes(PERMISSIONS.ORGANIZATION_READ)) {
    throw new AppError('FORBIDDEN', "You can see your own AI usage only. The organization's usage needs the View organization permission.");
  }
  const to = query.to ? new Date(query.to) : new Date();
  const from = query.from ? new Date(query.from) : new Date(to.getTime() - DEFAULT_RANGE_DAYS * DAY_MS);
  if (!(from < to)) throw new AppError('VALIDATION_ERROR', 'The start date must be before the end date.');
  if (to.getTime() - from.getTime() > MAX_RANGE_DAYS * DAY_MS) throw new AppError('VALIDATION_ERROR', `Pick a range of at most ${MAX_RANGE_DAYS} days.`);
  return { scope, from, to };
}

/** A time zone Postgres and Intl both know; anything else falls back to UTC. */
function timeZone(tz?: string): string {
  if (!tz || !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){0,2}$|^UTC$/.test(tz)) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
}
