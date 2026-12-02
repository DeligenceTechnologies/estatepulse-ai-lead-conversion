import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowRight, Check, ChevronDown, Plus, RefreshCw, Save, Send, Sparkles, Table2, X } from 'lucide-react';
import { toast } from 'react-toastify';
import { messageFor } from '../../../lib/api';
import { integrationsApi, type IntegrationConnection, type SetupResource } from '../../../utils/integrationsApi';
import { Button } from '../../common/Button';
import { Select } from '../../common/Select';
import { Notice } from '../../calendar/shared/ui';

/** Lead fields an Airtable column can fill, in the order the form shows them. Mirrors airtable.mapping.ts. */
const LEAD_FIELDS: { key: string; label: string; hint: string }[] = [
  { key: 'fullName', label: 'Full name', hint: 'Split into first and last name' },
  { key: 'firstName', label: 'First name', hint: 'Use instead of a full-name column' },
  { key: 'lastName', label: 'Last name', hint: 'Use instead of a full-name column' },
  { key: 'email', label: 'Email', hint: 'Email or phone is required' },
  { key: 'phone', label: 'Phone', hint: 'Email or phone is required. Include the country code, e.g. +91' },
  { key: 'location', label: 'Location', hint: 'City, area or address' },
  { key: 'timeline', label: 'Timeline', hint: 'When they want to buy or move' },
  { key: 'minBudget', label: 'Budget (min)', hint: 'A number column works best' },
  { key: 'maxBudget', label: 'Budget (max)', hint: 'A number column works best' },
  { key: 'bedrooms', label: 'Bedrooms', hint: 'A number column works best' },
  { key: 'motivation', label: 'Notes', hint: 'Notes, message or requirements' },
];
const NAME_KEYS = ['fullName', 'firstName', 'lastName'];
/** The select value that means "add a new column for this field". */
const ADD = '__add__';
const NUMERIC_KEYS = ['minBudget', 'maxBudget', 'bedrooms'];

/** What the "add a column" form asks for. */
interface NewColumnDraft {
  key: string;
  name: string;
  type: string;
  defaultValue: string;
  currencySymbol: string;
}

