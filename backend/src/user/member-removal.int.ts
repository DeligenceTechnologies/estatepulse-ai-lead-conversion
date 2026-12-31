import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditService } from '@/audit/audit.service';
import { PrismaService } from '@/common/prisma/prisma.service';
import { UserService } from './user.service';

/**
 * What deleting a member leaves behind, and that the "Delete?" popup's count says exactly that:
 * against the real database (backend/.env). Its own two offices, removed at the end; nobody is emailed.
 * Run: npx vitest run -c vitest.integration.config.ts src/user/member-removal.int.ts
 */

const prisma = new PrismaService({ get: () => undefined } as unknown as ConfigService);
const fake = () => new Proxy({}, { get: () => vi.fn(async () => ({})) }) as any;
const users = new UserService(prisma, fake(), fake(), fake(), new AuditService(prisma), { get: () => undefined } as any, fake());

let orgId: string;
let otherOrgId: string;
let ownerId: string;
let ownerRoleId: string;
let agentRoleId: string;
let connectionId: string;

const as = (userId: string, roleIds: string[], permissions: string[] = []) =>
  ({ organizationId: orgId, userId, sessionId: randomUUID(), roleIds, permissions }) as any;
const owner = () => as(ownerId, [ownerRoleId]);
const person = (firstName: string, roleId: string | null, org = orgId) =>
  prisma.user.create({
    data: {
      orgId: org,
      firstName,
      lastName: 'Test',
      email: `member-removal-${randomUUID()}@example.test`,
      password: 'not-a-real-hash',
      serviceAreas: ['78704'],
      ...(roleId ? { roles: { create: { roleId } } } : {}),
    },
  });
const lead = (data: Record<string, unknown>, org = orgId) => prisma.lead.create({ data: { orgId: org, firstName: 'Lead', ...data } as any });
const meeting = (hostUserId: string, startsInHours: number, status = 'scheduled') => {
  const startsAt = new Date(Date.now() + startsInHours * 3_600_000);
  return prisma.calendarMeeting.create({
    data: { orgId, connectionId, externalId: randomUUID(), title: 'Showing', startsAt, endsAt: new Date(startsAt.getTime() + 1_800_000), status: status as any, hostUserId },
  });
};

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `member-removal-int ${randomUUID().slice(0, 8)}` } })).id;
  otherOrgId = (await prisma.organization.create({ data: { name: `member-removal-int other ${randomUUID().slice(0, 8)}` } })).id;
  ownerRoleId = (await prisma.role.create({ data: { orgId, name: 'Owner', isSystem: true } })).id;
  agentRoleId = (await prisma.role.create({ data: { orgId, name: 'Agent', permissions: ['lead.view'] } })).id;
  ownerId = (await person('Owner', ownerRoleId)).id;
  connectionId = (
    await prisma.calendarConnection.create({
      data: { orgId, provider: 'calendly', accountId: 'acc', workspaceType: 'organization' as any, workspaceId: 'ws', credentials: 'not-real' },
    })
  ).id;
});

afterAll(async () => {
  for (const id of [orgId, otherOrgId]) {
    if (!id) continue;
    await prisma.userRole.deleteMany({ where: { user: { orgId: id } } }).catch(() => undefined);
    await prisma.organization.delete({ where: { id } }).catch(() => undefined);
  }
  await prisma.$disconnect();
});

