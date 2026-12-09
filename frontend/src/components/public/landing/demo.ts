/**
 * The "Book a demo" calendar: Sanjay Kumar's Calendly event. Calendly allows its
 * pages to be framed, so the dialog shows it on our page; the same link opens in
 * a new tab for anyone who prefers that.
 */
export const DEMO_URL = 'https://calendly.com/deligence/meeting';
export const DEMO_HOST = 'Sanjay Kumar';

/** The link as an inline embed: no cookie banner, and the page it sits on named for Calendly. */
export function demoEmbedUrl(): string {
  const url = new URL(DEMO_URL);
  url.searchParams.set('embed_type', 'Inline');
  url.searchParams.set('embed_domain', window.location.hostname);
  url.searchParams.set('hide_gdpr_banner', '1');
  return url.toString();
}
