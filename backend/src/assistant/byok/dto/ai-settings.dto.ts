import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { AiKeyMode, AiUsageStatus } from '@prisma/client';
import type { AiProvider } from '../../platform/ai-keys';
import { MODEL_ID } from '../ai-connection.service';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const PROVIDERS: AiProvider[] = ['claude', 'openai'];

/** Saving (or replacing) the organization's own key. The key is checked with the provider before it is stored. */
export class SaveApiKeyDto {
  @IsIn(PROVIDERS)
  provider!: AiProvider;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MinLength(20)
  @MaxLength(400)
  @Matches(/^\S+$/, { message: 'apiKey must not contain spaces' })
  apiKey!: string;

  /** Null or absent = the platform's model for the provider. */
  @Transform(trim)
  @ValidateIf((o: SaveApiKeyDto) => o.model !== null && o.model !== undefined && o.model !== '')
  @IsString()
  @Matches(MODEL_ID, { message: 'model is not a valid model id' })
  model?: string | null;

  /** Switch the organization to this key straight away. */
  @IsOptional()
  @IsBoolean()
  activate?: boolean;
}

export class SetUsageModeDto {
  @IsIn([AiKeyMode.APP_KEY, AiKeyMode.PERSONAL_KEY])
  mode!: AiKeyMode;
}

export class SetModelDto {
  @Transform(trim)
  @ValidateIf((o: SetModelDto) => o.model !== null && o.model !== '')
  @IsString()
  @Matches(MODEL_ID, { message: 'model is not a valid model id' })
  model!: string | null;
}

export class UsageQueryDto {
  /** me (default): the user's own requests. organization: everyone's, for those who may view the organization. */
  @IsOptional()
  @IsIn(['me', 'organization'])
  scope?: 'me' | 'organization';

  /** One member's requests instead (scope is then ignored). Anyone but the caller needs ai_usage.view_all. */
  @IsOptional()
  @IsUUID()
  userId?: string;

  /** ISO date-time; default 30 days before `to`. */
  @IsOptional()
  @IsDateString()
  from?: string;

  /** ISO date-time, exclusive; default now. */
  @IsOptional()
  @IsDateString()
  to?: string;

  /** IANA time zone for the daily totals, e.g. America/New_York. Default UTC. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  tz?: string;
}

export class UsageHistoryQueryDto extends UsageQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(100)
  pageSize?: number;

  @IsOptional()
  @IsIn([AiKeyMode.APP_KEY, AiKeyMode.PERSONAL_KEY])
  mode?: AiKeyMode;

  @IsOptional()
  @IsIn([AiUsageStatus.SUCCESS, AiUsageStatus.FAILED])
  status?: AiUsageStatus;
}
