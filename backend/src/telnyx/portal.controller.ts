import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Logger, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { FollowUpReason, LeadStatus, type Prisma } from '@prisma/client';
import type { AuthContext } from '@/auth/auth.types';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import { leadZone } from '@/common/utils/lead-timezone';
import { mayContact } from '@/lead/consent';
import { LeadOutcomeDto, LeadQualifiedDto, SetLeadStatusDto } from '@/lead/dto/lead-status.dto';
import { OUTCOME_STATUSES } from '@/lead/lead-status';
import { OUTSIDE_CONSENT_REVIEW, visibleLeads } from '@/lead/lead-scope';
import { RequirePermissions } from '@/role/decorators/require-permissions.decorator';
import { PERMISSIONS } from '@/role/permissions';
import { AssistantService } from './assistant.service';
import { QualificationAnswerDto, QualificationQuestionsDto, SetToolsDto, StrategyDto, TestToolDto, ThresholdsDto } from './dto/telnyx.dto';
import { EngineService } from './engine.service';
import { flowFromLog } from './lead-flow';
import { LeadInsightsService } from './lead-insights.service';
import { DEFAULT_POINTS } from './lead-scoring';
import { LeadScoringService } from './lead-scoring.service';
import { QualificationQuestionsService } from './qualification-questions.service';
import { StrategyStoreService, type Strategy } from './strategy-store.service';
import { VoiceCatalogService } from './voices/voice-catalog.service';

export const ASSISTANT_NOT_UPDATED = 'Saved, but the AI assistant could not be updated yet. It will be updated before the next call.';

const OUTCOME_LABELS: Partial<Record<LeadStatus, string>> = {
  interested: 'Interested',
  appointment_requested: 'Appointment requested',
  appointment_booked: 'Appointment booked',
  follow_up: 'Exited strategy — follow-up needed',
  not_interested: 'Not interested',
  invalid: 'Invalid number',
  closed: 'Closed',
};

const PORTAL_LEAD_FIELDS = {
  id: true,
  orgId: true,
  assignedToId: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
  normalizedPhone: true,
  timezone: true,
  status: true,
  followUpReason: true,
  dncStatus: true,
  location: true,
  minBudget: true,
  maxBudget: true,
  bedrooms: true,
  timeline: true,
  financingStatus: true,
  score: true,
  temperature: true,
  consentStatus: true,
  automationPaused: true,
  createdAt: true,
  updatedAt: true,
  lastContactAt: true,
  motivation: true,
  leadSource: { select: { provider: true, connectionMethod: true } },
} satisfies Prisma.LeadSelect;

type PortalLeadRow = Prisma.LeadGetPayload<{ select: typeof PORTAL_LEAD_FIELDS }>;

/** A webhook and nothing more: there is no product to name, so "webhook" IS the answer. */
const GENERIC_WEBHOOK_PROVIDERS: ReadonlySet<string> = new Set(['WEBHOOK', 'CUSTOM']);

/**
 * Where the lead came from, keyed off the provider rather than how we were
 * wired to it. Reading `connectionMethod` here badged every MANUAL source
 * "webhook", which hid Google Forms behind a transport name. Kept identical to
 * the leads table's own rule (LeadsView.tsx) so one lead reads the same in both.
 */
export function sourceLabel(source: PortalLeadRow['leadSource']): string {
  if (!source) return 'manual';
  const provider = source.provider.toUpperCase();
  if (GENERIC_WEBHOOK_PROVIDERS.has(provider)) return 'webhook';
  return provider.toLowerCase().replace(/_/g, ' ');
}

