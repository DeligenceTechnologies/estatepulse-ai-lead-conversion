import { apiFetch } from '../lib/api';

/**
 * Whether the AI assistant answers a lead's texts. On: the AI chats, the
 * strategy holds its call until the chat goes quiet, and a clear "no" or a
 * wrong number in a text is recorded. Off: a reply pauses automation for a person.
 */
export interface SmsConversationStatus {
  enabled: boolean;
  assistantId: string | null;
  messagingProfileId: string | null;
  enabledAt: string | null;
  /** In-call booking is on, so the AI can book a meeting in the chat too. */
  bookingInChat: boolean;
  /** Where the texts stand after the AI in use was switched. Both false (or missing) is the normal state. */
  health?: TextsHealth;
}

export interface TextsHealth {
  /** The AI answers texts, but the move to the AI in use did not finish. */
  leftBehind: boolean;
  /** The texts moved, but the AI used before still carries its texting setup. */
  notCleaned: boolean;
}

/** Sent on window after the AI in use changes, so the page's warning reads the texts' state again. */
export const TEXTS_HEALTH_CHANGED = 'texts-health-changed';

/** The retry behind that warning: moves the texts to the AI in use, or finishes cleaning the AI used before. */
export const retryTextsMove = () => apiFetch<SmsConversationStatus>('/sms-conversation/move', { method: 'POST', auth: true });

/**
 * The lead-details web address the office set itself on an AI (the AI in use when no id is given),
 * which turning texts on for that AI would replace. `url` is null when there is none.
 */
export const getOwnLeadDetailsUrl = (assistantId?: string) =>
  apiFetch<{ textsOn: boolean; url: string | null }>(`/sms-conversation/own-lead-details-url${assistantId ? `?assistantId=${encodeURIComponent(assistantId)}` : ''}`, { auth: true });

export const getSmsConversation = () => apiFetch<SmsConversationStatus>('/sms-conversation', { auth: true });

export const enableSmsConversation = () => apiFetch<SmsConversationStatus>('/sms-conversation', { method: 'PUT', auth: true });

export const disableSmsConversation = () =>
  apiFetch<SmsConversationStatus>('/sms-conversation/disable', { method: 'POST', auth: true });

/** What is texted to a lead when an agent takes their chat over, so they know a person is answering now. */
export interface TakeoverGreeting {
  enabled: boolean;
  message: string;
  defaultMessage: string;
}

export const getTakeoverGreeting = () => apiFetch<TakeoverGreeting>('/sms-conversation/takeover-greeting', { auth: true });

/** An empty message restores the default. */
export const updateTakeoverGreeting = (patch: { enabled?: boolean; message?: string }) =>
  apiFetch<TakeoverGreeting>('/sms-conversation/takeover-greeting', { method: 'PUT', body: patch, auth: true });

/**
 * Who the organization is in its texts. Outreach texts to Canadian numbers
 * name the brokerage and our number; the HELP answer adds the mailing address
 * and the email or website. '' when a field is not set.
 */
export interface BusinessDetails {
  legalName: string;
  mailingAddress: string;
  email: string;
  website: string;
}

export interface BusinessDetailsView extends BusinessDetails {
  /** The mailing address is there: Canada's anti-spam law (CASL) wants it within reach of the lead. */
  complete: boolean;
  /** What {{brokerage}} becomes, and the number texts go out from: for the editors' preview. */
  brokerage: string;
  ourNumber: string | null;
}

export const getBusinessDetails = () => apiFetch<BusinessDetailsView>('/sms-conversation/business-details', { auth: true });

/** Only the fields given change; an empty one clears it. */
export const updateBusinessDetails = (patch: Partial<BusinessDetails>) =>
  apiFetch<BusinessDetailsView>('/sms-conversation/business-details', { method: 'PUT', body: patch, auth: true });

/** Sent on window when the details are saved, so an editor on the same page drops its "address missing" warning. */
export const BUSINESS_DETAILS_SAVED = 'business-details-saved';
