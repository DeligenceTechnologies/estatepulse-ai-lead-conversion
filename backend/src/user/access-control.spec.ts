import { ForbiddenException } from '@nestjs/common';
import { UserSource } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/auth/auth.types';
import { hashPassword } from '@/common/utils/password';
import { OrganizationService } from '@/organization/organization.service';
import { ALL_PERMISSIONS, PERMISSIONS as P, type Permission } from '@/role/permissions';
import { RoleService } from '@/role/role.service';
import { UserService } from './user.service';

/**
 * The takeover paths found before launch: a member with a custom role (here "Manager") must not be
 * able to make themselves Owner, reset an Owner's password, widen their own role, or delete the
 * organization. Every refusal must come before anything is written.
 */

const ORG = 'org-1';
const ROLES = {
  owner: { id: 'r-owner', isSystem: true, permissions: [] as Permission[] },
  manager: {
    id: 'r-manager',
    isSystem: false,
    permissions: [P.USER_VIEW, P.USER_CREATE, P.USER_EDIT, P.USER_DELETE, P.ROLE_VIEW, P.ROLE_CREATE, P.ROLE_EDIT, P.ROLE_DELETE, P.LEAD_VIEW] as Permission[],
  },
  billing: { id: 'r-billing', isSystem: false, permissions: [P.BILLING_MANAGE] as Permission[] },
  leads: { id: 'r-leads', isSystem: false, permissions: [P.LEAD_VIEW] as Permission[] },
};
const BY_ID = Object.fromEntries(Object.values(ROLES).map((role) => [role.id, role]));

const auth = (userId: string, roleIds: string[], permissions: readonly string[]): AuthContext => ({
  userId,
  organizationId: ORG,
  sessionId: 's-1',
  roleIds,
  permissions: [...permissions],
});
const manager = auth('u-manager', ['r-manager'], ROLES.manager.permissions);
const owner = auth('u-owner', ['r-owner'], ALL_PERMISSIONS);

/** Members by id, with their role ids. */
const MEMBERS: Record<string, string[]> = {
  'u-owner': ['r-owner'],
  'u-manager': ['r-manager'],
  'u-billing': ['r-billing'],
  'u-reader': ['r-leads'],
};

/** A Prisma stand-in whose every write fails with "WROTE", so a test can tell refused from allowed. */
function fakePrisma() {
  const wrote = () => {
    throw new Error('WROTE');
  };
  return {
    // Removing a member counts the leads left with nobody on them.
    lead: { count: vi.fn(async () => 0) },
    role: {
      count: vi.fn(async ({ where }: any) => (where.id.in as string[]).filter((id) => BY_ID[id]?.isSystem).length),
      findMany: vi.fn(async ({ where }: any) => (where.id.in as string[]).map((id) => BY_ID[id]).filter(Boolean)),
      findUnique: vi.fn(async ({ where }: any) => (BY_ID[where.id] ? { ...BY_ID[where.id], _count: { users: 0 } } : null)),
      // The name check: no other role is named alike.
      findFirst: vi.fn(async () => null),
      create: vi.fn(wrote),
      update: vi.fn(wrote),
      delete: vi.fn(wrote),
    },
    user: {
      findFirst: vi.fn(async ({ where }: any) =>
        MEMBERS[where.id]
          ? {
              orgId: ORG,
              status: 'active',
              phone: '+15125550100',
              acceptsLiveTransfers: false,
              roles: MEMBERS[where.id].map((id) => ({ role: BY_ID[id] })),
              organization: { name: 'Office' },
            }
          : null,
      ),
      count: vi.fn(async () => 1),
      create: vi.fn(wrote),
      update: vi.fn(wrote),
      delete: vi.fn(wrote),
    },
    organization: { findUnique: vi.fn(async () => ({ id: ORG, name: 'Office' })) },
    $transaction: vi.fn(wrote),
  };
}

function users() {
  const prisma = fakePrisma();
  const entitlements = { assertCanAddMembers: vi.fn(async () => Promise.reject(new Error('WROTE'))) };
  const config = { get: () => undefined };
  const service = new UserService(prisma as any, {} as any, {} as any, {} as any, {} as any, config as any, entitlements as any);
  return { service, prisma };
}

