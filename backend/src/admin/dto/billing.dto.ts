import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { Feature } from '@/billing/billing-plans';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** A price in cents: at most $100,000. */
const MAX_CENTS = 10_000_000;
/** Credits in tenths: at most 10 million credits. */
const MAX_TENTHS = 100_000_000;

/** One plan of billing_plans. Money is whole cents and credits are whole tenths of a credit, so nothing is rounded on the way. */
export class UpdateBillingPlanDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  @Transform(trim)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  @Transform(trim)
  description?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_CENTS)
  priceCents?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10_000)
  usersIncluded?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_TENTHS)
  creditsTenths?: number;

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(50)
  @IsIn(Object.values(Feature), { each: true })
  features?: Feature[];

  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @IsOptional()
  @IsBoolean()
  recommended?: boolean;
}

export class CreateCreditPackDto {
  @IsInt()
  @Min(1)
  @Max(MAX_TENTHS)
  creditsTenths!: number;

  @IsInt()
  @Min(1)
  @Max(MAX_CENTS)
  priceCents!: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(120)
  validMonths?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  sortOrder?: number;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class UpdateCreditPackDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_TENTHS)
  creditsTenths?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_CENTS)
  priceCents?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(120)
  validMonths?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  sortOrder?: number;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class UpdateBillingSettingsDto {
  /** What one credit pays for, US dollars x 1,000,000 (25000 = $0.025). */
  @IsOptional()
  @IsInt()
  @Min(100)
  @Max(100_000_000)
  creditValueMicros?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  roundingStepTenths?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_CENTS)
  extraUserPriceCents?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_TENTHS)
  extraUserCreditsTenths?: number;

  /** Percent of the month's plan credits left at which owners are reminded: up to 5 levels from 1 to 99. */
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(5)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(99, { each: true })
  reminderLevels?: number[];

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(99)
  assistantPausePercent?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(365)
  trialDays?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  trialUsers?: number;

  /** Off: credits are measured and deducted, and nothing is blocked. On: AI on RealtyVA's key pauses when credits run out. */
  @IsOptional()
  @IsBoolean()
  creditsEnforced?: boolean;
}

export class GrantCreditsDto {
  @IsInt()
  @Min(1)
  @Max(MAX_TENTHS)
  creditsTenths!: number;

  /** How long the credits last. */
  @IsInt()
  @Min(1)
  @Max(730)
  validDays!: number;

  @IsString()
  @MinLength(3)
  @MaxLength(300)
  @Transform(trim)
  reason!: string;

  /** Made by the console for each press of the button, so a double click or a retry grants once. */
  @IsUUID()
  requestId!: string;
}

export class RemoveCreditsDto {
  /** The lot to take from; credits leave the lot they were granted in. */
  @IsUUID()
  lotId!: string;

  @IsInt()
  @Min(1)
  @Max(MAX_TENTHS)
  creditsTenths!: number;

  @IsString()
  @MinLength(3)
  @MaxLength(300)
  @Transform(trim)
  reason!: string;

  @IsUUID()
  requestId!: string;

  /** refund: the customer got their money back. adjustment: a correction. */
  @IsIn(['refund', 'adjustment'])
  kind!: 'refund' | 'adjustment';
}

export class MarginQueryDto {
  @IsOptional()
  @Matches(/^(7|30|90)$/)
  days?: string;
}
