import { parsePhoneNumberFromString, getCountries, type CountryCode } from 'libphonenumber-js/max';
import { AppError } from '@/common/errors/app-error';
import type { PrismaService } from '@/common/prisma/prisma.service';

/**
 * Which numbers the AI may call or text. Every call and text goes out on the
 * office's own Telnyx account, and a lead's number can come from anyone who
 * fills in a form or posts to a webhook. Fraud rings use that: they submit
 * numbers they are paid for when called (toll fraud) or texted (SMS pumping),
 * and the office pays. So two rules hold before anything is sent:
 *
 * - never a premium-rate kind of number, or one in no single country
 *   (satellite and international service numbers), whatever the office allows;
 * - only the countries the office contacts (`org_settings.contact_countries`,
 *   US and Canada until it picks its own).
 */

/** Where RealtyVA's offices work: the countries the AI contacts until an office picks its own. */
export const DEFAULT_CONTACT_COUNTRIES: readonly CountryCode[] = ['US', 'CA'];
export const MAX_CONTACT_COUNTRIES = 50;

/** The caller pays extra on these, and they are what fraud rings rent out. */
const PAID_KINDS = new Set(['PREMIUM_RATE', 'SHARED_COST', 'PERSONAL_NUMBER']);
const KNOWN = new Set<string>(getCountries());

const NAMES = new Intl.DisplayNames(['en'], { type: 'region' });
export const countryName = (code: string): string => NAMES.of(code) ?? code;

/** A country libphonenumber has numbers for, upper-cased; null for anything else. */
export function contactCountry(raw: unknown): CountryCode | null {
  const code = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  return KNOWN.has(code) ? (code as CountryCode) : null;
}

/** The office's list, cleaned: known countries only, each once; the default when nothing usable is stored. */
export function contactCountries(raw: readonly string[] | null | undefined): CountryCode[] {
  const list = [...new Set((raw ?? []).map(contactCountry).filter((c): c is CountryCode => c !== null))];
  return list.length ? list : [...DEFAULT_CONTACT_COUNTRIES];
}

/**
 * Why the AI may not call or text a number. `invalid`: nobody can dial it;
 * `premium` and `no_country`: never, it costs the office extra; `country`: the
 * office does not contact that country (yet). The reason is in plain words for
 * the lead's activity, and never holds the number itself, so it can be logged.
 */
export interface Refusal {
  kind: 'invalid' | 'premium' | 'no_country' | 'country';
  reason: string;
}

/** Null when the AI may call or text the number. `allowed` null checks the kind of number only (an agent's own phone). */
export function destinationRefusal(phone: string, allowed: readonly string[] | null): Refusal | null {
  const parsed = parsePhoneNumberFromString(phone ?? '');
  if (!parsed?.isValid()) return { kind: 'invalid', reason: 'This is not a phone number that can be dialed.' };
  const type = parsed.getType();
  if (type && PAID_KINDS.has(type)) {
    return { kind: 'premium', reason: 'This is a premium-rate number: every call or text to it costs extra, so the AI never contacts it.' };
  }
  const country = parsed.country;
  if (!country) {
    return {
      kind: 'no_country',
      reason: `This number (+${parsed.countryCallingCode}) is not in any one country, like a satellite or international service number, so the AI never contacts it.`,
    };
  }
  if (allowed && !allowed.includes(country)) {
    return {
      kind: 'country',
      reason: `This number is in ${countryName(country)}, which is not one of the countries your office contacts. An admin can add it on the AI Call Agent page (Outreach tab, Countries the AI Contacts).`,
    };
  }
  return null;
}

/** The AI was about to call or text a number it may not: nothing went out. */
export class NumberNotAllowedError extends AppError {
  readonly kind: Refusal['kind'];

  constructor(refusal: Refusal, prefix = '') {
    super('VALIDATION_ERROR', `${prefix}${refusal.reason}`);
    this.kind = refusal.kind;
  }

  /** Not a number to keep trying: the lead's number is junk, not merely in a country the office has not added. */
  get junk(): boolean {
    return this.kind !== 'country';
  }
}

/** The countries this organization's AI calls and texts. */
export async function orgContactCountries(prisma: PrismaService, orgId: string): Promise<CountryCode[]> {
  const row = await prisma.organizationSetting.findUnique({ where: { orgId }, select: { contactCountries: true } });
  return contactCountries(row?.contactCountries);
}

/** Why this organization's AI may not call or text this number, or null when it may. */
export async function orgDestinationRefusal(prisma: PrismaService, orgId: string, phone: string): Promise<Refusal | null> {
  return destinationRefusal(phone, await orgContactCountries(prisma, orgId));
}
