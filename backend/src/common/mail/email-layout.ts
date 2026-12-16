/** Everything interpolated into an email's HTML goes through this first. */
export const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/** The logo file the web app serves for emails (frontend/public/brand), shown 32px tall. */
const EMAIL_LOGO_PATH = '/brand/realtyva-logo-email.png';

/**
 * Where an email's header logo loads from, given APP_URL. Only a public https
 * address counts: an inbox cannot load http://localhost, and a broken image
 * looks worse than the text logo used instead.
 */
export function emailLogoUrl(appUrl: string | undefined): string | undefined {
  const base = appUrl?.replace(/\/+$/, '');
  return base?.startsWith('https://') ? `${base}${EMAIL_LOGO_PATH}` : undefined;
}

/** The public website the branding links to when no other address is given. */
export const BRAND_SITE_URL = 'https://realtyva.ai';

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const NAVY = '#021e40';
const TEAL = '#00968a';

export interface EmailLayoutInput {
  /** From emailLogoUrl; the text logo when unset. */
  logoUrl?: string;
  /**
   * The website shown in the header and footer. Defaults to the address the logo is served
   * from (a real https APP_URL), else realtyva.ai.
   */
  siteUrl?: string;
  /** Plain text; escaped here. */
  subject: string;
  /** Inbox preview line; plain text, escaped here. */
  preheader: string;
  /** Small caps label above the heading, e.g. "Security notice". Plain text. Defaults to "RealtyVA". */
  eyebrow?: string;
  /** Plain text; escaped here. Empty: no hero, the body starts at the top. */
  heading: string;
  /** Already-escaped HTML for the body, between the heading and the button. */
  bodyHtml: string;
  button?: { label: string; url: string } | null;
  /** Already-escaped HTML shown under the button. */
  afterButtonHtml?: string;
  /** Plain text under the card saying why this email was sent; escaped here. */
  footer?: string;
}

function siteOf(input: EmailLayoutInput): string {
  if (input.siteUrl) return input.siteUrl.replace(/\/+$/, '');
  if (input.logoUrl) {
    try {
      return new URL(input.logoUrl).origin;
    } catch {
      /* falls through to the brand site */
    }
  }
  return BRAND_SITE_URL;
}

/**
 * The one RealtyVA email design, used by every email the platform sends (account, alerts,
 * support and the emails staff write in the admin console): a teal-to-navy accent stripe,
 * the logo on white, a navy hero with the heading, the message on a white card, a teal pill
 * button, and a branded footer. Tables and inline styles only, as email clients ignore
 * <style> blocks and most modern CSS; the gradients fall back to solid brand colours.
 */
export function renderEmailLayout(input: EmailLayoutInput): string {
  const siteUrl = siteOf(input);
  const site = siteUrl.replace(/^https?:\/\//, '');
  const logo = input.logoUrl
    ? `<img src="${escapeHtml(input.logoUrl)}" width="148" height="28" alt="RealtyVA" style="display:block;width:148px;height:28px;border:0;outline:none;text-decoration:none;font-size:20px;font-weight:800;color:${NAVY};">`
    : `<span style="font-size:22px;font-weight:800;letter-spacing:-0.4px;color:${NAVY};">Realty<span style="color:${TEAL};">VA</span></span>`;
  const hero = input.heading
    ? `
          <tr>
            <td style="background-color:${NAVY};background-image:linear-gradient(135deg,${NAVY} 0%,#063a5e 55%,#00756c 100%);padding:36px 40px 34px;">
              <div style="font-size:11px;font-weight:700;letter-spacing:1.6px;text-transform:uppercase;color:#5eead4;margin:0 0 10px;">${escapeHtml(input.eyebrow || 'RealtyVA')}</div>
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
              <p style="margin:14px 0 0;font-size:12px;line-height:18px;color:#94a3b8;word-break:break-all;">If the button does not work, open: <a href="${escapeHtml(input.button.url)}" style="color:${TEAL};">${escapeHtml(input.button.url)}</a></p>`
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
                  <td align="right" style="vertical-align:middle;"><a href="${escapeHtml(siteUrl)}" style="font-size:12px;font-weight:600;color:${TEAL};text-decoration:none;">${escapeHtml(site)} &rarr;</a></td>
                </tr>
              </table>
            </td>
          </tr>${hero}
          <tr>
            <td style="padding:${input.heading ? '34px' : '12px'} 40px 36px;">
              ${input.bodyHtml}${button}${input.afterButtonHtml ?? ''}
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
                    <a href="${escapeHtml(siteUrl)}" style="color:#64748b;text-decoration:none;">${escapeHtml(site)}</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
        <p style="margin:18px auto 0;max-width:560px;font-size:11px;line-height:16px;color:#94a3b8;">${escapeHtml(input.footer || 'Sent by the RealtyVA team.')}</p>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/** A body paragraph from already-escaped HTML. */
export const paragraph = (html: string): string =>
  `<p style="margin:0 0 16px;font-size:15px;line-height:25px;color:#334155;">${html}</p>`;

/** A muted note from already-escaped HTML. */
export const note = (html: string): string =>
  `<p style="margin:20px 0 0;font-size:13px;line-height:20px;color:#64748b;">${html}</p>`;

/** A label/value list; labels are plain text, values already-escaped HTML. Rows without a value are left out. */
export function detailRows(rows: [label: string, valueHtml: string | null | undefined][]): string {
  const cells = rows
    .filter((row): row is [string, string] => Boolean(row[1]))
    .map(
      ([label, value], i, all) => `
                <tr>
                  <td style="padding:10px 16px;${i < all.length - 1 ? 'border-bottom:1px solid #e2e8f0;' : ''}">
                    <div style="font-size:11px;text-transform:uppercase;letter-spacing:0.5px;color:#64748b;">${escapeHtml(label)}</div>
                    <div style="font-size:14px;line-height:20px;color:#0f172a;margin-top:2px;">${value}</div>
                  </td>
                </tr>`,
    )
    .join('');
  return cells
    ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 16px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">${cells}
              </table>`
    : '';
}
