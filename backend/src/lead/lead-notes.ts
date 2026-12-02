import { safeName, safeText } from '@/telnyx/lead-data';

/**
 * Team notes on a lead: what an agent wants the team and the AI to know ("prefers texts after 5pm",
 * "her husband decides"). Written in the lead window or through an approved Ask EstatePulse card;
 * nothing automated ever changes them, unlike the lead's Notes field, which the call AI rewrites.
 */

export const NOTE_MAX_CHARS = 500;
/** A lead holds at most this many; past it, an old one has to be removed first. */
export const MAX_NOTES_PER_LEAD = 100;
/** The call and text AI gets the newest few, within a small share of its prompt. */
export const AI_NOTES = 5;
export const AI_NOTES_MAX_CHARS = 600;
const AI_NOTE_MAX_CHARS = 200;
/** What the AI is told when a lead has no notes. */
export const NO_TEAM_NOTES = 'None.';

export type NoteSource = 'app' | 'assistant';

/** A note as typed, tidied: Windows line breaks, control characters and runs of blank lines out. */
export const cleanNote = (raw: string): string =>
  raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

export interface NoteForAi {
  body: string;
  createdAt: Date;
  author: { firstName: string | null } | null;
}

/**
 * The newest notes, newest first, on one line for the AI's prompt: "2026-12-01 Priya: prefers texts | …".
 * Each is cleaned like any other lead detail (links out, one line, capped), and the list stops at the
 * budget, so a long note cannot crowd out the rest of the prompt.
 */
export function teamNotesLine(notes: readonly NoteForAi[]): string {
  const parts: string[] = [];
  let size = 0;
  for (const n of notes.slice(0, AI_NOTES)) {
    const body = safeText(n.body, AI_NOTE_MAX_CHARS);
    if (!body) continue;
    const by = safeName(n.author?.firstName);
    const part = `${n.createdAt.toISOString().slice(0, 10)}${by ? ` ${by}` : ''}: ${body}`;
    if (size + part.length > AI_NOTES_MAX_CHARS) break;
    parts.push(part);
    size += part.length + 3;
  }
  return parts.length ? parts.join(' | ') : NO_TEAM_NOTES;
}
