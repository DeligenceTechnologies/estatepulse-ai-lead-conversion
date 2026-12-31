import { withCurrentMarkers } from '../prompt-markers';

/**
 * The assistant's call-outcome tools: schedule_callback (an exact time the
 * lead asked to be called back), schedule_text (a time they asked to be
 * texted), record_outcome (a clear "no", "stop contacting me" or wrong
 * number) and get_meeting (the meeting they already have, with the links to
 * move or cancel it). They work on a call and in a text chat.
 */

export interface CallToolsSettings {
  /** The assistant has the tools; off removes them from Telnyx. */
  enabled: boolean;
  /** After a call on which a callback was set, text the lead the time. */
  confirmSms: boolean;
  /** {{firstName}}, {{callbackTime}} and the other lead variables are filled in. */
  confirmMessage: string;
  /** A callback the lead does not answer is called again this many minutes later… */
  retryMinutes: number;
  /** …this many times (0: not at all), before the lead goes to the no-answer follow-up. */
  retryAttempts: number;
  /** The AI may promise a text at the time the lead asks ("message me in 10 minutes"); off, it asks them to text back instead. */
  textBack: boolean;
  /** What that text says. {{firstName}}, {{brokerage}} and the other lead variables are filled in. */
  textBackMessage: string;
}

export const DEFAULT_RETRY_MINUTES = 15;
export const RETRY_MINUTES_MIN = 5;
export const RETRY_MINUTES_MAX = 240;
export const DEFAULT_RETRY_ATTEMPTS = 1;
export const RETRY_ATTEMPTS_MAX = 3;

const whole = (value: unknown, min: number, max: number, fallback: number): number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : fallback;

/** What was created on Telnyx for them; only the token's hash is kept here. */
export interface CallToolsTelnyx {
  tokenHash: string;
  secretId: string;
  secretIdentifier: string;
  toolIds: string[];
  assistantId: string;
  /** The API base the tools point at; a new one (a new tunnel, a new domain) provisions them again. */
  url: string;
  /** CALL_TOOLS_VERSION they were created with; an older one is provisioned again. */
  version?: number;
  /** Every tool (the switch on), or only the opt-out (off); unset is from before the switch kept one. */
  full?: boolean;
  /** The live-transfer triggers the transfer tool was provisioned with ('hot', 'request', both), or '' / unset for none. */
  transfer?: string;
}

/** When the AI puts a lead through to an agent: a ready ("hot") lead, one who asks for a person, or both. */
export interface TransferTriggers {
  onHotLead: boolean;
  onRequest: boolean;
}

/** The triggers as stored with what was provisioned; '' when the transfer tool is off. */
export const transferKey = (t: TransferTriggers | null): string => (t ? [t.onHotLead ? 'hot' : '', t.onRequest ? 'request' : ''].filter(Boolean).join(',') : '');

/** The triggers a stored key stands for; null when the transfer tool is not on the assistant. */
export const transferTriggersOf = (key: string | null | undefined): TransferTriggers | null => {
  const parts = (key ?? '').split(',');
  const t = { onHotLead: parts.includes('hot'), onRequest: parts.includes('request') };
  return t.onHotLead || t.onRequest ? t : null;
};

/** Bump when callToolDefinitions or the prompt section changes, so every assistant gets the new ones. */
export const CALL_TOOLS_VERSION = 9;

export type StoredCallTools = Partial<CallToolsSettings> & { telnyx?: CallToolsTelnyx | null };

export const DEFAULT_CONFIRM_MESSAGE =
  "Thanks {{firstName}}! I'll call you back on {{callbackTime}}. If another time suits you better, just reply here.";

export const CONFIRM_MESSAGE_MAX_CHARS = 320;

export const DEFAULT_TEXT_BACK_MESSAGE = "Hi {{firstName}}, it's {{brokerage}} again, following up as you asked. Is now a better time to chat?";

/** The greeting of the callback call itself, instead of the assistant's first-call greeting. */
export const CALLBACK_GREETING =
  "Hi {{firstName}}, it's the AI assistant from {{brokerage}}, calling you back as you asked. Is now still a good time?";

