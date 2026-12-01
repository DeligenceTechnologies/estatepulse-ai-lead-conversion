import { AssistantRole } from '@prisma/client';
import { z } from 'zod';
import type { GuardedPrisma } from '@/common/prisma/prisma.service';
import { fullName } from '@/lead/lead-scope';
import { visible } from './lead-access';
import { PLAUSIBLE, nameScore, wordsOf } from './lead-search';
import { readTool, type AssistantTool, type ToolContext } from './tool';

const DAY_MS = 86_400_000;
/** Chats looked through for a match, newest first. */
const POOL = 40;
/** Chats returned. */
const SHOWN = 5;
const QUESTIONS_PER_CHAT = 8;
const QUESTION_CHARS = 160;
const LEADS_PER_CHAT = 8;
const CHANGES_PER_CHAT = 8;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const RESULT: Record<string, string> = { executed: 'done', rejected: 'declined', failed: 'failed' };

const clip = (text: string): string => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > QUESTION_CHARS ? `${flat.slice(0, QUESTION_CHARS)}…` : flat;
};

export const recentChatsInput = z
  .object({
    query: z
      .string()
      .trim()
      .min(2)
      .max(80)
      .optional()
      .describe("A lead's name, or words from what the user asked, to find one chat. Leave it out to list the latest chats."),
    days: z.number().int().min(1).max(30).default(7).describe('How many days back to look'),
  })
  .strict();

interface Lead {
  id: string;
  firstName: string | null;
  lastName: string | null;
}

/**
 * The user's own earlier chats (never this one, never anyone else's): when, what they asked, the
 * leads that came up and the changes they approved or declined. Leads come back with refs issued in
 * this chat, so "the lead from yesterday" can be looked up at once. A lead the user can no longer
 * see is left out, name and all. What the assistant answered is not included: it showed records as
 * they were then, and the model should look them up again rather than repeat them.
 */
export async function recentChats(prisma: GuardedPrisma, { auth, refs, threadId }: ToolContext, { query, days }: z.infer<typeof recentChatsInput>) {
  const orgId = auth.organizationId;
  const threads = await prisma.assistantThread.findMany({
    where: { orgId, userId: auth.userId, id: { not: threadId }, lastMessageAt: { gte: new Date(Date.now() - days * DAY_MS) } },
    orderBy: { lastMessageAt: 'desc' },
    take: POOL,
    select: { id: true, createdAt: true, lastMessageAt: true },
  });
  const none = { chats: [], note: `No earlier chat${query ? ' matches' : ''} in the last ${days} days. Say so; never guess what was said.` };
  if (threads.length === 0) return none;

  const ids = threads.map((t) => t.id);
  const [questions, leadRefs, changes] = await Promise.all([
    prisma.assistantMessage.findMany({
      where: { orgId, threadId: { in: ids }, role: AssistantRole.user, text: { not: null } },
      orderBy: { position: 'asc' },
      select: { threadId: true, text: true },
    }),
    prisma.assistantRef.findMany({
      where: { orgId, threadId: { in: ids }, entityType: 'lead' },
      orderBy: { number: 'asc' },
      select: { threadId: true, entityId: true },
    }),
    prisma.assistantAction.findMany({
      where: { orgId, threadId: { in: ids }, tier: 'write', status: { in: ['executed', 'rejected', 'failed'] } },
      orderBy: { createdAt: 'asc' },
      select: { threadId: true, preview: true, status: true, decidedAt: true, createdAt: true, entityType: true, entityId: true },
    }),
  ]);

  const actedOn = (c: (typeof changes)[number]) => (c.entityType === 'lead' && c.entityId ? c.entityId : null);
  const wanted = [...new Set([...leadRefs.map((r) => r.entityId), ...changes.flatMap((c) => actedOn(c) ?? [])])].filter((id) => UUID.test(id));
  const seen = new Map<string, Lead>(
    wanted.length
      ? (await prisma.lead.findMany({ where: visible(auth, { id: { in: wanted } }), select: { id: true, firstName: true, lastName: true } })).map((l) => [l.id, l])
      : [],
  );

  const chats = threads.map((t) => {
    const asked = questions.filter((q) => q.threadId === t.id).map((q) => q.text ?? '');
    const done = changes.filter((c) => c.threadId === t.id && (!actedOn(c) || seen.has(actedOn(c)!)));
    // Leads a change was made to come first: they are what the chat was about.
    const leadIds = [...new Set([...done.flatMap((c) => actedOn(c) ?? []), ...leadRefs.filter((r) => r.threadId === t.id).map((r) => r.entityId)])];
    const leads = leadIds.flatMap((id) => (seen.has(id) ? [seen.get(id)!] : []));
    return { thread: t, asked, done, leads };
  });

  const typed = query ? wordsOf(query) : [];
  const matching = typed.length
    ? chats.filter((c) => {
        const words = wordsOf([...c.asked, ...c.done.map((d) => (d.preview as { title?: string } | null)?.title ?? '')].join(' '));
        return typed.every((w) => words.some((x) => x.startsWith(w))) || c.leads.some((l) => nameScore(typed, l.firstName, l.lastName) >= PLAUSIBLE);
      })
    : chats;
  const shown = matching.slice(0, SHOWN);
  if (shown.length === 0) return none;

  const leadRefsHere = await refs.issue(
    'lead',
    shown.flatMap((c) => c.leads.slice(0, LEADS_PER_CHAT).map((l) => l.id)),
  );
  return {
    chats: shown.map(({ thread, asked, done, leads }) => ({
      started: thread.createdAt.toISOString(),
      lastMessage: thread.lastMessageAt.toISOString(),
      asked: asked.slice(-QUESTIONS_PER_CHAT).map(clip),
      ...(asked.length > QUESTIONS_PER_CHAT ? { earlierQuestions: asked.length - QUESTIONS_PER_CHAT } : {}),
      leads: leads.slice(0, LEADS_PER_CHAT).map((l) => ({ ref: leadRefsHere.get(l.id)!, name: fullName(l.firstName, l.lastName, 'Lead') })),
      ...(leads.length > LEADS_PER_CHAT ? { moreLeads: leads.length - LEADS_PER_CHAT } : {}),
      changes: done.slice(-CHANGES_PER_CHAT).map((c) => ({
        what: (c.preview as { title?: string } | null)?.title ?? 'A change',
        result: RESULT[c.status] ?? c.status,
        at: (c.decidedAt ?? c.createdAt).toISOString(),
      })),
    })),
    note: 'This is what the user asked and what was done then, not how things stand now. Look a lead up again before saying how it stands.',
  };
}

export function chatTools(prisma: GuardedPrisma): AssistantTool[] {
  return [
    readTool({
      name: 'recent_chats',
      label: 'Looking through your earlier chats',
      description:
        "The user's own earlier chats with you (not this one), newest first: when, what they asked, the leads that came up (with refs that work in this chat) and the changes they approved or declined. Use it when the user refers to an earlier conversation, like \"the lead we talked about yesterday\" or \"what did I ask you this morning\". It shows what was said then, not how things stand now.",
      permissions: [],
      input: recentChatsInput,
      run: (ctx, input) => recentChats(prisma, ctx, input),
    }),
  ];
}
