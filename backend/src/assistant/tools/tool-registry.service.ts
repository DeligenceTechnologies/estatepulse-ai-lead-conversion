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
import { CrmContactsService } from '@/crm/crm-contacts.service';
import { CrmOutboxRunner } from '@/crm/crm-outbox.runner';
import { EventsBus } from '@/events/events.bus';
import { FollowupService } from '@/followup/followup.service';
import { HistoryService } from '@/history/history.service';
import { ConnectedAppsService } from '@/integration/connected-apps.service';
import { LeadAssignmentService } from '@/lead/lead-assignment.service';
import { LeadEditService } from '@/lead/lead-edit.service';
import { LeadReviewService } from '@/lead/lead-review.service';
import { LeadStateService } from '@/lead/lead-state.service';
import { ManualLeadService } from '@/lead/manual-lead.service';
import { EngineService } from '@/telnyx/engine.service';
import { OutreachControlService } from '@/telnyx/outreach-control.service';
import { OptOutService } from '@/telnyx/opt-out.service';
import { SmsService } from '@/telnyx/sms.service';
import { SmsConversationService } from '@/telnyx/sms/sms-conversation.service';
import { StrategyStoreService } from '@/telnyx/strategy-store.service';
import { AssistantActivityService } from '../assistant-activity.service';
import { activityTools } from './activity.tools';
import { appTools } from './app.tools';
import { bulkTools } from './bulk.tools';
import { calendarTools } from './calendar.tools';
import { crmTools } from './crm.tools';
import { historyTools } from './history.tools';
import type { LeadTextDeps } from './lead-text';
import { leadTools, leadVersion } from './lead.tools';
import { outreachTools } from './outreach.tools';
import type { ToolSpec } from '../providers/model-provider';
import type { AssistantTool } from './tool';
import { AssistantConfig } from '../assistant.config';

/** The catalog of what the assistant can do. Each tool wraps a service the UI already uses. */
@Injectable()
export class ToolRegistry {
  private readonly tools: ReadonlyMap<string, AssistantTool>;
  private readonly definitions: ReadonlyMap<string, ToolSpec>;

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
    private readonly entitlements: EntitlementService,
    crm: CrmContactsService,
    crmOutbox: CrmOutboxRunner,
  ) {
    const text: LeadTextDeps = { prisma, sms, conversations, optOuts, followup, state, events };
    const all = [
      ...leadTools({ prisma, edits, assignments, manualLeads, reviews }),
      ...historyTools(history, prisma),
      ...calendarTools({ prisma, appointments, booking, bookingSettings, leadBooking, text }),
      ...outreachTools({ prisma, engine, strategies, followup, control, text }),
      ...appTools(connectedApps),
      ...activityTools(activity),
      ...bulkTools({ prisma, assignments, engine, followup, control }),
      ...crmTools({ prisma, crm, outbox: crmOutbox }),
    ].sort((a, b) => a.name.localeCompare(b.name));
    this.tools = new Map(all.map((t) => [t.name, t]));
    this.definitions = new Map(all.map((t) => [t.name, toDefinition(t)]));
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

  /** The user holds every permission the tool needs, and the office's plan includes its feature. */
  async allows(auth: AuthContext, tool: AssistantTool): Promise<boolean> {
    if (!tool.permissions.every((p) => auth.permissions.includes(p))) return false;
    return !tool.feature || (await this.planFeatures(auth.organizationId)).has(tool.feature);
  }

  /** Only the tools this user may run, in a stable order so the cached prompt prefix stays the same. */
  async definitionsFor(auth: AuthContext): Promise<ToolSpec[]> {
    const features = await this.planFeatures(auth.organizationId);
    return [...this.tools.values()]
      .filter((t) => t.permissions.every((p) => auth.permissions.includes(p)) && (!t.feature || features.has(t.feature)))
      .map((t) => this.definitions.get(t.name)!);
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

function toDefinition(tool: AssistantTool): ToolSpec {
  const { $schema: _ignored, ...schema } = z.toJSONSchema(tool.input, { io: 'input' }) as Record<string, unknown>;
  return {
    name: tool.name,
    description: tool.tier === 'write' ? `${tool.description} The user confirms before it runs.` : tool.description,
    inputSchema: { type: 'object', ...schema },
  };
}
