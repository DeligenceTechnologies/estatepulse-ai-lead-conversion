import type { AssistantTool } from './assistantApi';

/**
 * The tools RealtyVA itself puts on the AI. They are added and removed by their own switches, so
 * the Tools list shows them without a delete button: removing one there breaks the feature until
 * its switch is turned off and on again.
 *
 * - Callbacks and outcomes: schedule_callback, schedule_text, record_outcome, get_meeting
 *   (backend: telnyx/tools/call-tools.ts, CALL_TOOL_NAMES). With that switch off the opt-out tool stays.
 * - Live transfer: transfer_to_agent (the same list).
 * - In-call booking: check_availability, book_appointment (calendar/booking/in-call-booking-settings.service.ts).
 * - Knowledge documents and websites: the `retrieval` tool (telnyx/assistant.service.ts, setRetrieval).
 * - Ending a call: the `hangup` tool, which the server puts back before the next call (ensureCallSetup).
 */
const APP_WEBHOOK_NAMES = new Set([
  'schedule_callback',
  'schedule_text',
  'record_outcome',
  'get_meeting',
  'transfer_to_agent',
  'check_availability',
  'book_appointment',
]);

/** A webhook pointing at this app's own tool endpoints, on any host it was ever reachable at. */
const APP_WEBHOOK_URL = /\/tools\/telnyx\/(outcome|booking)\//;

export type AppToolOwner = 'callbacks' | 'transfer' | 'booking' | 'knowledge' | 'hangup';

/** Which part of the app a tool belongs to, or null for a tool the office added itself. */
export function appToolOwner(tool: AssistantTool): AppToolOwner | null {
  const type = String(tool.type);
  if (type === 'hangup') return 'hangup';
  if (type === 'retrieval') return 'knowledge';
  if (type !== 'webhook') return null;
  const name = tool.webhook?.name ?? '';
  const url = tool.webhook?.url ?? '';
  if (!APP_WEBHOOK_NAMES.has(name) && !APP_WEBHOOK_URL.test(url)) return null;
  if (name === 'transfer_to_agent') return 'transfer';
  if (name === 'check_availability' || name === 'book_appointment' || /\/tools\/telnyx\/booking\//.test(url)) return 'booking';
  return 'callbacks';
}

/** Where a built-in tool is turned on and off, for its tooltip. */
export const APP_TOOL_MANAGED_BY: Record<AppToolOwner, string> = {
  callbacks: 'Added by "Callbacks and outcomes". Turning that off removes it, except the tool that records "don\'t contact me", which always stays.',
  transfer: 'Added by "Live transfer to an agent". Turn that off to remove it.',
  booking: 'Added by "In-call booking". Turn that off to remove it.',
  knowledge: 'The AI searches your documents and websites under Knowledge with this. To stop it using one, remove it there.',
  hangup: 'The AI needs this to end a call. If it is missing, the app adds it again before the next call.',
};

/** The question asked before a tool the office added itself is removed. */
export const removeToolQuestion = (label: string): string => `Remove "${label}"? The AI can no longer use it.`;
