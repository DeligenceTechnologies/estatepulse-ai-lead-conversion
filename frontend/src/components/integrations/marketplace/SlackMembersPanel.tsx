import React, { useCallback, useEffect, useState } from 'react';
import { Unlink, Users } from 'lucide-react';
import { toast } from 'react-toastify';
import { messageFor } from '../../../lib/api';
import { formatDate } from '../../../lib/datetime';
import { describeSlackAccount, slackApi, type SlackLinkedMember } from '../../../utils/slackApi';
import { Button } from '../../common/Button';
import { SlackAccountPanel } from '../../slack/SlackAccountPanel';

/**
 * On the Slack card: the office's one workspace is above (connected by an admin); this is the
 * people. Each member links their own Slack account; admins see who did and can unlink someone
 * (offboarding, a wrong account), but can never link anyone's Slack account for them.
 */
export const SlackMembersPanel: React.FC<{ canEdit: boolean }> = ({ canEdit }) => {
  const [members, setMembers] = useState<SlackLinkedMember[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    slackApi
      .members()
      .then((r) => {
        setMembers(r.members);
        setError(null);
      })
      .catch((e) => setError(messageFor(e)));
  }, []);
  useEffect(load, [load]);

  const unlink = async (m: SlackLinkedMember) => {
    setBusy(m.userId);
    try {
      await slackApi.unlinkMember(m.userId);
      toast.success(`${m.name}’s Slack account is unlinked.`);
      setConfirming(null);
      load();
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="rounded-lg border border-slate-800 bg-slate-900/40 p-3 space-y-3">
      <SlackAccountPanel />

      <div className="border-t border-slate-800 pt-3 space-y-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-white">
          <Users className="w-4 h-4 text-slate-400" /> Team members linked
          {members && <span className="rounded-full px-2 py-0.5 text-2xs font-semibold bg-slate-700/60 text-slate-300">{members.length}</span>}
        </div>
        <p className="text-2xs text-slate-500">
          Everyone links their own Slack account by sending the RealtyVA app a message in Slack: it replies with a link. People who can open this page can
          also use Connect above. Their Slack email can be different from their RealtyVA email. Invite people to this Slack workspace from Slack itself.
        </p>

        {error && <p className="text-2xs text-rose-300">{error}</p>}
        {members && members.length === 0 && <p className="text-2xs text-slate-400">Nobody has linked a Slack account yet.</p>}
        {members && members.length > 0 && (
          <ul className="divide-y divide-slate-800/80">
            {members.map((m) => (
              <li key={m.userId} className="py-2 flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0 text-2xs">
                  <p className="text-xs text-slate-200 truncate">
                    {m.name}
                    {!m.active && <span className="ml-1.5 text-amber-300">(inactive)</span>}
                  </p>
                  <p className="text-slate-500 truncate">
                    {m.email} → Slack: <span className="text-slate-300">{describeSlackAccount(m)}</span>
                  </p>
                  <p className="text-slate-500">
                    {m.method === 'slack_sign_in' ? 'Confirmed with Slack sign-in' : 'Matched by email'}
                    {!m.sameEmail && m.slackEmail ? ' · different email' : ''} · since {formatDate(m.linkedAt)}
                  </p>
                </div>
                {canEdit &&
                  (confirming === m.userId ? (
                    <div className="flex gap-1.5">
                      <Button size="sm" variant="danger-soft" icon={<Unlink />} onClick={() => void unlink(m)} loading={busy === m.userId}>
                        Unlink
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setConfirming(null)} disabled={busy === m.userId}>
                        Keep
                      </Button>
                    </div>
                  ) : (
                    <Button size="sm" variant="ghost" icon={<Unlink />} onClick={() => setConfirming(m.userId)} aria-label={`Unlink ${m.name}’s Slack account`}>
                      Unlink
                    </Button>
                  ))}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
};
