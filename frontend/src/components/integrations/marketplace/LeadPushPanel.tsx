import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowRight, Check, Pencil, RefreshCw, Send } from 'lucide-react';
import { toast } from 'react-toastify';
import { messageFor } from '../../../lib/api';
import { integrationsApi, type IntegrationConnection, type LeadPush, type SetupResource } from '../../../utils/integrationsApi';
import { Button } from '../../common/Button';
import { Select } from '../../common/Select';
import { Notice } from '../../calendar/shared/ui';
import { Switch } from '../../views/VoicemailCard';
import { relativeTime } from './parts';

/** The select value that means "add a column for this field". */
const NEW = '__new__';

interface Pushable {
  key: string;
  label: string;
  core: boolean;
  typeLabel: string;
  columns: string[];
  suggested: string | null;
}

interface TableDetail {
  fields: { id: string; name: string; type: string }[];
  pushable?: Pushable[];
  pushColumns?: Record<string, string>;
}

const detailOf = (t: SetupResource | undefined) => (t?.detail as TableDetail | undefined) ?? null;
const pill = (on: boolean) =>
  `inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-2xs font-medium transition-colors cursor-pointer disabled:cursor-not-allowed ${
    on ? 'border-brand-500 bg-brand-500/15 text-brand-200' : 'border-slate-700 text-slate-400 hover:border-slate-500 hover:text-slate-200'
  }`;

/**
 * "Send leads to Airtable": every EstatePulse lead, from any source (or the
 * ones picked), becomes a row in the chosen table and keeps it up to date.
 * The setup asks three things first: where, which leads, which fields.
 */
