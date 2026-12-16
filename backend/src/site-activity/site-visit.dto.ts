import { IsBoolean, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

/** The browser's random code for today: 32 hex characters, made in the browser, never from the address. */
const VISITOR_CODE = /^[a-f0-9]{32}$/;

/** One page view, as the website's tracker sends it. */
export class SiteVisitDto {
  /** location.pathname + location.search. Only utm_* is kept from the query. */
  @IsString()
  @MaxLength(2048)
  path!: string;

  /** document.referrer; only its host is kept. */
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  referrer?: string;

  /** The browser's IANA time zone. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timeZone?: string;

  @IsOptional()
  @IsBoolean()
  signedIn?: boolean;

  /** navigator.webdriver: the page is driven by automation. */
  @IsOptional()
  @IsBoolean()
  automated?: boolean;

  @IsOptional()
  @Matches(VISITOR_CODE)
  visitor?: string;
}

/** The tracker's heartbeat: sent every 30 seconds while the tab is visible, and once when it closes. */
export class SitePingDto {
  /** location.pathname; only the cleaned path is kept. */
  @IsString()
  @MaxLength(2048)
  path!: string;

  @IsOptional()
  @IsBoolean()
  signedIn?: boolean;

  @IsOptional()
  @IsBoolean()
  automated?: boolean;

  @IsOptional()
  @Matches(VISITOR_CODE)
  visitor?: string;

  /** The tab was closed or hidden: the visitor is gone now. */
  @IsOptional()
  @IsBoolean()
  leaving?: boolean;
}
