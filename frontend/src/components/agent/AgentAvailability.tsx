import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CalendarDays, Clock, ExternalLink, Info } from 'lucide-react';
import { toast } from 'react-toastify';
import { useAuth } from '../../context/AuthContext';
import { ApiError, messageFor } from '../../lib/api';
import {
  DAY_NAMES,
  getMyAvailability,
  getMyCalendar,
  saveMyAvailability,
  type Availability,
  type AvailabilityDay,
  type CalendarStatus,
} from '../../utils/calendarApi';
import { formatDate } from '../../lib/datetime';
import { Button } from '../common/Button';
import { PageLoader } from '../common/PageLoader';

const field =
  'h-8 bg-slate-950 border border-slate-800 rounded-lg px-2 text-xs text-slate-100 ' +
  'focus:outline-none focus:border-emerald-500/60 disabled:opacity-40';

/** "2m ago" — never more precise than it is. */
function relativeTime(iso: string | null): string {
  if (!iso) return 'never';
  const secs = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (secs < 60) return `${secs}s ago`;
  if (secs < 3600) return `${Math.floor(secs / 60)}m ago`;
  if (secs < 86400) return `${Math.floor(secs / 3600)}h ago`;
  return formatDate(iso);
}

const PROVIDER_LABEL: Record<string, string> = {
  calendly: 'Calendly',
  cal: 'Cal.com',
};

const Pill: React.FC<{ tone: 'green' | 'amber' | 'slate'; children: React.ReactNode }> = ({ tone, children }) => (
  <span
    className={`text-2xs font-semibold px-2 py-0.5 rounded-full border whitespace-nowrap ${
      tone === 'green'
        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
        : tone === 'amber'
          ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
          : 'bg-slate-800 text-slate-400 border-slate-700'
    }`}
  >
    {children}
  </span>
);

const Card: React.FC<{ icon: React.ReactNode; title: string; aside?: React.ReactNode; className?: string; children: React.ReactNode }> = ({
  icon,
  title,
  aside,
  className = '',
  children,
}) => (
  <section className={`bg-slate-900/90 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4 ${className}`}>
    <div className="flex items-center justify-between gap-3">
      <div className="flex items-center gap-2.5 min-w-0">
        <span className="w-8 h-8 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-emerald-400 flex items-center justify-center shrink-0 [&>svg]:w-4 [&>svg]:h-4">
          {icon}
        </span>
        <h3 className="text-sm font-semibold text-white truncate">{title}</h3>
      </div>
      {aside && <div className="flex items-center gap-1.5 shrink-0">{aside}</div>}
    </div>
    {children}
  </section>
);

/** One quiet line of context under a card's heading. */
const Note: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p className="flex items-start gap-1.5 text-xs text-slate-400 leading-relaxed">
    <Info className="w-3.5 h-3.5 shrink-0 mt-0.5 text-slate-500" aria-hidden />
    <span>{children}</span>
  </p>
);

/**
 * Availability: one's own working hours and where one stands on the office's calendar.
 *
 * Two different things, said plainly on the page so nobody mixes them up:
 *  - Working hours: live transfers ring someone only inside them. A member made in RealtyVA has hours
 *    that are changed here (with availability.edit) or by the office in Team › Edit. A member brought in
 *    from Calendly or Cal.com has that calendar's hours: shown here, changed by nobody in RealtyVA.
 *  - Meetings are booked from the office's Calendly or Cal.com, using the hours set there.
 * Scheduling belongs to the organization (Settings › Calendar), so this page only reports on it.
 */
