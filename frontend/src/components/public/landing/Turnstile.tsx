import React, { useEffect, useRef } from 'react';

/**
 * Cloudflare Turnstile, the bot check on the homepage's "Call me now" form. The site key comes from
 * VITE_TURNSTILE_SITE_KEY; unset (local development) there is no check. The backend holds the
 * matching secret (TURNSTILE_SECRET_KEY) and verifies each token once.
 */
export const TURNSTILE_SITE_KEY: string | undefined = import.meta.env.VITE_TURNSTILE_SITE_KEY || undefined;

const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

interface TurnstileApi {
  render: (el: HTMLElement, options: Record<string, unknown>) => string;
  reset: (widgetId: string) => void;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let loading: Promise<TurnstileApi> | null = null;

/** Loads Cloudflare's script once, the first time a form needs it. */
function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SCRIPT;
    script.async = true;
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('Turnstile did not load')));
    script.onerror = () => {
      loading = null;
      reject(new Error('Turnstile did not load'));
    };
    document.head.appendChild(script);
  });
  return loading;
}

/**
 * The widget. Calls `onToken` with each new token, and with null when one expires or the check
 * fails. A token works once: bump `resetKey` after each submit to get a fresh one.
 */
export const Turnstile: React.FC<{
  onToken: (token: string | null) => void;
  resetKey: number;
  theme: 'light' | 'dark';
}> = ({ onToken, resetKey, theme }) => {
  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);
  const callback = useRef(onToken);
  callback.current = onToken;

  useEffect(() => {
    if (!TURNSTILE_SITE_KEY) return;
    let cancelled = false;
    loadTurnstile()
      .then((turnstile) => {
        if (cancelled || !box.current) return;
        widget.current = turnstile.render(box.current, {
          sitekey: TURNSTILE_SITE_KEY,
          theme,
          action: 'demo_call',
          callback: (token: string) => callback.current(token),
          'expired-callback': () => callback.current(null),
          'error-callback': () => callback.current(null),
        });
      })
      .catch(() => callback.current(null));
    return () => {
      cancelled = true;
      if (widget.current) window.turnstile?.remove(widget.current);
      widget.current = null;
    };
  }, [theme]);

  useEffect(() => {
    if (resetKey === 0 || !widget.current) return;
    callback.current(null);
    window.turnstile?.reset(widget.current);
  }, [resetKey]);

  return TURNSTILE_SITE_KEY ? <div ref={box} className="lp-dc-captcha" /> : null;
};
