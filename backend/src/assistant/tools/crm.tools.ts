import { CrmOutboxKind, CrmOutboxStatus } from '@prisma/client';
import { z } from 'zod';
import type { AuthContext } from '@/auth/auth.types';
import { Feature } from '@/billing/billing-plans';
import { AppError } from '@/common/errors/app-error';
import type { GuardedPrisma } from '@/common/prisma/prisma.service';
import type { CrmContactsService, CrmSource } from '@/crm/crm-contacts.service';
import type { CrmOutboxRunner } from '@/crm/crm-outbox.runner';
import type { CrmContactView } from '@/crm/types';
import { PERMISSIONS } from '@/role/permissions';
import { findVisibleLead, leadName, visible } from './lead-access';
import { crmContactId, crmContactRef, leadRef, parseCrmContactId, refOf, type RefTable } from './refs';
import { readTool, writeTool, type AssistantTool, type ToolContext } from './tool';

export interface CrmToolDeps {
  prisma: GuardedPrisma;
  crm: CrmContactsService;
  outbox: CrmOutboxRunner;
}

/** Fields one card may change. */
const MAX_FIELDS_PER_CHANGE = 10;
const LEAD_LINK = { id: true, firstName: true, lastName: true, leadSourceId: true, externalLeadId: true, updatedAt: true } as const;

const crmInput = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .optional()
  .describe('Which connected CRM, by the name results give (e.g. "HubSpot", or "Airtable (Buyers)"). Only needed when the office has several.');

/**
 * Ask EstatePulse's CRM tools: named for what they do, never for a CRM. Which CRM a call reaches is
 * decided at run time from the office's connections (CrmContactsService), so adding a CRM adds an
 * adapter there and nothing here.
 *
 * Writes only ever reach the contact linked to a lead the user can see, or a contact ref this chat
 * was given by crm_contact_search; the record id comes from our side, never from the model. They are queued in crm_outbox on approval and delivered in
 * the background by CrmOutboxRunner.
 */
