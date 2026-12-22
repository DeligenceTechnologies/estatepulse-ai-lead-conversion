import { ConflictException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { assertAgentRoleKeepsName, assertNotAgentRole, isAgentRole } from './agent-role';

const agent = { isSystem: false, name: 'Agent' };
const owner = { isSystem: true, name: 'Owner' };
const manager = { isSystem: false, name: 'Manager' };

describe('the Agent role keeps its name', () => {
  it('knows the Agent role in any case, never the system role', () => {
    expect(isAgentRole(agent)).toBe(true);
    expect(isAgentRole({ isSystem: false, name: 'AGENT' })).toBe(true);
    expect(isAgentRole({ isSystem: true, name: 'Agent' })).toBe(false);
    expect(isAgentRole(manager)).toBe(false);
  });

  it('refuses a rename, and says why', () => {
    expect(() => assertAgentRoleKeepsName(agent, 'Sales Agent')).toThrow(ConflictException);
    expect(() => assertAgentRoleKeepsName(agent, 'Sales Agent')).toThrow(/keeps its name: new leads, live call transfers/);
  });

  it('allows the same name, a change of case, or no name in the change', () => {
    expect(() => assertAgentRoleKeepsName(agent, 'Agent')).not.toThrow();
    expect(() => assertAgentRoleKeepsName(agent, 'agent')).not.toThrow();
    expect(() => assertAgentRoleKeepsName(agent, undefined)).not.toThrow();
  });

  it('leaves every other role free to be renamed', () => {
    expect(() => assertAgentRoleKeepsName(manager, 'Team Lead')).not.toThrow();
    expect(() => assertAgentRoleKeepsName(owner, 'Boss')).not.toThrow();
  });

  it('refuses to delete the Agent role only', () => {
    expect(() => assertNotAgentRole(agent)).toThrow(/cannot be deleted/);
    expect(() => assertNotAgentRole(manager)).not.toThrow();
  });
});
