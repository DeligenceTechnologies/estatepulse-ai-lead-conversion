import { describe, expect, it, vi } from 'vitest';
import { JwtAuthGuard } from '@/auth/guards/jwt-auth.guard';
import { EVERYONE_PERMISSIONS, PERMISSIONS as P, effectivePermissions, rolesInView } from './permissions';

const owner = { id: 'r-owner', isSystem: true, permissions: [] as string[] };
const agent = { id: 'r-agent', isSystem: false, permissions: [] as string[] };
const lead = { id: 'r-lead', isSystem: false, permissions: [P.FOLLOWUP_VIEW] as string[] };

describe('"View as: Agent" (rolesInView)', () => {
  it('leaves the Owner role out for an owner who also takes leads, so they get what an agent gets', () => {
    const view = rolesInView([owner, agent], true);
    expect(view).toMatchObject({ viewAs: 'agent', canSwitchView: true });
    expect(view.roles).toEqual([agent]);
    const held = effectivePermissions(view.roles);
    expect([...held].sort()).toEqual([...EVERYONE_PERMISSIONS].sort());
    expect(held).not.toContain(P.LEAD_VIEW_ALL);
    expect(held).not.toContain(P.USER_VIEW);
  });

  it('keeps what the other role gives', () => {
    expect(effectivePermissions(rolesInView([owner, lead], true).roles)).toContain(P.FOLLOWUP_VIEW);
  });

  it('changes nothing unless asked', () => {
    const view = rolesInView([owner, agent], false);
    expect(view).toMatchObject({ viewAs: null, canSwitchView: true });
    expect(view.roles).toEqual([owner, agent]);
    expect(effectivePermissions(view.roles)).toContain(P.LEAD_VIEW_ALL);
  });

  it('can never give anyone more: an owner alone, an agent alone and nobody are answered as they are', () => {
    expect(rolesInView([owner], true)).toEqual({ roles: [owner], viewAs: null, canSwitchView: false });
    expect(rolesInView([agent], true)).toEqual({ roles: [agent], viewAs: null, canSwitchView: false });
    expect(rolesInView([agent, lead], true)).toEqual({ roles: [agent, lead], viewAs: null, canSwitchView: false });
    expect(rolesInView([], true)).toEqual({ roles: [], viewAs: null, canSwitchView: false });
  });
});

describe('the sign-in guard reads the view from the request', () => {
  const run = async (roles: (typeof owner)[], header: string | undefined) => {
    const request: { headers: Record<string, string | undefined>; auth?: { roleIds: string[]; permissions: string[]; viewAs?: string } } = {
      headers: { authorization: 'Bearer t', 'x-view-as': header },
    };
    const session = {
      userId: 'u1',
      expiresAt: new Date(Date.now() + 60_000),
      revokedAt: null,
      lastSeenAt: new Date(),
      user: { status: 'active', organization: { status: 'active' }, extraPermissions: [], roles: roles.map((role) => ({ role })) },
    };
    const guard = new JwtAuthGuard(
      { getAllAndOverride: () => false } as never,
      { verifyAccessToken: () => ({ sub: 'u1', orgId: 'o1', sid: 's1' }) } as never,
      { userSession: { findUnique: vi.fn(async () => session), update: vi.fn(async () => ({})) } } as never,
    );
    await guard.canActivate({ getHandler: () => null, getClass: () => null, getType: () => 'http', switchToHttp: () => ({ getRequest: () => request }) } as never);
    return request.auth!;
  };

  it('an owner who also takes leads, asking for the agent view, is an agent for that request', async () => {
    const auth = await run([owner, agent], 'agent');
    expect(auth.viewAs).toBe('agent');
    expect(auth.roleIds).toEqual(['r-agent']);
    expect(auth.permissions).not.toContain(P.LEAD_VIEW_ALL);
    expect(auth.permissions).toContain(P.LEAD_VIEW);
  });

  it('the same person without the header keeps everything', async () => {
    const auth = await run([owner, agent], undefined);
    expect(auth.viewAs).toBeUndefined();
    expect(auth.roleIds).toEqual(['r-owner', 'r-agent']);
    expect(auth.permissions).toContain(P.LEAD_VIEW_ALL);
  });

  it('the header does nothing for an owner without another role, an agent, or any other value', async () => {
    expect((await run([owner], 'agent')).permissions).toContain(P.LEAD_VIEW_ALL);
    expect((await run([agent], 'agent')).permissions).not.toContain(P.LEAD_VIEW_ALL);
    expect((await run([owner, agent], 'owner')).permissions).toContain(P.LEAD_VIEW_ALL);
    expect((await run([owner, agent], 'AGENT')).permissions).toContain(P.LEAD_VIEW_ALL);
  });
});
