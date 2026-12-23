import React, { useCallback, useState } from 'react';
import { Ban, Check, ExternalLink, Flag, Loader2, MessageSquare, Minus, Phone, Repeat, X } from 'lucide-react';
import { useLiveQuery } from '../../lib/useLiveQuery';
import { phoneDisplay, progressOf, statusLine } from '../../utils/enrollmentList';
import { closeOutStatus, conditionLabel, JOINED_BY, stepHeading, stepPreview, stepStatus, type StepStatus, type StepTone } from '../../utils/enrollmentJourney';
import { leadHistory } from '../../utils/leadHistory';
import { getEnrollmentJourney, type Enrollment, type EnrollmentJourney, type JourneyStep } from '../../utils/sequencesApi';
import { formatDateTime } from '../../lib/datetime';
import { Drawer } from '../calendar/shared/Drawer';
import { Button } from '../common/Button';
import { LoadError } from '../common/LoadError';
import { LeadHistoryList } from '../leads/LeadHistory';
import { StatusPill, StepProgress } from './EnrollmentParts';

/**
 * A lead in a follow-up sequence, step by step: what each step did (sent and when, how the call ended,
 * skipped and why), the one it waits for now and when it is due or why it can't go, the steps still
 * ahead, the wait after the last one, and what happened while it was in the sequence. Opened from a
 * row of "Leads in sequences"; it reloads with the page, so a step that goes out shows here too.
 */

const MARKER: Record<StepTone, string> = {
  done: 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300',
  failed: 'bg-rose-500/15 border-rose-500/40 text-rose-300',
  skipped: 'bg-slate-500/10 border-slate-600 text-slate-400',
  current: 'bg-sky-500/15 border-sky-400 text-sky-200 ring-2 ring-sky-500/20',
  waiting: 'bg-amber-500/15 border-amber-400 text-amber-200 ring-2 ring-amber-500/20',
  upcoming: 'bg-slate-900 border-slate-700 text-slate-400',
  muted: 'bg-slate-900 border-slate-800 text-slate-600',
};

const CHIP: Record<StepTone, string> = {
  done: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/25',
  failed: 'bg-rose-500/10 text-rose-300 border-rose-500/25',
  skipped: 'bg-slate-500/10 text-slate-300 border-slate-500/25',
  current: 'bg-sky-500/10 text-sky-300 border-sky-500/25',
  waiting: 'bg-amber-500/10 text-amber-300 border-amber-500/25',
  upcoming: 'bg-slate-500/10 text-slate-400 border-slate-600/40',
  muted: 'bg-slate-500/5 text-slate-500 border-slate-700/40',
};

const markerIcon = (tone: StepTone, index: number) => {
  if (tone === 'done') return <Check className="w-3.5 h-3.5" />;
  if (tone === 'failed') return <X className="w-3.5 h-3.5" />;
  if (tone === 'skipped' || tone === 'muted') return <Minus className="w-3.5 h-3.5" />;
  return <span className="text-2xs font-bold tabular-nums">{index}</span>;
};

/** One row of the timeline: a marker on the line, the step, and what its side says. */
const TimelineRow: React.FC<{
  marker: React.ReactNode;
  tone: StepTone;
  heading: React.ReactNode;
  status: StepStatus;
  children?: React.ReactNode;
  last?: boolean;
}> = ({ marker, tone, heading, status, children, last }) => {
  const now = tone === 'current' || tone === 'waiting';
  return (
    <li className="relative pl-10 pb-4" aria-current={now ? 'step' : undefined}>
      {!last && <span aria-hidden className="absolute left-[13px] top-7 bottom-0 w-px bg-slate-800" />}
      <span aria-hidden className={`absolute left-0 top-0.5 w-7 h-7 rounded-full border flex items-center justify-center ${MARKER[tone]}`}>
        {marker}
      </span>
      <div className={`rounded-xl border px-3 py-2.5 ${now ? 'border-slate-700 bg-slate-950/70' : 'border-transparent'} ${tone === 'muted' ? 'opacity-70' : ''}`}>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-xs font-semibold text-slate-100">{heading}</span>
          <span className={`text-2xs font-semibold px-2 py-0.5 rounded-full border ${CHIP[tone]}`}>{status.label}</span>
        </div>
        {status.when && <div className="text-2xs text-slate-400 mt-1 tabular-nums">{status.when}</div>}
        {children}
        {status.detail && (
          <p className={`text-2xs mt-1.5 leading-relaxed break-words ${tone === 'waiting' ? 'text-amber-200' : tone === 'failed' ? 'text-rose-200' : 'text-slate-400'}`}>
            {status.detail}
          </p>
        )}
      </div>
    </li>
  );
};

