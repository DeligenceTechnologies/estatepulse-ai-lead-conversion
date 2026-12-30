import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '@/audit/audit.service';
import type { AuthContext } from '@/auth/auth.types';
import { isPlanKey, PLAN_KEYS, type PlanKey } from '@/billing/billing-plans';
import { BillingCatalogService } from '@/billing/credits/billing-catalog.service';
import { CreditLedgerService } from '@/billing/credits/credit-ledger.service';
import { PrismaService } from '@/common/prisma/prisma.service';
import { AdminDashboardService } from './admin-dashboard.service';
import type { CreateCreditPackDto, GrantCreditsDto, RemoveCreditsDto, UpdateBillingPlanDto, UpdateBillingSettingsDto, UpdateCreditPackDto } from './dto/billing.dto';

const DAY_MS = 86_400_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LEDGER_PAGE = 50;

function changes<T extends Record<string, unknown>>(before: T, after: Partial<T>): Record<string, { from: unknown; to: unknown }> {
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const [key, to] of Object.entries(after)) {
    if (to === undefined) continue;
    const from = before[key];
    if (JSON.stringify(from) !== JSON.stringify(to)) out[key] = { from, to };
  }
  return out;
}

/**
 * Pricing in the admin console: what each plan and credit pack costs and includes, the settings that turn AI
 * cost into credits, and an organization's credits (its balance, its ledger, a grant or a correction by staff).
 * A change applies to every organization within seconds, with no release, and each one is audited with who made it.
 */
