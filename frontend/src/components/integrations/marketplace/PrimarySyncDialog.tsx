import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeftRight, ArrowRight, Check } from 'lucide-react';
import { toast } from 'react-toastify';
import { messageFor } from '../../../lib/api';
import { primarySyncApi, type PrimaryOption, type PrimarySyncView } from '../../../utils/integrationsApi';
import { Button } from '../../common/Button';
import { Select } from '../../common/Select';
import { SheetError, SheetModal } from '../../common/SheetModal';
import { Notice } from '../../calendar/shared/ui';
import { Switch } from '../../views/VoicemailCard';

/** Where the leads go in each app, and what of the office's own data is left alone, in the words the owner reads before agreeing. */
const PLACE: Record<string, { where: string; untouched: string }> = {
  hubspot: {
    where: 'Each lead becomes a contact in the list “RealtyVA Leads”, with “RealtyVA …” fields.',
    untouched: 'Existing contacts are matched by email; their own name, email and phone are never changed.',
  },
  'follow-up-boss': {
    where: 'Each lead becomes a person tagged “RealtyVA”, with “RealtyVA …” custom fields.',
    untouched: 'Existing people are matched by email or phone; their own name, email and phone are never changed.',
  },
  airtable: {
    where: 'A new “RealtyVA Leads” table is added to the base you choose, one row per lead.',
    untouched: 'Your other tables are not touched.',
  },
};

type Account = { providerName: string; accountName: string | null; accountEmail: string | null };

const accountLabel = (c: Account) => (c.accountName || c.accountEmail ? `${c.providerName} · ${c.accountName ?? c.accountEmail}` : c.providerName);

/** The exact account the data goes to, name and email, for the consent line. */
const accountFull = (c: Account) => {
  const parts = [c.accountName, c.accountEmail !== c.accountName ? c.accountEmail : null].filter(Boolean);
  return parts.length ? `${c.providerName} (${parts.join(' · ')})` : c.providerName;
};

const sectionTitle = 'text-2xs font-semibold uppercase tracking-wide text-slate-500';

/**
 * Choose, switch or change the primary sync app: the one connected account
 * that keeps an up-to-date copy of the organization's approved leads.
 *
 * mode 'connect' opens right after an account was connected and first asks
 * whether to use it at all; the switch starts on when the organization has
 * no primary app yet and off when it has one.
 */
