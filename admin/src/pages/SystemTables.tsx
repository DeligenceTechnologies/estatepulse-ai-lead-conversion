import {ChevronDown, ChevronRight, Clock, MoreHorizontal, Pause, Play, RotateCcw, Trash2} from 'lucide-react';
import {useCallback, useState} from 'react';
import {Badge, Button, Card, IconButton, Menu, StatusPill, useConfirm, useToast} from '@/components/ui';
import {ApiError} from '@/lib/api';
import {cx, num, timeAgo} from '@/lib/format';
import {every, HEALTH, systemApi, type Health, type JobState, type QueueState} from '@/lib/system';
import {Notice} from './NangoForms';

/** The System status page's queue and background-job tables. */

export const Pill = ({state}: {state: Health | 'waiting'}) => <StatusPill tone={HEALTH[state].tone}>{HEALTH[state].label}</StatusPill>;

// ------------------------------------------------------------------ queues

export const Queues = ({queues, reload}: {queues: QueueState[]; reload: () => Promise<void>}) => {
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const confirm = useConfirm();
  const toast = useToast();

  const act = useCallback(
    async (key: string, run: () => Promise<string>) => {
      setBusy(key);
      try {
        toast(await run());
        await reload();
      } catch (e) {
        toast(e instanceof ApiError ? e.message : 'That did not work. Try again.', 'bad');
      } finally {
        setBusy(null);
      }
    },
    [reload, toast],
  );

  const retryAll = (q: QueueState) =>
    act(`${q.name}:retry`, async () => {
      const r = await systemApi.retryFailed(q.name);
      return r.retried ? `${num(r.retried)} ${q.label} job${r.retried === 1 ? '' : 's'} queued to run again.` : 'There were no failed jobs.';
    });

  const clear = (q: QueueState) =>
    confirm.ask({
      title: `Delete ${q.label}'s failed jobs?`,
      danger: true,
      cta: 'Delete',
      body: `The ${num(q.counts?.failed ?? 0)} failed jobs and their errors are deleted and will not run. Failed jobs are otherwise kept for 7 days.`,
      run: () =>
        act(`${q.name}:clear`, async () => {
          const r = await systemApi.clearFailed(q.name);
          return `${num(r.removed)} failed job${r.removed === 1 ? '' : 's'} deleted.`;
        }),
    });

  const pause = (q: QueueState) =>
    q.paused
      ? act(`${q.name}:pause`, async () => {
          await systemApi.resume(q.name);
          return `${q.label} resumed.`;
        })
      : confirm.ask({
          title: `Pause ${q.label}?`,
          danger: true,
          cta: 'Pause',
          body: `No server takes new ${q.label.toLowerCase()} jobs until you resume it: ${q.purpose.toLowerCase()} Jobs already running finish; new ones wait.`,
          run: () =>
            act(`${q.name}:pause`, async () => {
              await systemApi.pause(q.name);
              return `${q.label} paused.`;
            }),
        });

  return (
    <Card pad={false}>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="border-b border-line text-left text-xs text-fg-subtle">
            <tr>
              <th className="px-4 py-2.5 font-medium">Queue</th>
              <th className="px-3 py-2.5 font-medium">Status</th>
              <th className="px-3 py-2.5 text-right font-medium">Waiting</th>
              <th className="px-3 py-2.5 text-right font-medium">Running</th>
              <th className="px-3 py-2.5 text-right font-medium">Scheduled</th>
              <th className="px-3 py-2.5 text-right font-medium">Failed</th>
              <th className="px-3 py-2.5 text-right font-medium">Done (24h)</th>
              <th className="px-3 py-2.5 text-right font-medium">Workers</th>
              <th className="px-3 py-2.5" />
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {queues.map((q) => {
              const expanded = open === q.name;
              const c = q.counts;
              return [
                <tr key={q.name} className="align-top">
                  <td className="px-4 py-3">
                    <button className="flex items-start gap-1.5 text-left" onClick={() => setOpen(expanded ? null : q.name)} aria-expanded={expanded}>
                      {expanded ? <ChevronDown size={15} className="mt-0.5 shrink-0" /> : <ChevronRight size={15} className="mt-0.5 shrink-0" />}
                      <span>
                        <span className="font-medium text-fg">{q.label}</span>
                        {q.paused && (
                          <Badge tone="warn" className="ml-2">
                            Paused
                          </Badge>
                        )}
                        <span className="block text-xs text-fg-subtle">{q.purpose}</span>
                      </span>
                    </button>
                  </td>
                  <td className="px-3 py-3">
                    <Pill state={q.state} />
                  </td>
                  <td className="px-3 py-3 text-right tnum">
                    {c ? num(c.waiting) : '—'}
                    {q.oldestWaitingAt && <span className="block text-[11px] text-fg-subtle">oldest {timeAgo(q.oldestWaitingAt)}</span>}
                  </td>
                  <td className="px-3 py-3 text-right tnum">{c ? num(c.active) : '—'}</td>
                  <td className="px-3 py-3 text-right tnum">{c ? num(c.delayed) : '—'}</td>
                  <td className={cx('px-3 py-3 text-right tnum', !!c?.failed && 'font-semibold text-bad-ink')}>{c ? num(c.failed) : '—'}</td>
                  <td className="px-3 py-3 text-right tnum text-fg-muted">{c ? num(c.completed) : '—'}</td>
                  <td
                    className={cx('px-3 py-3 text-right tnum', q.workers === 0 && 'font-semibold text-bad-ink')}
                    title={q.workers === null ? 'This Redis does not allow listing workers.' : undefined}
                  >
                    {q.workers ?? '?'}
                  </td>
                  <td className="px-3 py-3 text-right">
                    <Menu
                      trigger={(toggle) => (
                        <IconButton label={`${q.label} actions`} onClick={toggle} disabled={busy?.startsWith(`${q.name}:`)}>
                          <MoreHorizontal size={16} />
                        </IconButton>
                      )}
                      items={[
                        {label: 'Retry failed jobs', icon: <RotateCcw size={14} />, onClick: () => void retryAll(q)},
                        {label: 'Delete failed jobs', icon: <Trash2 size={14} />, onClick: () => clear(q), danger: true},
                        'sep',
                        q.paused
                          ? {label: 'Resume queue', icon: <Play size={14} />, onClick: () => void pause(q)}
                          : {label: 'Pause queue', icon: <Pause size={14} />, onClick: () => void pause(q), danger: true},
                      ]}
                    />
                  </td>
                </tr>,
                expanded && (
                  <tr key={`${q.name}:more`} className="bg-surface-2/50">
                    <td colSpan={9} className="px-4 py-3">
                      <QueueDetail q={q} busy={busy} onRetryJob={(id) => act(`${q.name}:${id}`, async () => (await systemApi.retryJob(q.name, id), 'Job queued to run again.'))} />
                    </td>
                  </tr>
                ),
              ];
            })}
          </tbody>
        </table>
      </div>
      {confirm.node}
    </Card>
  );
};

