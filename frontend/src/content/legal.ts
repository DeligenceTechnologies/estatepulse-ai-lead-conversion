/**
 * Shared shape and company details for the public legal pages (/terms, /privacy).
 *
 * LEGAL_ENTITY is the one place the company's own details live. The documents
 * state no postal address and no governing law yet; both are to be added once
 * they are decided, and the documents reviewed by a lawyer.
 */
export const LEGAL_ENTITY = {
  productName: 'RealtyVA',
  companyName: 'Deligence Technologies Inc',
  contactEmail: 'sales@deligence.com',
  lastUpdated: '23 November 2026',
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
