import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, ArrowUpRight, CalendarDays, Check, CheckCircle2, Loader2, Lock, RotateCcw, Sparkles } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { ACCESS_ENDED_EVENT } from '../../lib/api';
import { accessApi, type OrgAccess } from '../../utils/accessApi';
import { openDemo } from '../access/AccessNotice';
import { Button, buttonClass } from '../common/Button';

/**
 * Plans & Billing: the office's free trial and a way to reach the team. Subscriptions are not open
 * yet, so nothing is bought here. The trial comes from GET /access (backend/src/trial, see
 * docs/FREE_TRIAL.md); the server alone decides access, this page only shows it.
 *
 * The Stripe version (plans from GET /api/billing/plans, checkout, upgrades) is still in
 * components/billing (PricingPlans, useBilling); bring it back here once paid plans go live.
 */

const INCLUDES = [
  'AI calls and texts to every new lead',
  'Follow-up sequences',
  'Ask RealtyVA, the assistant for your team',
  'Forms, CRM, sheet and calendar connections',
  'Your whole team',
];

const CONTACT_INCLUDES = [
  'Plans for larger teams and brokerages',
  'Help setting up your number and connections',
  'Questions about pricing after the trial',
];

const CARD = 'relative flex flex-col rounded-2xl border p-5 bg-slate-900/90 shadow-xl';

const BADGE = {
  ok: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  warn: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  ended: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
} as const;

/** Under a week left: the same point the banner above the page turns amber. */
const DAYS_WARN = 7;

const formatDate = (iso: string): string =>
  new Date(iso).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' });

const daysText = (days: number): string => (days <= 1 ? 'Last day' : `${days} days left`);

interface PlanCopy {
  title: string;
  badge: { text: string; tone: keyof typeof BADGE };
  headline: string;
  sub: string | null;
  note: string;
  ended: boolean;
}

/** What the trial card says for each answer from GET /access. */
function planCopy(access: OrgAccess): PlanCopy {
  const until = access.endsAt ? formatDate(access.endsAt) : null;
  const soon = access.daysLeft !== null && access.daysLeft <= DAYS_WARN;
  if (access.locked || access.state === 'ended') {
    return {
      title: 'Free trial',
      badge: { text: 'Ended', tone: 'ended' },
      headline: 'Trial ended',
      sub: until ? `Ended ${until}` : null,
      note: access.locked
        ? 'AI calls, texts, follow-ups and changes are paused. Your leads and history are safe, and new leads are still saved. Book a quick demo and we’ll switch everything back on.'
        : 'Book a quick demo with our team to keep using RealtyVA.',
      ended: true,
    };
  }
  switch (access.state) {
    case 'trial':
      return {
        title: 'Free trial',
        badge: { text: 'Your plan', tone: soon ? 'warn' : 'ok' },
        headline: access.daysLeft !== null ? daysText(access.daysLeft) : 'Free',
        sub: until ? `Free until ${until}` : null,
        note: 'Every feature is on during your trial, no card needed. Before it ends, book a quick demo and we’ll keep you running.',
        ended: false,
      };
    case 'granted':
      return {
        title: 'Access from RealtyVA',
        badge: { text: 'Your plan', tone: soon ? 'warn' : 'ok' },
        headline: access.daysLeft !== null ? daysText(access.daysLeft) : 'Active',
        sub: until ? `Given by the RealtyVA team, until ${until}` : 'Given by the RealtyVA team',
        note: 'Every feature is on. Talk to us before this ends if you need more time.',
        ended: false,
      };
    case 'subscribed':
      return {
        title: 'Paid plan',
        badge: { text: 'Your plan', tone: 'ok' },
        headline: 'Active',
        sub: null,
        note: 'Your subscription is active. Contact us with any billing question.',
        ended: false,
      };
    default:
      // No trial started: trials are switched off on this server, or the first one has not begun.
      return {
        title: 'Free trial',
        badge: { text: 'Your plan', tone: 'ok' },
        headline: 'Free',
        sub: null,
        note: 'Every feature is on, no card needed.',
        ended: false,
      };
  }
}

const Includes: React.FC<{ items: string[] }> = ({ items }) => (
  <ul className="mt-4 space-y-1.5 text-xs text-slate-300 flex-1">
    {items.map((item) => (
      <li key={item} className="flex items-start gap-2">
        <Check className="w-3.5 h-3.5 text-emerald-400 mt-0.5 shrink-0" aria-hidden />
        {item}
      </li>
    ))}
  </ul>
);

