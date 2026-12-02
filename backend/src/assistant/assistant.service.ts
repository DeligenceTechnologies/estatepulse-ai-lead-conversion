import { AssistantSettingsService } from './assistant-settings.service';
import { Injectable, Logger } from '@nestjs/common';
import { AssistantRole, type Prisma } from '@prisma/client';
import type { AuthContext } from '@/auth/auth.types';
import { Feature } from '@/billing/billing-plans';
import { EntitlementService } from '@/billing/entitlements/entitlement.service';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import { CrmContactsService } from '@/crm/crm-contacts.service';
import { fullName } from '@/lead/lead-scope';
import { PERMISSIONS } from '@/role/permissions';
import { AssistantActionService } from './assistant-action.service';
import { AssistantCompactor } from './assistant-compaction.service';
import { AssistantLimitsService, type TurnAbortReason } from './assistant-limits.service';
import { AssistantMemoryService } from './assistant-memory.service';
import { AssistantOrchestrator, type Emit } from './assistant-orchestrator.service';
import { AssistantRefService } from './assistant-ref.service';
import { AssistantConfig } from './assistant.config';
import { contextBlock } from './assistant.prompt';
import { AssistantThreadService, MAX_THREAD_MESSAGES, toActionView } from './assistant-thread.service';
import { AssistantUsageService } from './assistant-usage.service';
import type { SendMessageDto } from './dto/send-message.dto';
import type { EventStream } from './event-stream';
import { knowledgeSnapshot, officeKnowledgeBlock, type SentContext } from './office-knowledge';
import { leadName, visible } from './tools/lead-access';
import { refOf, type RefTable } from './tools/refs';
import { ToolRegistry } from './tools/tool-registry.service';

/** Room left for the model's steps after the user's message. */
const TURN_HEADROOM = 20;

/** The id of the step the dock shows while a long chat is summarized. */
const SUMMARY_STEP = 'chat_summary';

/**
 * The three ways a turn starts: a new message, a confirmation, a decline.
 * Checks that can fail run before the stream opens, so they answer as ordinary JSON errors.
 */
@Injectable()
export class AssistantService {
  private readonly logger = new Logger(AssistantService.name);

  constructor(
    private readonly config: AssistantConfig,
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementService,
    private readonly limits: AssistantLimitsService,
    private readonly usage: AssistantUsageService,
    private readonly threads: AssistantThreadService,
    private readonly actions: AssistantActionService,
    private readonly orchestrator: AssistantOrchestrator,
    private readonly refs: AssistantRefService,
    private readonly settings: AssistantSettingsService,
    private readonly registry: ToolRegistry,
    private readonly compactor: AssistantCompactor,
    private readonly memory: AssistantMemoryService,
    private readonly crm: CrmContactsService,
  ) {}

  async status(auth: AuthContext) {
    const [entitlements, settings, usage] = await Promise.all([
      this.entitlements.get(auth.organizationId),
      this.settings.get(auth.organizationId),
      this.usage.summary(auth.organizationId),
    ]);
    return {
      // On for this server and for this office.
      enabled: this.config.enabled && settings.enabled,
      // This user's roles let them use it (assistant.use).
      allowed: auth.permissions.includes(PERMISSIONS.ASSISTANT_USE),
      officeEnabled: settings.enabled,
      voiceEnabled: settings.voiceEnabled,
      included: !entitlements.enforced || entitlements.features.includes(Feature.AI_ASSISTANT),
      usage,
    };
  }

