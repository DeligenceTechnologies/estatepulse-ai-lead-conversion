import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, PhoneForwarded } from 'lucide-react';
import { toast } from 'react-toastify';
import { messageFor } from '../../lib/api';
import { RETRY_ATTEMPTS_MAX, RETRY_MINUTES_RANGE, getCallTools, updateCallTools, type CallToolsStatus } from '../../utils/callToolsApi';
import { SavesRightAway } from '../common/SavesRightAway';
import { Button } from '../common/Button';
import { Switch } from './VoicemailCard';

/** Matches the server's limit: two SMS segments at most. */
const MAX_CHARS = 320;

/**
 * Callbacks and outcomes: on a call or in a text chat, the AI can book a call
 * back or a text at the exact time the lead asks for, record a clear "no",
 * "stop contacting me" or wrong number the moment it hears it, and look up a
 * meeting the lead already has so it never books a second one.
 */
export const CallToolsCard: React.FC = () => {
  const [status, setStatus] = useState<CallToolsStatus | null>(null);
  const [draft, setDraft] = useState('');
  const [textBackDraft, setTextBackDraft] = useState('');
  const [retryMinutes, setRetryMinutes] = useState(15);
  const [retryAttempts, setRetryAttempts] = useState(1);
  const [busy, setBusy] = useState(false);
  // What a save in flight is changing: the boxes that save on the click show it at once, with a
  // spinner, since that save updates the AI assistant and takes a few seconds. Null when idle.
  const [pending, setPending] = useState<Parameters<typeof updateCallTools>[0] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const apply = (s: CallToolsStatus) => {
    setStatus(s);
    setDraft(s.confirmMessage);
    setTextBackDraft(s.textBackMessage);
    setRetryMinutes(s.retryMinutes);
    setRetryAttempts(s.retryAttempts);
  };

  useEffect(() => {
    getCallTools()
      .then(apply)
      .catch((e) => setError(messageFor(e)));
  }, []);

  const save = async (
    patch: Parameters<typeof updateCallTools>[0],
    done: string,
  ) => {
    setBusy(true);
    setPending(patch);
    try {
      apply(await updateCallTools(patch));
      toast.success(done);
    } catch (e) {
      // The boxes go back to what is saved (pending is cleared below).
      toast.error(messageFor(e));
    } finally {
      setBusy(false);
      setPending(null);
    }
  };
  /** The spinner's words for a box that is being saved, or null. */
  const turning = (key: 'enabled' | 'confirmSms' | 'textBack') =>
    pending && key in pending ? (pending[key] ? 'Turning on… this takes a few seconds' : 'Turning off… this takes a few seconds') : null;

  // What is on screen follows the click at once (pending), like the switch and the boxes themselves.
  const shownOn = pending?.enabled ?? !!status?.enabled;
  const confirmShown = pending?.confirmSms ?? !!status?.confirmSms;
  const textBackShown = pending?.textBack ?? !!status?.textBack;
  const changed = !!status && draft.trim() !== status.confirmMessage;
  const editable = !!status?.enabled && status.confirmSms && !busy;
  const textBackChanged = !!status && textBackDraft.trim() !== status.textBackMessage;
  const textBackEditable = !!status?.enabled && status.textBack && !busy;
  const retryValid =
    Number.isInteger(retryMinutes) && retryMinutes >= RETRY_MINUTES_RANGE.min && retryMinutes <= RETRY_MINUTES_RANGE.max &&
    Number.isInteger(retryAttempts) && retryAttempts >= 0 && retryAttempts <= RETRY_ATTEMPTS_MAX;
  const retryChanged = !!status && (retryMinutes !== status.retryMinutes || retryAttempts !== status.retryAttempts);
  const retryText = !status
    ? ''
    : status.retryAttempts === 0
      ? 'A missed callback is not tried again: the lead goes straight to your follow-up sequence for leads who did not answer.'
      : `A missed callback is tried again ${status.retryMinutes} minutes later${status.retryAttempts > 1 ? `, up to ${status.retryAttempts} times` : ''}, then the lead goes to your follow-up sequence for leads who did not answer.`;

  return (
    <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 space-y-4 shadow-xl">
      <div>
        <h3 className="text-sm font-bold text-white flex items-center gap-2">
          <PhoneForwarded className="w-4 h-4 text-emerald-400" />
          Callbacks and outcomes
        </h3>
        {/* One line per thing a lead can say, not one block of five sentences (CB1). */}
        <ul className="text-[11px] text-slate-400 mt-1 space-y-1 list-disc pl-4">
          <li>
            &ldquo;Call me tomorrow at 5&rdquo;: the AI books a callback for that exact time, inside your contact hours. Nothing else
            is sent to the lead before it. {retryText}
          </li>
          <li>
            &ldquo;Message me in 10 minutes&rdquo;: the AI texts at that time with your text-back message. Nothing else reaches
            the lead before it. If the lead texts first, it is cancelled.
          </li>
          <li>
            &ldquo;Not interested&rdquo;, &ldquo;wrong number&rdquo;, &ldquo;don&apos;t contact me&rdquo;: the AI records it at once and all
            outreach to the lead stops. &ldquo;Don&apos;t contact me&rdquo; also sets do-not-contact.
          </li>
          <li>A lead who wants to move or cancel a meeting gets the link from their booking. The AI never books a second meeting.</li>
        </ul>
        <p className="text-[11px] text-slate-500 mt-1">
          This adds four tools and a marked &ldquo;callbacks and outcomes&rdquo; part to the end of your instructions.
          Turning it off removes the callbacks and texts but keeps &ldquo;don&apos;t contact me&rdquo;: an opt-out is always
          recorded. The rest of your instructions is never changed.
        </p>
      </div>

      {error && (
        <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-800/40 rounded-lg px-3 py-2">{error}</div>
      )}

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
            status.enabled && (
              <p className={`text-xs flex items-center gap-1.5 ${status.active ? 'text-emerald-300' : 'text-slate-400'}`}>
                <CheckCircle2 className="w-3.5 h-3.5" />
                {status.active ? 'On — the tools are on your assistant.' : 'On — the tools are added on the next call or text chat.'}
              </p>
            )
          )}

          {/* The feature's own on/off is a switch; the options under it stay checkboxes. */}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Switch
              id="call-tools-on"
              on={pending?.enabled ?? status.enabled}
              disabled={busy || (!!status.problem && !status.enabled)}
              onChange={(next) => void save({ enabled: next }, next ? 'Callbacks and outcomes are on.' : 'Callbacks and outcomes are off.')}
              label="Let the AI schedule callbacks and record outcomes"
            />
            <SavesRightAway saving={turning('enabled')} />
          </div>

          {/* Off: nothing under the switch can be changed, so nothing is shown. It all comes back with the switch. */}
          {shownOn && (
            <>
              <label className="flex items-center gap-2 text-xs text-slate-300 font-semibold cursor-pointer w-fit">
                <input
                  type="checkbox"
                  checked={pending?.confirmSms ?? status.confirmSms}
                  disabled={busy || !status.enabled}
                  onChange={(e) =>
                    void save({ confirmSms: e.target.checked }, e.target.checked ? 'The callback confirmation text is on.' : 'The callback confirmation text is off.')
                  }
                  className="accent-emerald-500"
                />
                Text the lead the callback time after the call
                <SavesRightAway className="ml-1" saving={turning('confirmSms')} />
              </label>

              {confirmShown && (
                <>
                  <div className="text-xs space-y-1">
                    <label className="block text-slate-300 font-semibold">
                      Confirmation text{' '}
                      <span className="text-slate-500 font-normal">
                        — {'{{firstName}}'} and {'{{callbackTime}}'} are filled in for each lead
                      </span>
                    </label>
                    <textarea
                      value={draft}
                      onChange={(e) => setDraft(e.target.value.slice(0, MAX_CHARS))}
                      disabled={!editable}
                      rows={2}
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-emerald-600 disabled:opacity-50"
                    />
                    <div className="text-right text-[11px] text-slate-500">
                      {draft.length}/{MAX_CHARS}
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-1 border-t border-slate-800">
                    {status.confirmMessage !== status.defaultConfirmMessage && (
                      <Button variant="outline" size="sm" onClick={() => void save({ confirmMessage: '' }, 'Default confirmation text restored.')} disabled={!editable}>
                        Use default
                      </Button>
                    )}
                    <Button
                      size="sm"
                      onClick={() => void save({ confirmMessage: draft }, 'Confirmation text saved.')}
                      disabled={!editable || !changed || !draft.trim()}
                      loading={busy}
                    >
                      Save confirmation text
                    </Button>
                  </div>
                </>
              )}

              <div className="text-xs space-y-1.5">
                <span className="block text-slate-300 font-semibold">If the lead misses the callback</span>
                <div className="flex flex-wrap items-center gap-2 text-slate-400">
                  <span>Try again</span>
                  <input
                    id="callback-retry-attempts"
                    type="number"
                    min={0}
                    max={RETRY_ATTEMPTS_MAX}
                    value={retryAttempts}
                    disabled={busy || !status.enabled}
                    onChange={(e) => setRetryAttempts(Number(e.target.value))}
                    aria-label="How many more times to try a missed callback"
                    className="w-14 bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 text-white focus:outline-none focus:border-emerald-600 disabled:opacity-50"
                  />
                  <span>{retryAttempts === 1 ? 'time,' : 'times,'}</span>
                  <input
                    id="callback-retry-minutes"
                    type="number"
                    min={RETRY_MINUTES_RANGE.min}
                    max={RETRY_MINUTES_RANGE.max}
                    value={retryMinutes}
                    disabled={busy || !status.enabled || retryAttempts === 0}
                    onChange={(e) => setRetryMinutes(Number(e.target.value))}
                    aria-label="Minutes after a missed callback before trying again"
                    className="w-16 bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 text-white focus:outline-none focus:border-emerald-600 disabled:opacity-50"
                  />
                  <span>minutes after each missed callback.</span>
                  <Button
                    size="sm"
                    className="ml-auto"
                    onClick={() => void save({ retryMinutes, retryAttempts }, 'Callback retry saved.')}
                    disabled={busy || !status.enabled || !retryChanged || !retryValid}
                  >
                    Save retry rule
                  </Button>
                </div>
                {!retryValid && (
                  <p className="text-[11px] text-rose-300">
                    Use 0–{RETRY_ATTEMPTS_MAX} tries and {RETRY_MINUTES_RANGE.min}–{RETRY_MINUTES_RANGE.max} minutes.
                  </p>
                )}
                <p className="text-[11px] text-slate-500">After that the lead goes to your follow-up sequence for leads who did not answer. 0 tries sends it there straight away. Default: once, 15 minutes later.</p>
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-300 font-semibold cursor-pointer w-fit">
                <input
                  type="checkbox"
                  checked={pending?.textBack ?? status.textBack}
                  disabled={busy || !status.enabled}
                  onChange={(e) =>
                    void save({ textBack: e.target.checked }, e.target.checked ? 'Texting leads back is on.' : 'Texting leads back is off.')
                  }
                  className="accent-emerald-500"
                />
                Text the lead back at the time they ask (&ldquo;message me in 10 minutes&rdquo;)
                <SavesRightAway className="ml-1" saving={turning('textBack')} />
              </label>
              {!status.textBack && (
                <p className="text-[11px] text-slate-500">Off: the AI asks the lead to text back whenever it suits them instead.</p>
              )}

              {textBackShown && (
                <>
                  <div className="text-xs space-y-1">
                    <label className="block text-slate-300 font-semibold">
                      Text-back message{' '}
                      <span className="text-slate-500 font-normal">
                        — {'{{firstName}}'}, {'{{brokerage}}'} and {'{{nextQuestion}}'} (the next question they have not answered yet) are
                        filled in for each lead; their answer goes on in the AI chat
                      </span>
                    </label>
                    <textarea
                      value={textBackDraft}
                      onChange={(e) => setTextBackDraft(e.target.value.slice(0, MAX_CHARS))}
                      disabled={!textBackEditable}
                      rows={2}
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-emerald-600 disabled:opacity-50"
                    />
                    <div className="text-right text-[11px] text-slate-500">
                      {textBackDraft.length}/{MAX_CHARS}
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-1 border-t border-slate-800">
                    {status.textBackMessage !== status.defaultTextBackMessage && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void save({ textBackMessage: '' }, 'Default text-back message restored.')}
                        disabled={!textBackEditable}
                      >
                        Use default
                      </Button>
                    )}
                    <Button
                      size="sm"
                      onClick={() => void save({ textBackMessage: textBackDraft }, 'Text-back message saved.')}
                      disabled={!textBackEditable || !textBackChanged || !textBackDraft.trim()}
                      loading={busy}
                    >
                      Save text-back message
                    </Button>
                  </div>
                </>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
};
