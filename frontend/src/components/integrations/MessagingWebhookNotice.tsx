import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { toast } from 'react-toastify';
import { errorText } from '../../lib/api';
import { confirmToast } from '../../lib/toast';
import { getMessagingWebhook, pointMessagingWebhook, type MessagingWebhookCheck } from '../../utils/assistantApi';
import { Button } from '../common/Button';
import { CopyField } from './customwebhook/CopyField';

/** What the warning says for each state. Kept apart from the component so the words can be tested. */
export function webhookNoticeText(check: Pick<MessagingWebhookCheck, 'state' | 'profileName' | 'currentHost'>): { title: string; body: string } | null {
  const profile = check.profileName ? `"${check.profileName}"` : 'your number is on';
  if (check.state === 'none') {
    return {
      title: 'Replies and STOP texts are not reaching RealtyVA',
      body: `The Telnyx messaging profile ${profile} has no address to send incoming texts to, so a lead's reply or STOP is lost. Calls are not affected.`,
    };
  }
  if (check.state === 'elsewhere') {
    return {
      title: 'Replies and STOP texts are going to another system',
      body: `The Telnyx messaging profile ${profile} sends incoming texts to ${check.currentHost || 'another address'}, not to RealtyVA. A lead's reply or STOP never arrives here, so the AI cannot answer and an opt-out is not recorded. Calls are not affected.`,
    };
  }
  return null;
}

/**
 * Shown under a connected phone line when its messaging profile does not deliver incoming texts to
 * this app (QA M-2). Says what is wrong and offers both ways out: one click here, or the address to
 * paste in Telnyx. Another system's address is replaced only after the user confirms.
 */
export const MessagingWebhookNotice: React.FC<{ watch: string; canEdit?: boolean }> = ({ watch, canEdit = true }) => {
  const [check, setCheck] = useState<MessagingWebhookCheck | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    getMessagingWebhook()
      .then(setCheck)
      // No warning when it cannot be read: a wrong alarm is worse than none here.
      .catch(() => setCheck(null));
  }, []);
  useEffect(load, [load, watch]);

  const text = check && webhookNoticeText(check);
  if (!check || !text) return null;

  const fix = async () => {
    const replacing = check.state === 'elsewhere';
    if (replacing) {
      const ok = await confirmToast(
        `Send this number's incoming texts to RealtyVA? They go to ${check.currentHost || 'another address'} now. That system will stop receiving texts from every number on this messaging profile.`,
        'Yes, send them to RealtyVA',
      );
      if (!ok) return;
    }
    setBusy(true);
    try {
      setCheck(await pointMessagingWebhook(replacing));
      toast.success('Done. Replies and STOP texts now reach RealtyVA.');
    } catch (e) {
      toast.error(errorText(e, 'Could not change where replies go. Nothing was changed.'));
      load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="alert" data-testid="messaging-webhook-notice" className="bg-amber-500/10 border border-amber-500/40 rounded-xl px-4 py-3 space-y-2.5">
      <div className="flex items-start gap-2">
        <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
        <div className="min-w-0">
          <p className="text-xs font-bold text-amber-200">{text.title}</p>
          <p className="text-2xs text-slate-300 leading-relaxed mt-0.5">{text.body}</p>
        </div>
      </div>
      {canEdit && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" loading={busy} disabled={busy} onClick={() => void fix()}>
            Send replies to RealtyVA
          </Button>
          <span className="text-2xs text-slate-400">
            {check.state === 'elsewhere' ? 'You will be asked to confirm first.' : 'Nothing else is using this setting.'}
          </span>
        </div>
      )}
      {check.expectedUrl && (
        <div className="space-y-1">
          <p className="text-2xs text-slate-400">
            Or set it yourself: in Telnyx open Messaging → Messaging Profiles → {check.profileName || 'your profile'} → Inbound → Webhook URL, and paste this address.
            {check.state === 'elsewhere' && ' If another system needs to keep that profile, put this number on its own profile instead (Advanced settings).'}
          </p>
          <CopyField label="Address for incoming texts" value={check.expectedUrl} />
        </div>
      )}
    </div>
  );
};
