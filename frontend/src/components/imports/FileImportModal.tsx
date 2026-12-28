import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Archive, CheckCircle2, Clock, Download, FileUp, Info, ListChecks, Loader2, RefreshCw, Rocket, Upload, UserRound, XCircle } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import {
  downloadTemplate,
  fileProblem,
  formatBytes,
  getFileImportLimits,
  importFile,
  previewFile,
  type FileImportLimits,
  type FilePreview,
  type ImportBatch,
  type MatchRule,
} from '../../utils/fileImportApi';
import type { ColumnMapping } from '../../utils/fileImportApi';
import { getOutreachConfig, type OutreachConfig } from '../../utils/outreachApi';
import { useAuth } from '../../context/AuthContext';
import { CHOICES, approveMessage, choicesFromColumns, columnsFromChoices, skipLines, type ColumnChoice } from '../../utils/importMapping';
import { SheetError, SheetModal, errorDetails, errorText } from '../common/SheetModal';
import { OutreachPicker, PICK_FIRST, initialLaunch, launchChoice, launchProblem, type Launch } from './OutreachPicker';
import { SendLineNote, useNoSendLine } from '../common/SendLineNote';
import { MatchesPanel, applyRule } from './MatchesPanel';

/** Shown by the import button while "Start now" is picked and nothing can call yet. */
const NO_LINE_NOW = 'No phone line can call yet: schedule them or save them for later.';
import { NoCountryCodeNote, checkReasons, rowKind, type RowKind } from './previewRows';
import { TimezoneNotice } from '../common/TimezoneNotice';
import { Button, buttonClass } from '../common/Button';
import { mappingKey, shouldAutoReread } from './mappingReread';
import { calledLine, paceOf, wallLabel } from '../../utils/callPlanCopy';

const select =
  'w-full bg-slate-950 border border-slate-800 rounded-lg px-2 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-green-500/60';
const primary = buttonClass();
const secondary = buttonClass({ variant: 'secondary' });

const TONE = { ok: 'text-emerald-300', info: 'text-sky-300', bad: 'text-rose-300' } as const;

/** One count in the file summary. A zero is grey whatever its tone. */
const Stat: React.FC<{ label: string; value: number; hint: string; tone?: keyof typeof TONE }> = ({ label, value, hint, tone }) => (
  <div className="rounded-lg border border-slate-800 bg-slate-950/40 px-3 py-2">
    <div className={`text-base font-bold ${value && tone ? TONE[tone] : value ? 'text-white' : 'text-slate-500'}`}>{value.toLocaleString('en-US')}</div>
    <div className="text-xs font-semibold text-slate-200">{label}</div>
    <div className="text-2xs text-slate-500">{hint}</div>
  </div>
);

const count = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** One line of "what happens when you import". */
const Outcome: React.FC<{ icon: React.ReactNode; children: React.ReactNode }> = ({ icon, children }) => (
  <li className="flex items-start gap-2">
    <span className="mt-0.5 shrink-0 [&>svg]:w-3.5 [&>svg]:h-3.5">{icon}</span>
    <span>{children}</span>
  </li>
);

/** Where an upload stands: sending the bytes (a fraction), then waiting for the server to read them. */
type Progress = { phase: 'preview' | 'import'; fraction: number };

const ProgressBar: React.FC<{ progress: Progress }> = ({ progress }) => {
  const sending = progress.fraction < 1;
  const label = sending
    ? `Uploading… ${Math.round(progress.fraction * 100)}%`
    : progress.phase === 'preview'
      ? 'Reading the file…'
      : 'Importing…';
  return (
    <div className="space-y-1" role="status" aria-live="polite">
      <div className="flex items-center gap-2 text-xs text-slate-400">
        <Loader2 className="w-3.5 h-3.5 animate-spin" /> {label}
      </div>
      <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
        <div
          className={`h-full bg-green-500 transition-[width] duration-150 ${sending ? '' : 'animate-pulse'}`}
          style={{ width: `${Math.max(2, Math.round(progress.fraction * 100))}%` }}
        />
      </div>
    </div>
  );
};

