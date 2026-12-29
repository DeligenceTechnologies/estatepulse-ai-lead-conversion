import { Injectable, Logger } from '@nestjs/common';
import { AppError } from '@/common/errors/app-error';
import { TelnyxCredentialsService, type TelnyxCreds } from './telnyx-credentials.service';
import { normalizePhone } from './phone';
import { telnyx } from './telnyx-api';

interface SearchOptions {
  country: string;
  areaCode?: string;
  features?: string[];
  type?: string;
  limit?: number;
}

/**
 * What Telnyx answered, without the request line ("Telnyx PATCH /phone_numbers/… failed 422: ") or
 * its documentation link: the part a person can act on.
 */
export function saidByTelnyx(error: unknown): string {
  const text = (error as Error)?.message ?? '';
  const said = text
    .replace(/^Telnyx \S+ \S+ failed \d+:\s*/, '')
    .replace(/,?\s*please check the documentation at:?\s*\S+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!said || /^Telnyx unreachable/.test(text)) return 'Telnyx could not be reached.';
  return `Telnyx said: ${said.replace(/\.?$/, '.')}`;
}

/** Searching, buying and routing phone numbers on the organization's Telnyx account. */
@Injectable()
export class NumbersService {
  private readonly logger = new Logger(NumbersService.name);

  constructor(private readonly creds: TelnyxCredentialsService) {}

  private async requireCreds(orgId: string): Promise<TelnyxCreds> {
    const c = await this.creds.getCreds(orgId);
    if (!c?.apiKey) throw new AppError('CONFLICT', 'No AI provider connected — add your credentials first.');
    return c;
  }

  async searchAvailable(orgId: string, opts: SearchOptions) {
    const c = await this.requireCreds(orgId);
    const p = new URLSearchParams();
    p.set('filter[country_code]', opts.country);
    if (opts.areaCode) p.set('filter[national_destination_code]', opts.areaCode);
    (opts.features ?? ['voice', 'sms']).forEach((f) => p.append('filter[features][]', f));
    if (opts.type) p.set('filter[phone_number_type]', opts.type);
    p.set('filter[limit]', String(opts.limit ?? 10));
    const res = await telnyx<{ data?: any[] }>(c.apiKey, `/available_phone_numbers?${p}`);
    return (res.data ?? []).map((n) => ({
      phone_number: n.phone_number,
      upfront_cost: n.cost_information?.upfront_cost,
      monthly_cost: n.cost_information?.monthly_cost,
      currency: n.cost_information?.currency ?? 'USD',
      region: (n.region_information ?? []).map((r: { region_name?: string }) => r.region_name).filter(Boolean).join(', '),
      features: (n.features ?? []).map((f: { name?: string } | string) => (typeof f === 'string' ? f : f.name)),
    }));
  }

  async listOwned(orgId: string) {
    const c = await this.requireCreds(orgId);
    return this.listOwnedForKey(c.apiKey);
  }

  /**
   * The numbers a key owns. Also how a key is verified before it is saved: a
   * 401/403 here means Telnyx rejected it, which is reported as such rather
   * than as a failed listing.
   */
  async listOwnedForKey(apiKey: string) {
    let res: { data?: any[] };
    try {
      res = await telnyx<{ data?: any[] }>(apiKey, '/phone_numbers?page[size]=50');
    } catch (error) {
      if (/failed 40[13]:/.test((error as Error).message)) {
        throw new AppError('VALIDATION_ERROR', 'Telnyx rejected this API key — check it and try again.');
      }
      throw error;
    }
    return (res.data ?? []).map((n) => ({
      id: n.id,
      phone_number: n.phone_number,
      connection_id: n.connection_id ?? '',
      messaging_profile_id: n.messaging_profile_id ?? '',
    }));
  }

  /**
   * Is this number on the account the API key belongs to? Only Telnyx can say,
   * and a failure to ask is not an answer — it is reported, not read as a no.
   */
  async ownsNumber(apiKey: string, phoneNumber: string): Promise<boolean> {
    try {
      const res = await telnyx<{ data?: unknown[] }>(apiKey, `/phone_numbers?filter[phone_number]=${encodeURIComponent(phoneNumber)}`);
      return (res.data?.length ?? 0) > 0;
    } catch (error) {
      if (/failed 40[13]:/.test((error as Error).message)) {
        throw new AppError('VALIDATION_ERROR', 'Telnyx rejected this API key — check it and try again.');
      }
      throw error;
    }
  }

