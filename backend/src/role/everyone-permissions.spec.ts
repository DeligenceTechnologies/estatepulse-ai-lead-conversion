import { describe, expect, it } from 'vitest';
import {
  ALL_PERMISSIONS,
  DEFAULT_ROLES,
  EVERYONE_PERMISSIONS,
  GRANTABLE_PERMISSIONS,
  OWNER_ONLY_PERMISSIONS,
  PERMISSION_GROUPS,
  PERMISSIONS as P,
  basePermissionOf,
  effectivePermissions,
  withBasePermissions,
} from './permissions';

describe('what every member has', () => {
  it('is never on the Roles screen, and neither is seeing the whole office: that is the Owner\'s alone', () => {
    for (const key of EVERYONE_PERMISSIONS) expect(GRANTABLE_PERMISSIONS).not.toContain(key);
    for (const key of ALL_PERMISSIONS.filter((k) => k.endsWith('.view_all'))) {
      expect(GRANTABLE_PERMISSIONS).not.toContain(key);
      expect(OWNER_ONLY_PERMISSIONS).toContain(key);
    }
    for (const key of [P.LEAD_ASSIGN, P.LEAD_EDIT, P.LEAD_CREATE, P.LEAD_RECEIVE]) expect(GRANTABLE_PERMISSIONS).not.toContain(key);
  });

  it('gives nothing Owner-only to a role that still stores it from before', () => {
    const held = effectivePermissions([{ isSystem: false, permissions: [P.LEAD_VIEW_ALL, P.LEAD_ASSIGN, P.FOLLOWUP_VIEW] }]);
    expect(held).toContain(P.FOLLOWUP_VIEW);
    expect(held).not.toContain(P.LEAD_VIEW_ALL);
    expect(held).not.toContain(P.LEAD_ASSIGN);
  });

  it('never includes seeing the whole office or getting leads', () => {
    expect(EVERYONE_PERMISSIONS.some((k) => k.endsWith('.view_all'))).toBe(false);
    expect(EVERYONE_PERMISSIONS).not.toContain(P.LEAD_RECEIVE);
  });

  it('is given to a member of any role, and to one with only a blank role', () => {
    expect(effectivePermissions([{ isSystem: false, permissions: [] }])).toEqual(expect.arrayContaining([...EVERYONE_PERMISSIONS]));
    const agent = effectivePermissions([{ isSystem: false, permissions: DEFAULT_ROLES.AGENT.permissions }]);
    expect(agent).toEqual(expect.arrayContaining([...EVERYONE_PERMISSIONS]));
    expect(agent.filter((k) => k.endsWith('.view_all'))).toEqual([]);
  });

  it('is not given to RealtyVA staff, who get nothing of the customer app', () => {
    expect(effectivePermissions([{ isSystem: false, permissions: ['platform.admin'] }])).toEqual(['platform.admin']);
  });

  it('gives the Owner everything', () => {
    expect(new Set(effectivePermissions([{ isSystem: true, permissions: [] }]))).toEqual(new Set(ALL_PERMISSIONS));
  });

  it('comes off a role when it is saved, and pulls in no base', () => {
    expect(withBasePermissions([P.LEAD_VIEW, P.LEAD_EDIT, P.CALL_VIEW, P.CALL_VIEW_ALL, P.LEAD_RECEIVE, P.ROLE_EDIT])).toEqual([P.ROLE_VIEW, P.ROLE_EDIT]);
  });

  it('leaves a module with a page of its own its view as base', () => {
    expect(withBasePermissions([P.FOLLOWUP_EDIT])).toEqual([P.FOLLOWUP_VIEW, P.FOLLOWUP_EDIT]);
    const lead = PERMISSION_GROUPS.find((g) => g.module === 'lead')!;
    expect(basePermissionOf(lead)).toBeUndefined();
  });

  it('lets every member see their working hours; only the Owner changes them', () => {
    expect(EVERYONE_PERMISSIONS).toContain(P.AVAILABILITY_VIEW);
    expect(OWNER_ONLY_PERMISSIONS).toContain(P.AVAILABILITY_EDIT);
    expect(effectivePermissions([{ isSystem: false, permissions: [P.AVAILABILITY_EDIT] }])).not.toContain(P.AVAILABILITY_EDIT);
    expect(effectivePermissions([{ isSystem: true, permissions: [] }])).toContain(P.AVAILABILITY_EDIT);
  });

  it('says on each page every member has what they always get there', () => {
    const always = ['assistant', 'dashboard', 'lead', 'call', 'conversation', 'ai_usage', 'appointment', 'availability'];
    for (const module of always) expect(PERMISSION_GROUPS.find((g) => g.module === module)?.everyone).toBeTruthy();
  });
});
