import { Transform } from 'class-transformer';
import { IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class SendMessageDto {
  /** Omitted to start a new chat. */
  @IsOptional()
  @IsUUID()
  threadId?: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  text!: string;

  /** The page the user is on, e.g. "All Leads", so "these leads" means something. */
  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(200)
  screen?: string;

  /** The lead open on screen, so "this lead" means it. Ignored when the user cannot see it. */
  @IsOptional()
  @IsUUID()
  leadId?: string;
}
