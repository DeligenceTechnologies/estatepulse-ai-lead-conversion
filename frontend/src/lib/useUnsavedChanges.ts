import { useCallback, useContext, useEffect } from 'react';
import { UNSAFE_NavigationContext } from 'react-router-dom';
import { confirmToast } from './toast';
import { guardNavigator, isSignOutState, targetPath, type GuardableNavigator } from './navigationGuard';

const LEAVE = 'You have unsaved changes. Leave this page without saving them?';
const DISCARD = 'You have unsaved changes. Discard them?';

/** Pages a person is sent to when their session ends: never held up by a question. */
const isSignOut = (to: unknown, state?: unknown): boolean =>
  isSignOutState(state) || (targetPath(to)?.startsWith('/login') ?? false);

/**
 * While `dirty`, warns before the edits are lost: closing or reloading the tab
 * gets the browser's own prompt, and moving to another page in the app asks
 * first. The browser's back and forward buttons are not caught.
 *
 * Returns a check for the page's own actions that would throw the edits away
 * (reload, switch): it resolves true when there is nothing to lose or the
 * person agrees.
 */
export function useUnsavedChanges(dirty: boolean, leaveMessage = LEAVE): (question?: string) => Promise<boolean> {
  const { navigator } = useContext(UNSAFE_NavigationContext);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      // Older browsers only prompt when this is set.
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    const restore = guardNavigator(
      navigator as unknown as GuardableNavigator,
      () => confirmToast(leaveMessage, 'Leave'),
      isSignOut,
    );
    return () => {
      window.removeEventListener('beforeunload', warn);
      restore();
    };
  }, [dirty, navigator, leaveMessage]);

  return useCallback(
    (question = DISCARD) => (dirty ? confirmToast(question, 'Discard') : Promise.resolve(true)),
    [dirty],
  );
}
