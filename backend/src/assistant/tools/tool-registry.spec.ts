import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { AuthContext } from '@/auth/auth.types';
import { PERMISSIONS } from '@/role/permissions';
import { SYSTEM_PROMPT } from '../assistant.prompt';
import { ToolRegistry, toolSpecs } from './tool-registry.service';

/** The real catalog, built with stand-in services: no tool calls a service until it runs. */
function registry(plan: { enforced: boolean; features: string[] } = { enforced: false, features: [] }): ToolRegistry {
  const stub: any = new Proxy({}, { get: () => ({}) });
  const entitlements = { get: async () => plan };
  // 21 services, the config, then memory and entitlements.
  return new (ToolRegistry as any)(...Array.from({ length: 21 }, () => stub), { disabledTools: new Set() }, stub, entitlements);
}

const as = (permissions: string[]): AuthContext => ({ userId: 'u', organizationId: 'o', sessionId: 's', roleIds: [], permissions: permissions as any });

describe('ToolRegistry: one tool list for everyone', () => {
  it('offers every tool, sorted by code point, so every request starts with the same bytes', () => {
    const names = registry()
      .definitions()
      .map((d) => d.name);
    expect(names.length).toBeGreaterThan(0);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual([...names].sort((a, b) => (a < b ? -1 : 1)));
  });

  it('the system prompt names only tools that exist, so the model is never told to call a removed one', () => {
    const tools = registry();
    // Everything_written_like_this, except the names of the blocks a message carries.
    const named = [...new Set(SYSTEM_PROMPT.replace(/<\w+>/g, '').match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? [])];
    expect(named.length).toBeGreaterThan(10);
    expect(named.filter((n) => !tools.get(n))).toEqual([]);
  });

  it('gives the same bytes whatever order the tools were registered in', () => {
    const tool = (name: string) => ({ name, description: `${name} tool`, label: name, tier: 'read', permissions: [], input: z.object({ q: z.string() }), run: async () => null });
    const tools = [tool('leads_assign'), tool('lead_search'), tool('Lead_zed')] as any[];
    const forward = toolSpecs(tools);
    expect(JSON.stringify(toolSpecs([...tools].reverse()))).toBe(JSON.stringify(forward));
    // Code point order: capitals first, then "lead_search" before "leads_assign" ("_" is below "s").
    expect(forward.map((t) => t.name)).toEqual(['Lead_zed', 'lead_search', 'leads_assign']);
  });

  it('names the tools a role lacks, and none for a role that has every permission', async () => {
    const tools = registry();
    const denied = await tools.deniedFor(as([PERMISSIONS.LEAD_VIEW, PERMISSIONS.LEAD_EDIT, PERMISSIONS.CALL_ASSISTANT_VIEW, PERMISSIONS.CALL_ASSISTANT_EDIT]));
    const agent = [...denied.owner, ...denied.role];
    expect(agent).toEqual(expect.arrayContaining(['lead_assign', 'leads_assign']));
    expect(agent).not.toContain('lead_search');
    expect(agent).not.toContain('lead_update');
    // Assigning is the Owner's alone: no role can be given it, so it is not listed as something an owner can allow.
    expect(denied.owner).toEqual(expect.arrayContaining(['lead_assign', 'leads_assign']));
    expect(denied.role).not.toContain('lead_assign');
    // A sequence change is a permission a role can be given.
    expect(denied.role).toContain('sequence_enroll');
    expect(denied.owner).not.toContain('sequence_enroll');

    const everything = Object.values(PERMISSIONS);
    expect(await tools.deniedFor(as(everything))).toEqual({ owner: [], role: [], plan: [] });
  });

});
