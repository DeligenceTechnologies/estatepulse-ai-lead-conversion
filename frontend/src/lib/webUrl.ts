/** A {{variable}} filled in per call, e.g. {{leadId}}. */
const VARIABLE = /\{\{\s*[\w.-]+\s*\}\}/g;

/**
 * A web address a server can call: http(s), a real domain name. {{variables}}
 * may stand anywhere in it; they are filled in when the call is made.
 * Returns the message to show, or null when the address is fine.
 */
export function webUrlError(raw: string, { label = 'URL', required = true }: { label?: string; required?: boolean } = {}): string | null {
  const value = raw.trim();
  if (!value) return required ? `${label} is required.` : null;
  const sample = value.replace(VARIABLE, 'x');
  if (/\s/.test(sample)) return `${label} cannot contain spaces.`;
  if (!/^https?:\/\//i.test(sample)) return `${label} must start with https://, e.g. https://your-portal.com/api/leads.`;
  let host: string;
  try {
    host = new URL(sample).hostname;
  } catch {
    return `Enter a complete ${label}, e.g. https://your-portal.com/api/leads.`;
  }
  // A host that is itself a variable is checked when it is filled in.
  const hostIsVariable = /^https?:\/\/[^/]*\{\{/i.test(value);
  if (!hostIsVariable && !host.includes('.')) {
    return `${label} needs a full domain name that can be reached from the internet, e.g. https://your-portal.com/api/leads.`;
  }
  return null;
}
