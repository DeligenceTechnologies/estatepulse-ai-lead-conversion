import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { StepConditionsDto } from '@/followup/dto/sequence.dto';
import { IsEmailAddress } from '@/common/validation/decorators';
import { CALL_CONTEXT_MAX_CHARS, STEP_VOICEMAILS, type StepVoicemail } from '@/followup/journey';
import { BODY_MAX_CHARS, MAX_ENTRIES, TITLE_MAX_CHARS } from '../knowledge';
import { BUSINESS_DETAILS_MAX } from '../sms/sms-compliance';
import { CONFIRM_MESSAGE_MAX_CHARS, RETRY_ATTEMPTS_MAX, RETRY_MINUTES_MAX, RETRY_MINUTES_MIN } from '../tools/call-tools';
import { VOICEMAIL_MAX_CHARS } from '../voicemail/voicemail';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class TelnyxCredentialsDto {
  @IsOptional()
  @Transform(trim)
  @Matches(/^KEY/, { message: 'A valid Telnyx API key (starts with "KEY") is required.' })
  @MaxLength(500)
  apiKey?: string;

  /** The account's Ed25519 webhook key as the Telnyx portal shows it: 32 raw bytes, base64. */
  @IsOptional()
  @Transform(trim)
  @Matches(/^[A-Za-z0-9+/]{43}=$/, { message: 'A Telnyx public key is the 44-character value from Telnyx → Account Settings → API Keys → Public Key.' })
  publicKey?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  connectionId?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  messagingProfileId?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(30)
  fromNumber?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  label?: string;
}

/** POST /telnyx/numbers/lookup: a key to verify, or none to use the stored one. */
export class NumbersLookupDto {
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() || undefined : value))
  @IsString()
  @Matches(/^KEY/, { message: 'A valid Telnyx API key (starts with "KEY") is required.' })
  @MaxLength(500)
  apiKey?: string;
}

export class RenameAccountDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'A name is required.' })
  @MaxLength(100)
  label!: string;
}

export class ReconnectDto {
  @IsOptional()
  @IsUUID()
  accountId?: string;
}

export class CreateAssistantDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  model?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  greeting?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20_000)
  instructions?: string;
}

export class AttachAssistantDto {
  @IsString()
  @IsNotEmpty({ message: 'assistantId is required' })
  @MaxLength(200)
  assistantId!: string;
}

export class PhoneNumberDto {
  @Transform(trim)
  @Matches(/^\+?[0-9]{7,15}$/, { message: 'phone_number must be in E.164 format' })
  phone_number!: string;
}

export class StrategyStepAfterDto {
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100_000)
  value!: number;

  @IsIn(['seconds', 'minutes', 'hours', 'days'])
  unit!: 'seconds' | 'minutes' | 'hours' | 'days';
}

export class StrategyStepDto {
  @IsString()
  @MaxLength(50)
  id!: string;

  @ValidateNested()
  @Type(() => StrategyStepAfterDto)
  after!: StrategyStepAfterDto;

  @IsIn(['sms', 'voice'])
  channel!: 'sms' | 'voice';

  @IsOptional()
  @IsString()
  @MaxLength(50)
  action?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  template?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1600)
  message?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => StepConditionsDto)
  onlyIf?: StepConditionsDto;

  /** A call step only: the organization's voicemail setting, always leave the message, or never. */
  @IsOptional()
  @IsIn(STEP_VOICEMAILS)
  voicemail?: StepVoicemail;

  /** A call step only: why the AI is calling, given to it as {{call_context}}. */
  @IsOptional()
  @IsString()
  @MaxLength(CALL_CONTEXT_MAX_CHARS)
  context?: string;
}

export class StrategyDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsObject()
  guardrails?: Record<string, unknown>;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => StrategyStepDto)
  steps?: StrategyStepDto[];
}

export class ThresholdsDto {
  @IsInt()
  @Min(1)
  @Max(100)
  hotThreshold!: number;

  @IsInt()
  @Min(1)
  @Max(100)
  warmThreshold!: number;

  /** The office's points chart, a list of { key?, label, points }; left out, the saved one stays. Each line is checked in the service. */
  @IsOptional()
  @IsArray()
  points?: unknown[];
}

export class TestToolDto {
  @IsOptional()
  @IsObject()
  arguments?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  dynamic_variables?: Record<string, unknown>;
}

export class SetToolsDto {
  @IsArray()
  @ArrayMaxSize(50)
  @IsObject({ each: true })
  tools!: Record<string, unknown>[];
}

export class CallCapacityDto {
  @IsInt()
  @Min(1)
  @Max(500)
  maxConcurrentCalls!: number;
}

export class UpdateVoicemailDto {
  /** Answering-machine detection on every AI call; off saves its per-call charge. */
  @IsOptional()
  @IsBoolean()
  detect?: boolean;

