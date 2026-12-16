/**
 * The router's history object, as far as a guard needs it. React Router's
 * BrowserRouter has no useBlocker (that needs a data router), but every in-app
 * move (navigate(), <Link>, setSearchParams) goes through its push or replace.
 */
export interface GuardableNavigator {
  push: (...args: any[]) => void;
  replace: (...args: any[]) => void;
}

/**
 * The navigation state of a deliberate sign-out (to the home page): no unsaved-changes
 * question holds it up, as the session is already gone.
 */
export const SIGNED_OUT = { signedOut: true } as const;

/** Whether a move's navigation state is a sign-out's. */
export const isSignOutState = (state: unknown): boolean =>
  Boolean(state && typeof state === 'object' && (state as { signedOut?: unknown }).signedOut === true);

/** The path a navigate() target points at: "/login?x=1" and { pathname: '/login' } both give "/login"; undefined for a search-only move. */
export function targetPath(to: unknown): string | undefined {
  if (typeof to === 'string') return to.split(/[?#]/)[0] || undefined;
  if (to && typeof to === 'object' && 'pathname' in to) {
    const p = (to as { pathname?: unknown }).pathname;
    return typeof p === 'string' && p ? p : undefined;
  }
  return undefined;
}

interface Guard {
  ask: () => Promise<boolean>;
  skip: (to: unknown, state?: unknown) => boolean;
}

interface Installed {
  push: GuardableNavigator['push'];
  replace: GuardableNavigator['replace'];
  guards: Set<Guard>;
  asking: boolean;
}

/**
 * One patch per navigator, shared by every guard on it. Each guard patching
 * push/replace on its own broke when two were undone out of order: the later
 * restore put back a wrapper of a guard already gone, and every move after
 * that asked a question nobody could clear.
 */
const installed = new WeakMap<GuardableNavigator, Installed>();

/**
 * Makes every move through `navigator` ask first; `ask` resolves true to go
 * ahead. Moves `skip` approves go straight through (signing out must never be
 * held up by a question). While one question is open, further moves are
 * ignored, so a double click does not stack two questions. With several guards
 * on, the newest one asks.
 *
 * Returns the function that takes this guard off; the navigator is put back
 * as it was once no guard is left.
 */
export function guardNavigator(
  navigator: GuardableNavigator,
  ask: () => Promise<boolean>,
  skip: (to: unknown, state?: unknown) => boolean = () => false,
): () => void {
  let state = installed.get(navigator);
  if (!state) {
    const s: Installed = { push: navigator.push, replace: navigator.replace, guards: new Set(), asking: false };
    const guarded =
      (go: (...args: any[]) => void) =>
      (...args: any[]) => {
        const holding = [...s.guards].filter((g) => !g.skip(args[0], args[1]));
        if (holding.length === 0) return go.apply(navigator, args);
        if (s.asking) return;
        s.asking = true;
        holding[holding.length - 1].ask().then(
          (ok) => {
            s.asking = false;
            if (ok) go.apply(navigator, args);
          },
          () => {
            s.asking = false;
          },
        );
      };
    navigator.push = guarded(s.push);
    navigator.replace = guarded(s.replace);
    installed.set(navigator, s);
    state = s;
  }
  const guard: Guard = { ask, skip };
  const current = state;
  current.guards.add(guard);
  return () => {
    current.guards.delete(guard);
    if (current.guards.size > 0 || installed.get(navigator) !== current) return;
    navigator.push = current.push;
    navigator.replace = current.replace;
    installed.delete(navigator);
  };
}
