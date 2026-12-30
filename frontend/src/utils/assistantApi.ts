// RealtyVA voice agent (Telnyx) API — goes through the shared apiFetch (relative /api,
// Bearer token, org resolved from the JWT server-side). No provider name leaks to the browser.
import { toast } from 'react-toastify';
import { apiFetch } from '../lib/api';
import { TEXTS_LEFT_BEHIND } from './callAssistantCopy';
import { TEXTS_HEALTH_CHANGED } from './smsConversationApi';
import type { LeadEventRow } from './leadHistory';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** One key/value pair, the shape Telnyx uses for headers everywhere. */
export interface ToolHeader {
  name: string;
  value: string;
}

/**
 * A JSON-Schema object describing the arguments the model must supply. Telnyx
 * takes the real thing, so this is a schema and not a bespoke parameter list.
 */
export interface ToolParamSchema {
  type: 'object';
  properties: Record<string, { type: string; description?: string }>;
  required?: string[];
}

export interface WebhookToolParams {
  name: string;
  description: string;
  url: string;
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  headers?: ToolHeader[];
  path_parameters?: ToolParamSchema;
  query_parameters?: ToolParamSchema;
  body_parameters?: ToolParamSchema;
  timeout_ms?: number;
}

export interface TransferToolParams {
  from?: string;
  targets: Array<{ name: string; to: string }>;
  custom_headers?: ToolHeader[];
}

export type ToolType = 'webhook' | 'transfer' | 'hangup' | 'send_dtmf' | 'handoff' | 'refer';

export interface AssistantTool {
  type: ToolType | string;
  /**
   * Server-assigned. Present on shared tools (which is how they are detached and
   * tested) and absent on a tool the user has only just built in the form.
   */
  id?: string;
  /**
   * True when this tool lives in the account's shared library and is merely
   * attached here. Read-only: the editor shows those but will not write them
   * back inline, which is what stops a save forking a shared tool into a copy.
   */
  shared?: boolean;
  webhook?: WebhookToolParams;
  transfer?: TransferToolParams;
  hangup?: { description?: string };
  handoff?: { ai_assistants?: string[]; voice_mode?: 'distinct' | 'same' };
  refer?: Record<string, any>;
  [k: string]: any;
}

/** What POST /assistant/tools/:id/test hands back. */
export interface ToolTestResult {
  success: boolean;
  status_code?: number;
  content_type?: string;
  response?: string;
  request?: Record<string, any>;
}

export interface AssistantConfig {
  id: string;
  name: string;
  model: string;
  description: string;
  instructions: string;
  greeting: string;
  voice: string;
  voice_speed: number;
  background_audio: string;
  similarity_boost: number;
  style: number;
  use_speaker_boost: boolean;
  expressive_mode: boolean;
  language_boost: string;
  stt_model: string;
  stt_language: string;
  eot_threshold: number;
  eot_timeout_ms: number;
  allow_interruptions: boolean;
  disable_greeting_interruption: boolean;
  /** null means "let the model decide" — distinct from 0. */
  interrupt_prediction_threshold: number | null;
  record_calls: boolean;
  /** The AI says the lead can ask not to be called (live calls) or text STOP (voicemails). Kept on the office, not Telnyx. */
  opt_out_notice?: boolean;
  /** The AI says the office's calling number. Kept on the office, not Telnyx. */
  number_notice?: boolean;
  /** Read only: the saved greeting does not say it is an AI for the office, so calls open with that sentence in front. */
  greeting_identity_added?: boolean;
  max_call_secs: number;
  user_idle_timeout_secs: number;
  user_idle_reply_secs: number;
  disable_dtmf: boolean;
  noise_suppression: NoiseSuppression;
  fallback_destination: string;
  post_call_processing: boolean;
  enabled_features: string[];
  messaging_profile_id: string;
  /** 0 means no timeout. */
  messaging_inactivity_minutes: number;
  data_retention: boolean;
  dynamic_variables: Record<string, string>;
  dynamic_variables_webhook_url: string;
  tools: AssistantTool[];
}

