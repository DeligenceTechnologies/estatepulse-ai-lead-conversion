import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/auth/auth.types';
import { NangoAdminService } from './nango-admin.service';

const OPERATOR = '0193a1b2-0000-7000-8000-000000000001';
const OTHER = '0193a1b2-0000-7000-8000-000000000002';

function make(ids: string | undefined) {
  const config = { get: vi.fn((key: string) => (key === 'NANGO_ADMIN_USER_IDS' ? ids : undefined)) };
  const nango = { configured: true, oauthCallbackUrl: 'https://nango.example.com/oauth/callback' };
  // Emails are never looked up: a user row an office admin can edit must not decide this.
  const prisma = { user: { findFirst: vi.fn(async () => ({ email: 'ops@realtyva.ai' })) } };
  const service = new NangoAdminService(config as any, nango as any, {} as any, prisma as any, {} as any, {} as any, {} as any, {} as any);
  return { service, prisma };
}

const auth = (userId: string): AuthContext =>
  ({ userId, organizationId: 'org-1', sessionId: 's', roleIds: [], permissions: ['integration.update'] }) as unknown as AuthContext;

describe('NangoAdminService.access: platform operators by user id', () => {
  it('lets in only the listed user ids', async () => {
    const { service, prisma } = make(` ${OPERATOR.toUpperCase()} , not-an-id`);
    expect((await service.access(auth(OPERATOR))).allowed).toBe(true);
    const other = await service.access(auth(OTHER));
    expect(other.allowed).toBe(false);
    expect(other.reason).toBe('Only platform operators can manage Nango integrations.');
    expect(prisma.user.findFirst).not.toHaveBeenCalled();
  });

  it('lets nobody in when none are listed', async () => {
    const { service } = make(undefined);
    const access = await service.access(auth(OPERATOR));
    expect(access.allowed).toBe(false);
    expect(access.reason).toContain('NANGO_ADMIN_USER_IDS is empty');
  });
});
