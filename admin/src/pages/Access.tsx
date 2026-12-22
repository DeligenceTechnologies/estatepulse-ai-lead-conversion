import {CalendarClock} from 'lucide-react';
import {useEffect, useState} from 'react';
import {Button, Card, CardHeader, KV, Modal, StatusPill, useToast} from '@/components/ui';
import {ApiError, apiFetch} from '@/lib/api';
import {cx, date, dateTime, timeAgo} from '@/lib/format';
import type {OrgAccess, OrgListPage, SetAccessResult} from '@/lib/organizations';
import {Check} from './Suspension';

const DAY = 86_400_000;
const PRESETS = [
  {days: 7, label: '7 days'},
  {days: 30, label: '30 days'},
  {days: 90, label: '90 days'},
  {days: 365, label: '1 year'},
];

const left = (days: number) => (days === 1 ? 'Last day' : `${days} days left`);

/** The Access column of the organizations list. */
export const AccessCell = ({access}: {access: OrgListPage['items'][number]['access']}) => {
  if (!access) return <span className="text-fg-subtle">Not started</span>;
  if (access.paid || !access.endsAt) return <StatusPill tone="good">Subscribed</StatusPill>;
  const days = Math.ceil((new Date(access.endsAt).getTime() - Date.now()) / DAY);
  return (
    <div title={`Ends ${dateTime(access.endsAt)}`}>
      <StatusPill tone={days <= 0 ? 'bad' : days <= 7 ? 'warn' : access.given ? 'good' : 'info'}>{days <= 0 ? 'Ended' : `${access.given ? 'Given' : 'Trial'} · ${left(days)}`}</StatusPill>
      {access.demoClickedAt && <div className="mt-0.5 text-xs text-fg-subtle">Clicked Book a demo</div>}
    </div>
  );
};

export const AccessCard = ({access, onChange}: {access: OrgAccess; onChange: () => void}) => {
  const {state, daysLeft} = access;
  return (
    <Card>
      <CardHeader
        title="Access"
        right={
          <Button size="sm" icon={<CalendarClock size={14} />} onClick={onChange}>
            {state === 'ended' ? 'Give access' : 'Change'}
          </Button>
        }
      />
      <div className="divide-y divide-line">
        <KV k="Status">
          {state === 'subscribed' && <StatusPill tone="good">Subscribed</StatusPill>}
          {state === 'none' && <StatusPill tone="neutral">Trial not started</StatusPill>}
          {state === 'trial' && <StatusPill tone={daysLeft! <= 7 ? 'warn' : 'info'}>{`Free trial · ${left(daysLeft!)}`}</StatusPill>}
          {state === 'granted' && <StatusPill tone={daysLeft! <= 7 ? 'warn' : 'good'}>{`Given · ${left(daysLeft!)}`}</StatusPill>}
          {state === 'ended' && <StatusPill tone="bad">Ended</StatusPill>}
        </KV>
        {access.startedAt && <KV k="Started">{date(access.startedAt)}</KV>}
        {access.endsAt && <KV k={state === 'ended' ? 'Ended' : 'Ends'}>{dateTime(access.endsAt)}</KV>}
        <KV k="Book a demo">{access.demoClickedAt ? `Clicked ${timeAgo(access.demoClickedAt)}` : 'Not clicked'}</KV>
      </div>
      {state === 'ended' && !access.enforced && (
        <p className="mt-3 rounded-lg border border-warn/30 bg-warn-soft px-3 py-2 text-xs text-warn-ink">The lock is in observe mode on this server, so they can still use everything. Set TRIAL_MODE=enforce to turn it on.</p>
      )}
    </Card>
  );
};

/** YYYY-MM-DD in the admin's own zone, for the date field. */
const dayValue = (at: Date) => `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;

export const AccessModal = ({open, id, name, access, onClose, onDone}: {open: boolean; id: string; name: string; access: OrgAccess; onClose: () => void; onDone: () => void}) => {
  const toast = useToast();
  const [day, setDay] = useState('');
  const [notify, setNotify] = useState(true);
  const [ending, setEnding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setDay('');
    setNotify(true);
    setEnding(false);
    setError(null);
  }, [open]);

  if (!open) return null;
  // The whole chosen day counts. With time left, a preset adds to it instead of cutting it short.
  const running = access.endsAt && new Date(access.endsAt).getTime() > Date.now() ? new Date(access.endsAt) : new Date();
  const preset = (days: number) => dayValue(new Date(running.getFullYear(), running.getMonth(), running.getDate() + days));
  const endsAt = day ? new Date(`${day}T23:59:59`) : null;
  const valid = !!endsAt && endsAt.getTime() > Date.now();

  const submit = async () => {
    if (busy || (!ending && !valid)) return;
    setBusy(true);
    setError(null);
    try {
      const r = await apiFetch<SetAccessResult>(`/admin/organizations/${encodeURIComponent(id)}/access`, {
        method: 'POST',
        body: JSON.stringify({endsAt: (ending ? new Date() : endsAt!).toISOString(), notify}),
      });
      const done = ending ? `${name}: access ended` : `${name} has access until ${date(r.access.endsAt!)}`;
      if (r.emailProblem) toast(`${done}. ${r.emailProblem}`, 'info');
      else toast(`${done}.${r.emailed ? ' Email sent.' : ''}`);
      onDone();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={busy ? () => {} : onClose}
      title={ending ? 'End access' : 'Give access'}
      footer={
        <>
          <Button variant="ghost" onClick={ending ? () => setEnding(false) : onClose} disabled={busy}>
            {ending ? 'Back' : 'Cancel'}
          </Button>
          <Button variant={ending ? 'danger' : 'primary'} loading={busy} disabled={!ending && !valid} onClick={() => void submit()}>
            {ending ? 'End access now' : 'Save'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {ending ? (
          <p>
            <strong className="text-fg">{name}</strong> will be locked{access.enforced ? '' : ' once the lock is on'}: AI calls, texts, follow-ups and changes stop. They can still sign in, see their data and book a demo. Nothing is deleted.
          </p>
        ) : (
          <>
            <p>
              <strong className="text-fg">{name}</strong> can use everything until the date you pick{running > new Date() ? '. The buttons add to the time they have left' : ''}.
            </p>
            <div className="flex flex-wrap gap-2">
              {PRESETS.map((p) => (
                <button
                  key={p.days}
                  type="button"
                  aria-pressed={day === preset(p.days)}
                  onClick={() => setDay(preset(p.days))}
                  className={cx('rounded-lg border px-3 py-1.5 text-[13px] font-medium', day === preset(p.days) ? 'border-brand-500 bg-brand-500/10 text-brand-ink' : 'border-line text-fg-body hover:bg-surface-2')}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-fg-muted">Access until (end of this day)</span>
              <input
                type="date"
                value={day}
                min={dayValue(new Date())}
                onChange={(e) => setDay(e.target.value)}
                className="h-9 w-full rounded-lg border border-line bg-surface-2 px-3 text-sm text-fg outline-none focus:border-brand-500"
              />
            </label>
          </>
        )}
        <Check checked={notify} onChange={setNotify}>
          {ending ? 'Email the owner that it has ended (sent within the hour, only while the lock is on)' : 'Email the owner that the account is active'}
        </Check>
        {!ending && (access.state === 'trial' || access.state === 'granted') && (
          <button type="button" onClick={() => setEnding(true)} className="text-[13px] font-medium text-bad-ink hover:underline">
            End access now…
          </button>
        )}
        {error && (
          <p role="alert" className="text-[13px] text-bad-ink">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
};
