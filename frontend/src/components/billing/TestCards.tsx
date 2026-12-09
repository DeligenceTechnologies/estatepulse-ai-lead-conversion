import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy, CreditCard } from 'lucide-react';

/** Stripe's test cards (docs.stripe.com/testing). Shown only while billing runs in test mode. */
const CARDS: { number: string; result: string }[] = [
  { number: '4242 4242 4242 4242', result: 'Payment succeeds' },
  { number: '4000 0025 0000 3155', result: 'Asks for 3-D Secure' },
  { number: '4000 0000 0000 9995', result: 'Declined: insufficient funds' },
  { number: '4000 0000 0000 0002', result: 'Declined: generic' },
  { number: '4000 0035 6000 0008', result: 'Indian Visa card' },
];

/** Any future expiry, any CVC and any postcode work with every test card. */
const DETAILS: { label: string; value: string }[] = [
  { label: 'Expiry', value: '12/34' },
  { label: 'CVC', value: '123' },
  { label: 'ZIP code', value: '10001' },
];

const CopyValue: React.FC<{ value: string; label: string; mono?: boolean }> = ({ value, label, mono }) => {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async (): Promise<void> => {
    try {
      // Stripe Checkout accepts the number with or without spaces.
      await navigator.clipboard.writeText(value.replace(/\s/g, ''));
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked: the value is still on screen to type */
    }
  };

  return (
    <button
      type="button"
      onClick={() => void copy()}
      title={`Copy ${label}`}
      aria-label={copied ? `${label} copied` : `Copy ${label}`}
      className="group inline-flex items-center gap-2 h-8 px-2.5 rounded-lg bg-slate-950 border border-slate-800 hover:border-slate-700 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50"
    >
      <span className={`text-xs text-white ${mono ? 'font-mono tracking-wide' : 'font-semibold'}`}>{value}</span>
      {copied ? (
        <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
      ) : (
        <Copy className="w-3.5 h-3.5 text-slate-500 group-hover:text-slate-300 shrink-0" />
      )}
    </button>
  );
};

export const TestCards: React.FC = () => (
  <section className="bg-slate-900/80 border border-amber-500/30 rounded-2xl p-5 space-y-4" aria-labelledby="test-cards-title">
    <div className="flex items-start gap-3">
      <div className="w-9 h-9 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center shrink-0">
        <CreditCard className="w-4 h-4 text-amber-400" />
      </div>
      <div className="min-w-0">
        <h3 id="test-cards-title" className="text-sm font-bold text-white">
          Test mode: use these dummy cards
        </h3>
        <p className="text-xs text-slate-400 mt-0.5">
          No real money is charged. Click a value to copy it, then paste it on the Stripe checkout page.
        </p>
      </div>
    </div>

    <ul className="divide-y divide-slate-800 border border-slate-800 rounded-xl overflow-hidden">
      {CARDS.map((card) => (
        <li key={card.number} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
          <CopyValue value={card.number} label="card number" mono />
          <span className="text-xs text-slate-400">{card.result}</span>
        </li>
      ))}
    </ul>

    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      {DETAILS.map((detail) => (
        <div key={detail.label} className="flex items-center gap-2">
          <span className="text-2xs font-semibold uppercase tracking-wider text-slate-500">{detail.label}</span>
          <CopyValue value={detail.value} label={detail.label} mono />
        </div>
      ))}
      <span className="text-2xs text-slate-500">Any name and email work too.</span>
    </div>
  </section>
);
