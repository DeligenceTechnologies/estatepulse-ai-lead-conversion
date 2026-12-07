import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { AuthContext } from '@/auth/auth.types';
import { PERMISSIONS } from '@/role/permissions';
import { ToolRegistry, toolSpecs } from './tool-registry.service';

/** The real catalog, built with stand-in services: no tool calls a service until it runs. */
function registry(plan: { enforced: boolean; features: string[] } = { enforced: false, features: [] }): ToolRegistry {
  const stub: any = new Proxy({}, { get: () => ({}) });
  const entitlements = { get: async () => plan };
  // 21 services, the config, then memory, entitlements, and the CRM contacts and outbox.
  return new (ToolRegistry as any)(...Array.from({ length: 21 }, () => stub), { disabledTools: new Set() }, stub, entitlements, stub, stub);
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
    const agent = (await tools.deniedFor(as([PERMISSIONS.LEAD_READ, PERMISSIONS.LEAD_UPDATE, PERMISSIONS.AUTOMATION_READ, PERMISSIONS.AUTOMATION_UPDATE]))).role;
    expect(agent).toEqual(expect.arrayContaining(['lead_assign', 'leads_assign']));
    expect(agent).not.toContain('lead_search');
    expect(agent).not.toContain('lead_update');

    const everything = Object.values(PERMISSIONS);
    expect(await tools.deniedFor(as(everything))).toEqual({ role: [], plan: [] });
  });

  it("offers the CRM tools to everyone too, and names them as not in the plan for an office without Advanced CRM", async () => {
    const names = registry().definitions().map((d) => d.name);
    expect(names).toEqual(expect.arrayContaining(['crm_contact_get', 'crm_contact_search', 'crm_contact_update', 'crm_note_add', 'crm_import']));
    const everything = Object.values(PERMISSIONS);
    const denied = await registry({ enforced: true, features: ['ai_assistant'] }).deniedFor(as(everything));
    expect(denied.plan).toEqual(['crm_contact_get', 'crm_contact_search', 'crm_contact_update', 'crm_import', 'crm_note_add']);
    expect(denied.role).toEqual([]);
  });
});
