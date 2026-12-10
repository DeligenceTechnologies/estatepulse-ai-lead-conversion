import {Activity, CheckCircle2, Clock, Database, Server} from 'lucide-react';
import {useMemo} from 'react';
import {LineChart} from '@/components/charts';
import {Card, CardHeader, PageHeader, StatusPill} from '@/components/ui';
import {Stat} from '@/components/ui/Stat';
import {services} from '@/data/seed';
import {cx} from '@/lib/format';
import {HealthPill} from './shared';

const INCIDENTS = [
  {title: 'HubSpot sync rate-limited', state: 'investigating', at: 'Today, 08:12 UTC', body: 'HubSpot is returning 429s for a subset of portals. Retries are backing off; no data loss expected.'},
  {title: 'Delayed Google Sheets imports', state: 'resolved', at: 'Dec 3, 14:05 UTC', body: 'A Nango token refresh job stalled for 22 minutes. Imports caught up automatically.'},
  {title: 'SMS delivery delays to T-Mobile', state: 'resolved', at: 'Nov 27, 19:40 UTC', body: 'Carrier-side filtering; resolved after 10DLC campaign re-vetting.'},
];

export const SystemStatus = () => {
  // 90 daily uptime cells per service: mostly green, a few amber/red days.
  const bars = useMemo(() => services.map((s, k) => Array.from({length: 90}, (_, d) => (s.state === 'degraded' && d === 89 ? 1 : (d * 31 + k * 17) % 97 === 0 ? 2 : (d * 13 + k * 7) % 61 === 0 ? 1 : 0))), []);
  const queue = useMemo(() => Array.from({length: 48}, (_, i) => ({t: `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`, waiting: Math.round(400 + 900 * Math.exp(-((i - 20) ** 2) / 40) + ((i * 37) % 11) * 30)})), []);

  return (
    <>
      <PageHeader title="System status" sub="Infrastructure and third-party dependencies." />
      <div className="mb-4 flex items-center gap-3 rounded-xl border border-warn/40 bg-warn-soft px-5 py-4">
        <Activity size={20} className="text-warn-ink" />
        <div>
          <div className="font-semibold text-fg">Partial degradation</div>
          <div className="text-sm text-fg-body">7 of 8 systems operational · HubSpot sync is rate-limited.</div>
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="API uptime (30d)" value="99.98%" icon={<Server size={15} />} />
        <Stat label="API p95 latency" value="84 ms" delta={-6.2} goodWhen="down" icon={<Clock size={15} />} />
        <Stat label="Error rate (5xx)" value="0.04%" delta={-12} goodWhen="down" />
        <Stat label="DB connections" value="142 / 400" icon={<Database size={15} />} />
      </div>

      <Card className="mt-4">
        <CardHeader title="Services" sub="Daily status, last 90 days" right={<span className="text-xs text-fg-subtle">Hover a day for details</span>} />
        <ul className="divide-y divide-line">
          {services.map((s, k) => (
            <li key={s.name} className="py-3.5">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-medium text-fg">{s.name}</span>
                  <span className="ml-2 text-xs text-fg-subtle">{s.detail}</span>
                </div>
                <div className="flex items-center gap-3 text-xs text-fg-subtle">
                  <span className="tnum">{s.latency}</span>
                  <span className="tnum">{s.uptime}%</span>
                  <HealthPill state={s.state} />
                </div>
              </div>
              <div className="flex h-7 gap-[2px]">
                {bars[k].map((v, d) => (
                  <div
                    key={d}
                    title={`${89 - d === 0 ? 'Today' : `${89 - d} days ago`}: ${v === 0 ? 'No incidents' : v === 1 ? 'Degraded' : 'Outage'}`}
                    className={cx('flex-1 rounded-[2px] transition-opacity hover:opacity-70', v === 0 ? 'bg-good/70' : v === 1 ? 'bg-warn' : 'bg-bad')}
                  />
                ))}
              </div>
            </li>
          ))}
        </ul>
        <div className="mt-2 flex justify-between text-[11px] text-fg-subtle">
          <span>90 days ago</span>
          <span>Today</span>
        </div>
      </Card>

      <div className="mt-4 grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader title="Job queue depth" sub="Waiting jobs, today (BullMQ)" />
          <LineChart data={queue} x="t" series={[{key: 'waiting', label: 'Waiting jobs', color: 'var(--s1)'}]} area height={220} />
        </Card>
        <Card>
          <CardHeader title="Incidents" />
          <ol className="space-y-4">
            {INCIDENTS.map((i) => (
              <li key={i.title} className="flex gap-3">
                {i.state === 'resolved' ? <CheckCircle2 size={17} className="mt-0.5 shrink-0 text-good-ink" /> : <Activity size={17} className="mt-0.5 shrink-0 text-warn-ink" />}
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-fg">{i.title}</span>
                    {i.state === 'resolved' ? <StatusPill tone="good">Resolved</StatusPill> : <StatusPill tone="warn">Investigating</StatusPill>}
                  </div>
                  <p className="mt-1 text-sm text-fg-body">{i.body}</p>
                  <p className="mt-0.5 text-xs text-fg-subtle">{i.at}</p>
                </div>
              </li>
            ))}
          </ol>
        </Card>
      </div>
    </>
  );
};
