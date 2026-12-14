import { Building2, CalendarCheck, History, House, PhoneForwarded, Tag, Zap, type LucideIcon } from 'lucide-react';

/**
 * The real estate scenarios a visitor can pick in the demo call form (DemoCallModal.tsx).
 *
 * The pick only lives in the form for now. The demo call itself (backend: demo-call) always runs the
 * buyer conversation, and its API refuses fields it does not know, so the scenario is not sent.
 * `live` says which scenarios the call really runs; the form tells the visitor when theirs is not one.
 * When the backend learns a scenario, set `live: true` on it (see DemoCallModal's submit).
 */
export type ScenarioId =
  | 'buyer-qualification'
  | 'seller-qualification'
  | 'follow-up'
  | 'appointment-scheduling'
  | 'call-transfer'
  | 'property-inquiry'
  | 'live-actions';

export interface DemoScenario {
  id: ScenarioId;
  label: string;
  description: string;
  icon: LucideIcon;
  /** True when the demo call runs this scenario today. */
  live: boolean;
}

export const SCENARIOS: readonly DemoScenario[] = [
  {
    id: 'buyer-qualification',
    label: 'Buyer Lead Qualification',
    description: 'AI understands the buyer’s budget, preferred location, property type, financing status, and purchasing timeline.',
    icon: House,
    live: true,
  },
  {
    id: 'seller-qualification',
    label: 'Seller Lead Qualification',
    description: 'AI understands property location, estimated value expectations, selling timeline, and seller motivation.',
    icon: Tag,
    live: false,
  },
  {
    id: 'follow-up',
    label: 'Lead Follow-up & Nurturing',
    description: 'AI reconnects with old or unresponsive leads, checks their interest, and identifies the next step.',
    icon: History,
    live: false,
  },
  {
    id: 'appointment-scheduling',
    label: 'Appointment Scheduling',
    description: 'AI checks availability, books property viewings or consultations, and sends confirmations.',
    icon: CalendarCheck,
    live: false,
  },
  {
    id: 'call-transfer',
    label: 'Live Call Transfer to Agent',
    description: 'AI understands when a caller needs a human agent and transfers the call with relevant context.',
    icon: PhoneForwarded,
    live: false,
  },
  {
    id: 'property-inquiry',
    label: 'Property-Specific Inquiry',
    description:
      'AI answers questions about a specific listing using property information, pricing, amenities, and availability from its knowledge base.',
    icon: Building2,
    live: false,
  },
  {
    id: 'live-actions',
    label: 'Real-Time Actions During Calls',
    description:
      'Experience how RealtyVA schedules meetings, transfers calls, sends SMS, updates CRM records, and handles do-not-contact requests during conversations.',
    icon: Zap,
    live: false,
  },
];

/** The form opens on the scenario the demo call runs today. */
export const DEFAULT_SCENARIO: ScenarioId = 'buyer-qualification';

export function scenarioById(id: ScenarioId): DemoScenario {
  return SCENARIOS.find((s) => s.id === id) ?? SCENARIOS[0];
}
