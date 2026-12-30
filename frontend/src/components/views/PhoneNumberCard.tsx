import React, { useState } from 'react';
import { errorText as sayError } from '../../lib/api';
import { Phone, Search, Loader2, AlertTriangle, CheckCircle2, ShoppingCart } from 'lucide-react';
import { toast } from 'react-toastify';
import {
  TelnyxStatus,
  AvailableNumber,
  OwnedNumber,
  searchNumbers,
  listOwnedNumbers,
  buyNumber,
  assignNumber,
  unassignNumber,
} from '../../utils/assistantApi';
import { Button } from '../common/Button';
import { confirmToast } from '../../lib/toast';
import { NUMBER_COUNTRIES, startingNumberCountry, type NumberCountry } from './numberSearch';
import { buyNumberQuestion, numberPrice, switchNumberQuestion } from '../../utils/callAssistantCopy';

const errorText = (e: unknown, fallback: string): string => (e instanceof Error && e.message) || fallback;

// Phone number provisioning: search & preview, buy, or assign an existing number.
export const PhoneNumberCard: React.FC<{ status: TelnyxStatus; onChange: () => void }> = ({ status, onChange }) => {
  const [tab, setTab] = useState<'search' | 'owned'>('search');
  const [country, setCountry] = useState<NumberCountry>(() => startingNumberCountry(status.fromNumber));
  const [area, setArea] = useState('');
  const [wantVoice, setWantVoice] = useState(true);
  const [wantSms, setWantSms] = useState(true);
  const [available, setAvailable] = useState<AvailableNumber[] | null>(null);
  const [owned, setOwned] = useState<OwnedNumber[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const features = [wantVoice ? 'voice' : '', wantSms ? 'sms' : ''].filter(Boolean).join(',');

  const search = async () => {
    setBusy('search'); setError(null);
    try {
      setAvailable(await searchNumbers({ country, area: area || undefined, features, limit: 10 }));
    } catch (e: any) { setError(e.message); } finally { setBusy(null); }
  };

  const loadOwned = async () => {
    setBusy('owned'); setError(null);
    try { setOwned(await listOwnedNumbers()); } catch (e: any) { setError(e.message); } finally { setBusy(null); }
  };

  // Buying also makes the number the office's, so the button says which of the two it is.
  const buyLabel = status.fromNumber ? 'Buy and switch' : 'Buy and use';

  const buyAndUse = async (n: AvailableNumber) => {
    // Buying charges the office's Telnyx account, so it is never one click. The question names the
    // price and the number that stops being used (P8).
    const question = buyNumberQuestion({ number: n.phone_number, cost: n, current: status.fromNumber });
    if (!(await confirmToast(question, buyLabel))) return;
    setBusy(n.phone_number); setError(null);
    try {
      await buyNumber(n.phone_number);
    } catch (e) {
      toast.error(errorText(e, `Couldn't buy ${n.phone_number}. Please try again.`));
      setBusy(null);
      return;
    }
    // Bought: it is never offered again, so a second click cannot buy another one.
    setAvailable((a) => (a ? a.filter((x) => x.phone_number !== n.phone_number) : a));
    setOwned(null);
    try {
      toast.info(`Purchased ${n.phone_number}. Connecting it to your assistant…`);
      connected(n.phone_number, (await assignNumber(n.phone_number)).textingWarning);
    } catch (e) {
      toast.error(`${n.phone_number} is bought but could not be connected yet (${errorText(e, 'please try again')}). Choose it under My numbers; there is no need to buy it again.`);
    } finally { setBusy(null); }
  };

  /** The number is the active one now; if only its calls were set up, that is said instead of a plain success. */
  const connected = (phone: string, textingWarning?: string | null) => {
    onChange();
    if (textingWarning) toast.warning(textingWarning, { autoClose: 12000 });
    else toast.success(`${phone} is now your active number.`);
  };

  const useOwned = async (n: OwnedNumber) => {
    // With a number in use, this changes the number every lead sees: asked first, naming both (P9).
    if (status.fromNumber && !(await confirmToast(switchNumberQuestion({ to: n.phone_number, from: status.fromNumber }), 'Switch number'))) return;
    setBusy(n.phone_number); setError(null);
    try { connected(n.phone_number, (await assignNumber(n.phone_number)).textingWarning); }
    catch (e) { toast.error(errorText(e, 'The number could not be connected. Please try again.')); } finally { setBusy(null); }
  };

  const disconnect = async (phone: string) => {
    const question = `Disconnect ${phone}? Your agent stops calling and texting from it until you connect a number again. The number stays on your Telnyx account.`;
    if (!(await confirmToast(question, 'Disconnect'))) return;
    setBusy(phone); setError(null);
    try { await unassignNumber(phone); onChange(); toast.success(`${phone} disconnected.`); }
    catch (e: any) { toast.error(sayError(e, 'The number could not be changed.')); } finally { setBusy(null); }
  };

  return (
    <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 space-y-4 shadow-xl">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-white flex items-center gap-2">
          <Phone className="w-4 h-4 text-emerald-400" />
          Phone Number
        </h3>
        <span className="text-xs text-slate-400 flex items-center gap-2">
          {status.fromNumber ? (
            <>
              <span className="text-emerald-400 flex items-center gap-1"><CheckCircle2 className="w-3.5 h-3.5" /> Active: {status.fromNumber}</span>
              <Button variant="danger-soft" size="sm" onClick={() => disconnect(status.fromNumber)} disabled={busy !== null}>Disconnect</Button>
            </>
          ) : 'No number assigned yet'}
        </span>
      </div>

      <div className="flex gap-2 text-xs">
        <button type="button" onClick={() => setTab('search')} className={`px-3 py-1 rounded-lg font-semibold ${tab === 'search' ? 'bg-emerald-600/20 text-emerald-300' : 'text-slate-400 hover:text-slate-200'}`}>Search &amp; buy</button>
        <button type="button" onClick={() => { setTab('owned'); if (!owned) loadOwned(); }} className={`px-3 py-1 rounded-lg font-semibold ${tab === 'owned' ? 'bg-emerald-600/20 text-emerald-300' : 'text-slate-400 hover:text-slate-200'}`}>My numbers</button>
      </div>

      {error && <div className="flex items-center gap-1.5 text-xs text-rose-300 bg-rose-950/40 border border-rose-900/40 rounded-lg px-3 py-1.5"><AlertTriangle className="w-3.5 h-3.5" /> {error}</div>}

      {tab === 'search' && (
        <div className="space-y-3">
          <div className="flex items-end gap-2 flex-wrap text-xs">
            <div>
              <label htmlFor="number-country" className="block text-slate-400 mb-1">Country</label>
              <select
                id="number-country"
                value={country}
                onChange={(e) => { setCountry(e.target.value as NumberCountry); setAvailable(null); }}
                className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-white focus:outline-none focus:border-emerald-500"
              >
                {NUMBER_COUNTRIES.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="number-area" className="block text-slate-400 mb-1">Area code</label>
              <input
                id="number-area"
                value={area}
                onChange={(e) => setArea(e.target.value.replace(/\D/g, '').slice(0, 3))}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (busy === null) void search(); } }}
                placeholder={`e.g. ${NUMBER_COUNTRIES.find((c) => c.code === country)?.example ?? '416'}`}
                className="w-24 bg-slate-950 border border-slate-800 rounded-lg px-3 py-1.5 text-white focus:outline-none focus:border-emerald-500"
              />
            </div>
            <label className="flex items-center gap-1.5 text-slate-300"><input type="checkbox" checked={wantVoice} onChange={(e) => setWantVoice(e.target.checked)} /> Voice</label>
            <label className="flex items-center gap-1.5 text-slate-300"><input type="checkbox" checked={wantSms} onChange={(e) => setWantSms(e.target.checked)} /> SMS</label>
            <Button size="sm" onClick={search} disabled={busy !== null && busy !== 'search'} loading={busy === 'search'} icon={<Search />}>
              Search
            </Button>
          </div>

          {available && available.length === 0 && <p className="text-xs text-slate-500">No numbers matched — try a different area code or fewer features.</p>}
          <div className="space-y-1.5">
            {(available || []).map((n) => (
              <div key={n.phone_number} className="flex items-center justify-between bg-slate-950/60 border border-slate-800 rounded-lg px-3 py-2 text-xs">
                <div>
                  <span className="font-mono text-white">{n.phone_number}</span>
                  <span className="text-slate-500 ml-2">{n.region}</span>
                  <span className="text-slate-600 ml-2">{n.features.join(', ')}</span>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-slate-400">{numberPrice(n)}</span>
                  <Button
                    size="sm"
                    onClick={() => buyAndUse(n)}
                    disabled={busy !== null && busy !== n.phone_number}
                    loading={busy === n.phone_number}
                    icon={<ShoppingCart />}
                  >
                    {buyLabel}
                  </Button>
                </div>
              </div>
            ))}
          </div>
          <p className="text-xs text-slate-500">Searching is free. Telnyx charges your account only after you click {buyLabel} and confirm the price.</p>
        </div>
      )}

      {tab === 'owned' && (
        <div className="space-y-1.5">
          {busy === 'owned' && <p className="text-xs text-slate-400 flex items-center gap-1.5"><Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading your numbers…</p>}
          {owned && owned.length === 0 && <p className="text-xs text-slate-500">You don't own any numbers yet — search and buy one.</p>}
          {(owned || []).map((n) => (
            <div key={n.id} className="flex items-center justify-between bg-slate-950/60 border border-slate-800 rounded-lg px-3 py-2 text-xs">
              <span className="font-mono text-white">{n.phone_number}</span>
              {status.fromNumber === n.phone_number ? (
                <Button
                  variant="danger-soft"
                  size="sm"
                  onClick={() => disconnect(n.phone_number)}
                  disabled={busy !== null && busy !== n.phone_number}
                  loading={busy === n.phone_number}
                >
                  Disconnect
                </Button>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => useOwned(n)}
                  disabled={busy !== null && busy !== n.phone_number}
                  loading={busy === n.phone_number}
                >
                  Use this number
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