  async buyNumber(orgId: string, phoneNumber: string) {
    const c = await this.requireCreds(orgId);
    const res = await telnyx<{ data?: unknown }>(c.apiKey, '/number_orders', {
      method: 'POST',
      body: JSON.stringify({ phone_numbers: [{ phone_number: phoneNumber }] }),
    });
    return res.data ?? res;
  }

  /**
   * Routes the number to the AI assistant (or the Call Control app) and makes it the from-number.
   * Two Telnyx requests: the call routing is a field of the number, the texting profile is a field of
   * its messaging settings (PATCH /phone_numbers/{id}/messaging). Sent together on the number, Telnyx
   * refuses both (422, 10027). Calls come first: a number that cannot text (voice only) is still
   * connected, and the answer says texting was not set up.
   */
  async assignNumber(orgId: string, phoneNumber: string) {
    const c = await this.requireCreds(orgId);
    // Checked first: re-pointing a number another office uses would take its calls away from them (M-1).
    await this.creds.assertNumberFree(orgId, phoneNumber);
    let id: string | null = null;
    for (let i = 0; i < 5 && !id; i += 1) {
      id = await this.findNumberId(c.apiKey, phoneNumber);
      if (!id) await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    if (!id) throw new AppError('CONFLICT', 'Number not found in your account yet — try assigning again in a moment.');
    const texml = await this.assistantTexmlAppId(c);
    const body: Record<string, string> = {};
    if (texml) body.connection_id = texml;
    else if (c.connectionId) body.connection_id = c.connectionId;
    if (Object.keys(body).length) {
      try {
        await telnyx(c.apiKey, `/phone_numbers/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
      } catch (error) {
        throw new AppError('UPSTREAM_ERROR', `${phoneNumber} could not be connected for calls. ${saidByTelnyx(error)} Nothing was changed; try again.`);
      }
    }
    let textingWarning: string | null = null;
    // A number that already sits on a messaging profile stays there and the connection follows it:
    // moving it would send its replies and STOPs to another profile's webhook without anyone asking.
    const onNumber = (await this.creds.numberMessaging(c.apiKey, phoneNumber))?.profileId ?? '';
    let messagingProfileId = c.messagingProfileId;
    if (onNumber) messagingProfileId = onNumber;
    else if (c.messagingProfileId) {
      try {
        await telnyx(c.apiKey, `/phone_numbers/${id}/messaging`, { method: 'PATCH', body: JSON.stringify({ messaging_profile_id: c.messagingProfileId }) });
      } catch (error) {
        this.logger.warn(`assign ${phoneNumber}: texting profile not set: ${(error as Error).message}`);
        textingWarning = `${phoneNumber} is connected for calls, but texting could not be set up on it. ${saidByTelnyx(error)} Check that this number can send SMS in your Telnyx account, then connect it again.`;
      }
    }
    if (messagingProfileId !== c.messagingProfileId) {
      await this.creds.saveCreds(orgId, { fromNumber: phoneNumber, messagingProfileId });
      return { phone_number: phoneNumber, routedTo: texml ? 'assistant' : c.connectionId ? 'connection' : 'none', textingWarning };
    }
    await this.creds.saveCreds(orgId, { fromNumber: phoneNumber });
    return { phone_number: phoneNumber, routedTo: texml ? 'assistant' : c.connectionId ? 'connection' : 'none', textingWarning };
  }

  async unassignNumber(orgId: string, phoneNumber: string) {
    const c = await this.requireCreds(orgId);
    const id = await this.findNumberId(c.apiKey, phoneNumber);
    if (id) await telnyx(c.apiKey, `/phone_numbers/${id}`, { method: 'PATCH', body: JSON.stringify({ connection_id: null }) }).catch(() => undefined);
    if (c.fromNumber === normalizePhone(phoneNumber)) await this.creds.saveCreds(orgId, { fromNumber: '' });
    return { phone_number: phoneNumber };
  }

  private async assistantTexmlAppId(c: TelnyxCreds): Promise<string | null> {
    if (!c.assistantId) return null;
    const res = await telnyx<any>(c.apiKey, `/ai/assistants/${c.assistantId}`).catch(() => null);
    return (res?.data ?? res)?.telephony_settings?.default_texml_app_id ?? null;
  }

  private async findNumberId(apiKey: string, phoneNumber: string): Promise<string | null> {
    const res = await telnyx<{ data?: { id?: string }[] }>(apiKey, `/phone_numbers?filter[phone_number]=${encodeURIComponent(phoneNumber)}`).catch(() => null);
    return res?.data?.[0]?.id ?? null;
  }
}
