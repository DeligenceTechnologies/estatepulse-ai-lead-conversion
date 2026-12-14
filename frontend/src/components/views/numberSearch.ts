import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { defaultPhoneCountry } from '../../lib/validation';

/** The countries a number can be bought in from here. Telnyx searches one country at a time. */
export const NUMBER_COUNTRIES = [
  { code: 'US', name: 'United States', example: '512' },
  { code: 'CA', name: 'Canada', example: '416' },
] as const;

export type NumberCountry = (typeof NUMBER_COUNTRIES)[number]['code'];

const isNumberCountry = (code: string | undefined | null): code is NumberCountry =>
  NUMBER_COUNTRIES.some((c) => c.code === code);

/**
 * The country a number search starts in: the office's current number's (a 416
 * number means Canada), else this device's when it is one we offer, else the
 * United States. The owner can always pick the other.
 */
export function startingNumberCountry(fromNumber?: string | null, device: string = defaultPhoneCountry()): NumberCountry {
  const current = fromNumber ? parsePhoneNumberFromString(fromNumber)?.country : undefined;
  if (isNumberCountry(current)) return current;
  return isNumberCountry(device) ? device : 'US';
}
