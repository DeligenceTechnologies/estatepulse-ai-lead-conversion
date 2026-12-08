import type React from 'react';
import { Globe, Webhook } from 'lucide-react';

/**
 * Every tool the home page says RealtyVA connects to. Only providers with a
 * working adapter in the backend (backend/src/integrations/adapters) that are
 * live in the app's Integrations page belong here: Follow Up Boss, Typeform and
 * BoldTrail sit under "Coming soon" there, so they stay off until they ship.
 * The plug board reads this list; the FAQ's sources answer must match it.
 *
 * Logos are the providers' own marks from Nango's catalog, saved in
 * public/logos so the page does not depend on another site at runtime.
 */
export type IntegrationKind = 'source' | 'crm' | 'calendar' | 'messaging';

export interface Integration {
  name: string;
  /** Path under public/, or none for generic tiles drawn with an icon. */
  logo?: string;
  Icon?: React.FC<{ className?: string }>;
  kinds: IntegrationKind[];
  /** What it does once plugged in, in a few words. */
  does: string;
}

export const KIND_LABELS: Record<IntegrationKind | 'all', string> = {
  all: 'All',
  source: 'Lead sources',
  crm: 'CRM',
  calendar: 'Calendar',
  messaging: 'Calls & messages',
};

export const INTEGRATIONS: Integration[] = [
  { name: 'HubSpot', logo: '/logos/hubspot.svg', kinds: ['crm', 'source'], does: 'Contacts come in as leads' },
  { name: 'Airtable', logo: '/logos/airtable.svg', kinds: ['crm', 'source'], does: 'Records come in as leads' },
  { name: 'Google Sheets', logo: '/logos/google-sheets.svg', kinds: ['crm', 'source'], does: 'Rows come in as leads' },
  { name: 'Google Forms', logo: '/logos/google-forms.svg', kinds: ['source'], does: 'Each response becomes a lead' },
  { name: 'Tally', logo: '/logos/tally.svg', kinds: ['source'], does: 'Each submission becomes a lead' },
  { name: 'Jotform', logo: '/logos/jotform.svg', kinds: ['source'], does: 'Each submission becomes a lead' },
  { name: 'Calendly', logo: '/logos/calendly.svg', kinds: ['calendar'], does: 'The AI books into open slots' },
  { name: 'Cal.com', logo: '/logos/cal-com.svg', kinds: ['calendar'], does: 'The AI books into open slots' },
  { name: 'Telnyx', logo: '/logos/telnyx.svg', kinds: ['messaging'], does: 'Your numbers for AI calls and texts' },
  { name: 'Slack', logo: '/logos/slack.svg', kinds: ['messaging'], does: 'Lead alerts, and the assistant in Slack' },
  { name: 'Gmail', logo: '/logos/gmail.svg', kinds: ['messaging'], does: 'The assistant reads and sends email' },
  { name: 'Website form', Icon: Globe, kinds: ['source'], does: 'Your site’s contact form posts leads in' },
  { name: 'Webhook', Icon: Webhook, kinds: ['source'], does: 'Send leads as JSON from anywhere' },
];
