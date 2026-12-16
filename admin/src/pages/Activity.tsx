import {
  AlertTriangle,
  Bot,
  Eye,
  FileCode2,
  Gauge,
  KeyRound,
  Lock,
  MailQuestion,
  PhoneOff,
  ScanSearch,
  ShieldX,
  Webhook,
  Globe,
  Home,
  LogIn,
  Monitor,
  PhoneIncoming,
  Search,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Tablet,
  UserPlus,
  UserRound,
  Users,
  X,
} from 'lucide-react';
import {useCallback, useEffect, useRef, useState, type ReactNode} from 'react';
import {Legend, LineChart, type Series} from '@/components/charts';
import {Badge, Button, Card, CardHeader, Empty, IconButton, Input, PageHeader, Segmented, Select} from '@/components/ui';
import {Stat} from '@/components/ui/Stat';
import {SECURITY_KIND, useActivity, useLiveVisitors, type ActivityData, type Dim, type LiveData, type PageList, type SecurityKind, type SecurityPage, type TrafficChannel} from '@/lib/activity';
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
  const live = useLiveVisitors(data?.live);
  const securityRef = useRef<HTMLDivElement>(null);
  const level = data?.security.status.level;

  return (
    <>
      <PageHeader
        title="Site activity"
        sub="Website traffic and security"
        actions={
          <>
            {level && level !== 'clear' && (
              <button
                type="button"
                onClick={() => securityRef.current?.scrollIntoView({behavior: 'smooth', block: 'start'})}
                className={cx(
                  'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] font-semibold transition-opacity hover:opacity-80',
                  level === 'attack' ? 'border-bad/40 bg-bad-soft text-bad-ink' : 'border-warn/40 bg-warn-soft text-warn-ink',
                )}
              >
                <ShieldAlert size={14} />
                {level === 'attack' ? 'Possible attack' : `${data!.security.status.reasons.length} to review`}
              </button>
            )}
            {live && <LivePill n={live.visitors} />}
            <Segmented value={range} onChange={setRange} options={RANGES} />
          </>
        }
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
          <Body d={data} days={days} live={live ?? data.live} securityRef={securityRef} />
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

/** People on the site right now, in green. */
const LivePill = ({n}: {n: number}) => (
  <span
    className={cx('inline-flex h-8 items-center gap-2 rounded-full border px-3 text-[13px] font-semibold tnum', n > 0 ? 'border-good/30 bg-good-soft text-good-ink' : 'border-line bg-surface-2 text-fg-muted')}
    title="People on the site right now"
  >
    <span className="relative flex size-2">
      {n > 0 && <span className="absolute inline-flex size-full animate-ping rounded-full bg-good opacity-60" />}
      <span className={cx('relative inline-flex size-2 rounded-full', n > 0 ? 'bg-good' : 'bg-fg-subtle')} />
    </span>
    {num(n)}
    <span className="font-medium opacity-80">live</span>
  </span>
);

/* ----------------------------------------------------------------- body */

const Body = ({d, days, live, securityRef}: {d: ActivityData; days: DashboardRange; live: LiveData; securityRef: React.RefObject<HTMLDivElement | null>}) => {
  const hourly = d.range.bucket === 'hour';
  const when = d.range.days === 1 ? 'today' : `${d.range.days}d`;
  const spark = (key: 'visitors' | 'views') => (d.trend.length > 1 ? d.trend.map((t) => t[key]) : undefined);
  const [logFilter, setLogFilter] = useState('');
  const logRef = useRef<HTMLDivElement>(null);
  const showInLog = (target: string) => {
    setLogFilter(target);
    logRef.current?.scrollIntoView({behavior: 'smooth', block: 'start'});
  };

  return (
    <>
      {/* Traffic */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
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
        <RightNow live={live} />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <TopPages pages={d.topPages} />
        <Sources s={d.sources} />
      </div>

      {/* Audience */}
      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Devices devices={d.devices} systems={d.systems} total={d.traffic.visitors} />
        <Card>
          <CardHeader title="Browsers" sub={`${num(d.traffic.visitors)} visitors`} />
          <RankTable
            head="Browser"
            total={d.traffic.visitors}
            rows={d.browsers.map((b) => ({key: b.label, label: <span className="font-medium text-fg">{b.label}</span>, visitors: b.visitors}))}
          />
        </Card>
        <Card>
          <CardHeader title="Locations" sub="Country, or time zone when unknown" />
          <RankTable
            head="Location"
            total={d.traffic.visitors}
            rows={d.places.map((p) => ({key: p.label, label: <PlaceLabel raw={p.label} />, visitors: p.visitors}))}
          />
        </Card>
      </div>

      {/* Security */}
      <div ref={securityRef} className="mt-8 mb-3 flex scroll-mt-4 flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-semibold text-fg">
          <ShieldAlert size={17} className="text-fg-muted" /> Security
        </h2>
        <SecurityStatus s={d.security.status} />
      </div>
      <SecurityReasons s={d.security.status} />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {KIND_ORDER.map((k) => (
          <KindTile key={k} kind={k} v={d.security.byKind[k]} />
        ))}
        <div className="rounded-xl border border-line bg-surface p-4 shadow-card" title="Demo calls stopped as bot, captcha or limit abuse">
          <span className="flex items-center gap-2">
            <span className={cx('flex size-7 items-center justify-center rounded-lg', d.security.demoAbuse ? 'bg-warn-soft text-warn-ink' : 'bg-surface-3 text-fg-subtle')}>
              <PhoneOff size={14} />
            </span>
            <span className="text-[13px] font-medium text-fg-muted">Demo abuse</span>
          </span>
          <div className="mt-2 text-2xl leading-none font-bold text-fg tnum">{num(d.security.demoAbuse)}</div>
          <div className="mt-1.5 text-xs text-fg-subtle">Bots, captcha, limits</div>
        </div>
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-5">
        <Card className="xl:col-span-2">
          <CardHeader title="Suspicious requests" sub={hourly ? 'Today, by hour' : 'By day'} />
          <LineChart data={d.trend} x="at" series={THREATS} xFmt={(v) => bucketLabel(v, hourly)} height={240} area />
        </Card>
        <Card pad={false} className="xl:col-span-3">
          <div className="px-5 pt-4">
            <CardHeader title="Most targeted" sub="Accounts and pages that suspicious requests went after" />
          </div>
          <TopTargets rows={d.security.topTargets} onPick={showInLog} />
        </Card>
      </div>

      <div ref={logRef} className="scroll-mt-4">
        <SecurityLog days={days} filter={logFilter} onFilterCleared={() => setLogFilter('')} />
      </div>
    </>
  );
};

const DEVICE_ICON: Record<string, ReactNode> = {desktop: <Monitor size={16} />, mobile: <Smartphone size={16} />, tablet: <Tablet size={16} />};

/** "IN" → 🇮🇳, from the two regional-indicator letters. */
const flag = (code: string) => String.fromCodePoint(...[...code.toUpperCase()].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));

const PlaceLabel = ({raw}: {raw: string}) =>
  /^[A-Z]{2}$/.test(raw) ? (
    <span className="flex items-center gap-2">
      <span className="text-base leading-none" aria-hidden>
        {flag(raw)}
      </span>
      <span className="truncate font-medium text-fg">{placeLabel(raw)}</span>
    </span>
  ) : (
    <span className="flex min-w-0 items-center gap-2">
      <Globe size={14} className="shrink-0 text-fg-subtle" />
      <span className="truncate font-medium text-fg">{raw === 'Unknown' ? 'Unknown' : placeLabel(raw)}</span>
    </span>
  );

/** A ranked list as a table: rank, name, visitors and share of `total`. */
const RankTable = ({head, rows, total}: {head: string; rows: {key: string; label: ReactNode; visitors: number}[]; total: number}) =>
  rows.length ? (
    <table className="w-full text-sm">
      <ListHead cols={[head, 'Visitors', 'Share']} />
      <tbody>
        {rows.map((r, i) => (
          <tr key={r.key} className="border-t border-line/70">
            <td className="py-2.5 text-xs text-fg-subtle tnum">{i + 1}</td>
            <td className="max-w-0 truncate py-2.5 pr-3">{r.label}</td>
            <td className="py-2.5 text-right font-semibold text-fg tnum">{num(r.visitors)}</td>
            <td className="w-16 py-2.5 text-right text-fg-muted tnum">{share(r.visitors, total)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  ) : (
    <NoData />
  );

/** Desktop, mobile and tablet as three tiles, then operating systems. */
const Devices = ({devices, systems, total}: {devices: Dim[]; systems: Dim[]; total: number}) => (
  <Card>
    <CardHeader title="Devices" sub={`${num(total)} visitors`} />
    {devices.length ? (
      <>
        <div className="grid grid-cols-3 gap-2">
          {['desktop', 'mobile', 'tablet'].map((kind) => {
            const n = devices.find((x) => x.label === kind)?.visitors ?? 0;
            return (
              <div key={kind} className="rounded-lg border border-line bg-surface-2 px-3 py-3">
                <span className="flex size-7 items-center justify-center rounded-lg text-white" style={{background: DEVICE_COLOR[kind]}}>
                  {DEVICE_ICON[kind]}
                </span>
                <div className="mt-2.5 text-xl leading-none font-bold text-fg tnum">{share(n, total)}</div>
                <div className="mt-1 text-[11px] text-fg-subtle">
                  {cap(kind)} · {num(n)}
                </div>
              </div>
            );
          })}
        </div>
        <div className="mt-5">
          <RankTable head="Operating system" total={total} rows={systems.map((x) => ({key: x.label, label: <span className="font-medium text-fg">{x.label}</span>, visitors: x.visitors}))} />
        </div>
      </>
    ) : (
      <NoData />
    )}
  </Card>
);

/** Names for the pages people know by name; anything else shows as its path. */
const PAGE_NAME: Record<string, string> = {
  // Website
  '/': 'Home',
  '/login': 'Sign in',
  '/signup': 'Sign up',
  '/contact': 'Contact',
  '/guide': 'Product guide',
  '/privacy': 'Privacy policy',
  '/terms': 'Terms of service',
  '/forgot-password': 'Forgot password',
  '/reset-password': 'Reset password',
  '/check-email': 'Check your email',
  '/verify-email': 'Verify email',
  // App (frontend/src/context/appViews.ts: '/' + view)
  '/assistant': 'Ask RealtyVA',
  '/dashboard': 'Dashboard',
  '/leads': 'Leads',
  '/conversations': 'Conversations',
  '/calls': 'Calls',
  '/appointments': 'Appointments',
  '/followups': 'Follow-ups',
  '/agents': 'Agents',
  '/roles': 'Roles',
  '/my-availability': 'My availability',
  '/integrations': 'Integrations',
  '/import-review': 'Import review',
  '/consent-review': 'Consent review',
  '/duplicates': 'Duplicates',
  '/ai-settings': 'AI settings',
  '/settings': 'Settings',
  '/pricing': 'Pricing',
  '/support': 'Help & support',
}

const share = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : '—');

const ListHead = ({cols}: {cols: string[]}) => (
  <thead>
    <tr className="text-left text-xs text-fg-subtle">
      <th className="w-8 pb-2 font-medium">#</th>
      {cols.map((c, i) => (
        <th key={c} className={cx('pb-2 font-medium', i > 0 && 'text-right')}>
          {c}
        </th>
      ))}
    </tr>
  </thead>
);

/** The most visited pages, for the public website or the app, with each page's share of visitors. */
const TopPages = ({pages}: {pages: ActivityData['topPages']}) => {
  const [audience, setAudience] = useState<'website' | 'app'>('website');
  const list: PageList = pages[audience];
  return (
    <Card>
      <CardHeader
        title="Top pages"
        sub={audience === 'website' ? `${num(list.visitors)} visitors, not signed in` : `${num(list.visitors)} signed-in customers`}
        right={
          <Segmented
            value={audience}
            onChange={setAudience}
            options={[
              {value: 'website', label: 'Website'},
              {value: 'app', label: 'App'},
            ]}
          />
        }
      />
      {list.pages.length ? (
        <table className="w-full text-sm">
          <ListHead cols={['Page', 'Visitors', 'Views', 'Share']} />
          <tbody>
            {list.pages.map((p, i) => (
              <tr key={p.path} className="border-t border-line/70">
                <td className="py-2.5 text-xs text-fg-subtle tnum">{i + 1}</td>
                <td className="max-w-0 py-2.5 pr-3">
                  <div className="truncate font-medium text-fg">{PAGE_NAME[p.path] ?? p.path}</div>
                  {PAGE_NAME[p.path] && <div className="truncate font-mono text-[11px] text-fg-subtle">{p.path}</div>}
                </td>
                <td className="py-2.5 text-right font-semibold text-fg tnum">{num(p.visitors)}</td>
                <td className="py-2.5 text-right text-fg-muted tnum">{num(p.views)}</td>
                <td className="w-16 py-2.5 text-right text-fg-muted tnum">{share(p.visitors, list.visitors)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <NoData />
      )}
      <p className="mt-3 text-[11px] text-fg-subtle">Share: visitors who opened the page. One visitor opens several pages, so shares add up to more than 100%.</p>
    </Card>
  );
};

const CHANNEL: Record<TrafficChannel, {label: string; color: string}> = {
  direct: {label: 'Direct', color: 'var(--s7)'},
  search: {label: 'Search', color: 'var(--s1)'},
  social: {label: 'Social', color: 'var(--s5)'},
  ai: {label: 'AI assistants', color: 'var(--s3)'},
  email: {label: 'Email', color: 'var(--s4)'},
  campaign: {label: 'Campaign', color: 'var(--s2)'},
  referral: {label: 'Other websites', color: 'var(--s6)'},
};

/** Where website visitors came from: a summary by channel, then each source. Every visitor counts once. */
const Sources = ({s}: {s: ActivityData['sources']}) => (
  <Card>
    <CardHeader title="Sources" sub={`How ${num(s.visitors)} website visitors arrived`} />
    {s.visitors ? (
      <>
        <table className="w-full text-sm">
          <ListHead cols={['Source', 'Visitors', 'Share']} />
          <tbody>
            {s.list.map((x, i) => (
              <tr key={`${x.channel}|${x.name}`} className="border-t border-line/70">
                <td className="py-2.5 text-xs text-fg-subtle tnum">{i + 1}</td>
                <td className="max-w-0 py-2.5 pr-3">
                  <div className="truncate font-medium text-fg">{x.name}</div>
                  <div className="text-[11px] text-fg-subtle">{CHANNEL[x.channel].label}</div>
                </td>
                <td className="py-2.5 text-right font-semibold text-fg tnum">{num(x.visitors)}</td>
                <td className="w-16 py-2.5 text-right text-fg-muted tnum">{share(x.visitors, s.visitors)}</td>
              </tr>
            ))}
            {s.other && (
              <tr className="border-t border-line/70">
                <td />
                <td className="py-2.5 text-fg-muted">
                  {num(s.other.sources)} other {s.other.sources === 1 ? 'source' : 'sources'}
                </td>
                <td className="py-2.5 text-right font-semibold text-fg tnum">{num(s.other.visitors)}</td>
                <td className="py-2.5 text-right text-fg-muted tnum">{share(s.other.visitors, s.visitors)}</td>
              </tr>
            )}
          </tbody>
        </table>
        <p className="mt-3 text-[11px] text-fg-subtle">Each visitor counts once, by how they first arrived. Direct: typed the address, a bookmark, or an app that hides the link.</p>
      </>
    ) : (
      <NoData />
    )}
  </Card>
);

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


/* ------------------------------------------------------------- security */

/** A small badge beside the Security heading: the state of the last 24 hours. */
const SecurityStatus = ({s}: {s: ActivityData['security']['status']}) => {
  const look = {
    clear: {cls: 'border-good/30 bg-good-soft text-good-ink', icon: <ShieldCheck size={14} />, text: 'No threats in 24h'},
    watch: {cls: 'border-warn/30 bg-warn-soft text-warn-ink', icon: <ShieldAlert size={14} />, text: 'Worth a look'},
    attack: {cls: 'border-bad/40 bg-bad-soft text-bad-ink', icon: <ShieldAlert size={14} />, text: 'Possible attack'},
  }[s.level];
  return <span className={cx('inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold', look.cls)}>{look.icon}{look.text}</span>;
};

/** What set the status off, one compact row each; nothing when all is clear. */
const SecurityReasons = ({s}: {s: ActivityData['security']['status']}) =>
  s.reasons.length ? (
    <Card pad={false} className="mb-3">
      <ul className="divide-y divide-line/70">
        {s.reasons.map((r) => (
          <li key={r.text} className="flex items-center gap-3 px-4 py-2.5 text-sm">
            <span className={cx('size-2 shrink-0 rounded-full', r.level === 'attack' ? 'bg-bad' : 'bg-warn')} />
            <span className="min-w-0 flex-1 text-fg-body">{r.text}</span>
            <span className={cx('text-xs font-medium', r.level === 'attack' ? 'text-bad-ink' : 'text-warn-ink')}>{r.level === 'attack' ? 'Last hour' : 'Today'}</span>
          </li>
        ))}
      </ul>
    </Card>
  ) : null;

/** Who is here now: the count in green and the pages they are on. */
const RightNow = ({live}: {live: LiveData}) => (
  <Card>
    <CardHeader title="Right now" />
    <div className={cx('text-[40px] leading-none font-bold tracking-tight tnum', live.visitors > 0 ? 'text-good-ink' : 'text-fg-muted')}>{num(live.visitors)}</div>
    <div className="mt-1.5 text-[13px] text-fg-subtle">
      {live.visitors ? `${num(live.visitors - live.signedIn)} visitors · ${num(live.signedIn)} signed in` : 'Nobody on the site'}
    </div>
    {live.pages.length > 0 && (
      <ul className="mt-5 divide-y divide-line/70 border-t border-line/70">
        {live.pages.map((p) => (
          <li key={p.path} className="flex items-center justify-between gap-3 py-2">
            <PathLabel path={p.path} />
            <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-fg tnum">
              <span className="size-1.5 rounded-full bg-good" />
              {num(p.visitors)}
            </span>
          </li>
        ))}
      </ul>
    )}
  </Card>
);

const KIND_ICON: Record<SecurityKind, ReactNode> = {
  login_failed: <KeyRound size={14} />,
  login_blocked: <Lock size={14} />,
  probe: <ScanSearch size={14} />,
  rate_limited: <Gauge size={14} />,
  admin_denied: <ShieldX size={14} />,
  bad_signature: <Webhook size={14} />,
  password_reset: <MailQuestion size={14} />,
};

const KindTile = ({kind, v}: {kind: SecurityKind; v: {count: number; prev: number; lastHour: number}}) => {
  const meta = SECURITY_KIND[kind];
  const hot = v.count > 0 && meta.tone !== 'neutral';
  const change = v.prev > 0 ? ((v.count - v.prev) / v.prev) * 100 : null;
  const tone = meta.tone === 'bad' ? 'bg-bad-soft text-bad-ink' : meta.tone === 'warn' ? 'bg-warn-soft text-warn-ink' : 'bg-surface-3 text-fg-muted';
  return (
    <div className="rounded-xl border border-line bg-surface p-4 shadow-card" title={meta.hint}>
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2">
          <span className={cx('flex size-7 shrink-0 items-center justify-center rounded-lg', v.count > 0 ? tone : 'bg-surface-3 text-fg-subtle')}>{KIND_ICON[kind]}</span>
          <span className="truncate text-[13px] font-medium text-fg-muted">{meta.label}</span>
        </span>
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

/** What the suspicious requests went after; picking one shows its rows in the log. */
const TopTargets = ({rows, onPick}: {rows: ActivityData['security']['topTargets']; onPick: (target: string) => void}) => {
  if (!rows.length) return <Empty icon={<ShieldCheck size={18} />} title="Nothing targeted" body="No suspicious requests in this range." />;
  return (
    <div className="mt-1 overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-fg-subtle">
            <th className="py-2 pl-5 font-medium">Target</th>
            <th className="hidden px-3 font-medium md:table-cell">What</th>
            <th className="px-3 text-right font-medium">Requests</th>
            <th className="pr-5 text-right font-medium">Last</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.type}|${r.target}`} className="border-t border-line/70">
              <td className="max-w-0 py-2.5 pl-5">
                <button onClick={() => onPick(r.target)} className="flex max-w-full items-center gap-2.5 text-left" title="Show in the log">
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-surface-3 text-fg-muted">
                    {r.type === 'account' ? <UserRound size={14} /> : <FileCode2 size={14} />}
                  </span>
                  <span className="min-w-0">
                    <span className={cx('block truncate text-fg hover:text-brand-ink hover:underline', r.type === 'path' && 'font-mono text-[12.5px]')}>{r.target}</span>
                    <span className="block text-[11px] text-fg-subtle">{r.type === 'account' ? 'Account' : 'Page or file'}</span>
                  </span>
                </button>
              </td>
              <td className="hidden px-3 md:table-cell">
                <div className="flex flex-wrap gap-1">
                  {r.kinds.map((k) => (
                    <KindPill key={k} kind={k} />
                  ))}
                </div>
              </td>
              <td className="px-3 text-right font-semibold text-fg tnum">{num(r.events)}</td>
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
const SecurityLog = ({days, filter, onFilterCleared}: {days: DashboardRange; filter: string; onFilterCleared: () => void}) => {
  const [kind, setKind] = useState<SecurityKind | 'all'>('all');
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<SecurityPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);

  // A target picked in Most targeted fills the search.
  useEffect(() => {
    if (filter) setText(filter);
  }, [filter]);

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
    onFilterCleared();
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
            placeholder="Email or path"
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
                <th className="hidden px-3 font-medium lg:table-cell">Request</th>
                <th className="px-3 font-medium">Email</th>
                <th className="hidden px-3 font-medium md:table-cell">Browser</th>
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
                  <td className="hidden max-w-80 px-3 lg:table-cell">
                    <div className="truncate font-mono text-[12.5px] text-fg-body" title={`${e.method} ${e.path} → ${e.status}`}>
                      <span className="text-fg-subtle">{e.method}</span> {e.path} <span className="text-fg-subtle">→ {e.status}</span>
                    </div>
                  </td>
                  <td className="max-w-56 truncate px-3 text-fg-body">{e.email ?? '—'}</td>
                  <td className="hidden max-w-44 truncate px-3 text-fg-muted md:table-cell">{e.client ?? '—'}</td>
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

