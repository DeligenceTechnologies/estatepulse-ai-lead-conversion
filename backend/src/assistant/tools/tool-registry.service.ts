import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AuthContext } from '@/auth/auth.types';
import { EntitlementService } from '@/billing/entitlements/entitlement.service';
import type { Feature } from '@/billing/billing-plans';
import { AppointmentsService } from '@/calendar/appointments/appointments.service';
import { InCallBookingSettingsService } from '@/calendar/booking/in-call-booking-settings.service';
import { InCallBookingService } from '@/calendar/booking/in-call-booking.service';
import { LeadBookingService } from '@/calendar/booking/lead-booking.service';
import { TENANT_PRISMA, type GuardedPrisma } from '@/common/prisma/prisma.service';
import { EventsBus } from '@/events/events.bus';
import { FollowupService } from '@/followup/followup.service';
import { HistoryService } from '@/history/history.service';
import { MailboxService } from '@/integrations/mailbox/mailbox.service';
import { ConnectedAppsService } from '@/integrations/connected-apps/connected-apps.service';
import { LeadAssignmentService } from '@/lead/lead-assignment.service';
import { LeadEditService } from '@/lead/lead-edit.service';
import { LeadNotesService } from '@/lead/lead-notes.service';
import { LeadReviewService } from '@/lead/lead-review.service';
import { LeadStateService } from '@/lead/lead-state.service';
import { OWNER_ONLY_PERMISSIONS } from '@/role/permissions';
import { ManualLeadService } from '@/lead/manual-lead.service';
import { EngineService } from '@/telnyx/engine.service';
import { KnowledgeService } from '@/telnyx/knowledge.service';
import { KnowledgeSuggestionsService } from '@/telnyx/knowledge-suggestions.service';
import { OutreachControlService } from '@/telnyx/outreach-control.service';
import { OptOutService } from '@/telnyx/opt-out.service';
import { SmsService } from '@/telnyx/sms.service';
import { SmsConversationService } from '@/telnyx/sms/sms-conversation.service';
import { StrategyStoreService } from '@/telnyx/strategy-store.service';
import { AssistantActivityService } from '../assistant-activity.service';
import { AssistantMemoryService } from '../assistant-memory.service';
import { activityTools } from './activity.tools';
import { appTools } from './app.tools';
import { bulkTools } from './bulk.tools';
import { calendarTools } from './calendar.tools';
import { chatTools } from './chats.tools';
import { emailTools } from './email.tools';
import { helpTools } from './help.tools';
import { knowledgeTools } from './knowledge.tools';
import { historyTools } from './history.tools';
import type { LeadTextDeps } from './lead-text';
import { leadTools, leadVersion } from './lead.tools';
import { memoryTools } from './memory.tools';
import { noteTools } from './notes.tools';
import { outreachTools } from './outreach.tools';
import type { ToolSpec } from '../providers/model-provider';
import type { AssistantTool } from './tool';
import { AssistantConfig } from '../assistant.config';

/** The catalog of what the assistant can do. Each tool wraps a service the UI already uses. */
@Injectable()
export class ToolRegistry {
  private readonly tools: ReadonlyMap<string, AssistantTool>;
  private readonly specs: readonly ToolSpec[];

  constructor(
    @Inject(TENANT_PRISMA) private readonly prisma: GuardedPrisma,
    edits: LeadEditService,
    assignments: LeadAssignmentService,
    manualLeads: ManualLeadService,
    reviews: LeadReviewService,
    history: HistoryService,
    appointments: AppointmentsService,
    booking: InCallBookingService,
    bookingSettings: InCallBookingSettingsService,
    leadBooking: LeadBookingService,
    sms: SmsService,
    conversations: SmsConversationService,
    optOuts: OptOutService,
    engine: EngineService,
    strategies: StrategyStoreService,
    followup: FollowupService,
    state: LeadStateService,
    events: EventsBus,
    control: OutreachControlService,
    connectedApps: ConnectedAppsService,
    activity: AssistantActivityService,
    private readonly config: AssistantConfig,
    memory: AssistantMemoryService,
    private readonly entitlements: EntitlementService,
    notes: LeadNotesService,
    knowledge: KnowledgeService,
    knowledgeSuggestions: KnowledgeSuggestionsService,
    mailbox: MailboxService,
  ) {
    const text: LeadTextDeps = { prisma, sms, conversations, optOuts, followup, state, events };
    const all = [
      ...leadTools({ prisma, edits, assignments, manualLeads, reviews }),
      ...historyTools(history, prisma),
      ...calendarTools({ prisma, appointments, booking, bookingSettings, leadBooking, text }),
      ...outreachTools({ prisma, engine, strategies, followup, control, text }),
      ...appTools(connectedApps),
      ...emailTools({ prisma, mailbox }),
      ...helpTools(),
      ...chatTools(prisma),
      ...memoryTools(memory),
      ...noteTools(prisma, notes),
      ...knowledgeTools(knowledge, knowledgeSuggestions),
      ...activityTools(activity),
      ...bulkTools({ prisma, assignments, engine, followup, control }),
    ];
    this.tools = new Map(byName(all).map((t) => [t.name, t]));
    this.specs = toolSpecs(all);
  }

