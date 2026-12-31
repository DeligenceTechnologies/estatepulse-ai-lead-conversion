import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditService } from '@/audit/audit.service';
import { AuthService } from '@/auth/auth.service';
import { JwtAuthGuard } from '@/auth/guards/jwt-auth.guard';
import { PrismaService } from '@/common/prisma/prisma.service';
import { hashPassword } from '@/common/utils/password';
import { LeadAssignmentService } from '@/lead/lead-assignment.service';
import { ChatTakeoverService } from '@/telnyx/sms/chat-takeover.service';
import { AgentRouterService } from '@/transfer/agent-router.service';
import { MemberStatusService } from './member-status.service';
import { UserService } from './user.service';

/**
 * An office deactivating and reactivating its own member, against the real database (backend/.env):
 * what it switches off for good (sign-in, every request, new leads, live transfers), what it keeps
 * (their leads, meetings, history) and what it hands back (the chats they took over). Its own two
 * offices, removed at the end. Nobody is emailed, texted or dialed: Telnyx, mail and events are stand-ins.
 * Run: npx vitest run -c vitest.integration.config.ts src/user/member-status.int.ts
 */

const prisma = new PrismaService({ get: () => undefined } as unknown as ConfigService);
const fake = () => new Proxy({}, { get: () => vi.fn(async () => ({})) }) as any;
const audit = new AuditService(prisma);
const users = new UserService(prisma, fake(), fake(), fake(), audit, { get: () => undefined } as any, fake());

/** Telnyx's per-chat AI switch: what was asked of it, never the real thing. */
const pauseAi = vi.fn(async (..._args: unknown[]) => true);
const publish = vi.fn();
const chats = new ChatTakeoverService(
  prisma,
  { record: vi.fn(async () => undefined) } as any,
  audit,
  fake(),
  fake(),
  fake(),
  { pauseAi } as any,
  { publish } as any,
  fake(),
);
/** The plan's member limit: open, until a test closes it. */
const assertCanAddMembers = vi.fn(async (..._args: unknown[]) => undefined);
const status = new MemberStatusService(prisma, users, chats, audit, { assertCanAddMembers } as any);
const assignments = new LeadAssignmentService(prisma, audit, { publish: vi.fn() } as any, { leadAssigned: vi.fn() } as any, chats);
const router = new AgentRouterService(prisma);

let orgId: string;
let otherOrgId: string;
let ownerId: string;
let ownerRoleId: string;
let agentRoleId: string;

const as = (userId: string, roleIds: string[], permissions: string[] = []) =>
  ({ organizationId: orgId, userId, sessionId: randomUUID(), roleIds, permissions }) as any;
const owner = () => as(ownerId, [ownerRoleId]);
const ALL_WEEK = [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({ dayOfWeek, isAvailable: true, startTime: '00:00', endTime: '23:59' }));
let phoneSeq = 100;
const person = (firstName: string, roleId: string | null, extra: Record<string, unknown> = {}, org = orgId) =>
  prisma.user.create({
    data: {
      orgId: org,
      firstName,
      lastName: 'Test',
      email: `member-status-${randomUUID()}@example.test`,
      password: 'not-a-real-hash',
      serviceAreas: [],
      ...(roleId ? { roles: { create: { roleId } } } : {}),
      ...extra,
    } as any,
  });
/** Someone who can be rung right now: on transfers, with a phone, working all week, covering everywhere. */
const transferAgent = (firstName: string) =>
  person(firstName, agentRoleId, { acceptsLiveTransfers: true, phone: `+1512555${String(++phoneSeq).padStart(4, '0')}`, workingHours: ALL_WEEK, timezone: 'UTC' });
const lead = (data: Record<string, unknown> = {}) => prisma.lead.create({ data: { orgId, firstName: 'Lead', phone: '+15125559000', ...data } as any });
const statusOf = async (id: string) => (await prisma.user.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;
const auditOf = (id: string, action: string) => prisma.auditLog.findMany({ where: { orgId, entityId: id, action }, select: { actorId: true, payload: true } });
const byAi = { actorType: 'ai', actorId: null, assignmentType: 'ai', reason: 'test' } as any;

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `member-status-int ${randomUUID().slice(0, 8)}` } })).id;
  otherOrgId = (await prisma.organization.create({ data: { name: `member-status-int other ${randomUUID().slice(0, 8)}` } })).id;
  ownerRoleId = (await prisma.role.create({ data: { orgId, name: 'Owner', isSystem: true } })).id;
  agentRoleId = (await prisma.role.create({ data: { orgId, name: 'Agent', permissions: ['lead.view'] } })).id;
  ownerId = (await person('Owner', ownerRoleId)).id;
});

