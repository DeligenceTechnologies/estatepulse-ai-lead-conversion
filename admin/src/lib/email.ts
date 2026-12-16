import {apiFetch} from './api';

/** Emails RealtyVA staff write by hand and send through SES (backend admin-email.service.ts). */

export type EmailStyle = 'branded' | 'plain';

export interface EmailContent {
  subject: string;
  heading: string;
  body: string;
  button: {label: string; url: string} | null;
  style: EmailStyle;
}

export interface EmailDraft extends EmailContent {
  to: string[];
  cc: string[];
  bcc: string[];
  replyTo: string;
  separate: boolean;
}

export interface MailStatus {
  provider: string | null;
  from: string | null;
  sendingEnabled: boolean | null;
  productionAccess: boolean | null;
  max24HourSend: number | null;
  sentLast24Hours: number | null;
  maxSendRate: number | null;
  error: string | null;
  maxRecipients: number;
}

export interface SentEmail extends EmailContent {
  id: string;
  sentAt: string;
  by: string | null;
  to: string[];
  cc: string[];
  bcc: string[];
  replyTo: string | null;
  separate: boolean;
  sent: number;
  failed: {to: string; error: string}[];
}

export interface SentPage {
  page: number;
  pageSize: number;
  total: number;
  items: SentEmail[];
}

export const EMPTY_DRAFT: EmailDraft = {to: [], cc: [], bcc: [], replyTo: '', separate: true, subject: '', heading: '', body: '', button: null, style: 'branded'};

/** The content the server needs, with an empty button left out. */
const content = (d: EmailContent) => ({
  subject: d.subject,
  heading: d.heading || undefined,
  body: d.body,
  button: d.button && (d.button.label.trim() || d.button.url.trim()) ? d.button : null,
  style: d.style,
});

export type EmailTone = 'professional' | 'friendly' | 'short';

export const emailApi = {
  /** The Virtual Assistant writes the email (or improves `body`). Nothing is sent. */
  write: (input: {instructions: string; tone: EmailTone; subject?: string; body?: string; to?: string[]}) =>
    apiFetch<{subject: string; heading: string; body: string; model: string}>('/admin/email/write', {method: 'POST', body: JSON.stringify(input)}),
  preview: (d: EmailContent) => apiFetch<{subject: string; html: string; text: string}>('/admin/email/preview', {method: 'POST', body: JSON.stringify(content(d))}),
  send: (d: EmailDraft) =>
    apiFetch<{id: string; sent: number; failed: {to: string; error: string}[]}>('/admin/email/send', {
      method: 'POST',
      body: JSON.stringify({
        ...content(d),
        to: d.to,
        cc: d.separate && d.to.length > 1 ? [] : d.cc,
        bcc: d.separate && d.to.length > 1 ? [] : d.bcc,
        replyTo: d.replyTo.trim() || undefined,
        separate: d.separate && d.to.length > 1,
      }),
    }),
};

export const EMAIL_RE = /^[^\s@<>(),;:"[\]]+@[^\s@<>(),;:"[\]]+\.[^\s@<>(),;:"[\]]{2,}$/;

/** Every address in pasted text ("a@x.com, B <b@y.com>; c@z.com"), lower-cased, without repeats. */
export const parseAddresses = (text: string) => [
  ...new Set(
    text
      .split(/[\s,;]+/)
      .map((t) => t.replace(/^.*</, '').replace(/>.*$/, '').trim().toLowerCase())
      .filter(Boolean),
  ),
];

const DRAFT_KEY = 'rva-admin-email-draft';
export const loadDraft = (): EmailDraft => {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    return raw ? {...EMPTY_DRAFT, ...(JSON.parse(raw) as Partial<EmailDraft>)} : EMPTY_DRAFT;
  } catch {
    return EMPTY_DRAFT;
  }
};
export const saveDraft = (d: EmailDraft) => {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(d));
  } catch {
    /* storage full or blocked: the draft just is not kept */
  }
};
export const clearDraft = () => localStorage.removeItem(DRAFT_KEY);
