import { UserSource } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/auth/auth.types';
import { sha256Hex } from '@/common/utils/crypto';
import { ALL_PERMISSIONS } from '@/role/permissions';
import { welcomeEmail } from './templates/welcome-email';
import { INVITE_LINK_DAYS, UserService } from './user.service';

vi.mock('@/common/utils/password', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/common/utils/password')>()),
  generatePassword: () => 'Known-Generated-Pass-123',
}));

const ORG = 'org-1';
const owner: AuthContext = { userId: 'u-owner', organizationId: ORG, sessionId: 's', roleIds: ['r-owner'], permissions: [...ALL_PERMISSIONS] };

function setup(opts: { mail?: boolean; appUrl?: string } = {}) {
  const prisma = {
    organization: { findUnique: vi.fn(async () => ({ id: ORG, name: 'Skyline Realty' })) },
    role: {
      count: vi.fn(async () => 1),
      findMany: vi.fn(async () => [{ id: 'r-agent', isSystem: false, permissions: [] }]),
    },
    user: {
      create: vi.fn(async ({ data }: any) => ({ id: 'u-new', firstName: data.firstName, lastName: data.lastName, email: data.email, roles: [{ role: { id: 'r-agent', name: 'Agent' } }] })),
    },
    passwordResetToken: { create: vi.fn(async (_args: any) => ({ id: 'tok-1' })) },
  };
  const queue = { enqueue: vi.fn(async (_job: any, _opts: any) => undefined) };
  const config = { get: (key: string) => (key === 'APP_URL' ? (opts.appUrl === undefined ? 'https://realtyva.ai/' : opts.appUrl || undefined) : undefined) };
  const entitlements = { assertCanAddMembers: vi.fn(async () => undefined) };
  const service = new UserService(prisma as any, { enabled: opts.mail ?? true } as any, queue as any, {} as any, {} as any, config as any, entitlements as any);
  const add = () => service.create({ orgId: ORG, firstName: 'Ana', lastName: 'Lopez', email: 'ana@skyline.test', roleIds: ['r-agent'] }, owner, UserSource.calendly);
  return { service, prisma, queue, add };
}

describe('the welcome email for a new member', () => {
  it('sends a one-time set-password link that lasts a week, and never a password', async () => {
    const s = setup();
    const before = Date.now();
    const created = await s.add();
    expect(created.credentialsEmail).toEqual({ sent: true, to: 'ana@skyline.test' });

    const token = s.prisma.passwordResetToken.create.mock.calls[0][0].data;
    expect(token.userId).toBe('u-new');
    expect(token.expiresAt.getTime()).toBeGreaterThanOrEqual(before + INVITE_LINK_DAYS * 86_400_000);

    const [job, jobOpts] = s.queue.enqueue.mock.calls[0];
    expect(jobOpts).toEqual({ dedupeKey: 'user.welcome:u-new', sensitive: true });
    const link = /https:\/\/realtyva\.ai\/reset-password\?token=([\w-]+)&invite=1/.exec(job.text);
    expect(link).not.toBeNull();
    // The database keeps only the link's hash.
    expect(token.tokenHash).toBe(sha256Hex(decodeURIComponent(link![1])));
    expect(job.html).toContain('Choose your password');
    expect(`${job.html}\n${job.text}`).not.toMatch(/temporary password/i);

    // The password the account was made with appears nowhere in the email.
    expect(`${job.html}\n${job.text}\n${job.subject}`).not.toContain('Known-Generated-Pass-123');
    expect(s.prisma.user.create.mock.calls[0][0].data.password).not.toBe('Known-Generated-Pass-123');
  });

  it('says why nothing was sent when email or the app address is not set up, and makes no link', async () => {
    const noMail = setup({ mail: false });
    expect((await noMail.add()).credentialsEmail).toMatchObject({ sent: false, reason: 'Email is not configured on the server' });
    const noUrl = setup({ appUrl: '' });
    expect((await noUrl.add()).credentialsEmail).toMatchObject({ sent: false, reason: expect.stringContaining('APP_URL') });
    expect(noMail.prisma.passwordResetToken.create).not.toHaveBeenCalled();
    expect(noUrl.prisma.passwordResetToken.create).not.toHaveBeenCalled();
  });
});

describe('welcomeEmail', () => {
  it('escapes what the admin typed', () => {
    const { html } = welcomeEmail({
      firstName: '<b>Ana</b>',
      organizationName: 'Skyline & Co',
      roleName: 'Agent',
      email: 'ana@skyline.test',
      setPasswordUrl: 'https://realtyva.ai/reset-password?token=abc&invite=1',
      expiresInDays: 7,
    });
    expect(html).toContain('&lt;b&gt;Ana&lt;/b&gt;');
    expect(html).toContain('Skyline &amp; Co');
    expect(html).toContain('href="https://realtyva.ai/reset-password?token=abc&amp;invite=1"');
    expect(html).toContain('expires in 7 days');
  });
});