afterAll(async () => {
  for (const id of [orgId, otherOrgId]) {
    if (!id) continue;
    await prisma.userRole.deleteMany({ where: { user: { orgId: id } } }).catch(() => undefined);
    await prisma.organization.delete({ where: { id } }).catch(() => undefined);
  }
  await prisma.$disconnect();
});

describe('deactivating a member', () => {
  it('switches them off, keeps everything in their name, and records who did it', async () => {
    const agent = await person('Keeps', agentRoleId);
    const open = await lead({ assignedToId: agent.id, status: 'contacting' });
    const closed = await lead({ assignedToId: agent.id, status: 'closed' });

    expect(await status.deactivate(agent.id, owner())).toEqual({ id: agent.id, status: 'inactive', releasedChats: 0 });

    expect(await statusOf(agent.id)).toBe('inactive');
    // Not a delete: the account and their leads are all still there, still theirs.
    for (const l of [open, closed]) expect((await prisma.lead.findUniqueOrThrow({ where: { id: l.id } })).assignedToId).toBe(agent.id);
    expect(await auditOf(agent.id, 'user.deactivated')).toEqual([{ actorId: ownerId, payload: { by: 'office' } }]);
  });

  it('a second time changes nothing and is refused', async () => {
    const agent = await person('Twice', agentRoleId);
    await status.deactivate(agent.id, owner());
    await expect(status.deactivate(agent.id, owner())).rejects.toThrow('This member is already inactive.');
    await expect(status.deactivationImpact(agent.id, owner())).rejects.toThrow('This member is already inactive.');
    expect(await auditOf(agent.id, 'user.deactivated')).toHaveLength(1);
  });

  it('two requests at once deactivate once', async () => {
    const agent = await person('Race', agentRoleId);
    const results = await Promise.allSettled([status.deactivate(agent.id, owner()), status.deactivate(agent.id, owner())]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await auditOf(agent.id, 'user.deactivated')).toHaveLength(1);
  });

  it('hands the chats they took over back to the AI, and leaves automated outreach off', async () => {
    const agent = await person('Chatty', agentRoleId);
    const other = await person('OtherChatty', agentRoleId);
    const held = await lead({ assignedToId: agent.id, phone: '+15125559001', takenOverById: agent.id, takenOverAt: new Date(), automationPaused: true });
    const held2 = await lead({ assignedToId: agent.id, phone: '+15125559002', takenOverById: agent.id, takenOverAt: new Date(), automationPaused: true });
    const theirs = await lead({ assignedToId: other.id, phone: '+15125559003', takenOverById: other.id, takenOverAt: new Date(), automationPaused: true });
    pauseAi.mockClear();
    publish.mockClear();

    expect((await status.deactivationImpact(agent.id, owner())).takenOverChats).toBe(2);
    expect((await status.deactivate(agent.id, owner())).releasedChats).toBe(2);

    for (const l of [held, held2]) {
      expect(await prisma.lead.findUniqueOrThrow({ where: { id: l.id }, select: { takenOverById: true, takenOverAt: true, automationPaused: true, assignedToId: true } })).toEqual({
        takenOverById: null,
        takenOverAt: null,
        automationPaused: true,
        assignedToId: agent.id,
      });
    }
    // Telnyx is told to let the AI answer each of those leads again, and nobody else's.
    expect(pauseAi.mock.calls.map((c) => [c[1], c[2]]).sort()).toEqual([
      ['+15125559001', false],
      ['+15125559002', false],
    ]);
    expect(publish).toHaveBeenCalledTimes(2);
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: theirs.id } })).takenOverById).toBe(other.id);
    // The lead's own history says why the AI is back.
    expect(await prisma.auditLog.count({ where: { orgId, entityId: held.id, action: 'lead.chat_handed_back' } })).toBe(1);
  });

  it('still deactivates when Telnyx cannot be reached, and the chat is released on our side', async () => {
    const agent = await person('TelnyxDown', agentRoleId);
    const held = await lead({ assignedToId: agent.id, takenOverById: agent.id, takenOverAt: new Date() });
    pauseAi.mockRejectedValueOnce(new Error('Telnyx 503'));
    expect((await status.deactivate(agent.id, owner())).releasedChats).toBe(1);
    expect(await statusOf(agent.id)).toBe('inactive');
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: held.id } })).takenOverById).toBeNull();
  });
});