export function crmTools(deps: CrmToolDeps): AssistantTool[] {
  const { prisma, crm } = deps;

  /** The lead behind a ref, and the CRM contact it is linked to. */
  const linked = async ({ auth, refs }: ToolContext, ref: string) => {
    const lead = await findVisibleLead(prisma, auth, refs, ref, LEAD_LINK);
    const { source, externalId } = await crm.linkOf(auth.organizationId, lead, leadName(lead));
    return { lead, source, externalId };
  };

  /**
   * What a write acts on: the contact linked to a lead, or a contact ref from crm_contact_search
   * (issued in this chat after the ref service checked the user may see it). Either way the record id
   * comes from our side, never from the model.
   */
  const target = async (ctx: ToolContext, input: { lead?: string; contact?: string }) => {
    if (input.lead) {
      const { lead, source, externalId } = await linked(ctx, input.lead);
      return { source, externalId, who: leadName(lead), leadId: lead.id as string | null, entity: { type: 'lead' as const, id: lead.id, version: lead.updatedAt } };
    }
    const id = parseCrmContactId(await ctx.refs.resolve('crm_contact', input.contact!));
    const source = await crm.source(ctx.auth.organizationId, id.sourceId);
    if (!source) throw new AppError('CONFLICT', 'That CRM is not connected any more. An owner can reconnect it in Lead Integrations.');
    const lead = await prisma.lead.findFirst({ where: visible(ctx.auth, { leadSourceId: source.id, externalLeadId: id.externalId }), select: LEAD_LINK });
    return {
      source,
      externalId: id.externalId,
      who: lead ? leadName(lead) : null,
      leadId: lead?.id ?? null,
      entity: lead ? { type: 'lead' as const, id: lead.id, version: lead.updatedAt } : undefined,
    };
  };

  const mustGet = async (auth: AuthContext, source: CrmSource, externalId: string, who: string): Promise<CrmContactView> => {
    const contact = await crm.get(auth.organizationId, source, externalId);
    if (!contact) throw new AppError('NOT_FOUND', `${who}'s contact is no longer in ${source.name} (deleted, archived or merged).`);
    return contact;
  };

  return [
    readTool({
      name: 'crm_contact_search',
      label: 'Searching the CRM',
      description:
        "Find contacts in the office's connected CRM (HubSpot, Airtable and others) by name, email or phone, including people who are not leads in EstatePulse yet. Each result says whether it is already linked to a lead. To look at the CRM record of a lead you already have, use crm_contact_get with the lead instead.",
      permissions: [PERMISSIONS.INTEGRATION_READ],
      feature: Feature.ADVANCED_CRM,
      input: z
        .object({
          query: z.string().trim().min(2).max(200).optional().describe('A name or part of one, or an email'),
          phone: z.string().trim().min(4).max(30).optional(),
          email: z.string().trim().max(255).optional(),
          crm: crmInput,
          limit: z.number().int().min(1).max(20).optional(),
        })
        .strict()
        .refine((i) => i.query || i.phone || i.email, 'Give a query, phone or email'),
      async run({ auth, refs }, input) {
        const source = await crm.pick(auth.organizationId, input.crm);
        const found = await crm.search(auth.organizationId, source, { text: input.query, phone: input.phone, email: input.email }, input.limit ?? 10);
        const leads = found.length
          ? await prisma.lead.findMany({
              where: visible(auth, { leadSourceId: source.id, externalLeadId: { in: found.map((c) => c.externalId) } }),
              select: { id: true, externalLeadId: true },
            })
          : [];
        const leadRefs = await refs.issue('lead', leads.map((l) => l.id));
        const leadOf = new Map(leads.map((l) => [l.externalLeadId, leadRefs.get(l.id)!]));
        const contactRefs = await refs.issue('crm_contact', found.map((c) => crmContactId(source.id, c.externalId)));
        return {
          crm: source.name,
          contacts: found.map((c) => ({
            ref: contactRefs.get(crmContactId(source.id, c.externalId)),
            name: c.name,
            email: c.email,
            phone: c.phone,
            linkedLead: leadOf.get(c.externalId) ?? null,
          })),
          ...(found.length === 0 ? { note: `No contact in ${source.name} matches.` } : {}),
        };
      },
    }),

    readTool({
      name: 'crm_contact_get',
      label: 'Reading the CRM record',
      description:
        "One contact's fields in the connected CRM (HubSpot, Airtable and others), with which ones can be edited and any change still on its way there. Pass the lead to read the contact it is linked to, or a contact ref from crm_contact_search.",
      permissions: [],
      feature: Feature.ADVANCED_CRM,
      input: z
        .object({ lead: leadRef.optional(), contact: crmContactRef.optional() })
        .strict()
        .refine((i) => Boolean(i.lead) !== Boolean(i.contact), 'Give either lead or contact'),
      async run(ctx, input) {
        const { auth, refs } = ctx;
        let source: CrmSource;
        let externalId: string;
        let leadRefOut: string | null = null;
        if (input.lead) {
          ({ source, externalId } = await linked(ctx, input.lead));
          leadRefOut = input.lead;
        } else {
          const id = parseCrmContactId(await refs.resolve('crm_contact', input.contact!));
          const found = await crm.source(auth.organizationId, id.sourceId);
          if (!found) throw new AppError('CONFLICT', 'That CRM is not connected any more. An owner can reconnect it in Lead Integrations.');
          source = found;
          externalId = id.externalId;
          leadRefOut = await linkedLeadRef(prisma, auth, refs, source.id, externalId);
        }
        const contact = await crm.get(auth.organizationId, source, externalId);
        if (!contact) return { crm: source.name, found: false, note: `This contact is no longer in ${source.name} (deleted, archived or merged).` };
        const can = crm.capabilities(source);
        return {
          crm: source.name,
          ref: await refOf(refs, 'crm_contact', crmContactId(source.id, externalId)),
          linkedLead: leadRefOut,
          name: contact.name,
          email: contact.email,
          phone: contact.phone,
          fields: contact.fields.map((f) => ({ field: f.label, value: f.value, ...(f.editable && can.write && !source.writeRefusal ? { editable: true } : {}) })),
          canAddNote: can.notes,
          ...(source.writeRefusal ? { editsOff: source.writeRefusal } : {}),
          ...(await inFlight(prisma, auth.organizationId, source.id, externalId)),
        };
      },
    }),

    writeTool({
      name: 'crm_contact_update',
      label: 'Preparing CRM update',
      description:
        "Change fields (columns) of a record in the connected CRM (HubSpot, Airtable and others): pass the lead to change its linked contact, or a contact ref from crm_contact_search. Use this, not lead_update, whenever the user asks to change something in the CRM or Airtable or names one of its columns. Name each field exactly as crm_contact_get shows it, and only fields it marks editable; null clears a field. Lead status, score and other things EstatePulse works out are never set here: they reach the CRM through the office's sync.",
      permissions: [PERMISSIONS.ASSISTANT_CRM_WRITE],
      feature: Feature.ADVANCED_CRM,
      input: z
        .object({
          lead: leadRef.optional(),
          contact: crmContactRef.optional(),
          fields: z
            .record(z.string().trim().min(1).max(100), z.string().trim().max(1000).nullable())
            .refine((f) => Object.keys(f).length >= 1 && Object.keys(f).length <= MAX_FIELDS_PER_CHANGE, `Change 1 to ${MAX_FIELDS_PER_CHANGE} fields at a time`)
            .describe('Field name -> new value, e.g. {"Phone number": "+15125550101"}'),
        })
        .strict()
        .refine((i) => Boolean(i.lead) !== Boolean(i.contact), 'Give either lead or contact'),
      async preview(ctx, input) {
        const t = await target(ctx, input);
        await crm.assertWritable(ctx.auth.organizationId, t.source, CrmOutboxKind.set_fields);
        const contact = await mustGet(ctx.auth, t.source, t.externalId, t.who ?? 'This record');
        const who = t.who ?? contact.name ?? 'this record';
        const changes = planChanges(contact, input.fields, t.source.name).filter((c) => c.from !== c.to);
        if (changes.length === 0) throw new AppError('VALIDATION_ERROR', `${t.source.name} already has those values for ${who}.`);
        return {
          title: `Update ${who} in ${t.source.name}`,
          changes: changes.map((c) => ({ field: c.label, from: c.from, to: c.to })),
          summary: `Sent to ${t.source.name} in the background, usually within a minute.`,
          ...(t.entity ? { entity: t.entity } : {}),
        };
      },
      async run(ctx, input) {
        const t = await target(ctx, input);
        const { source, externalId } = t;
        await crm.assertWritable(ctx.auth.organizationId, source, CrmOutboxKind.set_fields);
        const contact = await mustGet(ctx.auth, source, externalId, t.who ?? 'This record');
        const fields = Object.fromEntries(planChanges(contact, input.fields, source.name).map((c) => [c.label, c.to]));
        await queue(deps, ctx, { source, leadId: t.leadId, externalId, kind: CrmOutboxKind.set_fields, payload: { fields } });
        return { queued: true, crm: source.name, fields: Object.keys(fields), note: `On its way to ${source.name}; it shows there within a minute or so.` };
      },
    }),

    writeTool({
      name: 'crm_note_add',
      label: 'Preparing CRM note',
      description:
        "Add a note to a CRM contact (pass the lead, or a contact ref from crm_contact_search), for something the user wants on the CRM record. Calls and texts are not logged this way. Not every CRM has notes (Airtable has none); crm_contact_get says canAddNote.",
      permissions: [PERMISSIONS.ASSISTANT_CRM_WRITE],
      feature: Feature.ADVANCED_CRM,
      input: z
        .object({ lead: leadRef.optional(), contact: crmContactRef.optional(), note: z.string().trim().min(1).max(5000) })
        .strict()
        .refine((i) => Boolean(i.lead) !== Boolean(i.contact), 'Give either lead or contact'),
      async preview(ctx, input) {
        const t = await target(ctx, input);
        await crm.assertWritable(ctx.auth.organizationId, t.source, CrmOutboxKind.add_note);
        const contact = await mustGet(ctx.auth, t.source, t.externalId, t.who ?? 'This record');
        return {
          title: `Add a note to ${t.who ?? contact.name ?? 'this record'} in ${t.source.name}`,
          changes: [{ field: 'Note', from: null, to: input.note }],
          summary: `Sent to ${t.source.name} in the background, usually within a minute.`,
          ...(t.entity ? { entity: t.entity } : {}),
        };
      },
      async run(ctx, input) {
        const { source, externalId, leadId } = await target(ctx, input);
        await crm.assertWritable(ctx.auth.organizationId, source, CrmOutboxKind.add_note);
        await queue(deps, ctx, { source, leadId, externalId, kind: CrmOutboxKind.add_note, payload: { body: input.note, occurredAt: new Date().toISOString() } });
        return { queued: true, crm: source.name, note: `On its way to ${source.name}.` };
      },
    }),

    writeTool({
      name: 'crm_import',
      label: 'Preparing CRM sync',
      description:
        "Run the connected CRM's sync now, to bring in contacts added or changed there since the last sync, as the Sync now button in Lead Integrations does. New contacts arrive as leads through the office's usual review rules.",
      permissions: [PERMISSIONS.LEAD_IMPORT],
      feature: Feature.ADVANCED_CRM,
      input: z.object({ crm: crmInput }).strict(),
      async preview({ auth }, input) {
        const source = await crm.pick(auth.organizationId, input.crm);
        return {
          title: `Sync ${source.name} now`,
          summary: 'Reads new and changed contacts from the CRM. Anything that needs a look waits in Import Review; nothing is deleted.',
        };
      },
      async run({ auth }, input) {
        const source = await crm.pick(auth.organizationId, input.crm);
        const out = await crm.syncNow({ organizationId: auth.organizationId, userId: auth.userId, sessionId: auth.sessionId }, source);
        return { crm: source.name, ...out };
      },
    }),
  ];
}

