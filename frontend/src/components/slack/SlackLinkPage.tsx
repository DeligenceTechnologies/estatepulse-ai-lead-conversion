import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { CheckCircle2, Link2, Loader2, XCircle } from 'lucide-react';
import { apiFetch, messageFor } from '../../lib/api';
import { AuthLayout } from '../auth/AuthLayout';
import { Button } from '../common/Button';

type Phase = 'loading' | 'ready' | 'linking' | 'linked' | 'failed';

/**
 * Where the bot's "Link my account" button in a Slack DM lands. Signed in (RequireAuth brings the
 * person back here after logging in). One click links the Slack account to this RealtyVA user; the
 * server checks the link is fresh, for this office, and that the Slack email is this user's email.
 */
export const SlackLinkPage: React.FC = () => {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const token = params.get('token') ?? '';
  const [phase, setPhase] = useState<Phase>('loading');
  const [workspace, setWorkspace] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) {
      setError('This link is missing its code. Send the RealtyVA app a message in Slack to get a new one.');
      setPhase('failed');
      return;
    }
    apiFetch<{ workspace: string; linked: boolean }>(`/v1/slack/link?token=${encodeURIComponent(token)}`, { auth: true })
      .then((r) => {
        setWorkspace(r.workspace);
        setPhase(r.linked ? 'linked' : 'ready');
      })
      .catch((e) => {
        setError(messageFor(e));
        setPhase('failed');
      });
  }, [token]);

  const link = async () => {
    setPhase('linking');
    try {
      const r = await apiFetch<{ workspace: string }>('/v1/slack/link', { method: 'POST', body: { token }, auth: true });
      setWorkspace(r.workspace);
      setPhase('linked');
    } catch (e) {
      setError(messageFor(e));
      setPhase('failed');
    }
  };

  const where = workspace ? <strong className="text-white">{workspace}</strong> : 'your Slack workspace';

  return (
    <AuthLayout title="Slack" subtitle="Chat with RealtyVA in Slack" footer={null}>
      <div className="text-center space-y-3" role="status" aria-live="polite" data-phase={phase}>
        <div className="flex justify-center">
          {phase === 'loading' || phase === 'linking' ? (
            <Loader2 className="w-6 h-6 text-emerald-400 animate-spin" />
          ) : phase === 'linked' ? (
            <CheckCircle2 className="w-6 h-6 text-emerald-400" />
          ) : phase === 'failed' ? (
            <XCircle className="w-6 h-6 text-rose-400" />
          ) : (
            <Link2 className="w-6 h-6 text-sky-400" />
          )}
        </div>

        {phase === 'ready' || phase === 'linking' ? (
          <>
            <h2 className="text-base font-bold text-white">Link your Slack account</h2>
            <p className="text-sm text-slate-400">
              The RealtyVA assistant will answer you in a direct message in {where}, as you: it sees what you can see in RealtyVA, and asks before it changes
              anything.
            </p>
            <div className="flex justify-center gap-2 pt-2">
              <Button onClick={() => void link()} loading={phase === 'linking'} disabled={phase === 'linking'}>
                Link my account
              </Button>
              <Button variant="secondary" onClick={() => navigate('/assistant')} disabled={phase === 'linking'}>
                Not now
              </Button>
            </div>
          </>
        ) : phase === 'linked' ? (
          <>
            <h2 className="text-base font-bold text-white">You’re linked</h2>
            <p className="text-sm text-slate-400">Go back to Slack and send RealtyVA a message in {where}.</p>
            <div className="flex justify-center pt-2">
              <Button variant="secondary" onClick={() => navigate('/assistant')}>
                Open RealtyVA
              </Button>
            </div>
          </>
        ) : phase === 'failed' ? (
          <>
            <h2 className="text-base font-bold text-white">Could not link your account</h2>
            <p className="text-sm text-slate-400">{error}</p>
            <div className="flex justify-center pt-2">
              <Button variant="secondary" onClick={() => navigate('/assistant')}>
                Open RealtyVA
              </Button>
            </div>
          </>
        ) : (
          <p className="text-sm text-slate-400">Checking the link…</p>
        )}
      </div>
    </AuthLayout>
  );
};
