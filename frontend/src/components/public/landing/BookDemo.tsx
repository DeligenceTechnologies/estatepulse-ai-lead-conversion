import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CalendarDays, ExternalLink, PhoneCall, X } from 'lucide-react';
import { DEMO_HOST, DEMO_URL, demoEmbedUrl } from './demo';
import { DemoCallButton } from './DemoCallModal';

/** How long the calendar may take to appear before the dialog offers the new-tab link instead. */
const SLOW_MS = 12_000;

type Status = 'loading' | 'ready' | 'stuck';

/**
 * A "Book a demo" button that opens the demo calendar in a dialog on the page,
 * so nobody has to leave the site to book. The calendar loads only when the
 * dialog opens. Escape, the close button or a click outside the card closes it,
 * and the calendar can also be opened in a new tab.
 *
 * The frame's own load event fires even when Calendly cannot show the calendar
 * (it needs its cookies, which some browsers block inside another site, and an
 * http:// page such as local development never gets them). So the dialog waits
 * for the calendar's own message instead, and if none comes it says so and
 * offers the new tab.
 *
 * The dialog is rendered at the page's root (.lp), not beside the button: the
 * buttons sit on dark panels that recolor their insides, and the dialog must
 * keep the page's own light or dark look.
 */
export const BookDemoButton: React.FC<{ className?: string; children?: React.ReactNode }> = ({
  className = 'lp-btn lp-btn-ghost',
  children = 'Book a demo',
}) => {
  const button = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<Status>('loading');
  const titleId = useId();

  const show = () => {
    setStatus('loading');
    setOpen(true);
    dialog.current?.showModal();
  };
  const close = () => dialog.current?.close();

  useEffect(() => setHost(button.current?.closest<HTMLElement>('.lp') ?? document.body), []);

  // The page behind stays put while the calendar is open.
  useEffect(() => {
    if (!open) return;
    const root = document.documentElement;
    const before = root.style.overflow;
    root.style.overflow = 'hidden';
    return () => {
      root.style.overflow = before;
    };
  }, [open]);

  // Calendly posts calendly.event_type_viewed once the calendar is on screen
  // (calendly.page_height arrives earlier, before anything is shown).
  useEffect(() => {
    if (!open) return;
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== 'https://calendly.com') return;
      const event = (e.data as { event?: unknown } | null)?.event;
      if (typeof event === 'string' && event.startsWith('calendly.') && event !== 'calendly.page_height') {
        setStatus('ready');
      }
    };
    window.addEventListener('message', onMessage);
    const timer = window.setTimeout(() => setStatus((s) => (s === 'loading' ? 'stuck' : s)), SLOW_MS);
    return () => {
      window.removeEventListener('message', onMessage);
      window.clearTimeout(timer);
    };
  }, [open]);

  return (
    <>
      <button ref={button} type="button" className={className} onClick={show} aria-haspopup="dialog">
        {children}
      </button>
      {host &&
        createPortal(
          <dialog
            ref={dialog}
            className="lp-demo"
            aria-labelledby={titleId}
            // React passes the call dialog's close (opened from the strip below) up to this one: only our own counts.
            onClose={(e) => e.target === e.currentTarget && setOpen(false)}
            onClick={(e) => e.target === e.currentTarget && close()}
          >
            <div className="lp-demo-card">
              <header className="lp-demo-head">
                <span className="lp-demo-icon" aria-hidden>
                  <CalendarDays />
                </span>
                <div>
                  <h2 id={titleId}>Book a demo with {DEMO_HOST}</h2>
                  <p>A 30-minute video call. Pick a day and time that works for you.</p>
                </div>
                <button type="button" className="lp-icon-btn" onClick={close} aria-label="Close">
                  <X />
                </button>
              </header>
              <div className="lp-demo-try">
                <PhoneCall aria-hidden />
                <span>
                  <b>Can’t wait for the demo?</b> Hear RealtyVA’s AI call your phone right now.
                </span>
                <DemoCallButton className="lp-btn lp-btn-primary lp-demo-try-btn" />
              </div>
              <div className="lp-demo-frame">
                {open && <iframe src={demoEmbedUrl()} title={`Book a demo with ${DEMO_HOST} on Calendly`} />}
                {status === 'loading' && (
                  <p className="lp-demo-cover" role="status">
                    <span className="lp-loader" aria-hidden /> Loading the calendar…
                  </p>
                )}
                {status === 'stuck' && (
                  <div className="lp-demo-cover" role="alert">
                    <p>
                      <b>The calendar didn’t load here.</b>
                      <br />
                      Some browsers block calendars inside other sites. It opens fine in a new tab.
                    </p>
                    <a className="lp-btn lp-btn-primary" href={DEMO_URL} target="_blank" rel="noopener noreferrer">
                      Open the calendar <ExternalLink />
                    </a>
                  </div>
                )}
              </div>
              <footer className="lp-demo-foot">
                <span>Scheduling by Calendly</span>
                <a href={DEMO_URL} target="_blank" rel="noopener noreferrer">
                  Open in a new tab <ExternalLink />
                </a>
              </footer>
            </div>
          </dialog>,
          host,
        )}
    </>
  );
};
