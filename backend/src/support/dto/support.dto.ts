import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsOptional, IsString, IsUUID, Length, MaxLength } from 'class-validator';
import type { SupportPriority, SupportTicketStatus, SupportTopic } from '@prisma/client';
import { MESSAGE_MAX, SUBJECT_MAX, SUPPORT_IMPACTS, SUPPORT_PRIORITIES, SUPPORT_STATUSES, SUPPORT_TOPICS, type SupportImpact } from '../support.constants';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** A new request from the customer app. */
export class CreateSupportTicketDto {
  @IsIn(SUPPORT_TOPICS)
  topic!: SupportTopic;

  @IsIn(SUPPORT_IMPACTS)
  impact!: SupportImpact;

  @Transform(trim)
  @IsString()
  @Length(3, SUBJECT_MAX)
  subject!: string;

  @Transform(trim)
  @IsString()
  @Length(10, MESSAGE_MAX, {
    message: 'Describe the problem in at least 10 characters.',
  })
  message!: string;

  /** The app page it was sent from, e.g. "/integrations". */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  page?: string;
}

export class SupportMessageDto {
  @Transform(trim)
  @IsString()
  @Length(1, MESSAGE_MAX)
  message!: string;
}

/** A staff reply or note in the admin console. */
export class StaffSupportMessageDto extends SupportMessageDto {
  /** A note only staff see. */
  @IsOptional()
  @IsBoolean()
  internal?: boolean;

  /** The status after a reply; a public reply defaults to pending (waiting on the customer). */
  @IsOptional()
  @IsIn(SUPPORT_STATUSES)
  status?: SupportTicketStatus;
}

export class UpdateSupportTicketDto {
  @IsOptional()
  @IsIn(SUPPORT_STATUSES)
  status?: SupportTicketStatus;

  @IsOptional()
  @IsIn(SUPPORT_PRIORITIES)
  priority?: SupportPriority;

  @IsOptional()
  @IsIn(SUPPORT_TOPICS)
  topic?: SupportTopic;

  /** A staff member's id, or null to unassign. */
  @IsOptional()
  @Transform(({ value }) => (value === null ? null : value))
  @IsUUID('all', { each: false })
  assigneeId?: string | null;
}

/** A ticket staff open for an office (a phone call, a website enquiry). */
export class StaffCreateTicketDto {
  @IsUUID()
  orgId!: string;

  /** The office member it is for; the office owner when left out. */
  @IsOptional()
  @IsUUID()
  requesterId?: string;

  @IsIn(SUPPORT_TOPICS)
  topic!: SupportTopic;

  @IsIn(SUPPORT_PRIORITIES)
  priority!: SupportPriority;

  @Transform(trim)
  @IsString()
  @Length(3, SUBJECT_MAX)
  subject!: string;

  @Transform(trim)
  @IsString()
  @Length(1, MESSAGE_MAX)
  message!: string;

  /** Email the customer this first message (default true). */
  @IsOptional()
  @IsBoolean()
  notify?: boolean;

  /** The website enquiry this came from; it is marked handled. */
  @IsOptional()
  @IsUUID()
  enquiryId?: string;
}

export class SupportMacroDto {
  @Transform(trim)
  @IsString()
  @Length(1, 80)
  title!: string;

  @Transform(trim)
  @IsString()
  @Length(1, MESSAGE_MAX)
  body!: string;
}