describe('what a deactivated member can no longer get or do', () => {
  it('no lead: by hand, by the AI, or on top of the ones they keep', async () => {
    const agent = await person('NoLeads', agentRoleId);
    const fresh = await lead();
    // While active they can take one, so the refusal below is the deactivation and nothing else.
    const kept = await lead();
    await assignments.assign(orgId, kept.id, agent.id, byAi);

    await status.deactivate(agent.id, owner());

    await expect(assignments.assign(orgId, fresh.id, agent.id, byAi)).rejects.toThrow('is not an active agent and cannot take leads');
    await expect(assignments.assign(orgId, fresh.id, agent.id, { ...byAi, actorType: 'user', actorId: ownerId, assignmentType: 'manual' })).rejects.toThrow(
      'is not an active agent and cannot take leads',
    );
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: fresh.id } })).assignedToId).toBeNull();
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: kept.id } })).assignedToId).toBe(agent.id);
  });

  it('no live transfer: never rung, not even for their own lead, while an active agent still is', async () => {
    const agent = await transferAgent('NoRing');
    const theirLead = await lead({ assignedToId: agent.id });
    const transfer = () =>
      prisma.callTransfer.create({ data: { orgId, leadId: theirLead.id, callId: randomUUID(), leadCallControlId: randomUUID(), reason: 'test' } });
    const ring = async () => router.claimNext({ orgId, transferId: (await transfer()).id, position: 1, leadLocation: null, exclude: [], preferUserId: agent.id });

    // Active: the lead's own agent is rung first.
    expect((await ring())?.userId).toBe(agent.id);
    await prisma.transferAttempt.deleteMany({ where: { orgId } });

    await status.deactivate(agent.id, owner());
    // Nobody else takes transfers in this office yet: nobody is rung, rather than the member who is off.
    expect(await ring()).toBeNull();

    const backup = await transferAgent('Backup');
    expect((await ring())?.userId).toBe(backup.id);
    expect(await prisma.transferAttempt.count({ where: { orgId, userId: agent.id } })).toBe(0);
    await prisma.transferAttempt.deleteMany({ where: { orgId } });

    // Reactivated: rung again, and first for their own lead.
    await status.reactivate(agent.id, owner());
    expect((await ring())?.userId).toBe(agent.id);
    await prisma.transferAttempt.deleteMany({ where: { orgId } });
  });

  it('no chat takeover', async () => {
    const agent = await person('NoTakeover', agentRoleId);
    const theirLead = await lead({ assignedToId: agent.id });
    await status.deactivate(agent.id, owner());
    await expect(chats.takeOver(as(agent.id, [agentRoleId]), theirLead.id)).rejects.toThrow('Only an active agent can take over a chat.');
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: theirLead.id } })).takenOverById).toBeNull();
  });

  it('no sign-in, and a session they already had is refused on its next request', async () => {
    const agent = await person('NoSignIn', agentRoleId, { password: await hashPassword('Right-password-1'), emailVerifiedAt: new Date() });
    const session = await prisma.userSession.create({ data: { userId: agent.id, refreshTokenHash: randomUUID().replace(/-/g, ''), expiresAt: new Date(Date.now() + 3_600_000) } });
    const guard = new JwtAuthGuard(
      { getAllAndOverride: () => false } as any,
      { verifyAccessToken: () => ({ sub: agent.id, orgId, sid: session.id }) } as any,
      prisma,
    );
    const request: any = { headers: { authorization: 'Bearer test' } };
    const context: any = { getHandler: () => null, getClass: () => null, getType: () => 'http', switchToHttp: () => ({ getRequest: () => request }) };
    const auth = new AuthService(prisma, fake(), fake(), { required: false } as any, { assertNotLocked: vi.fn(), recordFailure: vi.fn(), clear: vi.fn() } as any, fake());
    const signIn = () => auth.login({ email: agent.email, password: 'Right-password-1' } as any, {} as any);

    // Active: the request goes through.
    expect(await guard.canActivate(context)).toBe(true);

    await status.deactivate(agent.id, owner());

    await expect(guard.canActivate(context)).rejects.toMatchObject({ response: { code: 'ACCOUNT_INACTIVE' }, status: 403 });
    await expect(signIn()).rejects.toMatchObject({ response: { code: 'ACCOUNT_INACTIVE' }, status: 403 });

    // Reactivated: the old session is over (they sign in afresh), and the account itself is accepted again.
    await status.reactivate(agent.id, owner());
    expect((await prisma.userSession.findUniqueOrThrow({ where: { id: session.id } })).revokedAt).not.toBeNull();
    await expect(guard.canActivate(context)).rejects.toMatchObject({ response: { code: 'SESSION_REVOKED' } });
    await expect(signIn()).rejects.not.toMatchObject({ response: { code: 'ACCOUNT_INACTIVE' } });
  });
});

