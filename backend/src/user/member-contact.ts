import { BadRequestException } from '@nestjs/common';
import { UserSource } from '@prisma/client';
import { phoneE164 } from '@/common/validation/contact-rules';
import { cleanServiceAreas } from '@/transfer/live-transfer';

/** A phone is optional. One that is given can be dialed: its country code, and valid for that country. */
export function assertMemberPhone(phone: string | null | undefined): void {
  if (!(phone ?? '').trim()) return;
  if (!phoneE164(phone ?? '')) {
    throw new BadRequestException('Add a phone number with its country code (e.g. +1 512 555 0100).');
  }
}

export const TRANSFER_NEEDS_PHONE = 'Add a phone number to take live transfers, or turn live transfers off.';

/** A live transfer rings their phone, so nobody takes them without one. */
export function assertTransferPhone(acceptsLiveTransfers: boolean | null | undefined, phone: string | null | undefined): void {
  if (acceptsLiveTransfers && !phoneE164(phone ?? '')) throw new BadRequestException(TRANSFER_NEEDS_PHONE);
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

export const CALENDAR_NAME: Record<UserSource, string> = { web: 'RealtyVA', calendly: 'Calendly', cal: 'Cal.com' };

/** A member made in RealtyVA has hours that are edited here. One brought in from a calendar keeps the calendar's. */
export const hoursEditable = (source: UserSource): boolean => source === UserSource.web;

/** Nobody, the owner included, changes in RealtyVA the working hours of a member who came from a calendar. */
export function assertHoursEditable(source: UserSource): void {
  if (!hoursEditable(source)) {
    throw new BadRequestException(`These working hours come from ${CALENDAR_NAME[source]} and cannot be changed in RealtyVA.`);
  }
}

/** Every member covers at least one ZIP code or city. */
export function assertMemberAreas(areas: readonly string[] | null | undefined): void {
  if (!cleanServiceAreas(areas ?? []).length) {
    throw new BadRequestException('Add at least one area (ZIP code or city) they cover.');
  }
}