export function callToolsSettings(raw: unknown): CallToolsSettings & { telnyx: CallToolsTelnyx | null } {
  const v = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as StoredCallTools) : {};
  return {
    enabled: typeof v.enabled === 'boolean' ? v.enabled : true,
    confirmSms: typeof v.confirmSms === 'boolean' ? v.confirmSms : true,
    confirmMessage: typeof v.confirmMessage === 'string' && v.confirmMessage.trim() ? v.confirmMessage.trim() : DEFAULT_CONFIRM_MESSAGE,
    retryMinutes: whole(v.retryMinutes, RETRY_MINUTES_MIN, RETRY_MINUTES_MAX, DEFAULT_RETRY_MINUTES),
    retryAttempts: whole(v.retryAttempts, 0, RETRY_ATTEMPTS_MAX, DEFAULT_RETRY_ATTEMPTS),
    textBack: typeof v.textBack === 'boolean' ? v.textBack : true,
    textBackMessage: typeof v.textBackMessage === 'string' && v.textBackMessage.trim() ? v.textBackMessage.trim() : DEFAULT_TEXT_BACK_MESSAGE,
    telnyx: v.telnyx?.tokenHash ? v.telnyx : null,
  };
}

export const CALL_TOOLS_PROMPT_START = '[RealtyVA: callbacks and outcomes — added by "Callbacks and outcomes" in AI Settings; turn it off there to remove]';
export const CALL_TOOLS_PROMPT_END = '[End of RealtyVA callbacks and outcomes]';

/** With the switch off: only the opt-out, so "stop calling me" is recorded on the call whatever else is off. */
function optOutSection(): string {
  return [
    CALL_TOOLS_PROMPT_START,
    '# Opting out',
    '- If the lead asks us to stop calling or texting them, or not to contact them again, call record_outcome with do_not_contact at once. Then apologise for the bother, confirm they will not be contacted again, and say goodbye. Never argue or try to change their mind.',
    CALL_TOOLS_PROMPT_END,
  ].join('\n');
}

/** The live-transfer rules; only with the transfer tool on the assistant. */
function transferLines(t: TransferTriggers): string[] {
  const when = [
    t.onHotLead
      ? 'the lead is ready to move: pre-approved or paying cash with a budget, and wanting to see a home or meet an agent soon (for example "pre-approved for 600k, can I see it Saturday?")'
      : '',
    t.onRequest ? 'the lead asks to speak with a real person or an agent' : '',
  ].filter(Boolean);
  return [
    '# Live transfer to an agent (phone calls only)',
    `- On a phone call, when ${when.join(', or when ')}, call transfer_to_agent with what you learned (budget, location, pre_approved, showing, a one-line summary). Do not ask for permission first; just say you will connect them.`,
    '- If it returns ok, say nothing more: the lead is put on hold and an agent is rung. If it returns not ok, do what its "say" tells you: usually, offer to book a time with an agent, and if booking is not possible, a callback.',
    '- Never call it in a text chat, never more than once on a call, and never promise that an agent will answer.',
  ];
}

export function callToolsSection(full = true, transfer: TransferTriggers | null = null): string {
  if (!full) return optOutSection();
  return [
    CALL_TOOLS_PROMPT_START,
    '# Callbacks and outcomes',
    '- If the lead is busy or asks to be called at another time, call schedule_callback: with day and time for a clock time ("tomorrow at 5"), with in_minutes for a delay ("in 5 minutes", "after an hour"), or with nothing if they named no time ("try me later"). Read back the returned "spoken" time, then say goodbye. If the result is not ok, offer the time it suggests. Never promise a callback without it. In a text chat, a lead who asks for a call ("call me", "call me now", "can you call me in 10 min") gets schedule_callback the same way, with in_minutes 2 for "now" or "right away": confirm the time in your reply.',
    '- If the lead asks to be texted or messaged later ("message me in 2 minutes", "text me tomorrow at 10"), call schedule_text the same way: day and time, in_minutes, or nothing. If they want to continue over text now ("message me right away", "let\'s chat on text", "send it now"), call schedule_text with in_minutes 1: the text arrives as soon as this call ends, and you carry on the conversation there. Confirm the returned "spoken" time in your reply. If the result is not ok, do what its "say" tells you. Never promise a text without it. A call later is schedule_callback and a text later is schedule_text; if a lead texting you only says "later", ask whether a text or a call suits them.',
    '- If the lead mentions a meeting they have with us, or wants to move or cancel one, call get_meeting first and do what its "say" tells you. Never book a second meeting, and never say you moved or cancelled one yourself: the lead does that with the link it returns.',
    '- If the lead clearly says they are not interested or have already bought, call record_outcome with not_interested. If they ask us to stop calling or texting them, use do_not_contact. If this is not the person we wanted, or they never asked about buying a home, use wrong_number. Only on a clear statement, never on a guess. Then say one short, polite goodbye. Never argue or try to change their mind after do_not_contact.',
    '- If {{callback_due}} is yes, this call is the callback they asked for ({{callback_time}}). They have just heard that you are calling back, so go straight to helping them.',
    '- If {{call_context}} is not empty, it is why we are calling them this time. Let it guide the conversation, without reading it out.',
    ...(transfer && transferKey(transfer) ? transferLines(transfer) : []),
    CALL_TOOLS_PROMPT_END,
  ].join('\n');
}

