import {
  AlertTriangle,
  Bot,
  Copy,
  Eye,
  Home,
  LogIn,
  PhoneIncoming,
  Search,
  ShieldAlert,
  ShieldCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {useCallback, useEffect, useRef, useState, type ReactNode} from 'react';
import {BarList, Legend, LineChart, SegmentBar, type Series} from '@/components/charts';
import {Badge, Button, Card, CardHeader, Empty, IconButton, Input, PageHeader, Segmented, Select, useToast} from '@/components/ui';
import {Stat} from '@/components/ui/Stat';
import {SECURITY_KIND, useActivity, type ActivityData, type Dim, type SecurityKind, type SecurityPage} from '@/lib/activity';
import {ApiError, apiFetch} from '@/lib/api';
import {TIME_ZONE, type DashboardRange} from '@/lib/dashboard';
import {cx, dateTime, num, timeAgo} from '@/lib/format';
import {RANGES, bucketLabel} from './Dashboard';
import {Pager} from './DemoCalls';

const TRAFFIC: Series[] = [
  {key: 'visitors', label: 'Visitors', color: 'var(--s1)'},
  {key: 'views', label: 'Page views', color: 'var(--s2)'},
];
const THREATS: Series[] = [{key: 'threats', label: 'Suspicious requests', color: 'var(--bad)'}];
const KIND_ORDER: SecurityKind[] = ['login_failed', 'login_blocked', 'probe', 'rate_limited', 'admin_denied', 'bad_signature', 'password_reset'];
const DEVICE_COLOR: Record<string, string> = {desktop: 'var(--s1)', mobile: 'var(--s2)', tablet: 'var(--s3)'};

const delta = (v: number | null) => (v === null ? undefined : v);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const regionNames = (() => {
  try {
    return new Intl.DisplayNames(['en'], {type: 'region'});
  } catch {
    return null;
  }
})();
/** "IN" → India; "America/New_York" → New York · America. */
const placeLabel = (raw: string) => {
  if (/^[A-Z]{2}$/.test(raw)) return regionNames?.of(raw) ?? raw;
  const [area, ...rest] = raw.split('/');
  return rest.length ? `${rest[rest.length - 1].replace(/_/g, ' ')} · ${area}` : raw;
};

/** Website traffic, account activity and the security status. */
export const Activity = () => {
  const [range, setRange] = useState<`${DashboardRange}`>('7');
  const days = Number(range) as DashboardRange;
  const {data, error, loading, reload} = useActivity(days);

  return (
    <>
      <PageHeader
        title="Site activity"
        sub={data ? <LiveLine n={data.live.visitors} /> : 'Traffic and security'}
        actions={<Segmented value={range} onChange={setRange} options={RANGES} />}
      />

      {error && (
        <div role="alert" className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-bad/30 bg-bad-soft px-4 py-2.5 text-sm text-bad-ink">
          <span className="flex items-center gap-2">
            <AlertTriangle size={15} /> {error}
          </span>
          <Button size="sm" onClick={() => void reload()}>
            Retry
          </Button>
        </div>
      )}

      {data ? (
        <div className={cx('transition-opacity duration-200', loading && 'opacity-60')}>
          <Body d={data} days={days} />
        </div>
      ) : error ? null : (
        <div aria-busy="true" className="space-y-4">
          <div className="h-16 animate-pulse rounded-xl bg-surface-2" />
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-[118px] animate-pulse rounded-xl bg-surface-2" />
            ))}
          </div>
          <div className="h-[330px] animate-pulse rounded-xl bg-surface-2" />
        </div>
      )}
    </>
  );
};

const LiveLine = ({n}: {n: number}) => (
  <span className="inline-flex items-center gap-2">
    <span className="relative flex size-2">
      {n > 0 && <span className="absolute inline-flex size-full animate-ping rounded-full bg-good opacity-60" />}
      <span className={cx('relative inline-flex size-2 rounded-full', n > 0 ? 'bg-good' : 'bg-fg-subtle')} />
    </span>
    {n === 1 ? '1 person on the site now' : `${num(n)} people on the site now`}
  </span>
);

/* ----------------------------------------------------------------- body */

