import React from 'react';
import { progressText, type Progress, type StatusTone } from '../../utils/enrollmentList';

/** Pieces the Follow-ups page and a lead's step panel (EnrollmentDrawer) both show. */

/** Status pills: a soft tint, a hairline border, readable text and a dot of one hue. */
const STATUS_STYLES: Record<string, { pill: string; dot: string }> = {
  active: { pill: 'bg-green-500/10 text-green-300 border-green-500/25', dot: 'bg-green-400' },
  processing: { pill: 'bg-cyan-500/10 text-cyan-300 border-cyan-500/25', dot: 'bg-cyan-400' },
  waiting: { pill: 'bg-cyan-500/10 text-cyan-300 border-cyan-500/25', dot: 'bg-cyan-400' },
  paused: { pill: 'bg-amber-500/10 text-amber-300 border-amber-500/25', dot: 'bg-amber-400' },
  completed: { pill: 'bg-slate-500/10 text-slate-300 border-slate-500/25', dot: 'bg-slate-400' },
  stopped: { pill: 'bg-rose-500/10 text-rose-300 border-rose-500/25', dot: 'bg-rose-400' },
  inactive: { pill: 'bg-slate-500/10 text-slate-400 border-slate-500/25', dot: 'bg-slate-500' },
  archived: { pill: 'bg-zinc-500/10 text-zinc-400 border-zinc-500/25', dot: 'bg-zinc-400' },
};

export const StatusPill: React.FC<{ status: string; label?: string }> = ({ status, label }) => {
  const tone = STATUS_STYLES[status] ?? STATUS_STYLES.completed;
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap text-2xs font-semibold pl-2 pr-2.5 py-0.5 rounded-full border ${tone.pill}`}
    >
      <span aria-hidden className={`w-1.5 h-1.5 rounded-full ${tone.dot}`} />
      {label ?? status}
    </span>
  );
};

/** How far a lead is through its sequence, as words over one bar segment per step. */
export const StepProgress: React.FC<{ progress: Progress; tone: StatusTone }> = ({ progress, tone }) => {
  const { done, total } = progress;
  const fill = tone === 'active' || tone === 'waiting' ? 'bg-emerald-500' : tone === 'paused' ? 'bg-amber-400' : 'bg-slate-500';
  return (
    <div className="min-w-[104px] max-w-[160px]">
      <div className="text-xs text-slate-300 whitespace-nowrap">{progressText(progress)}</div>
      {total !== null && total > 0 && (
        <div aria-hidden className="mt-1.5 flex gap-0.5">
          {total <= 12 ? (
            Array.from({ length: total }, (_, i) => <span key={i} className={`h-1 flex-1 rounded-full ${i < done ? fill : 'bg-slate-800'}`} />)
          ) : (
            <span className="h-1 flex-1 rounded-full bg-slate-800 overflow-hidden">
              <span className={`block h-full ${fill}`} style={{ width: `${Math.round((done / total) * 100)}%` }} />
            </span>
          )}
        </div>
      )}
    </div>
  );
};

