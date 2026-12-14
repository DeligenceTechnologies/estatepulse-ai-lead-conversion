import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';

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
}
