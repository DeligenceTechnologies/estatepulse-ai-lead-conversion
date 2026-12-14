import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma, type ActorType } from '@prisma/client';
import { AuditService } from '@/audit/audit.service';
import type { AuthContext } from '@/auth/auth.types';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import { PLATFORM_ADMIN_PERMISSION } from './platform-admin';

/** What an action is about, from its prefix ("lead.created" is leads). */
export const AUDIT_CATEGORIES = {
  account: ['user', 'auth', 'slack'],
  organization: ['organization', 'role', 'member', 'team'],
  billing: ['billing', 'invoice', 'subscription'],
  leads: ['lead', 'file_import', 'primary_sync', 'conversation', 'outreach_batch', 'followup'],
  integrations: ['integration', 'nango', 'custom_webhook', 'calendar', 'delivery'],
  assistant: ['assistant', 'ai', 'chat', 'tool'],
  support: ['support'],
  system: ['system', 'audit'],
} as const satisfies Record<string, readonly string[]>;
export type AuditCategory = keyof typeof AUDIT_CATEGORIES | 'other';
export const CATEGORY_KEYS = [...(Object.keys(AUDIT_CATEGORIES) as (keyof typeof AUDIT_CATEGORIES)[]), 'other'] as const satisfies readonly AuditCategory[];
const KNOWN_PREFIXES: string[] = Object.values(AUDIT_CATEGORIES).flat();

