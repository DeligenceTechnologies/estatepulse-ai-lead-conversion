import type { LeadEvent } from '@prisma/client';
import type { PrismaService } from '@/common/prisma/prisma.service';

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

/**
 * Lead events as the History tab reads them: only the payload fields it shows (EVENT_PAYLOAD_FIELDS),
 * with the name of the sequence a row is about. One read of the sequences' names for all the rows.
 * Used by the lead's History tab (GET /leads/:id/events) and by a follow-up's step panel.
 */
export async function leadEventRows(prisma: Pick<PrismaService, 'sequence'>, orgId: string, rows: LeadEvent[]) {
  const sequenceIdOf = (payload: unknown): string | null => {
    const id = payload && typeof payload === 'object' ? (payload as Record<string, unknown>).sequenceId : null;
    return typeof id === 'string' ? id : null;
  };
  const ids = [...new Set(rows.map((r) => sequenceIdOf(r.payload)).filter((id): id is string => id !== null))];
  const names = new Map(
    ids.length ? (await prisma.sequence.findMany({ where: { orgId, id: { in: ids } }, select: { id: true, name: true } })).map((q) => [q.id, q.name]) : [],
  );
  return rows.map((e) => {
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
  });
}
