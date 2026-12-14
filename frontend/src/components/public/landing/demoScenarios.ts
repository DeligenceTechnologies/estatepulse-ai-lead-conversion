import { Building2, CalendarCheck, ClipboardCheck, History, House, KeyRound, PhoneMissed, Tag, type LucideIcon } from 'lucide-react';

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
  | 'viewing-booking'
  | 'missed-call'
  | 'old-lead'
  | 'new-inquiry'
  | 'rental'
  | 'post-viewing';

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
    description: 'The AI understands buyer requirements, preferred location, budget, property type, and purchase timeline.',
    icon: House,
    live: true,
  },
  {
    id: 'seller-qualification',
    label: 'Seller Lead Qualification',
    description: 'The AI understands property details, selling intent, and expected selling timeline.',
    icon: Tag,
    live: false,
  },
  {
    id: 'viewing-booking',
    label: 'Property Viewing & Appointment Booking',
    description: 'The AI discusses property interest and helps coordinate a viewing.',
    icon: CalendarCheck,
    live: false,
  },
  {
    id: 'missed-call',
    label: 'Missed Call Recovery',
    description: 'The AI reconnects with a prospect and understands their original inquiry.',
    icon: PhoneMissed,
    live: false,
  },
  {
    id: 'old-lead',
    label: 'Old Lead Follow-up',
    description: 'The AI reconnects with an older lead and checks their current interest.',
    icon: History,
    live: false,
  },
  {
    id: 'new-inquiry',
    label: 'New Property Inquiry',
    description: 'The AI handles initial property questions and understands the prospect’s requirements.',
    icon: Building2,
    live: false,
  },
  {
    id: 'rental',
    label: 'Rental & Tenant Inquiry',
    description: 'The AI handles rental-related questions and understands tenant requirements.',
    icon: KeyRound,
    live: false,
  },
  {
    id: 'post-viewing',
    label: 'Post-Viewing Follow-up',
    description: 'The AI collects feedback after a property viewing and identifies the next steps.',
    icon: ClipboardCheck,
    live: false,
  },
];

/** The form opens on the scenario the demo call runs today. */
export const DEFAULT_SCENARIO: ScenarioId = 'buyer-qualification';

export function scenarioById(id: ScenarioId): DemoScenario {
  return SCENARIOS.find((s) => s.id === id) ?? SCENARIOS[0];
}
