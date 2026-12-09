/**
 * Hands a freshly verified session back to the tab that is waiting for it.
 *
 * An email link always opens in a new tab: no page can make a mail client reuse
 * an existing one. So after sign-up the owner has the "Check your email" tab and,
 * once they click the link, a second tab that verifies the address. The verify
 * tab announces the new session on this channel; a waiting "Check your email"
 * tab takes it, signs in and opens the app, and answers so the verify tab can
 * say "continue in your other tab" instead of opening a second copy of the app.
 *
 * Same browser and origin only (BroadcastChannel). With no waiting tab (link
 * opened on another device, or the first tab closed) nobody answers and the
 * verify tab signs in by itself, as before.
 */

const CHANNEL = 'ep-verify-email';

type HandoffMessage =
  | { type: 'verified'; token: string; expiresAt: number; id: string }
  | { type: 'claimed'; id: string };

const open = (): BroadcastChannel | null => {
  try {
    return typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL);
  } catch {
    return null;
  }
};

/**
 * In the verify tab: offers the session to a waiting tab. Resolves true when one
 * took it within `waitMs`, false when none did (or the browser has no channel).
 */
export const offerVerifiedSession = (token: string, expiresAt: number, waitMs = 1200): Promise<boolean> => {
  const channel = open();
  if (!channel) return Promise.resolve(false);
  const id = Math.random().toString(36).slice(2);
  return new Promise((resolve) => {
    const finish = (claimed: boolean): void => {
      clearTimeout(timer);
      channel.close();
      resolve(claimed);
    };
    const timer = setTimeout(() => finish(false), waitMs);
    channel.onmessage = (event: MessageEvent<HandoffMessage>) => {
      if (event.data?.type === 'claimed' && event.data.id === id) finish(true);
    };
    channel.postMessage({ type: 'verified', token, expiresAt, id } satisfies HandoffMessage);
  });
};

/**
 * In the "Check your email" tab: calls `onVerified` when another tab of this
 * browser verifies the address. Returns the unsubscribe.
 */
export const awaitVerifiedSession = (onVerified: (token: string, expiresAt: number) => void): (() => void) => {
  const channel = open();
  if (!channel) return () => {};
  let taken = false;
  channel.onmessage = (event: MessageEvent<HandoffMessage>) => {
    const m = event.data;
    if (m?.type !== 'verified' || taken) return;
    taken = true;
    channel.postMessage({ type: 'claimed', id: m.id } satisfies HandoffMessage);
    onVerified(m.token, m.expiresAt);
  };
  return () => channel.close();
};

/**
 * The sign-up claim, kept in this tab only (sessionStorage): a reload of "Check your email"
 * keeps waiting, and no other tab can spend it.
 */
const CLAIM_KEY = 'ep_signup_claim';

export const rememberSignupClaim = (claim: string): void => {
  try {
    sessionStorage.setItem(CLAIM_KEY, claim);
  } catch {
    /* this tab simply will not sign itself in */
  }
};

export const signupClaim = (): string | null => {
  try {
    return sessionStorage.getItem(CLAIM_KEY);
  } catch {
    return null;
  }
};

export const forgetSignupClaim = (): void => {
  try {
    sessionStorage.removeItem(CLAIM_KEY);
  } catch {
    /* nothing to clear */
  }
};
