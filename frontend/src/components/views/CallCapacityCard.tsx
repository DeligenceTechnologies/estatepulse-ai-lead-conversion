import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, PhoneCall } from 'lucide-react';
import { toast } from 'react-toastify';
import { messageFor } from '../../lib/api';
import { getCallCapacity, saveCallCapacity, type CallCapacity } from '../../utils/callCapacityApi';
import { Button } from '../common/Button';

/**
 * The most calls at the same time Telnyx gives an account without a request to its support: 2 on a new
 * account, 5 on a paid one, 10 once verified. Telnyx has no way to ask an account for its own number,
 * so the field stops here, and Telnyx itself refuses a number above the account's limit on Save.
 */
const TELNYX_STANDARD_MAX = 10;

export const CallCapacityCard: React.FC<{ onSaved?: (limit: number) => void }> = ({ onSaved }) => {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<CallCapacity | null>(null);
  const [limit, setLimit] = useState(5);

  useEffect(() => {
    getCallCapacity()
      .then((s) => {
        setStatus(s);
        setLimit(s.appLimit);
      })
      .catch((e) => setError(messageFor(e)))
      .finally(() => setLoading(false));
  }, []);

  // The account's own limit, once Telnyx has named it in a refusal ("allows at most 5"): the field then stops there.
  const [accountMost, setAccountMost] = useState<number | null>(null);
  // Higher than 10 only when it is already set that high on the Telnyx account (support raised it), or saved here before.
  const max = accountMost ?? Math.max(TELNYX_STANDARD_MAX, status?.telnyxLimit ?? 0, status?.appLimit ?? 0);
  const [capped, setCapped] = useState(false);
  const valid = Number.isInteger(limit) && limit >= 1 && limit <= max;

  /** Typing a higher number lands on the top one, with a line saying why. */
  const type = (text: string) => {
    const n = Number(text);
    setCapped(n > max);
    setLimit(n > max ? max : n);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const s = await saveCallCapacity(limit);
      setStatus(s);
      setLimit(s.appLimit);
      setCapped(false);
      onSaved?.(s.appLimit);
      toast.success('Call limit saved and synced with Telnyx.');
    } catch (e) {
      const message = messageFor(e);
      setError(message);
      // "Your Telnyx account allows at most 5 calls…" (limitRefusal on the server): no higher number is offered again.
      const most = Number(message.match(/allows at most (\d+) call/)?.[1]);
      if (Number.isInteger(most) && most > 0) {
        setAccountMost(most);
        setLimit((n) => Math.min(n, most));
      }
    } finally {
      setSaving(false);
    }
  };

  const inputClass =
    'w-24 bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-emerald-600';

  return (
    <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 space-y-4 shadow-xl">
      <div>
        <h3 className="text-sm font-bold text-white flex items-center gap-2">
          <PhoneCall className="w-4 h-4 text-emerald-400" />
          Calls at the same time
        </h3>
        <p className="text-xs text-slate-400 mt-1">
          How many AI calls may run at the same time. Extra calls wait in a queue and dial as soon as a line frees up.
        </p>
      </div>

      {error && (
        <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-800/40 rounded-lg px-3 py-2">{error}</div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 text-xs text-slate-500">
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          Loading call capacity…
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-6 text-xs">
            <div>
              <label htmlFor="call-limit" className="block text-slate-300 font-semibold mb-1">
                Most AI calls at the same time
              </label>
              <input
                id="call-limit"
                type="number"
                min={1}
                max={max}
                value={limit}
                onChange={(e) => type(e.target.value)}
                aria-describedby="call-limit-source"
                className={inputClass}
              />
              <p className="text-2xs text-slate-500 mt-1">1 to {max}</p>
            </div>
            {status && (
              <div className="space-y-1 pb-1">
                <p className="text-slate-300">
                  In use now: <span className="font-semibold text-white">{status.inUse}</span> / {status.appLimit}
                </p>
                <SyncBadge status={status} />
              </div>
            )}
          </div>

          {capped && (
            <p role="status" className="text-xs text-amber-300">
              {max} is the most you can set. This limit comes from your Telnyx account.
            </p>
          )}
          {!valid && !capped && <p className="text-xs text-rose-300">Enter a whole number from 1 to {max}.</p>}

          <div id="call-limit-source" className="p-3 bg-slate-950/60 rounded-xl border border-slate-800 text-xs text-slate-400 space-y-1">
            <p className="font-semibold text-slate-200">The top number comes from your Telnyx account</p>
            <p>
              Telnyx allows 2 calls at the same time on a new account, 5 on a paid account and 10 on a verified account. It
              refuses a number above your account’s limit, so Save tells you if yours is lower than what you entered.
            </p>
            <p>
              {accountMost !== null
                ? `Telnyx says your account allows at most ${accountMost}. To go higher, ask Telnyx support to raise your account’s limit.`
                : max > TELNYX_STANDARD_MAX
                  ? `Your Telnyx account is set to more than 10, so you can go up to ${max} here.`
                  : 'To go above 10, ask Telnyx support to raise your account’s limit and set the new number on your Outbound Voice Profile in Telnyx. It then shows here.'}
            </p>
          </div>

          <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-800">
            <Button size="sm" onClick={() => void save()} disabled={!valid || !status?.connected} loading={saving}>
              {saving ? 'Saving…' : 'Save limit'}
            </Button>
          </div>
        </>
      )}
    </div>
  );
};

const SyncBadge: React.FC<{ status: CallCapacity }> = ({ status }) => {
  if (!status.connected) return <p className="text-slate-500">Connect a Telnyx account to set the limit.</p>;
  if (status.telnyxError) {
    return (
      <p className="flex items-center gap-1 text-amber-300">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
        Could not read Telnyx: {status.telnyxError}
      </p>
    );
  }
  if (status.inSync) {
    return (
      <p className="flex items-center gap-1 text-emerald-400">
        <CheckCircle2 className="w-3.5 h-3.5" />
        Same as on your Telnyx account
      </p>
    );
  }
  return (
    <p className="flex items-center gap-1 text-amber-300">
      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
      Telnyx {status.telnyxLimit == null ? 'has no limit set' : `shows ${status.telnyxLimit}`}. Save to sync.
    </p>
  );
};