  get(name: string): AssistantTool | undefined {
    return this.tools.get(name);
  }

  /** What a tool does, in the words shown while it runs; the name itself for a tool since removed. */
  label(name: string): string {
    return this.tools.get(name)?.label ?? name;
  }

  /**
   * A tool switched off with ASSISTANT_DISABLED_TOOLS: still offered to the model (the cached prompt
   * stays the same) but it answers "switched off" instead of running. Stops a broken tool without a deploy.
   */
  switchedOff(name: string): boolean {
    return this.config.disabledTools.has(name);
  }

  /**
   * Why this user may not run the tool, or null when they may: it needs a permission only the Owner
   * holds ('owner': no role can be given it), their role lacks one an owner can give ('role'), or the
   * office's plan lacks its feature ('plan').
   */
  async denial(auth: AuthContext, tool: AssistantTool): Promise<'owner' | 'role' | 'plan' | null> {
    if (!hasPermissions(auth, tool)) return needsOwner(auth, tool) ? 'owner' : 'role';
    if (tool.feature && !(await this.planFeatures(auth.organizationId)).has(tool.feature)) return 'plan';
    return null;
  }

  /** The user holds every permission the tool needs, and the office's plan includes its feature. */
  async allows(auth: AuthContext, tool: AssistantTool): Promise<boolean> {
    return (await this.denial(auth, tool)) === null;
  }

  /**
   * Every tool, for every user. The tools and the system prompt are the start of every request, so
   * when they are the same bytes for everyone, one cached copy serves every user of every office, and
   * a role change mid-chat does not change the history the model's earlier thinking is tied to.
   * Permissions and plan features are enforced when a tool runs (AssistantActionService.handle), and
   * the context block tells the model which tools this user may not use (deniedFor).
   */
  definitions(): readonly ToolSpec[] {
    return this.specs;
  }

  /**
   * The tools this user may not run, in the order of definitions(): only an owner can (`owner`), their
   * role lacks a permission an owner can give (`role`), or the office's plan lacks the feature (`plan`).
   */
  async deniedFor(auth: AuthContext): Promise<{ owner: string[]; role: string[]; plan: string[] }> {
    const features = await this.planFeatures(auth.organizationId);
    const denied = { owner: [] as string[], role: [] as string[], plan: [] as string[] };
    for (const t of this.tools.values()) {
      if (!hasPermissions(auth, t)) (needsOwner(auth, t) ? denied.owner : denied.role).push(t.name);
      else if (t.feature && !features.has(t.feature)) denied.plan.push(t.name);
    }
    return denied;
  }

  /**
   * The features the office's plan includes. While billing enforcement is off (BILLING_ENFORCEMENT_ENABLED),
   * every feature counts as included, as EntitlementService.assertFeature only logs then.
   */
  private async planFeatures(orgId: string): Promise<{ has(f: Feature): boolean }> {
    const e = await this.entitlements.get(orgId);
    return { has: (f) => !e.enforced || e.features.includes(f) };
  }

  /** The current version of the entity a proposal was built against, to catch edits made in between. */
  entityVersion(orgId: string, entity: { type: string; id: string }): Promise<Date | null> {
    return leadVersion(this.prisma, orgId, entity.id);
  }
}

/**
 * The tool list sent to the model: sorted by code point, not localeCompare, so every server sends the
 * same bytes whatever its locale (a different order is a different cache prefix).
 */
export function toolSpecs(tools: readonly AssistantTool[]): ToolSpec[] {
  return byName(tools).map(toDefinition);
}

const hasPermissions = (auth: AuthContext, tool: AssistantTool): boolean => tool.permissions.every((p) => auth.permissions.includes(p));

/** A permission the user lacks for this tool is one no role can be given: only the Owner can run it. */
const needsOwner = (auth: AuthContext, tool: AssistantTool): boolean =>
  tool.permissions.some((p) => !auth.permissions.includes(p) && OWNER_ONLY_PERMISSIONS.includes(p));

const byName = (tools: readonly AssistantTool[]): AssistantTool[] => [...tools].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

function toDefinition(tool: AssistantTool): ToolSpec {
  const { $schema: _ignored, ...schema } = z.toJSONSchema(tool.input, { io: 'input' }) as Record<string, unknown>;
  return {
    name: tool.name,
    description: tool.tier === 'write' ? `${tool.description} The user confirms before it runs.` : tool.description,
    inputSchema: { type: 'object', ...schema },
  };
}
