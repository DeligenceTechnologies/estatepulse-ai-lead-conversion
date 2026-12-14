import { describe, expect, it } from 'vitest';
import type { AuthRole } from './api';
import { canOpenView, firstOpenView, ownRolesForMemberForm, profilesFor, VIEW_PERMISSION } from './access';

const role = (name: string, permissions: string[], isSystem = false): AuthRole => ({
  id: `role-${name}`,
  name,
  description: null,
  isSystem,
  permissions,
});

describe('screens by permission', () => {
  it('opens Integrations for a custom role with integration.read, and nothing it lacks', () => {
    const coordinator = ['integration.read'];
    expect(canOpenView('integrations', coordinator)).toBe(true);
    expect(canOpenView('dashboard', coordinator)).toBe(false);
    expect(canOpenView('agents', coordinator)).toBe(false);
    expect(canOpenView('settings', coordinator)).toBe(false);
  });

  it('keeps the screens every signed-in user may read open to all', () => {
    expect(canOpenView('conversations', [])).toBe(true);
    expect(canOpenView('calls', [])).toBe(true);
    expect(canOpenView('my_availability', [])).toBe(true);
  });

  it('lands someone without lead.read on the first screen they can open, in sidebar order', () => {
    expect(firstOpenView(['lead.read'])).toBe('dashboard');
    expect(firstOpenView(['integration.read'])).toBe('conversations');
    expect(canOpenView(firstOpenView([]), [])).toBe(true);
  });

  it('asks for permissions that exist', () => {
    const known = new Set([
      'organization.read', 'user.read', 'role.read', 'lead.read', 'lead.import',
      'integration.read', 'automation.read', 'assistant.use', 'billing.read',
    ]);
    for (const permission of Object.values(VIEW_PERMISSION)) expect(known.has(permission!)).toBe(true);
  });
});

describe('which shells a person gets', () => {
  it('gives an Owner the office app', () => {
    expect(profilesFor([role('Owner', [], true)], ['lead.read', 'user.read'])).toEqual(['owner']);
  });

  it('keeps the default Agent role in the agent workspace', () => {
    expect(profilesFor([role('Agent', ['assistant.use'])], ['assistant.use'])).toEqual(['agent']);
  });

  it('gives a custom role whose permissions open an office screen the office app first', () => {
    const coordinator = role('Transaction coordinator', ['integration.read']);
    expect(profilesFor([coordinator], coordinator.permissions)).toEqual(['owner', 'agent']);
  });

  it('lets an Owner who also takes leads switch, as before', () => {
    expect(profilesFor([role('Owner', [], true), role('Agent', ['assistant.use'])], ['lead.read'])).toEqual(['owner', 'agent']);
  });

  it('does not count permissions that open no screen of their own', () => {
    const editor = role('Editor', ['lead.update', 'lead.assign', 'user.create']);
    expect(profilesFor([editor], editor.permissions)).toEqual(['agent']);
  });
});

describe('roles for the member form without role.read', () => {
  it("offers the caller's own roles, in the shape the form reads", () => {
    const manager = role('Manager', ['user.read', 'user.create', 'user.update']);
    expect(ownRolesForMemberForm([manager])).toEqual([
      { id: 'role-Manager', name: 'Manager', isSystem: false, description: null, permissions: manager.permissions, _count: { users: 0 } },
    ]);
  });
});