export const AUDIT_ACTORS = ['staff', 'customer', 'automated'] as const;
export type AuditActor = (typeof AUDIT_ACTORS)[number];
export const AUDIT_RANGES = { '24h': 24, '7d': 24 * 7, '30d': 24 * 30, '90d': 24 * 90, all: null } as const;
export type AuditRange = keyof typeof AUDIT_RANGES;
export const AUDIT_PAGE_SIZES = [25, 50, 100] as const;
const EXPORT_MAX = 10_000;
const AUTOMATED: ActorType[] = ['ai', 'system', 'webhook'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AuditFilters {
  range: AuditRange;
  category: AuditCategory | null;
  actor: AuditActor | null;
  orgId: string | null;
  userId: string | null;
  action: string | null;
  q: string;
}

export function categoryOf(action: string): AuditCategory {
  const prefix = action.split('.')[0];
  for (const [k, list] of Object.entries(AUDIT_CATEGORIES)) if ((list as readonly string[]).includes(prefix)) return k as AuditCategory;
  return 'other';
}

/**
 * The admin console's Audit log: every change recorded by AuditService across all offices, with
 * who did it (RealtyVA staff, a customer, or the system), searchable and exportable.
 */
@Injectable()
export class AdminAuditService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private staffIds() {
    return this.prisma.user.findMany({ where: { roles: { some: { role: { permissions: { has: PLATFORM_ADMIN_PERMISSION } } } } }, select: { id: true } }).then((rows) => rows.map((r) => r.id));
  }

  private async where(f: AuditFilters, staff: string[], opts: { category?: boolean } = {}): Promise<Prisma.AuditLogWhereInput> {
    const and: Prisma.AuditLogWhereInput[] = [];
    const hours = AUDIT_RANGES[f.range];
    if (hours) and.push({ createdAt: { gte: new Date(Date.now() - hours * 3_600_000) } });
    if (f.orgId) and.push({ orgId: f.orgId });
    if (f.userId) and.push({ OR: [{ actorId: f.userId }, { entityType: 'user', entityId: f.userId }] });
    if (f.action) and.push({ action: f.action });
    if (opts.category !== false && f.category) {
      and.push(
        f.category === 'other'
          ? { NOT: { OR: KNOWN_PREFIXES.map((p) => ({ action: { startsWith: `${p}.` } })) } }
          : { OR: AUDIT_CATEGORIES[f.category].map((p) => ({ action: { startsWith: `${p}.` } })) },
      );
    }
    if (f.actor === 'staff') and.push({ actorType: 'user', actorId: { in: staff } });
    if (f.actor === 'customer') and.push({ actorType: 'user', OR: [{ actorId: null }, { actorId: { notIn: staff } }] });
    if (f.actor === 'automated') and.push({ actorType: { in: AUTOMATED } });
    const q = f.q.trim();
    if (q) {
      if (UUID.test(q)) and.push({ OR: [{ id: q }, { entityId: q }, { actorId: q }, { orgId: q }] });
      else {
        const people = await this.prisma.user.findMany({
          where: { OR: [{ email: { contains: q, mode: 'insensitive' } }, { firstName: { contains: q, mode: 'insensitive' } }, { lastName: { contains: q, mode: 'insensitive' } }] },
          select: { id: true },
          take: 200,
        });
        const action = q.toLowerCase().replace(/\s+/g, '_');
        and.push({
          OR: [
            { action: { contains: action, mode: 'insensitive' } },
            { entityType: { contains: action, mode: 'insensitive' } },
            { organization: { name: { contains: q, mode: 'insensitive' } } },
            ...(people.length ? [{ actorId: { in: people.map((p) => p.id) } }] : []),
          ],
        });
      }
    }
    return { AND: and };
  }

  /** Names for the actors and offices on a page of rows. */
  private async decorate<T extends { actorType: ActorType; actorId: string | null; orgId: string | null; action: string }>(rows: T[], staff: string[]) {
    const userIds = [...new Set(rows.map((r) => r.actorId).filter((x): x is string => !!x))];
    const orgIds = [...new Set(rows.map((r) => r.orgId).filter((x): x is string => !!x))];
    const [users, orgs] = await Promise.all([
      userIds.length ? this.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, firstName: true, lastName: true, email: true } }) : [],
      orgIds.length ? this.prisma.organization.findMany({ where: { id: { in: orgIds } }, select: { id: true, name: true } }) : [],
    ]);
    const u = new Map(users.map((x) => [x.id, x]));
    const o = new Map(orgs.map((x) => [x.id, x.name]));
    const staffSet = new Set(staff);
    return rows.map((r) => {
      const person = r.actorId ? u.get(r.actorId) : undefined;
      const kind = r.actorType === 'user' ? (r.actorId && staffSet.has(r.actorId) ? 'staff' : 'customer') : r.actorType;
      return {
        ...r,
        category: categoryOf(r.action),
        actor: {
          kind,
          id: r.actorId,
          name: person
            ? `${person.firstName} ${person.lastName}`.trim() || person.email
            : r.actorType === 'ai'
              ? 'RealtyVA AI'
              : r.actorType === 'webhook'
                ? 'Webhook'
                : r.actorType === 'system'
                  ? 'System'
                  : 'Deleted user',
          email: person?.email ?? null,
        },
        organization: r.orgId ? { id: r.orgId, name: o.get(r.orgId) ?? 'Deleted organization' } : null,
      };
    });
  }

  async list(f: AuditFilters, page: number, pageSize: number, order: 'asc' | 'desc' = 'desc') {
    const staff = await this.staffIds();
    const where = await this.where(f, staff);
    const [total, rows, facets] = await Promise.all([
      this.prisma.auditLog.count({ where }),
      this.prisma.auditLog.findMany({ where, orderBy: [{ createdAt: order }, { id: order }], skip: (page - 1) * pageSize, take: pageSize }),
      this.facets(f, staff),
    ]);
    return { total, page, pageSize, facets, events: await this.decorate(rows, staff) };
  }

  /** Events per category under the other filters, for the category chips. */
  private async facets(f: AuditFilters, staff: string[]) {
    const where = await this.where(f, staff, { category: false });
    const rows = await this.prisma.auditLog.groupBy({ by: ['action'], where, _count: true });
    const byCategory = Object.fromEntries(CATEGORY_KEYS.map((k) => [k, 0])) as Record<AuditCategory, number>;
    let total = 0;
    for (const r of rows) {
      byCategory[categoryOf(r.action)] += r._count;
      total += r._count;
    }
    const actions = rows
      .filter((r) => !f.category || categoryOf(r.action) === f.category)
      .map((r) => ({ action: r.action, count: r._count }))
      .sort((a, b) => b.count - a.count);
    return { total, byCategory, actions };
  }

  async get(id: string) {
    const row = await this.prisma.auditLog.findUnique({ where: { id } });
    if (!row) throw new AppError('NOT_FOUND', 'That event was not found.', undefined, HttpStatus.NOT_FOUND);
    const [event] = await this.decorate([row], await this.staffIds());
    // What else happened to the same thing, newest first.
    const related = row.entityId
      ? await this.prisma.auditLog.findMany({
          where: { entityType: row.entityType, entityId: row.entityId, id: { not: id } },
          orderBy: { createdAt: 'desc' },
          take: 10,
          select: { id: true, action: true, createdAt: true, actorType: true, actorId: true, orgId: true },
        })
      : [];
    return { event, related: await this.decorate(related, await this.staffIds()) };
  }

  /** The filtered events as flat rows for a CSV, newest first, at most EXPORT_MAX. The export is itself audited. */
  async export(auth: AuthContext, f: AuditFilters) {
    const staff = await this.staffIds();
    const where = await this.where(f, staff);
    const rows = await this.prisma.auditLog.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: EXPORT_MAX });
    const events = await this.decorate(rows, staff);
    this.audit.quietly({
      orgId: auth.organizationId,
      actorType: 'user',
      actorId: auth.userId,
      action: 'audit.exported',
      entityType: 'audit_log',
      payload: { rows: events.length, filters: { ...f } } as Prisma.InputJsonObject,
    });
    return {
      truncated: rows.length === EXPORT_MAX,
      rows: events.map((e) => ({
        time: e.createdAt.toISOString(),
        action: e.action,
        category: e.category,
        actor: cell(e.actor.name),
        actor_email: cell(e.actor.email ?? ''),
        actor_type: e.actor.kind,
        organization: cell(e.organization?.name ?? ''),
        organization_id: e.orgId ?? '',
        entity_type: e.entityType,
        entity_id: e.entityId ?? '',
        details: cell(e.payload ? JSON.stringify(e.payload) : ''),
        event_id: e.id,
      })),
    };
  }
}

/** Spreadsheet apps run a cell that starts with = + - @ as a formula; quote it so it stays text. */
function cell(v: string): string {
  return /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
}
