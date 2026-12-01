import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '@/common/prisma/prisma.service';
import { FEATURES } from '../billing-plans';
import { makeConfig, ORG_A, ORG_B } from '../billing-fakes.test';
import type { BillingEnv } from '../billing.config';
import { EntitlementService } from './entitlement.service';

type Sub = { orgId: string; plan: string; status: string; pastDueSince: Date | null };

function setup(subs: Sub[], members: Record<string, number>, env: Partial<BillingEnv> = { BILLING_ENFORCEMENT_ENABLED: true }) {
  const prisma = {
    subscription: { findUnique: vi.fn(async ({ where }: { where: { orgId: string } }) => subs.find((s) => s.orgId === where.orgId) ?? null) },
    user: { count: vi.fn(async ({ where }: { where: { orgId: string } }) => members[where.orgId] ?? 0) },
  };
  return new EntitlementService(prisma as unknown as PrismaService, makeConfig(env));
}

const response = (e: unknown) => (e as { getResponse(): { error: Record<string, unknown> } }).getResponse().error;
async function rejection(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected a rejection');
}

describe('EntitlementService', () => {
  it('gives an organization without a subscription the free plan', async () => {
    const e = await setup([], {}).get(ORG_A);
    expect(e.access.plan).toBe('FREE');
    expect(e.limits.maxMembers).toBe(1);
    expect(e.features).not.toContain(FEATURES.LEAD_AUTOMATION);
  });

  it('does not grant paid features on an incomplete (unpaid) subscription', async () => {
    const service = setup([{ orgId: ORG_A, plan: 'BUSINESS', status: 'incomplete', pastDueSince: null }], {});
    expect(await service.hasFeature(ORG_A, FEATURES.LEAD_AUTOMATION)).toBe(false);
  });

  it('enforces the member limit, and names the plan that would fit', async () => {
    const service = setup([{ orgId: ORG_A, plan: 'STARTER', status: 'active', pastDueSince: null }], { [ORG_A]: 3 });
    const error = await rejection(service.assertCanAddMembers(ORG_A));
    expect(response(error)).toMatchObject({ code: 'PLAN_LIMIT_REACHED', used: 3, max: 3, requiredPlan: 'PROFESSIONAL' });
  });

  it('lets a member in under the limit', async () => {
    const service = setup([{ orgId: ORG_A, plan: 'STARTER', status: 'active', pastDueSince: null }], { [ORG_A]: 2 });
    await expect(service.assertCanAddMembers(ORG_A)).resolves.toBeUndefined();
  });

  it('reads each organization’s own plan only', async () => {
    const service = setup(
      [
        { orgId: ORG_A, plan: 'FREE', status: 'active', pastDueSince: null },
        { orgId: ORG_B, plan: 'BUSINESS', status: 'active', pastDueSince: null },
      ],
      { [ORG_A]: 1, [ORG_B]: 1 },
    );
    expect(await service.hasFeature(ORG_B, FEATURES.ADVANCED_REPORTING)).toBe(true);
    expect(await service.hasFeature(ORG_A, FEATURES.ADVANCED_REPORTING)).toBe(false);
    await expect(service.assertCanAddMembers(ORG_A)).rejects.toBeDefined();
  });

  it('only logs, never blocks, while enforcement is off', async () => {
    const service = setup([], { [ORG_A]: 5 }, { BILLING_ENFORCEMENT_ENABLED: false });
    await expect(service.assertCanAddMembers(ORG_A)).resolves.toBeUndefined();
  });
});
