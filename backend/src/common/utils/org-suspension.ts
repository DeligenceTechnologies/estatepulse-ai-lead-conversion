import { AppError } from '@/common/errors/app-error';
import type { PrismaService } from '@/common/prisma/prisma.service';
import { readOrgAccess, trialMode } from './org-access';

/** How long a read of an organization's status is trusted. A suspension reaches every instance within this. */
const TTL_MS = 10_000;
const MAX_ENTRIES = 5_000;

/** Why nothing goes out: RealtyVA staff suspended it, or its free trial (or the time staff gave it) ended. */
export type OrgHold = 'suspended' | 'access_ended';

interface Entry {
  suspended: boolean;
  /** Whatever TRIAL_MODE says; only `orgHold` weighs the mode. */
  accessEnded: boolean;
  at: number;
}

const cache = new Map<string, Entry>();

/** What the lead's timeline and the logs say while an organization is on hold. */
export const HOLD_REASON: Record<OrgHold, string> = {
  suspended: 'the account is suspended',
  access_ended: 'the free trial has ended',
};

/**
 * Nothing goes out for an organization on hold: no call, no text.
 * Thrown by the senders (SmsService, VoiceService) as the last line; the runners
 * check first and hold their work instead, so it is never spent or marked failed.
 */
export class OrganizationOnHoldError extends AppError {
  constructor(readonly hold: OrgHold) {
    super(
      hold === 'suspended' ? 'CONFLICT' : 'ACCESS_ENDED',
      hold === 'suspended'
        ? 'This organization is suspended: nothing is sent until RealtyVA reactivates it.'
        : 'Your free trial has ended, so nothing is sent. Book a demo to carry on.',
      undefined,
      hold === 'suspended' ? undefined : 403,
    );
  }
}

/**
 * A read that fails counts as "nothing wrong", so a database blip never stops outreach or locks a
 * customer out by itself; the sender's own retry path handles the blip. The two reads fail apart:
 * trouble with trials never hides a suspension.
 */
async function read(prisma: Pick<PrismaService, 'organization'>, orgId: string): Promise<Entry> {
  const hit = cache.get(orgId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit;
  let failed = false;
  const orElse = <T>(value: T) => () => {
    failed = true;
    return value;
  };
  const [suspended, accessEnded] = await Promise.all([
    (async () => (await prisma.organization.findUnique({ where: { id: orgId }, select: { status: true } }))?.status === 'inactive')().catch(orElse(false)),
    trialMode() === 'off' ? false : (async () => (await readOrgAccess(prisma as PrismaService, orgId)).state === 'ended')().catch(orElse(false)),
  ]);
  const entry = { suspended, accessEnded, at: Date.now() };
  if (!failed) {
    if (cache.size >= MAX_ENTRIES) cache.clear();
    cache.set(orgId, entry);
  }
  return entry;
}

/** Why the organization may not call or text right now, or null when it may. */
export async function orgHold(prisma: Pick<PrismaService, 'organization'>, orgId: string): Promise<OrgHold | null> {
  const { suspended, accessEnded } = await read(prisma, orgId);
  if (suspended) return 'suspended';
  return accessEnded && trialMode() === 'enforce' ? 'access_ended' : null;
}

/** Whether its time ran out, for the API guard. True in observe mode too: the guard decides what to do with it. */
export async function isAccessEnded(prisma: Pick<PrismaService, 'organization'>, orgId: string): Promise<boolean> {
  return (await read(prisma, orgId)).accessEnded;
}

/** Throws OrganizationOnHoldError when nothing may go out. */
export async function assertOrgMaySend(prisma: Pick<PrismaService, 'organization'>, orgId: string): Promise<void> {
  const hold = await orgHold(prisma, orgId);
  if (hold) throw new OrganizationOnHoldError(hold);
}

/** Drops the cached status, so this instance sees a change it just made at once. */
export function forgetOrgStatus(orgId: string): void {
  cache.delete(orgId);
}
