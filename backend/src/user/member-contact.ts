import { BadRequestException } from '@nestjs/common';
import { phoneE164 } from '@/common/validation/contact-rules';
import { cleanServiceAreas } from '@/transfer/live-transfer';

/** Every member has a phone that can be dialed: its country code, and valid for that country. */
export function assertMemberPhone(phone: string | null | undefined): void {
  if (!phoneE164(phone ?? '')) {
    throw new BadRequestException('Add a phone number with its country code (e.g. +1 512 555 0100).');
  }
}

/**
 * A member's phone as it is stored: E.164 ("+15125550100") when it can be read, so one number typed
 * two ways ("+1 512-555-0100") is the same value and the (organization, phone) unique index sees it.
 * Empty means no phone.
 */
export function storedPhone(phone: string | null | undefined): string | null {
  const text = (phone ?? '').trim();
  if (!text) return null;
  return phoneE164(text) ?? text;
}

/** Every member covers at least one ZIP code or city. */
export function assertMemberAreas(areas: readonly string[] | null | undefined): void {
  if (!cleanServiceAreas(areas ?? []).length) {
    throw new BadRequestException('Add at least one area (ZIP code or city) they cover.');
  }
}