const newMember = (roleIds: string[]) => ({ orgId: ORG, firstName: 'New', lastName: 'Member', email: 'new@office.test', roleIds });

describe('a member with a custom role cannot take over the organization', () => {
  describe('adding a member', () => {
    it('cannot add someone as Owner', async () => {
      const { service, prisma } = users();
      await expect(service.create(newMember(['r-owner']), manager, UserSource.calendly)).rejects.toThrow(/Only an Owner can give someone the Owner role/);
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('cannot add someone with access the manager lacks', async () => {
      const { service } = users();
      await expect(service.create(newMember(['r-billing']), manager, UserSource.calendly)).rejects.toThrow(ForbiddenException);
    });

    it('can add someone with access the manager holds', async () => {
      const { service } = users();
      await expect(service.create(newMember(['r-leads']), manager, UserSource.calendly)).rejects.toThrow('WROTE');
    });

    it('an Owner can add an Owner', async () => {
      const { service } = users();
      await expect(service.create(newMember(['r-owner']), owner, UserSource.calendly)).rejects.toThrow('WROTE');
    });
  });

  describe('editing a member', () => {
    it('cannot make themselves Owner', async () => {
      const { service, prisma } = users();
      await expect(service.update('u-manager', ORG, { roleIds: ['r-owner'] }, manager)).rejects.toThrow(/Only an Owner can give someone the Owner role/);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it("cannot reset an Owner's password or change their email", async () => {
      const { service, prisma } = users();
      await expect(service.update('u-owner', ORG, { password: 'Taken-over-1' }, manager)).rejects.toThrow(/Only an Owner can change or remove an Owner/);
      await expect(service.update('u-owner', ORG, { email: 'me@attacker.test' }, manager)).rejects.toThrow(ForbiddenException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('cannot change a member who has access the manager lacks', async () => {
      const { service } = users();
      await expect(service.update('u-billing', ORG, { firstName: 'X' }, manager)).rejects.toThrow(/has access you don't have/);
    });

    it('can edit a member with less access, and themselves', async () => {
      const { service } = users();
      await expect(service.update('u-reader', ORG, { firstName: 'X' }, manager)).rejects.toThrow('WROTE');
      await expect(service.update('u-manager', ORG, { firstName: 'X' }, manager)).rejects.toThrow('WROTE');
    });

    it('nobody sets their own password here, where no current password is asked', async () => {
      const { service, prisma } = users();
      await expect(service.update('u-manager', ORG, { password: 'New-password-1' }, manager)).rejects.toThrow(/use Change password/);
      await expect(service.update('u-owner', ORG, { password: 'New-password-1' }, owner)).rejects.toThrow(/use Change password/);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it("an Owner can still reset anyone's password", async () => {
      const { service } = users();
      await expect(service.update('u-manager', ORG, { password: 'New-password-1' }, owner)).rejects.toThrow('WROTE');
    });
  });

  describe('removing a member', () => {
    it('cannot remove an Owner', async () => {
      const { service, prisma } = users();
      await expect(service.remove('u-owner', ORG, manager)).rejects.toThrow(/Only an Owner can change or remove an Owner/);
      expect(prisma.user.delete).not.toHaveBeenCalled();
    });

    it('can remove a member with less access', async () => {
      const { service } = users();
      await expect(service.remove('u-reader', ORG, manager)).rejects.toThrow('WROTE');
    });

    it('nobody removes their own account, an Owner included', async () => {
      const { service, prisma } = users();
      await expect(service.remove('u-manager', ORG, manager)).rejects.toThrow(/can't delete your own account/);
      await expect(service.remove('u-owner', ORG, owner)).rejects.toThrow(/can't delete your own account/);
      expect(prisma.user.delete).not.toHaveBeenCalled();
    });

    it('says what deleting a member leaves behind, and writes nothing', async () => {
      const { service, prisma } = users();
      const lead = { count: vi.fn(async ({ where }: any) => (where.takenOverById ? 2 : where.status ? 5 : 9)) };
      const calendarMeeting = { count: vi.fn(async () => 1) };
      Object.assign(prisma, { lead, calendarMeeting });
      await expect(service.removalImpact('u-reader', ORG, manager)).resolves.toEqual({ leads: 9, openLeads: 5, takenOverChats: 2, upcomingMeetings: 1 });
      // Only this organization's leads, and never one merged into another.
      for (const [{ where }] of lead.count.mock.calls) expect(where).toMatchObject({ orgId: ORG, mergedIntoId: null });
      expect(prisma.user.delete).not.toHaveBeenCalled();
    });

    it('refuses the preview exactly as it refuses the delete', async () => {
      const { service } = users();
      await expect(service.removalImpact('u-owner', ORG, manager)).rejects.toThrow(/Only an Owner can change or remove an Owner/);
    });
  });

  describe('roles', () => {
    const roles = () => {
      const prisma = fakePrisma();
      return { service: new RoleService(prisma as any), prisma };
    };

    it('cannot add access to their own role', async () => {
      const { service, prisma } = roles();
      await expect(service.update('r-manager', { permissions: [...ROLES.manager.permissions, P.BILLING_MANAGE] }, manager)).rejects.toThrow(
        /don't have yourself/,
      );
      expect(prisma.role.update).not.toHaveBeenCalled();
    });

    it('cannot create a role with access they lack', async () => {
      const { service } = roles();
      await expect(service.create({ name: 'Billing admin', permissions: [P.BILLING_MANAGE] }, manager)).rejects.toThrow(ForbiddenException);
    });

    it('cannot edit or delete a role that has access they lack', async () => {
      const { service } = roles();
      await expect(service.update('r-billing', { name: 'Renamed' }, manager)).rejects.toThrow(/role that has access you don't have/);
      await expect(service.remove('r-billing', manager)).rejects.toThrow(/role that has access you don't have/);
    });

    it('can still manage roles within their own access', async () => {
      const { service } = roles();
      await expect(service.create({ name: 'Readers', permissions: [P.LEAD_VIEW] }, manager)).rejects.toThrow('WROTE');
      await expect(service.update('r-leads', { permissions: [P.LEAD_VIEW, P.USER_VIEW] }, manager)).rejects.toThrow('WROTE');
    });

    it('an Owner can give a role anything', async () => {
      const { service } = roles();
      await expect(service.update('r-leads', { permissions: [P.BILLING_MANAGE] }, owner)).rejects.toThrow('WROTE');
    });
  });

  describe('deleting the organization', () => {
    async function organizations(caller: 'owner' | 'manager') {
      const hash = await hashPassword('Right-password-1');
      const prisma = {
        user: { findFirst: vi.fn(async () => (caller === 'owner' ? { password: hash } : null)) },
        subscription: { findUnique: vi.fn(async () => null) },
        organization: { delete: vi.fn(async () => ({ id: ORG })) },
      };
      return { service: new OrganizationService(prisma as any), prisma };
    }

    // Who may is the route's: organization.delete, which a role has only when the Owner gives it
    // (organization.edit never brings it). The service then wants a member of this organization.
    it('refuses anyone who is not a member of the organization', async () => {
      const { service, prisma } = await organizations('manager');
      await expect(service.remove(ORG, 'u-manager', 'Right-password-1')).rejects.toThrow(/only delete your own organization/);
      expect(prisma.organization.delete).not.toHaveBeenCalled();
    });

    it("refuses an Owner's wrong password", async () => {
      const { service, prisma } = await organizations('owner');
      await expect(service.remove(ORG, 'u-owner', 'wrong')).rejects.toThrow(/password is not right/);
      expect(prisma.organization.delete).not.toHaveBeenCalled();
    });

    it('deletes for an Owner with the right password', async () => {
      const { service, prisma } = await organizations('owner');
      await service.remove(ORG, 'u-owner', 'Right-password-1');
      expect(prisma.organization.delete).toHaveBeenCalledWith({ where: { id: ORG } });
    });
  });
});
