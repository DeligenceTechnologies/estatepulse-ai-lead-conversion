import { Prisma, type Call } from '@prisma/client';

/**
 * How one call ended, as an owner reads it. A call that reached voicemail is "completed" for the phone
 * network though nobody talked, so the result is read from how the call ended (its disposition), and
 * from its status only when that is missing. The Dashboard's "AI calls" card, and what Ask RealtyVA
 * says about calls, both count with these rules, so the two agree.
 */
export const CALL_RESULTS = ['talked', 'handoff', 'voicemail', 'no_answer', 'failed', 'running'] as const;
export type CallResult = (typeof CALL_RESULTS)[number];

export function callResult(call: Pick<Call, 'status' | 'disposition' | 'handoffRequested'>): CallResult {
  if (call.status === 'queued' || call.status === 'ringing' || call.status === 'in_progress') return 'running';
  if (call.status === 'failed' || call.disposition === 'failed' || call.disposition === 'invalid_number') return 'failed';
  if (call.disposition === 'voicemail') return 'voicemail';
  if (call.status === 'no_answer' || call.disposition === 'no_answer' || call.disposition === 'busy' || call.disposition === 'rejected' || call.disposition === 'short') return 'no_answer';
  if (call.handoffRequested) return 'handoff';
  return 'talked';
}

/** callResult as SQL, over a row of `calls` aliased `c`. Keep the two in step (call-result.spec.ts checks the order). */
export const CALL_RESULT_SQL = Prisma.sql`CASE
  WHEN c.status IN ('queued','ringing','in_progress') THEN 'running'
  WHEN c.status = 'failed' OR c.disposition IN ('failed','invalid_number') THEN 'failed'
  WHEN c.disposition = 'voicemail' THEN 'voicemail'
  WHEN c.status = 'no_answer' OR c.disposition IN ('no_answer','busy','rejected','short') THEN 'no_answer'
  WHEN c.handoff_requested THEN 'handoff'
  ELSE 'talked'
END`;
