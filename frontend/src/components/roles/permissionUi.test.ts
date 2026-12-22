import { describe, expect, it } from 'vitest';
import type { PermissionGroup } from '../../utils/usersApi';
import { accessSummary, actionOf, actionsHeld, actionsOf, rolePages, setAll, toggleAction } from './permissionUi';

const followups: PermissionGroup = {
  module: 'followup',
  label: 'Follow-ups',
  permissions: [
    { key: 'followup.view', label: 'View' },
    { key: 'followup.create', label: 'Create' },
    { key: 'followup.edit', label: 'Edit' },
    { key: 'followup.delete', label: 'Delete' },
  ],
};
const integrations: PermissionGroup = {
  module: 'integration',
  label: 'Integrations',
  permissions: [
    { key: 'integration.view', label: 'View' },
    { key: 'integration.connect', label: 'Connect' },
    { key: 'integration.disconnect', label: 'Disconnect' },
    { key: 'integration.phone_numbers', label: 'Numbers' },
  ],
};
const imports: PermissionGroup = {
  module: 'import',
  label: 'Import Review',
  permissions: [
    { key: 'import.view', label: 'View' },
    { key: 'import.upload', label: 'Upload' },
    { key: 'import.approve', label: 'Approve' },
  ],
};
// A page every member has: the server sends it with nothing a role can give.
const leads: PermissionGroup = { module: 'lead', label: 'Leads', permissions: [] };

describe('View, Create, Edit, Delete and All', () => {
  it('puts every permission under one of the four', () => {
    expect(actionOf('import.upload')).toBe('create');
    expect(actionOf('import.approve')).toBe('edit');
    expect(actionOf('integration.disconnect')).toBe('delete');
    expect(actionOf('billing.manage')).toBe('edit');
    expect(actionsOf(followups)).toEqual(['view', 'create', 'edit', 'delete']);
    expect(actionsOf(imports)).toEqual(['view', 'create', 'edit']);
    expect(actionsOf(integrations)).toEqual(['view', 'edit', 'delete']);
  });

  it('turns View on with anything else, and the page off with View', () => {
    expect(toggleAction([], followups, 'edit').sort()).toEqual(['followup.edit', 'followup.view']);
    expect(toggleAction(['followup.view', 'followup.edit', 'role.view'], followups, 'view')).toEqual(['role.view']);
    expect(toggleAction(['followup.view', 'followup.edit'], followups, 'edit')).toEqual(['followup.view']);
    // Edit on Integrations is connecting and phone numbers together.
    expect(toggleAction([], integrations, 'edit').sort()).toEqual(['integration.connect', 'integration.phone_numbers', 'integration.view']);
  });

  it('All turns the whole page on or off, leaving other pages alone', () => {
    expect(setAll(['role.view'], followups, true).sort()).toEqual(['followup.create', 'followup.delete', 'followup.edit', 'followup.view', 'role.view']);
    expect(setAll(['role.view', 'followup.view', 'followup.edit'], followups, false)).toEqual(['role.view']);
  });

  it('says what a role has on a page', () => {
    expect(accessSummary([], followups)).toBe('No access');
    expect(accessSummary(['followup.view', 'followup.edit'], followups)).toBe('View, Edit');
    expect(accessSummary(['followup.view', 'followup.create', 'followup.edit', 'followup.delete'], followups)).toBe('All');
    expect(actionsHeld(['integration.view', 'integration.connect'], integrations)).toEqual(['view']);
  });

  it('leaves the pages every member has off the list', () => {
    expect(rolePages([leads, followups]).map((g) => g.module)).toEqual(['followup']);
  });
});
