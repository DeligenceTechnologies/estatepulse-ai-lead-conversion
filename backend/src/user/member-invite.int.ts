import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuditService } from '@/audit/audit.service';
import { PasswordResetService } from '@/auth/password-reset.service';
import { PrismaService } from '@/common/prisma/prisma.service';
import { sha256Hex } from '@/common/utils/crypto';
import { INVITE_RESEND_WAIT_MS, UserService } from './user.service';

/**
 * Sending a member their invite again, against the real database (backend/.env): who gets one, that
 * only the newest link opens the account, and that a send that fails leaves the old link working.
 * No email leaves: the queue is a stand-in that keeps what it was given. Its own two offices, removed at the end.
 * Run: npx vitest run -c vitest.integration.config.ts src/user/member-invite.int.ts
 */

const prisma = new PrismaService({ get: () => undefined } as unknown as ConfigService);
const fake = () => new Proxy({}, { get: () => vi.fn(async () => ({})) }) as any;
const audit = new AuditService(prisma);
const mail = { enabled: true };
const enqueue = vi.fn(async (..._args: any[]) => 'job-1');
const config = { get: (key: string) => (key === 'APP_URL' ? 'https://app.example.test/' : undefined) };
const users = new UserService(prisma, mail as any, { enqueue } as any, fake(), audit, config as any, fake());
/** The real page behind the link: it decides whether a link still opens the account. */
const links = new PasswordResetService(prisma, { sendPasswordChanged: vi.fn(async () => undefined) } as any, audit, { clear: vi.fn(async () => undefined) } as any);

let orgId: string;
let otherOrgId: string;
let ownerId: string;
let ownerRoleId: string;
let agentRoleId: string;

const as = (userId: string, roleIds: string[], permissions: string[] = []) =>
  ({ organizationId: orgId, userId, sessionId: randomUUID(), roleIds, permissions }) as any;
const owner = () => as(ownerId, [ownerRoleId]);
const person = (firstName: string, roleId: string | null, extra: Record<string, unknown> = {}, org = orgId) =>
  prisma.user.create({
    data: {
      orgId: org,
      firstName,
      lastName: 'Test',
      email: `member-invite-${randomUUID()}@example.test`,
      password: 'not-a-real-hash',
      serviceAreas: ['78704'],
      ...(roleId ? { roles: { create: { roleId } } } : {}),
      ...extra,
    } as any,
  });
/** A link as the first welcome email carried it, made long enough ago that another may be sent. */
const firstInvite = async (userId: string) => {
  const token = randomUUID() + randomUUID();
  await prisma.passwordResetToken.create({
    data: { userId, tokenHash: sha256Hex(token), expiresAt: new Date(Date.now() + 86_400_000), createdAt: new Date(Date.now() - INVITE_RESEND_WAIT_MS - 5_000) },
  });
  return token;
};
/** Lets the next resend through, as a minute passing would. */
const aMinuteLater = (userId: string) =>
  prisma.passwordResetToken.updateMany({ where: { userId }, data: { createdAt: new Date(Date.now() - INVITE_RESEND_WAIT_MS - 5_000) } });
const sentLink = (call = enqueue.mock.calls.length - 1): string => /reset-password\?token=([\w-]+)&invite=1/.exec(enqueue.mock.calls[call][0].text)![1];
const opens = (token: string) => links.validate(token).then(() => true, () => false);

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `member-invite-int ${randomUUID().slice(0, 8)}` } })).id;
  otherOrgId = (await prisma.organization.create({ data: { name: `member-invite-int other ${randomUUID().slice(0, 8)}` } })).id;
  ownerRoleId = (await prisma.role.create({ data: { orgId, name: 'Owner', isSystem: true } })).id;
  agentRoleId = (await prisma.role.create({ data: { orgId, name: 'Agent', permissions: ['lead.view'] } })).id;
  ownerId = (await person('Owner', ownerRoleId, { lastLoginAt: new Date() })).id;
});

