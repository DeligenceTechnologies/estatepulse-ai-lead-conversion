/**
 * The sign-up tab's "has the emailed link been opened yet?" question (POST /auth/signup-claim).
 *
 * It is asked every few seconds while a person waits for the email, so it must not count against
 * the sign-in limit: it used that up in about two and a half minutes and locked the new user out of
 * signing in (QA OS-1). It carries a long random token, not a password, so it gets its own limit,
 * sized for normal polling. Login, sign-up, password reset and every other POST under /auth keep
 * the sign-in limit unchanged.
 */
export const SIGNUP_CLAIM_PATH = '/signup-claim';

/** Per address, per minute. The page asks at most 12 times a minute; this leaves room for a second tab and coming back to the tab. */
export const SIGNUP_CLAIM_PER_MINUTE = 30;

/** `path` as Express gives it inside the /auth mount ("/signup-claim"), with or without a trailing slash. */
export const isSignupClaim = (req: { method: string; path: string }): boolean =>
  req.method === 'POST' && req.path.replace(/\/+$/, '') === SIGNUP_CLAIM_PATH;