const TrialCard: React.FC<{ access: OrgAccess | null; loading: boolean; error: boolean; onRetry: () => void }> = ({
  access,
  loading,
  error,
  onRetry,
}) => {
  const { isOwner } = useAuth();

  if (!access) {
    return (
      <section aria-label="Your plan" className={`${CARD} border-slate-800 min-h-72 items-center justify-center text-center gap-3`}>
        {loading ? (
          <p role="status" className="inline-flex items-center gap-2 text-sm text-slate-400">
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> Loading your plan…
          </p>
        ) : error ? (
          <>
            <AlertTriangle className="w-5 h-5 text-rose-400" aria-hidden />
            <p role="alert" className="text-sm text-slate-300">Couldn’t load your plan. Check your connection and try again.</p>
            <Button variant="secondary" size="sm" icon={<RotateCcw />} onClick={onRetry}>
              Try again
            </Button>
          </>
        ) : null}
      </section>
    );
  }

  const copy = planCopy(access);
  return (
    <section
      aria-label={`${copy.title}, your plan`}
      className={`${CARD} ${copy.ended ? 'border-rose-500/40' : 'border-emerald-500/50 ring-1 ring-emerald-500/20'}`}
    >
      <div className="flex flex-wrap items-center gap-2 min-h-5">
        <h3 className="text-sm font-bold text-white">{copy.title}</h3>
        <span className={`inline-flex items-center gap-1 text-2xs font-semibold px-2 py-0.5 rounded-full border ${BADGE[copy.badge.tone]}`}>
          {copy.ended ? <Lock className="w-3 h-3" aria-hidden /> : <Sparkles className="w-3 h-3" aria-hidden />} {copy.badge.text}
        </span>
      </div>
      {copy.sub && <p className="text-xs text-slate-400 mt-1">{copy.sub}</p>}

      <p className="mt-4 text-2xl font-bold text-white tabular-nums" data-testid="plan-headline">
        {copy.headline}
      </p>
      <p className="mt-1 text-xs text-slate-400 leading-relaxed">{copy.note}</p>

      <Includes items={INCLUDES} />

      <p className="mt-4 text-2xs text-slate-500 leading-relaxed">
        Calls and texts go through your own Telnyx account, so Telnyx bills those to you directly.
      </p>
      {isOwner ? (
        <Button className="mt-4" fullWidth variant={copy.ended ? 'primary' : 'outline'} icon={<CalendarDays />} onClick={openDemo}>
          Book a demo
        </Button>
      ) : copy.ended ? (
        <p className="mt-4 text-xs text-slate-300">Ask your office owner to book a demo with RealtyVA.</p>
      ) : (
        <p className="mt-4 h-9 inline-flex items-center justify-center gap-1.5 rounded-button border border-emerald-500/30 bg-emerald-500/10 text-xs font-semibold text-emerald-300">
          <CheckCircle2 className="w-4 h-4" aria-hidden /> You’re on this plan
        </p>
      )}
    </section>
  );
};

export const PricingView: React.FC = () => {
  const [access, setAccess] = useState<OrgAccess | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      setAccess(await accessApi.get());
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    // The server just refused a change because the time ran out: show the ended card at once.
    const onEnded = () => void load();
    window.addEventListener(ACCESS_ENDED_EVENT, onEnded);
    return () => window.removeEventListener(ACCESS_ENDED_EVENT, onEnded);
  }, [load]);

  const ended = !!access && (access.locked || access.state === 'ended');

  return (
    <div className="p-4 sm:p-6 max-w-5xl mx-auto text-slate-100">
      <div className="mb-6">
        <h2 className="text-xl font-bold text-white tracking-tight">Plans & Billing</h2>
        <p className="text-xs text-slate-400">Every new office starts with a free trial. Subscriptions are not open yet.</p>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <TrialCard access={access} loading={loading} error={error} onRetry={() => void load()} />

        <section aria-label="Contact us" className={`${CARD} border-slate-800`}>
          <div className="flex items-center gap-2 min-h-5">
            <h3 className="text-sm font-bold text-white">Contact us</h3>
          </div>
          <p className="text-xs text-slate-400 mt-1">Need something more? Tell us about your team and we’ll reply by email.</p>

          <p className="mt-4 text-2xl font-bold text-white">Let’s talk</p>
          <p className="mt-1 text-xs text-slate-400">About your team, your setup or pricing.</p>

          <Includes items={CONTACT_INCLUDES} />

          {/* The public Contact us page, the same one the website opens; a new tab keeps the app where it was. */}
          <a href="/contact" target="_blank" rel="noopener noreferrer" className={buttonClass({ variant: ended ? 'outline' : 'primary', fullWidth: true, className: 'mt-4' })}>
            Contact us <ArrowUpRight className="w-4 h-4 shrink-0" aria-hidden />
          </a>
        </section>
      </div>
    </div>
  );
};
