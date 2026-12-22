import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle2, Loader2, PhoneCall, Plus, RefreshCw, Settings2 } from 'lucide-react';
import { getTelnyxStatus, type TelnyxStatus } from '../../utils/assistantApi';
import { messageFor } from '../../lib/api';
import { Button } from '../common/Button';
import { IntegrationCard } from './IntegrationCard';
import { ProviderConnect } from './ProviderConnect';

/**
 * Telnyx — the account the AI agent places calls and sends SMS from. Connecting
 * is setup, so it lives here beside every other connection; AI settings only
 * reads the status and points here when nothing is connected yet.
 */

/** One labelled fact about the live connection. */
const Fact: React.FC<{ label: string; value: string; mono?: boolean }> = ({ label, value, mono }) => (
  <div className="flex items-baseline justify-between gap-3">
    <span className="text-xs text-slate-500 shrink-0">{label}</span>
    <span className={`text-xs text-slate-200 truncate ${mono ? 'font-mono' : ''}`}>{value}</span>
  </div>
);

/** The credentials + assistant flow, in the same overlay the other cards use. Call Assistant opens it too. */
export const TelnyxConnectModal: React.FC<{
  status: TelnyxStatus;
  onClose: () => void;
  onChange: () => void;
}> = ({ status, onClose, onChange }) => {
  // Escape closes, and the page behind must not scroll under the overlay.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = previous;
    };
  }, [onClose]);

  // Into document.body: this dialog is opened from inside the card, and from
  // there the overlay would only cover the card's own corner of the screen.
  return createPortal(
    <div
      className="fixed inset-0 z-50 bg-scrim backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-6"
      onClick={onClose}
    >
      {/* Capped to the viewport: the dialog's own body scrolls, never the page behind it. */}
      <div
        className="w-full max-w-3xl max-h-[calc(100dvh-1.5rem)] sm:max-h-[calc(100dvh-3rem)] flex flex-col"
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
      >
        <ProviderConnect status={status} onChange={onChange} onClose={onClose} />
      </div>
    </div>,
    document.body,
  );
};

/** The Retry line shown when the status could not be read. */
const StatusError: React.FC<{ message: string; retrying: boolean; onRetry: () => void; stale?: boolean }> = ({
  message,
  retrying,
  onRetry,
  stale,
}) => (
  <div role="alert" className="bg-rose-500/10 border border-rose-500/30 rounded-xl p-3 flex items-start gap-2">
    <AlertTriangle className="w-3.5 h-3.5 text-rose-400 mt-0.5 shrink-0" />
    <div className="text-xs text-rose-200 leading-relaxed flex-1">
      <div className="font-semibold text-rose-100">Couldn't check your Telnyx connection</div>
      {message}
      {stale && <div className="text-rose-300/80 mt-0.5">Showing what it was the last time it could be checked.</div>}
    </div>
    <Button variant="danger-soft" size="sm" onClick={onRetry} loading={retrying} icon={<RefreshCw />}>
      Retry
    </Button>
  </div>
);

export const TelnyxCard: React.FC = () => {
  const [status, setStatus] = useState<TelnyxStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [open, setOpen] = useState(false);

  // A failed check is not a disconnected account: the last known status stays,
  // and with none the card offers Retry, never a Connect form whose save would
  // overwrite a key that still works.
  const load = useCallback(async () => {
    setRetrying(true);
    try {
      setStatus(await getTelnyxStatus());
      setError(null);
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setRetrying(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (status === null && error) {
    return (
      <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 shadow-xl flex flex-col gap-4">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-violet-600/20 text-violet-300 flex items-center justify-center border border-violet-500/30 shrink-0">
            <PhoneCall className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h3 className="text-base font-bold text-white">Telnyx</h3>
            <p className="text-xs text-slate-400">The account your AI agent calls and texts from</p>
          </div>
        </div>
        <StatusError message={error} retrying={retrying} onRetry={() => void load()} />
      </div>
    );
  }

  const loading = status === null;
  const connected = !!status?.connected;
  // A saved-but-disconnected integration is its own state: the card must not
  // read as "never set up" when there are credentials waiting to be reconnected.
  const saved = !connected && !!status?.hasIntegration;

  return (
    <>
      <IntegrationCard
        icon={
          <div className="w-9 h-9 rounded-xl bg-violet-600/20 text-violet-300 flex items-center justify-center border border-violet-500/30 shrink-0">
            <PhoneCall className="w-5 h-5" />
          </div>
        }
        title="Telnyx"
        blurb={
          connected && status?.label
            ? status.label
            : 'The account your AI agent calls and texts from'
        }
        connected={connected}
        loading={loading}
        accent="border-violet-500/40"
        action={{
          label: loading
            ? 'Checking connection…'
            : connected
              ? 'Manage connection'
              : saved
                ? 'Reconnect Telnyx'
                : 'Connect Telnyx',
          icon: connected ? <Settings2 className="w-4 h-4" /> : <Plus className="w-4 h-4" />,
          onClick: () => setOpen(true),
          variant: 'primary',
        }}
      >
        {error && <StatusError message={error} retrying={retrying} onRetry={() => void load()} stale />}

        {loading ? (
          <div className="bg-slate-950 border border-slate-800/80 rounded-xl p-4 text-xs text-slate-400 flex items-center gap-2">
            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" /> Checking your Telnyx connection…
          </div>
        ) : connected ? (
          <div className="bg-slate-950 border border-slate-800/80 rounded-xl p-3 space-y-1.5">
            {/* The key is never printed, masked or otherwise. It proves
                nothing a reader can act on — "connected" already says the
                credential works — and a secret on screen is a secret in every
                screenshot and screen share of this page. */}
            <Fact label="From number" value={status!.fromNumber || 'none assigned'} mono />
            {status!.accountCount > 1 && (
              <Fact
                label="Accounts"
                value={`${status!.accountCount} saved · 1 active`}
              />
            )}
            <div className="pt-1.5 mt-1.5 border-t border-slate-800/80 space-y-1">
              <div className="flex items-center gap-1.5 text-xs text-emerald-400">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" /> Voice calling ready
              </div>
              {status!.hasMessaging ? (
                <div className="flex items-center gap-1.5 text-xs text-emerald-400">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" /> SMS messaging ready
                </div>
              ) : (
                <div className="flex items-start gap-1.5 text-xs text-amber-400 leading-relaxed">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  SMS unavailable — assign your number to a Telnyx Messaging Profile to enable texting
                </div>
              )}
              {status!.hasAssistant ? (
                <div className="flex items-center gap-1.5 text-xs text-emerald-400">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" /> AI assistant attached
                </div>
              ) : (
                <div className="flex items-start gap-1.5 text-xs text-amber-400 leading-relaxed">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  No AI assistant yet — create or attach one before the agent can take a call
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="bg-slate-950 border border-slate-800/80 rounded-xl p-4 text-xs text-slate-400 leading-relaxed">
            {saved ? (
              <>
                Credentials are saved but the connection is currently disconnected. Reconnect to let
                the AI agent place calls again.
              </>
            ) : (
              <>
                The AI voice agent runs on <span className="text-slate-200">your own</span> Telnyx
                account. Add your API key and the number to call from, then create or attach the
                assistant — after that, prompt and tone are edited on the Call Assistant page.
              </>
            )}
          </div>
        )}
      </IntegrationCard>

      {open && (
        <TelnyxConnectModal
          status={status!}
          onClose={() => setOpen(false)}
          onChange={() => {
            void load();
          }}
        />
      )}
    </>
  );
};