describe('the popup before deactivating', () => {
  it('counts what is left waiting and changes nothing', async () => {
    const agent = await person('Counted', agentRoleId);
    await lead({ assignedToId: agent.id, status: 'new' });
    await lead({ assignedToId: agent.id, status: 'closed' });
    await lead({ assignedToId: agent.id, status: 'contacting', takenOverById: agent.id, takenOverAt: new Date() });
    expect(await status.deactivationImpact(agent.id, owner())).toEqual({ leads: 3, openLeads: 2, takenOverChats: 1, upcomingMeetings: 0, calendar: null });
    expect(await statusOf(agent.id)).toBe('active');
  });

  it('says when the connected calendar can still book them, and only then', async () => {
    const onCalendar = await person('OnCalendly', agentRoleId, { source: 'calendly' });
    const offCalendar = await person('OffCalendly', agentRoleId);
    expect((await status.deactivationImpact(onCalendar.id, owner())).calendar).toBeNull(); // nothing connected yet

    const connection = await prisma.calendarConnection.create({
      data: { orgId, provider: 'calendly', accountId: 'acc', workspaceType: 'organization' as any, workspaceId: 'ws', credentials: 'not-real' },
    });
    // The calendar spells the address its own way.
    await prisma.calendarMember.create({
      data: { orgId, connectionId: connection.id, externalId: 'm1', name: 'On Calendly', email: onCalendar.email.toUpperCase(), role: 'user' },
    });

    expect((await status.deactivationImpact(onCalendar.id, owner())).calendar).toBe('Calendly');
    expect((await status.deactivationImpact(offCalendar.id, owner())).calendar).toBeNull();

    // A calendar that was switched off books nobody.
    await prisma.calendarConnection.update({ where: { id: connection.id }, data: { status: 'inactive' } });
    expect((await status.deactivationImpact(onCalendar.id, owner())).calendar).toBeNull();
  });
});

describe('who may not be deactivated, by the popup and the action alike', () => {
  const both = async (id: string, actor: any, message: string) => {
    await expect(status.deactivationImpact(id, actor)).rejects.toThrow(message);
    await expect(status.deactivate(id, actor)).rejects.toThrow(message);
  };

  it('yourself', async () => {
    const second = await person('SecondOwner', ownerRoleId);
    await both(second.id, as(second.id, [ownerRoleId]), "You can't deactivate your own account.");
    expect(await statusOf(second.id)).toBe('active');
    await users.remove(second.id, orgId, owner());
  });

  it('the last active Owner, even when another Owner exists but is inactive', async () => {
    const second = await person('SleepingOwner', ownerRoleId);
    await status.deactivate(second.id, owner());
    // `second` is an Owner too, but not an active one: the office would be left with nobody.
    await both(ownerId, as(second.id, [ownerRoleId]), 'An organization must keep at least one active owner');
    expect(await statusOf(ownerId)).toBe('active');
    await users.remove(second.id, orgId, owner());
  });

  it('an Owner, by someone who is not one; and a member with access the caller lacks', async () => {
    const manager = await person('Manager', agentRoleId);
    const second = await person('OtherOwner', ownerRoleId);
    const asManager = as(manager.id, [agentRoleId], ['lead.view', 'user.edit']);
    await both(second.id, asManager, 'Only an Owner can change or remove an Owner.');
    const wide = await prisma.role.create({ data: { orgId, name: `Billing ${randomUUID().slice(0, 4)}`, permissions: ['billing.manage'] } });
    const billing = await person('Billing', wide.id);
    await both(billing.id, asManager, "can't change or remove a team member who has access you don't have");
    await users.remove(second.id, orgId, owner());
  });

  it("another office's member, and one who does not exist", async () => {
    const stranger = await person('Elsewhere', null, {}, otherOrgId);
    await both(stranger.id, owner(), 'User not found');
    await both(randomUUID(), owner(), 'User not found');
    await expect(status.reactivate(stranger.id, owner())).rejects.toThrow('User not found');
    expect(await statusOf(stranger.id)).toBe('active');
  });
});