export type NoiseSuppression = 'disabled' | 'krisp' | 'aicoustics' | 'deepfilternet';

export const NOISE_SUPPRESSION_OPTIONS: Array<{ value: NoiseSuppression; label: string }> = [
  { value: 'disabled', label: 'Off' },
  { value: 'krisp', label: 'Krisp' },
  { value: 'aicoustics', label: 'ai-coustics' },
  { value: 'deepfilternet', label: 'DeepFilterNet' },
];

export type AssistantPatch = Partial<Omit<AssistantConfig, 'id' | 'name'>>;

export interface TelnyxStatus {
  /** The active account: its row id, its name, and how many are on file. */
  accountId: string;
  label: string;
  accountCount: number;
  connected: boolean;
  hasAssistant: boolean;
  hasIntegration?: boolean;
  status?: string;
  apiKeyMasked: string;
  connectionId: string;
  messagingProfileId: string;
  hasMessaging?: boolean;
  /** A webhook public key is on file; without one Telnyx's events are ignored. */
  hasPublicKey?: boolean;
  fromNumber: string;
  assistantId: string;
  connectedAt: string | null;
}

export const reconnectTelnyx = () =>
  apiFetch<TelnyxStatus>('/telnyx/reconnect', { method: 'POST', auth: true });

export interface TelnyxCredentials {
  label?: string;
  apiKey?: string;
  publicKey?: string;
  connectionId?: string;
  messagingProfileId?: string;
  fromNumber?: string;
}

export interface AvailableNumber {
  phone_number: string;
  upfront_cost?: string;
  monthly_cost?: string;
  currency?: string;
  region?: string;
  features: string[];
}
export interface OwnedNumber {
  id: string;
  phone_number: string;
  connection_id?: string;
  messaging_profile_id?: string;
}
export interface AssistantSummary {
  id: string;
  name: string;
  model: string;
}

/**
 * One Telnyx account on the shelf. An org may keep several — one per market,
 * say — but exactly one is active at a time, and the active one places every
 * call and message. Switching is the only way another account does anything.
 */
export interface TelnyxAccount {
  id: string;
  label: string;
  apiKeyMasked: string;
  fromNumber: string;
  assistantId: string;
  connectionId: string;
  messagingProfileId: string;
  hasMessaging: boolean;
  hasPublicKey: boolean;
  active: boolean;
  connectedAt: string | null;
}

// ---- Connection ----
export const getTelnyxStatus = () => apiFetch<TelnyxStatus>('/telnyx/status', { auth: true });
export const listTelnyxAccounts = () =>
  apiFetch<{ accounts: TelnyxAccount[] }>('/telnyx/accounts', { auth: true }).then((d) => d.accounts);
export const addTelnyxAccount = (creds: TelnyxCredentials & { label?: string }) =>
  apiFetch<TelnyxStatus>('/telnyx/accounts', { method: 'POST', body: creds, auth: true });
export const activateTelnyxAccount = (id: string) =>
  apiFetch<TelnyxStatus>(`/telnyx/accounts/${id}/activate`, { method: 'POST', auth: true });
export const renameTelnyxAccount = (id: string, label: string) =>
  apiFetch<{ accounts: TelnyxAccount[] }>(`/telnyx/accounts/${id}`, { method: 'PATCH', body: { label }, auth: true });
export const deleteTelnyxAccount = (id: string) =>
  apiFetch<TelnyxStatus>(`/telnyx/accounts/${id}`, { method: 'DELETE', auth: true });
export const saveTelnyxCredentials = (creds: TelnyxCredentials) =>
  apiFetch<TelnyxStatus>('/telnyx/credentials', { method: 'PUT', body: creds, auth: true });
