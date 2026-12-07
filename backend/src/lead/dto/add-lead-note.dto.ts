import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { NOTE_MAX_CHARS } from '../lead-notes';

export class AddLeadNoteDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty({ message: 'Write the note first' })
  @MaxLength(NOTE_MAX_CHARS)
  body!: string;
}