beforeEach(() => {
  enqueue.mockClear();
  enqueue.mockImplementation(async () => 'job-1');
  mail.enabled = true;
});

afterAll(async () => {
  for (const id of [orgId, otherOrgId]) {
    if (!id) continue;
    await prisma.userRole.deleteMany({ where: { user: { orgId: id } } }).catch(() => undefined);
    await prisma.organization.delete({ where: { id } }).catch(() => undefined);
  }
  await prisma.$disconnect();
});

describe('sending the invite again', () => {
  it('emails a new link that opens the account, and the old link stops working', async () => {
    const member = await person('Asha', agentRoleId);
    const old = await firstInvite(member.id);
    expect(await opens(old)).toBe(true);

    expect(await users.resendInvite(member.id, orgId, owner())).toEqual({ sent: true, to: member.email });

    expect(enqueue).toHaveBeenCalledTimes(1);
    const [job, options] = enqueue.mock.calls[0];
    expect(job).toMatchObject({ kind: 'user.welcome', to: member.email });
    expect(job.text).toContain('https://app.example.test/reset-password?token=');
    expect(job.html).toContain('Asha');
    expect(job.html).toContain('Agent');
    // A credential: the queue forgets it once sent.
    expect(options.sensitive).toBe(true);
    expect(await opens(sentLink())).toBe(true);
    expect(await opens(old)).toBe(false);
    // The database holds the new link's hash only, good for a week.
    const live = await prisma.passwordResetToken.findMany({ where: { userId: member.id, usedAt: null } });
    expect(live).toHaveLength(1);
    expect(live[0].tokenHash).toBe(sha256Hex(sentLink()));
    expect(live[0].expiresAt.getTime()).toBeGreaterThan(Date.now() + 6 * 86_400_000);
    await vi.waitFor(async () => expect(await prisma.auditLog.count({ where: { orgId, entityId: member.id, action: 'user.invite_resent', actorId: ownerId } })).toBe(1), { timeout: 5000 });
  });

  it('the new link really sets their password, once', async () => {
    const member = await person('Sets', agentRoleId);
    await firstInvite(member.id);
    await users.resendInvite(member.id, orgId, owner());
    const token = sentLink();

    await links.reset({ token, newPassword: 'A-new-Passw0rd!', confirmPassword: 'A-new-Passw0rd!' } as any, {} as any);

    expect((await prisma.user.findUniqueOrThrow({ where: { id: member.id } })).passwordChangedAt).not.toBeNull();
    expect(await opens(token)).toBe(false);
    // They are in now: no more invites, Forgot password instead.
    await expect(users.resendInvite(member.id, orgId, owner())).rejects.toThrow('has already set up their account');
  });

  it('a second one right away is refused, and a minute later goes out with its own queue key', async () => {
    const member = await person('Twice', agentRoleId);
    await firstInvite(member.id);
    await users.resendInvite(member.id, orgId, owner());
    const first = sentLink();

    await expect(users.resendInvite(member.id, orgId, owner())).rejects.toThrow(`An invite was sent to ${member.email} a moment ago.`);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(await opens(first)).toBe(true);

    await aMinuteLater(member.id);
    await users.resendInvite(member.id, orgId, owner());
    expect(enqueue).toHaveBeenCalledTimes(2);
    // The queue drops a job whose key it has seen: each resend has its own, and never the first welcome's.
    const keys = enqueue.mock.calls.map((c) => c[1].dedupeKey);
    expect(new Set(keys).size).toBe(2);
    expect(keys).not.toContain(`user.welcome:${member.id}`);
    expect(await opens(first)).toBe(false);
    expect(await opens(sentLink())).toBe(true);
  });

  it('two clicks at the same moment send one email, and its link works', async () => {
    const member = await person('Race', agentRoleId);
    const old = await firstInvite(member.id);
    const results = await Promise.allSettled([users.resendInvite(member.id, orgId, owner()), users.resendInvite(member.id, orgId, owner())]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason.message).toContain('a moment ago');
    // Never two links that cancel each other: one email, and the member can get in with it.
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(await opens(sentLink())).toBe(true);
    expect(await opens(old)).toBe(false);
    expect(await prisma.passwordResetToken.count({ where: { userId: member.id, usedAt: null } })).toBe(1);
  });

  it('a member with no earlier link at all still gets one', async () => {
    const member = await person('NoLink', agentRoleId);
    expect((await users.resendInvite(member.id, orgId, owner())).sent).toBe(true);
    expect(await opens(sentLink())).toBe(true);
  });
});

