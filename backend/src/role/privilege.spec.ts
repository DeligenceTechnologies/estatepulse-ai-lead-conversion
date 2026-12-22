import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { PERMISSIONS as P } from './permissions';
import { assertCanEditRole, assertCanGrant, assertCanManageMember, type Actor } from './privilege';

const owner: Actor = { isOwner: true, permissions: [] };
/** A typical custom "Manager": runs the team, not billing or roles. */
const manager: Actor = { isOwner: false, permissions: [P.USER_VIEW, P.USER_EDIT, P.USER_CREATE, P.LEAD_VIEW, P.ROLE_VIEW, P.ROLE_EDIT] };
const ownerRole = { isSystem: true, permissions: [] };
const agentRole = { isSystem: false, permissions: [P.LEAD_RECEIVE] };
const leadRole = { isSystem: false, permissions: [P.LEAD_VIEW] };
const billingRole = { isSystem: false, permissions: [P.BILLING_MANAGE] };

describe('who may hand out access', () => {
  it('lets an Owner do anything', () => {
    expect(() => assertCanGrant(owner, [ownerRole, billingRole])).not.toThrow();
    expect(() => assertCanManageMember(owner, [ownerRole])).not.toThrow();
    expect(() => assertCanEditRole(owner, billingRole)).not.toThrow();
  });

  it('never lets anyone else give the Owner role', () => {
    expect(() => assertCanGrant(manager, [ownerRole])).toThrow(/Only an Owner can give someone the Owner role/);
    expect(() => assertCanGrant({ isOwner: false, permissions: Object.values(P) }, [ownerRole])).toThrow(ForbiddenException);
  });

  it('refuses access the giver does not hold, and names it', () => {
    expect(() => assertCanGrant(manager, [billingRole])).toThrow(/don't have yourself: "Change or cancel the plan/);
    expect(() => assertCanGrant(manager, [{ isSystem: false, permissions: [P.LEAD_VIEW, P.ROLE_CREATE] }])).toThrow(ForbiddenException);
  });

  it('allows access the giver holds', () => {
    expect(() => assertCanGrant(manager, [leadRole])).not.toThrow();
    expect(() => assertCanGrant(manager, [{ isSystem: false, permissions: [P.LEAD_VIEW, P.USER_VIEW] }])).not.toThrow();
  });

  it('never lets anyone but an Owner change or remove an Owner', () => {
    expect(() => assertCanManageMember(manager, [ownerRole])).toThrow(/Only an Owner can change or remove an Owner/);
    expect(() => assertCanManageMember(manager, [leadRole, ownerRole])).toThrow(ForbiddenException);
  });

  it('refuses changing a member who has access the editor lacks', () => {
    expect(() => assertCanManageMember(manager, [billingRole])).toThrow(/has access you don't have/);
    expect(() => assertCanManageMember(manager, [leadRole])).not.toThrow();
  });

  it('refuses editing a role that has access the editor lacks', () => {
    expect(() => assertCanEditRole(manager, billingRole)).toThrow(/role that has access you don't have/);
    expect(() => assertCanEditRole(manager, leadRole)).not.toThrow();
    expect(() => assertCanEditRole({ isOwner: false, permissions: [] }, agentRole)).toThrow(ForbiddenException);
  });

  it('counts what every member has as held: giving it gives nothing', () => {
    const plain: Actor = { isOwner: false, permissions: [P.ROLE_EDIT] };
    expect(() => assertCanGrant(plain, [{ isSystem: false, permissions: [P.ASSISTANT_USE, P.CALL_VIEW, P.AVAILABILITY_VIEW] }])).not.toThrow();
    // Owner-only permissions give nothing on a role, so putting one there hands out nothing either.
    expect(() => assertCanGrant(plain, [{ isSystem: false, permissions: [P.AVAILABILITY_EDIT, P.CALL_VIEW_ALL] }])).not.toThrow();
    expect(() => assertCanGrant(plain, [{ isSystem: false, permissions: [P.FOLLOWUP_VIEW] }])).toThrow(ForbiddenException);
  });
});
