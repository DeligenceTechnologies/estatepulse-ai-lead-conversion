import { Injectable } from '@nestjs/common';
import type { AuthContext } from '@/auth/auth.types';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import { fullName } from '@/lead/lead-scope';
import { PERMISSIONS } from '@/role/permissions';
import { AssistantService } from './assistant.service';
import { knowledgeEntry, type KnowledgeEntry } from './knowledge';
import { KnowledgeService, type KnowledgeStatus } from './knowledge.service';
import { ASSISTANT_NOT_UPDATED } from './portal.controller';

/** Waiting at once, per office; past it, an owner has to clear some first. */
export const MAX_PENDING = 25;

export interface KnowledgeSuggestionView {
  id: string;
  title: string;
  body: string;
  createdAt: Date;
  /** Null once the person has left the team. */
  suggestedBy: string | null;
  /** The answer it would replace: a fact with the same title is already in Knowledge. */
  replaces: string | null;
}

/** Whether this user may change the office's Knowledge themselves (the Knowledge card's own rule). */
export const canEditKnowledge = (auth: AuthContext): boolean => auth.permissions.includes(PERMISSIONS.AUTOMATION_UPDATE);

/**
 * Office Knowledge written from Ask EstatePulse. Someone who may edit Knowledge adds a fact at once;
 * anyone else suggests it, and it waits on the Knowledge card until an owner approves or declines it.
 * Either way the facts end up in the one list the call and text AI answer leads from.
 */
@Injectable()
export class KnowledgeSuggestionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly knowledge: KnowledgeService,
    private readonly assistants: AssistantService,
  ) {}

  /** Adds the fact (or replaces the answer with the same title), then rewrites the AI's prompt. */
  async addFact(auth: AuthContext, raw: KnowledgeEntry): Promise<{ title: string; replaced: boolean; warning: string | null }> {
    if (!canEditKnowledge(auth)) throw new AppError('FORBIDDEN', 'Your role cannot change Knowledge. Suggest it instead, and an owner approves it.');
    const { entry, replaced } = await this.knowledge.upsert(auth.organizationId, raw);
    return { title: entry.title, replaced: replaced !== null, warning: await this.sync(auth.organizationId) };
  }

  /** Saves a suggestion for an owner. The same fact already waiting is not saved twice. */
  async suggest(auth: AuthContext, raw: KnowledgeEntry): Promise<{ title: string; alreadyWaiting: boolean }> {
    const entry = knowledgeEntry(raw);
    if (!entry) throw new AppError('VALIDATION_ERROR', 'A fact needs a title and an answer.');
    const orgId = auth.organizationId;
    const waiting = await this.prisma.knowledgeSuggestion.findMany({ where: { orgId, status: 'pending' }, select: { title: true, body: true } });
    if (waiting.some((w) => w.title.toLowerCase() === entry.title.toLowerCase() && w.body === entry.body)) {
      return { title: entry.title, alreadyWaiting: true };
    }
    if (waiting.length >= MAX_PENDING) {
      throw new AppError('CONFLICT', `${MAX_PENDING} suggestions are already waiting for an owner. Ask an owner to go through them on the Knowledge card first.`);
    }
    await this.prisma.knowledgeSuggestion.create({ data: { orgId, title: entry.title, body: entry.body, suggestedById: auth.userId } });
    return { title: entry.title, alreadyWaiting: false };
  }

  /** What is waiting, oldest first, for the Knowledge card. */
  async pending(orgId: string): Promise<KnowledgeSuggestionView[]> {
    const [rows, current] = await Promise.all([
      this.prisma.knowledgeSuggestion.findMany({
        where: { orgId, status: 'pending' },
        orderBy: { createdAt: 'asc' },
        select: { id: true, title: true, body: true, createdAt: true, suggestedBy: { select: { firstName: true, lastName: true, email: true } } },
      }),
      this.knowledge.get(orgId),
    ]);
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      body: r.body,
      createdAt: r.createdAt,
      suggestedBy: r.suggestedBy ? fullName(r.suggestedBy.firstName, r.suggestedBy.lastName, r.suggestedBy.email) : null,
      replaces: current.find((e) => e.title.toLowerCase() === r.title.toLowerCase())?.body ?? null,
    }));
  }

  /** Adds the suggested fact to Knowledge and marks it approved. Fails, and leaves it waiting, when Knowledge is full. */
  async approve(auth: AuthContext, id: string): Promise<KnowledgeStatus & { warning: string | null }> {
    const orgId = auth.organizationId;
    const row = await this.waiting(orgId, id);
    const { status } = await this.knowledge.upsert(orgId, { title: row.title, body: row.body });
    await this.decide(auth, id, 'approved');
    return { ...status, warning: await this.sync(orgId) };
  }

  async decline(auth: AuthContext, id: string): Promise<void> {
    await this.waiting(auth.organizationId, id);
    await this.decide(auth, id, 'declined');
  }

  private async waiting(orgId: string, id: string) {
    const row = await this.prisma.knowledgeSuggestion.findFirst({ where: { id, orgId, status: 'pending' }, select: { title: true, body: true } });
    if (!row) throw new AppError('NOT_FOUND', 'That suggestion was already approved or declined.');
    return row;
  }

  private async decide(auth: AuthContext, id: string, status: 'approved' | 'declined'): Promise<void> {
    await this.prisma.knowledgeSuggestion.updateMany({
      where: { id, orgId: auth.organizationId, status: 'pending' },
      data: { status, decidedById: auth.userId, decidedAt: new Date() },
    });
  }

  /** Writes the facts into the AI's prompt. A provider that cannot be reached is a warning: the next call writes them. */
  private async sync(orgId: string): Promise<string | null> {
    return this.assistants.syncKnowledge(orgId).then(
      () => null,
      () => ASSISTANT_NOT_UPDATED,
    );
  }
}