describe('when the email cannot go', () => {
  it('email switched off on the server: says so, and the old link keeps working', async () => {
    const member = await person('MailOff', agentRoleId);
    const old = await firstInvite(member.id);
    mail.enabled = false;
    expect(await users.resendInvite(member.id, orgId, owner())).toEqual({ sent: false, to: member.email, reason: 'Email is not configured on the server' });
    expect(enqueue).not.toHaveBeenCalled();
    expect(await opens(old)).toBe(true);
  });

  it('the queue is down: says so, keeps the old link, and leaves no link nobody was sent', async () => {
    const member = await person('QueueDown', agentRoleId);
    const old = await firstInvite(member.id);
    enqueue.mockRejectedValueOnce(new Error('The email queue is unavailable'));
    expect(await users.resendInvite(member.id, orgId, owner())).toEqual({ sent: false, to: member.email, reason: 'The email could not be sent' });
    expect(await opens(old)).toBe(true);
    expect(await prisma.passwordResetToken.count({ where: { userId: member.id } })).toBe(1);
    // And trying again straight away is allowed: nothing was sent.
    expect((await users.resendInvite(member.id, orgId, owner())).sent).toBe(true);
    expect(await opens(old)).toBe(false);
  });
});

describe('who does not get an invite again', () => {
  const refused = async (id: string, actor: any, message: string) => {
    await expect(users.resendInvite(id, orgId, actor)).rejects.toThrow(message);
    expect(enqueue).not.toHaveBeenCalled();
  };

  it('someone who has signed in, or already chose a password', async () => {
    await refused((await person('SignedIn', agentRoleId, { lastLoginAt: new Date() })).id, owner(), 'has already set up their account');
    await refused((await person('HasPassword', agentRoleId, { passwordChangedAt: new Date() })).id, owner(), 'They can use Forgot password on the sign-in page.');
  });

  it('a deactivated member, whose earlier link is dead too', async () => {
    const member = await person('Off', agentRoleId, { status: 'inactive' });
    const old = await firstInvite(member.id);
    await refused(member.id, owner(), 'is inactive. Reactivate them first');
    expect(await opens(old)).toBe(false);
  });

  it("another office's member, and one who does not exist", async () => {
    const stranger = await person('Elsewhere', null, {}, otherOrgId);
    await refused(stranger.id, owner(), 'User not found');
    await refused(randomUUID(), owner(), 'User not found');
    expect(await prisma.passwordResetToken.count({ where: { userId: stranger.id } })).toBe(0);
  });

  it('an Owner, asked by someone who is not one; and a member with access the caller lacks', async () => {
    const manager = await person('Manager', agentRoleId, { lastLoginAt: new Date() });
    const asManager = as(manager.id, [agentRoleId], ['lead.view', 'user.edit']);
    await refused((await person('NewOwner', ownerRoleId)).id, asManager, 'Only an Owner can change or remove an Owner.');
    const wide = await prisma.role.create({ data: { orgId, name: 'Billing', permissions: ['billing.manage'] } });
    await refused((await person('Billing', wide.id)).id, asManager, "can't change or remove a team member who has access you don't have");
  });
});