  /** With detection on: leave the message after the beep, or hang up. */
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  /** {{firstName}}, {{brokerage}} and the other lead variables are filled in per call. Empty restores the default. */
  @IsOptional()
  @IsString()
  @MaxLength(VOICEMAIL_MAX_CHARS)
  message?: string;
}

export class UpdateCallToolsDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  /** Minutes before a missed callback is called again. */
  @IsOptional()
  @IsInt()
  @Min(RETRY_MINUTES_MIN)
  @Max(RETRY_MINUTES_MAX)
  retryMinutes?: number;

  /** How many times a missed callback is tried again; 0 hands the lead straight to the no-answer follow-up. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(RETRY_ATTEMPTS_MAX)
  retryAttempts?: number;

  @IsOptional()
  @IsBoolean()
  confirmSms?: boolean;

  /** {{firstName}}, {{callbackTime}} and the other lead variables are filled in. Empty restores the default. */
  @IsOptional()
  @IsString()
  @MaxLength(CONFIRM_MESSAGE_MAX_CHARS)
  confirmMessage?: string;

  /** The AI may schedule a text at the time the lead asks. */
  @IsOptional()
  @IsBoolean()
  textBack?: boolean;

  /** {{firstName}}, {{brokerage}} and the other lead variables are filled in. Empty restores the default. */
  @IsOptional()
  @IsString()
  @MaxLength(CONFIRM_MESSAGE_MAX_CHARS)
  textBackMessage?: string;
}

export class UpdateTakeoverGreetingDto {
  /** Text the lead a greeting from the agent when they take the chat over. */
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  /** {{firstName}}, {{brokerage}}, {{agentName}}, {{agentFirstName}} and the other lead variables are filled in. Empty restores the default. */
  @IsOptional()
  @IsString()
  @MaxLength(CONFIRM_MESSAGE_MAX_CHARS)
  message?: string;
}

/** Who the organization is in its texts. Each field is optional; an empty one clears it. */
export class UpdateBusinessDetailsDto {
  /** The registered name, when it differs from the name leads know. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(BUSINESS_DETAILS_MAX.legalName)
  legalName?: string;

  /** A street or PO box address leads can write to; CASL asks for it with Canadian texts. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(BUSINESS_DETAILS_MAX.mailingAddress)
  mailingAddress?: string;

  @IsOptional()
  @Transform(trim)
  @ValidateIf((o: UpdateBusinessDetailsDto) => Boolean(o.email))
  @IsString()
  @MaxLength(BUSINESS_DETAILS_MAX.email)
  @IsEmailAddress()
  email?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(BUSINESS_DETAILS_MAX.website)
  website?: string;
}

export class QualificationQuestionDto {
  @Transform(trim)
  @Matches(/^[a-z][a-z0-9_]{0,39}$/, { message: 'Question keys use lowercase letters, digits and underscores, starting with a letter.' })
  key!: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  label!: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  question!: string;

  @IsIn(['text', 'number', 'boolean', 'choice'])
  type!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  options?: string[];

  @IsBoolean()
  enabled!: boolean;
}

export class QualificationQuestionsDto {
  @IsArray()
  @ArrayMaxSize(36)
  @ValidateNested({ each: true })
  @Type(() => QualificationQuestionDto)
  questions!: QualificationQuestionDto[];
}

export class QualificationAnswerDto {
  @IsOptional()
  value?: string | number | boolean | null;
}

export class KnowledgeEntryDto {
  /** A question ("Do you handle rentals?") or a topic ("Areas served"). */
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty({ message: 'Every knowledge entry needs a title' })
  @MaxLength(TITLE_MAX_CHARS)
  title!: string;

  /** What the AI should say about it. */
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty({ message: 'Every knowledge entry needs an answer' })
  @MaxLength(BODY_MAX_CHARS)
  body!: string;
}

export class KnowledgeWebsiteDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty({ message: 'Enter a website address' })
  @MaxLength(2000)
  url!: string;
}

export class KnowledgeSourceNameDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(1024)
  name!: string;
}

export class KnowledgeDto {
  @IsArray()
  @ArrayMaxSize(MAX_ENTRIES)
  @ValidateNested({ each: true })
  @Type(() => KnowledgeEntryDto)
  entries!: KnowledgeEntryDto[];
}

/** POST /telnyx/messaging-profiles/lookup: a key not saved yet (or none for the stored one) and the number being connected. */
export class MessagingProfilesLookupDto {
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() || undefined : value))
  @IsString()
  @Matches(/^KEY/, { message: 'A valid Telnyx API key (starts with "KEY") is required.' })
  @MaxLength(500)
  apiKey?: string;

  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() || undefined : value))
  @IsString()
  @MaxLength(30)
  fromNumber?: string;
}

/** POST /telnyx/messaging-webhook: `replace` says the user agreed to replace another system's address. */
export class PointMessagingWebhookDto {
  @IsOptional()
  @IsBoolean()
  replace?: boolean;
}