export function withoutCallToolsSection(instructions: string): string {
  instructions = withCurrentMarkers(instructions);
  const start = instructions.indexOf(CALL_TOOLS_PROMPT_START);
  if (start < 0) return instructions;
  const endAt = instructions.indexOf(CALL_TOOLS_PROMPT_END, start);
  const end = endAt < 0 ? instructions.length : endAt + CALL_TOOLS_PROMPT_END.length;
  const before = instructions.slice(0, start).replace(/\n{1,2}$/, '');
  const after = instructions.slice(end).replace(/^\n/, '');
  const rest = after ? `${before}\n${after}` : before;
  // Every copy, not only the first: an assistant can hold the section twice (see prompt-markers.spec.ts).
  return rest.includes(CALL_TOOLS_PROMPT_START) ? withoutCallToolsSection(rest) : rest;
}

export function withCallToolsSection(instructions: string, full = true, transfer: TransferTriggers | null = null): string {
  const base = withoutCallToolsSection(instructions ?? '').replace(/\s+$/, '');
  const section = callToolsSection(full, transfer);
  return base ? `${base}\n\n${section}` : section;
}

/** The names our call tools go by on the assistant; Telnyx allows one webhook tool per name. */
export const CALL_TOOL_NAMES = ['schedule_callback', 'schedule_text', 'record_outcome', 'get_meeting', 'transfer_to_agent'];

export const OUTCOMES = ['not_interested', 'do_not_contact', 'wrong_number'] as const;
export type Outcome = (typeof OUTCOMES)[number];

/**
 * The four tools as Telnyx webhook tools. lead_id, call_control_id and
 * end_user are preset: filled by Telnyx, out of the model's reach, which is
 * what ties a request to one live call or one chat.
 */