function toPortalLead(r: PortalLeadRow) {
  return {
    id: r.id,
    organizationId: r.orgId,
    assignedAgentId: r.assignedToId ?? '',
    firstName: r.firstName ?? '',
    lastName: r.lastName ?? '',
    email: r.email ?? '',
    phone: r.phone ?? '',
    source: sourceLabel(r.leadSource),
    status: r.status,
    followUpReason: r.status === LeadStatus.follow_up ? (r.followUpReason ?? FollowUpReason.other) : null,
    leadType: 'buyer',
    preferredLocation: r.location ?? '',
    budgetMin: r.minBudget != null ? Number(r.minBudget) : 0,
    budgetMax: r.maxBudget != null ? Number(r.maxBudget) : 0,
    propertyType: '',
    bedrooms: r.bedrooms ?? 0,
    timeline: r.timeline ?? '',
    financingStatus: r.financingStatus ?? '',
    preapprovalStatus: false,
    score: r.score != null ? Number(r.score) : 0,
    temperature: r.temperature ?? 'cold',
    consentStatus: r.consentStatus,
    dncStatus: r.dncStatus,
    automationPaused: r.automationPaused,
    // Worked out on every read, as the Leads list does: the lead modal reads this copy first.
    timezone: leadZone(r),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    lastContactedAt: r.lastContactAt?.toISOString(),
    notes: r.motivation ?? undefined,
  };
}

@Controller('assistant')
export class AssistantController {
  constructor(
    private readonly assistant: AssistantService,
    private readonly voiceCatalog: VoiceCatalogService,
  ) {}

  @Get()
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_VIEW)
  async get(@CurrentAuth() auth: AuthContext) {
    const assistant = await this.assistant.getAssistant(auth.organizationId);
    if (!assistant) throw new AppError('NOT_FOUND', 'No AI agent configured');
    return { assistant };
  }

  /** The assistant's settings pass through to Telnyx; the service forwards only the keys it knows. */
  @Patch()
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_EDIT)
  async update(@CurrentAuth() auth: AuthContext, @Body() body: Record<string, unknown>) {
    return { assistant: await this.assistant.updateAssistant(auth.organizationId, body ?? {}) };
  }

  /** The voices an admin can pick from; any other voice id is a custom voice. */
  @Get('voices')
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_VIEW)
  async voices(@CurrentAuth() auth: AuthContext) {
    return { voices: await this.voiceCatalog.catalog(auth.organizationId) };
  }

  /** A short English sample of one card's voice, as base64 audio (made once, then cached). */
  @Get('voices/:key/preview')
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_VIEW)
  async voicePreview(@CurrentAuth() auth: AuthContext, @Param('key') key: string) {
    return this.voiceCatalog.preview(auth.organizationId, key);
  }

  @Get('models')
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_VIEW)
  async models(@CurrentAuth() auth: AuthContext) {
    return { models: await this.assistant.listModels(auth.organizationId) };
  }

  @Put('tools')
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_EDIT)
  async setTools(@CurrentAuth() auth: AuthContext, @Body() body: SetToolsDto) {
    return { assistant: await this.assistant.setTools(auth.organizationId, body.tools) };
  }

  @Delete('tools/:toolId')
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_EDIT)
  async detachTool(@CurrentAuth() auth: AuthContext, @Param('toolId') toolId: string) {
    return { assistant: await this.assistant.detachTool(auth.organizationId, encodeURIComponent(toolId)) };
  }

  @Post('tools/:toolId/test')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_EDIT)
  async testTool(@CurrentAuth() auth: AuthContext, @Param('toolId') toolId: string, @Body() body: TestToolDto) {
    return { result: await this.assistant.testTool(auth.organizationId, encodeURIComponent(toolId), body.arguments, body.dynamic_variables) };
  }
}

@Controller('strategy')
export class StrategyController {
  constructor(private readonly strategies: StrategyStoreService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_VIEW)
  async get(@CurrentAuth() auth: AuthContext) {
    return { strategy: await this.strategies.getStrategy(auth.organizationId) };
  }

  @Put()
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_EDIT)
  async save(@CurrentAuth() auth: AuthContext, @Body() body: StrategyDto) {
    return { strategy: await this.strategies.saveStrategy(auth.organizationId, body as Partial<Strategy>) };
  }
}

@Controller('lead-scoring')
export class LeadScoringController {
  constructor(
    private readonly scoring: LeadScoringService,
    private readonly insights: LeadInsightsService,
  ) {}

