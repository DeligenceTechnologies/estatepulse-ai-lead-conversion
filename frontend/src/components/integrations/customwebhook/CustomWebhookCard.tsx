import React from 'react';
import { AlertTriangle, Check, CheckCircle2, Plus, Settings2, Webhook } from 'lucide-react';
import { Button } from '../../common/Button';
import type { CustomWebhook } from '../../../utils/customWebhookApi';

/** The Custom Webhook tile on the Integrations grid. Same footprint as ProviderCard so the grid stays even. */
export const CustomWebhookCard: React.FC<{
  /** Null while loading or when the list could not be read. */
  webhooks: CustomWebhook[] | null;
  canEdit: boolean;
  onOpen: () => void;
  onCreate: () => void;
}> = ({ webhooks, canEdit, onOpen, onCreate }) => {
  const count = webhooks?.length ?? 0;
  const active = webhooks?.filter((w) => w.status === 'active').length ?? 0;
  const attention = webhooks?.some((w) => w.counts.failed > 0 || (w.status === 'listening' && w.counts.deliveries > 0)) ?? false;

  return (
    <article
      className={`group relative h-full min-h-[11.5rem] flex flex-col rounded-2xl border bg-slate-900/80 p-4 shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:shadow-lg hover:border-slate-700 focus-within:border-slate-700 ${
        attention ? 'border-amber-500/30' : active ? 'border-emerald-500/25' : 'border-slate-800'
      }`}
    >
      <button
        type="button"
        onClick={onOpen}
        className="absolute inset-0 rounded-2xl cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/50"
        aria-label="Custom webhooks"
      />
      <div className="flex items-start justify-between gap-3">
        <span className="w-11 h-11 rounded-xl grid place-items-center bg-amber-500/15 text-amber-300 border border-amber-500/30">
          <Webhook className="w-5 h-5" aria-hidden />
        </span>
        {attention ? (
          <span className="inline-flex items-center gap-1 text-2xs font-semibold px-2 py-0.5 rounded-full border bg-amber-500/10 text-amber-300 border-amber-500/25">
            <AlertTriangle className="w-3 h-3" aria-hidden /> Needs attention
          </span>
        ) : active > 0 ? (
          <span className="inline-flex items-center gap-1 text-2xs font-semibold px-2 py-0.5 rounded-full border bg-emerald-500/10 text-emerald-300 border-emerald-500/25">
            <CheckCircle2 className="w-3 h-3" aria-hidden /> Active
          </span>
        ) : null}
      </div>
      <div className="mt-3 min-w-0">
        <h3 className="text-sm font-bold text-white truncate">Custom Webhook</h3>
        <p className="mt-0.5 text-xs text-slate-400 leading-relaxed line-clamp-2">
          One URL any app, form or website can post a lead to. Map its fields once on screen.
        </p>
      </div>
      <ul className="mt-2.5 space-y-1 list-none">
        {['Works with any app that sends JSON or form fields', 'Header secret, HMAC signature or basic auth'].map((f) => (
          <li key={f} className="flex items-start gap-1.5 text-2xs text-slate-500">
            <Check className="w-3 h-3 mt-0.5 shrink-0 text-slate-600" aria-hidden />
            <span>{f}</span>
          </li>
        ))}
      </ul>
      <div className="relative mt-auto pt-4 flex items-center justify-between gap-2">
        <span className="text-2xs text-slate-500">{count > 0 ? `${count} webhook${count === 1 ? '' : 's'} · ${active} on` : ' '}</span>
        {count > 0 ? (
          <Button size="sm" variant="secondary" icon={<Settings2 />} onClick={onOpen}>
            Manage
          </Button>
        ) : canEdit ? (
          <Button size="sm" icon={<Plus />} onClick={onCreate} disabled={webhooks === null}>
            Create
          </Button>
        ) : (
          <Button size="sm" variant="ghost" onClick={onOpen}>
            View
          </Button>
        )}
      </div>
    </article>
  );
};
