import { phoneError } from '../../lib/validation';
import { webUrlError } from '../../lib/webUrl';

/** The AI Settings page's tabs. */
export type AgentTab = 'agent' | 'outreach' | 'voice' | 'qualify' | 'data' | 'compliance';

/** Where a field's problem is: the tab it is on, the input's id, and whether it is folded under Advanced. */
export interface AgentFormProblem {
  tab: AgentTab;
  field: string;
  message: string;
  advanced?: boolean;
}

/** The input ids handleSave focuses when one of them is wrong. */
export const AGENT_FIELD = {
  maxCallMins: 'agent-max-call-mins',
  fallback: 'agent-fallback-destination',
  idleReply: 'agent-idle-reply-secs',
  idleTimeout: 'agent-idle-timeout-secs',
  eotTimeout: 'agent-eot-timeout-ms',
  variablesUrl: 'agent-variables-webhook-url',
} as const;

/** Where a failed call goes: blank (hang up), a SIP address, or a number with its country code. */
export const fallbackDestinationError = (raw: string): string | null =>
  /^sip:[^\s@]+@[^\s@]+$/i.test(raw.trim()) ? null : phoneError(raw, { label: 'Fallback number', required: false });

const wholeIn = (value: number, min: number, max: number): boolean => Number.isInteger(value) && value >= min && value <= max;

export interface AgentFormValues {
  maxCallMins: number;
  fallbackDestination: string;
  userIdleReplySecs: number;
  userIdleSecs: number;
  eotTimeoutMs: number;
  dynamicVarsWebhook: string;
  /** While the agent answers texts the lead-details URL is RealtyVA's, not the owner's, and is not saved from here. */
  smsEnabled: boolean;
}

/**
 * The first field Save changes cannot send, in the order the tabs show them.
 * The ranges match the inputs' own min and max.
 */
export function firstAgentProblem(v: AgentFormValues): AgentFormProblem | null {
  if (!wholeIn(v.maxCallMins, 1, 120)) {
    return { tab: 'voice', field: AGENT_FIELD.maxCallMins, message: 'Max call length must be a whole number of minutes from 1 to 120.' };
  }
  const fallback = fallbackDestinationError(v.fallbackDestination);
  if (fallback) return { tab: 'voice', field: AGENT_FIELD.fallback, message: fallback };
  if (!wholeIn(v.userIdleReplySecs, 0, 120)) {
    return { tab: 'voice', field: AGENT_FIELD.idleReply, message: '"Check in after silence" must be a whole number of seconds from 0 to 120.' };
  }
  if (!wholeIn(v.userIdleSecs, 0, 120)) {
    return {
      tab: 'voice',
      field: AGENT_FIELD.idleTimeout,
      advanced: true,
      message: 'Idle timeout must be a whole number of seconds from 0 to 120 (0 turns it off).',
    };
  }
  if (!wholeIn(v.eotTimeoutMs, 500, 15000)) {
    return {
      tab: 'voice',
      field: AGENT_FIELD.eotTimeout,
      advanced: true,
      message: 'End-of-turn timeout must be a whole number of milliseconds from 500 to 15,000.',
    };
  }
  if (!v.smsEnabled) {
    const url = webUrlError(v.dynamicVarsWebhook, { label: 'The lead details URL', required: false });
    if (url) return { tab: 'data', field: AGENT_FIELD.variablesUrl, message: url };
  }
  return null;
}
