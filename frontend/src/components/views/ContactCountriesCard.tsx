import React, { useEffect, useId, useMemo, useState } from 'react';
import { errorText } from '../../lib/api';
import { Globe2, Loader2, X } from 'lucide-react';
import { toast } from 'react-toastify';
import { useAuth } from '../../context/AuthContext';
import { getOrgSettings, updateOrgSettings } from '../../utils/orgSettingsApi';
import { PHONE_COUNTRIES, countryLabel } from '../../utils/phoneCountries';
import { RichSelect, type RichOption } from '../integrations/RichSelect';
import { Button } from '../common/Button';

const same = (a: string[], b: string[]) => a.length === b.length && a.every((c) => b.includes(c));

/** The server takes at most this many (MAX_CONTACT_COUNTRIES). */
const MAX_COUNTRIES = 50;

type Mode = 'all' | 'chosen';

/**
 * The countries whose numbers the AI calls and texts. An office starts with
 * every country (an empty list on the server): its own Telnyx account already
 * decides which countries it can reach. An office that wants a tighter lock
 * picks its countries here, and the server then refuses any other number
 * before dialing or sending. A premium-rate number is never contacted either way.
 */
export const ContactCountriesCard: React.FC = () => {
  const { can } = useAuth();
  const editable = can('organization.edit');
  const [saved, setSaved] = useState<string[]>([]);
  const [mode, setMode] = useState<Mode>('all');
  // Kept while "All countries" is chosen, so a look at the other choice does not lose the list.
  const [countries, setCountries] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const groupId = useId();
  const addLabelId = useId();
  const addId = useId();

  const show = (list: string[]) => {
    setSaved(list);
    setCountries(list);
    setMode(list.length ? 'chosen' : 'all');
  };

  useEffect(() => {
    getOrgSettings()
      .then((s) => show(s.contactCountries))
      .catch((e) => setError(e?.message || 'Couldn’t load the countries the AI contacts.'))
      .finally(() => setLoading(false));
  }, []);

  const choices = useMemo<RichOption[]>(
    () => PHONE_COUNTRIES.filter((c) => !countries.includes(c.code)).map((c) => ({ value: c.code, label: c.label })),
    [countries],
  );
  // What Save would send: nothing for every country.
  const next = mode === 'all' ? [] : countries;
  const changed = !same(next, saved);
  const noneChosen = mode === 'chosen' && countries.length === 0;
  const full = countries.length >= MAX_COUNTRIES;

  const save = async () => {
    setSaving(true);
    try {
      show((await updateOrgSettings({ contactCountries: next })).contactCountries);
      toast.success(next.length ? 'Countries saved.' : 'Saved. The AI contacts every country.');
    } catch (e: any) {
      toast.error(errorText(e, 'Couldn’t save the countries.'));
    } finally {
      setSaving(false);
    }
  };

  const option = (value: Mode, title: string, note: string) => (
    <label
      className={`flex items-start gap-2.5 rounded-xl border px-3 py-2.5 transition-colors ${
        mode === value ? 'border-emerald-600/60 bg-emerald-500/5' : 'border-slate-800 bg-slate-950/60'
      } ${editable ? 'cursor-pointer' : 'opacity-80'}`}
    >
      <input
        type="radio"
        name={groupId}
        value={value}
        checked={mode === value}
        disabled={!editable}
        onChange={() => setMode(value)}
        className="mt-0.5 w-4 h-4 accent-emerald-500 cursor-pointer disabled:cursor-default"
      />
      <span className="min-w-0">
        <span className="block text-xs font-semibold text-white">{title}</span>
        <span className="block text-2xs text-slate-400 leading-relaxed">{note}</span>
      </span>
    </label>
  );

  return (
    <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 space-y-4 shadow-xl">
      <div>
        <h3 className="text-sm font-bold text-white flex items-center gap-2">
          <Globe2 className="w-4 h-4 text-emerald-400" />
          Countries the AI Contacts
        </h3>
        <p className="text-xs text-slate-400 mt-1">
          Which countries’ numbers the AI may call and text. Premium-rate numbers are never called or texted.
        </p>
      </div>
      {error && <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-800/40 rounded-lg px-3 py-2">{error}</div>}
      {loading ? (
        <div className="flex items-center gap-2 text-xs text-slate-500">
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          Loading…
        </div>
      ) : (
        !error && (
          <>
            <div role="radiogroup" aria-label="Countries the AI contacts" className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {option('all', 'All countries', 'The AI contacts a lead in any country your Telnyx account can reach.')}
              {option('chosen', 'Only the countries I choose', 'A lead with a number anywhere else is not contacted, and their timeline says why.')}
            </div>

            {mode === 'chosen' && (
              <div className="space-y-3">
                {countries.length > 0 && (
                  <ul className="flex flex-wrap gap-2" aria-label="Chosen countries">
                    {countries.map((code) => (
                      <li key={code} className="flex items-center gap-1.5 bg-slate-950 border border-slate-800 rounded-full pl-3 pr-1.5 py-1 text-xs text-slate-200">
                        {countryLabel(code)}
                        {editable && (
                          <button
                            type="button"
                            onClick={() => setCountries(countries.filter((c) => c !== code))}
                            aria-label={`Remove ${countryLabel(code)}`}
                            title={`Remove ${countryLabel(code)}`}
                            className="w-5 h-5 rounded-full flex items-center justify-center text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {editable && (
                  <div className="space-y-1 text-xs">
                    <span id={addLabelId} className="block text-slate-300 font-semibold">
                      Add a country
                    </span>
                    {/* The app's own list, not the browser's: it has a search box, a fixed height, and scrolls inside itself. */}
                    <RichSelect
                      id={addId}
                      labelledBy={addLabelId}
                      options={choices}
                      value=""
                      onChange={(code) => code && setCountries([...countries, code])}
                      placeholder={full ? `${MAX_COUNTRIES} countries is the most` : 'Choose a country…'}
                      searchPlaceholder="Search a country or +code"
                      emptyText="No country matches."
                      disabled={full}
                      shape="h-9 rounded-lg"
                      size="sm"
                      className="w-full sm:w-72"
                    />
                    {noneChosen && <p className="text-2xs text-amber-300">Add at least one country, or choose All countries.</p>}
                  </div>
                )}
              </div>
            )}

            <p className="text-2xs text-slate-500">
              Telnyx must allow a country too: add it to the outbound voice profile and the messaging profile in your Telnyx
              portal. Calls and texts abroad cost more on your Telnyx account.
            </p>
            {editable && (
              <Button size="sm" onClick={() => void save()} disabled={!changed || noneChosen} loading={saving}>
                Save countries
              </Button>
            )}
          </>
        )
      )}
    </div>
  );
};
