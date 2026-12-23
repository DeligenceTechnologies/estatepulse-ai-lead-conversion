import React, { useState } from 'react';
import type { OutreachChoice, OutreachConfig } from '../../utils/outreachApi';
import { SheetError, SheetModal } from '../common/SheetModal';
import { OutreachPicker, PICK_FIRST, initialLaunch, launchChoice, launchProblem } from './OutreachPicker';
import { Button } from '../common/Button';
import { rejoinLine } from '../../utils/leadReview';

/**
 * Approve, and choose what happens next: call now, call from a time in a chosen
 * zone, or save them into Leads without calling (Leads → Saved only).
 * Nothing is picked to begin with. Calls are paced by the organization's limits
 * and kept inside each lead's contact window.
 */
export const ApproveOutreachModal: React.FC<{
  count: number;
  /** Flagged rows on screen that are not selected: they stay in review. */
  flaggedLeftOut: number;
  /** Selected leads whose follow-up sequence was taken away: approving puts them back in one instead. */
  rejoining?: number;
  config: OutreachConfig;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: (choice: OutreachChoice) => void;
}> = ({ count, flaggedLeftOut, rejoining = 0, config, busy, error, onClose, onConfirm }) => {
  const [launch, setLaunch] = useState(() => initialLaunch(config));

  return (
    <SheetModal title={`Approve ${count} lead${count === 1 ? '' : 's'}`} subtitle="Choose what happens once they are approved." onClose={busy ? () => undefined : onClose}>
      <OutreachPicker config={config} value={launch} onChange={setLaunch} title="After approving" allowSave />

      <div className="text-2xs text-slate-400 space-y-0.5">
        <div>
          <span className="text-slate-200 font-semibold">{count}</span> selected to approve.
          {flaggedLeftOut > 0 && (
            <>
              {' '}
              <span className="text-amber-300 font-semibold">{flaggedLeftOut}</span> flagged row{flaggedLeftOut === 1 ? '' : 's'} not selected stay
              {flaggedLeftOut === 1 ? 's' : ''} in review.
            </>
          )}
        </div>
        {launch.mode !== 'save' && (
          <div>Leads that opted out, have no dialable phone or are already being worked are approved but not contacted.</div>
        )}
        {launch.mode !== 'save' && rejoining > 0 && <div className="text-slate-300">{rejoinLine(rejoining, count)}</div>}
      </div>

      {error && <SheetError message={error} />}

      <div className="flex flex-wrap items-center justify-end gap-2">
        {launch.mode === null && <span className="text-2xs text-slate-400 mr-auto">{PICK_FIRST}</span>}
        <Button variant="secondary" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button disabled={launchProblem(launch) !== null} loading={busy} onClick={() => onConfirm(launchChoice(launch))}>
          {launch.mode === 'now'
            ? 'Approve and call now'
            : launch.mode === 'scheduled'
              ? 'Approve and schedule'
              : launch.mode === 'save'
                ? `Approve ${count} (save only)`
                : 'Approve'}
        </Button>
      </div>
    </SheetModal>
  );
};