/**
 * Upload a CSV or Excel file of leads: choose the file (and, for a workbook,
 * the worksheet), check the server's reading of it (and fix the column mapping
 * if it guessed wrong), then import. Clean rows are approved as they land;
 * flagged rows wait in Import Review. Nothing here contacts anyone:
 * approval only makes a lead eligible for the outreach strategy.
 *
 * The file stays in the browser between the steps — the server parses it for
 * the preview and again for the import, and stores nothing in between.
 */
export const FileImportModal: React.FC<{ onClose: () => void; onImported: (batch: ImportBatch) => void }> = ({ onClose, onImported }) => {
  const navigate = useNavigate();
  const canSeeOutreach = useAuth().can('import.view');
  const [limits, setLimits] = useState<FileImportLimits | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [sheet, setSheet] = useState<string | null>(null);
  const [preview, setPreview] = useState<FilePreview | null>(null);
  const [choices, setChoices] = useState<Record<string, ColumnChoice>>({});
  const [busy, setBusy] = useState<null | 'limits' | 'preview' | 'import'>('limits');
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState<{ message: string; details: string[] } | null>(null);
  const [done, setDone] = useState<ImportBatch | null>(null);
  const [dragging, setDragging] = useState(false);
  /** Outreach scheduling (server switch): how the rows approved on import launch. Null when it is off. */
  const [outreach, setOutreach] = useState<OutreachConfig | null>(null);
  const [launch, setLaunch] = useState<Launch | null>(null);
  /** "Already in your leads": keep the lead's details, take the file's, or add those rows as new leads. One choice for the file. */
  const [matchRule, setMatchRule] = useState<MatchRule>('fill');
  const input = useRef<HTMLInputElement>(null);
  // One token per chosen file and worksheet: a retry of the same import can never make a second batch.
  const token = useRef<string>(crypto.randomUUID());
  // The mapping as the server last read the file under it. Changing a column re-reads.
  const previewed = useRef<string>('');
  // A mapping whose re-read failed: not tried again on its own (that re-uploads the file each time), only by Retry.
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    getFileImportLimits()
      .then((l) => {
        setLimits(l);
        setError(null);
      })
      .catch((e) => setError({ message: errorText(e), details: [] }))
      .finally(() => setBusy(null));
    getOutreachConfig()
      .then((c) => {
        setOutreach(c);
        if (c) setLaunch(initialLaunch(c));
      })
      .catch(() => setOutreach(null));
  }, []);

  const read = useCallback(async (f: File, columns: ColumnMapping[] | null, ws: string | null) => {
    setBusy('preview');
    setProgress({ phase: 'preview', fraction: 0 });
    setError(null);
    setFailed(null);
    try {
      const p = await previewFile(f, columns, ws, (fraction) => setProgress({ phase: 'preview', fraction }));
      setPreview(p);
      setSheet(p.file.sheet);
      setChoices(choicesFromColumns(p.mapping.columns));
      previewed.current = mappingKey(p.mapping.columns);
    } catch (e) {
      setError({ message: errorText(e), details: errorDetails(e) });
      if (columns) setFailed(mappingKey(columns));
      // Nothing to show yet: back to choosing a file. (With a preview up, it stays, and the error says what went wrong.)
      if (!columns && !ws) {
        setPreview(null);
        setFile(null);
      }
    } finally {
      setProgress(null);
      setBusy(null);
    }
  }, []);

  const choose = (f: File | undefined) => {
    if (!f || !limits) return;
    const problem = fileProblem(f, limits);
    if (problem) {
      setError({ message: problem, details: [] });
      return;
    }
    token.current = crypto.randomUUID();
    setMatchRule('fill');
    setFile(f);
    setSheet(null);
    setPreview(null);
    void read(f, null, null);
  };

  /** Another worksheet of the same workbook: a fresh read, a fresh mapping, a fresh token. */
  const chooseSheet = (ws: string) => {
    if (!file || ws === sheet) return;
    token.current = crypto.randomUUID();
    setMatchRule('fill');
    setSheet(ws);
    void read(file, null, ws);
  };

  // Re-read under the owner's mapping once they stop changing it.
  const columns = useMemo(() => columnsFromChoices(choices), [choices]);
  useEffect(() => {
    if (!file || !preview || busy) return;
    if (!shouldAutoReread(mappingKey(columns), previewed.current, failed)) return;
    const t = setTimeout(() => void read(file, columns, sheet), 400);
    return () => clearTimeout(t);
  }, [columns, file, preview, busy, sheet, read, failed]);

  /**
   * 'all': import every importable row; new leads with nothing to check are approved as they land, the rest wait for review.
   * 'clean': import only the rows without a flag, approved at once; flagged rows are left out entirely.
   */
  const run = async (mode: 'all' | 'clean') => {
    if (!file || !preview) return;
    // Only new leads with nothing to check are approved: one to check always waits in Import Review.
    const approving = selected.length > 0;
    setBusy('import');
    setProgress({ phase: 'import', fraction: 0 });
    setError(null);
    try {
      const batch = await importFile(
        file,
        columns,
        token.current,
        sheet,
        selected,
        mode === 'clean',
        (fraction) => setProgress({ phase: 'import', fraction }),
        outreach && launch && approving ? launchChoice(launch) : undefined,
        matchRule === 'fill' ? undefined : { rule: matchRule },
      );
      setDone(batch);
      toast.success('File imported.');
      onImported(batch);
    } catch (e) {
      setError({ message: errorText(e), details: errorDetails(e) });
    } finally {
      setProgress(null);
      setBusy(null);
    }
  };

  const reset = () => {
    setFile(null);
    setSheet(null);
    setPreview(null);
    setChoices({});
    setMatchRule('fill');
    setError(null);
    setFailed(null);
    setDone(null);
  };

  const canImport = Boolean(preview && preview.mapping.problems.length === 0 && preview.counts.importable > 0 && busy === null);
  const stale = preview !== null && mappingKey(columns) !== previewed.current;
  // The re-read under the mapping on screen failed: the owner retries it, or changes the mapping.
  const retryable = stale && failed === mappingKey(columns);
  const multiSheet = (preview?.file.sheets.length ?? 0) > 1;

  /** The rows as importing will treat them: with "add as new leads", a row that is already a lead is a new lead to check. */
  const rows = useMemo(() => applyRule(preview?.rows ?? [], matchRule), [preview, matchRule]);
  /** What importing does with the rows: they add up to the file's rows, with its empty rows. */
  const tally = useMemo(() => {
    const t: Record<RowKind, number> = { ready: 0, check: 0, existing: 0, repeat: 0, skipped: 0 };
    for (const r of rows) t[rowKind(r)] += 1;
    return t;
  }, [rows]);
  const newCount = tally.ready + tally.check;
  const reasons = useMemo(() => checkReasons(rows), [rows]);
  /** New leads with nothing to check: approved as soon as they are imported. The ones to check wait in Import Review. */
  const selected = useMemo(() => rows.filter((r) => rowKind(r) === 'ready').map((r) => r.rowNumber), [rows]);
  const ticked = selected.length;
  const waiting = Math.max(0, newCount - ticked);
  // Nothing can be sent yet (no phone line, a refused key, the office on hold): "call now" would only
  // promise calls that wait, so it is not offered; a schedule or Save only still is. Same rule as approving.
  const noLine = useNoSendLine(Boolean(outreach));
  /** A schedule that cannot be sent blocks the import; with nothing to approve it does not matter (but "ready only" still approves). */
  const launchBlock = outreach && launch ? (launchProblem(launch) ?? (noLine && launch.mode === 'now' ? NO_LINE_NOW : null)) : null;

  return (
    <SheetModal
      wide
      title={done ? 'Imported' : file ? file.name : 'Import leads from a file'}
      subtitle={
        done
          ? undefined
          : file
            ? `${formatBytes(file.size)}${preview ? ` · ${preview.file.rows.toLocaleString('en-US')} rows` : ''}${
                preview && multiSheet ? ` · worksheet “${preview.file.sheet}”` : ''
              }`
            : limits
              ? `CSV or Excel (.xlsx), up to ${formatBytes(limits.maxBytes)} and ${limits.maxRows.toLocaleString('en-US')} rows`
              : undefined
      }
      icon={<FileUp className="w-4 h-4 text-green-400 mt-0.5 shrink-0" />}
      onClose={onClose}
    >
      {error && <SheetError message={error.message} details={error.details} />}
      {error && retryable && file && busy === null && (
        <div className="flex items-center justify-end gap-2 -mt-1">
          <span className="text-2xs text-slate-400">Your column changes were not applied yet.</span>
          <Button variant="danger-soft" size="sm" icon={<RefreshCw />} onClick={() => void read(file, columns, sheet)}>
            Retry
          </Button>
        </div>
      )}

      {/* Step 3: done */}
      {done && (
        <div className="space-y-3">
          <div className="flex items-start gap-2 text-xs text-emerald-200 bg-emerald-500/10 border border-emerald-500/30 rounded-lg px-3 py-2">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span className="font-semibold">
              {(done.rows?.imported ?? 0) > 0
                ? `${count(done.rows!.imported!, 'new lead', 'new leads')} added from ${done.name}.`
                : `${done.name} is imported. It had no new leads.`}
            </span>
          </div>
          <ul className="text-xs text-slate-300 space-y-1.5 list-none">
            {done.approval && done.approval.approved > 0 && (
              <Outcome icon={<CheckCircle2 className="text-emerald-400" />}>{approveMessage(done.approval)}</Outcome>
            )}
            {done.review.pending > 0 && (
              <Outcome icon={<Clock className="text-amber-400" />}>
                {count(done.review.pending, 'new lead waits', 'new leads wait')} in Import Review. Nobody is contacted until you approve them.
              </Outcome>
            )}
            {(done.rows?.attached ?? 0) - (done.rows?.repeated ?? 0) > 0 && (
              <Outcome icon={<UserRound className="text-sky-400" />}>
                {count(done.rows!.attached! - (done.rows!.repeated ?? 0), 'row matched a lead', 'rows matched leads')} you already have. We
                filled in only the details {done.rows!.attached! - (done.rows!.repeated ?? 0) === 1 ? 'that lead was' : 'those leads were'}{' '}
                missing{(done.rows?.leadsUpdated ?? 0) > 0 ? ', and used the file’s details where they differed' : '; nothing they had was changed'}
                {(done.rows?.leadsUpdated ?? 0) === 0 && (done.rows?.phonesFixed ?? 0) > 0 ? ', except a phone we could not read' : ''}.
              </Outcome>
            )}
            {(done.rows?.leadsUpdated ?? 0) > 0 && (
              <Outcome icon={<CheckCircle2 className="text-emerald-400" />}>
                Updated {count(done.rows!.leadsUpdated!, 'lead', 'leads')} with the file’s values. Each lead’s history says what changed.
              </Outcome>
            )}
            {(done.rows?.keptTaken ?? 0) > 0 && (
              <Outcome icon={<Info className="text-amber-400" />}>
                {count(done.rows!.keptTaken!, 'lead kept its phone or email', 'leads kept their phone or email')}: the file’s is another lead’s. Check
                Duplicates.
              </Outcome>
            )}
            {(done.rows?.phonesFixed ?? 0) > 0 && (
              <Outcome icon={<CheckCircle2 className="text-emerald-400" />}>
                Fixed {count(done.rows!.phonesFixed!, 'phone number', 'phone numbers')} that had no country code. Leads still waiting in Import Review keep
                waiting there for you to approve them.
              </Outcome>
            )}
            {(done.rows?.repeated ?? 0) > 0 && (
              <Outcome icon={<UserRound className="text-sky-400" />}>
                {count(done.rows!.repeated!, 'row repeated', 'rows repeated')} a person from an earlier row and{' '}
                {done.rows!.repeated === 1 ? 'was' : 'were'} added to that lead, so nobody got two leads.
              </Outcome>
            )}
            {(done.rows?.flaggedLeftOut ?? 0) > 0 && (
              <Outcome icon={<XCircle className="text-slate-500" />}>
                {count(done.rows!.flaggedLeftOut!, 'row to check was', 'rows to check were')} left out, as you chose.
              </Outcome>
            )}
            {(done.rows?.possibleDuplicates ?? 0) > 0 && (
              <Outcome icon={<Info className="text-amber-400" />}>
                {count(done.rows!.possibleDuplicates!, 'new lead may be a duplicate', 'new leads may be duplicates')}. They are marked so you
                can check them.
              </Outcome>
            )}
            {skipLines(done.rows?.skipped).length > 0 && (
              <Outcome icon={<XCircle className="text-rose-400" />}>
                Skipped: {skipLines(done.rows?.skipped).join('; ')}.
              </Outcome>
            )}
          </ul>
          <div className="flex flex-col sm:flex-row gap-2">
            <button type="button" className={secondary} onClick={reset}>
              Import another file
            </button>
            {(done.approval?.saved ?? 0) > 0 && (
              <button
                type="button"
                className={secondary}
                onClick={() => {
                  onClose();
                  navigate('/leads?tab=saved');
                }}
              >
                <ListChecks className="w-3.5 h-3.5" />
                See them in Saved only
              </button>
            )}
            {(done.approval?.outreach?.queued ?? 0) > 0 && canSeeOutreach && (
              <button
                type="button"
                className={secondary}
                onClick={() => {
                  onClose();
                  navigate('/outreach');
                }}
              >
                <Rocket className="w-3.5 h-3.5" />
                See progress in Outreach
              </button>
            )}
            <button type="button" className={primary} onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      )}

      {/* Step 1: choose a file */}
      {!done && !file && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-bold text-slate-200">Upload leads</div>
              <div className="text-2xs text-slate-500">
                Each row needs a name and a phone number or email. Everything else is optional. The template shows every column we can read.
              </div>
            </div>
            <Button variant="secondary" size="sm" onClick={downloadTemplate} icon={<Download />}>
              Download the template
            </Button>
          </div>
          <TimezoneNotice tone="hint" />
          <div
            role="button"
            tabIndex={0}
            onClick={() => input.current?.click()}
            onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && input.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              choose(e.dataTransfer.files?.[0]);
            }}
            className={`rounded-xl border-2 border-dashed p-8 text-center cursor-pointer transition-colors ${
              dragging ? 'border-green-500/60 bg-green-500/5' : 'border-slate-700 hover:border-slate-500'
            } ${busy === 'limits' || !limits ? 'opacity-50 pointer-events-none' : ''}`}
            aria-label="Choose a CSV or Excel file"
          >
            <Upload className="w-6 h-6 text-slate-500 mx-auto mb-2" />
            <div className="text-xs text-slate-200 font-bold">Drop a file here, or click to browse</div>
            <div className="text-2xs text-slate-500 mt-1">
              Row 1 must have the column names. Write phone numbers with the country code, like +1 512 555 0100.
            </div>
            <input
              ref={input}
              type="file"
              accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              className="hidden"
              onChange={(e) => {
                choose(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </div>
          <div className="flex items-center gap-3">
            <p className="flex-1 text-2xs text-slate-500">
              Uploading a file again is safe: people already in your leads are matched by phone or email and never added twice.
            </p>
            <button type="button" className={secondary} onClick={onClose}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Step 2: preview and mapping */}
      {!done && file && (
        <div className="space-y-4">
          {progress && <ProgressBar progress={progress} />}

          {preview && (
            <>
              {multiSheet && (
                <label className="flex items-center gap-2 text-xs text-slate-300">
                  <span className="shrink-0">Worksheet</span>
                  <select
                    className={select}
                    value={sheet ?? preview.file.sheet ?? ''}
                    onChange={(e) => chooseSheet(e.target.value)}
                    disabled={busy !== null}
                  >
                    {preview.file.sheets.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {/* What is in the file: these add up to its rows */}
              <div className="space-y-1.5">
                <div className="text-xs font-bold text-slate-200">
                  What we found in {count(preview.counts.total, 'row', 'rows')}
                </div>
                <div className={`grid grid-cols-2 gap-2 ${preview.counts.blank > 0 ? 'sm:grid-cols-4' : 'sm:grid-cols-3'}`}>
                  <Stat
                    label="New leads"
                    value={newCount}
                    tone="ok"
                    hint={
                      newCount === 0
                        ? 'Nothing new to add'
                        : tally.check === 0
                          ? 'All ready to import'
                          : `${tally.ready.toLocaleString('en-US')} ready, ${tally.check.toLocaleString('en-US')} to check first`
                    }
                  />
                  <Stat
                    label="Already a lead"
                    value={tally.existing + tally.repeat}
                    tone="info"
                    hint={
                      tally.repeat === 0
                        ? 'In your leads: no new lead is made'
                        : tally.existing === 0
                          ? 'Same person as a row above: no second lead'
                          : `${tally.existing.toLocaleString('en-US')} in your leads, ${tally.repeat.toLocaleString('en-US')} repeat a row above`
                    }
                  />
                  <Stat label="Skipped" value={tally.skipped} tone="bad" hint="Cannot be imported" />
                  {preview.counts.blank > 0 && <Stat label="Empty rows" value={preview.counts.blank} hint="Ignored" />}
                </div>
              </div>

              {newCount === 0 && tally.existing > 0 && (
                <div className="flex items-start gap-2 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2">
                  <Info className="w-3.5 h-3.5 shrink-0 mt-0.5 text-sky-400" />
                  <div className="text-2xs text-slate-300 leading-relaxed">
                    <div className="text-xs font-bold text-sky-300">Nothing new in this file</div>
                    Every person in it is already one of your leads. Maybe this file was imported before. Importing it again makes no new
                    leads and contacts nobody. It only fills in details those leads are missing, and fixes a phone we could not read when
                    the file now has it with its country code.{' '}
                    {matchRule === 'file'
                      ? 'You chose to update them, so where the file says something different, the file’s details are used.'
                      : rows.some((r) => r.match?.compare.some((c) => c.change === 'differs'))
                        ? 'Details they already have change only if you choose “Update my leads from the file” below.'
                        : 'The details in this file are the same as your leads already have.'}
                  </div>
                </div>
              )}
              {preview.counts.importable === 0 && (
                <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-2xs text-slate-300">
                  <XCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-rose-400" />
                  <span>
                    <span className="font-bold text-rose-300">No row in this file can be imported.</span> Fix the rows listed below in your
                    file, then choose it again.
                  </span>
                </div>
              )}
              {tally.skipped > 0 && (
                <div className="text-2xs text-slate-400">
                  <span className="font-semibold text-slate-300">
                    Why {count(tally.skipped, 'row is', 'rows are')} skipped:
                  </span>
                  <ul className="list-disc pl-4 mt-0.5 space-y-0.5">
                    {skipLines(preview.counts.skipped).map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Columns */}
              <div>
                <div className="text-xs font-bold text-slate-200">Columns</div>
                <div className="text-2xs text-slate-500">
                  We matched each column in your file to a lead field. If one is wrong, change it here and the counts above update.
                </div>
              </div>
              <div className="rounded-xl border border-slate-800 overflow-hidden -mt-2">
                <div className="grid grid-cols-[3.5rem_1fr_1.3fr] gap-2 px-3 py-2 bg-slate-950/60 text-2xs font-bold uppercase text-slate-500">
                  <span>Column</span>
                  <span>In your file</span>
                  <span>Save as</span>
                </div>
                <div className="max-h-60 overflow-y-auto divide-y divide-slate-800">
                  {preview.headers
                    .filter((h) => h.label)
                    .map((h) => (
                      <div key={h.column} className="grid grid-cols-[3.5rem_1fr_1.3fr] gap-2 px-3 py-2 items-center">
                        <span className="text-2xs font-mono text-slate-500">{h.column}</span>
                        <span className="text-xs text-slate-100 truncate" title={h.label}>
                          {h.label}
                        </span>
                        {h.duplicate ? (
                          <span className="text-2xs text-amber-300">Heading repeats — rename it in the file</span>
                        ) : (
                          <select
                            className={select}
                            value={choices[h.fieldKey] ?? ''}
                            onChange={(e) => setChoices((c) => ({ ...c, [h.fieldKey]: e.target.value as ColumnChoice }))}
                            aria-label={`Import "${h.label}" as`}
                          >
                            {CHOICES.map((c) => (
                              <option key={c.value} value={c.value}>
                                {c.label}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                    ))}
                </div>
              </div>
              {!Object.values(choices).includes('timezone') && <TimezoneNotice />}
              {preview.mapping.problems.length > 0 && (
                <ul className="text-2xs text-amber-300 list-disc pl-4 space-y-0.5">
                  {preview.mapping.problems.map((p) => (
                    <li key={`${p.path}:${p.message}`}>{p.message}</li>
                  ))}
                </ul>
              )}

              <MatchesPanel rows={preview.rows} rule={matchRule} onRule={setMatchRule} disabled={busy !== null} />

              <NoCountryCodeNote rows={rows} />

              {/* Only when someone new could be called: a file of people already here has nothing to schedule. */}
              {outreach && launch && newCount > 0 && (
                <div className="rounded-xl border border-slate-800 p-3 space-y-2">
                  <OutreachPicker config={outreach} value={launch} onChange={setLaunch} allowSave />
                  {noLine && <SendLineNote block={noLine} after="You can still schedule them or save them for later." onNavigate={onClose} />}
                  <p className="text-2xs text-slate-500">
                    {ticked > 0
                      ? `Applies to the ${count(ticked, 'new lead that is', 'new leads that are')} ready.${tally.check > 0 ? ` The ${tally.check.toLocaleString('en-US')} to check first wait in Import Review.` : ''}`
                      : 'Every new lead in this file needs a check first, so they all wait in Import Review. You choose when to call them when you approve them there.'}
                  </p>
                </div>
              )}
              {/* What importing will do, in one place, right above the button */}
              {preview.counts.importable > 0 && (
                <div className="rounded-xl border border-slate-800 bg-slate-950/40 px-3 py-2.5">
                  <div className="text-xs font-bold text-slate-200 mb-1.5">When you import</div>
                  <ul className="text-2xs text-slate-300 space-y-1 list-none">
                    {ticked > 0 && launch?.mode === 'save' && (
                      <Outcome icon={<Archive className="text-slate-300" />}>
                        {count(ticked, 'new lead goes', 'new leads go')} to Leads → Saved only. Nobody is called or texted until you start{' '}
                        {ticked === 1 ? 'it' : 'them'} there.
                      </Outcome>
                    )}
                    {ticked > 0 && outreach && launch?.mode === null && (
                      <Outcome icon={<Info className="text-amber-400" />}>
                        {count(ticked, 'new lead is', 'new leads are')} approved. Choose above whether {ticked === 1 ? 'it is' : 'they are'} called now,
                        scheduled, or saved only.
                      </Outcome>
                    )}
                    {ticked > 0 && (launch?.mode === 'now' || launch?.mode === 'scheduled' || !outreach) && (
                      <Outcome icon={<CheckCircle2 className="text-emerald-400" />}>
                        {outreach && launch && (launch.mode === 'now' || launch.mode === 'scheduled')
                          ? calledLine(count(ticked, 'new lead is', 'new leads are'), launch.mode, paceOf(outreach), wallLabel(launch.date, launch.time, launch.timeZone))
                          : `${count(ticked, 'new lead is', 'new leads are')} approved right away. Your outreach can then contact ${
                              ticked === 1 ? 'it' : 'them'
                            }.`}
                      </Outcome>
                    )}
                    {waiting > 0 && (
                      <Outcome icon={<Clock className="text-amber-400" />}>
                        {count(waiting, 'new lead needs', 'new leads need')} a check first{reasons.length > 0 ? `: ${reasons.join(', ')}` : ''}.{' '}
                        {waiting === 1 ? 'It waits' : 'They wait'} in Import Review, where you see why. Nobody is contacted until you approve {waiting === 1 ? 'it' : 'them'}.
                      </Outcome>
                    )}
                    {tally.existing > 0 && (
                      <Outcome icon={<UserRound className="text-sky-400" />}>
                        {matchRule === 'file'
                          ? `${count(tally.existing, 'lead you already have is', 'leads you already have are')} updated with the file’s details. Status, agent, consent and outreach stay as they are.`
                          : `${count(tally.existing, 'row is a person', 'rows are people')} already in your leads. Their details stay as they are; we only fill in what is blank, and fix a phone we could not read.`}{' '}
                        No new leads, and nobody is contacted by this import. A saved-only lead is started from Leads → Saved only.
                      </Outcome>
                    )}
                    {tally.repeat > 0 && (
                      <Outcome icon={<UserRound className="text-sky-400" />}>
                        {count(tally.repeat, 'row repeats', 'rows repeat')} a person from an earlier row (same phone or email). Each is added
                        to that row's lead, so nobody gets two leads.
                      </Outcome>
                    )}
                    {tally.skipped > 0 && (
                      <Outcome icon={<XCircle className="text-rose-400" />}>
                        {count(tally.skipped, 'row is', 'rows are')} skipped (see why above).
                      </Outcome>
                    )}
                  </ul>
                </div>
              )}
            </>
          )}

          <div className="flex flex-col sm:flex-row gap-2">
            <button type="button" className={secondary} onClick={reset} disabled={busy !== null}>
              Choose another file
            </button>
            <button type="button" className={secondary} onClick={onClose} disabled={busy === 'import'}>
              Cancel
            </button>
            <div className="flex-1" />
            {preview && ticked > 0 && launch?.mode === null && outreach && (
              <span className="self-center text-2xs text-amber-300/90">{PICK_FIRST}</span>
            )}
            {preview && ticked > 0 && launchBlock === NO_LINE_NOW && (
              <span className="self-center text-2xs text-amber-300/90">{NO_LINE_NOW}</span>
            )}
            {preview && tally.check > 0 && tally.ready > 0 && (
              <button
                type="button"
                className={secondary}
                onClick={() => void run('clean')}
                disabled={!canImport || stale || (ticked > 0 && launchBlock !== null)}
                title={`Imports and approves the ${tally.ready.toLocaleString('en-US')} ready new leads. The ${tally.check.toLocaleString('en-US')} to check are left out of this import.`}
              >
                {busy === 'import' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                Import only the {tally.ready.toLocaleString('en-US')} ready
              </button>
            )}
            <button
              type="button"
              className={primary}
              onClick={() => void run('all')}
              disabled={!canImport || stale || (ticked > 0 && launchBlock !== null)}
            >
              {busy === 'import' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileUp className="w-3.5 h-3.5" />}
              {!preview
                ? 'Import'
                : newCount > 0
                  ? `Import ${count(newCount, 'new lead', 'new leads')}${ticked > 0 && launch?.mode === 'save' ? ' (save only)' : ''}`
                  : `${matchRule === 'file' ? 'Update' : 'Add to'} ${count(tally.existing, 'existing lead', 'existing leads')}`}
            </button>
          </div>
        </div>
      )}
    </SheetModal>
  );
};
