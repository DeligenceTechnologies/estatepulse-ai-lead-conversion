import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowRight, Check, RefreshCw, Save, Table2 } from 'lucide-react';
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
  { key: 'phone', label: 'Phone', hint: 'Email or phone is required. Include the country code, e.g. +1' },
  { key: 'location', label: 'Location', hint: 'City, area or address' },
  { key: 'timeline', label: 'Timeline', hint: 'When they want to buy or move' },
  { key: 'minBudget', label: 'Budget (min)', hint: 'A number column works best' },
  { key: 'maxBudget', label: 'Budget (max)', hint: 'A number column works best' },
  { key: 'bedrooms', label: 'Bedrooms', hint: 'A number column works best' },
  { key: 'motivation', label: 'Notes', hint: 'Notes, message or requirements' },
];

interface TableDetail {
  fields: { id: string; name: string; type: string }[];
  suggestedFieldMap: Record<string, string>;
  compatibility: Record<string, string[]>;
  /** The table RealtyVA keeps its lead copy in (primary sync): not a source. */
  primaryTable?: boolean;
}

const tableDetail = (t: SetupResource | undefined): TableDetail | null => (t?.detail as TableDetail | undefined) ?? null;

/**
 * Airtable's setup: choose a base and table, check the field mapping, save.
 * The table is imported only; RealtyVA never writes to it (primary sync has
 * its own table). Every choice is re-validated by the server against Airtable
 * before it is stored, so nothing here is trusted.
 */
export const AirtableSetup: React.FC<{
  connection: IntegrationConnection;
  onSaved: (connection: IntegrationConnection) => void;
  onCancel: () => void;
}> = ({ connection, onSaved, onCancel }) => {
  const saved = connection.settings as { baseId?: string; tableId?: string; fieldMap?: Record<string, string> };
  const [bases, setBases] = useState<SetupResource[] | null>(null);
  const [tables, setTables] = useState<SetupResource[] | null>(null);
  const [baseId, setBaseId] = useState(saved.baseId ?? '');
  const [tableId, setTableId] = useState(saved.tableId ?? '');
  const [fieldMap, setFieldMap] = useState<Record<string, string>>(saved.fieldMap ?? {});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);

  const busy = saving;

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
    const next = tableDetail(tables?.find((t) => t.id === id));
    // Keep the saved mapping for the saved table; a new table starts from the server's suggestion.
    setFieldMap(id === saved.tableId && saved.fieldMap ? saved.fieldMap : (next?.suggestedFieldMap ?? {}));
  };

  const setColumn = (key: string, columnId: string) =>
    setFieldMap((m) => {
      const next = { ...m };
      if (columnId) next[key] = columnId;
      else delete next[key];
      return next;
    });

  const mappedCount = LEAD_FIELDS.filter((f) => fieldMap[f.key]).length;
  const hasContact = Boolean(fieldMap.email || fieldMap.phone);
  const canSave = Boolean(baseId && tableId && hasContact && !detail?.primaryTable) && !busy;

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const updated = await integrationsApi.updateSettings(connection.id, { baseId, tableId, fieldMap });
      toast.success(updated.latestRun ? 'Saved. Importing now. Nobody is called until you choose when, on this card.' : 'Saved.');
      onSaved(updated);
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setSaving(false);
    }
  };

  const label = 'block text-2xs font-semibold uppercase tracking-wide text-slate-500 mb-1';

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
                <option key={t.id} value={t.id} disabled={Boolean(tableDetail(t)?.primaryTable)}>
                  {t.name}
                  {tableDetail(t)?.primaryTable ? ' (used by primary sync)' : ''}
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
          No base here? Disconnect Airtable, connect it again, and allow that base on Airtable’s screen.
        </Notice>
      )}

      {detail && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-2xs">
              <span className="font-semibold uppercase tracking-wide text-slate-500">3 · Match columns</span>{' '}
              <span className="text-slate-500">
                {mappedCount}/{LEAD_FIELDS.length} matched · other columns are kept as custom fields · imported only, never written to
              </span>
            </div>
          </div>

          <div className="rounded-lg border border-slate-800 divide-y divide-slate-800/80">
            {LEAD_FIELDS.map((f) => {
              const options = detail.fields.filter((col) => detail.compatibility[f.key]?.includes(col.id));
              const value = fieldMap[f.key] ?? '';
              const auto = Boolean(value && detail.suggestedFieldMap[f.key] === value);
              const required = f.key === 'email' || f.key === 'phone';
              return (
                <div key={f.key} className="px-3 py-2">
                  <div className="grid grid-cols-[minmax(0,9rem)_auto_minmax(0,1fr)] items-center gap-2">
                    <label htmlFor={`map-${connection.id}-${f.key}`} title={f.hint} className="text-xs text-slate-200 truncate">
                      {f.label}
                      {required && !hasContact && <span className="text-amber-400"> *</span>}
                    </label>
                    <ArrowRight className="w-3.5 h-3.5 text-slate-600" aria-hidden />
                    <div className="flex items-center gap-2 min-w-0">
                      <Select id={`map-${connection.id}-${f.key}`} value={value} disabled={busy} onChange={(e) => setColumn(f.key, e.target.value)}>
                        <option value="">— Not matched —</option>
                        {options.map((col) => (
                          <option key={col.id} value={col.id}>
                            {col.name}
                          </option>
                        ))}
                      </Select>
                      {value && (
                        <span className="shrink-0 rounded-full px-2 py-0.5 text-2xs font-semibold bg-emerald-500/10 text-emerald-300" title="Imported into the lead">
                          {auto ? 'Auto' : <Check className="w-3 h-3" />}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {!hasContact && <Notice tone="warning">Match an Email or a Phone column so imported leads can be contacted.</Notice>}

          {detail.primaryTable && (
            <Notice tone="warning">This is the table RealtyVA keeps your lead copy in (primary sync). Choose the table your leads come from.</Notice>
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
