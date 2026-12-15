import {
  Building2,
  CalendarCheck,
  History,
  House,
  KeyRound,
  Phone,
  PhoneForwarded,
  Sparkles,
  Tag,
  Users,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { api, type DemoScenarioOption } from '../../../lib/api';

/**
 * The real estate scenarios a visitor can pick in the demo call form (DemoCallModal.tsx).
 *
 * They come from the server (GET /demo-call/scenarios, the demo_scenarios table), so a scenario is
 * added, reworded or turned off there with no change here. All this file knows is how to draw a
 * scenario's icon by name.
 */
export type DemoScenario = DemoScenarioOption;

const ICONS: Record<string, LucideIcon> = {
  house: House,
  tag: Tag,
  building: Building2,
  key: KeyRound,
  history: History,
  'phone-forwarded': PhoneForwarded,
  calendar: CalendarCheck,
  users: Users,
  zap: Zap,
  sparkles: Sparkles,
  phone: Phone,
};

/** A scenario's icon by its name; a phone for a name this page does not know. */
export function scenarioIcon(name: string | undefined): LucideIcon {
  return (name && ICONS[name]) || Phone;
}

/** A scenario by slug, or the first (the form's default). */
export function scenarioBySlug(scenarios: readonly DemoScenario[], slug: string): DemoScenario | undefined {
  return scenarios.find((s) => s.slug === slug);
}

/** Loaded once per page: every "Experience AI Agent" button shares the same request. */
let loading: Promise<DemoScenario[]> | null = null;

export function loadDemoScenarios(): Promise<DemoScenario[]> {
  loading ??= api
    .demoScenarios()
    .then((r) => (Array.isArray(r?.scenarios) ? r.scenarios : []))
    .catch((err: unknown) => {
      // Asked again next time the dialog opens.
      loading = null;
      throw err;
    });
  return loading;
}
