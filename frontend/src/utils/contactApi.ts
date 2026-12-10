import { apiFetch } from '../lib/api';

/** What a message from the website's Contact us form is about (contact_topic in the backend). */
export type ContactTopic = 'demo' | 'pricing' | 'setup' | 'partnership' | 'support' | 'other';

export interface ContactMessageInput {
  topic: ContactTopic;
  name: string;
  email: string;
  company?: string;
  phone?: string;
  message: string;
  /** The page the form was sent from, such as "/" or "/contact". */
  page?: string;
  /** The hidden field bots fill in; people leave it empty. */
  website?: string;
}

/** POST /api/contact: open to anyone, no session. Saved for the RealtyVA team to answer. */
export const sendContactMessage = (body: ContactMessageInput) =>
  apiFetch<{ success: true }>('/contact', { method: 'POST', body });
