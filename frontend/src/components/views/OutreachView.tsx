import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { RefreshCw, Rocket } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { friendly } from '../../lib/api';
import { useLiveQuery } from '../../lib/useLiveQuery';
import { listOutreachBatches, outreachSchedulingEnabled } from '../../utils/outreachApi';
import { IconButton } from '../common/Button';
import { LoadError } from '../common/LoadError';
import { PageLoader } from '../common/PageLoader';
import { LaunchCard } from '../outreach/LaunchCard';
import { SendLineNote, useNoSendLine } from '../common/SendLineNote';

const card = 'bg-slate-900/60 border border-slate-800 rounded-2xl';

/**
 * Outreach: every bulk launch (a file, Import Review, a connected app, Needs review, Saved only), newest
 * first, with what came of its leads: talked, voicemail, no answer, failed, waiting, booked; a launch's
 * leads one click away; a scheduled one moved or canceled here. Forms and webhooks call each lead as it
 * arrives, so they are not launches: their calls are in Call History.
 */
export const OutreachView: React.FC = () => {
  const { can } = useAuth();
  const canChange = can('import.approve');
  // With no phone line nothing on this page moves: say so once, at the top, and on each waiting launch.
  const noLine = useNoSendLine(can('followup.view'));
  // A server with scheduling off has no launches to show (its routes answer 404).
  const [enabled, setEnabled] = useState<boolean | null>(null);
  useEffect(() => {
    void outreachSchedulingEnabled()
      .then(setEnabled)
      .catch(() => setEnabled(true));
  }, []);

  const fetcher = useCallback(() => friendly(listOutreachBatches()), []);
  const { data, error, refresh, refreshing } = useLiveQuery(fetcher, { baseIntervalMs: 10_000, maxIntervalMs: 60_000, enabled: enabled === true });

  return (
    <div className="p-6 space-y-6 max-w-6xl mx-auto text-slate-100">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-white tracking-tight">Outreach</h2>
          <p className="text-xs text-slate-400">
            Every batch of leads you started or scheduled, and what came of each lead: who talked, who didn't pick up, which calls failed, and who is still waiting.
          </p>
        </div>
        {enabled && <IconButton size="sm" variant="outline" onClick={refresh} aria-label="Refresh" icon={<RefreshCw className={refreshing ? 'animate-spin' : ''} />} />}
      </div>

      {enabled === false ? (
        <div className={`${card} p-10 text-center space-y-2`}>
          <Rocket className="w-6 h-6 mx-auto text-slate-500" />
          <p className="text-sm text-slate-300">Starting and scheduling leads in bulk is not switched on for this account.</p>
          <p className="text-xs text-slate-500">
            Every call is still in <Link to="/calls" className="text-emerald-400 hover:underline">Call History</Link>.
          </p>
        </div>
      ) : error && !data ? (
        <LoadError title="Couldn't load your outreach" message={error} onRetry={refresh} retrying={refreshing} />
      ) : !data ? (
        <PageLoader label="Loading outreach" />
      ) : data.length === 0 ? (
        <div className={`${card} p-10 text-center space-y-2`}>
          <Rocket className="w-6 h-6 mx-auto text-slate-500" />
          <p className="text-sm text-slate-300">Nothing started yet.</p>
          <p className="text-xs text-slate-500 max-w-lg mx-auto">
            When you import a file, approve leads in bulk, or start leads from <Link to="/leads?tab=saved" className="text-emerald-400 hover:underline">Leads → Saved only</Link>,
            choose Start now or Schedule and the batch shows up here with every call's result.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {error && <LoadError variant="inline" message={error} onRetry={refresh} retrying={refreshing} />}
          {noLine && <SendLineNote block={noLine} after="Leads waiting below are called once it is fixed." />}
          {data.map((b) => (
            <LaunchCard key={b.id} batch={b} canChange={canChange} onChanged={refresh} noLine={noLine !== null} />
          ))}
          <p className="text-2xs text-slate-500 text-center pt-2">
            {data.length >= 50 ? 'Showing the 50 latest. ' : ''}Leads from forms and webhooks are called one by one as they arrive; their calls are in{' '}
            <Link to="/calls" className="text-emerald-400 hover:underline">
              Call History
            </Link>
            .
          </p>
        </div>
      )}
    </div>
  );
};
