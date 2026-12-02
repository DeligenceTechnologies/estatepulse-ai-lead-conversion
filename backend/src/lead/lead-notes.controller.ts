import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import type { AuthContext } from '@/auth/auth.types';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import { AddLeadNoteDto } from './dto/add-lead-note.dto';
import { LeadNotesService } from './lead-notes.service';

/**
 * Team notes on a lead, for the lead window in both apps. No permission is named: anyone who can see
 * the lead (an agent only their own) may read and add notes, and the service checks that per lead.
 */
@Controller('v1/leads/:leadId/notes')
export class LeadNotesController {
  constructor(private readonly notes: LeadNotesService) {}

  @Get()
  list(@CurrentAuth() auth: AuthContext, @Param('leadId', ParseUUIDPipe) leadId: string) {
    return this.notes.list(auth, leadId);
  }

  @Post()
  add(@CurrentAuth() auth: AuthContext, @Param('leadId', ParseUUIDPipe) leadId: string, @Body() body: AddLeadNoteDto) {
    return this.notes.add(auth, leadId, body.body);
  }

  @Delete(':noteId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(
    @CurrentAuth() auth: AuthContext,
    @Param('leadId', ParseUUIDPipe) leadId: string,
    @Param('noteId', ParseUUIDPipe) noteId: string,
  ): Promise<void> {
    await this.notes.remove(auth, leadId, noteId);
  }
}