  async send(auth: AuthContext, input: SendMessageDto, stream: EventStream): Promise<void> {
    await this.admit(auth);
    const thread = input.threadId ? await this.threads.require(auth, input.threadId) : await this.threads.create(auth, input.text);
    if (thread.messageCount >= MAX_THREAD_MESSAGES - TURN_HEADROOM) {
      throw new AppError('ASSISTANT_THREAD_FULL', 'This chat is full. Start a new chat to continue.', undefined, 409);
    }

    const lock = await this.limits.lockThread(thread.id);
    const turn = await this.limits.turnSignal(thread.id);
    try {
      await this.actions.closeOpenCalls(auth, thread.id, true);
      if (await this.actions.awaitingResults(auth.organizationId, thread.id)) {
        throw new AppError('ASSISTANT_BUSY', 'The last step in this chat is still finishing. Try again in a minute.', undefined, 409);
      }
      // Before the new message, so the notes cover the chat up to here and the message goes after them.
      if (input.threadId && (await this.compactor.due(auth.organizationId, thread.id))) {
        await this.summarize(auth, thread.id, stream, turn.signal);
      }
      const user = await this.prisma.user.findFirst({
        where: { id: auth.userId, orgId: auth.organizationId },
        select: { firstName: true, lastName: true, email: true, timezone: true },
      });
      const refs = this.refs.forThread(auth, thread.id);
      const denied = await this.registry.deniedFor(auth);
      const context = contextBlock({
        jobs: await this.finishedJobs(auth, thread.id),
        now: new Date(),
        // The user's own ref, so "give it to me" needs no look-up.
        userRef: await refOf(refs, 'user', auth.userId),
        openLead: input.leadId ? await this.openLead(auth, refs, input.leadId) : undefined,
        userName: fullName(user?.firstName, user?.lastName, user?.email ?? 'User'),
        timezone: user?.timezone ?? null,
        screen: input.screen,
        deniedTools: denied.role,
        planTools: denied.plan,
        crm: await this.crmLine(auth),
      });
      const once = await this.sentOnce(auth, thread.id);
      await this.threads.append(auth.organizationId, thread.id, {
        role: AssistantRole.user,
        content: [{ type: 'text', text: context }, ...once.blocks.map((text) => ({ type: 'text', text })), { type: 'text', text: input.text }],
        text: input.text,
      });
      if (once.sentContext) {
        await this.prisma.assistantThread.update({
          where: { id: thread.id, orgId: auth.organizationId },
          data: { sentContext: once.sentContext as unknown as Prisma.InputJsonValue },
        });
      }
      stream.send({ type: 'thread', threadId: thread.id, title: thread.title });
      await this.orchestrator.run(auth, thread.id, stream.send, turn.signal);
      endIfCut(turn.signal, stream.send);
    } finally {
      turn.dispose();
      await lock.release();
    }
  }

  async decide(auth: AuthContext, actionId: string, decision: 'confirm' | 'reject', stream: EventStream, count?: number): Promise<void> {
    await this.admit(auth);
    const pending = await this.actions.require(auth, actionId);

    const lock = await this.limits.lockThread(pending.threadId);
    const turn = await this.limits.turnSignal(pending.threadId);
    try {
      const action = decision === 'confirm' ? await this.actions.confirm(auth, actionId, { count }) : await this.actions.reject(auth, actionId);
      stream.send({ type: 'action', action: toActionView(action) });

      if (!(await this.actions.settled(auth.organizationId, action.messageId))) {
        return stream.send({ type: 'done', awaitingConfirmation: true });
      }
      if (await this.actions.closeOpenCalls(auth, action.threadId, false)) {
        await this.orchestrator.run(auth, action.threadId, stream.send, turn.signal);
        endIfCut(turn.signal, stream.send);
      } else {
        stream.send({ type: 'done', awaitingConfirmation: false });
      }
    } finally {
      turn.dispose();
      await lock.release();
    }
  }

  /** A long chat's notes, shown as a step while they are written. When they fail, the chat simply carries on whole. */
  private async summarize(auth: AuthContext, threadId: string, stream: EventStream, signal: AbortSignal): Promise<void> {
    const step = { toolUseId: SUMMARY_STEP, tool: SUMMARY_STEP };
    stream.send({ type: 'tool.started', ...step, label: 'Summarizing the earlier messages' });
    const ok = await this.compactor.compact(auth, threadId, signal);
    stream.send({ type: 'tool.finished', ...step, ok });
  }

  /**
   * Bulk jobs of this chat that ended since the model last heard: one line each with the totals,
   * reported once (the action's result remembers), so the history stays append-only.
   */
  private async finishedJobs(auth: AuthContext, threadId: string): Promise<string[]> {
    const ended = await this.prisma.assistantAction.findMany({
      where: { orgId: auth.organizationId, threadId, bulkStatus: { in: ['done', 'stopped', 'cancelled'] }, NOT: { result: { path: ['reported'], equals: true } } },
      select: { id: true, preview: true, result: true },
    });
    const lines: string[] = [];
    for (const a of ended) {
      const p = await this.actions.bulkProgress(auth, a.id);
      const title = (a.preview as { title?: string } | null)?.title ?? 'Bulk action';
      const ending = p.status === 'cancelled' ? 'stopped by the user' : p.status === 'stopped' ? 'stopped early' : 'finished';
      lines.push(`${title}: ${ending}. ${p.done} done, ${p.skipped} skipped, ${p.failed} failed${p.notAttempted ? `, ${p.notAttempted} not attempted` : ''}.`);
      await this.prisma.assistantAction.update({
        where: { id: a.id },
        data: { result: { ...((a.result as Record<string, unknown> | null) ?? {}), reported: true } },
      });
    }
    return lines;
  }

