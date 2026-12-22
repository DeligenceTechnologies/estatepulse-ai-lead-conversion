import { apiFetch } from '../lib/api';
import type { ConversationRow, MessageRow } from './historyApi';

export type { ConversationRow, MessageRow };

/**
 * The signed-in agent's own view of their work.
 *
 * Every path below is `/agents/me/...` — there is no agent id in any of them.
 * The server resolves the agent from the session, so the browser has no way to
 * ask for somebody else's leads, and nothing here should ever grow a parameter
 * that would let it.
 */

export interface AgentDashboard {
  activeLeads: number;
  newLeads: number;
  upcomingAppointments: number;
  totalAssignedLeads: number;
}

export interface AgentLead {
  id: string;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  phone: string | null;
  /** new | contacted | qualified | nurture | booked | closed | lost */
  status: string;
  /** hot | warm | cold, or null when the AI call has not rated them. */
  temperature: string | null;
  source: { name: string; provider: string } | null;
  createdAt: string;
  /** When this agent was given the lead. */
  assignedAt: string | null;
}

/** The list row plus the qualification detail already stored on the lead. */
export interface AgentLeadDetail extends AgentLead {
  location: string | null;
  timeline: string | null;
  buyingIntent: string | null;
  minBudget: number | null;
  maxBudget: number | null;
  motivation: string | null;
  aiSummary: string | null;
  consentStatus: string;
  dncStatus: boolean;
}

export const getAgentDashboard = (): Promise<AgentDashboard> =>
  apiFetch<AgentDashboard>('/agents/me/dashboard', { auth: true });

export const getMyLeads = (): Promise<AgentLead[]> =>
  apiFetch<AgentLead[]>('/agents/me/leads', { auth: true });

export const getMyLead = (leadId: string): Promise<AgentLeadDetail> =>
  apiFetch<AgentLeadDetail>(`/agents/me/leads/${leadId}`, { auth: true });

/**
 * SMS threads of the leads assigned to this agent, the AI's chat included,
 * newest first. A lead appears once it is assigned to them and is gone the
 * moment it is reassigned.
 */
export const getMyConversations = (limit?: number): Promise<ConversationRow[]> =>
  apiFetch<ConversationRow[]>(`/agents/me/conversations${limit ? `?limit=${limit}` : ''}`, { auth: true });

/** The full thread of one of this agent's leads; any other lead answers not found. */
export const getMyLeadMessages = (leadId: string): Promise<MessageRow[]> =>
  apiFetch<MessageRow[]>(`/agents/me/leads/${leadId}/messages`, { auth: true });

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

/** Texts the lead while this agent holds the chat. Reuse `id` on a retry: the server sends a given id once. */
export const sendChatMessage = (leadId: string, id: string, body: string): Promise<MessageRow> =>
  apiFetch<MessageRow>(`/agents/me/leads/${leadId}/messages`, { method: 'POST', body: { id, body }, auth: true });

/** "Ada Lovelace", or the email, or a dash — never a fabricated placeholder. */
export const leadName = (l: AgentLead): string => {
  const name = [l.firstName, l.lastName].filter(Boolean).join(' ').trim();
  return name.length > 0 ? name : (l.email ?? '—');
};
