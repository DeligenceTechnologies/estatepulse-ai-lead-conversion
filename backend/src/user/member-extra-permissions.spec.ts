import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/auth/auth.types';
import { ALL_PERMISSIONS, EVERYONE_PERMISSIONS, PERMISSIONS as P, effectivePermissions } from '@/role/permissions';
import { UserService } from './user.service';

/**
 * Permissions for one member alone (Team › Edit › Access): on top of their roles, only what a role
 * could give, and never more than the person giving them holds.
 */

describe('what a member gets alone', () => {
  const agentRole = { isSystem: false, permissions: [] as string[] };

  it('adds to their roles', () => {
    const held = effectivePermissions([agentRole], [P.FOLLOWUP_VIEW, P.FOLLOWUP_EDIT]);
    expect(held).toEqual(expect.arrayContaining([...EVERYONE_PERMISSIONS, P.FOLLOWUP_VIEW, P.FOLLOWUP_EDIT]));
  });

  it('never gives the Owner-only access (the whole office, assigning leads)', () => {
    const held = effectivePermissions([agentRole], [P.LEAD_VIEW_ALL, P.LEAD_ASSIGN, P.IMPORT_VIEW]);
    expect(held).toContain(P.IMPORT_VIEW);
    expect(held).not.toContain(P.LEAD_VIEW_ALL);
    expect(held).not.toContain(P.LEAD_ASSIGN);
  });

  it('changes nothing for an Owner or for RealtyVA staff', () => {
    expect(new Set(effectivePermissions([{ isSystem: true, permissions: [] }], [P.BILLING_VIEW]))).toEqual(new Set(ALL_PERMISSIONS));
    expect(effectivePermissions([{ isSystem: false, permissions: ['platform.admin'] }], [P.BILLING_VIEW])).toEqual(['platform.admin']);
  });
});

const ORG = 'org-1';
const ROLES: Record<string, { id: string; isSystem: boolean; permissions: string[] }> = {
  'r-owner': { id: 'r-owner', isSystem: true, permissions: [] },
  'r-agent': { id: 'r-agent', isSystem: false, permissions: [] },
  'r-team': { id: 'r-team', isSystem: false, permissions: [P.USER_VIEW, P.USER_EDIT, P.FOLLOWUP_VIEW] },
};
const auth = (userId: string, roleIds: string[], permissions: readonly string[]): AuthContext => ({
  userId,
  organizationId: ORG,
  sessionId: 's-1',
  roleIds,
  permissions: [...permissions],
});
const owner = auth('u-owner', ['r-owner'], ALL_PERMISSIONS);
const teamLead = auth('u-lead', ['r-team'], effectivePermissions([ROLES['r-team']]));

function setup(member: { roles: string[]; extra?: string[] }) {
  const update = vi.fn(async ({ data }: any) => ({ id: 'u-agent', email: 'a@office.test', roles: [], ...data }));
  const prisma = {
    role: { count: vi.fn(async ({ where }: any) => (where.id.in as string[]).filter((id) => ROLES[id]?.isSystem).length) },
    user: {
      findFirst: vi.fn(async () => ({
        orgId: ORG,
        status: 'active',
        email: 'a@office.test',
        phone: '+15125550100',
        acceptsLiveTransfers: false,
        extraPermissions: member.extra ?? [],
        roles: member.roles.map((id) => ({ role: ROLES[id] })),
        organization: { name: 'Office' },
      })),
    },
    $transaction: vi.fn(async (fn: any) => fn({ user: { update }, userSession: { updateMany: vi.fn() } })),
  };
  const audit = { record: vi.fn(async (_entry: any, _tx?: any) => undefined) };
  const service = new UserService(prisma as any, {} as any, {} as any, {} as any, audit as any, { get: () => undefined } as any, {} as any);
  return { service, update, audit };
}

describe('giving a member permissions alone', () => {
  it('an Owner gives any page; the page itself comes with an action on it, and the Owner-only is dropped', async () => {
    const { service, update } = setup({ roles: ['r-agent'] });
    await service.update('u-agent', ORG, { extraPermissions: [P.FOLLOWUP_EDIT, P.LEAD_VIEW_ALL, P.CALL_VIEW] }, owner);
    expect(update.mock.calls[0][0].data.extraPermissions).toEqual([P.FOLLOWUP_VIEW, P.FOLLOWUP_EDIT]);
  });

  it('an empty list takes them all away', async () => {
    const { service, update } = setup({ roles: ['r-agent'], extra: [P.BILLING_VIEW] });
    await service.update('u-agent', ORG, { extraPermissions: [] }, owner);
    expect(update.mock.calls[0][0].data.extraPermissions).toEqual([]);
  });

  it('leaves them as they are when the edit does not send the list', async () => {
    const { service, update } = setup({ roles: ['r-agent'], extra: [P.BILLING_VIEW] });
    await service.update('u-agent', ORG, { firstName: 'Rahul' }, owner);
    expect(update.mock.calls[0][0].data).not.toHaveProperty('extraPermissions');
  });

  it('nobody but an Owner gives more than they hold', async () => {
    const { service, update } = setup({ roles: ['r-agent'] });
    await expect(service.update('u-agent', ORG, { extraPermissions: [P.BILLING_VIEW] }, teamLead)).rejects.toThrow(ForbiddenException);
    await service.update('u-agent', ORG, { extraPermissions: [P.FOLLOWUP_VIEW] }, teamLead);
    expect(update.mock.calls[0][0].data.extraPermissions).toEqual([P.FOLLOWUP_VIEW]);
  });

  it('counts what a member was given alone: nobody changes someone with access they lack', async () => {
    const { service } = setup({ roles: ['r-agent'], extra: [P.BILLING_MANAGE] });
    await expect(service.update('u-agent', ORG, { firstName: 'Rahul' }, teamLead)).rejects.toThrow(ForbiddenException);
  });
});