export const disconnectTelnyx = () =>
  apiFetch<TelnyxStatus>('/telnyx/credentials', { method: 'DELETE', auth: true });

// ---- Assistant ----
/** `textsLeftBehind`: the new AI takes the calls, but Telnyx refused to move the texts to it. */
type AiInUse = { assistant: AssistantConfig; status: TelnyxStatus; textsLeftBehind?: boolean };
/** Every screen that switches the AI goes through here, so the warning is never missed. */
const warnTextsLeftBehind = (r: AiInUse): AiInUse => {
  if (r.textsLeftBehind) toast.warning(TEXTS_LEFT_BEHIND, { autoClose: false });
  // The page's own warning (with the retry) reads the state again, whichever screen switched.
  window.dispatchEvent(new Event(TEXTS_HEALTH_CHANGED));
  return r;
};
export const createAssistant = (name?: string) =>
  apiFetch<AiInUse>('/telnyx/assistant/create', {
    method: 'POST',
    body: name && name.trim() ? { name: name.trim() } : {},
    auth: true,
  }).then(warnTextsLeftBehind);
export const attachAssistant = (assistantId: string) =>
  apiFetch<AiInUse>('/telnyx/assistant/attach', {
    method: 'POST',
    body: { assistantId },
    auth: true,
  }).then(warnTextsLeftBehind);
export const listAssistants = () =>
  apiFetch<{ assistants: AssistantSummary[] }>('/telnyx/assistants', { auth: true }).then((d) => d.assistants);
export const getAssistant = () =>
  apiFetch<{ assistant: AssistantConfig }>('/assistant', { auth: true }).then((d) => d.assistant);
export const updateAssistant = (patch: AssistantPatch) =>
  apiFetch<{ assistant: AssistantConfig }>('/assistant', { method: 'PATCH', body: patch, auth: true }).then((d) => d.assistant);
export const listModels = () =>
  apiFetch<{ models: string[] }>('/assistant/models', { auth: true }).then((d) => d.models).catch(() => [] as string[]);

/** A voice an admin can pick from the cards. */
export interface CatalogVoice {
  key: string;
  name: string;
  description: string;
  gender: 'female' | 'male' | 'unknown';
  language: string;
  telnyxVoiceId: string;
}
export const listVoices = () =>
  apiFetch<{ voices: CatalogVoice[] }>('/assistant/voices', { auth: true }).then((d) => d.voices);
/** A short English sample of a card's voice, made by the provider's TTS once and cached by the server. */
export const getVoicePreview = (key: string) =>
  apiFetch<{ audio: string; contentType: string }>(`/assistant/voices/${encodeURIComponent(key)}/preview`, { auth: true });
/** Voice ids compare without regard to case ("AWS.Polly…" and "aws.Polly…" are the same voice). */
export const sameVoice = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

// ---- Tools ----
/**
 * Replaces the assistant's own tools. Pass only the non-shared ones: shared
 * tools are attached by reference and the server re-attaches them afterwards,
 * so including them here would be asking for a private copy.
 */
export const setTools = (tools: AssistantTool[]) =>
  apiFetch<{ assistant: AssistantConfig }>('/assistant/tools', {
    method: 'PUT',
    body: { tools },
    auth: true,
  }).then((d) => d.assistant);

/** Detaches a shared tool. The tool stays in the account library. */
export const detachTool = (toolId: string) =>
  apiFetch<{ assistant: AssistantConfig }>(`/assistant/tools/${toolId}`, {
    method: 'DELETE',
    auth: true,
  }).then((d) => d.assistant);

/** Calls a webhook tool for real with the arguments given. */
export const testTool = (
  toolId: string,
  args: Record<string, unknown>,
  dynamicVariables: Record<string, unknown> = {},
) =>
  apiFetch<{ result: ToolTestResult }>(`/assistant/tools/${toolId}/test`, {
    method: 'POST',
    body: { arguments: args, dynamic_variables: dynamicVariables },
    auth: true,
  }).then((d) => d.result);

