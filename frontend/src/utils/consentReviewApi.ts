import { apiFetch } from '../lib/api';

/**
 * Consent Review: leads added by hand without their consent box ticked (they are
 * not called or texted, and stay out of All Leads), and leads the office's consent
 * setting holds back until their consent is on record. Each waits until the owner
 * records the consent or rejects them.
 */
const BASE = '/v1/leads/consent-review';

export interface ConsentReviewItem {
  leadId: string;
  name: string;
  phone: string | null;
  email: string | null;
  addedAt: string;
  /**
   * manual: typed in by hand without consent. policy: held by the office's consent setting.
   * casl: a Canadian number whose implied consent to text ran out. Missing on an older server: manual.
   */
  kind?: 'manual' | 'policy' | 'casl';
}

export const listConsentReview = () => apiFetch<{ items: ConsentReviewItem[]; total: number }>(BASE, { auth: true });

/** Records the consent: each lead becomes an ordinary lead and the AI outreach picks it up. */
export const approveConsent = (leadIds: string[]) =>
  apiFetch<{ approved: number }>(`${BASE}/approve`, { method: 'POST', auth: true, body: { leadIds } });

/** Closes the leads; they are never contacted. */
export const rejectConsent = (leadIds: string[]) =>
  apiFetch<{ rejected: number }>(`${BASE}/reject`, { method: 'POST', auth: true, body: { leadIds } });

/** How many leads wait for consent; 0 when it cannot be read (no permission, server unreachable). */
export const consentReviewCount = (): Promise<number> => listConsentReview().then((r) => r.total, () => 0);
