import { BadRequestException } from '@nestjs/common';
import { phoneE164 } from '@/common/validation/contact-rules';
import { cleanServiceAreas } from '@/transfer/live-transfer';

/** Every member has a phone that can be dialed: its country code, and valid for that country. */
export function assertMemberPhone(phone: string | null | undefined): void {
  if (!phoneE164(phone ?? '')) {
    throw new BadRequestException('Add a phone number with its country code (e.g. +1 512 555 0100).');
  }
}

/** Every member covers at least one ZIP code or city. */
export function assertMemberAreas(areas: readonly string[] | null | undefined): void {
  if (!cleanServiceAreas(areas ?? []).length) {
    throw new BadRequestException('Add at least one area (ZIP code or city) they cover.');
  }
}
