import { LeadSourceProvider } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { AirtableApiError } from '@/airtable/types';
import type { AuthContext } from '@/auth/auth.types';
import { AppError } from '@/common/errors/app-error';
import { CrmContactsService, crmLabel } from '@/crm/crm-contacts.service';
import type { CrmContactView } from '@/crm/types';
import { PERMISSIONS } from '@/role/permissions';
import { AssistantActionService, NOT_PERMITTED } from '../assistant-action.service';
import { cardError, isCard } from '../assistant-thread.service';
import { SYSTEM_PROMPT, contextBlock } from '../assistant.prompt';
import { crmTools } from './crm.tools';
import type { AssistantTool, ReadTool, WriteTool } from './tool';

/**
 * Edge cases of the CRM read and write tools, run against the real CrmContactsService with only
 * Prisma, the Airtable API and the token store faked. The point of most of them: whatever is
 * missing (no CRM, a CRM disconnected since, a lead with no link, a deleted record, no permission),
 * the tool fails at once with one plain sentence the model can repeat, and nothing is queued.
 */

const ORG = 'org-1';
const NO_CRM = /No CRM is connected for this office/;

const auth = (permissions: string[] = [PERMISSIONS.ASSISTANT_USE, PERMISSIONS.ASSISTANT_CRM_WRITE, PERMISSIONS.INTEGRATION_READ, PERMISSIONS.LEAD_IMPORT]): AuthContext => ({
  userId: 'u-1',
  organizationId: ORG,
  sessionId: 's-1',
  roleIds: [],
  permissions,
});

/** An Airtable source row as lead_sources holds it. */
const airtableRow = (over: Record<string, unknown> = {}) => ({
  id: 'src-1',
  name: 'Buyers',
  provider: LeadSourceProvider.AIRTABLE,
  integrationId: 'int-1',
  externalFormId: 'app1:tbl1',
  syncConfig: { direction: 'two_way', writeBack: [] },
  mappings: [],
  ...over,
});

const CONTACT: CrmContactView = {
  externalId: 'recA',
  name: 'Maria Lopez',
  email: 'maria@example.test',
  phone: '+15125550101',
  fields: [
    { label: 'Name', value: 'Maria Lopez', editable: true },
    { label: 'Phone', value: '+15125550101', editable: true },
    { label: 'Agent Notes', value: null, editable: true },
    { label: 'EP Status', value: 'engaged', editable: false },
  ],
};

/** Leads by ref: L1 came from Airtable, L2 was added by hand, L3 came from a web form. */
const LEADS: Record<string, Record<string, unknown>> = {
  'lead-1': { id: 'lead-1', firstName: 'Maria', lastName: 'Lopez', leadSourceId: 'src-1', externalLeadId: 'recA', updatedAt: new Date('2026-11-30T09:00:00Z') },
  'lead-2': { id: 'lead-2', firstName: 'Sam', lastName: 'Hill', leadSourceId: null, externalLeadId: null, updatedAt: new Date('2026-11-30T09:00:00Z') },
  'lead-3': { id: 'lead-3', firstName: 'Ana', lastName: 'Ruiz', leadSourceId: 'src-form', externalLeadId: 'sub-9', updatedAt: new Date('2026-11-30T09:00:00Z') },
};

interface World {
  /** Sources that are connected and working (what the connections query returns). */
  sources?: ReturnType<typeof airtableRow>[];
  /** What lead_sources holds for a lead's source id, connected or not. */
  rawSources?: Record<string, { provider: string; name: string }>;
  /** Whether the sync's tracking row ties the record to the lead. */
  tracked?: boolean;
  /** AIRTABLE_CLIENT_ID and _SECRET are set on this server. */
  airtableConfigured?: boolean;
  /** What Airtable answers for the record. */
  contact?: CrmContactView | null | Error;
  writeRecords?: boolean;
}

