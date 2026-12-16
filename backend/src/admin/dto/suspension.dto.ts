import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export const SUSPENSION_REASONS = ['non_payment', 'terms_violation', 'spam_abuse', 'security', 'customer_request', 'other'] as const;
export type SuspensionReasonCode = (typeof SUSPENSION_REASONS)[number];

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** Suspending an organization or a member from the admin console. */
export class SuspendAccountDto {
  @IsIn(SUSPENSION_REASONS, { message: 'Pick a reason' })
  reason!: SuspensionReasonCode;

  /** Shown to the customer in the email, as written. */
  @Transform(trim)
  @IsString()
  @MinLength(10, { message: 'Write at least 10 characters for the customer' })
  @MaxLength(1000, { message: 'Keep the message under 1000 characters' })
  message!: string;

  /** Email the people affected. Default true. */
  @IsOptional()
  @IsBoolean()
  notify?: boolean;
}

/** Lifting a suspension. */
export class ReactivateAccountDto {
  /** Staff's own note; never sent to the customer. */
  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'Keep the note under 1000 characters' })
  note?: string;

  /** Email the people affected. Default true. */
  @IsOptional()
  @IsBoolean()
  notify?: boolean;
}
