import { escapeHtml } from '@/common/mail/email-layout';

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
      ? renderBranded({ subject, preheader: preheader(input.body), heading, body, button, logoUrl: input.logoUrl, siteUrl: input.siteUrl, site })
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

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const NAVY = '#021e40';
const TEAL = '#00968a';

/**
 * The RealtyVA branded design: a teal-to-navy accent stripe, the logo on white, a navy hero with the
 * heading, the message on a white card, a teal pill button, and a branded footer. Tables and inline
 * styles only (email clients ignore <style>); the gradients fall back to solid brand colours.
 */
function renderBranded(input: {
  subject: string;
  preheader: string;
  heading: string;
  body: string;
  button: { label: string; url: string } | null;
  logoUrl?: string;
  siteUrl?: string;
  site?: string;
}): string {
  const logo = input.logoUrl
    ? `<img src="${escapeHtml(input.logoUrl)}" width="148" height="28" alt="RealtyVA" style="display:block;width:148px;height:28px;border:0;outline:none;text-decoration:none;font-size:20px;font-weight:800;color:${NAVY};">`
    : `<span style="font-size:22px;font-weight:800;letter-spacing:-0.4px;color:${NAVY};">Realty<span style="color:${TEAL};">VA</span></span>`;
  const siteLink = input.siteUrl
    ? `<a href="${escapeHtml(input.siteUrl)}" style="font-size:12px;font-weight:600;color:${TEAL};text-decoration:none;">${escapeHtml(input.site ?? input.siteUrl)} &rarr;</a>`
    : '';
  const hero = input.heading
    ? `
          <tr>
            <td style="background-color:${NAVY};background-image:linear-gradient(135deg,${NAVY} 0%,#063a5e 55%,#00756c 100%);padding:36px 40px 34px;">
              <div style="font-size:11px;font-weight:700;letter-spacing:1.6px;text-transform:uppercase;color:#5eead4;margin:0 0 10px;">RealtyVA</div>
              <h1 style="margin:0;font-family:${FONT};font-size:26px;line-height:34px;font-weight:700;color:#ffffff;letter-spacing:-0.3px;">${escapeHtml(input.heading)}</h1>
            </td>
          </tr>`
    : '';
  const button = input.button
    ? `
              <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:28px 0 6px;">
                <tr>
                  <td style="border-radius:999px;background-color:${TEAL};background-image:linear-gradient(135deg,#00a896 0%,#00857a 100%);box-shadow:0 6px 16px rgba(0,150,138,0.28);">
                    <a href="${escapeHtml(input.button.url)}" style="display:inline-block;padding:14px 30px;font-family:${FONT};font-size:15px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:999px;">${escapeHtml(input.button.label)} &nbsp;&rarr;</a>
                  </td>
                </tr>
              </table>
              <p style="margin:14px 0 0;font-size:12px;line-height:18px;color:#94a3b8;word-break:break-all;">Or open: <a href="${escapeHtml(input.button.url)}" style="color:${TEAL};">${escapeHtml(input.button.url)}</a></p>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>${escapeHtml(input.subject)}</title>
</head>
<body style="margin:0;padding:0;background:#eaf1f5;font-family:${FONT};color:#0f172a;-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(input.preheader)}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#eaf1f5;padding:36px 14px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:600px;background:#ffffff;border-radius:18px;overflow:hidden;border:1px solid #dbe5ec;box-shadow:0 12px 32px rgba(2,30,64,0.08);">
          <tr>
            <td style="height:5px;line-height:5px;font-size:0;background-color:${TEAL};background-image:linear-gradient(90deg,#2dd4bf 0%,${TEAL} 45%,${NAVY} 100%);">&nbsp;</td>
          </tr>
          <tr>
            <td style="padding:22px 40px;background:#ffffff;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td style="vertical-align:middle;">${logo}</td>
                  <td align="right" style="vertical-align:middle;">${siteLink}</td>
                </tr>
              </table>
            </td>
          </tr>${hero}
          <tr>
            <td style="padding:${input.heading ? '34px' : '12px'} 40px 36px;">
              ${input.body}${button}
            </td>
          </tr>
          <tr>
            <td style="padding:0 40px;">
              <div style="height:1px;line-height:1px;font-size:0;background:#e6edf2;">&nbsp;</div>
            </td>
          </tr>
          <tr>
            <td style="padding:22px 40px 28px;background:#ffffff;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td style="vertical-align:top;">
                    <div style="font-size:14px;font-weight:800;letter-spacing:-0.2px;color:${NAVY};">Realty<span style="color:${TEAL};">VA</span></div>
                    <div style="margin-top:4px;font-size:12px;line-height:18px;color:#64748b;">AI that answers, calls and follows up with every lead,<br>so your team never misses a deal.</div>
                  </td>
                  <td align="right" style="vertical-align:top;font-size:12px;line-height:18px;color:#94a3b8;white-space:nowrap;">
                    ${input.siteUrl ? `<a href="${escapeHtml(input.siteUrl)}" style="color:#64748b;text-decoration:none;">${escapeHtml(input.site ?? '')}</a>` : ''}
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
        <p style="margin:18px 0 0;font-size:11px;line-height:16px;color:#94a3b8;">Sent by the RealtyVA team.</p>
      </td>
    </tr>
  </table>
</body>
</html>`;
}
