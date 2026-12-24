import React, { useCallback, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { confirmToast } from '../../lib/toast';
import { IconButton } from './Button';

/** A discard question is on screen. Shared, so Escape and then a form's Cancel do not stack two. */
let asking = false;

/** The dialogs on screen, the newest last: Escape closes only the one on top. */
const openDialogs: object[] = [];

/**
 * A close that asks "Discard your changes?" first while `dirty`, and closes straight away
 * otherwise. For a form's own Cancel button, so it asks the same question as Escape and the
 * backdrop. One question at a time: pressing Escape again while it is open does not stack another,
 * and an answer that arrives after the dialog is gone does nothing.
 */
export function useConfirmClose(dirty: boolean | undefined, onClose: () => void): () => void {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  return useCallback(() => {
    if (!dirty) {
      onClose();
      return;
    }
    if (asking) return;
    asking = true;
    void confirmToast('Discard your changes?', 'Discard').then((discard) => {
      asking = false;
      if (discard && mounted.current) onClose();
    });
  }, [dirty, onClose]);
}

/**
 * The overlay the app's dialogs use: Escape and the backdrop close it, and the page behind does not scroll.
 *
 * With `dirty`, Escape, the backdrop and the close button ask "Discard your changes?" before
 * closing, so a half-filled form is not lost to a stray key. The backdrop closes only on a click
 * that both starts and ends on it: selecting text in a field and letting go outside the dialog is
 * not a click on the backdrop.
 *
 * It renders into document.body. A dialog opened from inside a card sits deep
 * in that card's markup, where the overlay only covered the part of the screen
 * its ancestors occupied; from the body it covers the whole screen the same way
 * wherever it was opened from.
 */
export const SheetModal: React.FC<{
  title: string;
  subtitle?: React.ReactNode;
  icon?: React.ReactNode;
  wide?: boolean;
  /** The form has unsaved changes: closing asks first. */
  dirty?: boolean;
  onClose: () => void;
  children: React.ReactNode;
}> = ({ title, subtitle, icon, wide, dirty, onClose, children }) => {
  const requestClose = useConfirmClose(dirty, onClose);
  const pressedOnBackdrop = useRef(false);

  // Escape closes the dialog on top only. It listens first (capture) and marks the key as handled,
  // so a window underneath (the lead details, a full-screen builder) that checks `defaultPrevented`
  // stays open.
  const me = useRef({});
  useEffect(() => {
    const id = me.current;
    openDialogs.push(id);
    return () => {
      const i = openDialogs.lastIndexOf(id);
      if (i >= 0) openDialogs.splice(i, 1);
    };
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || openDialogs[openDialogs.length - 1] !== me.current) return;
      e.preventDefault();
      requestClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [requestClose]);

  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  return createPortal(
    <div
      className="fixed inset-0 z-50 bg-scrim backdrop-blur-[2px] flex items-start justify-center p-4 overflow-y-auto"
      onMouseDown={(e) => {
        pressedOnBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        const onBackdrop = pressedOnBackdrop.current && e.target === e.currentTarget;
        pressedOnBackdrop.current = false;
        if (onBackdrop) requestClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`w-full ${wide ? 'max-w-4xl' : 'max-w-lg'} my-8`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4 shadow-2xl">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2 min-w-0">
              {icon}
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-white truncate">{title}</h3>
                {subtitle && <div className="text-xs text-slate-400 mt-0.5">{subtitle}</div>}
              </div>
            </div>
            <IconButton onClick={requestClose} aria-label="Close" icon={<X />} />
          </div>
          {children}
        </div>
      </div>
    </div>,
    document.body,
  );
};

/** The rose block used for failures across the app. Shows the server's own words. */
export const SheetError: React.FC<{ message: string; details?: string[] }> = ({ message, details }) => (
  <div className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2 space-y-1">
    <div>{message}</div>
    {details && details.length > 0 && (
      <ul className="list-disc pl-4 space-y-0.5">
        {details.map((d, i) => (
          <li key={i}>{d}</li>
        ))}
      </ul>
    )}
  </div>
);

/** Error text from anything thrown: the API's message when it has one. */
export const errorText = (e: unknown): string =>
  e instanceof Error && e.message ? e.message : 'Something went wrong. Please try again.';

/** The API's per-field validation messages, when the error carries them. */
export const errorDetails = (e: unknown): string[] => {
  const details = (e as { details?: { message: string }[] } | null)?.details;
  return Array.isArray(details) ? details.map((d) => d.message) : [];
};

