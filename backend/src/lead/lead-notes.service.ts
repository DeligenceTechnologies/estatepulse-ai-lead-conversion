import { Injectable } from '@nestjs/common';
import type { AuthContext } from '@/auth/auth.types';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import { PERMISSIONS } from '@/role/permissions';
import { fullName, visibleLeads } from './lead-scope';
import { AI_NOTES, MAX_NOTES_PER_LEAD, NOTE_MAX_CHARS, cleanNote, teamNotesLine, type NoteSource } from './lead-notes';

/** How many the lead window lists, newest first. */
const LIST_LIMIT = 50;

const NOTE_SELECT = {
  id: true,
  body: true,
  source: true,
  createdAt: true,
  authorId: true,
  author: { select: { firstName: true, lastName: true, email: true } },
} as const;

type NoteRow = {
  id: string;
  body: string;
  source: string;
  createdAt: Date;
  authorId: string | null;
  author: { firstName: string | null; lastName: string | null; email: string } | null;
};

export interface LeadNoteView {
  id: string;
  body: string;
  source: string;
  createdAt: Date;
  /** Null once the writer has left the team. */
  author: { id: string; name: string } | null;
  /** The viewer wrote it, or may edit leads: they can remove it. */
  canDelete: boolean;
}

/**
 * Team notes on a lead. Anyone who can see the lead (an agent sees only theirs) can read and add them;
 * a note is removed by whoever wrote it or by someone who may edit leads. The organization always
 * comes from the caller's credential.
 */
@Injectable()
export class LeadNotesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(auth: AuthContext, leadId: string): Promise<LeadNoteView[]> {
    await this.requireLead(auth, leadId);
    const rows = await this.prisma.leadNote.findMany({
      where: { orgId: auth.organizationId, leadId },
      orderBy: { createdAt: 'desc' },
      take: LIST_LIMIT,
      select: NOTE_SELECT,
    });
    return rows.map((r) => this.view(auth, r));
  }

  async add(auth: AuthContext, leadId: string, raw: string, source: NoteSource = 'app'): Promise<LeadNoteView> {
    const body = cleanNote(raw ?? '');
    if (!body) throw new AppError('VALIDATION_ERROR', 'Write the note first.');
    if (body.length > NOTE_MAX_CHARS) throw new AppError('VALIDATION_ERROR', `A note can be up to ${NOTE_MAX_CHARS} characters.`);
    await this.requireLead(auth, leadId);
    const count = await this.prisma.leadNote.count({ where: { orgId: auth.organizationId, leadId } });
    if (count >= MAX_NOTES_PER_LEAD) {
      throw new AppError('CONFLICT', `This lead already has ${MAX_NOTES_PER_LEAD} notes. Remove an old one first.`);
    }
    const row = await this.prisma.leadNote.create({
      data: { orgId: auth.organizationId, leadId, authorId: auth.userId, body, source },
      select: NOTE_SELECT,
    });
    return this.view(auth, row);
  }

  async remove(auth: AuthContext, leadId: string, noteId: string): Promise<void> {
    await this.requireLead(auth, leadId);
    const note = await this.prisma.leadNote.findFirst({ where: { id: noteId, orgId: auth.organizationId, leadId }, select: { authorId: true } });
    if (!note) throw new AppError('NOT_FOUND', 'No such note on this lead');
    if (!this.mayDelete(auth, note.authorId)) {
      throw new AppError('FORBIDDEN', 'Only the person who wrote a note, or someone who can edit leads, can remove it.');
    }
    await this.prisma.leadNote.deleteMany({ where: { id: noteId, orgId: auth.organizationId } });
  }

  /** The newest notes on one line, for the call and text AI ({{teamNotes}}). */
  async forAi(orgId: string, leadId: string): Promise<string> {
    const notes = await this.prisma.leadNote.findMany({
      where: { orgId, leadId },
      orderBy: { createdAt: 'desc' },
      take: AI_NOTES,
      select: { body: true, createdAt: true, author: { select: { firstName: true } } },
    });
    return teamNotesLine(notes);
  }

  private async requireLead(auth: AuthContext, leadId: string): Promise<void> {
    const lead = await this.prisma.lead.findFirst({ where: { ...visibleLeads(auth), id: leadId }, select: { id: true } });
    if (!lead) throw new AppError('NOT_FOUND', 'No such lead');
  }

  private mayDelete(auth: AuthContext, authorId: string | null): boolean {
    return authorId === auth.userId || auth.permissions.includes(PERMISSIONS.LEAD_UPDATE);
  }

  private view(auth: AuthContext, r: NoteRow): LeadNoteView {
    return {
      id: r.id,
      body: r.body,
      source: r.source,
      createdAt: r.createdAt,
      author: r.authorId && r.author ? { id: r.authorId, name: fullName(r.author.firstName, r.author.lastName, r.author.email) } : null,
      canDelete: this.mayDelete(auth, r.authorId),
    };
  }
}
