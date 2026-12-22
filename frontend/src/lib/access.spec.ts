import { describe, expect, it } from 'vitest';
import type { AuthRole } from './api';
import { canOpenView, firstOpenView, ownRolesForMemberForm, VIEW_PERMISSION } from './access';

const role = (name: string, permissions: string[], isSystem = false): AuthRole => ({
  id: `role-${name}`,
  name,
  description: null,
  isSystem,
  permissions,
});

/** Someone holding these permissions. */
const as = (permissions: string[]) => ({ permissions });

describe('pages by permission', () => {
  it('opens Integrations for a custom role with integration.view, and nothing it lacks', () => {
    const coordinator = as(['integration.view']);
    expect(canOpenView('integrations', coordinator)).toBe(true);
    expect(canOpenView('dashboard', coordinator)).toBe(false);
    expect(canOpenView('agents', coordinator)).toBe(false);
    expect(canOpenView('settings', coordinator)).toBe(false);
  });

  it('opens each page with its own permission, Help & Support for all', () => {
    expect(canOpenView('support', as([]))).toBe(true);
    expect(canOpenView('calls', as(['lead.view']))).toBe(false);
    expect(canOpenView('calls', as(['call.view']))).toBe(true);
    expect(canOpenView('conversations', as(['conversation.view']))).toBe(true);
    expect(canOpenView('followups', as(['followup.view']))).toBe(true);
    expect(canOpenView('ai_settings', as(['call_assistant.view']))).toBe(true);
    expect(canOpenView('my_availability', as([]))).toBe(false);
    expect(canOpenView('my_availability', as(['availability.view']))).toBe(true);
  });

  it('opens the same Leads page for an agent (own leads) as for an owner (whole office)', () => {
    expect(canOpenView('leads', as(['lead.view']))).toBe(true);
    expect(canOpenView('leads', as(['lead.view', 'lead.view_all']))).toBe(true);
  });

  it('lands someone on the first page they can open, in sidebar order', () => {
    expect(firstOpenView(as(['dashboard.view']))).toBe('dashboard');
    expect(firstOpenView(as(['assistant.use', 'lead.view']))).toBe('leads');
    expect(firstOpenView(as(['integration.view']))).toBe('integrations');
    expect(firstOpenView(as([]))).toBe('support');
  });

  it('asks for permissions that exist', () => {
    const known = new Set([
      'assistant.use', 'dashboard.view', 'ai_usage.view', 'call_assistant.view', 'integration.view', 'lead.view',
      'followup.view', 'import.view', 'duplicate.view', 'call.view', 'conversation.view', 'appointment.view',
      'availability.view', 'billing.view', 'organization.view', 'user.view', 'role.view',
    ]);
    for (const permission of Object.values(VIEW_PERMISSION)) expect(known.has(permission!)).toBe(true);
  });
});

describe('roles for the member form without role.view', () => {
  it("offers the caller's own roles, in the shape the form reads", () => {
    const manager = role('Manager', ['user.view', 'user.create', 'user.edit']);
    expect(ownRolesForMemberForm([manager])).toEqual([
      { id: 'role-Manager', name: 'Manager', isSystem: false, description: null, permissions: manager.permissions, _count: { users: 0 } },
    ]);
  });
});