// ---- Numbers ----
export function searchNumbers(params: { country?: string; area?: string; features?: string; type?: string; limit?: number }) {
  const q = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => { if (v != null && v !== '') q.set(k, String(v)); });
  return apiFetch<{ numbers: AvailableNumber[] }>(`/telnyx/numbers/available?${q.toString()}`, { auth: true }).then((d) => d.numbers);
}
export const listOwnedNumbers = () =>
  apiFetch<{ numbers: OwnedNumber[] }>('/telnyx/numbers/owned', { auth: true }).then((d) => d.numbers);
/** Verifies `apiKey` (or the stored key when omitted) and lists the numbers it owns. */
export const lookupOwnedNumbers = (apiKey?: string) =>
  apiFetch<{ numbers: OwnedNumber[] }>('/telnyx/numbers/lookup', { method: 'POST', body: apiKey ? { apiKey } : {}, auth: true }).then((d) => d.numbers);
export const buyNumber = (phone_number: string) =>
  apiFetch<any>('/telnyx/numbers/buy', { method: 'POST', body: { phone_number }, auth: true });
export const assignNumber = (phone_number: string) =>
  // textingWarning: connected for calls, but its texting profile could not be set (said in full, to show as it is).
  apiFetch<{ status: TelnyxStatus; textingWarning?: string | null }>('/telnyx/numbers/assign', { method: 'POST', body: { phone_number }, auth: true });
export const unassignNumber = (phone_number: string) =>
  apiFetch<{ status: TelnyxStatus }>('/telnyx/numbers/unassign', { method: 'POST', body: { phone_number }, auth: true });

export const BACKGROUND_AUDIO_OPTIONS = ['silence', 'office', 'coffee_shop'];
export const LANGUAGE_BOOST_OPTIONS = ['English', 'Spanish', 'French', 'German', 'None'];

// ---- Tools / Workflows helpers ----
export function toolLabel(t: AssistantTool): string {
  if (t.type === 'transfer') {
    const to = t.transfer?.targets?.[0]?.to || (t.transfer as any)?.to || '';
    return `Transfer${to ? ` → ${to}` : ''}`;
  }
  if (t.type === 'webhook') return `Webhook: ${t.webhook?.name || t.webhook?.url || 'unnamed'}`;
  if (t.type === 'hangup') return 'Hang up';
  if (t.type === 'send_dtmf') return 'Send keypad tones';
  if (t.type === 'handoff') return 'Hand off to another agent';
  if (t.type === 'refer') return 'SIP refer';
  // The knowledge base the documents and websites under Knowledge are searched in.
  if (t.type === 'retrieval') return 'Knowledge documents';
  return t.type;
}

/** What each tool type is for, in the words of someone running an office. */
export const TOOL_TYPE_INFO: Record<string, { label: string; blurb: string }> = {
  webhook: {
    label: 'Webhook',
    blurb: 'Call your own API mid-conversation — look something up, or report what the agent learned.',
  },
  transfer: {
    label: 'Transfer',
    blurb: 'Hand the live call to a real person on another number.',
  },
  hangup: {
    label: 'Hang up',
    blurb: 'Let the agent end the call itself once the conversation is finished.',
  },
  send_dtmf: {
    label: 'Keypad tones',
    blurb: 'Let the agent press phone keys, for navigating an IVR menu.',
  },
  handoff: {
    label: 'Handoff',
    blurb: 'Pass the conversation to a different AI agent that handles another specialism.',
  },
};