/** The ref of the lead a CRM contact is linked to, when the user can see that lead. */
async function linkedLeadRef(prisma: GuardedPrisma, auth: AuthContext, refs: RefTable, sourceId: string, externalId: string): Promise<string | null> {
  const lead = await prisma.lead.findFirst({ where: visible(auth, { leadSourceId: sourceId, externalLeadId: externalId }), select: { id: true } });
  return lead ? refOf(refs, 'lead', lead.id) : null;
}

/**
 * The requested fields matched to the contact's own (a name is matched without regard to case and
 * written back exactly as the CRM spells it), each one editable, or a refusal naming those that are.
 */
export function planChanges(contact: CrmContactView, wanted: Record<string, string | null>, crmName: string): { label: string; from: string | null; to: string | null }[] {
  const editable = contact.fields.filter((f) => f.editable);
  const out: { label: string; from: string | null; to: string | null }[] = [];
  for (const [name, raw] of Object.entries(wanted)) {
    const field = contact.fields.find((f) => f.label.trim().toLowerCase() === name.trim().toLowerCase());
    if (!field || !field.editable) {
      const list = editable.map((f) => f.label).join(', ') || 'none';
      throw new AppError('VALIDATION_ERROR', `"${name}" ${field ? 'cannot be edited from EstatePulse' : `is not a field of this ${crmName} contact`}. Editable fields: ${list}.`);
    }
    out.push({ label: field.label, from: field.value, to: raw === null || raw === '' ? null : raw });
  }
  return out;
}