  @Get('settings')
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_VIEW)
  async settings(@CurrentAuth() auth: AuthContext) {
    const s = await this.scoring.getSettings(auth.organizationId);
    return { hotThreshold: s.thresholds.hot, warmThreshold: s.thresholds.warm, points: s.points, defaultPoints: DEFAULT_POINTS };
  }

  @Put('settings')
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_EDIT)
  async saveSettings(@CurrentAuth() auth: AuthContext, @Body() body: ThresholdsDto) {
    if (body.warmThreshold >= body.hotThreshold) {
      throw new AppError('VALIDATION_ERROR', 'The warm threshold must be lower than the hot threshold', [
        { path: 'warmThreshold', message: 'The warm threshold must be lower than the hot threshold' },
      ]);
    }
    const s = await this.scoring.setSettings(auth.organizationId, body);
    // The chart and thresholds are written into the Insight, so Telnyx is told now rather than at the next call.
    const ready = await this.insights.ensureProvisioned(auth.organizationId);
    return { hotThreshold: s.thresholds.hot, warmThreshold: s.thresholds.warm, points: s.points, warning: ready ? null : ASSISTANT_NOT_UPDATED };
  }
}

/** The questions the AI asks this org's leads, on calls and in texts. */
@Controller('qualification-questions')
export class QualificationQuestionsController {
  private readonly logger = new Logger(QualificationQuestionsController.name);

  constructor(
    private readonly questions: QualificationQuestionsService,
    private readonly insights: LeadInsightsService,
    private readonly assistants: AssistantService,
  ) {}

  @Get()
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_VIEW)
  async get(@CurrentAuth() auth: AuthContext) {
    return { questions: await this.questions.get(auth.organizationId) };
  }

  /** Saves the list, then points the Insight and the assistant at it. */
  @Put()
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_EDIT)
  async save(@CurrentAuth() auth: AuthContext, @Body() body: QualificationQuestionsDto) {
    const orgId = auth.organizationId;
    const questions = await this.questions.set(orgId, body.questions);
    let warning: string | null = null;
    await Promise.all([this.insights.ensureProvisioned(orgId), this.assistants.syncQualification(orgId)]).catch((error) => {
      this.logger.warn(`qualification sync for org ${orgId}: ${(error as Error).message}`);
      warning = ASSISTANT_NOT_UPDATED;
    });
    return { questions, warning };
  }
}

