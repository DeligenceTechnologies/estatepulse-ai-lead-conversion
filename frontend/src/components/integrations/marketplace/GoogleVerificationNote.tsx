import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, ShieldCheck, X } from 'lucide-react';

/**
 * Google is still reviewing RealtyVA's Google OAuth app. Until it is approved, Google's
 * sign-in page says "Google hasn't verified this app" when someone connects Google Sheets,
 * Google Forms or Gmail. These notes tell people why and how to continue.
 *
 * Set this to false once Google verifies the app: every note below then disappears.
 */
export const GOOGLE_VERIFICATION_PENDING = true;

/** The Google apps (google-sheet, google-forms, google-mail) all sign in through RealtyVA's Google app. */
export const isGoogleProvider = (providerId: string | null | undefined): boolean =>
  GOOGLE_VERIFICATION_PENDING && !!providerId && providerId.startsWith('google');

/** "Verification in progress", with a slow pulsing dot. */
const ReviewPill: React.FC = () => (
  <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-2xs font-semibold uppercase tracking-wide text-amber-300">
    <span className="w-1.5 h-1.5 rounded-full bg-amber-400 motion-safe:animate-pulse" />
    Verification in progress
  </span>
);

/** A button name on Google's page, drawn like a key so it is easy to spot. */
const Key: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span className="inline-flex items-center whitespace-nowrap rounded-md border border-emerald-500/50 bg-emerald-500/15 px-1.5 py-0.5 font-semibold text-emerald-200">
    {children}
  </span>
);

const HowToContinue: React.FC = () => (
  <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-200">
    <span className="font-semibold">To continue on Google’s page, click</span>
    <Key>Advanced</Key>
    <ArrowRight className="w-3.5 h-3.5 text-emerald-300" aria-label="then" />
    <Key>Go to … (unsafe)</Key>
  </div>
);

const ShieldBadge: React.FC = () => (
  <span className="w-9 h-9 shrink-0 rounded-xl bg-gradient-to-br from-emerald-400 to-teal-600 text-on-accent grid place-items-center shadow-md shadow-emerald-500/30">
    <ShieldCheck className="w-5 h-5" />
  </span>
);

/** Shown in a Google app's details, next to its Connect button, so people know before they start. */
export const GoogleVerificationNote: React.FC = () => (
  <div
    role="note"
    className="relative overflow-hidden rounded-xl border-2 border-emerald-500/60 bg-gradient-to-br from-emerald-500/15 via-emerald-500/5 to-sky-500/15 p-3.5 shadow-lg shadow-emerald-500/10"
  >
    <span className="absolute inset-y-0 left-0 w-1 bg-gradient-to-b from-emerald-400 via-teal-400 to-sky-400" aria-hidden />
    <div className="flex items-start gap-3">
      <ShieldBadge />
      <div className="min-w-0 space-y-2">
        <ReviewPill />
        <div className="text-sm font-bold text-emerald-200">Google may show a warning. It is safe to continue.</div>
        <p className="text-xs leading-relaxed text-slate-200">
          We have submitted RealtyVA to Google for app verification. Google is reviewing it now, and{' '}
          <strong className="font-semibold text-emerald-200">it will be verified shortly</strong>. Until then, Google’s
          sign-in page says “Google hasn’t verified this app”. RealtyVA is completely safe to use, and it only uses this
          access for this integration.
        </p>
        <HowToContinue />
      </div>
    </div>
  </div>
);

/** How long after Nango's window is ready the banner slides in, so Nango's window always comes first. */
const BANNER_DELAY_MS = 400;

/**
 * Shown at the top of the screen, over Nango's connect window, once that window is open for a
 * Google app: Nango's window and Google's sign-in popup are not ours to change, so the
 * explanation sits above them. Nango's window is a full-screen iframe at z-index 9999, hence
 * the portal and 10000.
 */
export const GoogleVerificationBanner: React.FC = () => {
  const [dismissed, setDismissed] = useState(false);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setShown(true), BANNER_DELAY_MS);
    return () => window.clearTimeout(t);
  }, []);
  if (dismissed) return null;
  return createPortal(
    <div className="fixed inset-x-0 top-3 px-3 flex justify-center pointer-events-none" style={{ zIndex: 10000 }}>
      <div
        role="status"
        aria-live="polite"
        aria-hidden={!shown}
        className={`relative w-full max-w-3xl overflow-hidden rounded-xl border-2 border-emerald-500/70 bg-slate-900 shadow-2xl shadow-emerald-500/20 transition-all duration-300 ease-out motion-reduce:transition-none ${
          shown ? 'pointer-events-auto opacity-100 translate-y-0' : 'opacity-0 -translate-y-3'
        }`}
      >
        <span className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-emerald-400 via-teal-400 to-sky-400" aria-hidden />
        <div className="flex items-start gap-3 bg-gradient-to-br from-emerald-500/15 via-transparent to-sky-500/10 px-4 pt-3.5 pb-3">
          <ShieldBadge />
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <span className="text-sm font-bold text-white">Seeing “Google hasn’t verified this app”? It is safe to continue.</span>
              <ReviewPill />
            </div>
            <p className="text-xs leading-relaxed text-slate-200">
              We have submitted RealtyVA to Google for verification, and{' '}
              <strong className="font-semibold text-emerald-200">it will be verified shortly</strong>. RealtyVA is
              completely safe to use.
            </p>
            <HowToContinue />
          </div>
          <button
            type="button"
            onClick={() => setDismissed(true)}
            aria-label="Hide this note"
            className="p-1 -m-1 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
};
