import { LeadTemperature } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsDate, IsEnum, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';

export const CALL_OUTCOMES = ['ANSWERED', 'NO_ANSWER', 'QUALIFIED', 'APPOINTMENT_BOOKED', 'HUMAN_HANDOFF', 'NOT_INTERESTED', 'FAILED', 'IN_PROGRESS'] as const;

/** Rows per page when a page is asked for without a limit. */
export const HISTORY_PAGE_SIZE = 50;

export class CallFiltersQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  /**
   * Asks for one page: the answer is then { data, meta, summary } instead of a bare list, with the
   * totals over every call the filters match.
   */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @IsUUID()
  agentId?: string;

  @IsOptional()
  @IsIn(CALL_OUTCOMES)
  outcome?: (typeof CALL_OUTCOMES)[number];

  @IsOptional()
  @IsEnum(LeadTemperature)
  temperature?: LeadTemperature;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  from?: Date;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  to?: Date;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @IsUUID()
  leadId?: string;
}

export class ConversationsQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  /** Asks for one page: the answer is then { data, meta } instead of a bare list. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  /** The lead's name or number, any part of it. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @IsUUID()
  leadId?: string;
}

export class LeadMessagesQuery {
  @IsUUID()
  leadId!: string;
}
