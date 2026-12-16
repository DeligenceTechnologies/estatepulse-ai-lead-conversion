import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma, type ActorType } from '@prisma/client';
import { AuditService } from '@/audit/audit.service';
import type { AuthContext } from '@/auth/auth.types';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import { AdapterRegistry } from '@/integrations/adapters/adapter.registry';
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
  system: ['system', 'audit', 'admin'],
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

/** What an event was done to, by name, for the console. `link` is a console page for it. */
export interface AuditSubject {
  name: string;
  detail: string | null;
  link: { kind: 'organization' | 'user' | 'ticket'; id: string } | null;
}

/** Names for providers that have no adapter (Nango-only, or older ones). */
const PROVIDER_NAMES: Record<string, string> = {
  'google-sheet': 'Google Sheets',
  'google-mail': 'Gmail',
  'google-calendar': 'Google Calendar',
  'cal-com-v2': 'Cal.com',
  'follow-up-boss': 'Follow Up Boss',
  boldtrail: 'BoldTrail',
};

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
    private readonly adapters: AdapterRegistry,
  ) {}

  /** "cal-com-v2" → "Cal.com": the adapter's own name, else the code made readable. */
  private providerName(provider: unknown): string | null {
    if (typeof provider !== 'string' || !provider) return null;
    return this.adapters.get(provider)?.displayName ?? PROVIDER_NAMES[provider] ?? provider.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  }

  /**
   * What each event was done to, by name: the integration and account, the person, the
   * organization, the ticket. Looked up now, so it reads well even when the event's payload is
   * thin; when the record is gone, the payload's own copy (or nothing) is used. Leads are never
   * named: the console does not show customers' leads.
   */
  private async subjects(rows: { entityType: string; entityId: string | null; payload: Prisma.JsonValue }[]): Promise<(AuditSubject | null)[]> {
    const ids = (type: string) => [...new Set(rows.filter((r) => r.entityType === type && r.entityId).map((r) => r.entityId!))];
    const [connections, users, orgs, tickets, messages, sources, macros, webhooks] = await Promise.all([
      ids('integration_connection').length
        ? this.prisma.integrationConnection.findMany({ where: { id: { in: ids('integration_connection') } }, select: { id: true, provider: true, accountName: true, accountEmail: true } })
        : [],
      ids('user').length ? this.prisma.user.findMany({ where: { id: { in: ids('user') } }, select: { id: true, firstName: true, lastName: true, email: true } }) : [],
      ids('organization').length ? this.prisma.organization.findMany({ where: { id: { in: ids('organization') } }, select: { id: true, name: true } }) : [],
      ids('support_ticket').length ? this.prisma.supportTicket.findMany({ where: { id: { in: ids('support_ticket') } }, select: { id: true, number: true, subject: true } }) : [],
      ids('contact_message').length ? this.prisma.contactMessage.findMany({ where: { id: { in: ids('contact_message') } }, select: { id: true, name: true, email: true } }) : [],
      ids('lead_source').length ? this.prisma.leadSource.findMany({ where: { id: { in: ids('lead_source') } }, select: { id: true, name: true, provider: true } }) : [],
      ids('support_macro').length ? this.prisma.supportMacro.findMany({ where: { id: { in: ids('support_macro') } }, select: { id: true, title: true } }) : [],
      ids('custom_webhook').length ? this.prisma.customWebhook.findMany({ where: { id: { in: ids('custom_webhook') } }, select: { id: true, leadSource: { select: { name: true } } } }) : [],
    ]);
    const byId = <T extends { id: string }>(list: T[]) => new Map(list.map((x) => [x.id, x]));
    const conn = byId(connections);
    const user = byId(users);
    const org = byId(orgs);
    const ticket = byId(tickets);
    const message = byId(messages);
    const source = byId(sources);
    const macro = byId(macros);
    const webhook = byId(webhooks);

    return rows.map(({ entityType, entityId, payload }): AuditSubject | null => {
      const p = (payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {}) as Record<string, unknown>;
      const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
      const id = entityId ?? '';
      switch (entityType) {
        case 'integration_connection': {
          const c = conn.get(id);
          const name = this.providerName(c?.provider ?? p.provider);
          return name ? { name, detail: c?.accountName || c?.accountEmail || str(p.account), link: null } : null;
        }
        case 'integration_provider':
        case 'nango_integration': {
          const results = Array.isArray(p.results) ? (p.results as { provider?: unknown }[]) : null;
          if (results?.length) return { name: results.map((x) => this.providerName(x.provider)).filter(Boolean).join(', '), detail: null, link: null };
          const name = this.providerName(p.provider) ?? str(p.uniqueKey);
          return name ? { name, detail: str(p.displayName), link: null } : null;
        }
        case 'email': {
          const to = Array.isArray(p.to) ? (p.to as unknown[]).map(String) : [];
          const name = str(p.subject);
          return name ? { name: `“${name}”`, detail: to.length ? `To ${to.slice(0, 2).join(', ')}${to.length > 2 ? ` +${to.length - 2}` : ''}` : null, link: null } : null;
        }
        case 'user': {
          const u = user.get(id);
          if (!u) return null;
          return { name: `${u.firstName} ${u.lastName}`.trim() || u.email, detail: u.email, link: { kind: 'user', id } };
        }
        case 'organization': {
          const o = org.get(id);
          return o ? { name: o.name, detail: null, link: { kind: 'organization', id } } : null;
        }
        case 'support_ticket': {
          const t = ticket.get(id);
          const number = t?.number ?? (typeof p.number === 'number' ? p.number : null);
          return number ? { name: `Ticket #${number}`, detail: t?.subject ?? null, link: { kind: 'ticket', id } } : null;
        }
        case 'contact_message': {
          const m = message.get(id);
          return m ? { name: m.name, detail: m.email, link: null } : null;
        }
        case 'lead_source': {
          const s = source.get(id);
          return s ? { name: s.name, detail: s.provider === 'FILE_UPLOAD' ? 'File upload' : this.providerName(s.provider.toLowerCase()), link: null } : null;
        }
        case 'custom_webhook': {
          const name = str(p.name) ?? webhook.get(id)?.leadSource.name ?? null;
          return name ? { name, detail: 'Custom webhook', link: null } : null;
        }
        case 'support_macro': {
          const title = str(p.title) ?? macro.get(id)?.title ?? null;
          return title ? { name: title, detail: 'Saved reply', link: null } : null;
        }
        case 'ai_model_price': {
          const name = str(p.label) ?? str(p.model);
          return name ? { name, detail: str(p.model) !== name ? str(p.model) : null, link: null } : null;
        }
        case 'queue': {
          const q = str(p.queue);
          return q ? { name: `${q[0].toUpperCase()}${q.slice(1)} queue`, detail: null, link: null } : null;
        }
        default:
          return null;
      }
    });
  }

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
        const providerCode = q.toLowerCase().replace(/[\s.]+/g, '-');
        const providers = this.adapters
          .all()
          .filter((a) => a.displayName.toLowerCase().includes(q.toLowerCase()) || a.provider.includes(providerCode))
          .map((a) => a.provider);
        const [people, connections] = await Promise.all([
          this.prisma.user.findMany({
            where: { OR: [{ email: { contains: q, mode: 'insensitive' } }, { firstName: { contains: q, mode: 'insensitive' } }, { lastName: { contains: q, mode: 'insensitive' } }] },
            select: { id: true },
            take: 200,
          }),
          // An integration by its name ("hubspot", "Cal.com") or the account connected.
          this.prisma.integrationConnection.findMany({
            where: { OR: [{ provider: { in: providers } }, { provider: { contains: providerCode } }, { accountName: { contains: q, mode: 'insensitive' } }, { accountEmail: { contains: q, mode: 'insensitive' } }] },
            select: { id: true },
            take: 500,
          }),
        ]);
        const action = q.toLowerCase().replace(/\s+/g, '_');
        and.push({
          OR: [
            { action: { contains: action, mode: 'insensitive' } },
            { entityType: { contains: action, mode: 'insensitive' } },
            { organization: { name: { contains: q, mode: 'insensitive' } } },
            ...(people.length ? [{ actorId: { in: people.map((p) => p.id) } }, { entityType: 'user', entityId: { in: people.map((p) => p.id) } }] : []),
            ...(connections.length ? [{ entityType: 'integration_connection', entityId: { in: connections.map((c) => c.id) } }] : []),
            ...[...new Set([...providers, providerCode])].map((code) => ({ payload: { path: ['provider'], equals: code } })),
          ],
        });
      }
    }
    return { AND: and };
  }

  /** Names for the actors, offices and subjects on a page of rows. */
  private async decorate<T extends { actorType: ActorType; actorId: string | null; orgId: string | null; action: string; entityType: string; entityId: string | null; payload: Prisma.JsonValue }>(
    rows: T[],
    staff: string[],
  ) {
    const userIds = [...new Set(rows.map((r) => r.actorId).filter((x): x is string => !!x))];
    const orgIds = [...new Set(rows.map((r) => r.orgId).filter((x): x is string => !!x))];
    const [users, orgs, subjects] = await Promise.all([
      userIds.length ? this.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, firstName: true, lastName: true, email: true } }) : [],
      orgIds.length ? this.prisma.organization.findMany({ where: { id: { in: orgIds } }, select: { id: true, name: true } }) : [],
      this.subjects(rows),
    ]);
    const u = new Map(users.map((x) => [x.id, x]));
    const o = new Map(orgs.map((x) => [x.id, x.name]));
    const staffSet = new Set(staff);
    return rows.map((r, i) => {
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
        subject: subjects[i],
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
          select: { id: true, action: true, createdAt: true, actorType: true, actorId: true, orgId: true, entityType: true, entityId: true, payload: true },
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
        subject: cell(e.subject ? [e.subject.name, e.subject.detail].filter(Boolean).join(' · ') : ''),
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
