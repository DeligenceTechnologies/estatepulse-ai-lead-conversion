import { Injectable, Logger } from '@nestjs/common';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import { TelnyxCredentialsService, type TelnyxCreds } from '../telnyx-credentials.service';
import { telnyx } from '../telnyx-api';
import { CallSlots } from './call-slots';
import { DEFAULT_CALL_LIMIT } from './call.types';

interface VoiceProfile {
  concurrent_call_limit?: number | null;
  name?: string;
}

export interface CallCapacityStatus {
  appLimit: number;
  telnyxLimit: number | null;
  inUse: number;
  inSync: boolean;
  connected: boolean;
  profileName: string | null;
  telnyxError: string | null;
}

function invalid(message: string): AppError {
  return new AppError('VALIDATION_ERROR', message, [{ path: 'maxConcurrentCalls', message }]);
}

export function telnyxReason(message: string): string | null {
  const start = message.indexOf('{');
  if (start >= 0) {
    // An older message, or a log line, still carrying Telnyx's raw JSON.
    const body = message.slice(start);
    try {
      const errors = (JSON.parse(body) as { errors?: { detail?: string; title?: string }[] }).errors ?? [];
      const words = errors.map((e) => e.detail || e.title).filter(Boolean);
      if (words.length) return words.join(' ');
    } catch {
      for (const field of ['detail', 'title']) {
        const match = body.match(new RegExp(`"${field}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`));
        if (match) return JSON.parse(`"${match[1]}"`) as string;
      }
    }
    return null;
  }
  // telnyx() answers "… failed 422: Title — detail (code)" (telnyxErrorText): the detail is the readable part.
  const readable = message.match(/ failed \d{3}: (.+)$/s)?.[1]?.trim();
  if (!readable) return null;
  const detail = readable.replace(/ \(\w+\)$/, '').split(' — ').pop()?.trim();
  return detail || null;
}

/** "Must be at most 10": the account's own limit, when Telnyx names it in its refusal. */
export function telnyxMost(reason: string | null): number | null {
  const most = Number(reason?.match(/\bat most (\d+)/i)?.[1]);
  return Number.isInteger(most) && most > 0 ? most : null;
}

/**
 * What to tell the office when Telnyx did not take the new limit. A 4xx is Telnyx refusing the number:
 * a profile's limit "must be no more than your global concurrent call limit". Nothing in its API says
 * what that limit is, so the message gives the number Telnyx named, or else the usual limits.
 * Anything but a 4xx: Telnyx was not reached. The page reads "allows at most N" to stop its field at N.
 */
export function limitRefusal(limit: number, message: string): string {
  if (!/ failed 4\d\d\b/.test(message)) return 'Telnyx could not be reached, so the limit was not changed. Try again in a moment.';
  const reason = telnyxReason(message);
  const most = telnyxMost(reason);
  if (most !== null && most < limit) {
    return `Your Telnyx account allows at most ${most} call${most === 1 ? '' : 's'} at the same time, so ${limit} was not saved. Enter ${most} or lower, or ask Telnyx support to raise your limit.`;
  }
  return (
    `Your Telnyx account did not accept ${limit} calls at the same time${reason ? ` (Telnyx: ${reason.replace(/\.$/, '')})` : ''}. ` +
    'Telnyx allows 2 on a new account, 5 on a paid account and 10 on a verified account. Enter a lower number, or ask Telnyx support to raise your limit.'
  );
}

@Injectable()
export class CallCapacityService {
  private readonly logger = new Logger(CallCapacityService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly creds: TelnyxCredentialsService,
    private readonly slots: CallSlots,
  ) {}

  async status(orgId: string): Promise<CallCapacityStatus> {
    const [appLimit, inUse, c] = await Promise.all([this.appLimit(orgId), this.inUse(orgId), this.creds.getCreds(orgId)]);
    const empty = { appLimit, inUse, connected: Boolean(c?.apiKey), telnyxLimit: null, inSync: false, profileName: null, telnyxError: null };
    if (!c?.apiKey) return empty;
    try {
      const profile = await telnyx<{ data?: VoiceProfile }>(c.apiKey, `/outbound_voice_profiles/${await this.profileId(orgId, c)}`);
      return this.describe(appLimit, inUse, profile.data);
    } catch (error) {
      return { ...empty, telnyxError: (error as Error).message };
    }
  }

  async setLimit(orgId: string, limit: number): Promise<CallCapacityStatus> {
    const c = await this.creds.getCreds(orgId);
    if (!c?.apiKey) throw invalid('Connect a Telnyx account before setting the call limit.');
    const profileId = await this.profileId(orgId, c);
    let profile: VoiceProfile | undefined;
    try {
      profile = await this.patchLimit(c, profileId, limit);
    } catch (error) {
      throw invalid(limitRefusal(limit, (error as Error).message));
    }
    const [, inUse] = await Promise.all([
      this.prisma.organizationSetting.upsert({
        where: { orgId },
        create: { orgId, maxConcurrentCalls: limit },
        update: { maxConcurrentCalls: limit },
      }),
      this.inUse(orgId),
    ]);
    return this.describe(limit, inUse, { ...profile, concurrent_call_limit: profile?.concurrent_call_limit ?? limit });
  }

  async pushToTelnyx(orgId: string): Promise<void> {
    try {
      const c = await this.creds.getCreds(orgId);
      if (c?.apiKey) await this.patchLimit(c, await this.profileId(orgId, c), await this.appLimit(orgId));
    } catch (error) {
      this.logger.warn(`Could not sync the call limit to Telnyx for org ${orgId}: ${(error as Error).message}`);
    }
  }

  private describe(appLimit: number, inUse: number, profile?: VoiceProfile): CallCapacityStatus {
    const telnyxLimit = profile?.concurrent_call_limit ?? null;
    return { appLimit, inUse, connected: true, telnyxLimit, inSync: telnyxLimit === appLimit, profileName: profile?.name ?? null, telnyxError: null };
  }

  private async patchLimit(c: TelnyxCreds, profileId: string, limit: number): Promise<VoiceProfile | undefined> {
    const res = await telnyx<{ data?: VoiceProfile }>(c.apiKey, `/outbound_voice_profiles/${profileId}`, {
      method: 'PATCH',
      body: JSON.stringify({ concurrent_call_limit: limit }),
    });
    return res.data;
  }

  private inUse(orgId: string): Promise<number> {
    return this.slots.inUse(orgId).catch(() => 0);
  }

  private async appLimit(orgId: string): Promise<number> {
    const s = await this.prisma.organizationSetting.findUnique({ where: { orgId }, select: { maxConcurrentCalls: true } });
    return s?.maxConcurrentCalls ?? DEFAULT_CALL_LIMIT;
  }

  private async profileId(orgId: string, c: TelnyxCreds): Promise<string> {
    const connectionId = await this.creds.ensureConnectionId(orgId, c);
    if (!connectionId) throw invalid('No Call Control application found on the Telnyx account.');
    const res = await telnyx<{ data?: { outbound?: { outbound_voice_profile_id?: string | null } } }>(
      c.apiKey,
      `/call_control_applications/${connectionId}`,
    );
    const id = res.data?.outbound?.outbound_voice_profile_id;
    if (!id) throw invalid('Your Telnyx Call Control application has no Outbound Voice Profile. Assign one in the Telnyx portal, then try again.');
    return String(id);
  }
}