function world(w: World = {}) {
  const sources = w.sources ?? [airtableRow()];
  const servicePrisma = {
    leadSource: {
      // The connections query filters on a working integration; the disconnected query lists every CRM source.
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        where.integration ? sources : [...sources, ...Object.entries(w.rawSources ?? {}).filter(([, r]) => r.provider !== 'JOTFORM').map(([id, r]) => ({ ...airtableRow({ id, ...r }) }))],
      ),
      findFirst: vi.fn(async ({ where }: { where: { id: string } }) => w.rawSources?.[where.id] ?? null),
    },
    sheetImportRow: { count: vi.fn(async () => (w.tracked === false ? 0 : 1)) },
    crmOutbox: { upsert: vi.fn(async () => ({ id: 'ob-1' })) },
  };
  const airtableApi = {
    capabilities: () => ({ search: true, searchByPhone: true, write: true, notes: false }),
    getContact: vi.fn(async () => {
      if (w.contact instanceof Error) throw w.contact;
      return w.contact === undefined ? CONTACT : w.contact;
    }),
    searchContacts: vi.fn(async () => [CONTACT]),
  };
  const airtableConnections = {
    permissions: vi.fn(async () => ({ writeRecords: w.writeRecords ?? true })),
    withAccessToken: vi.fn(async (_o: string, _i: string, fn: (t: string) => Promise<unknown>) => fn('tok')),
  };
  const airtableSources = { syncNow: vi.fn(async () => undefined) };
  const registry = { byProvider: () => undefined, enabled: () => false };
  const crm = new CrmContactsService(
    servicePrisma as any,
    registry as any,
    {} as any,
    {} as any,
    airtableApi as any,
    { isConfigured: () => w.airtableConfigured ?? true } as any,
    airtableConnections as any,
    airtableSources as any,
  );
  const enqueue = vi.spyOn(crm, 'enqueue');

  const prisma = {
    lead: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, any> }) => {
        const flat = JSON.stringify(where);
        return Object.values(LEADS).find((l) => flat.includes(`"${l.id}"`) || (l.externalLeadId && flat.includes(`"${l.externalLeadId}"`))) ?? null;
      }),
      findMany: vi.fn(async () => []),
    },
    crmOutbox: { findMany: vi.fn(async () => []) },
  };
  const refs = {
    resolve: vi.fn(async (kind: string, ref: string) => {
      const table: Record<string, string> = { L1: 'lead-1', L2: 'lead-2', L3: 'lead-3', R1: 'src-1:recA', R9: 'src-gone:recZ' };
      if (!table[ref]) throw new AppError('NOT_FOUND', `${ref} is not a ${kind} from this chat that this user can see.`);
      return table[ref];
    }),
    issue: vi.fn(async (_k: string, ids: readonly string[]) => new Map(ids.map((id, i) => [id, `R${i + 1}`]))),
  };
  const outbox = { nudge: vi.fn() };
  const list = crmTools({ prisma: prisma as any, crm, outbox: outbox as any });
  const tools = Object.fromEntries(list.map((t) => [t.name, t]));
  return {
    list,
    crm,
    enqueue,
    outbox,
    airtableApi,
    airtableSources,
    ctx: (a = auth(), actionId?: string) => ({ auth: a, threadId: 'thread-1', refs: refs as any, ...(actionId ? { actionId } : {}) }),
    get: tools.crm_contact_get as ReadTool,
    search: tools.crm_contact_search as ReadTool,
    update: tools.crm_contact_update as WriteTool,
    note: tools.crm_note_add as WriteTool,
    sync: tools.crm_import as WriteTool,
  };
}