const QueueDetail = ({q, busy, onRetryJob}: {q: QueueState; busy: string | null; onRetryJob: (id: string) => void}) => (
  <div className="space-y-3">
    {q.error && <Notice tone="bad">{q.error}</Notice>}
    <p className="text-xs text-fg-muted">
      Worker switch: <code className="font-mono">{q.workerFlag}</code> ({q.workerOnHere ? 'on' : 'off'} on the server that answered this page).
      {q.workers === 0 && ' No server is taking these jobs right now.'}
    </p>
    {q.recentFailures.length === 0 ? (
      <p className="text-sm text-fg-muted">No failed jobs kept (failed jobs are kept 7 days).</p>
    ) : (
      <ul className="space-y-2">
        {q.recentFailures.map((f) => (
          <li key={f.id} className="flex items-start justify-between gap-3 rounded-lg border border-line bg-surface px-3 py-2">
            <div className="min-w-0">
              <div className="text-xs text-fg-subtle">
                <span className="font-mono">{f.name}</span> · job {f.id} · {f.attempts} attempt{f.attempts === 1 ? '' : 's'} · {timeAgo(f.at)}
              </div>
              <div className="mt-0.5 break-words font-mono text-xs text-bad-ink">{f.reason}</div>
            </div>
            <Button size="sm" variant="secondary" icon={<RotateCcw size={13} />} loading={busy === `${q.name}:${f.id}`} onClick={() => onRetryJob(f.id)}>
              Retry
            </Button>
          </li>
        ))}
        {(q.counts?.failed ?? 0) > q.recentFailures.length && (
          <li className="text-xs text-fg-subtle">
            Showing the latest {q.recentFailures.length} of {num(q.counts!.failed)}.
          </li>
        )}
      </ul>
    )}
  </div>
);

// ------------------------------------------------------------------ background jobs

const JOB_HINT: Record<JobState['state'], string> = {
  ok: 'Ran on time.',
  warn: 'Has not run for longer than it should.',
  bad: 'Has not run for far longer than it should: it has stopped.',
  off: 'Switched off in this server’s .env.',
  waiting: 'Has not run since this version started (daily jobs run at night).',
};

export const Jobs = ({jobs}: {jobs: JobState[]}) => (
  <Card pad={false}>
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="border-b border-line text-left text-xs text-fg-subtle">
          <tr>
            <th className="px-4 py-2.5 font-medium">Job</th>
            <th className="px-3 py-2.5 font-medium">Status</th>
            <th className="px-3 py-2.5 font-medium">Last ran</th>
            <th className="px-3 py-2.5 font-medium">Runs every</th>
            <th className="px-3 py-2.5 font-medium">On server</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {jobs.map((j) => (
            <tr key={j.key}>
              <td className="px-4 py-3">
                <span className="font-medium text-fg">{j.label}</span>
                <span className="block text-xs text-fg-subtle">{j.purpose}</span>
              </td>
              <td className="px-3 py-3" title={JOB_HINT[j.state]}>
                <Pill state={j.state} />
              </td>
              <td className="px-3 py-3 whitespace-nowrap text-fg-body">
                <span className="flex items-center gap-1.5">
                  <Clock size={13} className="text-fg-subtle" />
                  {j.lastAt ? timeAgo(j.lastAt) : 'never'}
                </span>
              </td>
              <td className="px-3 py-3 whitespace-nowrap text-fg-muted">{every(j.everyMs)}</td>
              <td className="px-3 py-3 text-xs text-fg-subtle">{j.host ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    <p className="border-t border-line px-4 py-2.5 text-xs text-fg-subtle">Each job reports when it runs. A job is late after missing about three runs (two hours for daily jobs).</p>
  </Card>
);