/** A blank, valid tool of the given type — what the editor starts from. */
export function blankTool(type: ToolType): AssistantTool {
  switch (type) {
    case 'webhook':
      return {
        type: 'webhook',
        webhook: {
          name: '',
          description: '',
          url: '',
          method: 'POST',
          headers: [],
          body_parameters: { type: 'object', properties: {}, required: [] },
          timeout_ms: 5000,
        },
      };
    case 'transfer':
      return { type: 'transfer', transfer: { targets: [{ name: '', to: '' }], custom_headers: [] } };
    case 'hangup':
      return { type: 'hangup', hangup: { description: '' } };
    case 'handoff':
      return { type: 'handoff', handoff: { ai_assistants: [], voice_mode: 'same' } };
    default:
      return { type };
  }
}

/**
 * The variables the backend actually sends when a call is answered, in the same
 * order the prompt tends to want them.
 *
 * Kept deliberately in step with ActivityService.callVariables — a picker that
 * offers a variable nothing populates is worse than no picker, because the
 * prompt then renders the braces out loud.
 */
export const LEAD_VARIABLES: Array<{ name: string; example: string }> = [
  { name: 'firstName', example: 'Dana' },
  { name: 'lastName', example: 'Whitfield' },
  { name: 'fullName', example: 'Dana Whitfield' },
  { name: 'email', example: 'dana@example.com' },
  { name: 'phone', example: '+15125550147' },
  { name: 'location', example: 'North Austin' },
  { name: 'budget', example: '450,000 to 600,000' },
  { name: 'bedrooms', example: '3' },
  { name: 'timeline', example: '3-6 months' },
  { name: 'financingStatus', example: 'pre-approved' },
  { name: 'temperature', example: 'warm' },
  { name: 'motivation', example: 'relocating for work' },
  { name: 'brokerage', example: 'Austin Home Advisors' },
  { name: 'leadId', example: 'a3f1…' },
  // The lead's memory across calls and texts (Qualification Questions).
  { name: 'knownInfo', example: '- Budget: 450,000 to 600,000\n- Location: North Austin' },
  { name: 'questionsToAsk', example: '1. House or condo?\n2. Are you working with an agent?' },
  { name: 'nextQuestion', example: 'House or condo?' },
  { name: 'conversationSummary', example: 'Prefers texts after 6pm. Deciding with their partner.' },
];

/** Kept on the assistant by the server (Qualification Questions) and filled per lead; never edited by hand. */
export const MANAGED_VARIABLES = new Set(['knownInfo', 'questionsToAsk', 'nextQuestion', 'conversationSummary']);

// ---- Tone: stored as a managed directive line on the prompt ----
export const TONE_DIRECTIVE: Record<string, string> = {
  Conversational: 'natural, warm and human-like',
  Professional: 'professional, polished and consultative',
  Friendly: 'friendly, casual and enthusiastic',
  Concise: 'concise, fast and direct, with a low word count',
};
const TONE_RE = /\n*Tone directive:.*$/m;
export function stripTone(instructions: string): string {
  return (instructions || '').replace(TONE_RE, '').trim();
}
export function extractTone(instructions: string): string | null {
  const m = (instructions || '').match(/Tone directive:\s*(\w+)/);
  return m && TONE_DIRECTIVE[m[1]] ? m[1] : null;
}
export function applyTone(prompt: string, tone: string): string {
  const base = stripTone(prompt);
  const desc = TONE_DIRECTIVE[tone];
  return desc ? `${base}\n\nTone directive: ${tone} — speak in a ${desc} manner.` : base;
}

