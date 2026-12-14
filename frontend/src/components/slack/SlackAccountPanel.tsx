import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, ExternalLink, Link2, Unlink } from 'lucide-react';
import { toast } from 'react-toastify';
import { messageFor } from '../../lib/api';
import { formatDate } from '../../lib/datetime';
import { describeSlackAccount, goToSlackSignIn, slackApi, slackWorkspaceUrl, type SlackStatus } from '../../utils/slackApi';
import { Button, buttonClass } from '../common/Button';

/**
 * The signed-in person's own Slack account, on the Slack card in Integrations: one per person,
 * linked by them alone, separate from the office's workspace above it. Members who cannot open
 * Integrations link theirs from the link the RealtyVA app sends when they message it in Slack.
 */
export const SlackAccountPanel: React.FC = () => {
  const [status, setStatus] = useState<SlackStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'connect' | 'unlink' | null>(null);
  const [confirmingUnlink, setConfirmingUnlink] = useState(false);

  const load = useCallback(() => {
    slackApi
      .status()
      .then((s) => {
        setStatus(s);
        setError(null);
      })
      .catch((e) => setError(messageFor(e)));
  }, []);
  useEffect(load, [load]);

  const connect = async () => {
    setBusy('connect');
    try {
      await goToSlackSignIn();
    } catch (e) {
      toast.error(messageFor(e));
      setBusy(null);
    }
  };

  const unlink = async () => {
    setBusy('unlink');
    try {
      await slackApi.unlinkSelf();
      toast.success('Your Slack account is unlinked. The assistant no longer answers it, and your alerts stop going there.');
      setConfirmingUnlink(false);
      load();
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setBusy(null);
    }
  };

  if (error) return <p className="text-xs text-rose-300">{error}</p>;
  if (!status) return <p className="text-xs text-slate-500">Loading your Slack account…</p>;

  const w = status.workspace;
  if (!w) {
    return (
      <p className="text-xs text-slate-400" data-state="no-workspace">
        Your office has not connected Slack yet. Once an admin connects it in Integrations, you can link your own Slack account here.
      </p>
    );
  }

  const link = status.link;
  const workspaceUrl = slackWorkspaceUrl(w);

  return (
    <section className="space-y-2" data-state={link ? 'linked' : 'not-linked'} aria-label="Your Slack account">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-white flex items-center gap-1.5">
            <img src="/logos/slack.svg" alt="" width={14} height={14} /> Your Slack account
            {link ? (
              <span className="rounded-full px-2 py-0.5 text-2xs font-semibold bg-emerald-500/15 text-emerald-300 inline-flex items-center gap-1">
                <CheckCircle2 className="w-3 h-3" /> Linked
              </span>
            ) : (
              <span className="rounded-full px-2 py-0.5 text-2xs font-semibold bg-slate-700/60 text-slate-300">Not linked</span>
            )}
          </p>
          <p className="text-2xs text-slate-500 mt-0.5">
            Workspace: <span className="text-slate-300">{w.name}</span>
            {!w.connected && <span className="text-amber-300"> · waiting for an admin to reconnect it</span>}
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {!link && status.signIn && w.connected && (
            <Button size="sm" icon={<Link2 />} onClick={() => void connect()} loading={busy === 'connect'} disabled={busy !== null}>
              Connect my Slack account
            </Button>
          )}
          {link && workspaceUrl && (
            <a href={workspaceUrl} target="_blank" rel="noopener noreferrer" className={buttonClass({ size: 'sm', variant: 'secondary' })}>
              <ExternalLink className="w-3.5 h-3.5" /> Open Slack
            </a>
          )}
          {link && !confirmingUnlink && (
            <Button size="sm" variant="ghost" icon={<Unlink />} onClick={() => setConfirmingUnlink(true)} disabled={busy !== null}>
              Unlink
            </Button>
          )}
          {link && confirmingUnlink && (
            <>
              <Button size="sm" variant="danger-soft" icon={<Unlink />} onClick={() => void unlink()} loading={busy === 'unlink'}>
                Unlink
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmingUnlink(false)} disabled={busy !== null}>
                Keep
              </Button>
            </>
          )}
        </div>
      </div>

      {link ? (
        <div className="text-2xs text-slate-400 space-y-1">
          <p>
            Linked as <span className="text-slate-200">{describeSlackAccount(link)}</span> since {formatDate(link.linkedAt)}
            {link.method === 'slack_sign_in' ? ', confirmed with Slack sign-in.' : ', matched by your email.'}
          </p>
          {confirmingUnlink && <p className="text-amber-200">Unlink? The assistant stops answering this Slack account, and your alerts stop going to it.</p>}
        </div>
      ) : (
        <div className="text-2xs text-slate-400 space-y-1">
          {status.signIn ? (
            <p>
              Sign in to Slack once to link it. Your Slack email can be different from your RealtyVA email: you’ll see both and confirm.
            </p>
          ) : (
            <p>Send the RealtyVA app a message in Slack: it replies with a link that works when your Slack email is your RealtyVA email.</p>
          )}
        </div>
      )}
    </section>
  );
};
