import { LeadTemperature, SequenceStatus, SequenceTrigger } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { CLOSE_OUT_HOURS, STEP_VOICEMAILS, type StepVoicemail } from '../journey';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const unique = ({ value }: { value: unknown }) => (Array.isArray(value) ? [...new Set(value)] : value);

/** When a strategy or sequence step runs; both set means both must hold. */
export class StepConditionsDto {
  @IsOptional()
  @IsBoolean()
  lastCallMissed?: boolean;

  @IsOptional()
  @IsBoolean()
  noReply?: boolean;
}

export class SequenceStepDto {
  /** The step's id as the server gave it; left out on a new step, which gets one. */
  @IsOptional()
  @IsUUID()
  id?: string;

  @IsIn(['sms', 'voice'])
  actionType!: 'sms' | 'voice';

  /** The wait before this step, from the step before (the first: from joining). 0 is right away. */
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(525_600)
  delayMinutes!: number;

  @ValidateIf((s: SequenceStepDto) => s.actionType === 'sms')
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'An SMS step needs a message' })
  @MaxLength(1600)
  messageTemplate?: string | null;

  /** A call step: why the AI is calling, optional (the AI's own prompt covers every call). */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(2000)
  voicePrompt?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10)
  maxAttempts?: number;

  @IsOptional()
  @ValidateNested()
  @Type(() => StepConditionsDto)
  onlyIf?: StepConditionsDto;

  /** A call step only: the organization's voicemail setting, always leave the message, or never. */
  @IsOptional()
  @IsIn(STEP_VOICEMAILS)
  voicemail?: StepVoicemail;
}

export class ReplaceStepsDto {
  /** Empty only while the sequence is not live (a draft being built): a live one needs a step (FollowupService). */
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => SequenceStepDto)
  steps!: SequenceStepDto[];
}

export class CreateSequenceDto extends ReplaceStepsDto {
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name!: string;

  /** Made from the name when left out, unique in the organization. */
  @IsOptional()
  @Transform(trim)
  @Matches(/^[A-Z][A-Z0-9_]{1,49}$/, { message: 'Code must be UPPER_SNAKE_CASE' })
  code?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(2000)
  description?: string;

  @IsOptional()
  @IsEnum(SequenceStatus)
  status?: SequenceStatus;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @Transform(unique)
  @IsEnum(SequenceTrigger, { each: true })
  enrollTriggers?: SequenceTrigger[];

  /** Hours a lead has to answer after the last step before the sequence closes out. */
  @IsOptional()
  @IsInt()
  @Min(CLOSE_OUT_HOURS.min)
  @Max(CLOSE_OUT_HOURS.max)
  closeOutHours?: number;

  /** At close-out, a lead who stayed silent is marked unresponsive; false leaves it in follow-up. */
  @IsOptional()
  @IsBoolean()
  closeOutUnresponsive?: boolean;
}

export class UpdateSequenceDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @IsOptional()
  @IsEnum(SequenceStatus)
  status?: SequenceStatus;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @Transform(unique)
  @IsEnum(SequenceTrigger, { each: true })
  enrollTriggers?: SequenceTrigger[];

  @IsOptional()
  @IsInt()
  @Min(CLOSE_OUT_HOURS.min)
  @Max(CLOSE_OUT_HOURS.max)
  closeOutHours?: number;

  @IsOptional()
  @IsBoolean()
  closeOutUnresponsive?: boolean;

  /**
   * Lead categories to move here from the other live sequences that hold them, in the same
   * transaction ("Move it here"). Only the ones this sequence ends up with are moved.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @Transform(unique)
  @IsEnum(SequenceTrigger, { each: true })
  takeTriggers?: SequenceTrigger[];
}

/** GET /v1/sequences/matching: which leads are in each category now. */
export class MatchingLeadsQueryDto {
  /** Comma separated: the categories to give a total for, each lead once. */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? [...new Set(value.split(',').map((v) => v.trim()).filter(Boolean))] : value,
  )
  @IsArray()
  @ArrayMaxSize(9)
  @IsEnum(SequenceTrigger, { each: true })
  triggers?: SequenceTrigger[];

  /** Leads this sequence already had (in any state) are not counted again. */
  @IsOptional()
  @IsUUID()
  sequenceId?: string;

  /** Also name the leads behind `total` (the first ones, up to the cap), for the launch dialog's list. */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  withLeads?: boolean;
}

export class LeadFilterDto {
  @IsOptional()
  @IsEnum(LeadTemperature)
  temperature?: LeadTemperature;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  status?: string;

  @IsOptional()
  @IsUUID()
  sourceId?: string;

  @IsOptional()
  @IsDateString()
  createdFrom?: string;

  @IsOptional()
  @IsDateString()
  createdTo?: string;

  @IsOptional()
  @IsBoolean()
  noReply?: boolean;

  @IsOptional()
  @IsBoolean()
  neverContacted?: boolean;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  q?: string;
}

export class EnrollLeadsDto {
  @ValidateIf((b: EnrollLeadsDto) => !b.filter && !b.matching)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsUUID('all', { each: true })
  leadIds?: string[];

  @ValidateIf((b: EnrollLeadsDto) => !b.leadIds && !b.matching)
  @ValidateNested()
  @Type(() => LeadFilterDto)
  filter?: LeadFilterDto;

  /** Every lead that matches the sequence's categories now (as GET /matching counts them), instead of ids or a filter. */
  @IsOptional()
  @IsBoolean()
  matching?: boolean;

  /**
   * With `matching`: the leads the person saw and left ticked in the launch dialog. Only these start,
   * and only if they still match, so nobody the person did not see on the list is contacted.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('all', { each: true })
  onlyLeadIds?: string[];

  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}
