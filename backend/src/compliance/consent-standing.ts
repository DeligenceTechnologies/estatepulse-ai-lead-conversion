import { ConnectionMethod, ConsentStatus, LeadSourceProvider } from '@prisma/client';

/**
 * Where consent comes from, and whether it still lets a commercial text go. Pure: the callers load the
 * lead, its source and its consent records, and every sender asks the same question.
 *
 * Not legal advice. The rules are the office's policy (guardrails.consent), with Canada's statutory
 * periods as the defaults: implied consent from an inquiry lasts 6 months and from a business
 * relationship 2 years (CASL s.10(10), secondary source until a lawyer confirms). What counts as an
 * inquiry for each kind of source is an assumption listed in docs/follow-up-production-readiness.md.
 */

/**
 * How a lead reached the office. 'form': a first-party form or website webhook the lead filled in.
 * 'portal': a lead-portal email (the portal collected it). 'import': a CRM sync, a sheet or a file the
 * office brought in; there is no sign the lead asked this office for anything. 'inbound': the lead
 * texted or called first. 'manual': typed in by a person. 'unknown': no source on record.
 */
export type LeadOrigin = 'form' | 'portal' | 'import' | 'inbound' | 'manual' | 'unknown';

const FORM_PROVIDERS: LeadSourceProvider[] = [
  LeadSourceProvider.WEBHOOK,
  LeadSourceProvider.CUSTOM,
  LeadSourceProvider.TALLY,
  LeadSourceProvider.TYPEFORM,
  LeadSourceProvider.GOOGLE_FORMS,
  LeadSourceProvider.JOTFORM,
];
const PORTAL_PROVIDERS: LeadSourceProvider[] = [LeadSourceProvider.GMAIL, LeadSourceProvider.CUSTOM_EMAIL];

/**
 * The origin from the lead's source. A synced or uploaded source is an import whatever its provider
 * says: Follow Up Boss, for one, has no provider value of its own and is stored as WEBHOOK + SYNC.
 * Forms read through a sync (Google Forms, Jotform, Typeform, Tally) are still forms.
 */
export function leadOrigin(
  source: { provider: LeadSourceProvider; connectionMethod: ConnectionMethod } | null,
  hints: { inbound?: boolean; manual?: boolean } = {},
): LeadOrigin {
  if (!source) return hints.inbound ? 'inbound' : hints.manual ? 'manual' : 'unknown';
  if (PORTAL_PROVIDERS.includes(source.provider)) return 'portal';
  const formReadBySync = source.provider !== LeadSourceProvider.WEBHOOK && FORM_PROVIDERS.includes(source.provider);
  if (source.connectionMethod === ConnectionMethod.UPLOAD) return 'import';
  if (source.connectionMethod === ConnectionMethod.SYNC && !formReadBySync) return 'import';
  return FORM_PROVIDERS.includes(source.provider) ? 'form' : 'import';
}

/** Canada's implied consent, as the office sets it. Months, so a change applies to every lead at once. */
export interface CaslPolicy {
  /** Stop commercial texts to Canadian numbers when no consent is in force. */
  enabled: boolean;
  /** How long an inquiry or application keeps implied consent. CASL: 6 months. */
  inquiryMonths: number;
  /** How long a purchase, lease or contract keeps it. CASL: 2 years. */
  relationshipMonths: number;
}

export const DEFAULT_CASL_POLICY: CaslPolicy = { enabled: true, inquiryMonths: 6, relationshipMonths: 24 };

const months = (v: unknown, fallback: number, max: number): number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= max ? v : fallback;

/** The stored CASL policy, anything unreadable being the default. The periods can be shortened, never lengthened past CASL's. */
export function caslPolicyOf(raw: unknown): CaslPolicy {
  const v = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Partial<CaslPolicy>) : {};
  return {
    enabled: typeof v.enabled === 'boolean' ? v.enabled : DEFAULT_CASL_POLICY.enabled,
    inquiryMonths: months(v.inquiryMonths, DEFAULT_CASL_POLICY.inquiryMonths, 6),
    relationshipMonths: months(v.relationshipMonths, DEFAULT_CASL_POLICY.relationshipMonths, 24),
  };
}

