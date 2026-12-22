import { ConflictException } from '@nestjs/common';
import { DEFAULT_ROLES } from './permissions';

/**
 * The Agent role is found by its name (AGENT_ROLE_WHERE in lead/lead-scope.ts: not the system
 * role, name "Agent" in any case). New-lead assignment, live call transfers, chat takeover and
 * calendar members all look for it that way, so renaming or deleting it would quietly stop all of
 * them with no error anywhere. Its name is therefore fixed, and it cannot be deleted.
 */
export const isAgentRole = (role: { isSystem: boolean; name: string }): boolean =>
  !role.isSystem && role.name.toLowerCase() === DEFAULT_ROLES.AGENT.name.toLowerCase();

const WHY = 'new leads, live call transfers and chat takeover go to members with this role';
export const AGENT_ROLE_RENAME = `The Agent role keeps its name: ${WHY}.`;
export const AGENT_ROLE_DELETE = `The Agent role cannot be deleted: ${WHY}.`;

/** Refuses a change that would rename the Agent role. A change of case only ("agent") still matches, so it is allowed. */
export function assertAgentRoleKeepsName(role: { isSystem: boolean; name: string }, name: string | undefined): void {
  if (name === undefined || !isAgentRole(role)) return;
  if (!isAgentRole({ isSystem: false, name })) throw new ConflictException(AGENT_ROLE_RENAME);
}

export function assertNotAgentRole(role: { isSystem: boolean; name: string }): void {
  if (isAgentRole(role)) throw new ConflictException(AGENT_ROLE_DELETE);
}
