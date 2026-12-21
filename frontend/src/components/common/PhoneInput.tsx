import React, { useEffect, useMemo, useRef, useState } from 'react';
import { getExampleNumber, parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js';
import examples from 'libphonenumber-js/mobile/examples';
import { RichSelect, type RichOption } from '../integrations/RichSelect';
import { CALLING_CODES, PHONE_COUNTRIES } from '../../utils/phoneCountries';
import { countryForCallingCode, defaultPhoneCountry } from '../../lib/validation';

/** Every country, "India (+91)" in the list and "IN +91" in the closed box. */
const OPTIONS: RichOption[] = PHONE_COUNTRIES.map((c) => ({ value: c.code, label: c.label, short: `${c.code} +${CALLING_CODES[c.code]}` }));

/** "+919876543210" → India and "9876543210". A number without a + stays as it was, on the given country. */
export function splitPhone(value: string, fallback: CountryCode): { country: CountryCode; national: string } {
  const text = value.trim();
  if (!text.startsWith('+')) return { country: fallback, national: text };
  const parsed = parsePhoneNumberFromString(text);
  if (parsed) {
    return { country: parsed.country ?? countryForCallingCode(parsed.countryCallingCode) ?? fallback, national: parsed.nationalNumber };
  }
  const digits = text.slice(1).replace(/\D/g, '');
  for (const length of [3, 2, 1]) {
    const country = countryForCallingCode(digits.slice(0, length));
    if (country) return { country, national: digits.slice(length) };
  }
  return { country: fallback, national: text };
}

/**
 * The number with its country code, in E.164 when it can be read ("+919876543210"): what the
 * form sends. A trunk 0 typed out of habit ("098765…") is dropped. Text that is not a number is
 * passed on as typed, for the form's check to name the problem.
 */
export function joinPhone(country: CountryCode, national: string): string {
  const text = national.trim();
  if (!text) return '';
  if (text.startsWith('+')) return text;
  if (!/\d/.test(text) || /[^\d\s().-]/.test(text)) return `+${CALLING_CODES[country]} ${text}`;
  return parsePhoneNumberFromString(text, country)?.number ?? `+${CALLING_CODES[country]}${text.replace(/\D/g, '')}`;
}

interface PhoneInputProps {
  id?: string;
  name?: string;
  /** The number with its country code. A stored number without one is shown as it is, on the starting country. */
  value: string;
  /** Called as the person types or picks a country, with the full number ('' when empty). */
  onChange: (value: string) => void;
  onBlur?: () => void;
  disabled?: boolean;
  required?: boolean;
  /** Marks the box as wrong, for screen readers and with a red border. */
  invalid?: boolean;
  /** Id of the visible label. */
  labelledBy?: string;
  inputRef?: React.Ref<HTMLInputElement>;
  autoFocus?: boolean;
  /** Classes of the number box, to match the inputs around it. */
  inputClassName: string;
  /** Height (or vertical padding) and corners of the country box, to match. */
  shape?: string;
  size?: 'md' | 'sm' | 'xs';
  /** Shown in the empty number box; by default an example number of the chosen country. */
  placeholder?: string;
  /** Width of the country box; narrower leaves the number more room. */
  countryClassName?: string;
}

/**
 * A phone number in two parts: the country (with its calling code) and the number. The country
 * starts on the person's own (from the device's time zone) and a number typed or pasted with its
 * own +code moves the picker to that country, so a number can never be sent without its code.
 */
export const PhoneInput: React.FC<PhoneInputProps> = ({
  id,
  name,
  value,
  onChange,
  onBlur,
  disabled,
  required,
  invalid,
  labelledBy,
  inputRef,
  autoFocus,
  inputClassName,
  shape = 'py-2.5 rounded-lg',
  size = 'md',
  placeholder: placeholderText,
  countryClassName = 'w-[6.75rem]',
}) => {
  const [start] = useState(() => splitPhone(value, defaultPhoneCountry()));
  const [country, setCountry] = useState<CountryCode>(start.country);
  const [national, setNational] = useState(start.national);
  // The last value this field sent: anything else arriving from the form was set from outside.
  const sent = useRef(value);

  useEffect(() => {
    if (value === sent.current) return;
    sent.current = value;
    const next = splitPhone(value, country);
    setCountry(next.country);
    setNational(next.national);
    // Only an outside change should re-split; the country is read, not watched.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const send = (next: string) => {
    sent.current = next;
    onChange(next);
  };

  const type = (text: string) => {
    setNational(text);
    // A full international number is sent as typed and split into country and number on leaving the box.
    send(text.trim().startsWith('+') ? text.trim() : joinPhone(country, text));
  };

  const pickCountry = (code: string) => {
    const next = code as CountryCode;
    setCountry(next);
    if (national.trim() && !national.trim().startsWith('+')) send(joinPhone(next, national));
  };

  const leave = () => {
    if (national.trim().startsWith('+')) {
      const next = splitPhone(national, country);
      setCountry(next.country);
      setNational(next.national);
      send(joinPhone(next.country, next.national) || national.trim());
    }
    onBlur?.();
  };

  // The example in international spacing, without its "+91 ": "81234 56789", never a trunk 0 ("081234…").
  const placeholder = useMemo(() => {
    const example = getExampleNumber(country, examples);
    return example ? example.formatInternational().replace(/^\+\d+\s*/, '') : 'Phone number';
  }, [country]);

  return (
    <div className="flex gap-2">
      <RichSelect
        id={id ? `${id}-country` : undefined}
        labelledBy={labelledBy}
        options={OPTIONS}
        value={country}
        onChange={pickCountry}
        placeholder="Code"
        searchPlaceholder="Search a country or +code"
        disabled={disabled}
        shape={shape}
        size={size}
        className={`${countryClassName} shrink-0`}
      />
      <input
        id={id}
        name={name}
        ref={inputRef}
        type="tel"
        inputMode="tel"
        autoComplete="tel-national"
        autoFocus={autoFocus}
        value={national}
        onChange={(e) => type(e.target.value)}
        onBlur={leave}
        disabled={disabled}
        required={required}
        maxLength={30}
        placeholder={placeholderText ?? placeholder}
        aria-invalid={invalid ? true : undefined}
        className={`${inputClassName} min-w-0 flex-1 ${invalid ? '!border-red-700' : ''}`}
      />
    </div>
  );
};