const Body = ({d, days}: {d: ActivityData; days: DashboardRange}) => {
  const hourly = d.range.bucket === 'hour';
  const when = d.range.days === 1 ? 'today' : `${d.range.days}d`;
  const spark = (key: 'visitors' | 'views') => (d.trend.length > 1 ? d.trend.map((t) => t[key]) : undefined);
  const [ipFilter, setIpFilter] = useState('');
  const logRef = useRef<HTMLDivElement>(null);
  const showIp = (ip: string) => {
    setIpFilter(ip);
    logRef.current?.scrollIntoView({behavior: 'smooth', block: 'start'});
  };

  return (
    <>
      <StatusBanner s={d.security} />

      {/* Traffic */}
      <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Visitors" value={num(d.traffic.visitors)} delta={delta(d.traffic.visitorsChangePct)} hint={when} icon={<Users size={15} />} spark={spark('visitors')} />
        <Stat label="Homepage visitors" value={num(d.traffic.homeVisitors)} delta={delta(d.traffic.homeVisitorsChangePct)} hint={when} icon={<Home size={15} />} />
        <Stat
          label="Page views"
          value={num(d.traffic.pageViews)}
          delta={delta(d.traffic.pageViewsChangePct)}
          hint={d.traffic.viewsPerVisitor === null ? when : `${d.traffic.viewsPerVisitor.toFixed(1)} per visitor`}
          icon={<Eye size={15} />}
          spark={spark('views')}
        />
        <Stat label="Sign-ups" value={num(d.accounts.signUps)} delta={delta(d.accounts.signUpsChangePct)} hint={when} icon={<UserPlus size={15} />} />
      </div>

      <Card pad={false} className="mt-4">
        <div className="grid grid-cols-2 divide-line sm:grid-cols-4 sm:divide-x">
          <Mini icon={<LogIn size={14} />} label="Sign-ins" value={num(d.accounts.signIns)} />
          <Mini icon={<Users size={14} />} label="Active users" value={num(d.accounts.activeUsers)} />
          <Mini icon={<PhoneIncoming size={14} />} label="Demo requests" value={num(d.accounts.demoRequests)} />
          <Mini icon={<Bot size={14} />} label="Bot views (not counted)" value={num(d.traffic.botViews)} />
        </div>
      </Card>

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader title="Traffic" sub={hourly ? 'Today, by hour' : undefined} right={<Legend series={TRAFFIC} />} />
          <LineChart data={d.trend} x="at" series={TRAFFIC} xFmt={(v) => bucketLabel(v, hourly)} height={250} area />
        </Card>
        <Card>
          <CardHeader title="Right now" sub="Last 5 minutes" />
          <div className="text-[34px] leading-none font-bold tracking-tight text-fg tnum">{num(d.live.visitors)}</div>
          <div className="mt-1 text-[13px] text-fg-subtle">{d.live.visitors === 1 ? 'visitor' : 'visitors'}</div>
          <div className="mt-5">
            {d.live.pages.length ? (
              <BarList items={d.live.pages.map((p) => ({label: <PathLabel path={p.path} />, value: p.visitors}))} color="var(--good)" />
            ) : (
              <p className="text-[13px] text-fg-subtle">Nobody on the site.</p>
            )}
          </div>
        </Card>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Top pages" sub="By visitors" />
          {d.topPages.length ? (
            <BarList items={d.topPages.map((p) => ({label: <PathLabel path={p.path} />, value: p.visitors, sub: `${compactViews(p.views)}`}))} />
          ) : (
            <NoData />
          )}
        </Card>
        <Card>
          <CardHeader title="Sources" sub="Where visitors came from" />
          {d.sources.length ? <BarList items={d.sources.map((s) => ({label: s.label, value: s.visitors}))} color="var(--s4)" /> : <NoData />}
        </Card>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader title="Devices" />
          {d.devices.length ? (
            <>
              <SegmentBar items={d.devices.map((x) => ({label: cap(x.label), value: x.visitors, color: DEVICE_COLOR[x.label] ?? 'var(--s5)'}))} />
              <div className="mt-6">
                <DimList title="Systems" rows={d.systems} />
              </div>
            </>
          ) : (
            <NoData />
          )}
        </Card>
        <Card>
          <CardHeader title="Browsers" />
          {d.browsers.length ? <BarList items={d.browsers.map((b) => ({label: b.label, value: b.visitors}))} color="var(--s3)" /> : <NoData />}
        </Card>
        <Card>
          <CardHeader title="Locations" sub="Country, or time zone" />
          {d.places.length ? <BarList items={d.places.map((p) => ({label: placeLabel(p.label), value: p.visitors}))} color="var(--s2)" /> : <NoData />}
        </Card>
      </div>

      {/* Security */}
      <h2 className="mt-8 mb-3 flex items-center gap-2 text-base font-semibold text-fg">
        <ShieldAlert size={17} className="text-fg-muted" /> Security
      </h2>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {KIND_ORDER.map((k) => (
          <KindTile key={k} kind={k} v={d.security.byKind[k]} />
        ))}
        <div className="rounded-xl border border-line bg-surface p-4 shadow-card" title="Demo calls stopped as bot, captcha or limit abuse">
          <div className="text-[13px] font-medium text-fg-muted">Demo abuse</div>
          <div className="mt-2 text-2xl leading-none font-bold text-fg tnum">{num(d.security.demoAbuse)}</div>
          <div className="mt-1.5 text-xs text-fg-subtle">Bots, captcha, limits</div>
        </div>
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-5">
        <Card className="xl:col-span-2">
          <CardHeader title="Suspicious requests" sub={hourly ? 'Today, by hour' : undefined} />
          <LineChart data={d.trend} x="at" series={THREATS} xFmt={(v) => bucketLabel(v, hourly)} height={220} area />
        </Card>
        <Card pad={false} className="xl:col-span-3">
          <div className="px-5 pt-4">
            <CardHeader title="Top addresses" sub="Most suspicious requests" />
          </div>
          <TopAddresses rows={d.security.topAddresses} onPick={showIp} />
        </Card>
      </div>

      <div ref={logRef} className="scroll-mt-4">
        <SecurityLog days={days} ip={ipFilter} onIpCleared={() => setIpFilter('')} />
      </div>
    </>
  );
};

