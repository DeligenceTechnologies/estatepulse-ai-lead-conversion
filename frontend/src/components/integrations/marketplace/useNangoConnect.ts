import { useCallback, useEffect, useRef, useState } from 'react';
import Nango, { type AuthErrorType, type ConnectUI, type ConnectUIEvent } from '@nangohq/frontend';
import { ApiError, messageFor } from '../../../lib/api';
import { integrationsApi, type ConnectSession, type IntegrationConnection } from '../../../utils/integrationsApi';

export type ConnectOutcome =
  | { kind: 'connected'; connection: IntegrationConnection }
  /** Nango reported success, but our server has not confirmed it yet (the webhook will). */
  | { kind: 'pending'; message: string }
  /** Closed without finishing. `hint` when it was probably not the person's choice (the provider's page showed an error). */
  | { kind: 'cancelled'; hint?: string }
  | { kind: 'failed'; message: string };

/** What a Connect UI error means to the person, in words they can act on. */
function connectErrorText(type: AuthErrorType, raw: string): string {
  switch (type) {
    case 'blocked_by_browser':
      return 'Your browser blocked the sign-in window. Allow pop-ups for this site and try again.';
    case 'connection_test_failed':
    case 'connection_validation_failed':
      return `The app did not accept those details. Check them and try again.${raw ? ` (${raw})` : ''}`;
    case 'resource_capped':
      return 'The connection limit for this integration has been reached. Please contact support.';
    case 'missing_auth_token':
    case 'missing_connect_session_token':
    case 'invalid_host_url':
      return 'The connect window could not start. Refresh the page and try again.';
    default:
      return raw || 'The app did not complete the authorization. Please try again.';
  }
}

/** The OAuth window was closed before it finished: by the person, or after the provider showed its own error page. */
const WINDOW_CLOSED_HINT =
  'The sign-in window closed before it finished. If the app showed an error there (for example about the redirect URI or the client), its OAuth settings need fixing — ask your administrator.';

/** A 4xx from confirm will not get better by waiting (not tagged for this office, account refused); anything else may. */
const permanent = (error: unknown) => error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429;

/**
 * Runs Nango's Connect UI for a new account (`connect`) or to repair one
 * (`reconnect`). Only one runs at a time: a second click while one is open is
 * ignored, so a double click never opens two windows or links twice.
 *
 * Success is only reported after the backend confirms the connection with
 * Nango (POST /integrations/connections/confirm). Nothing is "connected" on
 * the strength of the browser's word.
 */
export function useNangoConnect() {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  /** Nango's connect window is on screen (from its `ready` event until it closes). */
  const [windowOpen, setWindowOpen] = useState(false);
  const busyRef = useRef(false);
  const uiRef = useRef<ConnectUI | null>(null);

  // Leaving the page closes an open Connect window.
  useEffect(() => () => uiRef.current?.close(), []);

  const run = useCallback(async (key: string, start: () => Promise<ConnectSession>): Promise<ConnectOutcome> => {
    if (busyRef.current) return { kind: 'cancelled' };
    busyRef.current = true;
    setBusyKey(key);
    try {
      let session: ConnectSession;
      try {
        session = await start();
      } catch (error) {
        return { kind: 'failed', message: messageFor(error) };
      }
      return await new Promise<ConnectOutcome>((resolve) => {
        let settled = false;
        let lastError: { type: AuthErrorType; message: string } | null = null;
        /** The confirm call in flight: closing the window must wait for it, not drop the account. */
        let confirming: Promise<ConnectOutcome> | null = null;
        const finish = (outcome: ConnectOutcome) => {
          if (settled) return;
          settled = true;
          resolve(outcome);
        };

        const onEvent = async (event: ConnectUIEvent) => {
          switch (event.type) {
            case 'ready':
              setWindowOpen(true);
              return;
            case 'connect': {
              const { providerConfigKey, connectionId, isPending } = event.payload;
              if (isPending) {
                finish({ kind: 'pending', message: 'Almost done — the account will appear here once the provider finishes.' });
                return;
              }
              confirming = integrationsApi.confirm(providerConfigKey, connectionId).then(
                (connection): ConnectOutcome => ({ kind: 'connected', connection }),
                (error): ConnectOutcome =>
                  permanent(error)
                    ? { kind: 'failed', message: messageFor(error) }
                    : { kind: 'pending', message: `Authorized, but RealtyVA could not confirm it yet (${messageFor(error)}). It will appear here once confirmed.` },
              );
              finish(await confirming);
              return;
            }
            case 'error':
              // Connect UI shows the error itself and lets the person retry; remember it for when they close.
              lastError = { type: event.payload.errorType, message: event.payload.errorMessage ?? '' };
              return;
            case 'close':
              uiRef.current = null;
              setWindowOpen(false);
              if (confirming) finish(await confirming);
              else if (!lastError) finish({ kind: 'cancelled' });
              else if (lastError.type === 'window_closed') finish({ kind: 'cancelled', hint: WINDOW_CLOSED_HINT });
              else finish({ kind: 'failed', message: connectErrorText(lastError.type, lastError.message) });
              return;
            default:
              return;
          }
        };

        const nango = new Nango({ connectSessionToken: session.sessionToken, ...(session.apiURL ? { host: session.apiURL } : {}) });
        uiRef.current = nango.openConnectUI({
          sessionToken: session.sessionToken,
          ...(session.apiURL ? { apiURL: session.apiURL } : {}),
          ...(session.baseURL ? { baseURL: session.baseURL } : {}),
          // A closed OAuth popup counts as a failed attempt instead of a window that waits forever.
          detectClosedAuthWindow: true,
          onEvent,
        });
      });
    } finally {
      busyRef.current = false;
      setBusyKey(null);
      setWindowOpen(false);
    }
  }, []);

  const connect = useCallback((providerId: string) => run(`connect:${providerId}`, () => integrationsApi.connect(providerId)), [run]);
  const reconnect = useCallback(
    (connectionId: string) => run(`reconnect:${connectionId}`, () => integrationsApi.reconnect(connectionId)),
    [run],
  );

  return { connect, reconnect, busyKey, busy: busyKey !== null, windowOpen };
}