async function queue(
  { crm, outbox }: CrmToolDeps,
  ctx: ToolContext,
  row: { source: CrmSource; leadId: string | null; externalId: string; kind: CrmOutboxKind; payload: Record<string, unknown> },
): Promise<void> {
  if (!ctx.actionId) throw new AppError('INTERNAL', 'A CRM change can only be queued from an approved card.');
  await crm.enqueue(ctx.auth.organizationId, { ...row, payload: row.payload as never, idempotencyKey: ctx.actionId, requestedBy: ctx.auth.userId });
  outbox.nudge();
}

/** Changes to this contact still on their way, or that failed in the last week, so the answer can say so. */
async function inFlight(prisma: GuardedPrisma, orgId: string, sourceId: string, externalId: string) {
  const rows = await prisma.crmOutbox.findMany({
    where: {
      orgId,
      leadSourceId: sourceId,
      externalId,
      OR: [
        { status: { in: [CrmOutboxStatus.pending, CrmOutboxStatus.sending] } },
        { status: CrmOutboxStatus.failed, updatedAt: { gt: new Date(Date.now() - 7 * 86_400_000) } },
      ],
    },
    orderBy: { createdAt: 'desc' },
    take: 5,
    select: { kind: true, status: true, errorMessage: true, createdAt: true },
  });
  if (rows.length === 0) return {};
  return {
    changesInFlight: rows.map((r) => ({
      change: r.kind === CrmOutboxKind.add_note ? 'note' : 'field update',
      status: r.status === CrmOutboxStatus.failed ? 'failed' : 'on its way',
      requestedAt: r.createdAt,
      ...(r.errorMessage ? { reason: r.errorMessage } : {}),
    })),
  };
}
