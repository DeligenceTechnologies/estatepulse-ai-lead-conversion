import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Ban, CheckCircle2, Eye, FileUp, History, Inbox, Pencil, PhoneOff, XCircle } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import { LEADS_CHANGED_EVENT } from '../../api/client';
import { useLiveEvents } from '../../lib/liveEvents';
import {
  approveRows,
  importHistory,
  isImportDisabled,
  rejectRows,
  reviewQueue,
  type ImportBatch,
  type ReviewItem,
} from '../../utils/fileImportApi';
import { getOutreachConfig, type OutreachChoice, type OutreachConfig } from '../../utils/outreachApi';
import { approveMessage, mergeApprovals, rejectMessage } from '../../utils/importMapping';
import { consentReviewCount } from '../../utils/consentReviewApi';
import { useAuth } from '../../context/AuthContext';
import { ApproveOutreachModal } from '../imports/ApproveOutreachModal';
import { withProgressLink } from '../outreach/progressLink';
import { ConsentReviewPanel } from '../leads/ConsentReviewPanel';
import { FileImportModal } from '../imports/FileImportModal';
import { ImportHistoryModal, SourceBadge } from '../imports/ImportHistoryModal';
import { KIND_NAME, ReviewLeadDrawer } from '../imports/ReviewLeadDrawer';
import { errorText } from '../common/SheetModal';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { Button, IconButton, type ButtonVariant } from '../common/Button';
import { Select } from '../common/Select';
import { formatDate } from '../../lib/datetime';
import { PageLoader } from '../common/PageLoader';

/** The review reason every import starts with; shown as the screen itself, not as a badge. */
const IMPORT_REASONS = ['Imported from a file — awaiting owner approval'];

/** The API decides at most this many rows per request. */
const DECISION_BATCH = 500;

/**
 * Nothing an owner would want a second look at: no warning, no opt-out, a phone to call. Ticked on arrival.
 * No phone at all carries no warning (email alone makes a lead), but approving it keeps it paused; a phone that did not parse is warned already.
 */
const clean = (i: ReviewItem): boolean =>
  !i.missing && !i.lead?.dncStatus && !!i.lead?.phone && (i.lead?.reviewReasons ?? []).every((r) => IMPORT_REASONS.includes(r));

type Tab = 'pending' | 'rejected' | 'consent';

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const card = 'bg-slate-900/90 border border-slate-800 rounded-2xl shadow-lg';

/** Whole dollars, as the details panel shows them: a rent of $1,800 must not read as "$2k". */
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

function budget(min: number | null, max: number | null): string {
  if (min === null && max === null) return '—';
  const f = (n: number | null) => (n === null ? '…' : money.format(n));
  return min === max ? f(min) : `${f(min)}–${f(max)}`;
}

const leadName = (i: ReviewItem): string => [i.lead?.firstName, i.lead?.lastName].filter(Boolean).join(' ');

/** Our checks on the row (a bad email, a possible duplicate) — not the file's own notes column. */
const rowWarnings = (i: ReviewItem): string[] => (i.lead?.reviewReasons ?? []).filter((r) => !IMPORT_REASONS.includes(r));

const BAD_PHONE = 'No country code, so this number cannot be dialed. Add the code in the file and upload it again.';

/**
 * One row as a card, for screens too narrow for the table: every value in full, and the checks
 * written out, since there is no hover on a phone to read them from.
 */
