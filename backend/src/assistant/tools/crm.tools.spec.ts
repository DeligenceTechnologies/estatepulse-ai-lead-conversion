import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/auth/auth.types';
import { Feature } from '@/billing/billing-plans';
import { AppError } from '@/common/errors/app-error';
import type { CrmContactView } from '@/crm/types';
import { PERMISSIONS } from '@/role/permissions';
import { crmTools, planChanges } from './crm.tools';
import { ToolRegistry } from './tool-registry.service';
import type { WriteTool } from './tool';

const auth = (permissions: string[] = [PERMISSIONS.ASSISTANT_USE, PERMISSIONS.ASSISTANT_CRM_WRITE]): AuthContext => ({
  userId: 'u-1',
  organizationId: 'org-1',
  sessionId: 's-1',
  roleIds: [],
  permissions,
});

const CONTACT: CrmContactView = {
  externalId: 'recA',
  name: 'Maria Lopez',
  email: 'maria@example.test',
  phone: '+15125550101',
  fields: [
    { label: 'Name', value: 'Maria Lopez', editable: true },
    { label: 'Phone', value: '+15125550101', editable: true },
    { label: 'EP Status', value: 'engaged', editable: false },
  ],
};

const SOURCE = { id: 'src-1', provider: 'AIRTABLE', name: 'Airtable (Buyers)', integrationId: 'int-1', scope: { container: 'app1:tbl1', mappings: [], ownedFieldKeys: [] }, writeRefusal: null };
const LEAD = { id: 'lead-1', firstName: 'Maria', lastName: 'Lopez', leadSourceId: 'src-1', externalLeadId: 'recA', updatedAt: new Date('2026-11-30T09:00:00Z') };

function setup() {
  const prisma = { lead: { findFirst: vi.fn(async () => LEAD), findMany: vi.fn(async () => []) }, crmOutbox: { findMany: vi.fn(async () => []) } };
  const crm = {
    source: vi.fn(async () => SOURCE),
    linkOf: vi.fn(async () => ({ source: SOURCE, externalId: 'recA' })),
    assertWritable: vi.fn(async () => undefined),
    get: vi.fn(async () => CONTACT),
    enqueue: vi.fn(async () => ({ id: 'ob-1' })),
    capabilities: vi.fn(() => ({ search: true, searchByPhone: true, write: true, notes: false })),
  };
  const outbox = { nudge: vi.fn() };
  const refs = {
    resolve: vi.fn(async (_k: string, ref: string) => {
      if (ref === 'R1') return 'src-1:recA';
      if (ref !== 'L1') throw new AppError('NOT_FOUND', `${ref} is not a lead from this chat that this user can see.`);
      return 'lead-1';
    }),
    issue: vi.fn(async (_k: string, ids: readonly string[]) => new Map(ids.map((id, i) => [id, `R${i + 1}`]))),
  };
  const tools = Object.fromEntries(crmTools({ prisma: prisma as any, crm: crm as any, outbox: outbox as any }).map((t) => [t.name, t]));
  return { prisma, crm, outbox, refs, tools, update: tools.crm_contact_update as WriteTool, note: tools.crm_note_add as WriteTool };
}

describe('CRM tools: definitions', () => {
  it('are five, named by what they do, all behind Advanced CRM', () => {
    const { tools } = setup();
    expect(Object.keys(tools).sort()).toEqual(['crm_contact_get', 'crm_contact_search', 'crm_contact_update', 'crm_import', 'crm_note_add']);
    for (const t of Object.values(tools)) expect(t.feature).toBe(Feature.ADVANCED_CRM);
  });

  it('writes need the owner-granted CRM permission; search needs integration.read; import needs lead.import', () => {
    const { tools } = setup();
    expect(tools.crm_contact_update.permissions).toEqual([PERMISSIONS.ASSISTANT_CRM_WRITE]);
    expect(tools.crm_note_add.permissions).toEqual([PERMISSIONS.ASSISTANT_CRM_WRITE]);
    expect(tools.crm_contact_search.permissions).toEqual([PERMISSIONS.INTEGRATION_READ]);
    expect(tools.crm_import.permissions).toEqual([PERMISSIONS.LEAD_IMPORT]);
  });

  it('zod refuses an extra key, a contact id from the model, a bad ref and too many fields', () => {
    const { update, tools } = setup();
    expect(update.input.safeParse({ lead: 'L1', fields: { Phone: '1' }, externalId: 'recZ' }).success).toBe(false);
    expect(update.input.safeParse({ lead: 'lead-1', fields: { Phone: '1' } }).success).toBe(false);
    expect(update.input.safeParse({ lead: 'L1', fields: {} }).success).toBe(false);
    expect(update.input.safeParse({ lead: 'L1', fields: Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`F${i}`, 'x'])) }).success).toBe(false);
    expect(update.input.safeParse({ lead: 'L1', fields: { Phone: '+15125550199', Name: null } }).success).toBe(true);
    expect(tools.crm_contact_search.input.safeParse({}).success).toBe(false);
    expect(tools.crm_contact_get.input.safeParse({ lead: 'L1', contact: 'R1' }).success).toBe(false);
  });
});

