import type { CustomAuth, CustomTarget, CustomWebhook, MappingField } from './customWebhookApi';

/**
 * The mapper screen offers ONE choice per payload field; the API takes a list
 * of (path, target) pairs. These helpers are the translation, the checks the
 * screen runs before a round trip (the server checks everything again), and
 * the wording around them.
 */

export type TargetChoice = CustomTarget | '';

export const TARGET_CHOICES: { value: TargetChoice; label: string }[] = [
  { value: '', label: 'Don’t import' },
  { value: 'full_name', label: 'Full name (split into first + last)' },
  { value: 'first_name', label: 'First name' },
  { value: 'last_name', label: 'Last name' },
  { value: 'phone', label: 'Phone' },
  { value: 'email', label: 'Email' },
  { value: 'timezone', label: 'Time zone (e.g. America/Chicago)' },
  { value: 'location', label: 'Location' },
  { value: 'timeline', label: 'Timeline' },
  { value: 'budget_range', label: 'Budget (range → min + max)' },
  { value: 'min_budget', label: 'Budget minimum' },
  { value: 'max_budget', label: 'Budget maximum' },
  { value: 'bedrooms', label: 'Bedrooms' },
  { value: 'motivation', label: 'Notes / motivation' },
  { value: 'consent', label: 'Consent to be contacted (yes/no)' },
  { value: 'utm_source', label: 'UTM source' },
  { value: 'utm_medium', label: 'UTM medium' },
  { value: 'utm_campaign', label: 'UTM campaign' },
  { value: 'custom', label: 'Keep as an extra field' },
];

/** Lead fields as the preview shows them (camelCase keys from the API). */
export const FIELD_LABEL: Record<string, string> = {
  firstName: 'First name',
  lastName: 'Last name',
  phone: 'Phone',
  email: 'Email',
  timezone: 'Time zone',
  location: 'Location',
  timeline: 'Timeline',
  minBudget: 'Budget min',
  maxBudget: 'Budget max',
  bedrooms: 'Bedrooms',
  motivation: 'Notes',
  utmSource: 'UTM source',
  utmMedium: 'UTM medium',
  utmCampaign: 'UTM campaign',
};

/** One row of the mapper per payload field. */
export interface DraftRow {
  target: TargetChoice;
  customName: string;
}
export type Draft = Record<string, DraftRow>;

export function draftFromFields(fields: MappingField[]): Draft {
  const out: Draft = {};
  for (const f of fields) out[f.path] = { target: f.target, customName: f.customName ?? '' };
  return out;
}

/** Fields left at "Don’t import" are simply absent from the API list. */
export function fieldsFromDraft(draft: Draft): MappingField[] {
  const out: MappingField[] = [];
  for (const [path, row] of Object.entries(draft)) {
    if (!row.target) continue;
    out.push(row.target === 'custom' ? { path, target: 'custom', customName: row.customName.trim() } : { path, target: row.target });
  }
  return out;
}

const CLAIMS: Record<CustomTarget, string[]> = {
  full_name: ['First name', 'Last name'],
  first_name: ['First name'],
  last_name: ['Last name'],
  phone: ['Phone'],
  email: ['Email'],
  timezone: ['Time zone'],
  location: ['Location'],
  timeline: ['Timeline'],
  budget_range: ['Budget minimum', 'Budget maximum'],
  min_budget: ['Budget minimum'],
  max_budget: ['Budget maximum'],
  bedrooms: ['Bedrooms'],
  motivation: ['Notes'],
  consent: ['Consent'],
  utm_source: ['UTM source'],
  utm_medium: ['UTM medium'],
  utm_campaign: ['UTM campaign'],
  custom: [],
};