export const AgentAvailability: React.FC = () => {
  const { isOwner, can } = useAuth();
  // Without availability.edit the hours are shown, not edited: the office sets them (Team › Edit).
  const mayEdit = can('availability.edit');
  const [status, setStatus] = useState<CalendarStatus | null>(null);
  const [availability, setAvailability] = useState<Availability | null>(null);
  const [days, setDays] = useState<AvailabilityDay[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);

  // A failed load shows the error and a Retry, never stand-in values: a made-up "Not connected"
  // and empty hours read as the truth, and the hours could then be saved over the real ones.
  const load = useCallback(async () => {
    try {
      const [s, a] = await Promise.all([getMyCalendar(), getMyAvailability()]);
      setStatus(s);
      setAvailability(a);
      setDays(a.days);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? messageFor(e) : String(e));
    }
  }, []);

  const retry = async () => {
    setRetrying(true);
    try {
      await load();
    } finally {
      setRetrying(false);
    }
  };

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    try {
      await fn();
      await load();
    } catch (e) {
      toast.error(e instanceof ApiError ? messageFor(e) : String(e));
    } finally {
      setBusy(null);
    }
  };

  const patchDay = (dayOfWeek: number, patch: Partial<AvailabilityDay>) =>
    setDays((prev) => prev.map((d) => (d.dayOfWeek === dayOfWeek ? { ...d, ...patch } : d)));

  const saveHours = () =>
    run('hours', async () => {
      // What the server stored, so the form is right even if the reload after it fails.
      const saved = await saveMyAvailability(days);
      setAvailability(saved);
      setDays(saved.days);
      toast.success('Availability saved.');
    });

  const dirty =
    availability !== null && JSON.stringify(days) !== JSON.stringify(availability.days);
  const invalidDay = days.find((d) => d.endTime <= d.startTime);
  // Hours that came from a calendar are shown, never edited here; the server refuses the save too.
  const fromCalendar = availability !== null && availability.editable === false;
  const hoursFrom = PROVIDER_LABEL[availability?.source ?? ''] ?? 'your calendar';
  const canEdit = mayEdit && !fromCalendar;
  const zone = availability?.timezone ? ` (${availability.timezone.replace(/_/g, ' ')})` : '';
  const whoChanges = fromCalendar
    ? `They come from ${hoursFrom} and cannot be changed in RealtyVA.`
    : canEdit
      ? 'Change them here any time.'
      : isOwner
        ? 'Change them in Team › Edit.'
        : 'Only your office can change them. Ask your owner.';
  // No provider name while nothing is connected: naming one would be a guess.
  const providerLabel = status?.provider ? PROVIDER_LABEL[status.provider] : 'Calendar';

  const errorBanner = error && (
    <div role="alert" className="bg-rose-500/10 border border-rose-500/30 rounded-xl p-3 flex items-center gap-2.5 text-xs text-rose-200">
      <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
      <span className="flex-1">{error}</span>
      <Button variant="danger-soft" size="sm" onClick={() => void retry()} loading={retrying}>
        Retry
      </Button>
    </div>
  );

  const heading = (
    <div>
      <h2 className="text-xl font-bold text-white tracking-tight">Availability</h2>
      <p className="text-xs text-slate-400">When you take live transfers, and where meetings with you are booked.</p>
    </div>
  );

  if (!status) {
    return (
      <div className="p-4 sm:p-6 space-y-5 max-w-6xl mx-auto text-slate-100">
        {heading}
        {error ? errorBanner : <PageLoader label="Loading your availability" />}
      </div>
    );
  }

  const linked = status.organizationConnected && Boolean(status.schedulingUserId);

  return (
    <div className="p-4 sm:p-6 space-y-5 max-w-6xl mx-auto text-slate-100">
      {heading}
      {errorBanner}

      <div className="grid gap-5 lg:grid-cols-5 items-start">
        {/* Working hours: RealtyVA's own, never the calendar's. */}
        <Card
          icon={<Clock />}
          title="Working hours"
          className="lg:col-span-3"
          aside={
            <>
              {fromCalendar ? <Pill tone="slate">From {hoursFrom}</Pill> : <Pill tone="green">Saved in RealtyVA</Pill>}
              {!canEdit && <Pill tone="slate">View only</Pill>}
            </>
          }
        >
          <Note>
            Live transfers ring you only inside these hours{zone}. {whoChanges}
          </Note>

          <ul className="divide-y divide-slate-800/80 border border-slate-800/80 rounded-xl overflow-hidden">
            {days.map((d) => {
              // The server checks every day, off ones too, so the save button and this agree.
              const bad = d.endTime <= d.startTime;
              return (
                <li key={d.dayOfWeek} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2 bg-slate-950/60">
                  <label className={`flex items-center gap-2.5 w-32 shrink-0 ${canEdit ? 'cursor-pointer' : ''}`}>
                    <input
                      type="checkbox"
                      checked={d.isAvailable}
                      onChange={(e) => patchDay(d.dayOfWeek, { isAvailable: e.target.checked })}
                      disabled={!canEdit}
                      className="accent-emerald-500 cursor-pointer disabled:cursor-default"
                    />
                    <span className={`text-xs font-medium ${d.isAvailable ? 'text-slate-100' : 'text-slate-500'}`}>{DAY_NAMES[d.dayOfWeek]}</span>
                  </label>
                  {d.isAvailable ? (
                    <div className="flex items-center gap-1.5">
                      <input
                        type="time"
                        value={d.startTime}
                        disabled={!canEdit}
                        onChange={(e) => patchDay(d.dayOfWeek, { startTime: e.target.value })}
                        aria-label={`${DAY_NAMES[d.dayOfWeek]} start`}
                        className={field}
                      />
                      <span className="text-slate-600 text-xs">–</span>
                      <input
                        type="time"
                        value={d.endTime}
                        disabled={!canEdit}
                        onChange={(e) => patchDay(d.dayOfWeek, { endTime: e.target.value })}
                        aria-label={`${DAY_NAMES[d.dayOfWeek]} end`}
                        className={field}
                      />
                    </div>
                  ) : (
                    <span className="text-xs text-slate-500">Off</span>
                  )}
                  {bad && <span className="text-xs text-rose-300">End must be after start</span>}
                </li>
              );
            })}
          </ul>

          {canEdit && (
            <div className="flex items-center gap-3">
              <Button onClick={saveHours} disabled={!dirty || Boolean(invalidDay)} loading={busy === 'hours'}>
                Save working hours
              </Button>
              {dirty && !invalidDay && <span className="text-xs text-slate-500">Unsaved changes</span>}
            </div>
          )}
        </Card>

        {/* The office's calendar: reported here, managed in Settings › Calendar. */}
        <Card
          icon={<CalendarDays />}
          title={providerLabel}
          className="lg:col-span-2"
          aside={
            linked ? <Pill tone="green">Linked</Pill> : status.organizationConnected ? <Pill tone="amber">Not linked</Pill> : <Pill tone="slate">Not connected</Pill>
          }
        >
          {!status.organizationConnected ? (
            <Note>
              {isOwner
                ? 'No calendar is connected. Connect Calendly or Cal.com in Settings › Calendar to take bookings.'
                : 'Your office has not connected a calendar yet. Ask your owner.'}
            </Note>
          ) : !linked ? (
            <Note>
              {isOwner
                ? `You are not linked to ${providerLabel}. Use this account's email in ${providerLabel}, then press Sync now in Settings › Calendar.`
                : `You are not on the office's ${providerLabel} yet. Ask your owner to invite this account's email.`}
            </Note>
          ) : (
            <>
              <Note>Meetings are booked in your {providerLabel} hours. Change those in {providerLabel}, not here.</Note>
              <dl className="text-xs divide-y divide-slate-800/80 border border-slate-800/80 rounded-xl overflow-hidden">
                <div className="flex justify-between gap-3 px-3 py-2 bg-slate-950/60">
                  <dt className="text-slate-500">Last synced</dt>
                  <dd className="text-slate-200">{relativeTime(status.lastSyncedAt)}</dd>
                </div>
                {status.schedulingUrl && (
                  <div className="flex justify-between gap-3 px-3 py-2 bg-slate-950/60">
                    <dt className="text-slate-500 shrink-0">Booking page</dt>
                    <dd className="min-w-0">
                      <a
                        href={status.schedulingUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-emerald-300 hover:text-emerald-200 inline-flex items-center gap-1 max-w-full"
                      >
                        <span className="truncate">{status.schedulingUrl.replace(/^https?:\/\//, '')}</span>
                        <ExternalLink className="w-3 h-3 shrink-0" />
                      </a>
                    </dd>
                  </div>
                )}
              </dl>
            </>
          )}
        </Card>
      </div>
    </div>
  );
};
