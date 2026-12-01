import { IsString, MaxLength, MinLength } from 'class-validator';
import { MAX_MEMORY_TEXT } from '../my-memory';

/** One memory item, as the user writes it on the Memory tab. */
export class MemoryTextDto {
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_MEMORY_TEXT)
  text!: string;
}
