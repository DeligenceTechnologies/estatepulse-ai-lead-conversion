/** Vocabulary for custom webhooks. */

/** The public route an owner pastes into any app. Root route (outside /api), listed in root-routes.ts. */
export const CUSTOM_WEBHOOK_INGEST_ROUTE = 'webhooks/custom';

/** Owner-facing routes, under /api. */
export const CUSTOM_WEBHOOK_ROUTE = 'v1/custom-webhooks';

/** Prefix of every URL token, so a token of another kind is told apart without a lookup. */
export const TOKEN_PREFIX = 'cwh_';
/** `cwh_` + 32 random bytes in base64url (43 characters). */
export const TOKEN_PATTERN = /^cwh_[A-Za-z0-9_-]{43}$/;

/** Why a delivery is held. */
export const HELD_AWAITING_MAPPING = 'awaiting_mapping';
export const HELD_PAUSED = 'paused';

/**
 * How many deliveries a webhook may hold. Past this they are acknowledged with
 * a 2xx (so the sender stops retrying) but not stored, and counted on the
 * webhook, rather than letting a forgotten setup fill the table.
 */
export const HELD_CAP = 500;

/**
 * How many deliveries a webhook that is on may take in an hour before it pauses
 * itself. Every lead it makes is called and texted on the office's account, so
 * a leaked URL or a runaway sender must not run unchecked. Far above what one
 * office's real lead sources send; later deliveries are held, not dropped, and
 * resuming releases them.
 */
export const LIVE_DELIVERIES_PER_HOUR = 120;

/** How long a replaced secret keeps verifying. */
export const SECRET_GRACE_MINUTES = 60;

/** On a lead made from a delivery held while the webhook was being set up: nobody has checked the mapping on it yet. */
export const CAPTURED_DURING_SETUP_REASON = 'Received while the webhook was being set up — review before contacting';

/** Mapping rows carry a JSON path of at most this many characters. */
export const MAX_PATH_CHARS = 255;
/** An extra field's name. */
export const MAX_CUSTOM_NAME = 60;
/** Held deliveries processed per batch when a webhook is switched on or resumed. */
export const RELEASE_BATCH = 50;
