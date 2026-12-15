import { Body, Controller, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Public } from '@/auth/decorators/public.decorator';
import { readUserAgent } from './user-agent';
import { SiteActivityRecorder } from './site-activity.recorder';
import { SiteLiveService } from './site-live.service';
import { SitePingDto, SiteVisitDto } from './site-visit.dto';

const UUIDISH = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;
/** A path segment that is an id or a token: a uuid, a long number, or a long run with digits in it. */
const isId = (seg: string) => UUIDISH.test(seg) || /^\d{3,}$/.test(seg) || (seg.length >= 20 && /\d/.test(seg) && /^[\w-]+$/.test(seg));

/** The page without query, hash or ids: /leads/0193…/edit → /leads/:id/edit. */
export function cleanPath(raw: string): string {
  const pathname = raw.split(/[?#]/)[0] || '/';
  let segs: string[];
  try {
    segs = pathname.split('/').map((s) => decodeURIComponent(s));
  } catch {
    segs = pathname.split('/');
  }
  const out = segs.map((s) => (isId(s) ? ':id' : s.slice(0, 60))).join('/').replace(/\/{2,}/g, '/');
  const path = out.length > 1 ? out.replace(/\/+$/, '') : out;
  return (path.startsWith('/') ? path : `/${path}`).slice(0, 255);
}

const param = (raw: string, name: string): string | null => {
  const q = raw.split('#')[0].split('?')[1];
  if (!q) return null;
  const v = new URLSearchParams(q).get(name)?.trim();
  return v ? v.slice(0, 100) : null;
};

const hostOf = (url: string | undefined | null): string | null => {
  if (!url) return null;
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.hostname.toLowerCase().replace(/^www\./, '').slice(0, 255) : null;
  } catch {
    return null;
  }
};

/** Set by a CDN or proxy in front, when there is one. */
const COUNTRY_HEADERS = ['cf-ipcountry', 'cloudfront-viewer-country', 'x-vercel-ip-country', 'x-country-code'];

@Controller('site')
export class SiteActivityController {
  constructor(
    private readonly recorder: SiteActivityRecorder,
    private readonly live: SiteLiveService,
  ) {}

  /** A page view from the website. Always 204: a tracker never sees an error, and a bad one is just not counted. */
  @Public()
  @Post('visit')
  @HttpCode(HttpStatus.NO_CONTENT)
  visit(@Body() dto: SiteVisitDto, @Req() req: Request): void {
    const ua = req.get('user-agent') ?? '';
    const client = readUserAgent(ua);
    const ownHost = hostOf(req.get('origin')) ?? hostOf(req.get('referer'));
    const referrerHost = hostOf(dto.referrer);
    const country = COUNTRY_HEADERS.map((h) => req.get(h)?.trim().toUpperCase()).find((c) => !!c && /^[A-Z]{2}$/.test(c) && c !== 'XX');
    const tz = dto.timeZone?.trim();
    const path = cleanPath(dto.path);
    const visitorHash = this.recorder.visitorHash(dto.visitor, ua);
    const isBot = client.bot || dto.automated === true;
    if (!isBot) this.live.seen(visitorHash, path, dto.signedIn === true);

    this.recorder.visit({
      path,
      referrerHost: referrerHost && referrerHost !== ownHost ? referrerHost : null,
      utmSource: param(dto.path, 'utm_source'),
      utmMedium: param(dto.path, 'utm_medium'),
      utmCampaign: param(dto.path, 'utm_campaign'),
      visitorHash,
      device: client.device,
      browser: client.browser,
      os: client.os,
      timeZone: tz && /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$/.test(tz) ? tz : null,
      country: country ?? null,
      signedIn: dto.signedIn === true,
      isBot,
    });
  }

  /**
   * The heartbeat of an open tab, for "on the site now". Kept in Redis only, never as a page view.
   * Bots are not counted. Always 204.
   */
  @Public()
  @Post('ping')
  @HttpCode(HttpStatus.NO_CONTENT)
  ping(@Body() dto: SitePingDto, @Req() req: Request): void {
    const ua = req.get('user-agent') ?? '';
    if (readUserAgent(ua).bot || dto.automated === true) return;
    const visitor = this.recorder.visitorHash(dto.visitor, ua);
    if (dto.leaving === true) this.live.left(visitor);
    else this.live.seen(visitor, cleanPath(dto.path), dto.signedIn === true);
  }
}