/** What is missing or clashing, in words, before saving. */
export function draftProblems(fields: MappingField[]): string[] {
  const problems: string[] = [];
  const filled = new Map<string, number>();
  const names = new Set<string>();
  for (const f of fields) {
    for (const c of CLAIMS[f.target]) filled.set(c, (filled.get(c) ?? 0) + 1);
    if (f.target === 'custom') {
      const name = (f.customName ?? '').trim().toLowerCase();
      if (!name) problems.push(`Name the extra field for ${f.path}.`);
      else if (names.has(name)) problems.push(`Two fields are both named "${f.customName}".`);
      names.add(name);
    }
  }
  if (!filled.has('Phone') && !filled.has('Email')) problems.push('Choose the field with the phone or the email.');
  for (const [field, n] of filled) if (n > 1) problems.push(`${field} is filled from more than one field.`);
  return problems;
}

/** How the sending app proves itself, as the setup screen offers it. */
export interface AuthPreset {
  id: 'header' | 'hmac' | 'basic' | 'none';
  label: string;
  hint: string;
}

export const AUTH_PRESETS: AuthPreset[] = [
  { id: 'header', label: 'A secret in a header (recommended)', hint: 'Zapier, Make, your own code: send the secret in a header on every request.' },
  { id: 'hmac', label: 'An HMAC signature of the body', hint: 'Your app signs each body with the secret. Choose the header, algorithm and encoding it uses.' },
  { id: 'basic', label: 'HTTP basic auth', hint: 'A username you choose and a password we generate.' },
  { id: 'none', label: 'Nothing — the URL alone', hint: 'The unguessable URL is the only secret: anyone who sees it can send leads. Fine for a quick test.' },
];

export const presetOf = (auth: CustomAuth): AuthPreset['id'] =>
  auth.mode === 'header_secret' ? 'header' : auth.mode === 'hmac' ? 'hmac' : auth.mode === 'basic' ? 'basic' : 'none';

export const AUTH_LABEL: Record<CustomAuth['mode'], string> = {
  none: 'URL only',
  header_secret: 'Header secret',
  hmac: 'HMAC signature',
  basic: 'Basic auth',
};

const SAMPLE_BODY = '{"name":"Jane Doe","phone":"+1 512 555 0101","email":"jane@example.com"}';

/** A curl command the owner can run to send the first payload. */
export function curlExample(url: string, auth: CustomAuth, secret: string | null): string {
  const sec = secret ?? '<your secret>';
  if (auth.mode === 'hmac') {
    const digest =
      auth.encoding === 'hex'
        ? `openssl dgst -${auth.algorithm} -hmac "$SECRET" -hex | sed 's/^.* //'`
        : `openssl dgst -${auth.algorithm} -hmac "$SECRET" -binary | base64`;
    return [
      `BODY='${SAMPLE_BODY}'`,
      `SECRET='${sec}'`,
      `SIG=$(printf '%s' "$BODY" | ${digest})`,
      `curl -X POST '${url}' \\`,
      `  -H 'Content-Type: application/json' \\`,
      `  -H '${auth.headerName}: ${auth.prefix ?? ''}'"$SIG" \\`,
      `  -d "$BODY"`,
    ].join('\n');
  }
  const lines = [`curl -X POST '${url}'`, `  -H 'Content-Type: application/json'`];
  if (auth.mode === 'header_secret') lines.push(`  -H '${auth.headerName}: ${sec}'`);
  if (auth.mode === 'basic') lines.push(`  -u '${auth.username}:${sec}'`);
  lines.push(`  -d '${SAMPLE_BODY}'`);
  return lines.join(' \\\n');
}

/** One phrase for where a webhook stands. */
export function webhookStatus(w: Pick<CustomWebhook, 'status' | 'mapping' | 'counts'>): { label: string; cls: string } {
  if (w.status === 'paused') return { label: 'Paused', cls: 'bg-slate-800 text-slate-300 border-slate-700' };
  if (w.status === 'active') return { label: 'On', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' };
  if (w.mapping.fields.length > 0) return { label: 'Ready to switch on', cls: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30' };
  if (w.counts.deliveries > 0) return { label: 'Needs mapping', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' };
  return { label: 'Waiting for first payload', cls: 'bg-sky-500/10 text-sky-300 border-sky-500/25' };
}