export const PrimarySyncDialog: React.FC<{
  view: PrimarySyncView;
  connectionId: string | null;
  mode: 'change' | 'connect';
  onClose: () => void;
  onSaved: (view: PrimarySyncView) => void;
}> = ({ view, connectionId, mode, onClose, onSaved }) => {
  const current = view.primary;
  const [selectedId, setSelectedId] = useState<string | null>(
    connectionId ?? current?.connectionId ?? view.candidates[0]?.connectionId ?? null,
  );
  const [use, setUse] = useState(mode === 'change' || !current);
  const selected = view.candidates.find((c) => c.connectionId === selectedId) ?? null;
  const isCurrent = Boolean(current && selected && current.connectionId === selected.connectionId);

  const [options, setOptions] = useState<PrimaryOption[] | null>(null);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [optionId, setOptionId] = useState('');
  const keysFor = (id: string | null) => new Set(current && current.connectionId === id ? current.keys : view.fields.map((f) => f.key));
  const [keys, setKeys] = useState<Set<string>>(() => keysFor(selectedId));
  const [agreed, setAgreed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const needsBase = selected?.needs === 'base';
  const showPicker = use && mode === 'change' && view.candidates.length > 1;

  // A new account starts from every field; the current one from what it syncs now.
  const pick = (id: string) => {
    setSelectedId(id);
    setKeys(keysFor(id));
    setAgreed(false);
    setError(null);
  };

  const optionsFor = needsBase && use ? selectedId : null;
  useEffect(() => {
    setOptions(null);
    setOptionsError(null);
    setOptionId('');
    if (!optionsFor) return;
    let live = true;
    primarySyncApi.options(optionsFor).then(
      (list) => live && setOptions(list),
      (e) => live && setOptionsError(messageFor(e)),
    );
    return () => {
      live = false;
    };
  }, [optionsFor]);

  const toggleKey = (key: string) =>
    setKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const chosenOption = options?.find((o) => o.id === optionId) ?? null;
  // The current Airtable table may stay in its base; anyone else must pick one.
  const baseOk = !needsBase || (optionId ? Boolean(chosenOption && !chosenOption.disabledReason) : isCurrent);
  // Sharing with this account was agreed to when it was turned on, so its settings are not a new
  // consent: no checkbox again, and Save only once a field or the base was really changed.
  const was = new Set<string>(current?.keys ?? []);
  const changed = !isCurrent || Boolean(optionId) || view.fields.some((f) => !f.required && keys.has(f.key) !== was.has(f.key));
  const canSave = Boolean(selected) && use && baseOk && (isCurrent ? changed : agreed) && !saving;
  const switching = Boolean(current && selected && !isCurrent);
  const fieldCount = useMemo(() => view.fields.filter((f) => f.required || keys.has(f.key)).length, [view.fields, keys]);
  const groups = useMemo(
    () => [
      { id: 'both', title: 'Updated both ways', icon: ArrowLeftRight, fields: view.fields.filter((f) => f.direction === 'both') },
      { id: 'out', title: 'Sent from RealtyVA only', icon: ArrowRight, fields: view.fields.filter((f) => f.direction !== 'both') },
    ],
    [view.fields],
  );

  const save = async () => {
    if (!selected) return;
    setSaving(true);
    setError(null);
    try {
      const next = await primarySyncApi.choose({
        connectionId: selected.connectionId,
        optionId: optionId || null,
        keys: view.fields.filter((f) => f.required || keys.has(f.key)).map((f) => f.key),
        confirm: true,
      });
      toast.success(
        isCurrent ? 'Primary sync settings saved.' : `Primary sync is on. Your approved leads are being sent to ${selected.providerName}.`,
      );
      onSaved(next);
    } catch (e) {
      setError(messageFor(e));
      setSaving(false);
    }
  };

  const name = selected?.providerName ?? 'this app';
  const title = mode === 'connect' ? `Sync your leads to ${name}?` : isCurrent ? 'Primary sync settings' : current ? 'Change primary sync' : 'Set up primary sync';
  const place = selected ? PLACE[selected.provider] : undefined;
  const leads = `${view.eligibleLeads} approved ${view.eligibleLeads === 1 ? 'lead' : 'leads'}`;

  return (
    <SheetModal
      title={title}
      subtitle={isCurrent && mode === 'change' ? `Choose which lead details are copied to ${name}.` : 'One app keeps a live copy of your approved leads.'}
      onClose={onClose}
    >
      {view.candidates.length === 0 ? (
        <Notice tone="info">Connect Airtable, HubSpot or Follow Up Boss first, then come back here to choose it.</Notice>
      ) : (
        <div className="space-y-5">
          {mode === 'connect' && (
            <div className="rounded-xl border border-slate-800 bg-slate-950/40 p-3 space-y-2">
              <Switch id="use-as-primary" on={use} onChange={setUse} label={`Use ${name} for primary sync`} />
              <p className="text-2xs text-slate-400 leading-relaxed">
                RealtyVA will add your approved leads to this account and keep them up to date. Nothing already in {name} is deleted.
              </p>
              {current && (
                <p className="text-2xs text-slate-400 leading-relaxed">
                  Your leads are synced to <span className="text-slate-200">{accountLabel(current)}</span> right now. Leave this off to keep it that way: this
                  account will then only import leads.
                </p>
              )}
            </div>
          )}

          {showPicker && (
            <div className="space-y-1.5">
              <label htmlFor="primary-app" className={sectionTitle}>
                Primary app
              </label>
              <Select id="primary-app" value={selectedId ?? ''} disabled={saving} onChange={(e) => pick(e.target.value)} className="w-full">
                {view.candidates.map((c) => (
                  <option key={c.connectionId} value={c.connectionId}>
                    {accountLabel(c)}
                    {current?.connectionId === c.connectionId ? ' (in use)' : ''}
                  </option>
                ))}
              </Select>
            </div>
          )}

          {use && selected && (
            <>
              {!showPicker && mode === 'change' && (
                <p className="text-xs text-slate-400">
                  Syncing to <span className="text-slate-200 font-medium">{accountFull(selected)}</span>
                </p>
              )}

              <section className={isCurrent ? 'hidden' : undefined}>
                <h4 className={`${sectionTitle} mb-2`}>What happens</h4>
                <ul className="space-y-1.5">
                  {[
                    place?.where ?? `Approved leads are copied to ${selected.providerName} and kept up to date.`,
                    `Contact edits made in ${selected.providerName} come back to RealtyVA.`,
                    place?.untouched,
                  ]
                    .filter((line): line is string => Boolean(line))
                    .map((line) => (
                      <li key={line} className="flex items-start gap-2 text-xs text-slate-300 leading-relaxed">
                        <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                        {line}
                      </li>
                    ))}
                </ul>
              </section>

              {!isCurrent && (
                <Notice tone="info">
                  <span className="font-semibold text-slate-200">Before you start: </span>
                  {selected.requirement}
                </Notice>
              )}

              {needsBase && (
                <div className="space-y-1.5">
                  <label htmlFor="primary-base" className={sectionTitle}>
                    Base for your leads
                  </label>
                  {optionsError ? (
                    <SheetError message={optionsError} />
                  ) : (
                    <Select id="primary-base" value={optionId} disabled={!options || saving} onChange={(e) => setOptionId(e.target.value)} className="w-full">
                      <option value="">{!options ? 'Loading bases…' : isCurrent ? `Keep the current table (${current?.summary})` : 'Choose a base'}</option>
                      {(options ?? []).map((o) => (
                        <option key={o.id} value={o.id} disabled={Boolean(o.disabledReason)}>
                          {o.disabledReason ? `${o.name} — ${o.disabledReason}` : o.name}
                        </option>
                      ))}
                    </Select>
                  )}
                </div>
              )}

              <details open={isCurrent || undefined} className="group rounded-xl border border-slate-800 bg-slate-950/40 px-3 py-2.5">
                <summary className="flex items-center justify-between gap-2 cursor-pointer select-none text-xs font-semibold text-slate-200">
                  Fields to sync
                  <span className="text-2xs font-normal text-slate-400">
                    {fieldCount} of {view.fields.length} on · <span className="text-brand-300 group-open:hidden">Change</span>
                    <span className="text-brand-300 hidden group-open:inline">Hide</span>
                  </span>
                </summary>
                <div className="mt-3 space-y-3">
                  {groups.map((g) => (
                    <div key={g.id}>
                      <div className="flex items-center gap-1.5 text-2xs font-semibold text-slate-400 mb-1.5">
                        <g.icon className="w-3 h-3" /> {g.title}
                      </div>
                      <ul className="grid gap-1 sm:grid-cols-2">
                        {g.fields.map((f) => (
                          <li key={f.key}>
                            <label
                              className={`flex items-center gap-2 text-2xs ${f.required ? 'text-slate-500' : 'text-slate-300 cursor-pointer'}`}
                              title={f.required ? 'Always synced' : undefined}
                            >
                              <input type="checkbox" checked={f.required || keys.has(f.key)} disabled={f.required || saving} onChange={() => toggleKey(f.key)} />
                              <span className="truncate">{f.label}</span>
                            </label>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                  <p className="text-2xs text-slate-500 leading-relaxed">
                    Greyed-out fields are always synced. If a field is changed in both places at the same time, the RealtyVA value is kept.
                  </p>
                </div>
              </details>

              {switching && current ? (
                <Notice tone="warning">
                  {accountLabel(current)} stops getting updates. Nothing there is deleted, and it keeps importing leads.
                </Notice>
              ) : null}

              <div className="rounded-xl border border-brand-500/25 bg-brand-500/5 px-3 py-2.5 text-xs text-slate-300 leading-relaxed">
                {isCurrent ? (
                  changed ? 'Your changes apply to every synced lead within a few minutes.' : 'Nothing changed yet. Tick or untick a field to save.'
                ) : (
                  <>
                    <span className="font-semibold text-white">{leads}</span> will be sent now. Leads waiting for approval follow once approved (use
                    “Approve &amp; sync” on the card).
                  </>
                )}
              </div>

              {!isCurrent && (
              <label className="flex items-start gap-2.5 rounded-xl border border-slate-800 p-3 cursor-pointer hover:border-slate-700">
                <input type="checkbox" className="mt-0.5" checked={agreed} disabled={saving} onChange={(e) => setAgreed(e.target.checked)} />
                <span className="space-y-0.5">
                  <span className="block text-xs text-slate-200">
                    I confirm that our organization’s lead data will be shared with {accountFull(selected)}.
                  </span>
                  <span className="block text-2xs text-slate-500">You can turn primary sync off at any time. Leads already sent stay in {selected.providerName}.</span>
                </span>
              </label>
              )}
            </>
          )}

          {error && <SheetError message={error} />}

          <div className="flex justify-end gap-2 pt-1">
            {mode === 'connect' && !use ? (
              <Button onClick={onClose}>Done</Button>
            ) : (
              <>
                <Button variant="ghost" onClick={onClose} disabled={saving}>
                  {mode === 'connect' ? 'Not now' : 'Cancel'}
                </Button>
                <Button onClick={() => void save()} disabled={!canSave} loading={saving}>
                  {isCurrent ? 'Save changes' : switching ? `Switch to ${name}` : 'Start syncing'}
                </Button>
              </>
            )}
          </div>
        </div>
      )}
    </SheetModal>
  );
};
