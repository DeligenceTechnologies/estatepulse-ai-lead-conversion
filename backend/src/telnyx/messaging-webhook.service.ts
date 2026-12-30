import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppError } from '../common/errors/app-error';
import type { IntegrationEnv } from '../common/utils/interface';
import { TelnyxCredentialsService } from './telnyx-credentials.service';

const TELNYX_API = 'https://api.telnyx.com/v2';
export const MESSAGING_WEBHOOK_PATH = '/webhooks/telnyx/messaging';

/**
 * Where a messaging profile sends a number's incoming texts:
 *  - ours:      to this app. Replies and STOP arrive.
 *  - none:      nowhere. Replies and STOP are dropped by Telnyx.
 *  - elsewhere: to another address (another system, or an old server). Replies and STOP never arrive here.
 *  - unknown:   it could not be read (Telnyx did not answer, no profile, or this server has no public address).
 */
export type WebhookState = 'ours' | 'none' | 'elsewhere' | 'unknown';

export interface MessagingWebhookCheck {
  state: WebhookState;
  profileId: string;
  profileName: string;
  /** The address the profile has to hold for replies to reach this app. */
  expectedUrl: string;
  /** Host of the address it holds now, when that is somewhere else. The full address stays at Telnyx. */
  currentHost: string;
}

const clean = (url: string): string => url.trim().replace(/[?#].*$/, '').replace(/\/+$/, '').toLowerCase();

/** Compares a profile's webhook address with ours. Query strings, a trailing slash and letter case do not count. */
export function webhookState(profileUrl: string | null | undefined, expectedUrl: string): WebhookState {
  if (!expectedUrl) return 'unknown';
  const current = clean(profileUrl ?? '');
  if (!current) return 'none';
  return current === clean(expectedUrl) ? 'ours' : 'elsewhere';
}

export function hostOf(url: string | null | undefined): string {
  try {
    return url ? new URL(url).host : '';
  } catch {
    return '';
  }
}

/**
 * Checks, and on the user's word repairs, where a number's texts are delivered (QA M-2).
 * A number keeps the messaging profile it is already on, so that profile's webhook decides whether
 * replies and STOP reach this app. Another system's address is never replaced without `replace`.
 */
@Injectable()
export class MessagingWebhookService {
  private readonly publicUrl: string;

  constructor(
    private readonly creds: TelnyxCredentialsService,
    config: ConfigService<IntegrationEnv, true>,
  ) {
    this.publicUrl = (config.get('PUBLIC_API_URL', { infer: true }) ?? '').replace(/\/+$/, '');
  }

  get expectedUrl(): string {
    return this.publicUrl ? `${this.publicUrl}${MESSAGING_WEBHOOK_PATH}` : '';
  }

  /** The account's profiles, each with where its texts go, and the one the number sits on. */
  async profiles(apiKey: string, fromNumber: string): Promise<{ profiles: { id: string; name: string; webhook: WebhookState }[]; numberProfileId: string }> {
    const [profiles, number] = await Promise.all([this.creds.listMessagingProfiles(apiKey), fromNumber ? this.creds.numberMessaging(apiKey, fromNumber) : null]);
    return {
      profiles: profiles.map((p) => ({ id: p.id, name: p.name, webhook: webhookState(p.webhookUrl, this.expectedUrl) })),
      numberProfileId: number?.profileId ?? '',
    };
  }

  async check(orgId: string): Promise<MessagingWebhookCheck> {
    const c = await this.creds.getCreds(orgId);
    const unknown: MessagingWebhookCheck = { state: 'unknown', profileId: '', profileName: '', expectedUrl: this.expectedUrl, currentHost: '' };
    if (!c?.apiKey || !c.fromNumber || !this.expectedUrl) return unknown;
    // The profile the number really is on at Telnyx decides, not the one saved here.
    const onNumber = (await this.creds.numberMessaging(c.apiKey, c.fromNumber))?.profileId || c.messagingProfileId;
    if (!onNumber) return unknown;
    const profile = await this.readProfile(c.apiKey, onNumber);
    if (!profile) return { ...unknown, profileId: onNumber };
    const state = webhookState(profile.webhookUrl, this.expectedUrl);
    return { state, profileId: onNumber, profileName: profile.name, expectedUrl: this.expectedUrl, currentHost: state === 'elsewhere' ? hostOf(profile.webhookUrl) : '' };
  }

  /**
   * Points the number's messaging profile at this app. When the profile sends texts to another
   * address today, `replace` has to be true: the user was told which address is replaced and agreed.
   */
  async pointHere(orgId: string, replace: boolean): Promise<MessagingWebhookCheck> {
    if (!this.expectedUrl) throw new AppError('CONFLICT', 'This server has no public address set, so Telnyx has nowhere to send replies. Contact support.');
    const before = await this.check(orgId);
    if (before.state === 'ours') return before;
    if (!before.profileId || before.state === 'unknown') {
      throw new AppError('CONFLICT', 'The messaging profile of your number could not be read from Telnyx. Check that the number is on a messaging profile, then try again.');
    }
    if (before.state === 'elsewhere' && !replace) {
      throw new AppError(
        'CONFLICT',
        `Replies to this number go to another address now (${before.currentHost || 'another system'}). Confirm that it may be replaced, or change it yourself in Telnyx. Nothing was changed.`,
      );
    }
    const c = await this.creds.getCreds(orgId);
    let res: Response;
    try {
      res = await fetch(`${TELNYX_API}/messaging_profiles/${before.profileId}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${c!.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ webhook_url: this.expectedUrl, webhook_api_version: '2' }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new AppError('UPSTREAM_ERROR', 'Telnyx could not be reached, so nothing was changed. Try again in a minute.');
    }
    if (!res.ok) {
      throw new AppError('UPSTREAM_ERROR', `Telnyx refused the change (${res.status}), so nothing was changed. Set the address yourself in Telnyx → Messaging → Messaging Profiles.`);
    }
    const after = await this.check(orgId);
    if (after.state !== 'ours') {
      throw new AppError('UPSTREAM_ERROR', 'Telnyx accepted the change but still shows another address. Set it yourself in Telnyx → Messaging → Messaging Profiles.');
    }
    return after;
  }

  private async readProfile(apiKey: string, id: string): Promise<{ name: string; webhookUrl: string } | null> {
    try {
      const res = await fetch(`${TELNYX_API}/messaging_profiles/${id}`, { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(20_000) });
      if (!res.ok) return null;
      const p = ((await res.json()) as { data?: { name?: string; webhook_url?: string | null } }).data;
      return p ? { name: String(p.name ?? ''), webhookUrl: String(p.webhook_url ?? '') } : null;
    } catch {
      return null;
    }
  }
}
