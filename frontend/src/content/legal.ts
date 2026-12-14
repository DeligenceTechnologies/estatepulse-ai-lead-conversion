/**
 * Shared shape and company details for the public legal pages (/terms, /privacy).
 *
 * LEGAL_ENTITY is the one place the company's own details live. The address is
 * the head office in Toronto, as deligence.com lists it, and Ontario law governs
 * the terms. The documents still need review by a lawyer.
 */
export const LEGAL_ENTITY = {
  productName: 'RealtyVA',
  companyName: 'Deligence Technologies Inc',
  contactEmail: 'sales@deligence.com',
  postalAddress: '1 King Street West, Suite 4800, Toronto, Ontario M5H 1A1, Canada',
  lastUpdated: 'December 10, 2026',
} as const;

/** A paragraph, or a bullet list when it is an array. */
export type LegalBlock = string | readonly string[];

export interface LegalSection {
  /** Anchor id, unique within the document. */
  id: string;
  heading: string;
  body: readonly LegalBlock[];
}

export interface LegalDocument {
  title: string;
  intro: string;
  sections: readonly LegalSection[];
}
