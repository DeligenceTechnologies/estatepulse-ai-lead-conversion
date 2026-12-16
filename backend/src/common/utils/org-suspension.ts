import { AppError } from '@/common/errors/app-error';
import type { PrismaService } from '@/common/prisma/prisma.service';

/** How long a read of an organization's status is trusted. A suspension reaches every instance within this. */
const TTL_MS = 10_000;
const MAX_ENTRIES = 5_000;

const cache = new Map<string, { suspended: boolean; at: number }>();

/**
 * Nothing goes out for an organization RealtyVA staff suspended: no call, no text.
 * Thrown by the senders (SmsService, VoiceService) as the last line; the runners
 * check first and hold their work instead, so it is never spent or marked failed.
 */
export class OrganizationSuspendedError extends AppError {
  constructor() {
    super('CONFLICT', 'This organization is suspended: nothing is sent until RealtyVA reactivates it.');
  }
}

/**
 * Whether the organization is switched off (status inactive: only an admin suspension does that).
 * A read that fails counts as not suspended, so a database blip never stops outreach by itself;
 * the sender's own retry path handles the blip.
 */
export async function isOrgSuspended(prisma: Pick<PrismaService, 'organization'>, orgId: string): Promise<boolean> {
  const hit = cache.get(orgId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.suspended;
  try {
    const org = await prisma.organization.findUnique({ where: { id: orgId }, select: { status: true } });
    const suspended = org?.status === 'inactive';
    if (cache.size >= MAX_ENTRIES) cache.clear();
    cache.set(orgId, { suspended, at: Date.now() });
    return suspended;
  } catch {
    return false;
  }
}

/** Throws OrganizationSuspendedError when the organization is suspended. */
export async function assertOrgNotSuspended(prisma: Pick<PrismaService, 'organization'>, orgId: string): Promise<void> {
  if (await isOrgSuspended(prisma, orgId)) throw new OrganizationSuspendedError();
}

/** Drops the cached status, so this instance sees a change it just made at once. */
export function forgetOrgStatus(orgId: string): void {
  cache.delete(orgId);
}
