/** Names for the backend's codes, shared by the dashboard and the organization pages. */

export const LEAD_STATUS: {key: string; label: string}[] = [
  {key: 'new', label: 'New'},
  {key: 'contacting', label: 'Contacting'},
  {key: 'engaged', label: 'Engaged'},
  {key: 'follow_up', label: 'Follow-up'},
  {key: 'interested', label: 'Interested'},
  {key: 'appointment_requested', label: 'Appt. requested'},
  {key: 'appointment_booked', label: 'Appt. booked'},
  {key: 'not_interested', label: 'Not interested'},
  {key: 'unresponsive', label: 'Unresponsive'},
  {key: 'closed', label: 'Closed'},
  {key: 'invalid', label: 'Invalid'},
];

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

export const leadStatusLabel = (s: string) => LEAD_STATUS.find((x) => x.key === s)?.label ?? s.replace(/_/g, ' ');
