import type { Prisma } from '@prisma/client';
import { DUPLICATE_REASON_PREFIX } from './merge-rules';

/** Left on a held lead whose only warning was "Possible duplicate", after someone said the two are different people. */
export const NOT_DUPLICATE_REASON = 'Checked: not a duplicate — approve to start outreach';
/** The same, after its duplicate was merged into it. */
export const MERGED_DUPLICATE_REASON = 'Its duplicate was merged into it — approve to start outreach';

/**
 * Takes the "Possible duplicate" warning off leads whose duplicate question is answered, so the
 * warning and the Duplicates page always agree:
 *  - only when the lead has no open pair left (a pair with a merged lead does not count: the page
 *    does not show it). With another open pair, the warning is still true and stays;
 *  - every other review reason stays;
 *  - a lead held for review (paused and waiting for review) that would have nothing left to show
 *    gets `heldNote` instead, so it stays in the review list for a person to approve. Answering
 *    the duplicate question never starts outreach.
 * Returns how many leads changed.
 */
export async function answerDuplicateNote(
  db: Pick<Prisma.TransactionClient, '$executeRaw'>,
  orgId: string,
  leadIds: string[],
  heldNote: string,
): Promise<number> {
  if (leadIds.length === 0) return 0;
  const note = `${DUPLICATE_REASON_PREFIX}%`;
  return db.$executeRaw`
    UPDATE leads AS l
       SET review_reasons = CASE
             WHEN cardinality(k.rest) = 0 AND l.needs_review AND l.automation_paused THEN ARRAY[${heldNote}]::text[]
             ELSE k.rest
           END,
           needs_review = l.needs_review AND (cardinality(k.rest) > 0 OR l.automation_paused),
           updated_at = now()
      FROM (
        SELECT s.id, ARRAY(SELECT r FROM unnest(s.review_reasons) AS r WHERE r NOT LIKE ${note}) AS rest
          FROM leads AS s
         WHERE s.id = ANY(${leadIds}::uuid[])
      ) AS k
     WHERE l.id = k.id
       AND l.organization_id = ${orgId}::uuid
       AND EXISTS (SELECT 1 FROM unnest(l.review_reasons) AS r WHERE r LIKE ${note})
       AND NOT EXISTS (
         SELECT 1
           FROM duplicate_candidates AS c
           JOIN leads AS a ON a.id = c.lead_a_id
           JOIN leads AS b ON b.id = c.lead_b_id
          WHERE c.status = 'open'
            AND (c.lead_a_id = l.id OR c.lead_b_id = l.id)
            AND a.merged_into_id IS NULL
            AND b.merged_into_id IS NULL
       )`;
}
