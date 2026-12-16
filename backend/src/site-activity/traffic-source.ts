/** How a visitor reached the website. */
export type TrafficChannel = 'direct' | 'search' | 'social' | 'ai' | 'email' | 'campaign' | 'referral';

export interface TrafficSource {
  /** What people call it: "Google", "LinkedIn", or the site's own host. */
  name: string;
  channel: TrafficChannel;
}

/** Known sites by host (after www. is dropped): a test on the host, a display name and a channel. */
const KNOWN: { test: RegExp; name: string; channel: TrafficChannel }[] = [
  // AI assistants first: gemini.google.com is not Google search.
  { test: /(^|\.)(chatgpt\.com|chat\.openai\.com|openai\.com)$/, name: 'ChatGPT', channel: 'ai' },
  { test: /(^|\.)perplexity\.ai$/, name: 'Perplexity', channel: 'ai' },
  { test: /(^|\.)claude\.ai$/, name: 'Claude', channel: 'ai' },
  { test: /^gemini\.google\.com$/, name: 'Gemini', channel: 'ai' },
  { test: /^copilot\.microsoft\.com$/, name: 'Copilot', channel: 'ai' },
  // Webmail before search: mail.google.com is an email link.
  { test: /^mail\.google\.com$/, name: 'Gmail', channel: 'email' },
  { test: /(^|\.)(outlook\.live\.com|outlook\.office\.com|outlook\.office365\.com)$/, name: 'Outlook', channel: 'email' },
  { test: /(^|\.)mail\.yahoo\.com$/, name: 'Yahoo Mail', channel: 'email' },
  // Search engines.
  { test: /(^|\.)google\.[a-z.]+$/, name: 'Google', channel: 'search' },
  { test: /(^|\.)bing\.com$/, name: 'Bing', channel: 'search' },
  { test: /(^|\.)duckduckgo\.com$/, name: 'DuckDuckGo', channel: 'search' },
  { test: /(^|\.)search\.yahoo\.com$|^yahoo\.com$/, name: 'Yahoo', channel: 'search' },
  { test: /(^|\.)yandex\.[a-z.]+$/, name: 'Yandex', channel: 'search' },
  { test: /(^|\.)baidu\.com$/, name: 'Baidu', channel: 'search' },
  { test: /(^|\.)ecosia\.org$/, name: 'Ecosia', channel: 'search' },
  { test: /^search\.brave\.com$/, name: 'Brave Search', channel: 'search' },
  // Social.
  { test: /(^|\.)(facebook\.com|fb\.com|fb\.me)$/, name: 'Facebook', channel: 'social' },
  { test: /(^|\.)instagram\.com$/, name: 'Instagram', channel: 'social' },
  { test: /(^|\.)(linkedin\.com|lnkd\.in)$/, name: 'LinkedIn', channel: 'social' },
  { test: /^(t\.co|twitter\.com|x\.com|mobile\.twitter\.com)$/, name: 'X (Twitter)', channel: 'social' },
  { test: /(^|\.)(youtube\.com|youtu\.be)$/, name: 'YouTube', channel: 'social' },
  { test: /(^|\.)reddit\.com$/, name: 'Reddit', channel: 'social' },
  { test: /(^|\.)pinterest\.[a-z.]+$/, name: 'Pinterest', channel: 'social' },
  { test: /(^|\.)tiktok\.com$/, name: 'TikTok', channel: 'social' },
  { test: /(^|\.)(whatsapp\.com|wa\.me)$/, name: 'WhatsApp', channel: 'social' },
  { test: /(^|\.)quora\.com$/, name: 'Quora', channel: 'social' },
  { test: /(^|\.)threads\.net$/, name: 'Threads', channel: 'social' },
];

const titleCase = (s: string) => s.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

/**
 * One visitor's source, from their landing page: a campaign tag (utm_source) wins over the referring
 * site, and neither means they came direct (typed the address, a bookmark, or an app that hides it).
 */
export function trafficSource(utmSource: string | null, referrerHost: string | null): TrafficSource {
  const utm = utmSource?.trim().toLowerCase();
  if (utm) {
    // A tag that names a known site ("google", "linkedin") reads as that site, still counted as a campaign.
    const known = KNOWN.find((k) => k.test.test(`${utm}.com`) || k.test.test(utm));
    return { name: known?.name ?? titleCase(utm), channel: 'campaign' };
  }
  const host = referrerHost?.trim().toLowerCase().replace(/^www\./, '');
  if (!host) return { name: 'Direct', channel: 'direct' };
  const known = KNOWN.find((k) => k.test.test(host));
  return known ? { name: known.name, channel: known.channel } : { name: host, channel: 'referral' };
}
