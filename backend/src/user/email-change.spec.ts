import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/auth/auth.types';
import { ALL_PERMISSIONS } from '@/role/permissions';
import { UserService } from './user.service';

/**
 * An invite or reset link goes to the address on file. When an admin corrects
 * that address, the links sent to the old one must stop working: if it was a
 * typo, a stranger owns that inbox.
 */

const ORG = 'org-1';
const owner: AuthContext = { userId: 'u-owner', organizationId: ORG, sessionId: 's-owner', roleIds: ['r-owner'], permissions: [...ALL_PERMISSIONS] };

function setup(member: { email?: string; lastLoginAt?: Date | null; passwordChangedAt?: Date | null } = {}) {
  const current = {
    orgId: ORG,
    status: 'active',
    email: member.email ?? 'ana@skyline.test',
    lastLoginAt: member.lastLoginAt ?? null,
    passwordChangedAt: member.passwordChangedAt ?? null,
    phone: '+14165550123',
    acceptsLiveTransfers: false,
    roles: [{ role: { isSystem: false, permissions: [] } }],
    organization: { name: 'Skyline Realty' },
  };
  const tx = {
    user: {
      update: vi.fn(async ({ data }: any) => ({
        id: 'u-ana',
        firstName: 'Ana',
        email: data.email ?? current.email,
        status: 'active',
        timezone: 'America/Toronto',
        roles: [{ role: { id: 'r-agent', name: 'Agent', isSystem: false } }],
      })),
    },
    userSession: { updateMany: vi.fn(async () => ({ count: 2 })) },
    passwordResetToken: { updateMany: vi.fn(async () => ({ count: 1 })) },
    emailVerificationToken: { updateMany: vi.fn(async () => ({ count: 0 })) },
  };
  const prisma = {
    user: { findFirst: vi.fn(async () => current) },
    role: { count: vi.fn(async ({ where }: any) => ((where.id.in as string[]).includes('r-owner') ? 1 : 0)) },
    passwordResetToken: { create: vi.fn(async () => ({ id: 'tok-new' })) },
    $transaction: vi.fn(async (run: (t: typeof tx) => unknown) => run(tx)),
  };
  const queue = { enqueue: vi.fn(async () => undefined) };
  const audit = { record: vi.fn(async () => undefined) };
  const config = { get: (key: string) => (key === 'APP_URL' ? 'https://realtyva.ai' : undefined) };
  const service = new UserService(prisma as any, { enabled: true } as any, queue as any, {} as any, audit as any, config as any, {} as any);
  return { service, prisma, tx, queue, audit };
}

describe('changing a member email', () => {
  it('cancels unused invite, reset and verify links and signs the member out', async () => {
    const s = setup({ lastLoginAt: new Date('2026-12-01') });
    await s.service.update('u-ana', ORG, { email: 'ana@skylinerealty.test' }, owner);

    expect(s.tx.passwordResetToken.updateMany).toHaveBeenCalledWith({ where: { userId: 'u-ana', usedAt: null }, data: { usedAt: expect.any(Date) } });
    expect(s.tx.emailVerificationToken.updateMany).toHaveBeenCalledWith({ where: { userId: 'u-ana', usedAt: null }, data: { usedAt: expect.any(Date) } });
    expect(s.tx.userSession.updateMany).toHaveBeenCalledWith({ where: { userId: 'u-ana', revokedAt: null }, data: { revokedAt: expect.any(Date) } });
    expect(s.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'user.email_changed', entityId: 'u-ana' }), s.tx);
    // They have signed in before, so no new invite.
    expect(s.queue.enqueue).not.toHaveBeenCalled();
  });

  it('sends a fresh invite to the new address when the member never signed in', async () => {
    const s = setup();
    const result = await s.service.update('u-ana', ORG, { email: 'ana@skylinerealty.test' }, owner);
    expect(result).toMatchObject({ credentialsEmail: { sent: true, to: 'ana@skylinerealty.test' } });
    const [job] = (s.queue.enqueue.mock.calls[0] as unknown[]) as [{ to: string }];
    expect(job.to).toBe('ana@skylinerealty.test');
  });

  it('leaves links and sessions alone when the email is the same, whatever its case', async () => {
    const s = setup();
    await s.service.update('u-ana', ORG, { email: 'Ana@Skyline.test', firstName: 'Ana' }, owner);
    expect(s.tx.passwordResetToken.updateMany).not.toHaveBeenCalled();
    expect(s.tx.userSession.updateMany).not.toHaveBeenCalled();
    expect(s.queue.enqueue).not.toHaveBeenCalled();
  });

  it('keeps the session in use when members change their own email', async () => {
    const s = setup({ lastLoginAt: new Date('2026-12-01') });
    const self: AuthContext = { ...owner, userId: 'u-ana', sessionId: 's-ana' };
    await s.service.update('u-ana', ORG, { email: 'ana@skylinerealty.test' }, self);
    expect(s.tx.userSession.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u-ana', revokedAt: null, id: { not: 's-ana' } },
      data: { revokedAt: expect.any(Date) },
    });
  });
});