const ReviewCard: React.FC<{
  item: ReviewItem;
  pending: boolean;
  selected: boolean;
  onToggle: () => void;
  onView: () => void;
  /** The details open as a form (a waiting lead, and a person who may approve). */
  editable: boolean;
}> = ({ item: i, pending, selected, onToggle, onView, editable }) => {
  const name = leadName(i);
  const badPhone = !!i.lead?.phone && !i.lead.phoneValid;
  const field = (label: string, value: React.ReactNode, tone = 'text-slate-200') => (
    <>
      <dt className="text-slate-500">{label}</dt>
      <dd className={`min-w-0 wrap-anywhere ${tone}`}>{value || '—'}</dd>
    </>
  );
  const warnings = rowWarnings(i);
  const notes: Array<{ text: string; tone: string }> = pending
    ? [
        ...(i.lead?.dncStatus ? [{ text: 'Do not contact: this contact opted out before.', tone: 'text-rose-300' }] : []),
        // The server's own warning usually says this already; only added when it does not.
        ...(badPhone && !warnings.some((w) => w.includes('country code')) ? [{ text: BAD_PHONE, tone: 'text-amber-300' }] : []),
        ...(i.lead && !i.lead.phone ? [{ text: 'No phone: approving keeps this lead paused, so it will not be called.', tone: 'text-slate-400' }] : []),
        ...warnings.map((text) => ({ text, tone: 'text-amber-300' })),
      ]
    : [];
  return (
    <li
      className={`rounded-xl border p-3 space-y-2 transition-colors ${
        selected ? 'border-emerald-500/40 bg-emerald-500/[0.06]' : 'border-slate-800 bg-slate-950/40'
      }`}
    >
      <div className="flex items-start gap-2.5">
        {pending && (
          <input type="checkbox" className="mt-1 shrink-0" checked={selected} onChange={onToggle} aria-label={`Select ${name || 'lead'}`} />
        )}
        <div className="min-w-0 flex-1 text-sm font-semibold text-slate-100 wrap-anywhere">{name || '—'}</div>
        {i.lead && (
          <IconButton
            variant="outline"
            size="sm"
            onClick={onView}
            title={editable ? 'See and edit this lead’s details' : 'See everything this row brought in'}
            aria-label={editable ? 'Edit details' : 'View details'}
            icon={editable ? <Pencil /> : <Eye />}
          />
        )}
      </div>
      <dl className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-2 gap-y-1 text-xs">
        {field('Phone', i.lead?.phone, badPhone ? 'text-amber-300' : 'text-slate-200')}
        {field('Email', i.lead?.email)}
        {field('Location', i.lead?.location, 'text-slate-300')}
        {field('Budget', budget(i.lead?.minBudget ?? null, i.lead?.maxBudget ?? null), 'text-slate-300')}
        {field('Source', `${i.source?.name ?? KIND_NAME[i.source?.kind ?? 'file_upload']} · row ${i.rowNumber}`, 'text-slate-400')}
        {!pending && field('Rejected', i.reviewedAt ? formatDate(i.reviewedAt) : null, 'text-slate-400')}
      </dl>
      {notes.length > 0 && (
        <ul className="space-y-1 border-t border-slate-800 pt-2 text-2xs">
          {notes.map((n) => (
            <li key={n.text} className={`flex items-start gap-1.5 ${n.tone}`}>
              <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0" aria-hidden />
              <span className="min-w-0 wrap-anywhere">{n.text}</span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
};

/** Decide in batches the API accepts; one message for the whole selection. */
async function inBatches<T>(ids: string[], fn: (batch: string[]) => Promise<T>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += DECISION_BATCH) out.push(await fn(ids.slice(i, i + DECISION_BATCH)));
  return out;
}

/** Whether `a` comes after `b` in the list's order: newest first, then by id, as the server sorts it. */
const isAfter = (a: ReviewItem, b: ReviewItem): boolean =>
  a.importedAt === b.importedAt ? a.rowId < b.rowId : a.importedAt < b.importedAt;

/** A feature switched off on this server answers 404 to its list; that is "none", not an error. */
const unlessOff = (e: unknown): null => {
  if (isImportDisabled(e)) return null;
  throw e;
};

/**
 * Leads imported from uploaded CSV / Excel files, waiting for the owner, plus
 * leads added by hand that still need their consent. Every row says which file
 * it came from. Nothing here contacts anyone: approving makes a lead eligible
 * for the outreach strategy, which picks it up on its own schedule and
 * re-checks its own rules.
 *
 * File import has its own server switch (FILE_IMPORT_ENABLED); with it off the
 * page only shows the consent tab.
 *
 * No background polling: the list reloads when an import adds leads (the live
 * stream's lead.created), after every decision and after an upload.
 */
export const ImportReviewView: React.FC = () => {
  // Uploading a file and deciding on leads are separate Import Review permissions.
  const { can } = useAuth();
  const navigate = useNavigate();
  const canUpload = can('import.upload');
  const canApprove = can('import.approve');
  const [tab, setTab] = useState<Tab>('pending');
  const [batches, setBatches] = useState<ImportBatch[]>([]);
  const [filesOn, setFilesOn] = useState(true);
  /** One uploaded file, or '' for all of them. */
  const [filter, setFilter] = useState('');
  const [items, setItems] = useState<ReviewItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [totals, setTotals] = useState<{ pending?: number; rejected?: number }>({});
  /** Manual leads added without consent (the "Consent needed" tab). */
  const [consentTotal, setConsentTotal] = useState<number | undefined>(undefined);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // The owner ticked or unticked by hand on this tab: reloads keep their choice instead of the default.
  const touched = useRef(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<null | 'more' | 'approve' | 'reject'>(null);
  /** The decision waiting in the Confirm / Cancel popup. */
  const [confirming, setConfirming] = useState<null | 'approve' | 'reject'>(null);
  const [upload, setUpload] = useState(false);
  // The row whose details are open in the side panel, or null. Read-only: an imported lead is
  // owned by the file it came from, and corrected there.
  const [viewing, setViewing] = useState<ReviewItem | null>(null);
  const [history, setHistory] = useState(false);
  /** Outreach scheduling (OUTREACH_SCHEDULING_ENABLED): null when the server has it off, and approving works as before. */
  const [outreach, setOutreach] = useState<OutreachConfig | null>(null);
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);

  const sourceId = filter || undefined;

  /** Counts list loads: only the newest may fill the list, so a slow answer for another file or tab is dropped. */
  const latestLoad = useRef(0);
  /** The rows on screen now, for a reload that has to reach as far down as they do. */
  const shown = useRef<ReviewItem[]>([]);
  shown.current = items;

  /** `keepShown`: the list only refreshes (new leads arrived), so rows opened with "Load more" stay open, with their ticks. */
  const load = useCallback(async ({ keepShown = false }: { keepShown?: boolean } = {}) => {
    const mine = ++latestLoad.current;
    const outdated = () => mine !== latestLoad.current;
    setLoading(true);
    try {
      const [hist, launch, awaitingConsent] = await Promise.all([importHistory().catch(unlessOff), getOutreachConfig(), consentReviewCount()]);
      if (outdated()) return;
      setConsentTotal(awaitingConsent);
      setOutreach(launch);
      setFilesOn(hist !== null);
      // With file import switched off, the page is only for manual leads awaiting consent.
      if (hist === null && tab !== 'consent') {
        setTab('consent');
        return;
      }
      setBatches(hist ?? []);
      // The other tabs' counts follow too (a rejected lead moves to Rejected); one that cannot be read stays as it was.
      for (const state of ['pending', 'rejected'] as const) {
        if (hist === null || state === tab) continue;
        reviewQueue({ state, sourceId, limit: 1 }).then(
          ({ total }) => {
            if (!outdated()) setTotals((t) => ({ ...t, [state]: total }));
          },
          () => undefined,
        );
      }
      if (tab === 'pending' || tab === 'rejected') {
        const page = await reviewQueue({ state: tab, sourceId, limit: 50 });
        if (outdated()) return;
        const rows = [...page.items];
        let next = page.nextCursor;
        // New leads push the others down: read on until the last row on screen is covered.
        while (keepShown && next) {
          const lastShown = shown.current.at(-1);
          const lastRead = rows.at(-1);
          if (!lastShown || !lastRead || !isAfter(lastShown, lastRead)) break;
          const more = await reviewQueue({ state: tab, sourceId, cursor: next, limit: 100 });
          if (outdated()) return;
          rows.push(...more.items);
          next = more.nextCursor;
        }
        setItems(rows);
        setCursor(next);
        setTotals((t) => ({ ...t, [tab]: page.total }));
        // Clean rows start ticked, so one click approves them; the owner unticks what should wait.
        // A reload (a live update, or after a decision) keeps the owner's own ticks on the rows still here:
        // it never ticks rows behind their back.
        const ids = new Set(rows.map((i) => i.rowId));
        setSelected((prev) =>
          tab !== 'pending'
            ? new Set()
            : touched.current
              ? new Set([...prev].filter((id) => ids.has(id)))
              : new Set(rows.filter(clean).map((i) => i.rowId)),
        );
      }
      setError(null);
    } catch (e) {
      if (!outdated()) setError(errorText(e));
    } finally {
      if (!outdated()) setLoading(false);
    }
  }, [tab, sourceId]);

  useEffect(() => {
    void load();
  }, [load]);

  /** The load for the tab and file open now, for a live update that has to ask the server something first. */
  const loadNow = useRef(load);
  loadNow.current = load;
  /** Lead sources that are not uploaded files (a form, a CRM): asked about once, then ignored. */
  const notFiles = useRef(new Set<string>());

  useLiveEvents(
    useCallback(
      (e) => {
        const id = e.leadSourceId;
        if (e.type !== 'lead.created' || !id || notFiles.current.has(id)) return;
        if (batches.some((b) => b.id === id)) {
          void load({ keepShown: true });
          return;
        }
        // Not a file this page knows: one a teammate just uploaded, or leads from a connected app.
        importHistory().then(
          (hist) => {
            if (hist.some((b) => b.id === id)) void loadNow.current({ keepShown: true });
            else notFiles.current.add(id);
          },
          // Could not ask: the next update asks again.
          () => undefined,
        );
      },
      [batches, load],
    ),
  );

  /** Empties the list for the one about to load. Only when the tab or the file changes: nothing reloads otherwise. */
  const clearList = () => {
    touched.current = false;
    setItems([]);
    setCursor(null);
    setSelected(new Set());
  };

  const switchTab = (t: Tab) => {
    // The tab already open: keep its list, or it would stay empty and say "All caught up".
    if (t === tab) return;
    clearList();
    setTab(t);
  };

  const more = async () => {
    if (!cursor) return;
    const during = latestLoad.current;
    setBusy('more');
    try {
      const page = await reviewQueue({ state: tab === 'rejected' ? 'rejected' : 'pending', sourceId, cursor, limit: 50 });
      // The list was loaded again meanwhile (another file or tab): these rows are not part of it.
      if (during !== latestLoad.current) return;
      setItems((xs) => [...xs, ...page.items]);
      // More rows: their clean ones start ticked, unless the owner already chose by hand.
      if (tab === 'pending' && !touched.current) setSelected((s) => new Set([...s, ...page.items.filter(clean).map((i) => i.rowId)]));
      setCursor(page.nextCursor);
    } catch (e) {
      if (during === latestLoad.current) setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  // What the checkboxes can select: rejected rows are read-only here.
  const visibleIds = useMemo(() => (tab === 'pending' ? items.map((i) => i.rowId) : []), [tab, items]);
  const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));
  /**
   * The "select all" box: with anything ticked it unticks everything, so "untick all" never turns
   * into "tick all" (it used to, whenever some rows were unticked); with nothing ticked it ticks
   * every row shown. Some ticked shows as a dash.
   */
  const toggleAll = () => {
    touched.current = true;
    setSelected(selected.size > 0 ? new Set() : new Set(visibleIds));
  };
  const someSelected = selected.size > 0 && !allSelected;
  const headerBox = useCallback((el: HTMLInputElement | null) => {
    if (el) el.indeterminate = someSelected;
  }, [someSelected]);
  const toggle = (id: string) => {
    touched.current = true;
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  };

  /**
   * Every decision is asked first: approving starts real calls and texts, rejecting closes the
   * leads. With outreach scheduling on, approving opens the launch dialog; otherwise a
   * Confirm / Cancel popup says what will happen.
   */
  const ask = (what: 'approve' | 'reject') => {
    if (what === 'approve' && outreach) {
      setLaunchError(null);
      setLaunching(true);
      return;
    }
    setConfirming(what);
  };

  /** Decides the selected rows. Throws on failure, so the popup that asked can show why. */
  const decide = async (what: 'approve' | 'reject', choice?: OutreachChoice) => {
    setBusy(what);
    const ids = [...selected];
    try {
      if (what === 'approve') {
        const rs = await inBatches(ids, (batch) => approveRows(batch, choice));
        const merged = mergeApprovals(rs);
        toast.success(withProgressLink(approveMessage(merged), merged.outreach && merged.outreach.queued > 0 && can('import.view') ? () => navigate('/outreach') : null));
        setLaunching(false);
      } else {
        const rs = await inBatches(ids, rejectRows);
        toast.success(
          rejectMessage(
            rs.reduce((a, r) => ({
              rejected: a.rejected + r.rejected,
              skipped: [...a.skipped, ...r.skipped],
            })),
          ),
        );
      }
      // Decided: what is left starts from the default again (its clean rows ticked).
      touched.current = false;
      setSelected(new Set());
      // Approved leads join the Leads list: tell the shell, so its count follows.
      if (what === 'approve') window.dispatchEvent(new Event(LEADS_CHANGED_EVENT));
      await load();
    } finally {
      setBusy(null);
    }
  };

  const decisionButton = (what: 'approve' | 'reject', label: string, variant: ButtonVariant) => (
    <Button
      size="sm"
      variant={variant}
      disabled={selected.size === 0 || (busy !== null && busy !== what)}
      loading={busy === what}
      onClick={() => ask(what)}
    >
      {`${label} (${selected.size})`}
    </Button>
  );

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto text-slate-100">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-white tracking-tight">Import Review</h2>
          <p className="text-xs text-slate-400">
            Check leads from uploaded files before anyone is contacted. Clean rows are already selected.
          </p>
          <p className="text-xs text-slate-500 mt-0.5">
            Leads from Google Sheets and other connected apps wait in{' '}
            <Link to="/leads?tab=review" className="text-slate-300 underline underline-offset-2 hover:text-white">
              All Leads → Needs review
            </Link>
            .
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {filesOn && (
            <Select
              value={filter}
              onChange={(e) => {
                // The previous file's rows go at once, so none can be ticked under this file's name.
                clearList();
                setFilter(e.target.value);
              }}
              className="h-8 bg-slate-950 border border-slate-800 rounded-lg px-3 text-xs text-slate-100 max-w-[16rem] focus:outline-none focus:border-emerald-600"
              aria-label="Which imports to show"
            >
              <option value="">All uploaded files</option>
              {batches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} · {formatDate(b.completedAt ?? b.createdAt)}
                </option>
              ))}
            </Select>
          )}
          {filesOn && canUpload && (
            <Button variant="outline" size="sm" onClick={() => setUpload(true)} title="Import leads from a CSV or Excel file" icon={<FileUp />}>
              Upload a file
            </Button>
          )}
          {filesOn && (
            <Button variant="outline" size="sm" onClick={() => setHistory(true)} title="Every import so far, and where its rows stand" icon={<History />}>
              History
            </Button>
          )}
        </div>
      </div>

      <div className={`${card} p-4 space-y-3`}>
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 pb-4">
          <div role="tablist" className="flex flex-wrap items-center gap-1 p-1 bg-slate-950/70 border border-slate-800 rounded-xl">
            {(
              [
                ...(filesOn ? ([['pending', 'Waiting for review', totals.pending]] as const) : []),
                ...(filesOn ? ([['rejected', 'Rejected', totals.rejected]] as const) : []),
                ['consent', 'Consent needed', consentTotal],
              ] as const
            ).map(([id, label, count]) => {
              const on = tab === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  onClick={() => switchTab(id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                    on ? 'bg-slate-800 text-white shadow-sm' : 'text-slate-400 hover:text-white hover:bg-slate-800/50'
                  }`}
                >
                  {label}
                  {count !== undefined && (
                    <span
                      className={`min-w-5 px-1.5 rounded-full text-2xs font-bold text-center ${
                        on && count > 0 ? 'bg-emerald-500/15 text-emerald-300' : 'bg-slate-500/15 text-slate-400'
                      }`}
                    >
                      {count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          <div className="flex-1" />
          {tab === 'pending' ? (
            <>
              {selected.size > 0 && (
                <>
                  <span className="text-2xs font-semibold text-slate-400">{selected.size} selected</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy !== null}
                    onClick={() => {
                      touched.current = true;
                      setSelected(new Set());
                    }}
                  >
                    Clear
                  </Button>
                </>
              )}
              {canApprove && decisionButton('reject', 'Reject', 'danger-soft')}
              {canApprove && decisionButton('approve', 'Approve', 'primary')}
            </>
          ) : null}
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

        {tab === 'consent' && <ConsentReviewPanel onTotal={setConsentTotal} />}

        {loading && tab !== 'consent' && items.length === 0 && (
          <PageLoader size="sm" label={tab === 'rejected' ? 'Loading rejected leads' : 'Loading leads to review'} />
        )}

        {/* Waiting for review, and rejected (read-only) */}
        {(tab === 'pending' || tab === 'rejected') && !loading && items.length === 0 && !error && (
          <div className="text-center py-14 space-y-3">
            <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-center mx-auto">
              <Inbox className="w-5 h-5 text-emerald-400" />
            </div>
            <div className="space-y-1">
              <div className="text-sm font-bold text-white">{tab === 'pending' ? 'All caught up' : 'Nothing rejected'}</div>
              <div className="text-xs text-slate-400">
                {tab === 'pending' ? 'No imported leads are waiting for review.' : 'Leads you reject show up here.'}
              </div>
            </div>
            {tab === 'pending' && filesOn && canUpload && (
              <Button variant="outline" size="sm" onClick={() => setUpload(true)} icon={<FileUp />}>
                Upload a file
              </Button>
            )}
          </div>
        )}
        {(tab === 'pending' || tab === 'rejected') && items.length > 0 && (
          <div className="@container">
            {/* Narrow (phones, tablets, small laptops): cards, so no row is approved with its name or
                phone cut off. The switch follows the space the list has, not the screen, because the
                sidebar takes part of it on laptops. */}
            <div className="@4xl:hidden space-y-2">
              {tab === 'pending' && (
                <label className="flex items-center gap-2 px-1 text-xs text-slate-400 cursor-pointer w-fit">
                  <input ref={headerBox} type="checkbox" checked={allSelected} onChange={toggleAll} />
                  {selected.size > 0 ? 'Untick all' : 'Select all shown'}
                </label>
              )}
              <ul className="grid gap-2 @xl:grid-cols-2" aria-label={tab === 'pending' ? 'Leads waiting for review' : 'Rejected leads'}>
                {items.map((i) => (
                  <ReviewCard
                    key={i.rowId}
                    item={i}
                    pending={tab === 'pending'}
                    selected={selected.has(i.rowId)}
                    onToggle={() => toggle(i.rowId)}
                    onView={() => setViewing(i)}
                    editable={tab === 'pending' && canApprove}
                  />
                ))}
              </ul>
            </div>
            {/* Wide: the table. Short columns never wrap (a long budget range may), long text truncates (full value on hover),
                and the source is an icon whose hover names the file and the row. Fixed layout: Phone
                and Budget are sized to fit a whole value, the icon columns their headings, Email gets
                a larger share, and Name and Location split what is left. The minimum width keeps every
                column readable: below it the table scrolls sideways rather than squeezing. */}
            <div className="hidden @4xl:block overflow-x-auto custom-scrollbar">
              <table className="w-full min-w-[56rem] table-fixed text-xs">
                <thead className="text-2xs font-semibold text-slate-400 text-left bg-slate-950/60">
                  <tr>
                    {tab === 'pending' && (
                      <th className="px-2.5 py-2.5 w-10">
                        <input
                          ref={headerBox}
                          type="checkbox"
                          checked={allSelected}
                          onChange={toggleAll}
                          aria-label={selected.size > 0 ? 'Untick all' : 'Select all shown'}
                          title={selected.size > 0 ? 'Untick all' : 'Select all shown'}
                        />
                      </th>
                    )}
                    <th className="px-2.5 py-2.5">Name</th>
                    <th className="px-2.5 py-2.5 w-36">Phone</th>
                    <th className="px-2.5 py-2.5 w-[24%]">Email</th>
                    <th className="px-2.5 py-2.5">Location</th>
                    <th className="px-2.5 py-2.5 w-44">Budget</th>
                    <th className="px-2.5 py-2.5 w-20 text-center">Source</th>
                    <th className="px-2.5 py-2.5 w-24 text-center">{tab === 'pending' ? 'Checks' : 'Rejected'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {items.map((i) => {
                    const warnings = rowWarnings(i);
                    return (
                      <tr key={i.rowId} className={`transition-colors ${selected.has(i.rowId) ? 'bg-emerald-500/[0.06]' : 'hover:bg-slate-800/30'}`}>
                        {tab === 'pending' && (
                          <td className="px-2.5 py-2.5">
                            <input
                              type="checkbox"
                              checked={selected.has(i.rowId)}
                              onChange={() => toggle(i.rowId)}
                              aria-label="Select lead"
                            />
                          </td>
                        )}
                        <td className="px-2.5 py-2.5 text-slate-100">
                          <span className="block truncate" title={leadName(i)}>
                            {leadName(i) || '—'}
                          </span>
                        </td>
                        <td className="px-2.5 py-2.5 text-slate-300">
                          {/* A number that cannot be rung is the reason most rows wait here, so the cell
                              itself says so rather than hiding it behind the warning icon. */}
                          <span
                            className={`block truncate ${i.lead?.phone && !i.lead.phoneValid ? 'text-amber-300' : ''}`}
                            title={
                              i.lead?.phone && !i.lead.phoneValid
                                ? `${i.lead.phone}: ${BAD_PHONE}`
                                : (i.lead?.phone ?? undefined)
                            }
                          >
                            {i.lead?.phone ?? '—'}
                          </span>
                        </td>
                        <td className="px-2.5 py-2.5 text-slate-300">
                          <span className="block truncate" title={i.lead?.email ?? undefined}>
                            {i.lead?.email ?? '—'}
                          </span>
                        </td>
                        <td className="px-2.5 py-2.5 text-slate-400">
                          <span className="block truncate" title={i.lead?.location ?? undefined}>
                            {i.lead?.location ?? '—'}
                          </span>
                        </td>
                        <td className="px-2.5 py-2.5 text-slate-400">
                          {/* Never cut: a range too long for the column goes onto a second line. */}
                          <span className="block">{budget(i.lead?.minBudget ?? null, i.lead?.maxBudget ?? null)}</span>
                        </td>
                        <td className="px-2.5 py-2.5 text-center">
                          <SourceBadge
                            kind={i.source?.kind ?? 'file_upload'}
                            label={false}
                            title={`${KIND_NAME[i.source?.kind ?? 'file_upload']}: ${i.source?.name ?? '—'} · row ${i.rowNumber}`}
                          />
                        </td>
                        {tab === 'rejected' ? (
                          <td className="px-2.5 py-2.5 text-slate-500 whitespace-nowrap">
                            <div className="flex items-center justify-center gap-1.5">
                              <span>{i.reviewedAt ? formatDate(i.reviewedAt) : '—'}</span>
                              {i.lead && (
                                <IconButton
                                  variant="outline"
                                  size="sm"
                                  onClick={() => setViewing(i)}
                                  title="See everything this row brought in"
                                  aria-label="View details"
                                  icon={<Eye />}
                                />
                              )}
                            </div>
                          </td>
                        ) : (
                          <td className="px-2.5 py-2.5">
                            {/* Icons only; what each means is on hover, like the source. */}
                            <div className="flex items-center justify-center gap-1.5 whitespace-nowrap">
                              {i.lead?.dncStatus && (
                                <span
                                  className="p-1 rounded border bg-rose-500/15 text-rose-300 border-rose-500/30 inline-flex cursor-help"
                                  title="Do not contact — this contact opted out before"
                                  aria-label="Do not contact"
                                >
                                  <Ban className="w-3 h-3" />
                                </span>
                              )}
                              {i.lead && !i.lead.phone && (
                                <span
                                  className="p-1 rounded border bg-slate-800 text-slate-400 border-slate-700 inline-flex cursor-help"
                                  title="No phone — approving keeps this lead paused, so it will not be called"
                                  aria-label="No phone"
                                >
                                  <PhoneOff className="w-3 h-3" />
                                </span>
                              )}
                              {warnings.length > 0 && (
                                <span
                                  className="p-1 rounded border bg-amber-500/15 text-amber-300 border-amber-500/30 inline-flex cursor-help"
                                  title={warnings.join('\n')}
                                  aria-label={`${warnings.length} warning${warnings.length === 1 ? '' : 's'}`}
                                >
                                  <AlertTriangle className="w-3 h-3" />
                                </span>
                              )}
                              {i.lead && (
                                <IconButton
                                  variant="outline"
                                  size="sm"
                                  onClick={() => setViewing(i)}
                                  title={canApprove ? 'See and edit this lead’s details' : 'See everything this row brought in'}
                                  aria-label={canApprove ? 'Edit details' : 'View details'}
                                  icon={canApprove ? <Pencil /> : <Eye />}
                                />
                              )}
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {cursor && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void more()}
                disabled={busy !== null && busy !== 'more'}
                loading={busy === 'more'}
                className="flex! mx-auto mt-3"
              >
                Load more
              </Button>
            )}
          </div>
        )}

      </div>

      {launching && outreach && (
        <ApproveOutreachModal
          count={selected.size}
          flaggedLeftOut={items.filter((i) => !clean(i) && !selected.has(i.rowId)).length}
          config={outreach}
          busy={busy === 'approve'}
          error={launchError}
          onClose={() => setLaunching(false)}
          // A refused schedule (a time already past) is shown in the dialog, where it was picked.
          onConfirm={(choice) => void decide('approve', choice).catch((e) => setLaunchError(errorText(e)))}
        />
      )}
      {confirming === 'approve' && (
        <ConfirmDialog
          title={`Approve ${plural(selected.size, 'lead')}?`}
          icon={<CheckCircle2 className="w-4 h-4 text-brand-400 mt-0.5 shrink-0" />}
          confirmLabel={`Approve ${plural(selected.size, 'lead')}`}
          onConfirm={() => decide('approve')}
          onCancel={() => setConfirming(null)}
          onDone={() => setConfirming(null)}
        >
          <p>Your new-lead outreach starts for them: the AI calls and texts them within your contact hours.</p>
          <p className="text-slate-400">A lead without a phone number that can be called stays paused.</p>
        </ConfirmDialog>
      )}
      {confirming === 'reject' && (
        <ConfirmDialog
          title={`Reject ${plural(selected.size, 'lead')}?`}
          icon={<XCircle className="w-4 h-4 text-rose-400 mt-0.5 shrink-0" />}
          confirmLabel={`Reject ${plural(selected.size, 'lead')}`}
          tone="danger"
          onConfirm={() => decide('reject')}
          onCancel={() => setConfirming(null)}
          onDone={() => setConfirming(null)}
        >
          <p>They are closed and never called or texted. You can still see them on the Rejected tab.</p>
        </ConfirmDialog>
      )}
      {viewing && (
        <ReviewLeadDrawer
          item={viewing}
          warnings={rowWarnings(viewing)}
          onClose={() => setViewing(null)}
          edit={
            tab === 'pending' && canApprove
              ? {
                  // The row as the server has it now: its warnings follow the corrected details. Approving stays in the list.
                  onSaved: (item) => setItems((list) => list.map((x) => (x.rowId === item.rowId ? item : x))),
                }
              : undefined
          }
        />
      )}

      {upload && (
        <FileImportModal
          onClose={() => setUpload(false)}
          onImported={() => {
            // The dialog itself says what the import did (new, approved, waiting, matched, skipped).
            void load({ keepShown: true });
          }}
        />
      )}
      {history && (
        <ImportHistoryModal
          onClose={() => setHistory(false)}
          onReview={(b) => {
            setHistory(false);
            // Already showing this file's waiting leads: nothing would reload, so nothing is cleared.
            if (tab === 'pending' && filter === b.id) return;
            clearList();
            setTab('pending');
            setFilter(b.id);
          }}
          onChanged={() => {
            // A removed upload may be the one the filter names: back to everything.
            setFilter((f) => (batches.some((b) => b.id === f) ? '' : f));
            void load();
          }}
        />
      )}
    </div>
  );
};
