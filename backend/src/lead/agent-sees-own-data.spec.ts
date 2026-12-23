import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/auth/auth.types';
import { EventsController } from '@/events/events.controller';
import type { LiveEvent } from '@/events/events.bus';
import { DEFAULT_ROLES, PERMISSIONS as P, effectivePermissions } from '@/role/permissions';
import { PortalLeadsController } from '@/telnyx/portal.controller';
import { DuplicatesController } from './duplicates/duplicates.controller';
import { LeadsController } from './leads.controller';

/**
 * The app's most important rule: an agent sees only their own data. With 100 leads in the office, 10
 * of them assigned to an agent, the agent sees those 10 everywhere; lead.view_all opens all 100.
 */
const ORG = 'org-1';
const AGENT = 'agent-1';
const agent: AuthContext = {
  userId: AGENT,
  organizationId: ORG,
  sessionId: 's',
  roleIds: ['r-agent'],
  permissions: effectivePermissions([{ isSystem: false, permissions: DEFAULT_ROLES.AGENT.permissions }]),
};
const manager: AuthContext = { ...agent, userId: 'manager-1', permissions: [...agent.permissions, P.LEAD_VIEW_ALL] };

/** A Prisma stand-in: every model method a spy resolving to an empty answer. */
function fakePrisma(overrides: Record<string, Record<string, unknown>> = {}) {
  const models = new Map<string, Record<string, ReturnType<typeof vi.fn>>>();
  return new Proxy({} as Record<string, Record<string, ReturnType<typeof vi.fn>>>, {
    get(_t, model: string) {
      if (!models.has(model)) {
        models.set(
          model,
          new Proxy({} as Record<string, ReturnType<typeof vi.fn>>, {
            get(target, method: string) {
              if (!target[method]) {
                const given = overrides[model]?.[method];
                target[method] = vi.fn(async () =>
                  given !== undefined ? given : method === 'count' ? 0 : method.startsWith('find') && method !== 'findMany' ? null : [],
                );
              }
              return target[method];
            },
          }),
        );
      }
      return models.get(model)!;
    },
  });
}

const whereOf = (spy: ReturnType<typeof vi.fn>) => JSON.stringify((spy.mock.calls[0] as [{ where: unknown }])[0].where);

describe('an agent sees only their own leads', () => {
  const leads = (prisma: ReturnType<typeof fakePrisma>) => new LeadsController(prisma as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never);

  it('in the Leads list', async () => {
    const prisma = fakePrisma();
    await leads(prisma).list(agent, {} as never);
    expect(whereOf(prisma.lead.findMany)).toContain(`"assignedToId":"${AGENT}"`);
    expect(whereOf(prisma.lead.count)).toContain(`"assignedToId":"${AGENT}"`);
  });

  it('in the Leads counts, and their source and agent options', async () => {
    const prisma = fakePrisma();
    await leads(prisma).stats(agent);
    expect(whereOf(prisma.lead.groupBy)).toContain(`"assignedToId":"${AGENT}"`);
    expect(whereOf(prisma.user.findMany)).toContain(`"assignedToId":"${AGENT}"`);
  });

  it('while lead.view_all shows the whole office', async () => {
    const prisma = fakePrisma();
    await leads(prisma).list(manager, {} as never);
    expect(whereOf(prisma.lead.findMany)).not.toContain('assignedToId');
  });

  it('in the older leads list', async () => {
    const prisma = fakePrisma();
    await new PortalLeadsController(prisma as never, {} as never, {} as never, {} as never).list(agent);
    expect(whereOf(prisma.lead.findMany)).toContain(`"assignedToId":"${AGENT}"`);
  });

  it("never opens another agent's lead's duplicates, nor shows another agent's lead in a pair", async () => {
    const prisma = fakePrisma();
    const duplicates = new DuplicatesController(prisma as never, {} as never, {} as never);
    await expect(duplicates.forLead(agent, 'lead-of-someone-else')).rejects.toThrow(/No such lead/);
    expect(prisma.duplicateCandidate.findMany).not.toHaveBeenCalled();

    const own = fakePrisma({ lead: { findFirst: { id: 'my-lead' } } });
    await new DuplicatesController(own as never, {} as never, {} as never).forLead(agent, 'my-lead');
    const where = whereOf(own.duplicateCandidate.findMany);
    expect(where).toContain(`{"leadA":{"assignedToId":"${AGENT}"}}`);
    expect(where).toContain(`{"leadB":{"assignedToId":"${AGENT}"}}`);
  });
});

describe('the live update stream', () => {
  const event = (over: Partial<LiveEvent>): LiveEvent => ({ organizationId: ORG, type: 'lead.updated', leadSourceId: 'src-1', at: 'now', ...over });
  const stream = (ownLeads: number) => {
    const prisma = fakePrisma({ lead: { count: ownLeads } });
    const c = new EventsController({} as never, prisma as never) as unknown as { forCaller(a: AuthContext, e: LiveEvent): Promise<LiveEvent | null> };
    return c;
  };

  it("drops events about another agent's lead", async () => {
    expect(await stream(0).forCaller(agent, event({ leadId: 'x' }))).toBeNull();
    expect(await stream(0).forCaller(agent, event({ type: 'conversation.updated', leadId: 'x' }))).toBeNull();
  });

  it('passes events about their own lead, and office hints without the source', async () => {
    expect(await stream(1).forCaller(agent, event({ leadId: 'mine' }))).toMatchObject({ leadId: 'mine', leadSourceId: null });
    expect(await stream(0).forCaller(agent, event({ type: 'lead.created' }))).toMatchObject({ type: 'lead.created', leadSourceId: null });
  });

  it('passes everything to someone who sees the whole office', async () => {
    const e = event({ leadId: 'x' });
    expect(await stream(0).forCaller(manager, e)).toBe(e);
  });
});
