import { Transform } from 'class-transformer';
import { registerDecorator, type ValidationArguments, type ValidationOptions } from 'class-validator';
import { businessNameProblem, emailProblem, nameProblem, phoneE164, phoneProblem } from './contact-rules';

/**
 * DTO decorators for the shared contact rules (./contact-rules). Each one only judges a string:
 * pair it with @IsString, and with @IsNotEmpty or @IsOptional for whether the field is required.
 * The message is the rule's own, written for the person filling in the form.
 */
function rule(name: string, problem: (value: string) => string | null, options?: ValidationOptions): PropertyDecorator {
  return (target, propertyName) => {
    registerDecorator({
      name,
      target: target.constructor,
      propertyName: propertyName as string,
      options,
      validator: {
        validate: (value: unknown) => typeof value !== 'string' || problem(value) === null,
        defaultMessage: (args?: ValidationArguments) => (typeof args?.value === 'string' && problem(args.value)) || `${name} failed`,
      },
    });
  };
}

/** A person's first or last name: letters, spaces, hyphens, apostrophes and dots; never digits. */
export const IsPersonName = (label: string, options?: ValidationOptions) => rule('isPersonName', (v) => nameProblem(v, label), options);

/** A business name with at least one letter. */
export const IsBusinessName = (label: string, options?: ValidationOptions) => rule('isBusinessName', (v) => businessNameProblem(v, label), options);

/** A deliverable-looking address: right shape, no placeholder domain; accounts also refuse throwaway inboxes. */
export const IsEmailAddress = ({ allowDisposable = true }: { allowDisposable?: boolean } = {}, options?: ValidationOptions) =>
  rule('isEmailAddress', (v) => emailProblem(v, { allowDisposable }), options);

/** A phone number with its country code, valid for that country. */
export const IsPhoneWithCountryCode = (label = 'Phone number', options?: ValidationOptions) =>
  rule('isPhoneWithCountryCode', (v) => phoneProblem(v, label), options);

/**
 * Trims a phone number and stores a valid one as E.164 ("+1 (416) 555-0123" → "+14165550123"), so
 * the same number is never kept in two spellings. An invalid one is left for the validator to name.
 * `empty`: what a blank value becomes (left as '' by default).
 */
export const ToE164 = (options: { empty?: '' | null | undefined } = {}) =>
  Transform(({ value }: { value: unknown }) => {
    if (typeof value !== 'string') return value;
    const text = value.trim();
    if (!text) return 'empty' in options ? options.empty : '';
    return phoneE164(text) ?? text;
  });