describe('reactivating a member', () => {
  it('switches them back on, with their leads still theirs, and records it', async () => {
    const agent = await person('Back', agentRoleId);
    const theirs = await lead({ assignedToId: agent.id });
    await status.deactivate(agent.id, owner());

    expect(await status.reactivate(agent.id, owner())).toEqual({ id: agent.id, status: 'active' });

    expect(await statusOf(agent.id)).toBe('active');
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: theirs.id } })).assignedToId).toBe(agent.id);
    expect(await auditOf(agent.id, 'user.reactivated')).toEqual([{ actorId: ownerId, payload: { by: 'office' } }]);
    // And they take leads again.
    const fresh = await lead();
    expect((await assignments.assign(orgId, fresh.id, agent.id, byAi)).changed).toBe(true);
  });

  it('is refused for a member who is already active', async () => {
    const agent = await person('AlreadyOn', agentRoleId);
    await expect(status.reactivate(agent.id, owner())).rejects.toThrow('This member is already active.');
  });

  it('is refused when the plan has no room, and they stay off', async () => {
    const agent = await person('NoRoom', agentRoleId);
    await status.deactivate(agent.id, owner());
    assertCanAddMembers.mockRejectedValueOnce(new Error('Your Starter plan allows 3 team members.'));
    await expect(status.reactivate(agent.id, owner())).rejects.toThrow('Your Starter plan allows 3 team members.');
    expect(await statusOf(agent.id)).toBe('inactive');
    expect(await auditOf(agent.id, 'user.reactivated')).toHaveLength(0);
  });

  it('is refused for a member RealtyVA staff suspended, until staff lift it', async () => {
    const agent = await person('Suspended', agentRoleId);
    // What AdminSuspensionService writes: the same status column, plus its own record.
    await prisma.user.update({ where: { id: agent.id }, data: { status: 'inactive' } });
    const suspension = await prisma.accountSuspension.create({ data: { orgId, userId: agent.id, reason: 'other', message: 'test' } });

    await expect(status.reactivate(agent.id, owner())).rejects.toThrow('RealtyVA suspended this account');
    expect(await statusOf(agent.id)).toBe('inactive');
    // The team list tells the page, so it does not offer a Reactivate that would fail.
    const row = async () => (await users.findAll({ limit: '100' } as any, owner())).data.find((u: any) => u.id === agent.id) as any;
    expect((await row()).suspendedByStaff).toBe(true);

    await prisma.accountSuspension.update({ where: { id: suspension.id }, data: { liftedAt: new Date() } });
    expect((await row()).suspendedByStaff).toBe(false);
    await status.reactivate(agent.id, owner());
    expect(await statusOf(agent.id)).toBe('active');
  });
});

describe('deleting a member who holds a chat', () => {
  it('hands the chat back to the AI first (Telnyx included), then deletes; nobody deletes themselves', async () => {
    const agent = await person('Leaving', agentRoleId);
    const held = await lead({ assignedToId: agent.id, phone: '+15125559010', takenOverById: agent.id, takenOverAt: new Date(), automationPaused: true });
    pauseAi.mockClear();

    await expect(status.remove(ownerId, owner())).rejects.toThrow("You can't delete your own account.");
    await status.remove(agent.id, owner());

    expect(await prisma.user.findUnique({ where: { id: agent.id } })).toBeNull();
    expect(pauseAi).toHaveBeenCalledWith(orgId, '+15125559010', false);
    expect(await prisma.lead.findUniqueOrThrow({ where: { id: held.id }, select: { takenOverById: true, assignedToId: true, automationPaused: true } })).toEqual({
      takenOverById: null,
      assignedToId: null,
      automationPaused: true,
    });
    // Who removed whom outlives the account.
    await vi.waitFor(async () => expect(await auditOf(agent.id, 'user.deleted')).toHaveLength(1), { timeout: 5000 });
  });
});