@Injectable()
export class AdminBillingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalog: BillingCatalogService,
    private readonly ledger: CreditLedgerService,
    private readonly audit: AuditService,
    private readonly dashboard: AdminDashboardService,
  ) {}

  // ---------------------------------------------------------------- pricing

  async pricing() {
    const [plans, packs, settings] = await Promise.all([
      this.prisma.billingPlan.findMany({ orderBy: { sortOrder: 'asc' } }),
      this.prisma.creditPack.findMany({ orderBy: [{ sortOrder: 'asc' }, { creditsTenths: 'asc' }] }),
      this.prisma.billingSettings.findUnique({ where: { id: 1 } }),
    ]);
    return {
      plans: plans.map((p) => ({
        key: p.key,
        name: p.name,
        description: p.description,
        priceCents: p.priceCents,
        currency: p.currency.toLowerCase(),
        usersIncluded: p.usersIncluded,
        creditsTenths: p.creditsTenths,
        features: Array.isArray(p.features) ? p.features : [],
        active: p.active,
        recommended: p.recommended,
        hasStripePrice: !!p.stripePriceId,
        updatedAt: p.updatedAt.toISOString(),
      })),
      packs: packs.map((p) => ({
        id: p.id,
        creditsTenths: p.creditsTenths,
        priceCents: p.priceCents,
        currency: p.currency.toLowerCase(),
        validMonths: p.validMonths,
        sortOrder: p.sortOrder,
        active: p.active,
        hasStripePrice: !!p.stripePriceId,
        updatedAt: p.updatedAt.toISOString(),
      })),
      settings: settings
        ? {
            creditValueMicros: settings.creditValueMicros,
            roundingStepTenths: settings.roundingStepTenths,
            extraUserPriceCents: settings.extraUserPriceCents,
            extraUserCreditsTenths: settings.extraUserCreditsTenths,
            reminderLevels: settings.reminderLevels,
            assistantPausePercent: settings.assistantPausePercent,
            trialDays: settings.trialDays,
            trialUsers: settings.trialUsers,
            creditsEnforced: settings.creditsEnforced,
            updatedAt: settings.updatedAt.toISOString(),
            updatedBy: settings.updatedBy,
          }
        : null,
    };
  }

  async updatePlan(auth: AuthContext, key: string, dto: UpdateBillingPlanDto) {
    if (!isPlanKey(key)) throw new NotFoundException(`No plan "${key}". Plans: ${PLAN_KEYS.join(', ')}.`);
    const current = await this.prisma.billingPlan.findUnique({ where: { key } });
    if (!current) throw new NotFoundException(`The ${key} plan is missing from the catalog.`);
    if (key === 'trial' && dto.priceCents) throw new BadRequestException('The free trial has no price.');
    if (key !== 'trial' && dto.priceCents === 0) throw new BadRequestException('A paid plan needs a price above 0.');
    if (key === 'trial' && dto.active === false) throw new BadRequestException('The trial is switched off with TRIAL_MODE, not here.');
    const diff = changes(
      { ...current, features: Array.isArray(current.features) ? current.features : [] } as unknown as Record<string, unknown>,
      dto as unknown as Record<string, unknown>,
    );
    if (Object.keys(diff).length === 0) return this.pricing();
    // A Stripe price cannot be edited: a new amount needs a new one, made when payments are set up for it.
    const priceChanged = 'priceCents' in diff;
    await this.prisma.$transaction(async (tx) => {
      if (dto.recommended === true) await tx.billingPlan.updateMany({ where: { key: { not: key } }, data: { recommended: false } });
      await tx.billingPlan.update({
        where: { key },
        data: { ...dto, features: dto.features as unknown as Prisma.InputJsonValue | undefined, ...(priceChanged && { stripePriceId: null }), updatedBy: auth.userId },
      });
      await this.record(tx, auth, 'billing.plan_updated', 'billing_plan', current.id, { plan: key satisfies PlanKey, changes: diff });
    });
    this.catalog.invalidate();
    return this.pricing();
  }

  async createPack(auth: AuthContext, dto: CreateCreditPackDto) {
    await this.prisma.$transaction(async (tx) => {
      const pack = await tx.creditPack.create({ data: { ...dto, updatedBy: auth.userId } });
      await this.record(tx, auth, 'billing.pack_added', 'credit_pack', pack.id, { ...dto });
    });
    this.catalog.invalidate();
    return this.pricing();
  }

  async updatePack(auth: AuthContext, id: string, dto: UpdateCreditPackDto) {
    const current = await this.prisma.creditPack.findUnique({ where: { id } });
    if (!current) throw new NotFoundException('That credit pack does not exist.');
    const diff = changes(current as unknown as Record<string, unknown>, dto as unknown as Record<string, unknown>);
    if (Object.keys(diff).length === 0) return this.pricing();
    await this.prisma.$transaction(async (tx) => {
      await tx.creditPack.update({ where: { id }, data: { ...dto, ...('priceCents' in diff && { stripePriceId: null }), updatedBy: auth.userId } });
      await this.record(tx, auth, 'billing.pack_updated', 'credit_pack', id, { changes: diff });
    });
    this.catalog.invalidate();
    return this.pricing();
  }

  /** A pack that was ever bought is kept for the record and only taken off sale. */
  async deletePack(auth: AuthContext, id: string) {
    const current = await this.prisma.creditPack.findUnique({ where: { id }, select: { id: true, creditsTenths: true, priceCents: true, _count: { select: { lots: true } } } });
    if (!current) throw new NotFoundException('That credit pack does not exist.');
    if (current._count.lots > 0) throw new ConflictException('This pack has been bought, so it is kept for the record. Take it off sale instead.');
    await this.prisma.$transaction(async (tx) => {
      await tx.creditPack.delete({ where: { id } });
      await this.record(tx, auth, 'billing.pack_removed', 'credit_pack', id, { creditsTenths: current.creditsTenths, priceCents: current.priceCents });
    });
    this.catalog.invalidate();
    return this.pricing();
  }

  async updateSettings(auth: AuthContext, dto: UpdateBillingSettingsDto) {
    const current = await this.prisma.billingSettings.findUnique({ where: { id: 1 } });
    if (!current) throw new NotFoundException('The billing settings row is missing.');
    const next = { ...dto, ...(dto.reminderLevels && { reminderLevels: [...dto.reminderLevels].sort((a, b) => b - a) }) };
    const diff = changes(current as unknown as Record<string, unknown>, next as unknown as Record<string, unknown>);
    if (Object.keys(diff).length === 0) return this.pricing();
    await this.prisma.$transaction(async (tx) => {
      await tx.billingSettings.update({ where: { id: 1 }, data: { ...next, ...('extraUserPriceCents' in diff && { extraUserStripePriceId: null }), updatedBy: auth.userId } });
      await this.record(tx, auth, 'billing.settings_updated', 'billing_settings', null, { changes: diff });
    });
    this.catalog.invalidate();
    return this.pricing();
  }

  // ---------------------------------------------------------------- one organization's credits

  async organizationCredits(orgId: string, page = 1) {
    await this.customer(orgId);
    const skip = (Math.max(1, Math.floor(page)) - 1) * LEDGER_PAGE;
    const [status, rows, total, month] = await Promise.all([
      this.ledger.status(orgId),
      this.prisma.creditTransaction.findMany({
        where: { orgId },
        orderBy: [{ createdAt: 'desc' }, { balanceAfterTenths: 'asc' }],
        skip,
        take: LEDGER_PAGE,
        select: { id: true, kind: true, amountTenths: true, balanceAfterTenths: true, costMicros: true, actorType: true, actorId: true, reason: true, createdAt: true, lot: { select: { id: true, kind: true } } },
      }),
      this.prisma.creditTransaction.count({ where: { orgId } }),
      this.prisma.creditCharge.aggregate({
        where: { orgId, createdAt: { gte: new Date(Date.now() - 30 * DAY_MS) } },
        _sum: { costMicros: true, creditsTenths: true, chargedTenths: true },
        _count: true,
      }),
    ]);
    return {
      ...status,
      last30Days: { messages: month._count, costMicros: month._sum.costMicros ?? 0, creditsTenths: month._sum.creditsTenths ?? 0, chargedTenths: month._sum.chargedTenths ?? 0 },
      ledger: {
        page: Math.max(1, Math.floor(page)),
        pageSize: LEDGER_PAGE,
        total,
        rows: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString(), lotKind: r.lot.kind, lotId: r.lot.id, lot: undefined })),
      },
    };
  }

  async grantCredits(auth: AuthContext, orgId: string, dto: GrantCreditsDto) {
    await this.customer(orgId);
    const result = await this.ledger.grant({
      orgId,
      kind: 'staff_grant',
      tenths: dto.creditsTenths,
      expiresAt: new Date(Date.now() + dto.validDays * DAY_MS),
      idempotencyKey: `staff:${dto.requestId}`,
      actorType: 'staff',
      actorId: auth.userId,
      reason: dto.reason,
    });
    if (result.created) {
      this.audit.quietly({
        orgId,
        actorType: 'user',
        actorId: auth.userId,
        action: 'billing.credits_granted',
        entityType: 'credit_lot',
        entityId: result.lotId ?? undefined,
        payload: { creditsTenths: dto.creditsTenths, validDays: dto.validDays, reason: dto.reason, by: 'realtyva_staff' },
      });
    }
    return { granted: result.created, ...(await this.organizationCredits(orgId)) };
  }

  async removeCredits(auth: AuthContext, orgId: string, dto: RemoveCreditsDto) {
    await this.customer(orgId);
    const lot = await this.prisma.creditLot.findFirst({ where: { id: dto.lotId, orgId }, select: { id: true } });
    if (!lot) throw new NotFoundException('That lot of credits does not belong to this organization.');
    const result = await this.ledger.remove({ orgId, lotId: dto.lotId, tenths: dto.creditsTenths, kind: dto.kind, idempotencyKey: `staff:${dto.requestId}`, actorId: auth.userId, reason: dto.reason });
    if (result.created) {
      this.audit.quietly({
        orgId,
        actorType: 'user',
        actorId: auth.userId,
        action: dto.kind === 'refund' ? 'billing.credits_refunded' : 'billing.credits_adjusted',
        entityType: 'credit_lot',
        entityId: dto.lotId,
        payload: { removedTenths: result.removedTenths, asked: dto.creditsTenths, reason: dto.reason, by: 'realtyva_staff' },
      });
    }
    return { removedTenths: result.removedTenths, ...(await this.organizationCredits(orgId)) };
  }

  // ---------------------------------------------------------------- margin

  /**
   * Credits charged against what the AI really cost RealtyVA: per day and per organization. While credits are
   * only measured, "credits" is what each message would have cost; "charged" is what was actually taken.
   */
  async margin(days: 7 | 30 | 90) {
    const since = new Date(Date.now() - days * DAY_MS);
    const staff = await this.dashboard.staffOrgIds();
    const settings = await this.catalog.settings();
    const [totals, byDay, byOrg, byModel] = await Promise.all([
      this.prisma.$queryRaw<{ messages: bigint; cost: bigint; credits: bigint; charged: bigint; orgs: bigint }[]>`
        SELECT COUNT(*) AS messages, COALESCE(SUM(cost_micros), 0) AS cost, COALESCE(SUM(credits_tenths), 0) AS credits,
               COALESCE(SUM(charged_tenths), 0) AS charged, COUNT(DISTINCT organization_id) AS orgs
        FROM credit_charges WHERE created_at >= ${since} AND organization_id <> ALL(${staff}::uuid[])`,
      this.prisma.$queryRaw<{ day: Date; messages: bigint; cost: bigint; credits: bigint; charged: bigint }[]>`
        SELECT date_trunc('day', created_at) AS day, COUNT(*) AS messages, COALESCE(SUM(cost_micros), 0) AS cost,
               COALESCE(SUM(credits_tenths), 0) AS credits, COALESCE(SUM(charged_tenths), 0) AS charged
        FROM credit_charges WHERE created_at >= ${since} AND organization_id <> ALL(${staff}::uuid[])
        GROUP BY 1 ORDER BY 1`,
      this.prisma.$queryRaw<{ organization_id: string; name: string; messages: bigint; cost: bigint; credits: bigint; charged: bigint }[]>`
        SELECT c.organization_id, o.name, COUNT(*) AS messages, COALESCE(SUM(c.cost_micros), 0) AS cost,
               COALESCE(SUM(c.credits_tenths), 0) AS credits, COALESCE(SUM(c.charged_tenths), 0) AS charged
        FROM credit_charges c JOIN organizations o ON o.id = c.organization_id
        WHERE c.created_at >= ${since} AND c.organization_id <> ALL(${staff}::uuid[])
        GROUP BY 1, 2 ORDER BY SUM(c.cost_micros) DESC LIMIT 50`,
      this.prisma.$queryRaw<{ provider: string; model: string; requests: bigint; cost: bigint }[]>`
        SELECT provider, model, COUNT(*) AS requests, COALESCE(SUM(cost_micros), 0) AS cost
        FROM ai_usage_events
        WHERE created_at >= ${since} AND charge_id IS NOT NULL AND status = 'SUCCESS' AND organization_id <> ALL(${staff}::uuid[])
        GROUP BY 1, 2 ORDER BY SUM(cost_micros) DESC NULLS LAST LIMIT 20`,
    ]);
    const n = (v: bigint | number | null | undefined) => Number(v ?? 0);
    const t = totals[0];
    const messages = n(t?.messages);
    return {
      days,
      creditValueMicros: settings.creditValueMicros,
      enforced: settings.creditsEnforced,
      totals: {
        messages,
        organizations: n(t?.orgs),
        costMicros: n(t?.cost),
        creditsTenths: n(t?.credits),
        chargedTenths: n(t?.charged),
        // The two numbers pricing is tuned on.
        avgCreditsTenthsPerMessage: messages ? Math.round((n(t?.credits) / messages) * 10) / 10 : 0,
        avgCostMicrosPerMessage: messages ? Math.round(n(t?.cost) / messages) : 0,
      },
      byDay: byDay.map((r) => ({ day: r.day.toISOString().slice(0, 10), messages: n(r.messages), costMicros: n(r.cost), creditsTenths: n(r.credits), chargedTenths: n(r.charged) })),
      byOrganization: byOrg.map((r) => ({ orgId: r.organization_id, name: r.name, messages: n(r.messages), costMicros: n(r.cost), creditsTenths: n(r.credits), chargedTenths: n(r.charged) })),
      byModel: byModel.map((r) => ({ provider: r.provider, model: r.model, requests: n(r.requests), costMicros: n(r.cost) })),
    };
  }

  // ---------------------------------------------------------------- helpers

  /** A customer organization; RealtyVA's own staff organization has no credits to manage. */
  private async customer(orgId: string): Promise<void> {
    if (!UUID.test(orgId) || (await this.dashboard.staffOrgIds()).includes(orgId)) throw new NotFoundException('Organization not found.');
    if (!(await this.prisma.organization.findUnique({ where: { id: orgId }, select: { id: true } }))) throw new NotFoundException('Organization not found.');
  }

  private record(tx: Prisma.TransactionClient, auth: AuthContext, action: string, entityType: string, entityId: string | null, payload: Record<string, unknown>) {
    return this.audit.record(
      { orgId: auth.organizationId, actorType: 'user', actorId: auth.userId, action, entityType, entityId: entityId ?? undefined, payload: payload as unknown as Prisma.InputJsonObject },
      tx,
    );
  }
}
