export type MailProvider = 'ses';

export interface MailEnv {
  MAIL_PROVIDER?: MailProvider;
  MAIL_FROM?: string;
  AWS_SES_REGION?: string;
  AWS_SES_ACCESS_KEY_ID?: string;
  AWS_SES_SECRET_ACCESS_KEY?: string;
  AWS_SES_CONFIGURATION_SET?: string;
}

export interface AppEnv {
  /** The frontend's address, for links in emails. */
  APP_URL?: string;
  /** The support inbox (comma-separated); the first address also takes replies to the welcome email. */
  SUPPORT_NOTIFY_EMAIL?: string;
}

export interface AuthEnv {
  NODE_ENV: 'development' | 'test' | 'production';
  JWT_ACCESS_SECRET: string;
  JWT_REFRESH_SECRET: string;
  JWT_ACCESS_EXPIRES_IN_SECONDS: number;
  REFRESH_TOKEN_EXPIRES_IN_SECONDS: number;
  REFRESH_TOKEN_KEEP_SIGNED_IN_EXPIRES_IN_SECONDS: number;
  COOKIE_SECURE: boolean;
  EMAIL_VERIFICATION_REQUIRED: boolean;
}

export interface IntegrationEnv {
  APP_URL?: string;
  INTEGRATION_ENCRYPTION_KEY?: string;
  CALENDAR_WEBHOOK_BASE_URL?: string;
  PUBLIC_API_URL?: string;
  STRATEGY_ENGINE: boolean;
  ENGINE_POLL_MS: number;
  AI_OPENING_WAIT_MS: number;
  STRATEGY_STALE_MS: number;
  FOLLOWUP_POLL_MS: number;
  FOLLOWUP_BATCH_SIZE: number;
  FOLLOWUP_STUCK_AFTER_MS: number;
  OUTREACH_SCHEDULING_ENABLED: boolean;
  OUTREACH_POLL_MS: number;
  NODE_ENV: 'development' | 'test' | 'production';
}

/** CSV / Excel lead import and its Import Review queue. */
export interface FileImportEnv {
  FILE_IMPORT_ENABLED: boolean;
  FILE_IMPORT_MAX_BYTES: number;
  OUTREACH_SCHEDULING_ENABLED: boolean;
}

export interface DemoCallEnv {
  DEMO_TELNYX_API_KEY?: string;
  DEMO_TELNYX_FROM_NUMBER?: string;
  DEMO_TELNYX_PUBLIC_KEY?: string;
  DEMO_TELNYX_CONNECTION_ID?: string;
  DEMO_TELNYX_ASSISTANT_ID?: string;
  PUBLIC_API_URL?: string;
  DEMO_CALL_COUNTRIES: string;
  DEMO_CALL_DAILY_LIMIT: number;
  DEMO_CALL_PER_IP_PER_HOUR: number;
  DEMO_CALL_PER_NUMBER_PER_DAY: number;
  TURNSTILE_SECRET_KEY?: string;
  NODE_ENV?: string;
}

export interface QueueEnv {
  REDIS_URL: string;
  QUEUE_PREFIX: string;
  EMAIL_WORKER_ENABLED: boolean;
  EMAIL_WORKER_CONCURRENCY: number;
  CALL_WORKER_ENABLED: boolean;
  CALL_WORKER_CONCURRENCY: number;
  CALL_SLOT_TTL_MS: number;
}

export interface DailySummaryEnv {
  DAILY_SUMMARY_ENABLED: boolean;
  /** How long after its send time a summary the server missed (it was down) is still sent. */
  DAILY_SUMMARY_CATCH_UP_HOURS: number;
  DAILY_SUMMARY_POLL_MS: number;
  APP_URL?: string;
}

export interface NangoEnv {
  NANGO_SECRET_KEY?: string;
  NANGO_HOST?: string;
  NANGO_CONNECT_UI_URL?: string;
  NANGO_CALLBACK_URL?: string;
  NANGO_WEBHOOK_SIGNING_KEY?: string;
  GOOGLE_PICKER_API_KEY?: string;
  SLACK_SIGNING_SECRET?: string;
  SLACK_WORKER_ENABLED: boolean;
  INTEGRATION_WORKER_ENABLED: boolean;
  INTEGRATION_WORKER_CONCURRENCY: number;
  INTEGRATION_SYNC_MAX_RECORDS: number;
  INTEGRATION_SYNC_INTERVAL_SECONDS: number;
  PRIMARY_SYNC_INTERVAL_SECONDS: number;
}
