import React, { useState } from 'react';
import { MessagesSquare } from 'lucide-react';
import { toast } from 'react-toastify';
import { messageFor } from '../../../lib/api';
import { integrationsApi, type IntegrationConnection } from '../../../utils/integrationsApi';
import { Button } from '../../common/Button';
import { formatDate } from '../../../lib/datetime';

interface Stored {
  on?: boolean;
  at?: string | null;
}

/**
 * The Slack card's switch for the assistant in channels. Off: an @mention in a channel gets a
 * private "message me directly" note. On: the assistant answers in a thread, for the whole channel
 * to read, so turning it on asks the admin to accept exactly that first.
 */
export const SlackChannelAssistantPanel: React.FC<{ connection: IntegrationConnection; canEdit: boolean; onChanged: () => void }> = ({
  connection,
  canEdit,
  onChanged,
}) => {
  const stored = ((connection.settings as { channelAssistant?: Stored }).channelAssistant ?? {}) as Stored;
  const on = stored.on === true;
  const [asking, setAsking] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [saving, setSaving] = useState(false);

  const save = async (next: boolean) => {
    setSaving(true);
    try {
      await integrationsApi.updateSettings(connection.id, { channelAssistant: next });
      toast.success(next ? 'The assistant now answers @mentions in channels.' : 'The assistant answers in direct messages only.');
      setAsking(false);
      setAgreed(false);
      onChanged();
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="rounded-lg border border-slate-800 bg-slate-900/40 p-3 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-white">
          <MessagesSquare className="w-4 h-4 text-slate-400" /> Assistant in channels
          <span className={`rounded-full px-2 py-0.5 text-2xs font-semibold ${on ? 'bg-emerald-500/15 text-emerald-300' : 'bg-slate-700/60 text-slate-300'}`}>
            {on ? 'On' : 'Off'}
          </span>
        </div>
        {canEdit &&
          (on ? (
            <Button size="sm" variant="ghost" onClick={() => void save(false)} loading={saving} disabled={saving}>
              Turn off
            </Button>
          ) : (
            !asking && (
              <Button size="sm" variant="outline" onClick={() => setAsking(true)}>
                Turn on
              </Button>
            )
          ))}
      </div>

      <p className="text-2xs text-slate-500">
        {on
          ? `Anyone in a channel with RealtyVA can @mention it, and it answers in a thread there that the whole channel can read, guests included. Channels shared with another company get no answers.${
              stored.at ? ` On since ${formatDate(stored.at)}.` : ''
            }`
          : 'Now an @mention in a channel gets a private note asking the person to message RealtyVA directly. Direct messages work either way.'}
      </p>

      {asking && !on && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/[0.06] p-3 space-y-2 text-2xs text-amber-100">
          <p>
            When this is on, anyone in a channel with RealtyVA can @mention it, and it answers in a thread in that channel.{' '}
            <strong>Everyone in the channel can read the answer, guests included</strong>: lead names, phone numbers, emails, notes and texts that the
            person who asked is allowed to see.
          </p>
          <p>
            Each person still links their own RealtyVA account first, the assistant does only what that person may do in RealtyVA, and every change still
            waits for their Approve. Use it in channels that only your team is in. In a channel shared with another company (Slack Connect) it never
            answers.
          </p>
          <label className="flex items-start gap-2 text-slate-200 cursor-pointer">
            <input type="checkbox" className="mt-0.5" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} disabled={saving} />
            <span>I understand that answers in a channel are visible to everyone in it.</span>
          </label>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setAsking(false)} disabled={saving}>
              Cancel
            </Button>
            <Button size="sm" onClick={() => void save(true)} disabled={!agreed || saving} loading={saving}>
              Turn on
            </Button>
          </div>
        </div>
      )}
    </section>
  );
};
