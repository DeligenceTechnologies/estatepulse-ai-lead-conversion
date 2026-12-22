import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import type { AuthContext } from '@/auth/auth.types';
import { PermissionsGuard } from '@/role/guards/permissions.guard';
import { DEFAULT_ROLES, EVERYONE_PERMISSIONS, OWNER_ONLY_PERMISSIONS, PERMISSION_GROUPS, PERMISSIONS } from '@/role/permissions';
import { AssistantController } from './assistant.controller';

/** Who gets through to each assistant route, through the real guard and the controller's decorators. */
const guard = new PermissionsGuard(new Reflector());
const user = (permissions: string[]): AuthContext => ({ userId: 'u', organizationId: 'o', sessionId: 's', roleIds: [], permissions });
const call = (route: keyof AssistantController, auth: AuthContext) => {
  const handler = AssistantController.prototype[route] as (...args: unknown[]) => unknown;
  const context = {
    getHandler: () => handler,
    getClass: () => AssistantController,
    switchToHttp: () => ({ getRequest: () => ({ auth }) }),
  } as unknown as ExecutionContext;
  try {
    return guard.canActivate(context);
  } catch {
    return false;
  }
};

const CHAT_ROUTES = ['send', 'confirm', 'reject', 'list', 'thread', 'remove', 'stop', 'feed', 'progress', 'stopBulk', 'rate'] as const;

describe('assistant.use', () => {
  it('a role without it cannot chat, approve, read chats or see the Activity panel', () => {
    const agent = user(['dashboard.view', 'lead.view', 'call.view', 'conversation.view', 'appointment.view', 'duplicate.view', 'lead.edit', 'lead.outreach', 'duplicate.merge']);
    for (const route of CHAT_ROUTES) expect(call(route, agent), route).toBe(false);
  });

  it('a role with it can use every chat route', () => {
    const agent = user(['assistant.use']);
    for (const route of CHAT_ROUTES) expect(call(route, agent), route).toBe(true);
  });

  it('status answers everyone, so the app knows to hide the assistant', () => {
    expect(call('status', user([]))).toBe(true);
  });

  it('the settings and the log stay for owners, whether or not they use the assistant', () => {
    expect(call('getSettings', user(['organization.view', 'ai_usage.view_all']))).toBe(true);
    expect(call('updateSettings', user(['organization.view', 'ai_usage.view_all']))).toBe(false);
    expect(call('updateSettings', user(['organization.edit', 'assistant.manage']))).toBe(true);
    expect(call('log', user(['assistant.use']))).toBe(false);
  });

  it('every member has it; its bigger powers (bulk, CRM edits, settings) are the Owner\'s alone', () => {
    expect(EVERYONE_PERMISSIONS).toContain(PERMISSIONS.ASSISTANT_USE);
    const group = PERMISSION_GROUPS.find((g) => g.module === 'assistant');
    expect(group?.everyone).toBeTruthy();
    expect(group?.permissions).toEqual([]);
    expect(OWNER_ONLY_PERMISSIONS).toEqual(expect.arrayContaining([PERMISSIONS.ASSISTANT_BULK, PERMISSIONS.ASSISTANT_CRM_WRITE, PERMISSIONS.ASSISTANT_MANAGE]));
    // CRM edits from chat are the owner's to grant: never in the Agent role by default.
    expect(DEFAULT_ROLES.AGENT.permissions).not.toContain(PERMISSIONS.ASSISTANT_CRM_WRITE);
    // Not under Call Assistant, where ticking it would also tick call_assistant.view.
    expect(PERMISSION_GROUPS.find((g) => g.module === 'call_assistant')?.permissions.map((p) => p.key)).not.toContain(PERMISSIONS.ASSISTANT_BULK);
  });
});