/** The lead list and outreach controls on the Leads page. */
@Controller('leads')
export class PortalLeadsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: EngineService,
    private readonly strategies: StrategyStoreService,
    private readonly questions: QualificationQuestionsService,
  ) {}

  /** What the lead already told us on calls and in texts; unanswered questions are what the AI asks next. */
  @Get(':id/memory')
  @RequirePermissions(PERMISSIONS.LEAD_VIEW)
  async memory(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.requireVisible(auth, id);
    return this.questions.forLead(auth.organizationId, id);
  }

  /** A person's correction of one custom answer; the AI never overrides it. A null value clears it. */
  @Put(':id/memory/:key')
  @RequirePermissions(PERMISSIONS.LEAD_EDIT)
  async setAnswer(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('key') key: string,
    @Body() body: QualificationAnswerDto,
  ) {
    await this.requireVisible(auth, id);
    return this.questions.setAnswer(auth.organizationId, id, key, body.value ?? null);
  }

  private async requireVisible(auth: AuthContext, id: string): Promise<void> {
    const lead = await this.prisma.lead.findFirst({ where: { id, ...visibleLeads(auth) }, select: { id: true } });
    if (!lead) throw new AppError('NOT_FOUND', 'Lead not found');
  }

  /** The caller's own leads, or every lead with lead.view_all: the same as the Leads page. */
  @Get()
  @RequirePermissions(PERMISSIONS.LEAD_VIEW)
  async list(@CurrentAuth() auth: AuthContext) {
    const rows = await this.prisma.lead.findMany({
      where: { ...visibleLeads(auth), ...OUTSIDE_CONSENT_REVIEW },
      orderBy: { createdAt: 'desc' },
      take: 500,
      select: PORTAL_LEAD_FIELDS,
    });
    return { leads: rows.map(toPortalLead) };
  }

  @Post(':id/enroll')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequirePermissions(PERMISSIONS.LEAD_OUTREACH)
  async enroll(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    // An agent only on their own leads, an admin on any: the same rule as viewing the lead.
    await this.requireVisible(auth, id);
    // Started by hand, so the person is told why nothing would happen, rather than the lead quietly waiting.
    const consent = await this.prisma.lead.findFirst({ where: { id, orgId: auth.organizationId }, select: { consentStatus: true } });
    if (consent && !mayContact(consent)) throw new AppError('CONFLICT', 'This lead withdrew consent to be contacted.');
    if (!(await this.engine.canReachLeads(auth.organizationId))) {
      throw new AppError('CONFLICT', 'Connect a phone number in Call Assistant before starting outreach.');
    }
    await this.engine.enroll(auth.organizationId, id);
    return { ok: true };
  }

  /**
   * Where the lead is in the outreach strategy, step by step: from the step log
   * (sent, skipped with why, failed, waiting), or for a lead from before it,
   * as far as the calls and texts on record show.
   */
  @Get(':id/flow')
  async flow(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) leadId: string) {
    const orgId = auth.organizationId;
    const lead = await this.prisma.lead.findFirst({ where: { id: leadId, ...visibleLeads(auth) } });
    if (!lead) throw new AppError('NOT_FOUND', 'Lead not found');
    const since = lead.firstContactAt ?? new Date(0);
    const [strategy, calls, messages, log] = await Promise.all([
      this.strategies.getStrategy(orgId),
      this.prisma.call.findMany({ where: { orgId, leadId }, orderBy: { createdAt: 'asc' }, select: { status: true, disposition: true, createdAt: true } }),
      this.prisma.message.findMany({
        where: { orgId, leadId, direction: 'outbound', channel: 'sms' },
        orderBy: { createdAt: 'asc' },
        select: { deliveryStatus: true },
      }),
      this.prisma.leadEvent.findMany({
        where: { leadId, source: 'strategy', type: { in: ['step_sent', 'step_skipped', 'step_failed', 'step_held'] }, createdAt: { gte: since } },
        orderBy: { createdAt: 'asc' },
        select: { type: true, reason: true, payload: true, createdAt: true },
      }),
    ]);

    const steps = strategy.steps ?? [];
    const callOutcome = (s: string) =>
      s === 'no_answer'
        ? { state: 'failed', label: 'No answer' }
        : s === 'failed'
          ? { state: 'failed', label: 'Call failed' }
          : s === 'completed' || s === 'in_progress'
            ? { state: 'done', label: 'Answered' }
            : { state: 'current', label: 'Ringing' };
    const smsOutcome = (s: string) => (s === 'failed' ? { state: 'failed', label: 'SMS failed' } : { state: 'done', label: 'SMS sent' });

    const logged = flowFromLog(
      steps,
      log,
      calls.filter((c) => c.createdAt >= since),
    );
    let ci = 0;
    let mi = 0;
    const stepsOut =
      logged ??
      steps.map((s, index) => {
        let outcome: string | null = null;
        let state = 'pending';
        const o = s.channel === 'voice' ? (ci < calls.length ? callOutcome(calls[ci++].status) : null) : mi < messages.length ? smsOutcome(messages[mi++].deliveryStatus) : null;
        if (o) ({ state, label: outcome } = o);
        return { index, channel: s.channel, action: s.action ?? s.channel, after: s.after, state, outcome, detail: null };
      });
    if (!logged) {
      const pending = stepsOut.findIndex((s) => s.outcome === null);
      if (pending >= 0) stepsOut[pending].state = 'current';
    }
    const nextIndex = stepsOut.findIndex((s) => s.state === 'current');

    const fired = logged ? logged.filter((s) => s.state !== 'pending' && s.outcome !== 'Waiting').length : calls.length + messages.length;
    const status = lead.status;
    const phase = OUTCOME_STATUSES.includes(status) ? 'done' : status === LeadStatus.follow_up ? 'exited' : lead.firstContactAt ? 'strategy' : 'not_started';
    const answered = calls.some((c) => (c.disposition ? c.disposition === 'connected' : c.status === 'completed' || c.status === 'in_progress'));
    const outcome =
      OUTCOME_LABELS[status] ??
      (answered
        ? 'Call answered'
        : messages.some((m) => m.deliveryStatus === 'sent')
          ? 'SMS sent'
          : fired > 0
            ? 'Attempted — no success yet'
            : phase === 'not_started'
              ? 'Not started'
              : 'In strategy');

    return {
      phase,
      leadStatus: status,
      outcome,
      strategyName: strategy.name,
      stepsTotal: steps.length,
      completed: Math.min(fired, steps.length),
      currentStep: phase === 'strategy' && nextIndex >= 0 ? stepsOut[nextIndex] : null,
      steps: stepsOut,
      reason: lead.aiSummary ?? null,
    };
  }

  @Patch(':id/status')
  @RequirePermissions(PERMISSIONS.LEAD_EDIT)
  async setStatus(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: SetLeadStatusDto) {
    await this.requireVisible(auth, id);
    await this.engine.setStatus(auth.organizationId, id, body.status, body.reason, {
      followUpReason: body.followUpReason,
      actor: { type: 'user', id: auth.userId },
    });
    return { ok: true, status: body.status };
  }

  @Post(':id/outcome')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.LEAD_EDIT)
  async outcome(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: LeadOutcomeDto) {
    await this.requireVisible(auth, id);
    const optOut = body.outcome === 'dnc';
    await this.engine.setStatus(auth.organizationId, id, optOut ? LeadStatus.not_interested : (body.outcome as LeadStatus), body.summary, {
      followUpReason: body.followUpReason ?? FollowUpReason.callback_requested,
      optOut,
      actor: { type: 'user', id: auth.userId },
    });
    return { ok: true };
  }

  @Post(':id/qualified')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.LEAD_EDIT)
  async qualified(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: LeadQualifiedDto) {
    await this.requireVisible(auth, id);
    await this.engine.qualified(auth.organizationId, id, body.temperature, body.summary, { actor: { type: 'user', id: auth.userId } });
    return { ok: true };
  }

  /**
   * What the outreach decided about the lead, newest first: status moves, steps sent, held or skipped,
   * calls ended, and each sequence joined, paused, resumed or ended, with the sequence's name. Only the
   * payload fields the History tab reads go out (EVENT_PAYLOAD_FIELDS): provider ids, idempotency
   * keys and SIP codes stay on the server.
   */
  @Get(':id/events')
  async events(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) leadId: string) {
    const lead = await this.prisma.lead.findFirst({ where: { id: leadId, ...visibleLeads(auth) }, select: { id: true } });
    if (!lead) throw new AppError('NOT_FOUND', 'Lead not found');
    const rows = await this.prisma.leadEvent.findMany({
      where: { leadId, orgId: auth.organizationId },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    const sequenceIdOf = (payload: unknown): string | null => {
      const id = payload && typeof payload === 'object' ? (payload as Record<string, unknown>).sequenceId : null;
      return typeof id === 'string' ? id : null;
    };
    const ids = [...new Set(rows.map((r) => sequenceIdOf(r.payload)).filter((id): id is string => id !== null))];
    const names = new Map(
      ids.length
        ? (await this.prisma.sequence.findMany({ where: { orgId: auth.organizationId, id: { in: ids } }, select: { id: true, name: true } })).map((q) => [q.id, q.name])
        : [],
    );
    return {
      events: rows.map((e) => {
        const sequenceId = sequenceIdOf(e.payload);
        return {
          id: e.id,
          type: e.type,
          fromStatus: e.fromStatus,
          toStatus: e.toStatus,
          reason: e.reason,
          channel: e.channel,
          source: e.source,
          actorType: e.actorType,
          actorId: e.actorId,
          callId: e.callId,
          payload: shownPayload(e.payload),
          sequenceName: sequenceId ? (names.get(sequenceId) ?? null) : null,
          createdAt: e.createdAt.toISOString(),
        };
      }),
    };
  }

}

/** The payload fields of a lead event that a person's History tab reads; nothing else leaves the server. */
export const EVENT_PAYLOAD_FIELDS = [
  'step',
  'condition',
  'reasonCode',
  'resumed',
  'from',
  'to',
  'disposition',
  'durationSeconds',
  'at',
  'spoken',
  'attempt',
  'intent',
  'outcome',
  'purpose',
] as const;

export function shownPayload(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const p = payload as Record<string, unknown>;
  const shown: Record<string, unknown> = {};
  for (const key of EVENT_PAYLOAD_FIELDS) if (p[key] !== undefined) shown[key] = p[key];
  return shown;
}
