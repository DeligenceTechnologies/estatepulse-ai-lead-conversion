import { Controller, Get, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import type { AuthContext } from '@/auth/auth.types';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import { AdminAuditService, AUDIT_ACTORS, AUDIT_PAGE_SIZES, AUDIT_RANGES, CATEGORY_KEYS, type AuditFilters, type AuditRange } from './admin-audit.service';
import { PlatformAdminGuard } from './platform-admin.guard';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const oneOf = <T extends string>(v: string | undefined, list: readonly T[]): T | null => (list.includes(v as T) ? (v as T) : null);
const uuid = (v?: string) => (v && UUID.test(v) ? v : null);

function filters(q: Record<string, string | undefined>): AuditFilters {
  return {
    range: oneOf(q.range, Object.keys(AUDIT_RANGES) as AuditRange[]) ?? '7d',
    category: oneOf(q.category, CATEGORY_KEYS),
    actor: oneOf(q.actor, AUDIT_ACTORS),
    orgId: uuid(q.orgId),
    userId: uuid(q.userId),
    action: q.action && /^[a-z0-9_.]{1,100}$/.test(q.action) ? q.action : null,
    q: (q.q ?? '').slice(0, 100),
  };
}

/** The audit log in the admin console (served at /api/admin/audit). RealtyVA staff only. */
@Controller('admin/audit')
@UseGuards(PlatformAdminGuard)
export class AdminAuditController {
  constructor(private readonly audit: AdminAuditService) {}

  @Get()
  list(@Query() q: Record<string, string | undefined>) {
    const page = Math.max(1, Math.min(10_000, Number.parseInt(q.page ?? '1', 10) || 1));
    const size = (AUDIT_PAGE_SIZES as readonly number[]).find((n) => n === Number(q.pageSize)) ?? 50;
    return this.audit.list(filters(q), page, size, q.order === 'asc' ? 'asc' : 'desc');
  }

  @Get('export')
  export(@CurrentAuth() auth: AuthContext, @Query() q: Record<string, string | undefined>) {
    return this.audit.export(auth, filters(q));
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.audit.get(id);
  }
}
