import { apiFetch } from '../lib/api';

/**
 * Team notes on a lead: what an agent wants the team and the AI to know ("prefers texts after 5pm").
 * Anyone who can see the lead can read and add them; the call and text AI reads the newest few
 * before it talks to the lead. Unlike the lead's Notes field, nothing automated changes them.
 */

export const NOTE_MAX_CHARS = 500;

export interface LeadNote {
  id: string;
  body: string;
  /** 'app' (the lead window) or 'assistant' (an approved Ask EstatePulse card). */
  source: string;
  createdAt: string;
  /** Null once the writer has left the team. */
  author: { id: string; name: string } | null;
  /** The viewer wrote it, or may edit leads. */
  canDelete: boolean;
}

export const getLeadNotes = (leadId: string) => apiFetch<LeadNote[]>(`/v1/leads/${leadId}/notes`, { auth: true });

export const addLeadNote = (leadId: string, body: string) =>
  apiFetch<LeadNote>(`/v1/leads/${leadId}/notes`, { method: 'POST', auth: true, body: { body: body.trim() } });

export const removeLeadNote = (leadId: string, noteId: string) =>
  apiFetch<void>(`/v1/leads/${leadId}/notes/${noteId}`, { method: 'DELETE', auth: true });