export function callToolDefinitions(apiUrl: string, secretIdentifier: string, full = true, transfer = false) {
  const shared = {
    method: 'POST',
    headers: [{ name: 'Authorization', value: `Bearer {{#integration_secret}}${secretIdentifier}{{/integration_secret}}` }],
    preset_body_fields: { lead_id: '{{leadId}}', call_control_id: '{{call_control_id}}', end_user: '{{telnyx_end_user_target}}' },
  };
  if (!full) {
    return [
      {
        type: 'webhook',
        display_name: 'RealtyVA: opt-out',
        timeout_ms: 10000,
        webhook: {
          ...shared,
          name: 'record_outcome',
          description:
            'Record that the lead asked us to stop calling or texting them (`do_not_contact`), the moment they say it. ' +
            'Then apologise, confirm they will not be contacted again, and say goodbye.',
          url: `${apiUrl}/tools/telnyx/outcome/record`,
          body_parameters: {
            type: 'object',
            properties: {
              outcome: { type: 'string', enum: ['do_not_contact'], description: 'Always do_not_contact.' },
              note: { type: 'string', description: 'Their words, briefly.' },
            },
            required: ['outcome'],
          },
        },
      },
    ];
  }
  const transferTool = {
    type: 'webhook',
    display_name: 'RealtyVA: transfer to an agent',
    timeout_ms: 15000,
    webhook: {
      ...shared,
      name: 'transfer_to_agent',
      description:
        'On a phone call only: put the lead through to one of our agents now, when they are ready to move or ask for a ' +
        'person. Pass `reason` and what you learned. On ok, say nothing more: the lead is put on hold while agents are ' +
        'rung. On not ok, do what `say` tells you.',
      url: `${apiUrl}/tools/telnyx/outcome/transfer`,
      body_parameters: {
        type: 'object',
        properties: {
          reason: { type: 'string', enum: ['hot_lead', 'requested_agent'], description: 'hot_lead: ready to move; requested_agent: asked for a person.' },
          budget: { type: 'string', description: 'Their budget or price range as they said it, e.g. "$600k".' },
          location: { type: 'string', description: 'Where they want to buy: city, neighborhood or ZIP code.' },
          pre_approved: { type: 'boolean', description: 'They said they are pre-approved for a mortgage, or paying cash.' },
          showing: { type: 'string', description: 'When they want to see a home, as they said it, e.g. "Saturday morning".' },
          summary: { type: 'string', description: 'One short sentence on what they want, for the agent.' },
        },
        required: ['reason'],
      },
    },
  };
  return [
    ...(transfer ? [transferTool] : []),
    {
      type: 'webhook',
      display_name: 'RealtyVA: schedule a callback',
      timeout_ms: 10000,
      webhook: {
        ...shared,
        name: 'schedule_callback',
        description:
          'Schedule a call back at the time the lead asks for, when they are busy now or want to talk later. For a clock ' +
          'time pass `day` (YYYY-MM-DD, "today", "tomorrow" or a weekday name) and `time` (24-hour HH:MM). For a delay ' +
          '("in 5 minutes", "after an hour", "in two hours") pass only `in_minutes`; "now" or "right away" (asked in a text chat) ' +
          'is `in_minutes` 2. Pass nothing if they named no time. ' +
          'Read back the returned `spoken` time. If the result is not ok, offer the suggested time instead.',
        url: `${apiUrl}/tools/telnyx/outcome/callback`,
        body_parameters: {
          type: 'object',
          properties: {
            day: { type: 'string', description: 'YYYY-MM-DD, "today", "tomorrow" or a weekday name. Omit if they named no day.' },
            time: { type: 'string', description: 'The time they asked for, 24-hour HH:MM, e.g. 17:00. Omit if they named no time.' },
            in_minutes: { type: 'integer', description: 'A delay they asked for instead of a clock time, in minutes: "in 5 minutes" is 5, "after an hour" is 60, "now" is 2.' },
            note: { type: 'string', description: 'Why they want the callback, in a few words, if they said.' },
          },
          required: [],
        },
      },
    },
    {
      type: 'webhook',
      display_name: 'RealtyVA: schedule a text',
      timeout_ms: 10000,
      webhook: {
        ...shared,
        name: 'schedule_text',
        description:
          'Schedule a text message to the lead at the time they ask to be texted or messaged later ("message me in 2 ' +
          'minutes", "text me tomorrow at 10"). For a clock time pass `day` (YYYY-MM-DD, "today", "tomorrow" or a ' +
          'weekday name) and `time` (24-hour HH:MM). For a delay pass only `in_minutes`. "Right away", "now" or "let\'s ' +
          'continue on text" is `in_minutes` 1: the text goes out as soon as the call ends. Pass nothing if they named no ' +
          'time. Confirm the returned `spoken` time. If the result is not ok, do what its `say` tells you.',
        url: `${apiUrl}/tools/telnyx/outcome/text`,
        body_parameters: {
          type: 'object',
          properties: {
            day: { type: 'string', description: 'YYYY-MM-DD, "today", "tomorrow" or a weekday name. Omit if they named no day.' },
            time: { type: 'string', description: 'The time they asked for, 24-hour HH:MM, e.g. 17:00. Omit if they named no time.' },
            in_minutes: { type: 'integer', description: 'A delay they asked for instead of a clock time, in minutes: "in 2 minutes" is 2, "after an hour" is 60.' },
            note: { type: 'string', description: 'Why they want the text later, in a few words, if they said.' },
          },
          required: [],
        },
      },
    },
    {
      type: 'webhook',
      display_name: 'RealtyVA: record the outcome',
      timeout_ms: 10000,
      webhook: {
        ...shared,
        name: 'record_outcome',
        description:
          'Record how the conversation ended, only when the lead says it clearly: `not_interested` (they do not want to ' +
          'buy, or already bought), `do_not_contact` (they ask us to stop calling or texting them) or `wrong_number` ' +
          '(not the person we wanted, or they never asked about a home). Then say one short, polite goodbye.',
        url: `${apiUrl}/tools/telnyx/outcome/record`,
        body_parameters: {
          type: 'object',
          properties: {
            outcome: { type: 'string', enum: [...OUTCOMES], description: 'What the lead said.' },
            note: { type: 'string', description: 'Their words, briefly.' },
          },
          required: ['outcome'],
        },
      },
    },
    {
      type: 'webhook',
      display_name: 'RealtyVA: look up their meeting',
      timeout_ms: 10000,
      webhook: {
        ...shared,
        name: 'get_meeting',
        description:
          'Look up the meeting the lead already has with us, when they mention it or want to move or cancel it. Returns ' +
          '`meeting` (when, to read out), `with` (the agent), `reschedule_link` and `cancel_link`, or `meeting: null` when ' +
          'they have none. Do what its `say` tells you.',
        url: `${apiUrl}/tools/telnyx/outcome/meeting`,
        body_parameters: {
          type: 'object',
          properties: {
            wants: { type: 'string', enum: ['ask', 'move', 'cancel'], description: 'What the lead wants: to ask about it, move it or cancel it.' },
          },
          required: [],
        },
      },
    },
  ];
}
