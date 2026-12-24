import parsePhoneNumberFromString from 'libphonenumber-js';
import { AppError } from '@/common/errors/app-error';

/**
 * What a person may type for a lead, checked the same way wherever they type it: the lead form, an
 * edit, and Ask RealtyVA's approval card (which must refuse before it asks for a yes, not after).
 */

/**
 * The phone as we dial it (E.164). No country is assumed from the digits: the same ten digits are a
 * valid number in dozens of countries, so the person is asked for the code.
 */
export function dialablePhone(phone: string): string {
  const parsed = parsePhoneNumberFromString(phone);
  if (!parsed?.isValid()) {
    throw new AppError('VALIDATION_ERROR', `"${phone}" is not a phone number we can dial. Start with the country code, e.g. +1 512 555 0100.`);
  }
  return parsed.number;
}

export function assertBudgetOrder(min: number | null | undefined, max: number | null | undefined): void {
  if (min != null && max != null && min > max) throw new AppError('VALIDATION_ERROR', 'Budget min cannot be more than budget max.');
}

export function assertReachable(phone: string | null | undefined, email: string | null | undefined): void {
  if (!phone && !email) throw new AppError('VALIDATION_ERROR', 'A lead needs a phone number or an email address.');
}