export type ConsentBasis = 'express' | 'inquiry' | 'relationship' | 'request';
export type ConsentChannel = 'sms' | 'voice' | 'all';
export type ConsentPurpose = 'marketing' | 'callback';

/** One consent record as the standing needs it (a ConsentRecord row). */
export interface ConsentEvidence {
  channel: string;
  purpose: string;
  basis: string;
  source: string;
  obtainedAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
}

/** What the lead row itself says, for leads from before consent records were kept. */
export interface LegacyConsent {
  consentStatus: ConsentStatus;
  consentAt: Date | null;
  consentSource: string | null;
  origin: LeadOrigin;
  /** The lead's last inquiry: its latest form submission, else when it came in. */
  inquiryAt: Date;
}

export type SmsStanding =
  | { ok: true; basis: ConsentBasis; source: string; until: Date | null }
  | { ok: false; code: 'casl_expired' | 'casl_none'; reason: string; expiredAt: Date | null };

const addMonths = (d: Date, n: number): Date => {
  const out = new Date(d);
  out.setUTCMonth(out.getUTCMonth() + n);
  return out;
};

/** Origins where the lead itself asked this office something, so an inquiry is on record. */
const INQUIRY_ORIGINS: LeadOrigin[] = ['form', 'portal', 'inbound'];

/**
 * Whether a commercial text may go to a Canadian number under CASL. Express consent lasts until it is
 * withdrawn (or its own end date); implied consent from an inquiry or a business relationship lasts the
 * policy's months from when it was given, the newest one counting. A request for one callback is not
 * consent to texts. Withdrawn consent (revoked status or a revoked record) is handled by the gate first.
 */
export function smsStanding(records: ConsentEvidence[], legacy: LegacyConsent, policy: CaslPolicy, now = new Date()): SmsStanding {
  const live = records.filter((r) => !r.revokedAt && (r.channel === 'sms' || r.channel === 'all') && r.purpose === 'marketing');
  const candidates: { basis: ConsentBasis; source: string; until: Date | null }[] = [];
  for (const r of live) {
    const lasts = r.basis === 'express' ? null : r.basis === 'inquiry' ? addMonths(r.obtainedAt, policy.inquiryMonths) : r.basis === 'relationship' ? addMonths(r.obtainedAt, policy.relationshipMonths) : undefined;
    if (lasts === undefined) continue;
    const until = r.expiresAt && (!lasts || r.expiresAt < lasts) ? r.expiresAt : lasts;
    candidates.push({ basis: r.basis as ConsentBasis, source: r.source, until });
  }
  if (legacy.consentStatus === ConsentStatus.granted) candidates.push({ basis: 'express', source: legacy.consentSource ?? 'lead_record', until: null });
  if (INQUIRY_ORIGINS.includes(legacy.origin)) candidates.push({ basis: 'inquiry', source: `${legacy.origin}_inquiry`, until: addMonths(legacy.inquiryAt, policy.inquiryMonths) });

  const inForce = candidates.filter((c) => c.until === null || c.until > now);
  if (inForce.length) {
    const best = inForce.find((c) => c.until === null) ?? inForce.reduce((a, b) => (a.until! > b.until! ? a : b));
    return { ok: true, ...best };
  }
  const lapsed = candidates.reduce<Date | null>((a, c) => (c.until && (!a || c.until > a) ? c.until : a), null);
  return lapsed
    ? { ok: false, code: 'casl_expired', reason: `Implied consent to text ran out on ${lapsed.toISOString().slice(0, 10)} (CASL): record express consent to text this lead again`, expiredAt: lapsed }
    : { ok: false, code: 'casl_none', reason: 'No consent to text on record for this Canadian number (CASL): record the lead\'s consent, inquiry or business relationship first', expiredAt: null };
}

/** The phone's country is Canada: CASL applies to commercial texts sent to it. */
export const caslApplies = (country: string | null | undefined, policy: CaslPolicy): boolean => policy.enabled && country === 'CA';
