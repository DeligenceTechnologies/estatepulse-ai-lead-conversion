import type { PrismaService } from '@/common/prisma/prisma.service';
import { HOLD_REASON, orgHold, type OrgHold } from '@/common/utils/org-suspension';
import type { TelnyxCreds } from './telnyx-credentials.service';

/**
 * Whether the organization can send a text or place an AI call at all, before any lead comes into
 * it: not on hold (suspended, or its trial ended), a Telnyx account, a number to send from, and for
 * a call an AI assistant (without one the call rings and the lead picks up to silence).
 *
 * Every sender asks this one place: the new-lead strategy, the follow-up runner, the call worker,
 * and the follow-up list that says why a lead is waiting. So what the screen says and what the
 * runner does cannot drift apart. A step that is not ready waits, unspent; it is never failed.
 */
export type SenderBlockCode = 'org_on_hold' | 'no_account' | 'key_rejected' | 'no_number' | 'no_assistant';

export interface SenderBlock {
  code: SenderBlockCode;
  /** In the owner's words, with where to fix it. */
  reason: string;
}

export interface SenderReadiness {
  sms: SenderBlock | null;
  voice: SenderBlock | null;
}

export const READY: SenderReadiness = { sms: null, voice: null };

/** How often a follow-up step or a queued call that waits for the office's setup looks again. */
export const SETUP_RECHECK_MS = 5 * 60_000;

export const NO_ACCOUNT_HOLD = 'Waiting for Telnyx: connect it in Call Assistant';
export const KEY_REJECTED_HOLD = 'Waiting for Telnyx: it refused your API key. Save a working key in Call Assistant';
export const NO_NUMBER_HOLD = 'Waiting for a phone number: connect one in Call Assistant';
export const NO_ASSISTANT_HOLD = 'Waiting for the AI assistant: attach one in Call Assistant, so the call has someone to talk to the lead';

/**
 * `creds` undefined: the account could not be read (a database blip). That counts as ready, so a
 * blip goes down the senders' usual retry path rather than holding every lead.
 */
export function readinessOf(onHold: OrgHold | null, creds: Pick<TelnyxCreds, 'apiKey' | 'fromNumber' | 'assistantId' | 'keyRejected'> | null | undefined): SenderReadiness {
  if (onHold) {
    const block: SenderBlock = { code: 'org_on_hold', reason: `Waiting: ${HOLD_REASON[onHold]}` };
    return { sms: block, voice: block };
  }
  if (creds === undefined) return READY;
  if (!creds?.apiKey) {
    const block: SenderBlock = { code: 'no_account', reason: NO_ACCOUNT_HOLD };
    return { sms: block, voice: block };
  }
  // Telnyx refused the key on a live text or call (revoked or rotated): every send would fail and use
  // up the lead's step, so the steps wait as if no account were connected, until a key works again.
  if (creds.keyRejected) {
    const block: SenderBlock = { code: 'key_rejected', reason: KEY_REJECTED_HOLD };
    return { sms: block, voice: block };
  }
  if (!creds.fromNumber) {
    const block: SenderBlock = { code: 'no_number', reason: NO_NUMBER_HOLD };
    return { sms: block, voice: block };
  }
  return { sms: null, voice: creds.assistantId ? null : { code: 'no_assistant', reason: NO_ASSISTANT_HOLD } };
}

export async function senderReadiness(
  prisma: Pick<PrismaService, 'organization'>,
  creds: { getCreds(orgId: string): Promise<TelnyxCreds | null>; recheckRejectedKey?(orgId: string): Promise<boolean> },
  orgId: string,
): Promise<SenderReadiness> {
  const [onHold, c] = await Promise.all([orgHold(prisma, orgId), creds.getCreds(orgId).catch(() => undefined)]);
  // A refused key is tried again now and then (a Telnyx outage can answer 401 too): working again, nothing waits.
  if (c?.keyRejected && creds.recheckRejectedKey && (await creds.recheckRejectedKey(orgId).catch(() => false))) {
    return readinessOf(onHold, { ...c, keyRejected: false });
  }
  return readinessOf(onHold, c);
}
