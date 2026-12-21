import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/auth/auth.types';
import { PERMISSIONS } from '@/role/permissions';
import { MailboxService } from './mailbox.service';

const ROWS = [
  { id: 'c-owner', provider: 'google-mail', accountEmail: 'Owner@Office.com', accountName: null, connectedById: 'u-owner', status: 'connected' },
  { id: 'c-agent', provider: 'google-mail', accountEmail: 'agent@gmail.com', accountName: null, connectedById: 'u-agent', status: 'connected' },
];

function setup() {
  const prisma = {
    integrationConnection: {
      // As the database would answer the where clause it is given.
      findMany: vi.fn(async ({ where }: any) => ROWS.filter((r) => !where.connectedById || r.connectedById === where.connectedById)),
    },
  };
  return { service: new MailboxService(prisma as any, { configured: true } as any, {} as any), prisma };
}

const auth = (userId: string, permissions: string[]): AuthContext =>
  ({ userId, organizationId: 'org-1', sessionId: 's', roleIds: [], permissions }) as unknown as AuthContext;

describe('MailboxService: whose email the assistant may use', () => {
  it("gives each user only the mailboxes they connected, whatever they manage", async () => {
    const s = setup();
    const manager = auth('u-owner', [PERMISSIONS.INTEGRATION_CONNECT, PERMISSIONS.INTEGRATION_VIEW]);
    expect((await s.service.mailboxes(manager)).map((m) => m.address)).toEqual(['owner@office.com']);
    expect(s.prisma.integrationConnection.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ orgId: 'org-1', connectedById: 'u-owner' }) }),
    );
    expect(await s.service.canUse(manager, 'c-agent')).toBe(false);
  });

  it("refuses an agent's mailbox to an owner, as if it did not exist", async () => {
    const s = setup();
    const owner = auth('u-owner', [PERMISSIONS.INTEGRATION_CONNECT]);
    await expect(s.service.pick(owner, 'agent@gmail.com')).rejects.toThrow('agent@gmail.com is not a connected mailbox this user can use');
    await expect(s.service.byConnection(owner, 'c-agent')).rejects.toThrow('a mailbox this user can no longer use');
  });

  it('lets the agent use their own', async () => {
    const s = setup();
    expect(await s.service.canUse(auth('u-agent', []), 'c-agent')).toBe(true);
  });
});
