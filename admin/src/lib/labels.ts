/** Names for the backend's codes, shared by the dashboard and the organization pages. */

export const SOURCE_LABEL: Record<string, string> = {
  MANUAL: 'Manual',
  WEBHOOK: 'Webhook',
  CUSTOM: 'Custom webhook',
  TALLY: 'Tally',
  GOOGLE_SHEETS: 'Google Sheets',
  GOOGLE_FORMS: 'Google Forms',
  FILE_UPLOAD: 'File upload',
  TYPEFORM: 'Typeform',
  HUBSPOT: 'HubSpot',
  AIRTABLE: 'Airtable',
  JOTFORM: 'Jotform',
  GMAIL: 'Gmail',
  BOLDTRAIL: 'BoldTrail',
  CUSTOM_EMAIL: 'Email inbox',
};

export const PROVIDER_LABEL: Record<string, string> = {
  hubspot: 'HubSpot',
  airtable: 'Airtable',
  'google-sheet': 'Google Sheets',
  'google-mail': 'Gmail',
  'google-calendar': 'Google Calendar',
  jotform: 'Jotform',
  typeform: 'Typeform',
  calendly: 'Calendly',
  slack: 'Slack',
};
export const providerName = (p: string) => PROVIDER_LABEL[p] ?? p.replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

