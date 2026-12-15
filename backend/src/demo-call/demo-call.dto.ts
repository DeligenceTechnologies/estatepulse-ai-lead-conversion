import { Transform } from 'class-transformer';
import { IsEmail, IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/**
 * A name as people write it: letters (any script), marks, spaces, apostrophes, hyphens and dots, at
 * most 40 characters. The AI says the first name aloud, so it can never carry a message of its own
 * (the service checks it again with safeName, as for real leads).
 */
const NAME = /^[\p{L}\p{M}][\p{L}\p{M}'’ .-]*$/u;

/** A company name: letters and numbers, with the marks company names use (& ' . , / -). */
const COMPANY = /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}&'’ .,/-]*$/u;

/** The homepage "Call me now" form. */
export class DemoCallDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'Enter your first name' })
  @MaxLength(40, { message: 'Enter just your first name' })
  @Matches(NAME, { message: 'Enter just your first name, in letters' })
  firstName!: string;

  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(40, { message: 'Enter just your last name' })
  @Matches(NAME, { message: 'Enter just your last name, in letters' })
  lastName?: string;

  /**
   * The visitor's company. The AI calls "on behalf of" it, so it is said aloud: the service checks it
   * again (demoCompany) before it is used. Empty means RealtyVA.
   */
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() || undefined : value))
  @IsOptional()
  @IsString()
  @MaxLength(40, { message: 'Enter just your company’s name, up to 40 characters' })
  @Matches(COMPANY, { message: 'Enter just your company’s name, in letters and numbers' })
  company?: string;

  /**
   * The scenario the visitor picked (a demo_scenarios slug, from GET /demo-call/scenarios). Empty
   * means the form's default; one that is unknown or disabled is refused by the service.
   */
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() || undefined : value))
  @IsOptional()
  @IsString()
  @MaxLength(60)
  @Matches(/^[a-z0-9][a-z0-9-]*$/, { message: 'Pick a demo scenario' })
  scenario?: string;

  /** With the country code: "+1 555 012 3456". */
  @Transform(trim)
  @IsString()
  @Matches(/^\+[\d\s().-]{8,24}$/, { message: 'Enter your number with its country code, e.g. +1 555 012 3456' })
  phone!: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() || undefined : value))
  @IsOptional()
  @IsEmail({}, { message: 'Enter a valid email, or leave it empty' })
  @MaxLength(255)
  email?: string;

  /** Hidden from people; a bot that fills every field fills this one too. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  website?: string;

  /** Cloudflare Turnstile's token from the form. Required when TURNSTILE_SECRET_KEY is set (always in production). */
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  captchaToken?: string;
}