describe('what deleting a member leaves behind', () => {
  it('is nothing for a member who holds nothing', async () => {
    const idle = await person('Idle', agentRoleId);
    expect(await users.removalImpact(idle.id, orgId, owner())).toEqual({ leads: 0, openLeads: 0, takenOverChats: 0, upcomingMeetings: 0 });
  });

  it('counts their leads, chats and meetings, then the delete does exactly that and loses no lead', async () => {
    const agent = await person('Busy', agentRoleId);
    const other = await person('Other', agentRoleId);
    const open = await lead({ assignedToId: agent.id, status: 'new' });
    const open2 = await lead({ assignedToId: agent.id, status: 'contacting' });
    const closed = await lead({ assignedToId: agent.id, status: 'closed' });
    const chat = await lead({ assignedToId: agent.id, status: 'contacting', takenOverById: agent.id, takenOverAt: new Date(), automationPaused: true });
    // Not theirs to count: merged away, someone else's, another office's.
    await lead({ assignedToId: agent.id, mergedIntoId: open.id });
    const theirs = await lead({ assignedToId: other.id, takenOverById: other.id });
    const stranger = await person('Stranger', null, otherOrgId);
    await lead({ assignedToId: stranger.id }, otherOrgId);
    const soon = await meeting(agent.id, 24);
    await meeting(agent.id, -24); // already happened
    await meeting(agent.id, 48, 'canceled');
    await meeting(other.id, 24);

    expect(await users.removalImpact(agent.id, orgId, owner())).toEqual({ leads: 4, openLeads: 3, takenOverChats: 1, upcomingMeetings: 1 });
    // Asking changed nothing.
    expect(await prisma.lead.count({ where: { orgId, assignedToId: agent.id } })).toBe(5);

    const leadsBefore = await prisma.lead.count({ where: { orgId } });
    await users.remove(agent.id, orgId, owner());

    expect(await prisma.user.findUnique({ where: { id: agent.id } })).toBeNull();
    expect(await prisma.lead.count({ where: { orgId } })).toBe(leadsBefore);
    for (const l of [open, open2, closed, chat]) {
      expect((await prisma.lead.findUniqueOrThrow({ where: { id: l.id } })).assignedToId).toBeNull();
    }
    // The chat goes back to the AI (nobody holds it), and automated outreach stays off.
    expect(await prisma.lead.findUniqueOrThrow({ where: { id: chat.id }, select: { takenOverById: true, automationPaused: true } })).toEqual({
      takenOverById: null,
      automationPaused: true,
    });
    // The meeting stays booked, with no host here.
    expect(await prisma.calendarMeeting.findUniqueOrThrow({ where: { id: soon.id }, select: { hostUserId: true, status: true } })).toEqual({
      hostUserId: null,
      status: 'scheduled',
    });
    // Nobody else's work moved.
    expect(await prisma.lead.findUniqueOrThrow({ where: { id: theirs.id }, select: { assignedToId: true, takenOverById: true } })).toEqual({
      assignedToId: other.id,
      takenOverById: other.id,
    });
  });
});

describe('who the preview is refused for, exactly as the delete', () => {
  const both = async (id: string, actor: any, message: string | RegExp) => {
    await expect(users.removalImpact(id, orgId, actor)).rejects.toThrow(message);
    await expect(users.remove(id, orgId, actor)).rejects.toThrow(message);
  };

  it('yourself', async () => {
    await both(ownerId, owner(), "You can't delete your own account.");
    expect(await prisma.user.findUnique({ where: { id: ownerId } })).not.toBeNull();
  });

  it('the last active Owner, even when another Owner exists but is inactive', async () => {
    const sleeping = await person('Sleeping', ownerRoleId);
    await prisma.user.update({ where: { id: sleeping.id }, data: { status: 'inactive' } });
    await both(ownerId, as(sleeping.id, [ownerRoleId]), 'An organization must keep at least one active owner');
    expect(await prisma.user.findUnique({ where: { id: ownerId } })).not.toBeNull();
    await users.remove(sleeping.id, orgId, owner());
  });

  it('an Owner, asked by someone who is not one', async () => {
    const manager = await person('Manager', agentRoleId);
    await both(ownerId, as(manager.id, [agentRoleId], ['lead.view', 'user.delete']), 'Only an Owner can change or remove an Owner.');
  });

  it('a member with access the caller lacks', async () => {
    const reader = await person('Reader', agentRoleId);
    const wide = await prisma.role.create({ data: { orgId, name: 'Billing', permissions: ['billing.manage'] } });
    const billing = await person('Billing', wide.id);
    await both(billing.id, as(reader.id, [agentRoleId], ['lead.view', 'user.delete']), "can't change or remove a team member who has access you don't have");
  });

  it("another office's member, and one who does not exist", async () => {
    const stranger = await person('Elsewhere', null, otherOrgId);
    await both(stranger.id, owner(), 'User not found');
    await both(randomUUID(), owner(), 'User not found');
    expect(await prisma.user.findUnique({ where: { id: stranger.id } })).not.toBeNull();
  });

  it('a second Owner can be deleted by the first', async () => {
    const second = await person('Second', ownerRoleId);
    expect(await users.removalImpact(second.id, orgId, owner())).toEqual({ leads: 0, openLeads: 0, takenOverChats: 0, upcomingMeetings: 0 });
    await users.remove(second.id, orgId, owner());
    expect(await prisma.user.findUnique({ where: { id: second.id } })).toBeNull();
  });
});
