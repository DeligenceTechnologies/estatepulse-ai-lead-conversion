import { ForbiddenException } from '@nestjs/common';
import { EVERYONE_PERMISSIONS, effectivePermissions, PERMISSION_GROUPS } from './permissions';

/**
 * Who may hand out access. Holding user.update or role.update is not enough on its own: without these
 * checks a member with a custom role ("Manager") could give themselves the Owner role, reset an
 * Owner's password, or add every permission to their own role.
 *
 * The rule: an Owner may do anything. Anyone else may only give out, change or take away access they
 * hold themselves, and may never touch an Owner.
 */

/** A role as far as access goes. The system (Owner) role grants every permission. */
export interface RoleGrant {
  isSystem: boolean;
  permissions: readonly string[];
}

/** The caller: what they hold, and whether one of their roles is the Owner role. */
export interface Actor {
  permissions: readonly string[];
  isOwner: boolean;
}

const LABELS = new Map<string, string>(PERMISSION_GROUPS.flatMap((group) => group.permissions.map((p) => [p.key, p.label] as const)));

/** The permissions in `wanted` the caller does not hold. What every member has counts as held: giving it gives nothing. */
export function missingPermissions(actor: Actor, wanted: readonly string[]): string[] {
  const held = new Set([...EVERYONE_PERMISSIONS, ...actor.permissions]);
  return [...new Set(wanted)].filter((permission) => !held.has(permission));
}

const named = (permissions: string[]) => permissions.map((p) => `"${LABELS.get(p) ?? p}"`).join(', ');

/** Giving someone roles, or a role permissions: never the Owner role, never more than the caller holds. */
export function assertCanGrant(actor: Actor, roles: readonly RoleGrant[]): void {
  if (actor.isOwner) return;
  if (roles.some((role) => role.isSystem)) {
    throw new ForbiddenException('Only an Owner can give someone the Owner role.');
  }
  const missing = missingPermissions(actor, effectivePermissions(roles.map((r) => ({ isSystem: r.isSystem, permissions: [...r.permissions] }))));
  if (missing.length) {
    throw new ForbiddenException(`You can't give out access you don't have yourself: ${named(missing)}.`);
  }
}

/** Changing or removing a team member: an Owner only by an Owner, anyone else only by someone who holds all their access. */
export function assertCanManageMember(actor: Actor, memberRoles: readonly RoleGrant[]): void {
  if (actor.isOwner) return;
  if (memberRoles.some((role) => role.isSystem)) {
    throw new ForbiddenException('Only an Owner can change or remove an Owner.');
  }
  const missing = missingPermissions(actor, memberRoles.flatMap((role) => role.permissions));
  if (missing.length) {
    throw new ForbiddenException("You can't change or remove a team member who has access you don't have.");
  }
}

/** Editing or deleting a role: only by an Owner, or by someone who holds every permission it has. */
export function assertCanEditRole(actor: Actor, role: RoleGrant): void {
  if (actor.isOwner) return;
  const missing = missingPermissions(actor, role.permissions);
  if (missing.length) {
    throw new ForbiddenException(`You can't change a role that has access you don't have: ${named(missing)}.`);
  }
}
