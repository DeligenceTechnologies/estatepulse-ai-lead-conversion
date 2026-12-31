import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, PhoneCall } from 'lucide-react';
import { toast } from 'react-toastify';
import { messageFor } from '../../lib/api';
import { HowThisWorks } from '../common/HowThisWorks';
import { SavesRightAway } from '../common/SavesRightAway';
import { Button } from '../common/Button';
import { Switch } from './VoicemailCard';
import {
  LIVE_TRANSFER_LIMITS as L,
  getLiveTransfer,
  listCallTransfers,
  updateLiveTransfer,
  type AttemptStatus,
  type CallTransferRow,
  type LiveTransferSettings,
  type LiveTransferStatus,
  type TransferStatus,
} from '../../utils/liveTransferApi';
import { formatDateTime } from '../../lib/datetime';

const TRANSFER_LABEL: Record<TransferStatus, { text: string; tone: string }> = {
  dialing: { text: 'Calling agents', tone: 'text-sky-300' },
  connected: { text: 'Connected', tone: 'text-emerald-300' },
  no_agent: { text: 'No agent — AI took over', tone: 'text-amber-300' },
  abandoned: { text: 'Lead hung up', tone: 'text-slate-400' },
  failed: { text: 'Failed — AI took over', tone: 'text-rose-300' },
};

const ATTEMPT_LABEL: Record<AttemptStatus, string> = {
  dialing: 'ringing',
  answered: 'picked up',
  accepted: 'connected',
  declined: 'rejected',
  no_answer: 'no answer',
  busy: 'busy',
  voicemail: 'voicemail',
  failed: 'could not be called',
  cancelled: 'stopped',
};

const inRange = (n: number, r: { min: number; max: number }) => Number.isInteger(n) && n >= r.min && n <= r.max;
const numberField =
  'w-16 bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 text-white focus:outline-none focus:border-emerald-600 disabled:opacity-50';

/**
 * Live transfer to an agent: the AI puts a ready lead's call through to an available agent while
 * the lead is still on the line, and books a meeting when no agent takes it.
 *
 * The switch and the two "when" boxes save on the click, and that save updates the AI assistant at
 * the provider, which takes a few seconds. So a click shows at once (`pending`): the box moves, a
 * spinner says what is happening, and it goes back to what is saved if the save fails.
 */