export const LeadPushPanel: React.FC<{ connection: IntegrationConnection; canEdit: boolean }> = ({ connection: c, canEdit }) => {
  const [state, setState] = useState<LeadPush | null>(null);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      setState(await integrationsApi.leadPush(c.id));
    } catch {
      setState(null);
    }
  }, [c.id]);

  useEffect(() => {
    void load();
  }, [load]);

  // While leads are still waiting, show progress.
  useEffect(() => {
    if (!state?.enabled || state.error || !state.waiting || editing) return;
    const t = window.setTimeout(() => void load(), 5_000);
    return () => window.clearTimeout(t);
  }, [state, editing, load]);

  if (!state?.available || c.status === 'disconnected') return null;

  const turnOff = async () => {
    setSaving(true);
    try {
      setState(await integrationsApi.setLeadPush(c.id, { enabled: false }));
      toast.success('Stopped sending leads. Rows already in Airtable stay.');
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setSaving(false);
    }
  };

  const on = state.enabled && !state.error;

  return (
    <div className="rounded-lg border border-slate-800 bg-slate-900/40 px-3 py-2.5 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-2xs text-slate-400 min-w-0">
          <Send className="w-3.5 h-3.5 text-slate-500 shrink-0" />
          {state.enabled && state.summary ? (
            <span className="truncate">
              All leads → <span className="text-slate-200">{state.summary}</span> · {state.sent} sent
              {state.waiting > 0 && ` · ${state.waiting} waiting`}
              {state.lastSentAt && ` · ${relativeTime(state.lastSentAt)}`}
            </span>
          ) : (
            <span>Send every EstatePulse lead to an Airtable table</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {canEdit && state.enabled && !editing && (
            <Button size="sm" variant="ghost" icon={<Pencil />} onClick={() => setEditing(true)} aria-label="Edit lead sending">
              Edit
            </Button>
          )}
          {canEdit ? (
            <Switch
              id={`lead-push-${c.id}`}
              on={on || editing}
              disabled={saving}
              onChange={(next) => {
                if (next) setEditing(true);
                else if (!state.enabled) setEditing(false);
                else void turnOff();
              }}
              label="Send leads"
            />
          ) : (
            <span className="text-2xs font-semibold text-slate-300">Send leads {state.enabled ? 'on' : 'off'}</span>
          )}
        </div>
      </div>

      {state.enabled && state.error && (
        <div className="flex items-start gap-2 text-2xs text-amber-200">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>Paused: {state.error}</span>
        </div>
      )}
      {state.enabled && !state.error && state.failed > 0 && (
        <p className="text-2xs text-amber-200/90" title="Airtable refused a value or the row was deleted. Retried within an hour or when the lead changes.">
          {state.failed} lead{state.failed === 1 ? '' : 's'} not saved · retried automatically
        </p>
      )}

      {editing && canEdit && (
        <LeadPushSetup
          connection={c}
          state={state}
          onCancel={() => setEditing(false)}
          onSaved={(next) => {
            setState(next);
            setEditing(false);
          }}
        />
      )}
    </div>
  );
};

/** The three questions: where, which leads, which fields. */
const LeadPushSetup: React.FC<{
  connection: IntegrationConnection;
  state: LeadPush;
  onCancel: () => void;
  onSaved: (state: LeadPush) => void;
}> = ({ connection: c, state, onCancel, onSaved }) => {
  const importSettings = c.settings as {
    baseId?: string;
    tableId?: string;
    baseName?: string;
    tableName?: string;
    fieldMap?: Record<string, string>;
    exportColumns?: { tableId?: string; columns?: Record<string, string> };
  };
  const hasImportTable = Boolean(importSettings.baseId && importSettings.tableId);
  const saved = state.target;

  const [mode, setMode] = useState<'same' | 'other'>(() =>
    saved?.tableId ? (saved.tableId === importSettings.tableId ? 'same' : 'other') : hasImportTable ? 'same' : 'other',
  );
  const [baseId, setBaseId] = useState(saved?.baseId ?? importSettings.baseId ?? '');
  const [tableId, setTableId] = useState(saved?.tableId ?? importSettings.tableId ?? '');
  const [bases, setBases] = useState<SetupResource[] | null>(null);
  const [tables, setTables] = useState<SetupResource[] | null>(null);
  const [reload, setReload] = useState(0);

  const [allSources, setAllSources] = useState(state.sourceIds === null);
  const [sourceIds, setSourceIds] = useState<Set<string>>(new Set(state.sourceIds ?? []));
  const [includeExisting, setIncludeExisting] = useState(state.enabled ? state.includeExisting : true);

  /** Field key -> column id, NEW, or '' (not sent). */
  const [columns, setColumns] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const effectiveBase = mode === 'same' ? (importSettings.baseId ?? '') : baseId;
  const effectiveTable = mode === 'same' ? (importSettings.tableId ?? '') : tableId;

  useEffect(() => {
    if (mode !== 'other' || bases) return;
    integrationsApi
      .resources(c.id, 'bases')
      .then(setBases)
      .catch((e) => {
        setError(messageFor(e));
        setBases([]);
      });
  }, [c.id, mode, bases]);

  useEffect(() => {
    if (!effectiveBase) {
      setTables(null);
      return;
    }
    let live = true;
    setTables(null);
    integrationsApi
      .resources(c.id, 'tables', effectiveBase)
      .then((t) => live && setTables(t))
      .catch((e) => {
        if (!live) return;
        setError(messageFor(e));
        setTables([]);
      });
    return () => {
      live = false;
    };
  }, [c.id, effectiveBase, reload]);

  const table = useMemo(() => tables?.find((t) => t.id === effectiveTable), [tables, effectiveTable]);
  const detail = detailOf(table);
  const pushable = detail?.pushable ?? [];

  // A table's fields start from what was saved for it, else the core fields on their best column (or a new one).
  useEffect(() => {
    if (!detail?.pushable) return;
    // The mapped table: start from its import mapping and the lead fields already sent there.
    const mapped =
      effectiveTable === importSettings.tableId
        ? { ...(importSettings.fieldMap ?? {}), ...(importSettings.exportColumns?.tableId === effectiveTable ? (importSettings.exportColumns.columns ?? {}) : {}) }
        : null;
    const savedCols = saved?.tableId === effectiveTable ? (saved.columns ?? {}) : mapped;
    const next: Record<string, string> = {};
    for (const p of detail.pushable) {
      if (savedCols) next[p.key] = savedCols[p.key] && p.columns.includes(savedCols[p.key]) ? savedCols[p.key] : '';
      else next[p.key] = p.core ? (p.suggested ?? NEW) : p.suggested && !['firstName', 'lastName'].includes(p.key) ? p.suggested : '';
    }
    setColumns(next);
    // Only when the table (or its column list) changes, not on every save state change.
  }, [detail]); // eslint-disable-line react-hooks/exhaustive-deps

  const columnName = (id: string) => detail?.fields.find((f) => f.id === id)?.name ?? id;
  const chosen = pushable.filter((p) => columns[p.key]);
  const toCreate = chosen.filter((p) => columns[p.key] === NEW);
  const usedTwice = (() => {
    const seen = new Set<string>();
    for (const p of chosen) {
      const id = columns[p.key];
      if (id === NEW) continue;
      if (seen.has(id)) return columnName(id);
      seen.add(id);
    }
    return null;
  })();
  const pickedLeads = allSources ? null : state.sources.filter((s) => sourceIds.has(s.id)).reduce((n, s) => n + s.leads, 0);
  const totalLeads = state.sources.reduce((n, s) => n + s.leads, 0);

  const problem = !effectiveTable
    ? 'Choose the table.'
    : !chosen.length
      ? 'Pick at least one field.'
      : !['fullName', 'firstName', 'email', 'phone'].some((k) => columns[k])
        ? 'Send the name, email or phone so each row shows who the lead is.'
        : usedTwice
          ? `"${usedTwice}" is picked for two fields.`
          : !allSources && !sourceIds.size
            ? 'Pick at least one source.'
            : null;

  const save = async () => {
    if (problem) return;
    setSaving(true);
    setError(null);
    try {
      const map: Record<string, string> = {};
      for (const p of chosen) map[p.key] = columns[p.key];
      // Missing columns first, in one request; then the choice is saved and sending starts.
      if (toCreate.length) {
        const updated = await integrationsApi.createResource(c.id, 'push_columns', {
          baseId: effectiveBase,
          tableId: effectiveTable,
          keys: toCreate.map((p) => p.key),
        });
        Object.assign(map, detailOf(updated)?.pushColumns ?? {});
        setTables((list) => list?.map((t) => (t.id === updated.id ? updated : t)) ?? [updated]);
      }
      const next = await integrationsApi.setLeadPush(c.id, {
        enabled: true,
        baseId: effectiveBase,
        tableId: effectiveTable,
        columns: map,
        sourceIds: allSources ? null : [...sourceIds],
        includeExisting,
      });
      toast.success(next.waiting ? `Sending ${next.waiting} lead${next.waiting === 1 ? '' : 's'} to Airtable.` : 'On. New leads go to Airtable as they arrive.');
      onSaved(next);
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setSaving(false);
    }
  };

  const label = 'block text-2xs font-semibold uppercase tracking-wide text-slate-500 mb-1.5';
  const step = (n: number, title: string) => (
    <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
      <span className="w-5 h-5 rounded-full bg-slate-800 text-2xs grid place-items-center text-slate-300">{n}</span>
      {title}
    </div>
  );

  return (
    <div className="mt-1 rounded-lg border border-slate-800 bg-slate-950/60 p-3 space-y-4">
      {error && (
        <Notice tone="error" onDismiss={() => setError(null)}>
          {error}
        </Notice>
      )}

      {/* 1 · Where */}
      <section className="space-y-2">
        {step(1, 'Where')}
        <div className="flex flex-wrap gap-1.5">
          {hasImportTable && (
            <button type="button" className={pill(mode === 'same')} onClick={() => setMode('same')} disabled={saving}>
              {mode === 'same' && <Check className="w-3 h-3" />} Mapped table · {importSettings.tableName ?? 'import table'}
            </button>
          )}
          <button type="button" className={pill(mode === 'other')} onClick={() => setMode('other')} disabled={saving}>
            {mode === 'other' && <Check className="w-3 h-3" />} Another table
          </button>
        </div>
        {mode === 'other' && (
          <div className="grid gap-2 sm:grid-cols-2">
            <div>
              <label className={label} htmlFor={`push-base-${c.id}`}>
                Base
              </label>
              <Select
                id={`push-base-${c.id}`}
                value={baseId}
                disabled={!bases || saving}
                onChange={(e) => {
                  setBaseId(e.target.value);
                  setTableId('');
                }}
              >
                <option value="">{bases ? 'Choose a base…' : 'Loading…'}</option>
                {bases?.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <label className={label} htmlFor={`push-table-${c.id}`}>
                Table
              </label>
              <div className="flex gap-2">
                <Select id={`push-table-${c.id}`} value={tableId} disabled={!baseId || !tables || saving} onChange={(e) => setTableId(e.target.value)}>
                  <option value="">{!baseId ? 'Choose a base first' : tables ? 'Choose a table…' : 'Loading…'}</option>
                  {tables?.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </Select>
                <Button
                  variant="outline"
                  size="sm"
                  icon={<RefreshCw />}
                  onClick={() => setReload((r) => r + 1)}
                  disabled={!baseId || saving}
                  aria-label="Refresh tables"
                  title="Refresh tables"
                />
              </div>
            </div>
          </div>
        )}
      </section>

      {/* 2 · Which leads */}
      <section className="space-y-2">
        {step(2, 'Which leads')}
        <div className="flex flex-wrap gap-1.5">
          <button type="button" className={pill(allSources)} onClick={() => setAllSources(true)} disabled={saving}>
            {allSources && <Check className="w-3 h-3" />} All sources · {totalLeads}
          </button>
          <button type="button" className={pill(!allSources)} onClick={() => setAllSources(false)} disabled={saving}>
            {!allSources && <Check className="w-3 h-3" />} Pick sources
          </button>
        </div>
        {!allSources && (
          <div className="flex flex-wrap gap-1.5">
            {state.sources.length === 0 && <span className="text-2xs text-slate-500">No lead sources yet.</span>}
            {state.sources.map((s) => (
              <button
                key={s.id}
                type="button"
                className={pill(sourceIds.has(s.id))}
                disabled={saving}
                onClick={() =>
                  setSourceIds((prev) => {
                    const next = new Set(prev);
                    if (next.has(s.id)) next.delete(s.id);
                    else next.add(s.id);
                    return next;
                  })
                }
              >
                {sourceIds.has(s.id) && <Check className="w-3 h-3" />} {s.name} <span className="text-slate-500">{s.leads}</span>
              </button>
            ))}
          </div>
        )}
        <label className="flex items-center gap-2 text-2xs text-slate-300 cursor-pointer w-fit">
          <input type="checkbox" checked={includeExisting} onChange={(e) => setIncludeExisting(e.target.checked)} disabled={saving} />
          Also send existing leads{pickedLeads !== null ? ` (${pickedLeads})` : ` (${totalLeads})`}
        </label>
      </section>

      {/* 3 · Fields */}
      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          {step(3, 'Fields')}
          {pushable.length > 0 && (
            <span className="text-2xs text-slate-500">
              {chosen.length} picked{toCreate.length ? ` · ${toCreate.length} new column${toCreate.length === 1 ? '' : 's'}` : ''}
            </span>
          )}
        </div>
        {!effectiveTable ? (
          <p className="text-2xs text-slate-500">Choose a table first.</p>
        ) : !detail ? (
          <p className="text-2xs text-slate-500">Loading columns…</p>
        ) : (
          <div className="rounded-lg border border-slate-800 divide-y divide-slate-800/80 max-h-80 overflow-y-auto custom-scrollbar">
            {pushable.map((p) => {
              const value = columns[p.key] ?? '';
              const on = Boolean(value);
              return (
                <div key={p.key} className="grid grid-cols-[auto_minmax(0,8.5rem)_auto_minmax(0,1fr)] items-center gap-2 px-3 py-1.5">
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={saving}
                    aria-label={`Send ${p.label}`}
                    onChange={(e) => setColumns((m) => ({ ...m, [p.key]: e.target.checked ? (p.suggested ?? NEW) : '' }))}
                  />
                  <span className={`text-xs truncate ${on ? 'text-slate-200' : 'text-slate-500'}`}>{p.label}</span>
                  <ArrowRight className={`w-3 h-3 ${on ? 'text-slate-500' : 'text-slate-700'}`} aria-hidden />
                  <Select
                    value={value}
                    disabled={saving || !on}
                    aria-label={`Airtable column for ${p.label}`}
                    onChange={(e) => setColumns((m) => ({ ...m, [p.key]: e.target.value }))}
                  >
                    {!on && <option value="">—</option>}
                    {p.columns.map((id) => (
                      <option key={id} value={id}>
                        {columnName(id)}
                      </option>
                    ))}
                    <option value={NEW}>＋ New “{p.label}” ({p.typeLabel})</option>
                  </Select>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <span className={`text-2xs ${problem ? 'text-amber-300' : 'text-slate-500'}`}>
          {problem ?? 'One way: EstatePulse → Airtable. Rows update when the lead changes.'}
        </span>
        <div className="flex gap-2">
          <Button variant="ghost" size="sm" onClick={onCancel} disabled={saving}>
            Cancel
          </Button>
          <Button size="sm" icon={<Send />} onClick={() => void save()} disabled={Boolean(problem) || saving} loading={saving}>
            {state.enabled ? 'Save' : 'Start sending'}
          </Button>
        </div>
      </div>
    </div>
  );
};
