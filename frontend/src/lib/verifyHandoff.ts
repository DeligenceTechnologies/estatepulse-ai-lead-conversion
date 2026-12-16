/**
 * Tells the tab that is waiting that its email was just verified.
 *
 * An email link always opens in a new tab: no page can make a mail client reuse
 * an existing one. So after sign-up the owner has the "Check your email" tab and,
 * once they click the link, a second tab that verifies the address. The verify
 * tab announces it on this channel; a waiting "Check your email" tab switches to
 * "Sign in" with the email filled in, and answers so the verify tab can say
 * "go back to the tab where you signed up". No session is passed: the owner signs
 * in with their password, in their own tab.
 *
 * Same browser and origin only (BroadcastChannel). Elsewhere (link opened on a
 * phone, another browser) the waiting tab learns it from the server instead
 * (POST /auth/signup-claim).
 */

const CHANNEL = 'ep-verify-email';

type HandoffMessage = { type: 'verified'; email: string; id: string } | { type: 'noticed'; id: string };

const open = (): BroadcastChannel | null => {
  try {
    return typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL);
  } catch {
    return null;
  }
};

/**
 * In the verify tab: tells a waiting tab the address is verified. Resolves true when one
 * answered within `waitMs`, false when none did (or the browser has no channel).
 */
export const announceVerified = (email: string, waitMs = 1200): Promise<boolean> => {
  const channel = open();
  if (!channel) return Promise.resolve(false);
  const id = Math.random().toString(36).slice(2);
  return new Promise((resolve) => {
    const finish = (noticed: boolean): void => {
      clearTimeout(timer);
      channel.close();
      resolve(noticed);
    };
    const timer = setTimeout(() => finish(false), waitMs);
    channel.onmessage = (event: MessageEvent<HandoffMessage>) => {
      if (event.data?.type === 'noticed' && event.data.id === id) finish(true);
    };
    channel.postMessage({ type: 'verified', email, id } satisfies HandoffMessage);
  });
};

/**
 * In the "Check your email" tab: calls `onVerified` when another tab of this browser
 * verifies the address. Returns the unsubscribe.
 */
export const awaitVerified = (onVerified: (email: string) => void): (() => void) => {
  const channel = open();
  if (!channel) return () => {};
  let noticed = false;
  channel.onmessage = (event: MessageEvent<HandoffMessage>) => {
    const m = event.data;
    if (m?.type !== 'verified' || noticed) return;
    noticed = true;
    channel.postMessage({ type: 'noticed', id: m.id } satisfies HandoffMessage);
    onVerified(m.email);
  };
  return () => channel.close();
};

/**
 * The sign-up claim, kept in this tab only (sessionStorage): a reload of "Check your email"
 * keeps waiting, and no other tab can use it.
 */
const CLAIM_KEY = 'ep_signup_claim';

export const rememberSignupClaim = (claim: string): void => {
  try {
    sessionStorage.setItem(CLAIM_KEY, claim);
  } catch {
    /* this tab then only hears of it from the verify tab */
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