const compactViews = (n: number) => `${num(n)} views`;

const NoData = () => <p className="text-[13px] text-fg-subtle">No visits in this range.</p>;

const PathLabel = ({path}: {path: string}) => <span className="font-mono text-[12.5px]">{path}</span>;

const Mini = ({icon, label, value}: {icon: ReactNode; label: string; value: string}) => (
  <div className="flex items-center gap-3 px-5 py-3.5">
    <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-surface-3 text-fg-muted">{icon}</span>
    <div className="min-w-0">
      <div className="truncate text-xs text-fg-subtle">{label}</div>
      <div className="text-lg leading-tight font-bold text-fg tnum">{value}</div>
    </div>
  </div>
);

const DimList = ({title, rows}: {title: string; rows: Dim[]}) => {
  const total = rows.reduce((s, r) => s + r.visitors, 0) || 1;
  return (
    <div>
      <div className="mb-2 text-xs font-medium text-fg-subtle">{title}</div>
      <ul className="space-y-1.5 text-[13px]">
        {rows.slice(0, 5).map((r) => (
          <li key={r.label} className="flex justify-between gap-3">
            <span className="text-fg-body">{r.label}</span>
            <span className="text-fg-muted tnum">{Math.round((r.visitors / total) * 100)}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
};

/* ------------------------------------------------------------- security */

const StatusBanner = ({s}: {s: ActivityData['security']}) => {
  const {level, reasons} = s.status;
  const look = {
    clear: {box: 'border-good/30 bg-good-soft text-good-ink', icon: <ShieldCheck size={20} />, title: 'All clear', sub: 'Nothing unusual in the last 24 hours.'},
    watch: {box: 'border-warn/30 bg-warn-soft text-warn-ink', icon: <ShieldAlert size={20} />, title: 'Worth a look', sub: null},
    attack: {box: 'border-bad/40 bg-bad-soft text-bad-ink', icon: <ShieldAlert size={20} />, title: 'Possible attack', sub: null},
  }[level];
  return (
    <div role={level === 'clear' ? undefined : 'alert'} className={cx('flex items-start gap-3 rounded-xl border px-4 py-3.5', look.box)}>
      <span className="mt-0.5 shrink-0">{look.icon}</span>
      <div className="min-w-0">
        <div className="text-sm font-semibold">{look.title}</div>
        {look.sub ? (
          <div className="text-[13px] opacity-90">{look.sub}</div>
        ) : (
          <ul className="mt-0.5 space-y-0.5 text-[13px] opacity-90">
            {reasons.map((r) => (
              <li key={r}>· {r}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
};

const KindTile = ({kind, v}: {kind: SecurityKind; v: {count: number; prev: number; lastHour: number}}) => {
  const meta = SECURITY_KIND[kind];
  const hot = v.count > 0 && meta.tone !== 'neutral';
  const change = v.prev > 0 ? ((v.count - v.prev) / v.prev) * 100 : null;
  return (
    <div className="rounded-xl border border-line bg-surface p-4 shadow-card" title={meta.hint}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] font-medium text-fg-muted">{meta.label}</span>
        {v.lastHour > 0 && (
          <Badge tone={meta.tone === 'neutral' ? 'neutral' : meta.tone} dot>
            {num(v.lastHour)} / hr
          </Badge>
        )}
      </div>
      <div className={cx('mt-2 text-2xl leading-none font-bold tnum', hot && meta.tone === 'bad' ? 'text-bad-ink' : 'text-fg')}>{num(v.count)}</div>
      <div className="mt-1.5 text-xs text-fg-subtle">
        {change === null ? (
          meta.hint
        ) : (
          <span className={cx('font-semibold', change > 0 ? 'text-bad-ink' : 'text-good-ink')}>
            {change > 0 ? '+' : '−'}
            {Math.abs(change).toFixed(0)}% vs before
          </span>
        )}
      </div>
    </div>
  );
};

const KindPill = ({kind}: {kind: SecurityKind}) => {
  const meta = SECURITY_KIND[kind];
  return <Badge tone={meta.tone === 'neutral' ? 'neutral' : meta.tone}>{meta.label}</Badge>;
};

const useCopy = () => {
  const toast = useToast();
  return (label: string, value: string) =>
    void navigator.clipboard.writeText(value).then(
      () => toast(`${label} copied`),
      () => toast('Could not copy', 'bad'),
    );
};

const TopAddresses = ({rows, onPick}: {rows: ActivityData['security']['topAddresses']; onPick: (ip: string) => void}) => {
  const copy = useCopy();
  if (!rows.length) return <Empty icon={<ShieldCheck size={18} />} title="No suspicious addresses" />;
  return (
    <div className="mt-2 overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-fg-subtle">
            <th className="py-2 pl-5 font-medium">Address</th>
            <th className="px-3 text-right font-medium">Requests</th>
            <th className="hidden px-3 font-medium md:table-cell">What</th>
            <th className="pr-5 text-right font-medium">Last</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.ip} className="border-t border-line/70">
              <td className="py-2.5 pl-5">
                <div className="flex items-center gap-1">
                  <button onClick={() => onPick(r.ip)} className="font-mono text-[13px] text-fg hover:text-brand-ink hover:underline" title="Show in the log">
                    {r.ip}
                  </button>
                  <IconButton label="Copy address" onClick={() => copy('Address', r.ip)} className="size-6">
                    <Copy size={12} />
                  </IconButton>
                </div>
                {r.emails > 0 && <div className="text-xs text-fg-subtle">{r.emails === 1 ? '1 email tried' : `${num(r.emails)} emails tried`}</div>}
              </td>
              <td className="px-3 text-right font-semibold text-fg tnum">{num(r.events)}</td>
              <td className="hidden px-3 md:table-cell">
                <div className="flex flex-wrap gap-1">
                  {r.kinds.map((k) => (
                    <KindPill key={k} kind={k} />
                  ))}
                </div>
              </td>
              <td className="pr-5 text-right text-xs whitespace-nowrap text-fg-subtle" title={dateTime(r.lastAt)}>
                {timeAgo(r.lastAt)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

const KIND_OPTIONS: {value: SecurityKind | 'all'; label: string}[] = [{value: 'all', label: 'All kinds'}, ...KIND_ORDER.map((k) => ({value: k, label: SECURITY_KIND[k].label}))];

/** The security log, a page at a time, for the page's range. */
const SecurityLog = ({days, ip, onIpCleared}: {days: DashboardRange; ip: string; onIpCleared: () => void}) => {
  const copy = useCopy();
  const [kind, setKind] = useState<SecurityKind | 'all'>('all');
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<SecurityPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);

  // An address picked in Top addresses fills the search.
  useEffect(() => {
    if (ip) setText(ip);
  }, [ip]);

  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 300);
    return () => clearTimeout(t);
  }, [text]);

  useEffect(() => setPage(1), [kind, q, days]);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    setLoading(true);
    const qs = new URLSearchParams({page: String(page), pageSize: '25', days: String(days), tz: TIME_ZONE});
    if (kind !== 'all') qs.set('kind', kind);
    if (q) qs.set('q', q);
    try {
      const next = await apiFetch<SecurityPage>(`/admin/activity/security?${qs}`);
      if (mine !== seq.current) return;
      setData(next);
      setError(null);
    } catch (err) {
      if (mine !== seq.current) return;
      setError(err instanceof ApiError ? err.message : 'Could not load the security log.');
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [page, kind, q, days]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 60_000);
    return () => clearInterval(timer);
  }, [load]);

  const clear = () => {
    setText('');
    onIpCleared();
  };

  return (
    <Card pad={false} className="mt-4">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 pt-4">
        <div>
          <h3 className="text-[15px] font-semibold text-fg">Security log</h3>
          <p className="mt-0.5 text-[13px] text-fg-subtle">Repeats within seconds are grouped</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            icon={<Search size={15} />}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Address, email or path"
            maxLength={100}
            className="w-64"
            aria-label="Search the security log"
          />
          {text && (
            <IconButton label="Clear search" onClick={clear}>
              <X size={16} />
            </IconButton>
          )}
          <Select label="Kind" value={kind} onChange={setKind} options={KIND_OPTIONS} className="w-44" />
        </div>
      </div>

      {error && (
        <p className="mx-5 mt-3 flex items-center gap-2 rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">
          <AlertTriangle size={14} /> {error}
          <button onClick={() => void load()} className="ml-auto font-medium hover:underline">
            Retry
          </button>
        </p>
      )}

      <div className={cx('mt-3 overflow-x-auto border-t border-line transition-opacity', loading && data && 'opacity-60')}>
        {!data ? (
          <div className="space-y-2 p-4">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="h-10 animate-pulse rounded-lg bg-surface-2" />
            ))}
          </div>
        ) : data.items.length === 0 ? (
          <Empty icon={<ShieldCheck size={18} />} title={q || kind !== 'all' ? 'Nothing matches' : 'Nothing suspicious'} />
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-surface-2/60 text-left text-xs text-fg-subtle">
                <th className="py-2.5 pl-5 font-medium">What</th>
                <th className="px-3 font-medium">Address</th>
                <th className="hidden px-3 font-medium lg:table-cell">Request</th>
                <th className="hidden px-3 font-medium md:table-cell">Email</th>
                <th className="px-3 text-right font-medium">Times</th>
                <th className="pr-5 text-right font-medium">When</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((e) => (
                <tr key={e.id} className="border-t border-line/70" title={e.userAgent ?? undefined}>
                  <td className="py-2.5 pl-5">
                    <KindPill kind={e.kind} />
                  </td>
                  <td className="px-3">
                    {e.ip ? (
                      <button onClick={() => copy('Address', e.ip!)} className="font-mono text-[13px] text-fg-body hover:text-fg" title="Copy">
                        {e.ip}
                      </button>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="hidden max-w-80 px-3 lg:table-cell">
                    <div className="truncate font-mono text-[12.5px] text-fg-body" title={`${e.method} ${e.path} → ${e.status}`}>
                      <span className="text-fg-subtle">{e.method}</span> {e.path} <span className="text-fg-subtle">→ {e.status}</span>
                    </div>
                  </td>
                  <td className="hidden max-w-56 truncate px-3 text-fg-body md:table-cell">{e.email ?? '—'}</td>
                  <td className="px-3 text-right font-semibold text-fg tnum">{e.count > 1 ? `×${num(e.count)}` : '1'}</td>
                  <td className="pr-5 text-right text-xs whitespace-nowrap text-fg-subtle" title={`${dateTime(e.firstAt)} – ${dateTime(e.lastAt)}`}>
                    {timeAgo(e.lastAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {data && data.total > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-2.5 text-[13px] text-fg-muted">
          <span className="tnum">
            {num((data.page - 1) * data.pageSize + 1)}–{num(Math.min(data.total, data.page * data.pageSize))} of {num(data.total)}
          </span>
          <Pager page={data.page} pages={data.pages} go={setPage} />
        </div>
      )}
    </Card>
  );
};

