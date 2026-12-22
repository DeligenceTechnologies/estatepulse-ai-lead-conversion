import React from 'react';
import { Archive, CalendarClock, Clock, Gauge, ListChecks, PhoneCall, Settings2 } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { pathForView } from '../../context/AppContext';
import { earliestStart, upcoming, wallClockNow, type OutreachChoice, type OutreachConfig, type OutreachMode } from '../../utils/outreachApi';
import { TimezoneSelect } from '../common/TimezoneSelect';
import { Button } from '../common/Button';
import { hoursLine, paceLine, paceOf, startLine, wallLabel } from '../../utils/callPlanCopy';

const field = 'bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-600';

/** What the person picked: call now, call from a time, save without calling, or nothing yet (null). */
export type LaunchMode = OutreachMode | 'save';

export interface Launch {
  mode: LaunchMode | null;
  date: string;
  time: string;
  timeZone: string;
}

/**
 * Nothing is picked to begin with: calling many real people is a choice someone makes on purpose,
 * never a default they forgot to change. The date and time start at the earliest start, ready if
 * they pick Schedule.
 */
export const initialLaunch = (config: OutreachConfig): Launch => ({ mode: null, timeZone: config.timeZone, ...earliestStart(config.timeZone) });

/** The choice to send. Only once something is picked (launchProblem says so first). */
export const launchChoice = (l: Launch): OutreachChoice => {
  if (l.mode === 'scheduled') return { mode: 'scheduled', date: l.date, time: l.time, timeZone: l.timeZone };
  if (l.mode === null) throw new Error('launchChoice: nothing picked yet');
  return { mode: l.mode };
};

/** Shown where the button is while nothing is picked. */
export const PICK_FIRST = 'Choose what happens to these leads first.';

/** Why this launch cannot be sent as it is, or null. The server checks the time again. */
export function launchProblem(l: Launch): string | null {
  if (l.mode === null) return PICK_FIRST;
  if (l.mode === 'now' || l.mode === 'save') return null;
  if (!l.date || !l.time) return 'Pick a date and a time.';
  if (`${l.date} ${l.time}` <= wallClockNow(l.timeZone)) return `That time has already passed in ${l.timeZone}. Pick a later one.`;
  return null;
}

/**
 * "When to call these leads" for many leads at once: start now, at a date and
 * time in a chosen zone, or (with `allowSave`) save them without calling, to be
 * started later from Leads → Saved only. Nothing is picked to begin with.
 * Below it, "What happens" says it in the office's own numbers: how many calls
 * go out at a time and why (the call limit less the lines kept free for new
 * leads), when each lead may be called, and where each of those is changed
 * (the Call Assistant cards).
 */
