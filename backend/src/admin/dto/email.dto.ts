import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsEmail, IsIn, IsOptional, IsString, IsUrl, MaxLength, ValidateNested } from 'class-validator';

export const EMAIL_STYLES = ['branded', 'plain'] as const;
/** At most this many addresses in To, Cc and Bcc together (SES allows 50 a message). */
export const MAX_RECIPIENTS = 50;

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
/** A list of addresses, trimmed, lower-cased and without repeats. */
const addresses = ({ value }: { value: unknown }) =>
  Array.isArray(value)
    ? [
        ...new Set(
          value
            .filter((v): v is string => typeof v === 'string')
            .map((v) => v.trim().toLowerCase())
            .filter(Boolean),
        ),
      ]
    : value;

export class EmailButtonDto {
  @Transform(trim)
  @IsString()
  @MaxLength(40, { message: 'Keep the button text under 40 characters' })
  label!: string;

  @Transform(trim)
  @IsUrl({ protocols: ['https'], require_protocol: true }, { message: 'The button link must start with https://' })
  @MaxLength(2000)
  url!: string;
}

/** The parts of an email that shape how it looks: enough for a preview. */
export class EmailContentDto {
  @Transform(trim)
  @IsString()
  @MaxLength(200, { message: 'Keep the subject under 200 characters' })
  subject!: string;

  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(150, { message: 'Keep the heading under 150 characters' })
  heading?: string;

  @IsString()
  @MaxLength(20_000, { message: 'Keep the message under 20,000 characters' })
  body!: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => EmailButtonDto)
  button?: EmailButtonDto | null;

  @IsIn(EMAIL_STYLES)
  style!: (typeof EMAIL_STYLES)[number];
}

/** An email RealtyVA staff send by hand through SES. */
export class SendEmailDto extends EmailContentDto {
  @Transform(addresses)
  @IsArray()
  @ArrayMinSize(1, { message: 'Add at least one recipient' })
  @ArrayMaxSize(MAX_RECIPIENTS)
  @IsEmail({}, { each: true, message: 'One of the To addresses is not a valid email' })
  to!: string[];

  @Transform(addresses)
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_RECIPIENTS)
  @IsEmail({}, { each: true, message: 'One of the Cc addresses is not a valid email' })
  cc?: string[];

  @Transform(addresses)
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_RECIPIENTS)
  @IsEmail({}, { each: true, message: 'One of the Bcc addresses is not a valid email' })
  bcc?: string[];

  @Transform(trim)
  @IsOptional()
  @IsEmail({}, { message: 'The reply-to address is not a valid email' })
  replyTo?: string;

  /** Each To address gets its own copy, so no one sees the others. Cc and Bcc are not allowed with it. */
  @IsOptional()
  @IsBoolean()
  separate?: boolean;
}

export const EMAIL_TONES = ['professional', 'friendly', 'short'] as const;

/** Asking the Virtual Assistant to write (or rewrite) an email. Staff read it and send it themselves. */
export class WriteEmailDto {
  @Transform(trim)
  @IsString()
  @MaxLength(3000, { message: 'Keep the instructions under 3000 characters' })
  instructions!: string;

  @IsIn(EMAIL_TONES)
  tone!: (typeof EMAIL_TONES)[number];

  /** The draft so far, to improve instead of starting over. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  subject?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20_000)
  body?: string;

  /** Who it goes to, so it can greet them. */
  @Transform(addresses)
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_RECIPIENTS)
  @IsEmail({}, { each: true })
  to?: string[];
}
