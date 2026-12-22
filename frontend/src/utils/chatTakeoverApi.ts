import { apiFetch } from '../lib/api';
import type { MessageRow } from './historyApi';

/**
 * Taking a lead's text chat over from the AI (conversation.takeover). Only a lead assigned to the
 * caller: the server answers any other lead not found.
 */

export interface TakeoverState {
  leadId: string;
  takenOverById: string | null;
  takenOverAt: string | null;
}

/** What taking over would text the lead (the office's greeting, filled in); null when nothing is sent. Changes nothing. */
export const takeOverPreview = (leadId: string): Promise<{ greeting: string | null }> =>
  apiFetch<{ greeting: string | null }>(`/agents/me/leads/${leadId}/takeover`, { auth: true });

/** Takes over the lead's text chat: the AI stops answering them and no automated call or text reaches them. */
export const takeOverChat = (leadId: string): Promise<TakeoverState> =>
  apiFetch<TakeoverState>(`/agents/me/leads/${leadId}/takeover`, { method: 'POST', auth: true });

/** Hands the chat back: the AI answers the lead's texts again; automated outreach stays stopped. */
export const handBackChat = (leadId: string): Promise<TakeoverState> =>
  apiFetch<TakeoverState>(`/agents/me/leads/${leadId}/takeover`, { method: 'DELETE', auth: true });

/** Texts the lead while the caller holds the chat. Reuse `id` on a retry: the server sends a given id once. */
export const sendChatMessage = (leadId: string, id: string, body: string): Promise<MessageRow> =>
  apiFetch<MessageRow>(`/agents/me/leads/${leadId}/messages`, { method: 'POST', body: { id, body }, auth: true });
