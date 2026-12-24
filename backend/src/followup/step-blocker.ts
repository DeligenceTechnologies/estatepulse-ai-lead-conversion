import { leadZone } from '@/common/utils/lead-timezone';
import { nextLeadContactAt, type QuietHours } from '@/common/utils/quiet-hours';
import { outboundGate, type ConsentPolicy, type OutboundFacts } from '@/compliance/outbound-gate';
import { contactOnlyRefusal, destinationRefusal } from '@/telnyx/destinations';
import type { SenderReadiness } from '@/telnyx/sender-readiness';

/**
 * Why the step a running lead waits for cannot go out when it comes due, known now, so the list
 * says it from the day the lead joins instead of the runner finding out on the step's day. The
 * same rules the runner and the call worker apply at send time (sender-readiness, the outbound
 * gate, the countries the office contacts, the lead's time zone), in the order they apply them.
 * Null when nothing known now stands in the way.
 *
 * Not here: what can only be told at send time (today's limit, quiet hours, a chat going on), and
 * what ends the sequence by itself (an opt-out, a booking), which stops the enrolment as it happens.
 */
export interface StepBlockerFacts {
  channel: 'sms' | 'voice';
  office: SenderReadiness;
  lead: Omit<OutboundFacts, 'suppressed' | 'meetingAhead'> & { phone: string | null; normalizedPhone: string | null; timezone: string | null };
  policy: ConsentPolicy;
  /** The countries the office contacts (orgContactCountries). */
  countries: readonly string[];
  rules: { quiet?: QuietHours; skipDays: number[] };
  now: Date;
}

export function stepBlocker(f: StepBlockerFacts): string | null {
  const office = f.office[f.channel];
  if (office) return office.reason;
  const verdict = outboundGate({ ...f.lead, suppressed: false, meetingAhead: false }, { channel: f.channel, purpose: 'sequence', policy: f.policy });
  if (!verdict.ok && verdict.action !== 'end') return verdict.reason;
  if (f.lead.phone) {
    const refused = contactOnlyRefusal(f.lead.phone, f.channel) ?? destinationRefusal(f.lead.phone, f.countries);
    // An undialable number is the time zone's to say ("no usable phone"), as in the runner. Unlike the
    // other blocks this one does not wait: on the step's day the runner ends the sequence (and flags the lead).
    // Test mode only holds the step (the runner waits on it), so it says so and nothing more.
    if (refused?.kind === 'test_only') return refused.reason;
    if (refused && refused.kind !== 'invalid') return `${refused.reason}. Unless that changes first, the sequence ends at this step`;
  }
  const window = nextLeadContactAt(leadZone(f.lead), f.rules, f.now);
  if (!window.allowedAt) return window.reason;
  return null;
}
