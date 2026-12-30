import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { toast } from 'react-toastify';
import { errorText } from '../../lib/api';
import { TEXTS_HEALTH } from '../../utils/callAssistantCopy';
import { getSmsConversation, retryTextsMove, TEXTS_HEALTH_CHANGED, type TextsHealth } from '../../utils/smsConversationApi';
import { Button } from '../common/Button';

/**
 * After the AI in use was switched, its texts move too. When that did not finish, this stays on
 * the Call Assistant page (it is read from the server, so a refresh does not lose it) until
 * "Try again" works: nobody should find out from a lead that the wrong AI answered.
 *
 * `watch` changes when the AI in use does, so the state is read again.
 */
export function TextsHealthWarning({ watch }: { watch: string }) {
  const [health, setHealth] = useState<TextsHealth | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    getSmsConversation()
      .then((s) => setHealth(s.health ?? null))
      // Unknown is not shown as a problem; the next load tries again.
      .catch(() => undefined);
  }, []);

  useEffect(load, [load, watch]);
  useEffect(() => {
    window.addEventListener(TEXTS_HEALTH_CHANGED, load);
    return () => window.removeEventListener(TEXTS_HEALTH_CHANGED, load);
  }, [load]);

  const kind = health?.leftBehind ? 'leftBehind' : health?.notCleaned ? 'notCleaned' : null;
  if (!kind) return null;
  const copy = TEXTS_HEALTH[kind];

  const retry = async () => {
    setBusy(true);
    try {
      const s = await retryTextsMove();
      setHealth(s.health ?? null);
      if (!s.health?.leftBehind && !s.health?.notCleaned) toast.success(copy.done);
    } catch (e) {
      toast.error(errorText(e, 'That did not work. Wait a minute and try again.'));
      load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="alert" data-testid="texts-health-warning" className="bg-amber-500/10 border border-amber-500/40 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-3">
      <div className="min-w-0 flex-1">
        <p className="text-xs font-bold text-amber-200 flex items-center gap-1.5">
          <AlertTriangle className="w-4 h-4 shrink-0" /> {copy.title}
        </p>
        <p className="text-2xs text-slate-300 leading-relaxed mt-0.5">{copy.body}</p>
      </div>
      <Button size="sm" loading={busy} disabled={busy} onClick={() => void retry()}>
        Try again
      </Button>
    </div>
  );
}