  /**
   * What a chat is sent once rather than with every message: the office's Knowledge facts and the
   * user's own memory, each when this chat has not had it yet or it has changed since. Never edits
   * an earlier turn: a changed list is a new block that replaces the old one from here on.
   * `sentContext` is the chat's new record of what it has, when anything was sent.
   */
  private async sentOnce(auth: AuthContext, threadId: string): Promise<{ blocks: string[]; sentContext?: SentContext }> {
    const orgId = auth.organizationId;
    const [settings, thread] = await Promise.all([
      this.prisma.organizationSetting.findUnique({ where: { orgId }, select: { knowledge: true } }),
      this.prisma.assistantThread.findFirst({ where: { id: threadId, orgId }, select: { sentContext: true } }),
    ]);
    const before = (thread?.sentContext ?? {}) as SentContext;
    const blocks: string[] = [];
    const after: SentContext = { ...before };

    const { entries, sent } = knowledgeSnapshot(settings?.knowledge ?? null);
    if (before.knowledge?.hash !== sent.hash) {
      blocks.push(officeKnowledgeBlock(entries, !!before.knowledge));
      after.knowledge = sent;
    }
    const mine = await this.memory.forChat(auth, before.memory);
    if (mine) {
      blocks.push(mine.block);
      after.memory = mine.sent;
    }
    return blocks.length ? { blocks, sentContext: after } : { blocks };
  }

  /**
   * The lead open on screen, with its ref in this chat, so "this lead" needs no look-up. A lead the
   * user cannot see, or one still in review, is left out without a word, so nothing about it leaks.
   */
  private async openLead(auth: AuthContext, refs: RefTable, leadId: string): Promise<{ name: string; ref: string } | undefined> {
    const lead = await this.prisma.lead.findFirst({ where: visible(auth, { id: leadId }), select: { id: true, firstName: true, lastName: true } });
    if (!lead) return undefined;
    return { name: leadName(lead), ref: await refOf(refs, 'lead', lead.id) };
  }

  /**
   * Which CRMs this office has connected, for the <context> block, so a request like "change this
   * lead in Airtable" is answered at once when Airtable is not connected, without tool calls.
   * Never fails the turn: without it the CRM tools still refuse with the same reasons.
   */
  private async crmLine(auth: AuthContext): Promise<string | undefined> {
    try {
      const e = await this.entitlements.get(auth.organizationId);
      if (e.enforced && !e.features.includes(Feature.ADVANCED_CRM)) {
        return "not included in this office's plan (Advanced CRM), so CRM records cannot be read or changed from chat";
      }
      const [sources, gone] = await Promise.all([this.crm.connections(auth.organizationId), this.crm.disconnected(auth.organizationId)]);
      const off = gone.length ? `. Disconnected (an owner can reconnect in Lead Integrations): ${gone.join(', ')}` : '';
      if (sources.length === 0) return `none connected${off}`;
      const names = sources.map((s) => (s.writeRefusal ? `${s.name} (import only, no edits)` : s.name)).join(', ');
      const canEdit = auth.permissions.includes(PERMISSIONS.ASSISTANT_CRM_WRITE);
      return `${names}${off}${canEdit ? '' : '. This user cannot edit CRM records from chat'}`;
    } catch (error) {
      this.logger.warn(`CRM line for org ${auth.organizationId}: ${(error as Error)?.message ?? String(error)}`);
      return undefined;
    }
  }

  /** Stops the turn running in one of the user's chats, after the step it is on. A write already confirmed still finishes. */
  async stop(auth: AuthContext, threadId: string): Promise<void> {
    await this.threads.require(auth, threadId);
    await this.limits.requestStop(threadId);
  }

  private async admit(auth: AuthContext): Promise<void> {
    if (!this.config.enabled) throw new AppError('ASSISTANT_DISABLED', 'Ask EstatePulse is not available right now. Please contact support if this continues.', undefined, 503);
    if (!(await this.settings.get(auth.organizationId)).enabled) {
      throw new AppError('ASSISTANT_OFF_FOR_OFFICE', 'Your office has turned the assistant off. An owner can turn it on in Settings > Ask EstatePulse.', undefined, 403);
    }
    await this.entitlements.assertFeature(auth.organizationId, Feature.AI_ASSISTANT);
    await this.limits.consume(auth.userId);
    await this.usage.assertWithinBudget(auth.organizationId);
  }
}

/** A turn cut by Stop or by the time limit ends quietly in the orchestrator; this closes the stream for the user. */
function endIfCut(signal: AbortSignal, emit: Emit): void {
  if (!signal.aborted) return;
  if ((signal.reason as TurnAbortReason) === 'timeout') {
    emit({ type: 'error', code: 'ASSISTANT_TIMEOUT', message: 'That took too long. Try asking for one thing at a time.' });
  }
  emit({ type: 'done', awaitingConfirmation: false });
}
