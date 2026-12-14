import { isEmailShape } from '@/common/validation/contact-rules';

/** An address in the shape mail servers accept (the shared rule, common/validation/contact-rules). */
export function isValidEmail(value: string): boolean {
  return isEmailShape(value);
}