describe('crm_contact_update', () => {
  it('previews the change with the CRM spelling of each field, and leaves out values already there', async () => {
    const { update, refs } = setup();
    const p = await update.preview({ auth: auth(), refs, threadId: 't1' }, { lead: 'L1', fields: { phone: '+15125550199', name: 'Maria Lopez' } });
    expect(p.title).toBe('Update Maria Lopez in Airtable (Buyers)');
    expect(p.changes).toEqual([{ field: 'Phone', from: '+15125550101', to: '+15125550199' }]);
    expect(p.entity).toMatchObject({ type: 'lead', id: 'lead-1' });
  });

  it('refuses a field EstatePulse owns, naming the ones that can be edited', async () => {
    const { update, refs } = setup();
    await expect(update.preview({ auth: auth(), refs, threadId: 't1' }, { lead: 'L1', fields: { 'EP Status': 'closed' } })).rejects.toThrow(/cannot be edited.*Editable fields: Name, Phone/);
  });

  it("gives NOT_FOUND for a lead the user cannot see (another office's or another agent's)", async () => {
    const { update, refs, crm } = setup();
    await expect(update.preview({ auth: auth(), refs, threadId: 't1' }, { lead: 'L9', fields: { Phone: '1' } })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(crm.linkOf).not.toHaveBeenCalled();
  });

  it('queues the change with the approved action as its key, and wakes the outbox', async () => {
    const { update, refs, crm, outbox } = setup();
    const out = await update.run({ auth: auth(), refs, threadId: 't1', actionId: 'act-1' }, { lead: 'L1', fields: { phone: '+15125550199' } });
    expect(out).toMatchObject({ queued: true, crm: 'Airtable (Buyers)', fields: ['Phone'] });
    expect(crm.enqueue).toHaveBeenCalledWith('org-1', expect.objectContaining({ externalId: 'recA', kind: 'set_fields', payload: { fields: { Phone: '+15125550199' } }, idempotencyKey: 'act-1' }));
    expect(outbox.nudge).toHaveBeenCalled();
  });

  it('updates a record found by search (an R ref) when no lead links to it', async () => {
    const { update, refs, crm, prisma } = setup();
    prisma.lead.findFirst.mockResolvedValueOnce(null as any);
    const p = await update.preview({ auth: auth(), refs, threadId: 't1' }, { contact: 'R1', fields: { phone: '+15125550199' } });
    expect(p.title).toBe('Update Maria Lopez in Airtable (Buyers)');
    expect(p.entity).toBeUndefined();
    expect(crm.linkOf).not.toHaveBeenCalled();
    prisma.lead.findFirst.mockResolvedValueOnce(null as any);
    await update.run({ auth: auth(), refs, threadId: 't1', actionId: 'act-2' }, { contact: 'R1', fields: { phone: '+15125550199' } });
    expect(crm.enqueue).toHaveBeenCalledWith('org-1', expect.objectContaining({ leadId: null, externalId: 'recA', idempotencyKey: 'act-2' }));
  });

  it('takes a lead or a contact, never both or neither', () => {
    const { update } = setup();
    expect(update.input.safeParse({ lead: 'L1', contact: 'R1', fields: { Phone: '1' } }).success).toBe(false);
    expect(update.input.safeParse({ fields: { Phone: '1' } }).success).toBe(false);
  });

  it('never queues outside an approved card', async () => {
    const { update, refs, crm } = setup();
    await expect(update.run({ auth: auth(), refs, threadId: 't1' }, { lead: 'L1', fields: { Phone: '1' } })).rejects.toMatchObject({ code: 'INTERNAL' });
    expect(crm.enqueue).not.toHaveBeenCalled();
  });

  it('stops at the capability check before reading the CRM', async () => {
    const { note, refs, crm } = setup();
    crm.assertWritable.mockRejectedValueOnce(new AppError('VALIDATION_ERROR', 'Airtable (Buyers) has no notes, so a note cannot be added there.'));
    await expect(note.preview({ auth: auth(), refs, threadId: 't1' }, { lead: 'L1', note: 'Called back' })).rejects.toThrow(/no notes/);
    expect(crm.get).not.toHaveBeenCalled();
  });
});

describe('planChanges', () => {
  it('clears a field on null or empty', () => {
    expect(planChanges(CONTACT, { Phone: '' }, 'HubSpot')).toEqual([{ label: 'Phone', from: '+15125550101', to: null }]);
  });
  it('names an unknown field as such', () => {
    expect(() => planChanges(CONTACT, { Budget: '1' }, 'HubSpot')).toThrow(/not a field of this HubSpot contact/);
  });
});

describe('ToolRegistry plan gating', () => {
  const registry = (features: Feature[], enforced = true) => {
    const tools = new Map(
      [
        { name: 'crm_contact_get', permissions: [], feature: Feature.ADVANCED_CRM },
        { name: 'lead_get', permissions: [] },
      ].map((t) => [t.name, t]),
    );
    const r = Object.create(ToolRegistry.prototype) as ToolRegistry;
    Object.assign(r, { tools, entitlements: { get: vi.fn(async () => ({ features, enforced })) } });
    return r;
  };

  it('an office without Advanced CRM cannot run a CRM tool, and its context names the tool as not in the plan', async () => {
    const r = registry([Feature.AI_ASSISTANT]);
    expect(await r.allows(auth(), r.get('crm_contact_get')!)).toBe(false);
    expect(await r.denial(auth(), r.get('crm_contact_get')!)).toBe('plan');
    expect(await r.deniedFor(auth())).toEqual({ role: [], plan: ['crm_contact_get'] });
  });

  it('an office with it can, and so can every office while billing is not enforced', async () => {
    const withIt = registry([Feature.ADVANCED_CRM]);
    expect(await withIt.allows(auth(), withIt.get('crm_contact_get')!)).toBe(true);
    expect(await withIt.deniedFor(auth())).toEqual({ role: [], plan: [] });
    const notEnforced = registry([], false);
    expect(await notEnforced.allows(auth(), notEnforced.get('crm_contact_get')!)).toBe(true);
  });
});
