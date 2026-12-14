/** A browser's user agent, read down to what the admin console groups on. No library: a few rules cover the browsers people use. */
export interface ClientKind {
  device: 'desktop' | 'mobile' | 'tablet';
  browser: string;
  os: string;
  bot: boolean;
}

const BOT =
  /bot\b|bot\/|crawl|spider|slurp|headless|lighthouse|pagespeed|gtmetrix|pingdom|uptime|monitor|preview|facebookexternalhit|curl\/|wget\/|python|httpclient|okhttp|axios\/|node-fetch|undici|go-http|java\/|libwww|scrapy|phantomjs|selenium|puppeteer|playwright/i;

export function readUserAgent(ua: string | undefined | null): ClientKind {
  const s = ua ?? '';
  const device = /iPad|Tablet|PlayBook|Silk|Android(?!.*Mobile)/i.test(s) ? 'tablet' : /Mobi|iPhone|iPod|Android|Windows Phone/i.test(s) ? 'mobile' : 'desktop';
  const browser = /Edg(e|A|iOS)?\//.test(s)
    ? 'Edge'
    : /OPR\/|Opera/.test(s)
      ? 'Opera'
      : /SamsungBrowser/.test(s)
        ? 'Samsung Internet'
        : /Firefox\/|FxiOS/.test(s)
          ? 'Firefox'
          : /CriOS|Chrome\//.test(s)
            ? 'Chrome'
            : /Safari\//.test(s)
              ? 'Safari'
              : 'Other';
  const os = /Windows/.test(s)
    ? 'Windows'
    : /iPhone|iPad|iPod/.test(s)
      ? 'iOS'
      : /Mac OS X|Macintosh/.test(s)
        ? 'macOS'
        : /Android/.test(s)
          ? 'Android'
          : /CrOS/.test(s)
            ? 'ChromeOS'
            : /Linux/.test(s)
              ? 'Linux'
              : 'Other';
  return { device, browser, os, bot: !s || BOT.test(s) };
}
