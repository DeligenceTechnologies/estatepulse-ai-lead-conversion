import React from 'react';
import { ArrowUpRight, Check, CheckCircle2, Sparkles } from 'lucide-react';
import { buttonClass } from '../common/Button';

/**
 * Plans & Billing, UI only for now: every organization is on free early access
 * and there is nothing to buy, so the page makes no billing calls. It shows two
 * cards, the free plan and a way to reach the team.
 *
 * The Stripe version (plans from GET /api/billing/plans, checkout, upgrades) is
 * still in components/billing (PricingPlans, useBilling); bring it back here
 * once paid plans go live.
 */

const FREE_INCLUDES = [
  'AI calls and texts to every new lead',
  'Follow-up sequences',
  'Ask RealtyVA, the assistant for your team',
  'Forms, CRM, sheet and calendar connections',
  'Your whole team',
];

const CONTACT_INCLUDES = [
  'Plans for larger teams and brokerages',
  'Help setting up your number and connections',
  'Questions about pricing after early access',
];

const CARD = 'relative flex flex-col rounded-2xl border p-5 bg-slate-900/90 shadow-xl';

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

export const PricingView: React.FC = () => (
  <div className="p-4 sm:p-6 max-w-5xl mx-auto text-slate-100">
    <div className="mb-6">
      <h2 className="text-xl font-bold text-white tracking-tight">Plans & Billing</h2>
      <p className="text-xs text-slate-400">RealtyVA is free while we’re in early access.</p>
    </div>

    <div className="grid gap-4 md:grid-cols-2">
      <section aria-label="Free early access plan" className={`${CARD} border-emerald-500/50 ring-1 ring-emerald-500/20`}>
        <div className="flex flex-wrap items-center gap-2 min-h-5">
          <h3 className="text-sm font-bold text-white">Free early access</h3>
          <span className="inline-flex items-center gap-1 text-2xs font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
            <Sparkles className="w-3 h-3" aria-hidden /> Your plan
          </span>
        </div>
        <p className="text-xs text-slate-400 mt-1">Every feature, free during early access. No card needed.</p>

        <div className="mt-4">
          <span className="text-2xl font-bold text-white tabular-nums">$0</span>
          <span className="text-xs text-slate-500"> during early access</span>
        </div>

        <Includes items={FREE_INCLUDES} />

        <p className="mt-4 text-2xs text-slate-500 leading-relaxed">
          Calls and texts go through your own Telnyx account, so Telnyx bills those to you directly.
        </p>
        <p className="mt-4 h-9 inline-flex items-center justify-center gap-1.5 rounded-button border border-emerald-500/30 bg-emerald-500/10 text-xs font-semibold text-emerald-300">
          <CheckCircle2 className="w-4 h-4" aria-hidden /> You’re on this plan
        </p>
      </section>

      <section aria-label="Contact us" className={`${CARD} border-slate-800`}>
        <div className="flex items-center gap-2 min-h-5">
          <h3 className="text-sm font-bold text-white">Contact us</h3>
        </div>
        <p className="text-xs text-slate-400 mt-1">
          Need something more? Tell us about your team and we’ll reply by email.
        </p>

        <div className="mt-4">
          <span className="text-2xl font-bold text-white">Let’s talk</span>
          <span className="text-xs text-slate-500"> about your team</span>
        </div>

        <Includes items={CONTACT_INCLUDES} />

        {/* The public Contact us page, the same one the website opens; a new tab keeps the app where it was. */}
        <a href="/contact" target="_blank" rel="noopener noreferrer" className={buttonClass({ fullWidth: true, className: 'mt-4' })}>
          Contact us <ArrowUpRight className="w-4 h-4 shrink-0" aria-hidden />
        </a>
      </section>
    </div>
  </div>
);