/** Why a draft cannot be sent yet, or null. Mirrors the server's checks so mistakes show before the request. */
function draftProblem(d: NewColumnDraft): string | null {
  if (!d.name.trim()) return 'Give the column a name.';
  const value = d.defaultValue.trim();
  // Like the server: "₹50,000" reads as 50000, but there must be a digit.
  if (value && NUMERIC_KEYS.includes(d.key) && !(/\d/.test(value) && Number.isFinite(Number(value.replace(/[^\d.-]/g, ''))))) {
    return 'The default value must be a number.';
  }
  if (value && d.key === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return 'The default value must be an email address.';
  if (d.type === 'currency' && !d.currencySymbol.trim()) return 'Enter the currency symbol.';
  return null;
}

interface TableDetail {
  fields: { id: string; name: string; type: string }[];
  suggestedFieldMap: Record<string, string>;
  compatibility: Record<string, string[]>;
  /** Columns EstatePulse can also write to; the others are read only (formula, lookup…). */
  writable?: Record<string, string[]>;
  /** Per lead field: the default name of a new column and the Airtable types it may have (first = default). */
  newColumns?: Record<string, { name: string; types: { type: string; label: string }[] }>;
  /** After adding columns: lead field -> the new column's id. */
  createdFieldMap?: Record<string, string>;
  /** Extra lead fields EstatePulse can send one way. */
  exportable?: { key: string; label: string; typeLabel: string }[];
  /** After sending fields: export key -> column id. */
  exportColumns?: Record<string, string>;
}

const tableDetail = (t: SetupResource | undefined): TableDetail | null => (t?.detail as TableDetail | undefined) ?? null;

/** Lead fields with no column, for "Add missing columns". One name column is enough. */
function missingFields(fieldMap: Record<string, string>): string[] {
  const hasName = NAME_KEYS.some((k) => fieldMap[k]);
  return LEAD_FIELDS.map((f) => f.key).filter((k) => !fieldMap[k] && (NAME_KEYS.includes(k) ? !hasName && k === 'fullName' : true));
}

/**
 * Airtable's setup: choose a base and table, check the field mapping, save.
 * A lead field with no column can get one: EstatePulse adds it to the Airtable
 * table and fills it from the leads. Every choice is re-validated by the server
 * against Airtable before it is stored, so nothing here is trusted.
 */
export const AirtableSetup: React.FC<{
  connection: IntegrationConnection;
  onSaved: (connection: IntegrationConnection) => void;
  onCancel: () => void;
}> = ({ connection, onSaved, onCancel }) => {
  const saved = connection.settings as {
    baseId?: string;
    tableId?: string;
    fieldMap?: Record<string, string>;
    createdColumns?: string[];
    exportColumns?: { tableId?: string; columns?: Record<string, string> };
  };
  const savedExports = (id: string) => (saved.exportColumns?.tableId === id ? (saved.exportColumns.columns ?? {}) : {});
  const [bases, setBases] = useState<SetupResource[] | null>(null);
  const [tables, setTables] = useState<SetupResource[] | null>(null);
  const [baseId, setBaseId] = useState(saved.baseId ?? '');
  const [tableId, setTableId] = useState(saved.tableId ?? '');
  const [fieldMap, setFieldMap] = useState<Record<string, string>>(saved.fieldMap ?? {});
  const [createdIds, setCreatedIds] = useState<Set<string>>(() => new Set(saved.createdColumns ?? []));
  /** Lead field whose "add a column" form is open, and the name typed there. */
  const [adding, setAdding] = useState<NewColumnDraft | null>(null);
  const [creating, setCreating] = useState(false);
  const [fillNew, setFillNew] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  /** Extra lead fields sent to this table (key -> column id), the ones ticked to send next, and whether the list is open. */
  const [exportCols, setExportCols] = useState<Record<string, string>>(() => savedExports(saved.tableId ?? ''));
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [moreOpen, setMoreOpen] = useState(false);

  const busy = saving || creating;
  const twoWayOn = Boolean(connection.twoWay?.enabled && !connection.twoWay.error);

  const loadBases = useCallback(async () => {
    setError(null);
    setBases(null);
    try {
      setBases(await integrationsApi.resources(connection.id, 'bases'));
    } catch (e) {
      setError(messageFor(e));
      setBases([]);
    }
  }, [connection.id]);

  useEffect(() => {
    void loadBases();
  }, [loadBases]);

  useEffect(() => {
    if (!baseId) {
      setTables(null);
      return;
    }
    let live = true;
    setTables(null);
    integrationsApi
      .resources(connection.id, 'tables', baseId)
      .then((t) => live && setTables(t))
      .catch((e) => {
        if (!live) return;
        setError(messageFor(e));
        setTables([]);
      });
    return () => {
      live = false;
    };
  }, [connection.id, baseId, reload]);

  const table = useMemo(() => tables?.find((t) => t.id === tableId), [tables, tableId]);
  const detail = tableDetail(table);

  // After a refresh, drop mappings to columns that were deleted in Airtable.
  useEffect(() => {
    if (!detail) return;
    const ids = new Set(detail.fields.map((f) => f.id));
    setFieldMap((m) => {
      const stale = Object.keys(m).filter((k) => !ids.has(m[k]));
      if (!stale.length) return m;
      const next = { ...m };
      for (const k of stale) delete next[k];
      return next;
    });
  }, [detail]);

  const chooseTable = (id: string) => {
    setTableId(id);
    setAdding(null);
    const next = tableDetail(tables?.find((t) => t.id === id));
    // Keep the saved mapping for the saved table; a new table starts from the server's suggestion.
    setFieldMap(id === saved.tableId && saved.fieldMap ? saved.fieldMap : (next?.suggestedFieldMap ?? {}));
    setExportCols(savedExports(id));
    setPicked(new Set());
  };

  const setColumn = (key: string, columnId: string) =>
    setFieldMap((m) => {
      const next = { ...m };
      if (columnId) next[key] = columnId;
      else delete next[key];
      return next;
    });

  const defaultName = (key: string) => detail?.newColumns?.[key]?.name ?? LEAD_FIELDS.find((f) => f.key === key)?.label ?? key;
  const typesFor = (key: string) => detail?.newColumns?.[key]?.types ?? [];
  const startAdding = (key: string) =>
    setAdding({ key, name: defaultName(key), type: typesFor(key)[0]?.type ?? '', defaultValue: '', currencySymbol: '$' });

  /** Adds columns to the Airtable table and maps each lead field to its new column. */
  const createColumns = async (columns: { target: string; name: string; type?: string; defaultValue?: string; currencySymbol?: string }[]) => {
    if (!columns.length) return;
    setCreating(true);
    setError(null);
    try {
      const updated = await integrationsApi.createResource(connection.id, 'columns', { baseId, tableId, columns });
      const created = tableDetail(updated)?.createdFieldMap ?? {};
      const before = new Set(detail?.fields.map((f) => f.id) ?? []);
      setTables((list) => list?.map((t) => (t.id === updated.id ? updated : t)) ?? [updated]);
      setFieldMap((m) => ({ ...m, ...created }));
      setCreatedIds((s) => new Set([...s, ...Object.values(created).filter((id) => !before.has(id))]));
      setAdding(null);
      const n = Object.keys(created).length;
      toast.success(n === 1 ? `Column "${columns[0].name}" is ready in Airtable.` : `${n} columns are ready in Airtable.`);
    } catch (e) {
      setError(messageFor(e));
      // Some columns may have been added before the failure: show the table as it is now.
      setReload((r) => r + 1);
    } finally {
      setCreating(false);
    }
  };

  /** One click: adds a column for each ticked lead field; every sync then keeps them current. */
  const sendFields = async () => {
    const keys = [...picked];
    if (!keys.length) return;
    setCreating(true);
    setError(null);
    try {
      const updated = await integrationsApi.createResource(connection.id, 'export_columns', { baseId, tableId, keys });
      setTables((list) => list?.map((t) => (t.id === updated.id ? updated : t)) ?? [updated]);
      setExportCols(tableDetail(updated)?.exportColumns ?? {});
      setPicked(new Set());
      toast.success(`${keys.length} field${keys.length === 1 ? '' : 's'} added to Airtable. ${saved.tableId === tableId ? 'Filling now.' : 'They fill after you save.'}`);
    } catch (e) {
      setError(messageFor(e));
      setReload((r) => r + 1);
    } finally {
      setCreating(false);
    }
  };

  const exportIds = new Set(Object.values(exportCols));
  const exportable = detail?.exportable ?? [];
  const sentCount = exportable.filter((d) => exportCols[d.key]).length;
  const stopped = Object.keys(savedExports(tableId)).filter((k) => !exportCols[k]).length;
  const missing = detail ? missingFields(fieldMap) : [];
  const mappedCount = LEAD_FIELDS.filter((f) => fieldMap[f.key]).length;
  const newMapped = Object.values(fieldMap).some((id) => createdIds.has(id) && !Object.values(saved.fieldMap ?? {}).includes(id));
  const hasContact = Boolean(fieldMap.email || fieldMap.phone);
  const canSave = Boolean(baseId && tableId && hasContact) && !busy && !adding;

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      let updated = await integrationsApi.updateSettings(connection.id, { baseId, tableId, fieldMap, exportColumns: exportCols });
      // New columns are filled by two-way sync: turn it on when the owner asked for that.
      if (newMapped && fillNew && !twoWayOn) updated = await integrationsApi.setWriteBack(connection.id, true);
      toast.success(
        newMapped
          ? 'Saved. Importing now; new columns fill in a few minutes.'
          : updated.latestRun
            ? 'Saved. Importing now.'
            : 'Saved.',
      );
      onSaved(updated);
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setSaving(false);
    }
  };

  const label = 'block text-2xs font-semibold uppercase tracking-wide text-slate-500 mb-1';
  const inputClass =
    'w-full min-w-0 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-brand-500 focus:outline-none disabled:opacity-60';

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-4 space-y-4">
      <div className="flex items-center gap-2 text-xs font-bold text-white">
        <Table2 className="w-4 h-4 text-slate-400" /> Airtable setup
      </div>

      {error && (
        <Notice tone="error" onDismiss={() => setError(null)}>
          {error}
        </Notice>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className={label} htmlFor={`base-${connection.id}`}>
            1 · Base
          </label>
          <Select
            id={`base-${connection.id}`}
            value={baseId}
            disabled={!bases || busy}
            onChange={(e) => {
              setBaseId(e.target.value);
              setTableId('');
              setFieldMap({});
              setExportCols({});
              setPicked(new Set());
              setAdding(null);
            }}
          >
            <option value="">{bases ? (bases.length ? 'Choose a base…' : 'No bases shared with this connection') : 'Loading bases…'}</option>
            {bases?.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <label className={label} htmlFor={`table-${connection.id}`}>
            2 · Table
          </label>
          <div className="flex gap-2">
            <Select
              id={`table-${connection.id}`}
              value={tableId}
              disabled={!baseId || !tables || busy}
              onChange={(e) => chooseTable(e.target.value)}
            >
              <option value="">{!baseId ? 'Choose a base first' : tables ? 'Choose a table…' : 'Loading tables…'}</option>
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
              disabled={!baseId || !tables || busy}
              title="Read the tables and columns again (after a change in Airtable)"
              aria-label="Refresh tables and columns"
            />
          </div>
        </div>
      </div>

      {bases && !bases.length && (
        <Notice tone="info">
          No base here? Click Reconnect and allow it in Airtable.
        </Notice>
      )}

      {detail && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-2xs">
              <span className="font-semibold uppercase tracking-wide text-slate-500">3 · Match columns</span>{' '}
              <span className="text-slate-500">
                {mappedCount}/{LEAD_FIELDS.length} matched · other columns are kept as custom fields
              </span>
            </div>
            {missing.length > 0 && (
              <Button
                variant="secondary"
                size="sm"
                icon={<Sparkles />}
                loading={creating && !adding && !picked.size}
                disabled={busy || Boolean(adding)}
                onClick={() => void createColumns(missing.map((k) => ({ target: k, name: defaultName(k) })))}
                title={`Adds ${missing.map(defaultName).join(', ')} to "${table?.name}"`}
              >
                Add {missing.length} missing
              </Button>
            )}
          </div>

          <div className="rounded-lg border border-slate-800 divide-y divide-slate-800/80">
            {LEAD_FIELDS.map((f) => {
              const options = detail.fields.filter((col) => detail.compatibility[f.key]?.includes(col.id) && !exportIds.has(col.id));
              const value = fieldMap[f.key] ?? '';
              const isNew = Boolean(value && createdIds.has(value));
              const readOnly = Boolean(value && detail.writable && !detail.writable[f.key]?.includes(value));
              const auto = Boolean(value && !isNew && detail.suggestedFieldMap[f.key] === value);
              const required = f.key === 'email' || f.key === 'phone';
              const open = adding?.key === f.key;
              return (
                <div key={f.key} className="px-3 py-2">
                  <div className="grid grid-cols-[minmax(0,9rem)_auto_minmax(0,1fr)] items-center gap-2">
                    <label htmlFor={`map-${connection.id}-${f.key}`} title={f.hint} className="text-xs text-slate-200 truncate">
                      {f.label}
                      {required && !hasContact && <span className="text-amber-400"> *</span>}
                    </label>
                    <ArrowRight className="w-3.5 h-3.5 text-slate-600" aria-hidden />
                    <div className="flex items-center gap-2 min-w-0">
                      <Select
                        id={`map-${connection.id}-${f.key}`}
                        value={open ? ADD : value}
                        disabled={busy}
                        onChange={(e) => {
                          if (e.target.value === ADD) startAdding(f.key);
                          else {
                            if (open) setAdding(null);
                            setColumn(f.key, e.target.value);
                          }
                        }}
                      >
                        <option value="">— Not matched —</option>
                        {options.map((col) => (
                          <option key={col.id} value={col.id}>
                            {col.name}
                          </option>
                        ))}
                        <option value={ADD}>＋ New column in Airtable…</option>
                      </Select>
                      {!open && value && (
                        <span
                          className={`shrink-0 rounded-full px-2 py-0.5 text-2xs font-semibold ${
                            isNew
                              ? 'bg-brand-500/15 text-brand-300'
                              : readOnly
                                ? 'bg-amber-500/10 text-amber-300'
                                : 'bg-emerald-500/10 text-emerald-300'
                          }`}
                          title={
                            isNew
                              ? 'Added by EstatePulse: fills from your leads'
                              : readOnly
                                ? 'A formula or lookup column: read into EstatePulse, never written back'
                                : 'Changes sync both ways when two-way sync is on'
                          }
                        >
                          {isNew ? 'New' : readOnly ? 'Read only' : auto ? 'Auto' : <Check className="w-3 h-3" />}
                        </span>
                      )}
                    </div>
                  </div>

                  {open && (
                    <form
                      className="mt-2 space-y-2 rounded-lg border border-slate-800 bg-slate-900/60 p-3"
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (draftProblem(adding)) return;
                        void createColumns([
                          {
                            target: f.key,
                            name: adding.name.trim(),
                            type: adding.type,
                            defaultValue: adding.defaultValue.trim(),
                            currencySymbol: adding.currencySymbol.trim(),
                          },
                        ]);
                      }}
                    >
                      <div className="text-2xs font-semibold text-slate-300">New Airtable column for {f.label}</div>
                      <div className="grid gap-2 sm:grid-cols-3">
                        <div>
                          <label className={label} htmlFor={`new-name-${connection.id}-${f.key}`}>
                            Column name
                          </label>
                          <input
                            id={`new-name-${connection.id}-${f.key}`}
                            autoFocus
                            value={adding.name}
                            maxLength={100}
                            disabled={creating}
                            onChange={(e) => setAdding({ ...adding, name: e.target.value })}
                            className={inputClass}
                            placeholder="e.g. Email"
                          />
                        </div>
                        <div>
                          <label className={label} htmlFor={`new-type-${connection.id}-${f.key}`}>
                            Column type
                          </label>
                          <Select
                            id={`new-type-${connection.id}-${f.key}`}
                            value={adding.type}
                            disabled={creating}
                            onChange={(e) => setAdding({ ...adding, type: e.target.value })}
                          >
                            {typesFor(f.key).map((t) => (
                              <option key={t.type} value={t.type}>
                                {t.label}
                              </option>
                            ))}
                          </Select>
                        </div>
                        <div>
                          <label className={label} htmlFor={`new-default-${connection.id}-${f.key}`}>
                            Default value <span className="normal-case tracking-normal text-slate-600">· optional</span>
                          </label>
                          <div className="flex gap-1.5">
                            {adding.type === 'currency' && (
                              <input
                                value={adding.currencySymbol}
                                maxLength={5}
                                disabled={creating}
                                onChange={(e) => setAdding({ ...adding, currencySymbol: e.target.value })}
                                aria-label="Currency symbol"
                                title="Currency symbol"
                                className={`${inputClass} w-14! flex-none text-center`}
                              />
                            )}
                            <input
                              id={`new-default-${connection.id}-${f.key}`}
                              value={adding.defaultValue}
                              maxLength={255}
                              inputMode={NUMERIC_KEYS.includes(f.key) ? 'decimal' : undefined}
                              disabled={creating}
                              onChange={(e) => setAdding({ ...adding, defaultValue: e.target.value })}
                              className={inputClass}
                              placeholder={NUMERIC_KEYS.includes(f.key) ? 'e.g. 0' : 'Leave empty for none'}
                            />
                          </div>
                        </div>
                      </div>
                      <div className="text-2xs text-slate-500">
                        Filled from each lead. Default is used when the lead has none.
                      </div>
                      {draftProblem(adding) && adding.name.trim() && <div className="text-2xs text-amber-300">{draftProblem(adding)}</div>}
                      <div className="flex justify-end gap-2">
                        <Button type="button" variant="ghost" size="sm" onClick={() => setAdding(null)} disabled={creating}>
                          Cancel
                        </Button>
                        <Button type="submit" size="sm" icon={<Plus />} loading={creating} disabled={Boolean(draftProblem(adding))}>
                          Add column to Airtable
                        </Button>
                      </div>
                    </form>
                  )}
                </div>
              );
            })}
          </div>

          {exportable.length > 0 && (
            <div className="rounded-lg border border-slate-800">
              <button
                type="button"
                onClick={() => setMoreOpen((o) => !o)}
                aria-expanded={moreOpen}
                className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left cursor-pointer"
              >
                <span className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                  <Send className="w-3.5 h-3.5 text-brand-400" /> More lead fields
                  <span className="text-2xs font-normal text-slate-500">
                    {sentCount ? `${sentCount} sent to Airtable` : 'status, score, AI summary…'}
                  </span>
                </span>
                <ChevronDown className={`w-4 h-4 text-slate-500 transition-transform ${moreOpen ? 'rotate-180' : ''}`} />
              </button>

              {moreOpen && (
                <div className="space-y-3 border-t border-slate-800 px-3 py-3">
                  <p className="text-2xs text-slate-500">
                    One way: EstatePulse → Airtable, updated on every sync.
                    {stopped > 0 && <span className="text-amber-300"> Save to stop sending {stopped}.</span>}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {exportable.map((d) => {
                      const sent = Boolean(exportCols[d.key]);
                      const on = picked.has(d.key);
                      if (sent) {
                        return (
                          <span
                            key={d.key}
                            className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 py-1 pl-2.5 pr-1 text-2xs font-medium text-emerald-300"
                            title={`${d.typeLabel} column · sent from EstatePulse`}
                          >
                            <Check className="w-3 h-3" /> {d.label}
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                setExportCols((m) => {
                                  const next = { ...m };
                                  delete next[d.key];
                                  return next;
                                })
                              }
                              aria-label={`Stop sending ${d.label}`}
                              title="Stop sending (the Airtable column stays)"
                              className="rounded-full p-0.5 hover:bg-emerald-500/20 cursor-pointer"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </span>
                        );
                      }
                      return (
                        <button
                          key={d.key}
                          type="button"
                          disabled={busy}
                          aria-pressed={on}
                          onClick={() =>
                            setPicked((p) => {
                              const next = new Set(p);
                              if (next.has(d.key)) next.delete(d.key);
                              else next.add(d.key);
                              return next;
                            })
                          }
                          title={`${d.typeLabel} column`}
                          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-2xs font-medium transition-colors cursor-pointer ${
                            on ? 'border-brand-500 bg-brand-500/15 text-brand-200' : 'border-slate-700 text-slate-400 hover:border-slate-500 hover:text-slate-200'
                          }`}
                        >
                          {on ? <Check className="w-3 h-3" /> : <Plus className="w-3 h-3" />} {d.label}
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    {exportable.some((d) => !exportCols[d.key]) && (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          setPicked((p) => (p.size ? new Set() : new Set(exportable.filter((d) => !exportCols[d.key]).map((d) => d.key))))
                        }
                      >
                        {picked.size ? 'Clear' : 'Select all'}
                      </Button>
                    )}
                    <Button size="sm" icon={<Send />} onClick={() => void sendFields()} disabled={!picked.size || busy} loading={creating && !adding && picked.size > 0}>
                      Send {picked.size || ''} to Airtable
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}

          {!hasContact && <Notice tone="warning">Match an Email or a Phone column so imported leads can be contacted.</Notice>}

          {newMapped && (
            <div className="space-y-2">
              <Notice tone="info">
                New columns fill from your leads a few minutes after saving.
              </Notice>
              {!twoWayOn && (
                <label className="flex items-start gap-2 rounded-lg border border-slate-800 bg-slate-900/50 px-3 py-2 text-xs text-slate-300 cursor-pointer">
                  <input type="checkbox" className="mt-0.5" checked={fillNew} onChange={(e) => setFillNew(e.target.checked)} disabled={busy} />
                  <span>
                    Keep them updated (turns on two-way sync)
                  </span>
                </label>
              )}
            </div>
          )}
        </div>
      )}

      <div className="flex items-center justify-end gap-2 pt-1">
        <Button variant="ghost" size="sm" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button size="sm" icon={<Save />} onClick={() => void save()} disabled={!canSave} loading={saving}>
          Save and import
        </Button>
      </div>
    </div>
  );
};