export const LiveTransferCard: React.FC = () => {
  const [status, setStatus] = useState<LiveTransferStatus | null>(null);
  const [timing, setTiming] = useState({ ringSeconds: 20, agentsPerTransfer: 2 });
  const [holdDraft, setHoldDraft] = useState('');
  const [recent, setRecent] = useState<CallTransferRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  // What a save in flight is changing, shown at once; null when nothing is being saved.
  const [pending, setPending] = useState<Partial<LiveTransferSettings> | null>(null);
  const [error, setError] = useState<string | null>(null);

  const apply = (s: LiveTransferStatus) => {
    setStatus(s);
    setTiming({ ringSeconds: s.ringSeconds, agentsPerTransfer: s.agentsPerTransfer });
    setHoldDraft(s.holdMessage);
  };

  useEffect(() => {
    getLiveTransfer()
      .then(apply)
      .catch((e) => setError(messageFor(e)));
    listCallTransfers()
      .then((rows) => setRecent(rows.slice(0, 10)))
      .catch(() => setRecent([]));
  }, []);

  const save = async (patch: Partial<LiveTransferSettings>, done: string) => {
    setBusy(true);
    setPending(patch);
    try {
      const saved = await updateLiveTransfer(patch);
      apply(saved);
      // Saved, but something still stands in the way of a transfer: said, not hidden behind "is on".
      if (saved.enabled && saved.problem) toast.warning(saved.problem.startsWith('Saved') ? saved.problem : `Saved, but transfers will not happen yet. ${saved.problem}`);
      else toast.success(done);
    } catch (e) {
      // The boxes go back to what is saved (pending is cleared below).
      toast.error(messageFor(e));
    } finally {
      setBusy(false);
      setPending(null);
    }
  };

  // `on` is what is saved; the boxes show the click at once.
  const on = !!status?.enabled;
  const onShown = pending?.enabled ?? on;
  const switching = pending && 'enabled' in pending ? (pending.enabled ? 'Turning on… this takes a few seconds' : 'Turning off… this takes a few seconds') : null;
  const savingWhen = pending && ('onHotLead' in pending || 'onRequest' in pending) ? 'Saving…' : null;
  const timingValid = inRange(timing.ringSeconds, L.ringSeconds) && inRange(timing.agentsPerTransfer, L.agentsPerTransfer);
  const timingChanged =
    !!status && (timing.ringSeconds !== status.ringSeconds || timing.agentsPerTransfer !== status.agentsPerTransfer);
  const holdChanged = !!status && holdDraft.trim() !== status.holdMessage;
  const longestWait = timing.agentsPerTransfer * timing.ringSeconds;

  return (
    <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 space-y-4 shadow-xl">
      <div>
        <h3 className="text-sm font-bold text-white flex items-center gap-2">
          <PhoneCall className="w-4 h-4 text-emerald-400" />
          Live transfer to an agent
        </h3>
        <p className="text-[11px] text-slate-400 mt-1">
          During an AI call, the AI can hand the lead over to one of your agents. The lead waits on hold while the AI calls
          the agent, and the two are connected as soon as the agent picks up. If no agent picks up, the AI comes back to the
          lead and books a meeting or a callback.
        </p>
        <HowThisWorks label="Which agents are called, and what happens if nobody picks up" className="mt-1">
          <p>An agent is called when all of this is true:</p>
          <ul className="list-disc pl-4 space-y-0.5">
            <li>&ldquo;Takes live transfers&rdquo; is ticked for them on the Team page, and they have a phone number</li>
            <li>they cover the lead&apos;s area</li>
            <li>it is inside their working hours (an agent with no working hours set is never called)</li>
            <li>they are not in a meeting and not on another transferred call</li>
            <li>they have not reached their lead limit</li>
            <li>they have a role that takes leads (an owner with no other role is not called)</li>
          </ul>
          <p>
            Agents take turns, so leads are shared fairly. If an agent does not pick up, is busy or rejects the call, the next
            one is called. If nobody takes it, the AI comes back to the lead and books a time with an agent through your
            calendar, or sets a callback when booking is not available. The lead is never connected to an agent&apos;s
            voicemail.
          </p>
        </HowThisWorks>
        <p className="text-[11px] text-slate-500 mt-1">
          Before you turn this on: on the Team page, tick &ldquo;Takes live transfers&rdquo; for each agent who should get these
          calls, and add their phone number and the ZIP codes or cities they cover. &ldquo;Callbacks and outcomes&rdquo; above
          must also be on.
        </p>
      </div>

      {error && <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-800/40 rounded-lg px-3 py-2">{error}</div>}

      {!status ? (
        !error && (
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            Loading…
          </div>
        )
      ) : (
        <>
          {status.problem ? (
            <p className="text-[11px] text-amber-300 flex items-start gap-1.5 leading-relaxed">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              {status.problem}
            </p>
          ) : (
            on &&
            !switching && (
              <p className="text-xs flex items-center gap-1.5 text-emerald-300">
                <CheckCircle2 className="w-3.5 h-3.5" />
                On — {status.agents.withPhone} agent{status.agents.withPhone === 1 ? '' : 's'} can take transfers.
              </p>
            )
          )}

          {/* The feature's own on/off is a switch; the options under it stay checkboxes. */}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Switch
              id="live-transfer-on"
              on={onShown}
              disabled={busy}
              onChange={(next) => void save({ enabled: next }, next ? 'Live transfer is on.' : 'Live transfer is off.')}
              label="Transfer leads to an agent during the call"
            />
            <SavesRightAway saving={switching} />
          </div>

          {/* Off: nothing under the switch can be changed, so nothing is shown. It all comes back with the switch. */}
          {onShown && (
            <>
              <div className="text-xs space-y-1.5">
                <span className="block text-slate-300 font-semibold">
                  When to transfer <SavesRightAway className="ml-1" saving={savingWhen} />
                </span>
                <label className="flex items-center gap-2 text-slate-300 cursor-pointer w-fit">
                  <input
                    type="checkbox"
                    checked={pending?.onHotLead ?? status.onHotLead}
                    disabled={busy || !on}
                    onChange={(e) => void save({ onHotLead: e.target.checked }, 'Saved.')}
                    className="accent-emerald-500"
                  />
                  The lead is ready to move forward: they have a budget or are pre-approved, and want a showing or a meeting soon
                </label>
                <label className="flex items-center gap-2 text-slate-300 cursor-pointer w-fit">
                  <input
                    type="checkbox"
                    checked={pending?.onRequest ?? status.onRequest}
                    disabled={busy || !on}
                    onChange={(e) => void save({ onRequest: e.target.checked }, 'Saved.')}
                    className="accent-emerald-500"
                  />
                  The lead asks to talk to a person
                </label>
              </div>

              <div className="text-xs space-y-1.5">
                <span className="block text-slate-300 font-semibold">Calling your agents</span>
                <div className="flex flex-wrap items-center gap-2 text-slate-400">
                  <span>Call up to</span>
                  <input
                    type="number"
                    min={L.agentsPerTransfer.min}
                    max={L.agentsPerTransfer.max}
                    value={timing.agentsPerTransfer}
                    disabled={busy || !on}
                    onChange={(e) => setTiming({ ...timing, agentsPerTransfer: Number(e.target.value) })}
                    aria-label="How many agents to call"
                    className={numberField}
                  />
                  <span>agents, one after another, and let each phone ring for</span>
                  <input
                    type="number"
                    min={L.ringSeconds.min}
                    max={L.ringSeconds.max}
                    value={timing.ringSeconds}
                    disabled={busy || !on}
                    onChange={(e) => setTiming({ ...timing, ringSeconds: Number(e.target.value) })}
                    aria-label="Seconds each agent's phone rings"
                    className={numberField}
                  />
                  <span>seconds.</span>
                  <Button
                    size="sm"
                    className="ml-auto"
                    onClick={() => void save(timing, 'Call settings saved.')}
                    disabled={busy || !on || !timingChanged || !timingValid}
                  >
                    Save call settings
                  </Button>
                </div>
                {timingValid ? (
                  <p className="text-[11px] text-slate-500">The lead waits on hold for up to about {longestWait} seconds. After that, the AI comes back to them.</p>
                ) : (
                  <p className="text-[11px] text-rose-300">
                    Use {L.agentsPerTransfer.min} to {L.agentsPerTransfer.max} agents, and {L.ringSeconds.min} to {L.ringSeconds.max} seconds of ringing.
                  </p>
                )}
              </div>

              <div className="text-xs space-y-1">
                <label className="block text-slate-300 font-semibold" htmlFor="live-transfer-hold">
                  What the lead hears while waiting on hold
                </label>
                <textarea
                  id="live-transfer-hold"
                  value={holdDraft}
                  onChange={(e) => setHoldDraft(e.target.value.slice(0, L.holdMessage))}
                  disabled={busy || !on}
                  rows={2}
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-emerald-600 disabled:opacity-50"
                />
                <div className="flex items-center gap-2">
                  <Button size="sm" onClick={() => void save({ holdMessage: holdDraft.trim() }, 'Hold message saved.')} disabled={busy || !on || !holdChanged}>
                    Save hold message
                  </Button>
                  {holdDraft.trim() !== status.defaultHoldMessage && (
                    <Button variant="outline" size="sm" onClick={() => void save({ holdMessage: '' }, 'Default hold message restored.')} disabled={busy || !on}>
                      Use the default
                    </Button>
                  )}
                </div>
              </div>
            </>
          )}

          {recent && recent.length > 0 && (
            <div className="text-xs space-y-1.5">
              <span className="block text-slate-300 font-semibold">Latest transfers</span>
              <ul className="divide-y divide-slate-800 border border-slate-800 rounded-lg">
                {recent.map((t) => (
                  <li key={t.id} className="px-3 py-2 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-x-2">
                      <span className="text-white font-semibold">{t.leadName}</span>
                      <span className={TRANSFER_LABEL[t.status].tone}>{TRANSFER_LABEL[t.status].text}</span>
                      {t.fallback && <span className="text-slate-500">· offered a {t.fallback}</span>}
                      <span className="ml-auto text-slate-500">{formatDateTime(t.startedAt)}</span>
                    </div>
                    <div className="text-slate-400">
                      {t.attempts.length
                        ? t.attempts.map((a) => `${a.position}. ${a.agentName}: ${ATTEMPT_LABEL[a.status]}`).join('  ·  ')
                        : 'No agent was available.'}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
};
