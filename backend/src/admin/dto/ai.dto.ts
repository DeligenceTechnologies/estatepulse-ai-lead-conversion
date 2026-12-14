import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { AI_EFFORTS, AI_PROVIDERS } from '@/assistant/platform/ai-platform.service';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** Model ids as providers write them: "claude-opus-5-5", "gpt-4.1-mini", "ft:gpt-4o:org:x". */
export const MODEL_ID = /^[a-z0-9][a-z0-9._:-]{1,63}$/i;
/** US dollars per million tokens. */
const MAX_PRICE_USD = 10_000;
/** A monthly allowance in US dollars. */
export const MAX_BUDGET_USD = 100_000;

const Price = () => (target: object, key: string) => {
  IsNumber({ maxDecimalPlaces: 4, allowNaN: false, allowInfinity: false })(target, key);
  Min(0)(target, key);
  Max(MAX_PRICE_USD)(target, key);
};

export class UpdateAiSettingsDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsIn(AI_PROVIDERS)
  provider?: 'claude' | 'openai';

  @IsOptional()
  @IsString()
  @Matches(MODEL_ID)
  @Transform(trim)
  claudeModel?: string;

  @IsOptional()
  @IsString()
  @Matches(MODEL_ID)
  @Transform(trim)
  openaiModel?: string;

  @IsOptional()
  @IsIn(AI_EFFORTS)
  effort?: 'low' | 'medium' | 'high';

  /** Each office's monthly allowance while billing is not enforced; null = the highest plan's. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_BUDGET_USD)
  defaultBudgetUsd?: number | null;
}

export class CheckAiModelDto {
  @IsIn(AI_PROVIDERS)
  provider!: 'claude' | 'openai';

  @IsString()
  @Matches(MODEL_ID)
  @Transform(trim)
  model!: string;
}

export class CreateAiPriceDto {
  @IsIn(AI_PROVIDERS)
  provider!: 'claude' | 'openai';

  @IsString()
  @Matches(MODEL_ID)
  @Transform(trim)
  model!: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  @Transform(trim)
  label?: string | null;

  @Price()
  inputUsd!: number;

  @Price()
  outputUsd!: number;

  @IsOptional()
  @Price()
  cacheReadUsd?: number;

  @IsOptional()
  @Price()
  cacheWriteUsd?: number;

  @IsOptional()
  @Price()
  cacheWrite1hUsd?: number;

  /** Both or neither: above this many prompt tokens a request costs longPromptMultiplier times as much. */
  @IsOptional()
  @IsInt()
  @Min(1_000)
  @Max(10_000_000)
  longPromptTokens?: number | null;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(1)
  @Max(100)
  longPromptMultiplier?: number | null;
}

export class UpdateAiPriceDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  @Transform(trim)
  label?: string | null;

  @IsOptional()
  @Price()
  inputUsd?: number;

  @IsOptional()
  @Price()
  outputUsd?: number;

  @IsOptional()
  @Price()
  cacheReadUsd?: number;

  @IsOptional()
  @Price()
  cacheWriteUsd?: number;

  @IsOptional()
  @Price()
  cacheWrite1hUsd?: number;

  @IsOptional()
  @IsInt()
  @Min(1_000)
  @Max(10_000_000)
  longPromptTokens?: number | null;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(1)
  @Max(100)
  longPromptMultiplier?: number | null;
}

export class SetOrgAiBudgetDto {
  /** The office's monthly allowance in US dollars, in place of the plan's; null = back to the plan's. 0 stops the assistant for the office. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_BUDGET_USD)
  monthlyBudgetUsd!: number | null;
}
