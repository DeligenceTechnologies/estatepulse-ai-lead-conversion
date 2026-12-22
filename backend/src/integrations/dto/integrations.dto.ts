import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { IntegrationConnectionStatus } from '@prisma/client';
import { OutreachChoiceDto } from '@/outreach/outreach.dto';

/** Nango provider names and integration keys: lowercase slugs, digits, dashes, underscores, dots. */
export const PROVIDER_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/;

export class ListProvidersQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  search?: string;

  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9-]{1,50}$/)
  category?: string;

  @IsOptional()
  @IsIn(['all', 'connected', 'not_connected', 'supported'])
  status?: 'all' | 'connected' | 'not_connected' | 'supported';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit: number = 60;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10_000)
  offset: number = 0;
}

export class ListConnectionsQueryDto {
  @IsOptional()
  @IsString()
  @Matches(PROVIDER_ID)
  provider?: string;

  @IsOptional()
  @IsIn(Object.values(IntegrationConnectionStatus))
  status?: IntegrationConnectionStatus;

  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  includeDisconnected?: boolean;
}

/** What the browser reports after Nango's Connect UI: verified against Nango before anything is stored. */
export class ConfirmConnectionDto {
  @IsString()
  @Matches(PROVIDER_ID)
  providerConfigKey!: string;

  @IsString()
  @Matches(/^[A-Za-z0-9._:@-]{1,255}$/)
  connectionId!: string;
}

export class UpdateSettingsDto {
  /** Provider-specific; the adapter validates every field against the provider before it is stored. */
  @IsObject()
  settings!: Record<string, unknown>;
}

export class ListResourcesQueryDto {
  @IsString()
  @Matches(/^[a-z_]{1,30}$/)
  kind!: string;

  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9._-]{1,100}$/)
  parentId?: string;
}

export class ListRunsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
}

/** PUT /integrations/primary-sync: make an account the primary app, or change its fields. */
export class ChoosePrimarySyncDto {
  @IsString()
  @Matches(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
  connectionId!: string;

  /** What the owner picked first (an Airtable base id); checked live against the provider. */
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9._-]{1,100}$/)
  optionId?: string | null;

  /** Lead fields to copy; required fields are always added. Absent or null = every field. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(60)
  @IsString({ each: true })
  @Matches(/^[A-Za-z]{1,40}$/, { each: true })
  keys?: string[] | null;

  /** The owner ticked "I understand my lead data will be written to this app". Refused unless true. */
  @IsBoolean()
  confirm!: boolean;
}

/** The owner's calling choices for one connected app (call-plan.ts). Either or both. */
export class UpdateCallPlanDto {
  /** List apps only: contacts added after the first import are called as they arrive, wait for approval, or are saved without calling. */
  @IsOptional()
  @IsIn(['call', 'review', 'save'])
  later?: 'call' | 'review' | 'save';

  /** The leads from this app that wait only for the owner's go-ahead: call them now, at a time, or save them without calling. */
  @IsOptional()
  @ValidateNested()
  @Type(() => OutreachChoiceDto)
  launch?: OutreachChoiceDto;
}
