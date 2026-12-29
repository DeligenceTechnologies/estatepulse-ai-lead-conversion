import React, { useEffect, useMemo, useState } from 'react';
import { errorText } from '../../lib/api';
import { Globe2, Loader2, X } from 'lucide-react';
import { toast } from 'react-toastify';
import { useAuth } from '../../context/AuthContext';
import { getOrgSettings, updateOrgSettings } from '../../utils/orgSettingsApi';
import { PHONE_COUNTRIES, countryLabel } from '../../utils/phoneCountries';
import { Button } from '../common/Button';

const select =
  'bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-600 disabled:opacity-40';

const same = (a: string[], b: string[]) => a.length === b.length && a.every((c) => b.includes(c));

/**
 * The countries whose numbers the AI calls and texts. The server refuses any
 * other number before dialing or sending, and never contacts a premium-rate
 * one: a form or webhook can hand us any number, and calls and texts go out on
 * the office's own Telnyx account.
 */
export const ContactCountriesCard: React.FC = () => {
  const { can } = useAuth();
  const editable = can('organization.edit');
  const [saved, setSaved] = useState<string[]>([]);
  const [countries, setCountries] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getOrgSettings()
      .then((s) => {
        setSaved(s.contactCountries);
        setCountries(s.contactCountries);
      })
      .catch((e) => setError(e?.message || 'Couldn’t load the countries the AI contacts.'))
      .finally(() => setLoading(false));
  }, []);

  const choices = useMemo(() => PHONE_COUNTRIES.filter((c) => !countries.includes(c.code)), [countries]);
  const changed = !same(countries, saved);

  const save = async () => {
    setSaving(true);
    try {
      const next = (await updateOrgSettings({ contactCountries: countries })).contactCountries;
      setSaved(next);
      setCountries(next);
      toast.success('Countries saved.');
    } catch (e: any) {
      toast.error(errorText(e, 'Couldn’t save the countries.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 space-y-4 shadow-xl">
      <div>
        <h3 className="text-sm font-bold text-white flex items-center gap-2">
          <Globe2 className="w-4 h-4 text-emerald-400" />
          Countries the AI Contacts
        </h3>
        <p className="text-xs text-slate-400 mt-1">
          The AI calls and texts numbers in these countries only. A lead with a number anywhere else is not contacted, and
          their timeline says why. Premium-rate numbers are never called or texted.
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
            <ul className="flex flex-wrap gap-2" aria-label="Countries the AI contacts">
              {countries.map((code) => (
                <li key={code} className="flex items-center gap-1.5 bg-slate-950 border border-slate-800 rounded-full pl-3 pr-1.5 py-1 text-xs text-slate-200">
                  {countryLabel(code)}
                  {editable && (
                    <button
                      type="button"
                      onClick={() => setCountries(countries.filter((c) => c !== code))}
                      disabled={countries.length === 1}
                      aria-label={`Remove ${countryLabel(code)}`}
                      title={countries.length === 1 ? 'Keep at least one country' : `Remove ${countryLabel(code)}`}
                      className="w-5 h-5 rounded-full flex items-center justify-center text-slate-400 hover:text-white hover:bg-slate-800 disabled:opacity-30 disabled:hover:bg-transparent"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {editable && (
              <label className="block space-y-1 text-xs">
                <span className="block text-slate-300 font-semibold">Add a country</span>
                <select
                  className={select}
                  value=""
                  onChange={(e) => e.target.value && setCountries([...countries, e.target.value])}
                >
                  <option value="">Choose a country…</option>
                  {choices.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <p className="text-2xs text-slate-500">
              Calls and texts abroad cost more on your Telnyx account, and Telnyx must allow the country too: add it to the
              outbound voice profile and the messaging profile in your Telnyx portal.
            </p>
            {editable && (
              <Button size="sm" onClick={() => void save()} disabled={!changed} loading={saving}>
                Save countries
              </Button>
            )}
          </>
        )
      )}
    </div>
  );
};
