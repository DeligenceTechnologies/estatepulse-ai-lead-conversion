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
  @IsArray()
  @ArrayMinSize(1, { message: 'A sequence needs at least one step' })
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
  @ValidateIf((b: EnrollLeadsDto) => !b.filter)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsUUID('all', { each: true })
  leadIds?: string[];

  @ValidateIf((b: EnrollLeadsDto) => !b.leadIds)
  @ValidateNested()
  @Type(() => LeadFilterDto)
  filter?: LeadFilterDto;

  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}
