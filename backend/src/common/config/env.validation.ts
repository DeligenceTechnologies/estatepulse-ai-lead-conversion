import Joi from 'joi';

const POSTGRES_URL = /^postgres(ql)?:\/\/\S+$/;
// "no-reply@example.com" or "RealtyVA <no-reply@example.com>".
const MAIL_FROM_FORMAT = /^(?:[^<>@]*\S\s*<[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+>|[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)$/;

export const envValidationSchema = Joi.object({
    DATABASE_URL: Joi.string().pattern(POSTGRES_URL).required(),
    DIRECT_URL: Joi.string().pattern(POSTGRES_URL).required(),
    REDIS_URL: Joi.string().uri({ scheme: ['redis', 'rediss'] }).required(),
    // Each environment sharing one Redis needs its own, or their workers take each other's jobs.
    QUEUE_PREFIX: Joi.string().pattern(/^[A-Za-z0-9_-]+$/).default('realtyva'),
    EMAIL_WORKER_ENABLED: Joi.boolean().truthy('true').truthy('1').falsy('false').falsy('0').empty('').default(true),
    EMAIL_WORKER_CONCURRENCY: Joi.number().integer().min(1).max(50).default(5),
    CALL_WORKER_ENABLED: Joi.boolean().truthy('true').truthy('1').falsy('false').falsy('0').empty('').default(true),
    CALL_WORKER_CONCURRENCY: Joi.number().integer().min(1).max(200).default(20),
    CALL_SLOT_TTL_MS: Joi.number().integer().min(60_000).default(1_800_000),

    PORT: Joi.number().port().default(4000),

    NODE_ENV: Joi.string()
        .valid('development', 'test', 'production')
        .default('development'),

    LOG_LEVEL: Joi.string().default('info'),

    CORS_ORIGINS: Joi.string().empty('').optional(),

    APP_URL: Joi.string().uri({ scheme: ['http', 'https'] }).empty('').optional(),
    // The admin console's address (links in support emails to staff) and where new support requests are emailed.
    ADMIN_URL: Joi.string().uri({ scheme: ['http', 'https'] }).empty('').optional(),
    SUPPORT_NOTIFY_EMAIL: Joi.string().email({ tlds: { allow: false }, multiple: true, separator: ',' }).empty('').optional(),

    JWT_ACCESS_SECRET: Joi.string().min(32).required(),
    JWT_REFRESH_SECRET: Joi.string().min(32).invalid(Joi.ref('JWT_ACCESS_SECRET')).required(),
    JWT_ACCESS_EXPIRES_IN_SECONDS: Joi.number().integer().positive().default(15 * 60),
    REFRESH_TOKEN_EXPIRES_IN_SECONDS: Joi.number().integer().positive().default(24 * 60 * 60),
    REFRESH_TOKEN_KEEP_SIGNED_IN_EXPIRES_IN_SECONDS: Joi.number().integer().positive().default(30 * 24 * 60 * 60),
    COOKIE_SECURE: Joi.boolean()
        .truthy('true')
        .falsy('false')
        .empty('')
        .default(Joi.ref('NODE_ENV', { adjust: (env) => env === 'production' })),
    // New sign-ups must click the emailed link before they can sign in. Needs
    // MAIL_PROVIDER and APP_URL: the server refuses to boot with it on without them.
    EMAIL_VERIFICATION_REQUIRED: Joi.boolean()
        .truthy('true')
        .truthy('1')
        .falsy('false')
        .falsy('0')
        .empty('')
        .default(Joi.ref('NODE_ENV', { adjust: (env) => env === 'production' })),

    MAIL_PROVIDER: Joi.string().valid('ses').empty('').optional(),

    MAIL_FROM: Joi.string().trim().pattern(MAIL_FROM_FORMAT).empty('').when('MAIL_PROVIDER', {
        is: Joi.exist(),
        then: Joi.required(),
    }),

    AWS_SES_REGION: Joi.string().pattern(/^[a-z]{2}(-[a-z]+)+-\d$/).empty('').when('MAIL_PROVIDER', {
        is: 'ses',
        then: Joi.required(),
    }),
    // Both or neither. Unset = the AWS default credential chain (IAM role on
    // EC2/ECS/EKS/Lambda, AWS_PROFILE, AWS_ACCESS_KEY_ID...), preferred in production.
    AWS_SES_ACCESS_KEY_ID: Joi.string().empty('').optional(),
    AWS_SES_SECRET_ACCESS_KEY: Joi.string().empty('').optional(),
    // Routes bounce/complaint/delivery events to the configuration set's event destinations.
    AWS_SES_CONFIGURATION_SET: Joi.string().empty('').optional(),

    INTEGRATION_ENCRYPTION_KEY: Joi.string().base64().empty('').optional(),

    // Nango (Integration Marketplace). All optional: without NANGO_SECRET_KEY the
    // marketplace shows every integration as "configuration required" and nothing
    // can be connected. The keys never leave the server.
    NANGO_SECRET_KEY: Joi.string().empty('').optional(),
    // Self-hosted Nango only, e.g. https://nango.example.com. Unset = Nango Cloud.
    NANGO_HOST: Joi.string().uri({ scheme: ['http', 'https'] }).empty('').optional(),
    // Self-hosted Connect UI only. Unset = https://connect.nango.dev.
    NANGO_CONNECT_UI_URL: Joi.string().uri({ scheme: ['http', 'https'] }).empty('').optional(),
    // Only when Nango's Environment Settings → Callback URL is not <NANGO_HOST>/oauth/callback
    // (the local Docker Nango uses https://localhost:3443/oauth/callback). Shown to admins as the
    // redirect URL to register in a provider's OAuth app.
    NANGO_CALLBACK_URL: Joi.string().uri({ scheme: ['http', 'https'] }).empty('').optional(),
    // Environment Settings → Webhooks → signing key (not the API key). Without it every webhook is refused.
    NANGO_WEBHOOK_SIGNING_KEY: Joi.string().empty('').optional(),
    // Google Cloud → Credentials → API key, in the SAME project as GOOGLE_CLIENT_ID, restricted to our website
    // and the Google Picker API. Sent to the browser (it is not a secret). Unset = nobody can choose a new
    // Google Sheet or Form; ones already set up keep syncing.
    GOOGLE_PICKER_API_KEY: Joi.string().empty('').optional(),
    // Nango integrations are added, edited and deleted by RealtyVA staff in the admin console
    // (Integrations). Nothing here decides who may: the platform admin role does.
    // Slack app → Basic Information → Signing Secret. Checks every request Slack sends to
    // /webhooks/slack/*. Unset = those routes answer 503. (SLACK_CLIENT_ID / _SECRET are read
    // by the Nango .env sync like every other <PROVIDER>_CLIENT_ID.)
    SLACK_SIGNING_SECRET: Joi.string().empty('').optional(),
    // Posts queued Slack alerts. Off on an instance that should only serve requests.
    SLACK_WORKER_ENABLED: Joi.boolean().truthy('true').truthy('1').falsy('false').falsy('0').empty('').default(true),
    INTEGRATION_WORKER_ENABLED: Joi.boolean().truthy('true').truthy('1').falsy('false').falsy('0').empty('').default(true),
    INTEGRATION_WORKER_CONCURRENCY: Joi.number().integer().min(1).max(20).default(2),
    // Upper bound on records read in one sync, so one huge table cannot hold a worker for hours.
    INTEGRATION_SYNC_MAX_RECORDS: Joi.number().integer().min(100).max(200_000).default(20_000),
    // Seconds between automatic syncs of every connected account (provider -> RealtyVA). 0 or empty = off.
    INTEGRATION_SYNC_INTERVAL_SECONDS: Joi.number().integer().min(0).max(86_400).empty('').default(0),
    // Primary sync: seconds between runs, both ways (RealtyVA -> app and edits made in the app -> RealtyVA). 5 to 3600.
    PRIMARY_SYNC_INTERVAL_SECONDS: Joi.number().integer().min(5).max(3_600).empty('').default(30),

    // CSV / Excel lead import (Leads → Add Leads → Import) and its Import Review queue. Off: those routes answer 404 and the app hides them.
    FILE_IMPORT_ENABLED: Joi.boolean().truthy('true').truthy('1').falsy('false').falsy('0').empty('').default(true),
    // Largest file accepted, in bytes (5 MB by default; the request itself is capped at 20 MB).
    FILE_IMPORT_MAX_BYTES: Joi.number().integer().positive().max(20 * 1024 * 1024).default(5 * 1024 * 1024),

    // Public https address of this API, e.g. https://api.example.com. When set, Calendly and Cal.com
    // push booking changes to POST /calendar-webhooks/:connectionId; without it availability is polled only.
    CALENDAR_WEBHOOK_BASE_URL: Joi.string().uri({ scheme: ['https'] }).empty('').optional(),

    // Public address of this API that third parties call back: Telnyx call events
    // and AI tool calls, e.g. https://api.example.com.
    PUBLIC_API_URL: Joi.string().uri({ scheme: ['http', 'https'] }).empty('').optional(),
    // Calls and texts real people: off unless explicitly switched on.
    STRATEGY_ENGINE: Joi.boolean().truthy('true').truthy('1').falsy('false').falsy('0').empty('').default(false),
    ENGINE_POLL_MS: Joi.number().integer().positive().default(15_000),
    // Test mode for a shared dev database, never production: the AI calls and texts only these numbers
    // (comma-separated E.164; "sms:+1…" = text only, never called). Empty: everyone, as normal.
    CONTACT_ONLY_NUMBERS: Joi.string().empty('').optional(),
    // On an AI call the assistant waits for answering-machine detection to say a person picked up, at most this long. 0 starts it at once.
    AI_OPENING_WAIT_MS: Joi.number().integer().min(0).default(5_000),
    STRATEGY_STALE_MS: Joi.number().integer().positive().default(86_400_000),
    FOLLOWUP_POLL_MS: Joi.number().integer().positive().default(60_000),
    FOLLOWUP_BATCH_SIZE: Joi.number().integer().positive().default(20),
    FOLLOWUP_STUCK_AFTER_MS: Joi.number().integer().positive().default(600_000),
    // "Call now / schedule" for approved leads, paced by the org's call limits.
    OUTREACH_SCHEDULING_ENABLED: Joi.boolean().truthy('true').truthy('1').falsy('false').falsy('0').empty('').default(false),
    OUTREACH_POLL_MS: Joi.number().integer().positive().default(15_000),

    // The owners' daily summary email: leads, calls, texts and meetings. Each
    // organization picks its send time in Settings; one the server missed (it
    // was down) still goes out for DAILY_SUMMARY_CATCH_UP_HOURS after it.
    DAILY_SUMMARY_ENABLED: Joi.boolean().truthy('true').truthy('1').falsy('false').falsy('0').empty('').default(true),
    DAILY_SUMMARY_CATCH_UP_HOURS: Joi.number().integer().min(1).max(12).default(6),
    DAILY_SUMMARY_POLL_MS: Joi.number().integer().min(10_000).default(60_000),

    // Billing (Stripe). Without STRIPE_SECRET_KEY the app runs on the free plan for
    // everyone and checkout answers "not configured"; it never fakes a payment.
    // The key must belong to STRIPE_MODE: a live key in test mode (or the reverse)
    // refuses to boot rather than charge the wrong account.
    STRIPE_MODE: Joi.string().valid('test', 'live').default('test'),
    STRIPE_SECRET_KEY: Joi.string().empty('').when('STRIPE_MODE', {
        is: 'live',
        then: Joi.string().pattern(/^(sk|rk)_live_\w+$/).messages({ 'string.pattern.base': 'STRIPE_SECRET_KEY must be a live key (sk_live_/rk_live_) when STRIPE_MODE=live' }),
        otherwise: Joi.string().pattern(/^(sk|rk)_test_\w+$/).messages({ 'string.pattern.base': 'STRIPE_SECRET_KEY must be a test key (sk_test_/rk_test_) when STRIPE_MODE=test' }),
    }).optional(),
    STRIPE_PUBLISHABLE_KEY: Joi.string().pattern(/^pk_(test|live)_\w+$/).empty('').optional(),
    STRIPE_WEBHOOK_SECRET: Joi.string().pattern(/^whsec_\w+$/).empty('').optional(),
    STRIPE_PORTAL_CONFIGURATION_ID: Joi.string().pattern(/^bpc_\w+$/).empty('').optional(),
    STRIPE_AUTOMATIC_TAX: Joi.boolean().truthy('true').truthy('1').falsy('false').falsy('0').empty('').default(false),
    STRIPE_ALLOW_PROMOTION_CODES: Joi.boolean().truthy('true').truthy('1').falsy('false').falsy('0').empty('').default(false),
    STRIPE_STARTER_MONTHLY_PRICE_ID: Joi.string().pattern(/^price_\w+$/).empty('').optional(),
    STRIPE_STARTER_YEARLY_PRICE_ID: Joi.string().pattern(/^price_\w+$/).empty('').optional(),
    STRIPE_PROFESSIONAL_MONTHLY_PRICE_ID: Joi.string().pattern(/^price_\w+$/).empty('').optional(),
    STRIPE_PROFESSIONAL_YEARLY_PRICE_ID: Joi.string().pattern(/^price_\w+$/).empty('').optional(),
    STRIPE_BUSINESS_MONTHLY_PRICE_ID: Joi.string().pattern(/^price_\w+$/).empty('').optional(),
    STRIPE_BUSINESS_YEARLY_PRICE_ID: Joi.string().pattern(/^price_\w+$/).empty('').optional(),
    // Must equal the currency of every configured Stripe Price; checkout checks it.
    BILLING_CURRENCY: Joi.string().pattern(/^[a-zA-Z]{3}$/).default('inr'),
    // Default ${APP_URL}/billing/success, /billing/cancel and /settings?tab=billing.
    BILLING_SUCCESS_URL: Joi.string().uri({ scheme: ['http', 'https'] }).empty('').optional(),
    BILLING_CANCEL_URL: Joi.string().uri({ scheme: ['http', 'https'] }).empty('').optional(),
    BILLING_PORTAL_RETURN_URL: Joi.string().uri({ scheme: ['http', 'https'] }).empty('').optional(),
    // Free trial on an organization's FIRST paid subscription. 0 = none.
    BILLING_TRIAL_DAYS: Joi.number().integer().min(0).max(730).default(0),
    // How long a past_due subscription keeps its paid features while Stripe retries the card.
    BILLING_PAST_DUE_GRACE_DAYS: Joi.number().integer().min(0).max(60).default(7),
    // Subscribing in the app. Off: checkout is refused; staff give access from the admin console instead.
    BILLING_CHECKOUT_ENABLED: Joi.boolean().truthy('true').truthy('1').falsy('false').falsy('0').empty('').default(false),
    // The free month every organization gets from its first sign-in, then "Book a demo".
    // observe: trials run and are shown, and what would be blocked after one ends is only logged.
    // enforce: an organization whose trial ended is locked. off: no trials.
    TRIAL_MODE: Joi.string().valid('off', 'observe', 'enforce').empty('').default('observe'),
    TRIAL_DAYS: Joi.number().integer().min(1).max(365).empty('').default(30),
    // Off: plan features and limits are computed and logged ("would block") but not
    // enforced, so turning billing on does not lock existing organizations out.
    BILLING_ENFORCEMENT_ENABLED: Joi.boolean().truthy('true').truthy('1').falsy('false').falsy('0').empty('').default(false),
    BILLING_ALLOW_IMMEDIATE_CANCEL: Joi.boolean().truthy('true').truthy('1').falsy('false').falsy('0').empty('').default(false),
    // Retries failed webhook events and re-reads stale subscriptions from Stripe.
    BILLING_RECONCILE_ENABLED: Joi.boolean().truthy('true').truthy('1').falsy('false').falsy('0').empty('').default(true),

    // Ask RealtyVA, the in-app assistant. Off: its routes answer 503 and the app hides it.
    ASSISTANT_ENABLED: Joi.boolean().truthy('true').truthy('1').falsy('false').falsy('0').empty('').default(false),
    AI_PROVIDER: Joi.string().valid('claude', 'openai').empty('').default('claude'),
    ANTHROPIC_API_KEY: Joi.string()
      .empty('')
      .when('AI_PROVIDER', { is: 'claude', then: Joi.when('ASSISTANT_ENABLED', { is: true, then: Joi.required() }) }),
    ANTHROPIC_MODEL: Joi.string().empty('').default('claude-opus-5-5'),
    OPENAI_API_KEY: Joi.string()
      .empty('')
      .when('AI_PROVIDER', { is: 'openai', then: Joi.when('ASSISTANT_ENABLED', { is: true, then: Joi.required() }) }),
    OPENAI_MODEL: Joi.string().empty('').default('gpt-5'),
    // Seals organizations' own AI API keys (bring your own key) with AES-256-GCM: 32 random bytes, base64.
    // Unset = organizations cannot connect their own key and every request uses RealtyVA's. Changing it makes
    // every saved organization key unreadable (owners are asked to connect theirs again).
    AI_KEY_ENCRYPTION_KEY: Joi.string().base64().empty('').optional(),
    // Assistant tools to switch off without a deploy, comma-separated (e.g. "text_send,meeting_book").
    // They stay in the model's tool list, so the prompt cache holds, but answer "switched off for now".
    ASSISTANT_DISABLED_TOOLS: Joi.string().empty('').default(''),
    // A chat whose last request to the model was this many tokens or more is summarized before its
    // next message: the model gets its own notes on the older messages plus the latest ones.
    ASSISTANT_COMPACT_AT_TOKENS: Joi.number().integer().min(8000).empty('').default(60000),

    // "Call me now" on the homepage: RealtyVA's own Telnyx account, apart from every customer's.
    // Without the key, number and public key the demo answers "not available".
    DEMO_TELNYX_API_KEY: Joi.string().empty('').optional(),
    // With its country code; spaces and dashes are fine ("+1-555-000-1234").
    DEMO_TELNYX_FROM_NUMBER: Joi.string().empty('').optional(),
    // Telnyx portal → Keys & Credentials → Public Key; proves call events really come from Telnyx.
    DEMO_TELNYX_PUBLIC_KEY: Joi.string().empty('').optional(),
    // Optional: the Voice API application the number belongs to (looked up from the number when empty)
    // and the AI assistant to use (one is created on first use when empty).
    DEMO_TELNYX_CONNECTION_ID: Joi.string().empty('').optional(),
    DEMO_TELNYX_ASSISTANT_ID: Joi.string().empty('').optional(),
    // Country calling codes the demo may dial, comma-separated (e.g. "+1,+91"). Guards against toll fraud.
    DEMO_CALL_COUNTRIES: Joi.string().empty('').default('+1'),
    // Tries one visitor (IP) gets per hour, and calls one phone number gets per day. 0 turns that limit off (for testing).
    DEMO_CALL_PER_IP_PER_HOUR: Joi.number().integer().min(0).empty('').default(3),
    DEMO_CALL_PER_NUMBER_PER_DAY: Joi.number().integer().min(0).empty('').default(3),
    // Most demo calls placed in one UTC day, across all visitors.
    DEMO_CALL_DAILY_LIMIT: Joi.number().integer().min(1).empty('').default(50),
    // Cloudflare Turnstile secret key: the "Call me now" form must pass its check before anything is
    // dialed (the frontend holds the site key, VITE_TURNSTILE_SITE_KEY). Required in production:
    // without it the demo answers "not available". Unset in development = no check.
    TURNSTILE_SECRET_KEY: Joi.string().empty('').optional(),
}).and('AWS_SES_ACCESS_KEY_ID', 'AWS_SES_SECRET_ACCESS_KEY');