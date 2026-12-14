import {StatusPill} from '@/components/ui';
import {duration} from '@/lib/format';

/** Why a homepage demo request was not dialed (refusal_reason). */
export const REASON: Record<string, string> = {
  bot: 'Bot',
  unavailable: 'Demo off',
  invalid_name: 'Invalid name',
  invalid_company: 'Invalid company',
  invalid_phone: 'Invalid number',
  country: 'Country not allowed',
  captcha: 'Captcha failed',
  ip_limit: 'Visitor limit',
  number_limit: 'Number limit',
  daily_limit: 'Daily limit',
  dial_failed: 'Dial failed',
};

/** Telnyx hangup_cause, for a call nobody talked on. */
export const HANGUP: Record<string, string> = {
  normal_clearing: 'Hung up',
  timeout: 'No answer',
  no_answer: 'No answer',
  busy: 'Busy',
  user_busy: 'Busy',
  call_rejected: 'Declined',
  unallocated_number: 'Invalid number',
};

export interface DemoResultFields {
  outcome: string;
  reason: string | null;
  answered: boolean;
  ended: boolean;
  durationSeconds: number | null;
  hangupCause: string | null;
}

/** One request's result as a pill: talked / no answer / ringing / why it was not dialed. */
export const DemoResult = ({r}: {r: DemoResultFields}) => {
  if (r.outcome === 'refused') return <StatusPill tone="neutral">{REASON[r.reason ?? ''] ?? 'Not dialed'}</StatusPill>;
  if (r.outcome === 'failed') return <StatusPill tone="bad">Dial failed</StatusPill>;
  if (r.answered) return r.ended ? <StatusPill tone="good">Talked {duration(r.durationSeconds ?? 0)}</StatusPill> : <StatusPill tone="info">On the call</StatusPill>;
  if (!r.ended) return <StatusPill tone="info">Ringing</StatusPill>;
  return <StatusPill tone="warn">{HANGUP[r.hangupCause ?? ''] ?? 'Not answered'}</StatusPill>;
};