const StepRow: React.FC<{ step: JourneyStep; status: StepStatus; last: boolean }> = ({ step, status, last }) => {
  const condition = conditionLabel(step.onlyIf);
  const preview = stepPreview(step);
  const Icon = step.channel === 'voice' ? Phone : MessageSquare;
  return (
    <TimelineRow
      marker={markerIcon(status.tone, step.index)}
      tone={status.tone}
      last={last}
      heading={
        <span className="inline-flex items-center gap-1.5">
          <Icon aria-hidden className="w-3.5 h-3.5 text-slate-400" />
          Step {step.index} · {stepHeading(step)}
        </span>
      }
      status={status}
    >
      {condition && <div className="text-2xs text-slate-400 mt-1">{condition}</div>}
      {preview && <p className="text-2xs text-slate-300 mt-1.5 line-clamp-2 break-words" title={preview}>{preview}</p>}
    </TimelineRow>
  );
};

/** The panel's body, from the loaded steps; split from the loading so it can be rendered on its own. */
export const JourneyView: React.FC<{
  journey: EnrollmentJourney;
  /** The row as the list has it: newer than the steps between two reloads. */
  enrollment: Enrollment;
  now: number;
  sequenceOff: boolean;
}> = ({ journey, enrollment: e, now, sequenceOff }) => {
  const line = statusLine(e, now, sequenceOff);
  // Counted from the steps shown below, so the two always agree.
  const ran = journey.steps.filter((s) => s.state === 'done' || s.state === 'failed' || s.state === 'skipped').length;
  const progress = { ...progressOf(e, journey.steps.length), done: ran };
  // Blocked: the reason is said once, on the step it holds up.
  const detail = e.phase === 'blocked' && line.label === 'Blocked' ? `Step ${e.currentStep} can't go out yet: see why below.` : line.detail;
  const close = closeOutStatus(journey.closeOut, now);
  const history = leadHistory(journey.events);
  return (
    <div className="space-y-5">
      <section className="bg-slate-950/60 border border-slate-800 rounded-xl p-4 space-y-3" aria-label="Where this lead stands">
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill status={line.tone} label={line.label} />
          <span className={`text-xs ${line.optedOut ? 'text-rose-300' : 'text-slate-300'}`}>
            {line.optedOut && <Ban aria-hidden className="inline w-3 h-3 mr-1 -mt-0.5" />}
            {detail}
          </span>
        </div>
        <dl className="grid grid-cols-2 gap-3 text-xs">
          <div>
            <dt className="text-2xs text-slate-500 mb-1">Progress</dt>
            <dd>
              <StepProgress progress={progress} tone={line.tone} />
            </dd>
          </div>
          <div>
            <dt className="text-2xs text-slate-500 mb-1">Joined</dt>
            <dd className="text-slate-300">
              {formatDateTime(e.enrolledAt, { dateStyle: 'medium', timeStyle: 'short' })}
              <span className="block text-2xs text-slate-500">{JOINED_BY[e.enrolledBy] ?? ''}</span>
            </dd>
          </div>
        </dl>
        {journey.sequence.status === 'archived' && <p className="text-2xs text-slate-400">This sequence was deleted. Its steps are shown as they were.</p>}
      </section>

      <section aria-label="Steps">
        <h4 className="text-xs font-bold text-slate-200 mb-3">Steps</h4>
        {journey.steps.length === 0 ? (
          <p className="text-xs text-slate-500">This sequence has no steps.</p>
        ) : (
          <ol>
            {journey.steps.map((s) => (
              <StepRow key={s.id ?? s.index} step={s} status={stepStatus(s, e, now, sequenceOff)} last={false} />
            ))}
            <TimelineRow marker={<Flag className="w-3.5 h-3.5" />} tone={close.status.tone} heading="If they never reply" status={close.status} last>
              <p className="text-2xs text-slate-400 mt-1 leading-relaxed">{close.text}</p>
            </TimelineRow>
          </ol>
        )}
      </section>

      <section aria-label="What happened">
        <h4 className="text-xs font-bold text-slate-200 mb-1">What happened</h4>
        <p className="text-2xs text-slate-500 mb-3">Everything while this lead was in the sequence, newest first.</p>
        <LeadHistoryList items={history} />
      </section>
    </div>
  );
};