export const OutreachPicker: React.FC<{
  config: OutreachConfig;
  value: Launch;
  onChange: (l: Launch) => void;
  title?: string;
  /** Offer "Save without calling" (imports and approvals; not when starting leads that are already saved). */
  allowSave?: boolean;
}> = ({ config, value, onChange, title, allowSave = false }) => {
  // With the third card the question is no longer only "when".
  const heading = title ?? (allowSave ? 'What happens to these leads' : 'When to call these leads');
  const navigate = useNavigate();
  /** A link to one Call Assistant card: the page scrolls to it and points it out. */
  const card = (id: 'contact-window' | 'call-capacity' | 'call-pacing', label: string) => (
    <Button variant="link" onClick={() => navigate({ pathname: pathForView('ai_settings'), hash: id })} title={`Open Call Assistant → ${label}`}>
      {label}
    </Button>
  );
  const set = (patch: Partial<Launch>) => onChange({ ...value, ...patch });
  /** Clicks, zones and today picked as the date also move a past time up to now. A typed time stays as typed (snapping mid-keystroke fights the input) and is flagged. */
  const move = (patch: Partial<Launch>) => onChange(upcoming({ ...value, ...patch }));
  const now = wallClockNow(value.timeZone);
  const today = now.slice(0, 10);
  const problem = launchProblem(value);
  const pace = paceOf(config);

  const option = (mode: LaunchMode, icon: React.ReactNode, label: string, hint: string) => (
    <button
      type="button"
      onClick={() => move({ mode })}
      aria-pressed={value.mode === mode}
      className={`text-left rounded-xl border p-3 transition-colors cursor-pointer ${
        value.mode === mode ? 'border-emerald-500/60 bg-emerald-500/10' : 'border-slate-800 hover:border-slate-700'
      }`}
    >
      <div className="flex items-center gap-2 text-xs font-bold text-white">
        {icon}
        {label}
        <span className={`ml-auto w-3 h-3 rounded-full border-2 ${value.mode === mode ? 'border-emerald-400 bg-emerald-400' : 'border-slate-600'}`} />
      </div>
      <div className="text-2xs text-slate-400 mt-1">{hint}</div>
    </button>
  );

  const line = (icon: React.ReactNode, text: React.ReactNode) => (
    <li className="flex items-start gap-2">
      <span className="mt-0.5 shrink-0 [&>svg]:w-3.5 [&>svg]:h-3.5">{icon}</span>
      <span>{text}</span>
    </li>
  );

  return (
    <div className="space-y-3">
      <div className="text-xs font-bold text-slate-200">{heading}</div>
      <div className={`grid gap-2 ${allowSave ? 'grid-cols-1 sm:grid-cols-3' : 'grid-cols-2'}`}>
        {option('now', <PhoneCall className="w-3.5 h-3.5 text-emerald-400" />, 'Start now', 'Calls begin as soon as you confirm.')}
        {option('scheduled', <CalendarClock className="w-3.5 h-3.5 text-sky-400" />, 'Schedule', 'Pick the day and time calls begin.')}
        {allowSave &&
          option('save', <Archive className="w-3.5 h-3.5 text-slate-300" />, 'Save only', 'Added to Leads. No calls or texts until you start outreach.')}
      </div>

      {value.mode === 'scheduled' && (
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <label className="text-2xs text-slate-400 space-y-1">
              <span className="block font-semibold text-slate-300">Date</span>
              <input
                type="date"
                value={value.date}
                min={today}
                onChange={(e) => (e.target.value === today ? move : set)({ date: e.target.value })}
                className={`${field} w-full`}
              />
            </label>
            <label className="text-2xs text-slate-400 space-y-1">
              <span className="block font-semibold text-slate-300">Time</span>
              <input
                type="time"
                value={value.time}
                min={value.date === today ? now.slice(11) : undefined}
                onChange={(e) => set({ time: e.target.value })}
                className={`${field} w-full`}
              />
            </label>
          </div>
          {/* A div, not a wrapping <label>: a click anywhere in the open list would otherwise toggle the field. */}
          <div className="text-2xs text-slate-400 space-y-1">
            <span id="outreach-tz-label" className="block font-semibold text-slate-300">
              Time zone
            </span>
            <TimezoneSelect
              id="outreach-tz"
              labelledBy="outreach-tz-label"
              value={value.timeZone}
              onChange={(timeZone) => move({ timeZone })}
              shape="py-2 rounded-lg"
            />
          </div>
          {problem && <div className="text-2xs text-rose-300">{problem}</div>}
        </div>
      )}

      {value.mode === null && <p className="text-2xs text-slate-500">Pick one to see exactly what happens.</p>}

      {/* Saved: nothing is sent, and where they wait is said plainly. */}
      {value.mode === 'save' && (
        <div className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2.5 space-y-2">
          <div className="text-2xs font-bold uppercase tracking-wide text-slate-400">What happens</div>
          <ul className="text-2xs text-slate-300 space-y-1.5 list-none">
            {line(<Archive className="text-slate-300" />, 'Nobody is called or texted. They are added to your leads.')}
            {line(<ListChecks className="text-emerald-400" />, 'They wait in Leads → Saved only. Select them there any time and choose Start now or Schedule.')}
            {line(<PhoneCall className="text-sky-400" />, 'If one of them fills in one of your forms again, they are called right away: they just asked to be contacted.')}
          </ul>
        </div>
      )}

      {/* What happens, in the office's own numbers: read right before real people are called. */}
      {(value.mode === 'now' || value.mode === 'scheduled') && (
      <div className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2.5 space-y-2">
        <div className="text-2xs font-bold uppercase tracking-wide text-slate-400">What happens</div>
        <ul className="text-2xs text-slate-300 space-y-1.5 list-none">
          {line(
            value.mode === 'now' ? <PhoneCall className="text-emerald-400" /> : <CalendarClock className="text-sky-400" />,
            startLine(value.mode, pace, value.mode === 'scheduled' && !problem ? wallLabel(value.date, value.time, value.timeZone) : 'the time you pick'),
          )}
          {line(<Gauge className="text-emerald-400" />, paceLine(pace))}
          {line(<Clock className="text-amber-400" />, hoursLine(config))}
          {value.mode === 'scheduled' &&
            line(
              <CalendarClock className="text-slate-500" />,
              'Until then you can move or cancel the start in Import Review → Outreach. Cancelled, they go back to Leads → Saved only.',
            )}
        </ul>
        <p className="text-2xs text-slate-500 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 border-t border-slate-800 pt-2">
          <Settings2 className="w-3 h-3" />
          <span>Change these in Call Assistant settings:</span>
          {card('contact-window', 'Calling hours')}
          <span className="text-slate-600">·</span>
          {card('call-capacity', 'Calls at once')}
          <span className="text-slate-600">·</span>
          {card('call-pacing', 'Lines kept free')}
        </p>
      </div>
      )}
    </div>
  );
};