// ---- Lead flow: where the lead is in its journey (strategy step vs follow-up) ----
export interface LeadFlowStep {
  index: number;
  channel: string;   // 'sms' | 'voice'
  action: string;    // 'send_sms' | 'ai_call' | ...
  after: { value: number; unit: string };
  state: 'done' | 'failed' | 'current' | 'pending' | 'skipped';
  outcome: string | null; // 'SMS sent' | 'SMS failed' | 'Answered' | 'No answer' | 'Voicemail' | 'Skipped' | 'Waiting' | …
  /** Why a step was skipped or is waiting, from the step log. */
  detail?: string | null;
}
export interface LeadFlow {
  phase: 'not_started' | 'strategy' | 'exited' | 'done';
  leadStatus: string;
  outcome: string; // best real-world result so far: 'Call answered' | 'SMS sent' | 'Exited strategy…' | …
  strategyName: string;
  stepsTotal: number;
  completed: number;
  currentStep: LeadFlowStep | null;
  steps: LeadFlowStep[];
  reason: string | null;
}
export const getLeadFlow = (id: string) => apiFetch<LeadFlow>(`/leads/${id}/flow`, { auth: true });
/** What the outreach and the follow-up sequences did for the lead, newest first (at most 200): the History tab. */
export const getLeadEvents = (id: string) => apiFetch<{ events: LeadEventRow[] }>(`/leads/${id}/events`, { auth: true });
/** Start the strategy now. A no-op server-side for a lead already contacted. */
export const enrollLead = (id: string) =>
  apiFetch<{ ok: boolean }>(`/leads/${id}/enroll`, { method: 'POST', auth: true });

// ---- Pausing and resuming a lead's outreach (an agent on their own leads, an admin on any) ----
export interface LeadOutreachState {
  paused: boolean;
  /** Set when a person paused it; null when the system did (a reply, a takeover) or it is not paused. */
  pausedAt: string | null;
  pausedBy: string | null;
  reason: string | null;
  canControl: boolean;
  /** Pausing would hold something. Missing from an older server: the button shows as before. */
  canPause?: boolean;
  /** Resuming would restart something, or lets outreach start once consent is recorded. */
  canResume?: boolean;
  /** Why neither applies, for the lead's page. */
  note?: string | null;
  /** Leads → Saved only: the page offers Start outreach (now or scheduled) instead of Resume. Missing from an older server. */
  notCalledYet?: boolean;
}
/** What a pause or resume would change (lines) and what to know (notes), shown before it happens. */
export interface OutreachPlan {
  lines: string[];
  notes: string[];
}
export const getLeadOutreach = (id: string) => apiFetch<LeadOutreachState>(`/leads/${id}/outreach`, { auth: true });
export const getOutreachPlan = (id: string, action: 'pause' | 'resume') =>
  apiFetch<OutreachPlan>(`/leads/${id}/outreach/${action}-plan`, { auth: true });
export const pauseLeadOutreach = (id: string, reason?: string) =>
  apiFetch<{ paused: true; sequences: number }>(`/leads/${id}/outreach/pause`, { method: 'POST', auth: true, body: reason ? { reason } : {} });
export const resumeLeadOutreach = (id: string) =>
  apiFetch<{ strategy: string; sequences: number; textBackRestored: boolean }>(`/leads/${id}/outreach/resume`, { method: 'POST', auth: true });

// ---- Messaging profile: where the number's replies go (QA M-2) ----
export type WebhookState = 'ours' | 'none' | 'elsewhere' | 'unknown';
export interface MessagingProfileOption {
  id: string;
  name: string;
  webhook: WebhookState;
}
export interface MessagingWebhookCheck {
  state: WebhookState;
  profileId: string;
  profileName: string;
  expectedUrl: string;
  currentHost: string;
}
/** The account's messaging profiles, for a key that may not be saved yet, and the one the number is on. */
export const lookupMessagingProfiles = (body: { apiKey?: string; fromNumber?: string }) =>
  apiFetch<{ profiles: MessagingProfileOption[]; numberProfileId: string }>('/telnyx/messaging-profiles/lookup', { method: 'POST', body, auth: true });
export const getMessagingWebhook = () => apiFetch<MessagingWebhookCheck>('/telnyx/messaging-webhook', { auth: true });
/** `replace` = the user agreed to replace the address another system uses now. */
export const pointMessagingWebhook = (replace: boolean) =>
  apiFetch<MessagingWebhookCheck>('/telnyx/messaging-webhook', { method: 'POST', body: { replace }, auth: true });