export const EnrollmentDrawer: React.FC<{
  id: string;
  /** The row clicked, from the list: shown at once while its steps load. Missing when opened from a link. */
  row?: Enrollment | null;
  now: number;
  /** Whether a sequence is switched off, by its code: nothing goes out, the lead waits where it is. */
  isOff: (sequenceCode: string | null) => boolean;
  /** Remove from this sequence: the page's own confirm and stop. Left out for someone who may not. */
  onRemove?: (e: Enrollment) => Promise<void>;
  onOpenLead: (leadId: string) => void;
  onClose: () => void;
}> = ({ id, row, now, isOff, onRemove, onOpenLead, onClose }) => {
  const fetcher = useCallback(() => getEnrollmentJourney(id), [id]);
  const query = useLiveQuery<EnrollmentJourney>(fetcher, { baseIntervalMs: 15_000 });
  const [removing, setRemoving] = useState(false);
  // Once loaded, the panel's own copy: its steps were worked out from it.
  const e = query.data?.enrollment ?? row ?? null;
  const live = e?.status === 'active' || e?.status === 'paused';
  const sequenceOff = isOff(e?.sequenceCode ?? null);

  const remove = async () => {
    if (!onRemove || !e) return;
    setRemoving(true);
    try {
      await onRemove(e);
      query.refresh();
    } finally {
      setRemoving(false);
    }
  };

  return (
    <Drawer
      icon={Repeat}
      title={e?.leadName ?? 'Lead in a sequence'}
      hint={e ? [phoneDisplay(e.leadPhone), e.sequenceName ?? 'A deleted sequence'].filter(Boolean).join(' · ') : 'Loading…'}
      actions={
        e && (
          <Button variant="outline" size="sm" icon={<ExternalLink />} onClick={() => onOpenLead(e.leadId)}>
            Open lead
          </Button>
        )
      }
      onClose={onClose}
    >
      {query.data && e ? (
        <div className="space-y-5">
          <JourneyView journey={query.data} enrollment={e} now={now} sequenceOff={sequenceOff} />
          {onRemove && live && (
            <div className="border-t border-slate-800 pt-4">
              <Button variant="danger-soft" size="sm" onClick={() => void remove()} loading={removing}>
                Remove from this sequence
              </Button>
              <p className="text-2xs text-slate-500 mt-1.5">No more steps go to this lead from this sequence.</p>
            </div>
          )}
        </div>
      ) : query.error ? (
        <LoadError title="Couldn't load this lead's steps" message={query.error} onRetry={query.refresh} retrying={query.refreshing} />
      ) : (
        <div className="flex items-center justify-center gap-2 py-16 text-xs text-slate-400">
          <Loader2 className="w-4 h-4 animate-spin" /> Loading steps…
        </div>
      )}
    </Drawer>
  );
};