describe('CRM tools when no CRM is connected', () => {
  const none = () => world({ sources: [] });

  it('every tool says "No CRM is connected" for a lead added by hand, never "not linked"', async () => {
    const w = none();
    await expect(w.get.run(w.ctx(), { lead: 'L2' })).rejects.toThrow(NO_CRM);
    await expect(w.update.preview(w.ctx(), { lead: 'L2', fields: { Phone: '+15125550199' } })).rejects.toThrow(NO_CRM);
    await expect(w.note.preview(w.ctx(), { lead: 'L2', note: 'Called back' })).rejects.toThrow(NO_CRM);
  });

  it('says the same for a lead that came from a web form, not a CRM', async () => {
    const w = world({ sources: [], rawSources: { 'src-form': { provider: 'JOTFORM', name: 'Website form' } } });
    await expect(w.update.preview(w.ctx(), { lead: 'L3', fields: { Phone: '1' } })).rejects.toThrow(NO_CRM);
  });

  it('search and sync refuse with the same sentence, naming where to connect one', async () => {
    const w = none();
    await expect(w.search.run(w.ctx(), { query: 'Maria' })).rejects.toThrow(/Lead Integrations/);
    await expect(w.sync.preview(w.ctx(), {})).rejects.toThrow(NO_CRM);
    await expect(w.search.run(w.ctx(), { query: 'Maria', crm: 'Airtable' })).rejects.toThrow(NO_CRM);
  });

  it('never calls Airtable and never queues anything', async () => {
    const w = none();
    await w.update.preview(w.ctx(), { lead: 'L2', fields: { Phone: '1' } }).catch(() => undefined);
    await w.update.run(w.ctx(auth(), 'act-1'), { lead: 'L2', fields: { Phone: '1' } }).catch(() => undefined);
    expect(w.airtableApi.getContact).not.toHaveBeenCalled();
    expect(w.enqueue).not.toHaveBeenCalled();
    expect(w.outbox.nudge).not.toHaveBeenCalled();
  });

  it('counts Airtable as not connected when this server has no Airtable app credentials', async () => {
    const w = world({ airtableConfigured: false });
    expect(await w.crm.connections(ORG)).toEqual([]);
    await expect(w.search.run(w.ctx(), { query: 'Maria' })).rejects.toThrow(NO_CRM);
  });
});

