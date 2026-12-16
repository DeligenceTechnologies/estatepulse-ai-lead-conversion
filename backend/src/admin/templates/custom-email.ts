import { escapeHtml, renderEmailLayout } from '@/common/mail/email-layout';

/**
 * An email RealtyVA staff write by hand in the admin console. The message is plain text with a little
 * formatting, turned into safe HTML here (everything is escaped first; only these become markup):
 *   blank line ........ new paragraph          **bold** / *italic*
 *   "- " / "1. " ...... bulleted / numbered list   [text](https://…) and bare https:// links
 *   "## " ............. a sub-heading
 */
export type CustomEmailStyle = 'branded' | 'plain';

export interface CustomEmailInput {
  subject: string;
  /** Large heading at the top (branded only). Empty: none. */
  heading?: string;
  body: string;
  button?: { label: string; url: string } | null;
  style: CustomEmailStyle;
  logoUrl?: string;
  /** The website, shown in the branded footer. */
  siteUrl?: string;
}

const P = 'margin:0 0 16px;font-size:15px;line-height:25px;color:#334155;';
const LINK = 'color:#00857a;text-decoration:underline;font-weight:500;';
const MD_LINK = /\[([^\]\n]{1,200})\]\((https?:\/\/[^\s)]{1,2000})\)/g;
const BARE_URL = /\bhttps?:\/\/[^\s<]{1,2000}[^\s<.,;:!?)\]'"]/g;

/** Escapes one run of text, then adds bold, italic and bare links. */
function inlineText(raw: string): string {
  return escapeHtml(raw)
    .replace(/\*\*(?=\S)([^*]+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*(?=\S)([^*\n]+?)\*(?!\w)/g, '$1<em>$2</em>')
    .replace(BARE_URL, (url) => `<a href="${url}" style="${LINK}">${url}</a>`);
}

/** A line as HTML: markdown links become anchors, the rest goes through inlineText. */
function inline(raw: string): string {
  let out = '';
  let last = 0;
  for (const m of raw.matchAll(MD_LINK)) {
    out += inlineText(raw.slice(last, m.index));
    out += `<a href="${escapeHtml(m[2])}" style="${LINK}">${escapeHtml(m[1])}</a>`;
    last = m.index! + m[0].length;
  }
  return out + inlineText(raw.slice(last));
}

/** The message as HTML blocks: paragraphs, lists and sub-headings. */
export function messageHtml(body: string): string {
  const blocks = body
    .replace(/\r\n?/g, '\n')
    .trim()
    .split(/\n\s*\n/);
  return blocks
    .map((block) => {
      const lines = block.split('\n');
      if (lines.every((l) => /^\s*[-*•]\s+/.test(l))) {
        return `<ul style="margin:0 0 16px;padding-left:20px;font-size:15px;line-height:25px;color:#334155;">${lines
          .map((l) => `<li style="margin:0 0 4px;">${inline(l.replace(/^\s*[-*•]\s+/, ''))}</li>`)
          .join('')}</ul>`;
      }
      if (lines.every((l) => /^\s*\d+[.)]\s+/.test(l))) {
        return `<ol style="margin:0 0 16px;padding-left:20px;font-size:15px;line-height:25px;color:#334155;">${lines
          .map((l) => `<li style="margin:0 0 4px;">${inline(l.replace(/^\s*\d+[.)]\s+/, ''))}</li>`)
          .join('')}</ol>`;
      }
      if (lines.length === 1 && /^#{1,3}\s+/.test(lines[0])) {
        return `<h2 style="margin:8px 0 10px;font-size:16px;line-height:24px;color:#0f172a;">${inline(lines[0].replace(/^#{1,3}\s+/, ''))}</h2>`;
      }
      return `<p style="${P}">${lines.map(inline).join('<br>')}</p>`;
    })
    .join('');
}

/** The message as plain text: links as "text (url)", formatting marks dropped. */
export function messageText(body: string): string {
  return body
    .replace(/\r\n?/g, '\n')
    .trim()
    .replace(MD_LINK, '$1 ($2)')
    .replace(/\*\*([^*]+?)\*\*/g, '$1')
    .replace(/(^|[^*\w])\*(?=\S)([^*\n]+?)\*(?!\w)/g, '$1$2')
    .replace(/^#{1,3}\s+/gm, '');
}

/** The first words of the message, for the inbox preview line. */
const preheader = (body: string) => messageText(body).replace(/\s+/g, ' ').slice(0, 140);

export function customEmail(input: CustomEmailInput): { subject: string; html: string; text: string } {
  const subject = input.subject.trim();
  const heading = input.heading?.trim() ?? '';
  const body = messageHtml(input.body);
  const button = input.button?.label.trim() && input.button.url.trim() ? { label: input.button.label.trim(), url: input.button.url.trim() } : null;
  const site = input.siteUrl?.replace(/^https?:\/\//, '').replace(/\/+$/, '');

  const html =
    input.style === 'branded'
      ? renderEmailLayout({ subject, preheader: preheader(input.body), heading, bodyHtml: body, button, logoUrl: input.logoUrl, siteUrl: input.siteUrl })
      : `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:24px 16px;background:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(preheader(input.body))}</div>
  <div style="max-width:600px;">
    ${body}${button ? `<p style="${P}"><a href="${escapeHtml(button.url)}" style="${LINK}font-weight:600;">${escapeHtml(button.label)}</a></p>` : ''}
  </div>
</body>
</html>`;

  const text = [
    ...(input.style === 'branded' && heading ? [heading, ''] : []),
    messageText(input.body),
    ...(button ? ['', `${button.label}: ${button.url}`] : []),
    ...(input.style === 'branded' ? ['', '—', site ? `RealtyVA · ${site}` : 'RealtyVA'] : []),
  ].join('\n');

  return { subject, html, text };
}
