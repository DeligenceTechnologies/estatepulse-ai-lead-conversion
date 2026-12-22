import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Inbox, Loader2, ShieldCheck, UserPen, XCircle } from 'lucide-react';
import { toast } from 'react-toastify';
import { LEADS_CHANGED_EVENT } from '../../api/client';
import { approveConsent, listConsentReview, rejectConsent, type ConsentReviewItem } from '../../utils/consentReviewApi';
import { errorText } from '../common/SheetModal';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { Button, type ButtonVariant } from '../common/Button';
import { formatDateTime } from '../../lib/datetime';

const plural = (n: number) => `${n} lead${n === 1 ? '' : 's'}`;

/**
 * Leads added by hand without their consent box ticked, and leads the office's
 * consent setting holds until consent is on record. Nothing contacts them while
 * they wait here. "Mark consent given" makes them ordinary leads (a manual one
 * joins All Leads and the AI outreach starts; a held one's waiting step goes);
 * "Reject" closes them.
 */
export const ConsentReviewPanel: React.FC<{ onTotal: (n: number) => void }> = ({ onTotal }) => {
  const [items, setItems] = useState<ConsentReviewItem[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<null | 'approve' | 'reject'>(null);
  /** The decision waiting in the Confirm / Cancel popup. */
  const [confirming, setConfirming] = useState<null | 'approve' | 'reject'>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const page = await listConsentReview();
      setItems(page.items);
      onTotal(page.total);
      setSelected((s) => new Set([...s].filter((id) => page.items.some((i) => i.leadId === id))));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }, [onTotal]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Decides the selected leads. Throws on failure, so the popup that asked can show why. */
  const decide = async (what: 'approve' | 'reject') => {
    setBusy(what);
    try {
      const ids = [...selected];
      if (what === 'approve') {
        const { approved } = await approveConsent(ids);
        toast.success(`Consent recorded for ${plural(approved)}. They are in All Leads now and the AI outreach will start.`);
      } else {
        const { rejected } = await rejectConsent(ids);
        toast.success(`Rejected ${plural(rejected)}. They will not be contacted.`);
      }
      setSelected(new Set());
      window.dispatchEvent(new Event(LEADS_CHANGED_EVENT));
      await load();
    } finally {
      setBusy(null);
    }
  };

  const allSelected = items.length > 0 && items.every((i) => selected.has(i.leadId));
  const toggle = (id: string) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const decisionButton = (what: 'approve' | 'reject', label: string, variant: ButtonVariant) => (
    <Button
      size="sm"
      variant={variant}
      disabled={selected.size === 0 || (busy !== null && busy !== what)}
      loading={busy === what}
      onClick={() => setConfirming(what)}
    >
      {`${label} (${selected.size})`}
    </Button>
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-xs text-slate-400 flex-1 min-w-[16rem]">
          Leads added by hand without the consent box ticked, and leads your consent setting holds until consent is on record. The AI does not call or text them until you mark their consent.
        </p>
        {decisionButton('reject', 'Reject', 'danger-soft')}
        {decisionButton('approve', 'Mark consent given', 'primary')}
      </div>

      {error && (
        <div className="bg-rose-500/10 border border-rose-500/30 rounded-xl p-3 flex items-start gap-2 text-xs text-rose-300">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span className="flex-1">{error}</span>
          <Button variant="link" onClick={() => void load()}>
            Retry
          </Button>
        </div>
      )}

      {loading && items.length === 0 && (
        <div className="flex items-center gap-2 text-xs text-slate-400 py-6 justify-center">
          <Loader2 className="w-4 h-4 animate-spin" /> Loading…
        </div>
      )}

      {!loading && items.length === 0 && !error && (
        <div className="text-center py-10 space-y-2">
          <Inbox className="w-7 h-7 text-slate-600 mx-auto" />
          <div className="text-xs text-slate-400">No leads are waiting for consent.</div>
        </div>
      )}

      {items.length > 0 && (
        <table className="w-full table-fixed text-xs">
          <thead className="text-2xs uppercase text-slate-500 text-left">
            <tr>
              <th className="px-2 py-2 w-10">
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={() => setSelected(allSelected ? new Set() : new Set(items.map((i) => i.leadId)))}
                  aria-label="Select all"
                />
              </th>
              <th className="px-2 py-2">Name</th>
              <th className="px-2 py-2">Phone</th>
              <th className="px-2 py-2 w-[30%]">Email</th>
              <th className="px-2 py-2">Added</th>
              <th className="px-2 py-2 w-20 text-center">Source</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800">
            {items.map((i) => (
              <tr key={i.leadId} className={selected.has(i.leadId) ? 'bg-green-500/5' : ''}>
                <td className="px-2 py-2">
                  <input type="checkbox" checked={selected.has(i.leadId)} onChange={() => toggle(i.leadId)} aria-label="Select lead" />
                </td>
                <td className="px-2 py-2 text-slate-100">
                  <span className="block truncate" title={i.name}>{i.name}</span>
                </td>
                <td className="px-2 py-2 text-slate-300">
                  <span className="block truncate">{i.phone ?? '—'}</span>
                </td>
                <td className="px-2 py-2 text-slate-300">
                  <span className="block truncate" title={i.email ?? undefined}>{i.email ?? '—'}</span>
                </td>
                <td className="px-2 py-2 text-slate-400">{formatDateTime(i.addedAt)}</td>
                <td className="px-2 py-2 text-center">
                  {i.kind === 'casl' ? (
                    <span title="A Canadian number whose implied consent to text has run out (CASL). Its texts are skipped; calls go on." className="inline-flex items-center gap-1 text-slate-400">
                      <ShieldCheck className="w-3.5 h-3.5" /> Consent ran out
                    </span>
                  ) : i.kind === 'policy' ? (
                    <span title="Held by your consent setting (Contact rules)" className="inline-flex items-center gap-1 text-slate-400">
                      <ShieldCheck className="w-3.5 h-3.5" /> Consent setting
                    </span>
                  ) : (
                    <span title="Added by hand on the Leads screen" className="inline-flex items-center gap-1 text-slate-400">
                      <UserPen className="w-3.5 h-3.5" /> Manual
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {confirming === 'approve' && (
        <ConfirmDialog
          title={`Mark consent given for ${plural(selected.size)}?`}
          icon={<ShieldCheck className="w-4 h-4 text-brand-400 mt-0.5 shrink-0" />}
          confirmLabel="Confirm consent"
          onConfirm={() => decide('approve')}
          onCancel={() => setConfirming(null)}
          onDone={() => setConfirming(null)}
        >
          <p className="text-amber-200">
            By confirming, you state these leads gave prior express written consent to be called and texted, including by an AI assistant.
          </p>
          <p>They move to All Leads and the AI outreach starts for them.</p>
        </ConfirmDialog>
      )}
      {confirming === 'reject' && (
        <ConfirmDialog
          title={`Reject ${plural(selected.size)}?`}
          icon={<XCircle className="w-4 h-4 text-rose-400 mt-0.5 shrink-0" />}
          confirmLabel={`Reject ${plural(selected.size)}`}
          tone="danger"
          onConfirm={() => decide('reject')}
          onCancel={() => setConfirming(null)}
          onDone={() => setConfirming(null)}
        >
          <p>They are closed and never called or texted.</p>
        </ConfirmDialog>
      )}
    </div>
  );
};