describe('CRM tools when the CRM was connected and is not any more', () => {
  const gone = () => world({ sources: [], rawSources: { 'src-1': { provider: 'AIRTABLE', name: 'Buyers' } } });

  it('a lead from that table names the table and says to reconnect it', async () => {
    const w = gone();
    await expect(w.update.preview(w.ctx(), { lead: 'L1', fields: { Phone: '1' } })).rejects.toThrow(
      "Airtable (Buyers) is disconnected, so EstatePulse cannot open or change Maria Lopez's record there. An owner can reconnect it in Lead Integrations.",
    );
    await expect(w.get.run(w.ctx(), { lead: 'L1' })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('lists the disconnected table by app and name for the context block, and not the live ones', async () => {
    expect(await gone().crm.disconnected(ORG)).toEqual(['Airtable (Buyers)']);
    expect(await world().crm.disconnected(ORG)).toEqual([]);
  });

  it('a contact ref from an earlier search says the CRM is not connected any more', async () => {
    const w = gone();
    await expect(w.update.preview(w.ctx(), { contact: 'R1', fields: { Phone: '1' } })).rejects.toThrow(/not connected any more/);
    await expect(w.get.run(w.ctx(), { contact: 'R1' })).rejects.toThrow(/not connected any more/);
  });

  it('a card approved after the CRM was disconnected queues nothing', async () => {
    const w = world();
    await w.update.preview(w.ctx(), { lead: 'L1', fields: { Phone: '+15125550199' } });
    const later = world({ sources: [], rawSources: { 'src-1': { provider: 'AIRTABLE', name: 'Buyers' } } });
    await expect(later.update.run(later.ctx(auth(), 'act-1'), { lead: 'L1', fields: { Phone: '+15125550199' } })).rejects.toThrow(/is disconnected/);
    expect(later.enqueue).not.toHaveBeenCalled();
  });
});

describe('CRM tools with Airtable connected', () => {
  it('reads the linked record, marking which columns can be edited', async () => {
    const w = world();
    const out = (await w.get.run(w.ctx(), { lead: 'L1' })) as any;
    expect(out).toMatchObject({ crm: 'Airtable (Buyers)', name: 'Maria Lopez', canAddNote: false, linkedLead: 'L1' });
    expect(out.fields.find((f: any) => f.field === 'Agent Notes')).toEqual({ field: 'Agent Notes', value: null, editable: true });
    expect(out.fields.find((f: any) => f.field === 'EP Status').editable).toBeUndefined();
  });

  it('a lead added by hand is "not linked" (a CRM is connected, this lead just is not from it)', async () => {
    const w = world();
    await expect(w.update.preview(w.ctx(), { lead: 'L2', fields: { Phone: '1' } })).rejects.toThrow(/not linked to a contact/);
  });

  it('a lead whose tracking row is gone is "not linked", so another record is never written by mistake', async () => {
    const w = world({ tracked: false });
    await expect(w.update.preview(w.ctx(), { lead: 'L1', fields: { Phone: '1' } })).rejects.toThrow(/not linked/);
    expect(w.airtableApi.getContact).not.toHaveBeenCalled();
  });

  it('previews then queues a column change, keyed by the approved card', async () => {
    const w = world();
    const p = await w.update.preview(w.ctx(), { lead: 'L1', fields: { 'agent notes': 'Wants a pool' } });
    expect(p).toMatchObject({ title: 'Update Maria Lopez in Airtable (Buyers)', changes: [{ field: 'Agent Notes', from: null, to: 'Wants a pool' }] });
    const out = await w.update.run(w.ctx(auth(), 'act-7'), { lead: 'L1', fields: { 'agent notes': 'Wants a pool' } });
    expect(out).toMatchObject({ queued: true, fields: ['Agent Notes'] });
    expect(w.enqueue).toHaveBeenCalledWith(ORG, expect.objectContaining({ externalId: 'recA', idempotencyKey: 'act-7', payload: { fields: { 'Agent Notes': 'Wants a pool' } } }));
    expect(w.outbox.nudge).toHaveBeenCalledOnce();
  });

  it('refuses a change that changes nothing', async () => {
    const w = world();
    await expect(w.update.preview(w.ctx(), { lead: 'L1', fields: { Phone: '+15125550101' } })).rejects.toThrow(/already has those values/);
  });

  it('refuses an unknown column and a column EstatePulse owns, listing the editable ones', async () => {
    const w = world();
    await expect(w.update.preview(w.ctx(), { lead: 'L1', fields: { Budget: '1' } })).rejects.toThrow(/"Budget" is not a field.*Editable fields: Name, Phone, Agent Notes/);
    await expect(w.update.preview(w.ctx(), { lead: 'L1', fields: { 'EP Status': 'closed' } })).rejects.toThrow(/cannot be edited from EstatePulse/);
  });

  it('refuses all edits to an import-only table, before reading Airtable', async () => {
    const w = world({ sources: [airtableRow({ syncConfig: { direction: 'import' } })] });
    await expect(w.update.preview(w.ctx(), { lead: 'L1', fields: { Phone: '1' } })).rejects.toThrow(/import only/);
    expect(w.airtableApi.getContact).not.toHaveBeenCalled();
    const read = (await w.get.run(w.ctx(), { lead: 'L1' })) as any;
    expect(read.editsOff).toMatch(/import only/);
    expect(read.fields.every((f: any) => !f.editable)).toBe(true);
  });

  it('refuses edits when Airtable was connected read-only', async () => {
    const w = world({ writeRecords: false });
    await expect(w.update.preview(w.ctx(), { lead: 'L1', fields: { Phone: '1' } })).rejects.toThrow(/without permission to edit records/);
  });

  it('Airtable has no notes, so a note is refused before reading the record', async () => {
    const w = world();
    await expect(w.note.preview(w.ctx(), { lead: 'L1', note: 'Called back' })).rejects.toThrow(/has no notes/);
    expect(w.airtableApi.getContact).not.toHaveBeenCalled();
  });

  it('a record deleted in Airtable: the read says so, the write refuses', async () => {
    const w = world({ contact: null });
    expect(await w.get.run(w.ctx(), { lead: 'L1' })).toMatchObject({ found: false, note: expect.stringMatching(/no longer in Airtable/) });
    await expect(w.update.preview(w.ctx(), { lead: 'L1', fields: { Phone: '1' } })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('an expired Airtable token or rate limit becomes one plain sentence, never the raw response', async () => {
    const reauth = world({ contact: new AirtableApiError('REAUTH', '{"error":"raw body"}', 401) });
    await expect(reauth.get.run(reauth.ctx(), { lead: 'L1' })).rejects.toThrow(/needs to be reconnected/);
    const busy = world({ contact: new AirtableApiError('RATE_LIMITED', 'raw', 429) });
    await expect(busy.update.preview(busy.ctx(), { lead: 'L1', fields: { Phone: '1' } })).rejects.toThrow(/busy \(rate limit\)/);
  });

  it('a made-up or stale ref is refused before anything is read', async () => {
    const w = world();
    await expect(w.update.preview(w.ctx(), { lead: 'L77', fields: { Phone: '1' } })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(w.update.preview(w.ctx(), { contact: 'R9', fields: { Phone: '1' } })).rejects.toThrow(/not connected any more/);
    expect(w.airtableApi.getContact).not.toHaveBeenCalled();
  });

  it('a search names the CRM, and a CRM the office does not have is refused by name', async () => {
    const w = world();
    expect(await w.search.run(w.ctx(), { query: 'Maria' })).toMatchObject({ crm: 'Airtable (Buyers)', contacts: [{ name: 'Maria Lopez', ref: 'R1' }] });
    await expect(w.search.run(w.ctx(), { query: 'Maria', crm: 'HubSpot' })).rejects.toThrow(/"HubSpot" is not a CRM connected.*Connected: Airtable \(Buyers\)/);
  });

  it('sync now runs the table sync', async () => {
    const w = world();
    expect(await w.sync.run(w.ctx(auth(), 'act-1'), {})).toMatchObject({ crm: 'Airtable (Buyers)', started: true });
    expect(w.airtableSources.syncNow).toHaveBeenCalledOnce();
  });
});

describe('What the model hears back (through AssistantActionService.handle)', () => {
  /** The real action service with the real CRM tools behind a registry that checks permissions. */
  function chat(w: ReturnType<typeof world>) {
    const tools = new Map<string, AssistantTool>(w.list.map((t) => [t.name, t]));
    const created: Record<string, unknown>[] = [];
    const prisma = { assistantAction: { create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => (created.push(data), { id: 'a-1', ...data })) } };
    const registry = {
      get: (n: string) => tools.get(n),
      allows: async (a: AuthContext, t: AssistantTool) => t.permissions.every((p) => a.permissions.includes(p)),
      denial: async (a: AuthContext, t: AssistantTool) => (t.permissions.every((p) => a.permissions.includes(p)) ? null : 'role'),
      switchedOff: () => false,
    };
    const refs = { forThread: () => (w.ctx() as any).refs };
    const svc = new AssistantActionService(prisma as any, registry as any, {} as any, {} as any, refs as any, {} as any);
    const call = (name: string, input: unknown, a = auth()) => svc.handle(a, 'thread-1', 'msg-1', { id: 'tu-1', name, input } as any);
    return { call, created };
  }

  it('"change my lead in Airtable" with nothing connected: the step fails with the sentence, no card', async () => {
    const { call } = chat(world({ sources: [] }));
    const action = await call('crm_contact_update', { lead: 'L2', fields: { Phone: '+15125550199' } });
    expect(action).toMatchObject({ tier: 'write', status: 'failed', error: expect.stringMatching(NO_CRM) });
    expect(action).not.toHaveProperty('preview');
  });

  it('a user without the CRM edit permission gets a failed step, not a card', async () => {
    const { call } = chat(world());
    const action = await call('crm_contact_update', { lead: 'L1', fields: { Phone: '1' } }, auth([PERMISSIONS.ASSISTANT_USE]));
    expect(action).toMatchObject({ status: 'failed', error: NOT_PERMITTED });
  });

  it('a model that sends a CRM record id instead of a ref is refused by the schema', async () => {
    const { call } = chat(world());
    const action = await call('crm_contact_update', { lead: 'L1', externalId: 'recZ', fields: { Phone: '1' } });
    expect(action).toMatchObject({ status: 'failed', error: expect.stringMatching(/^Invalid input/) });
  });

  it('a working change becomes a card for the user to approve', async () => {
    const { call } = chat(world());
    const action = await call('crm_contact_update', { lead: 'L1', fields: { Phone: '+15125550199' } });
    expect(action).toMatchObject({ status: 'proposed' });
  });
});

describe('The prompt and context block', () => {
  it('put the CRM line in the context block', () => {
    const text = contextBlock({ now: new Date('2026-12-01T10:00:00Z'), userRef: 'U1', userName: 'Sarah', timezone: null, crm: 'none connected' });
    expect(text).toContain('CRM: none connected');
  });

  it('tell the model to answer "not connected" at once, and never to use lead_update for a CRM change', () => {
    expect(SYSTEM_PROMPT).toMatch(/If it says none.*tell the user straight away that it is not connected/);
    expect(SYSTEM_PROMPT).toMatch(/Never make a CRM change with lead_update/);
  });
});


describe('What the user sees', () => {
  it('a write the tool refused before a card existed is not shown as a card; a card that failed after approval still is', () => {
    expect(isCard({ tier: 'write', status: 'failed', preview: null })).toBe(false);
    expect(isCard({ tier: 'write', status: 'failed', preview: { title: 'Update Maria Lopez in Airtable (Buyers)' } })).toBe(true);
    expect(isCard({ tier: 'write', status: 'proposed', preview: { title: 'x' } })).toBe(true);
    expect(isCard({ tier: 'read', status: 'executed', preview: null })).toBe(false);
  });

  it('names a CRM by its app first', () => {
    expect(crmLabel(LeadSourceProvider.AIRTABLE, 'Leads Tracker › Property Leads')).toBe('Airtable (Leads Tracker › Property Leads)');
    expect(crmLabel(LeadSourceProvider.HUBSPOT, 'HubSpot')).toBe('HubSpot');
  });

  it('the prompt asks for plain words, no tool names or jargon, and no guessing a CRM', () => {
    expect(SYSTEM_PROMPT).toMatch(/Never show tool names, refs, error codes or words like integration/);
    expect(SYSTEM_PROMPT).toMatch(/do not offer to do something in a CRM the CRM line does not list as connected/);
  });

  it('every refusal the CRM tools give for a missing connection is one sentence with no codes or ids', async () => {
    const cases = [
      () => world({ sources: [] }).update.preview(world({ sources: [] }).ctx(), { lead: 'L2', fields: { Phone: '1' } }),
      () => {
        const w = world({ sources: [], rawSources: { 'src-1': { provider: 'AIRTABLE', name: 'Buyers' } } });
        return w.get.run(w.ctx(), { lead: 'L1' });
      },
    ];
    for (const run of cases) {
      const e = (await run().catch((x: Error) => x)) as Error;
      expect(e.message).not.toMatch(/src-|rec[A-Z]|lead-\d|CONFLICT|crm_|lead_update|undefined|null/);
      expect(e.message).toMatch(/Lead Integrations\.$/);
    }
  });
});

describe('Errors shown on a card are written for people', () => {
  it('replaces a message meant for the AI (tool names, refs, inputs) with a plain line', () => {
    const plain = "This couldn't be done, so nothing was changed. The reply below explains why.";
    expect(cardError('Sam Hill has no email address, and Calendly needs one for the invite. Add it with lead_update first.')).toBe(plain);
    expect(cardError('L3 is not a lead from this chat that this user can see.')).toBe(plain);
    expect(cardError('This office has several CRMs connected (A, B). Say which one with the crm input.')).toBe(plain);
    expect(cardError('Invalid input. fields: Required')).toBe(plain);
  });

  it('keeps a message that already reads well, and nothing when there is no error', () => {
    const ok = 'Airtable (Buyers) is disconnected, so EstatePulse cannot open or change Maria Lopez\'s record there. An owner can reconnect it in Lead Integrations.';
    expect(cardError(ok)).toBe(ok);
    expect(cardError('Airtable (Buyers) is busy (rate limit). Try again in a minute.')).toBe('Airtable (Buyers) is busy (rate limit). Try again in a minute.');
    expect(cardError(null)).toBeNull();
  });
});
