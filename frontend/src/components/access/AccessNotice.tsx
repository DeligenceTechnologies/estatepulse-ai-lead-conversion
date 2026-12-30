import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUpRight, CalendarDays, Clock, Lock } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { ACCESS_ENDED_EVENT } from '../../lib/api';
import { accessApi, accessBanner, type OrgAccess } from '../../utils/accessApi';
import { Button } from '../common/Button';
import { SheetModal } from '../common/SheetModal';
import { DEMO_URL } from '../public/landing/demo';

const REFRESH_MS = 10 * 60_000;
/** The longest wait a browser timer takes. */
const MAX_TIMER_MS = 2 ** 31 - 1;

const TONES = {
  info: 'border-sky-500/30 bg-sky-500/10 text-sky-200',
  warn: 'border-amber-500/30 bg-amber-500/10 text-amber-200',
  danger: 'border-rose-500/30 bg-rose-500/10 text-rose-200',
} as const;

/** Book a demo: tells RealtyVA staff (admin console) and opens the team calendar. Also used on Plans & Billing. */
export const openDemo = (): void => {
  accessApi.demoClicked();
  window.open(DEMO_URL, '_blank', 'noopener,noreferrer');
};

/** What someone in a locked office sees over the page. Closing it leaves them their data to read. */
export const LockedDialog: React.FC<{ isOwner: boolean; onClose: () => void; onPlans?: () => void }> = ({ isOwner, onClose, onPlans }) => (
  <SheetModal title="Your free trial has ended" icon={<Lock className="w-4 h-4 text-rose-400 mt-0.5" aria-hidden />} onClose={onClose}>
    <p className="text-sm text-slate-300">
      {onPlans
        ? isOwner
          ? 'Choose a plan to switch everything back on. It takes a minute, and you can cancel any time.'
          : 'Ask your office owner to choose a plan in Plans & Billing to switch everything back on.'
        : isOwner
          ? 'Book a quick call with our team to switch everything back on.'
          : 'Ask your office owner to book a demo with RealtyVA to switch everything back on.'}
    </p>
    <ul className="list-disc pl-5 space-y-1 text-xs text-slate-400">
      <li>AI calls, texts, follow-ups and changes are paused.</li>
      <li>Your leads and history are safe, and you can still see them.</li>
      <li>New leads are still saved.</li>
    </ul>
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="secondary" onClick={onClose}>
        View my data
      </Button>
      {isOwner && (
        <Button variant={onPlans ? 'outline' : 'primary'} icon={<CalendarDays />} onClick={openDemo}>
          Book a demo
        </Button>
      )}
      {isOwner && onPlans && (
        <Button iconRight={<ArrowUpRight />} onClick={onPlans} data-testid="locked-choose-plan">
          Choose a plan
        </Button>
      )}
    </div>
  </SheetModal>
);

/**
 * How much of the free trial is left, above every page, and the lock when it is over. Only what is
 * shown lives here: the server itself refuses changes, so hiding this unlocks nothing.
 */
export const AccessNotice: React.FC = () => {
  const { isOwner } = useAuth();
  const navigate = useNavigate();
  const [access, setAccess] = useState<OrgAccess | null>(null);
  const [dialog, setDialog] = useState(false);
  const wasLocked = useRef(false);

  const load = useCallback(async () => {
    try {
      const next = await accessApi.get();
      // Opens by itself when the lock begins (or on arriving locked), not again on every refresh.
      if (next.locked && !wasLocked.current) setDialog(true);
      if (!next.locked) setDialog(false);
      wasLocked.current = next.locked;
      setAccess(next);
    } catch {
      // Not worth an error of its own: the last answer stays, and the next refresh asks again.
    }
  }, []);

  useEffect(() => {
    void load();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    // The server just refused a change because the time is up.
    const onEnded = () => {
      wasLocked.current = true;
      setDialog(true);
      void load();
    };
    const timer = window.setInterval(onVisible, REFRESH_MS);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener(ACCESS_ENDED_EVENT, onEnded);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener(ACCESS_ENDED_EVENT, onEnded);
    };
  }, [load]);

  // Asks again the moment the time runs out.
  const endsAt = access?.endsAt;
  useEffect(() => {
    if (!endsAt) return;
    const wait = new Date(endsAt).getTime() - Date.now();
    if (wait <= 0 || wait > MAX_TIMER_MS) return;
    const timer = window.setTimeout(() => void load(), wait + 1_000);
    return () => window.clearTimeout(timer);
  }, [endsAt, load]);

  const banner = accessBanner(access, isOwner);
  const toPlans = () => {
    setDialog(false);
    navigate('/pricing');
  };
  return (
    <>
      {banner && (
        <div role="status" className={`shrink-0 flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 border-b px-4 py-1.5 text-xs font-medium ${TONES[banner.tone]}`}>
          <span className="inline-flex items-center gap-1.5">
            {banner.tone === 'danger' ? <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden /> : <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden />}
            {banner.text}
          </span>
          {isOwner &&
            (banner.action === 'plan' ? (
              <Button size="sm" variant={banner.tone === 'info' ? 'outline' : 'primary'} iconRight={<ArrowUpRight />} onClick={toPlans}>
                Choose a plan
              </Button>
            ) : (
              <Button size="sm" variant={banner.tone === 'info' ? 'outline' : 'primary'} icon={<CalendarDays />} onClick={openDemo}>
                Book a demo
              </Button>
            ))}
        </div>
      )}
      {dialog && <LockedDialog isOwner={isOwner} onClose={() => setDialog(false)} onPlans={access?.plansOpen ? toPlans : undefined} />}
    </>
  );
};
